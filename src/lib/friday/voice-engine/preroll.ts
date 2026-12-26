/**
 * FRIDAY · the last moments of the microphone, kept on this PC only (pure).
 *
 * A cloud ear is let in only after FRIDAY is addressed, and by then the first words are already spoken. This keeps the
 * newest `keepMs` of captured frames so they can be handed over together when the way opens; until then they are
 * overwritten and go nowhere.
 */
type Frame = { samples: Float32Array; rate: number; ms: number };

export class Preroll {
  private frames: Frame[] = [];
  private held = 0;
  /** How much is kept; longer while a connection is being made, so nothing he says meanwhile is lost. */
  constructor(public keepMs: number) {}

  push(samples: ArrayLike<number>, rate: number): void {
    if (!samples.length || !(rate > 0)) return;
    const ms = (samples.length / rate) * 1000;
    this.frames.push({ samples: Float32Array.from(samples), rate, ms });
    this.held += ms;
    while (this.frames.length > 1 && this.held - (this.frames[0]?.ms ?? 0) >= this.keepMs)
      this.held -= this.frames.shift()?.ms ?? 0;
  }

  get heldMs(): number {
    return this.held;
  }

  /** The kept frames, oldest first; nothing is kept afterwards. */
  take(): { samples: Float32Array; rate: number }[] {
    const out = this.frames.map(({ samples, rate }) => ({ samples, rate }));
    this.clear();
    return out;
  }

  clear(): void {
    this.frames = [];
    this.held = 0;
  }
}
