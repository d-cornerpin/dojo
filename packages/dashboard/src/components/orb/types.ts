export type OrbStateName = 'idle' | 'muted' | 'listening' | 'thinking' | 'speaking';
/** Render quality: 'full' is the default look; 'lite' is the same at fewer
 *  pixels and a lower idle rate for weak chips; 'static' is 'full' held still. */
export type OrbQuality = 'full' | 'lite' | 'static';
export type OrbEmotionName =
  | 'startled'
  | 'joyous'
  | 'working'
  | 'mad'
  | 'calm'
  | 'sleepy'
  | 'confused'
  | 'success'
  | 'sheepish'
  | 'curious'
  | 'sympathetic'
  | 'excited'
  | 'waiting'
  | 'alert';
export type OrbTaskName =
  | 'image'
  | 'audio'
  | 'song'
  | 'video'
  | 'compaction'
  | 'dreamer'
  | 'healer'
  | 'project';

export interface OrbTaskOpts {
  progress?: number;
}

export type OrbEngine = {
  setState: (name: OrbStateName) => void;
  setEmotion: (name: OrbEmotionName | null | 'none') => void;
  /** The mood every passing one falls back to while it holds; null = none. */
  setRest: (name: OrbEmotionName | null) => void;
  pulse: () => void;
  startTask: (name: OrbTaskName, opts?: OrbTaskOpts) => void;
  endTask: (name?: OrbTaskName) => void;
  /** Agent hue in degrees. Null restores the native glass. */
  setHue: (deg: number | null) => void;
  /** Drive the orb's pulse from a live audio level (0..1) during a voice
   *  session; pass null to return to the simulated envelope. */
  setEnv: (level: number | null) => void;
  /** Rim level. 0 clears, 0.5 warns, 1 signals an error. */
  setAlert: (level: number) => void;
  /** Show a static glyph inside the glass for a notification ('alert' | 'check'
   *  | a task name), or null to clear. Overrides the task glyph. */
  setNoteGlyph: (name: string | null) => void;
  /** Switch render quality (full / lite / static) live. See OrbQuality. */
  setQuality: (q: OrbQuality) => void;
  destroy: () => void;
};
