/** The arguments of `screencapture`, as a vector: no shell reads them. */
export function screencaptureArgv(
  outPath: string,
  region: { x: number; y: number; width: number; height: number } | null,
  windowId?: number,
): string[] {
  // With a window: that one window, no shadow capture (-o). Without: full screen.
  if (windowId !== undefined) return ['-x', '-o', `-l${windowId}`, outPath];
  const argv = ['-x'];
  if (region) argv.push(`-R${region.x},${region.y},${region.width},${region.height}`);
  argv.push(outPath);
  return argv;
}
