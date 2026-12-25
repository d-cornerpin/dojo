import { Scene, type Snapshot } from './scene';

// One scene on either side of the worker boundary. A browser without a
// transferable canvas draws it locally, as does a failed worker launch.
export class Surface {
  private worker?: Worker;
  private local?: Scene;
  private last: Snapshot | null = null;

  constructor(private root: HTMLElement) {
    const canvas = root.querySelector('canvas')!;
    if (typeof Worker !== 'undefined' && canvas.transferControlToOffscreen) {
      try {
        this.worker = new Worker(new URL('./orb.worker.ts', import.meta.url), { type: 'module' });
        this.worker.onerror = () => this.fallback();
        const surface = canvas.transferControlToOffscreen();
        this.worker.postMessage(surface, [surface]);
        root.dataset.painted = '';
        return;
      } catch {
        // A transferred canvas cannot acquire another context.
      }
    }
    this.fallback();
  }

  private fallback() {
    let canvas = this.root.querySelector('canvas')!;
    if (this.worker) {
      this.worker.terminate();
      this.worker = undefined;
      const replacement = document.createElement('canvas');
      canvas.replaceWith(replacement);
      canvas = replacement;
    }
    if (!canvas.getContext('2d')) {
      delete this.root.dataset.painted;
      return;
    }
    this.root.dataset.painted = '';
    this.local = new Scene(canvas);
    this.local.update(this.last);
  }

  update(input: Snapshot | null) {
    this.last = input;
    if (this.worker) this.worker.postMessage(input);
    else this.local?.update(input);
  }

  destroy() {
    this.worker?.terminate();
    this.local?.destroy();
  }
}
