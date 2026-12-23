//! Speaks for the Dojo: loads the Phonon model once, then answers one JSON request a line on standard input
//! with JSON lines on standard output: {"ready":rate}, {"id","pcm"} per piece (base64, 16-bit), then {"id","done"}
//! or {"id","error"}. It ends when standard input closes.
use base64::Engine as _;
use ptts::checkpoint::{Checkpoint, ResolveOptions};
use ptts::preprocess::Lang;
use ptts::synth::{DeviceKind, Quant, SpeechOptions, Synth};
use serde_json::{Value, json};
use std::error::Error;
use std::io::{BufRead, Write};
use std::path::Path;

fn send(line: Value) -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{line}")?;
    out.flush()
}

fn speak(tts: &mut Synth, dir: &Path, pace: &mut f64, req: &Value) -> Result<(), Box<dyn Error>> {
    let voice = req["voice"].as_str().ok_or("no voice")?;
    if !tts.voices().iter().any(|v| v == voice) {
        tts.add_voice_file(voice, &dir.join("voices").join(format!("{voice}.safetensors")))?;
    }
    let wanted = req["pace"].as_f64().unwrap_or(0.0);
    if wanted != *pace {
        tts.set_conditions([("duration_delta".to_string(), wanted.to_string())].into())?;
        *pace = wanted;
    }
    let text = req["text"].as_str().ok_or("no text")?;
    for piece in tts.stream_with(text, &SpeechOptions::default().voice(voice))? {
        let pcm: Vec<u8> = piece?.iter().flat_map(|s| ((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()).collect();
        send(json!({ "id": req["id"], "pcm": base64::engine::general_purpose::STANDARD.encode(pcm) }))?;
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let dir = std::env::args().nth(1).ok_or("usage: dojo-voice <model folder>")?;
    let dir = Path::new(&dir);
    xn::set_num_threads(4);
    let model = Checkpoint::resolve(dir, ResolveOptions { quant: Quant::Q80, weights: None })?;
    let mut tts = model.builder(Lang::En).device(DeviceKind::Cpu).build()?;
    send(json!({ "ready": tts.sample_rate() }))?;
    let mut pace = 0.0;
    for line in std::io::stdin().lock().lines() {
        let req: Value = serde_json::from_str(&line?)?;
        send(match speak(&mut tts, dir, &mut pace, &req) {
            Ok(()) => json!({ "id": req["id"], "done": true }),
            Err(e) => json!({ "id": req["id"], "error": e.to_string() }),
        })?;
    }
    Ok(())
}
