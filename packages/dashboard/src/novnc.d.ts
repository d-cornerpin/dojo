// noVNC ships no TypeScript types. Minimal ambient declaration for the bits we
// use (the RFB client). RFB extends EventTarget, so addEventListener works.
declare module '@novnc/novnc/core/rfb.js' {
  export interface RFBCredentials {
    username?: string;
    password?: string;
    target?: string;
  }
  export interface RFBOptions {
    shared?: boolean;
    credentials?: RFBCredentials;
    repeaterID?: string;
    wsProtocols?: string[];
  }
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string | unknown, options?: RFBOptions);
    /** The library's own parts, used only in lib/mac-view.ts. */
    [part: `_${string}`]: any;
    viewOnly: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    background: string;
    disconnect(): void;
    sendCredentials(credentials: RFBCredentials): void;
    /** Without `down`: pressed and let go. */
    sendKey(keysym: number | null, code?: string, down?: boolean): void;
    focusOnClick: boolean;
    focus(): void;
    blur(): void;
  }
}
declare module '@novnc/novnc/core/input/util.js' {
  /** The number VNC has for a key, by the name a browser gives it. */
  export function getKeysym(event: { key: string }): number | null;
}
