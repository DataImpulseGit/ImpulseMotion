/**
 * « Plein écran » (spec v3 F2): the board takes the whole window, and the
 * whole screen when the browser agrees. The two are kept apart on purpose: a
 * browser only grants the real full screen on a click or a key, so an order
 * given by voice or by hand fills the window at once and offers « Tout
 * l'écran » (one click). That refusal is normal, never shown as an error.
 * Without the browser here (`FullscreenPorts`), so it is tested as such.
 */

export interface FullscreenPorts {
  /** The browser can give the whole screen. */
  supported(): boolean;
  request(): Promise<void>;
  exit(): Promise<void>;
  /** The page (or something in it) has the whole screen now. */
  native(): boolean;
  onState(s: BigBoardState): void;
  now(): number;
}
export interface BigBoardState {
  /** The board fills the window: menus, bar and help hidden. */
  big: boolean;
  /** The browser refused: « Tout l'écran » waits for a click. */
  offer: boolean;
}

/** The Escape that left the real full screen may also reach the page: it has done its work. */
export const ESCAPE_ECHO_MS = 400;

export class BigBoard {
  private s: BigBoardState = { big: false, offer: false };
  /** The whole screen was obtained for the board. */
  private had = false;
  private leftAt = -Infinity;
  constructor(private readonly ports: FullscreenPorts) {}
  get state(): BigBoardState { return this.s; }
  private set(s: BigBoardState) { if (s.big === this.s.big && s.offer === this.s.offer) return; this.s = s; this.ports.onState(s); }

  set big(on: boolean) { if (on) this.enter(); else this.leave(); }
  enter(): void {
    if (this.s.big) return;
    this.set({ big: true, offer: false });
    this.ask();
  }
  /** « Tout l'écran » : the click the browser was waiting for. */
  fill(): void { this.set({ ...this.s, offer: false }); this.ask(); }
  hideOffer(): void { this.set({ ...this.s, offer: false }); }
  leave(): void {
    this.set({ big: false, offer: false });
    if (this.had) { this.had = false; this.ports.exit().catch(() => undefined); }
  }
  private ask() {
    if (!this.ports.supported()) return;
    if (this.ports.native()) { this.had = true; return; }
    Promise.resolve().then(() => this.ports.request()).then(
      // Left while the browser was getting there.
      () => { if (this.s.big) this.had = true; else this.ports.exit().catch(() => undefined); },
      () => { if (this.s.big) this.set({ big: true, offer: true }); },
    );
  }
  /** `fullscreenchange` : the browser left (Escape, its own button) — the interface comes back with it. */
  changed(): void {
    if (this.ports.native()) { if (this.s.big) { this.had = true; this.hideOffer(); } return; }
    if (!this.had) return;
    this.had = false;
    this.leftAt = this.ports.now();
    this.set({ big: false, offer: false });
  }
  /** Escape just left the full screen: the same press must not also close the conversation. */
  justLeft(): boolean { return this.ports.now() - this.leftAt < ESCAPE_ECHO_MS; }
}
