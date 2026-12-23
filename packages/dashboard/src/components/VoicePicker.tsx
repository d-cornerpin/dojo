// What Settings, Voice and the setup step share: the local voice pulldown, a preview's playing, a download's bar.
import { useRef, useState } from 'react';
import * as api from '../lib/api';
import { Button, Select } from './ui';

/** Plays one preview at a time; `play` is handed what fetches the clip. */
export const useClip = () => {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const play = async (clip: () => Promise<Blob>) => {
    setError(null);
    setBusy(true);
    let url: string | null = null;
    try {
      const made = URL.createObjectURL(await clip());
      url = made;
      audio.current?.pause();
      audio.current = new Audio(made);
      audio.current.onended = () => URL.revokeObjectURL(made);
      await audio.current.play();
    } catch (err) {
      if (url) URL.revokeObjectURL(url);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, play };
};

/** The local voices under their groups, and a preview of the chosen one. A voice with no group (an imported file)
 *  cannot be spoken, so it is not offered, and a saved choice that is not offered shows as the default. */
export const VoicePicker = ({ voices, value, fallback, onChange, speed, clip, ready = true }: {
  voices: api.VoicePreset[]; value: string; fallback: string; onChange: (id: string) => void;
  speed?: number; clip: ReturnType<typeof useClip>; ready?: boolean;
}) => {
  const offered = voices.filter((v) => v.group);
  const shown = offered.some((v) => v.id === value) ? value : fallback;
  return (
    <div className="flex items-center gap-2">
      <Select aria-label="Voice" value={shown} onChange={(e) => onChange(e.target.value)} className="flex-1 min-w-0">
        {[...new Set(offered.map((v) => v.group))].map((group) => (
          <optgroup key={group} label={group}>
            {offered.filter((v) => v.group === group).map((v) => (
              <option key={v.id} value={v.id}>{v.name}{v.id === fallback ? ' (default)' : ''}</option>
            ))}
          </optgroup>
        ))}
      </Select>
      <Button
        busy={clip.busy}
        disabled={!ready}
        tip={ready ? undefined : 'Download the voice models first'}
        onClick={() => void clip.play(() => api.fetchVoicePreview(shown, speed))}
      >
        Preview
      </Button>
    </div>
  );
};

export const DownloadBar = ({ downloaded, total }: { downloaded: number; total: number }) => (
  <div className="h-1.5 bg-tint round overflow-hidden">
    <div className="h-full bg-accent transition-all" style={{ width: `${total > 0 ? Math.min(100, (downloaded / total) * 100) : 0}%` }} />
  </div>
);
