// Minimal ambient types for unzipper (no @types package ships for it).
// Only the seek-based Open API is declared: Open.file streams entries, so multi-GB zips work.
declare module 'unzipper' {
  import type { Readable } from 'node:stream';

  interface UnzipperFile {
    path: string;
    type: 'File' | 'Directory';
    uncompressedSize: number;
    /** The high 16 bits are the Unix mode: kind and permissions. */
    externalFileAttributes: number;
    stream(): Readable;
    buffer(): Promise<Buffer>;
  }

  interface CentralDirectory {
    files: UnzipperFile[];
  }

  export const Open: {
    file(path: string): Promise<CentralDirectory>;
    buffer(data: Buffer): Promise<CentralDirectory>;
  };
}
