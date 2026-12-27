/** A socket the test opens and drops by hand. */
export class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  static last = () => FakeSocket.instances[FakeSocket.instances.length - 1];

  readyState = FakeSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) { FakeSocket.instances.push(this); }
  send(): void {}
  close(): void { this.readyState = FakeSocket.CLOSED; }
  open(): void { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  drop(code = 1006): void { this.readyState = FakeSocket.CLOSED; this.onclose?.({ code }); }
}
