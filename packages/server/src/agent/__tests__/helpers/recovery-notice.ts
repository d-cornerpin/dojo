// A reset that heals an agent sends the Healer a recovery notice whose module loads late (`healer/injury-recovery.ts`).
// Loaded first from inside that notice, the module's graph can stall in the test runner's loader, so a test that drives
// a reset calls this once the reset's own modules are loaded.
export async function loadRecoveryNotice(): Promise<void> {
  await import('../../a2a-notice.js');
}
