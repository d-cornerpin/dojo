/** Save a blob as a download: one place answers "hand this blob to the browser as a file". */
export function saveBlobAs(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** The file name a download's Content-Disposition header gives, or `fallback`. */
export function downloadFilename(res: Response, fallback: string): string {
  const m = (res.headers.get('Content-Disposition') ?? '').match(/filename="?([^";]+)"?/);
  return m ? m[1] : fallback;
}
