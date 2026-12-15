/**
 * FRIDAY · one engine per reply (pure).
 *
 * A reply is spoken clause by clause. Without a rule, one clause could come from the online voice and the next from
 * FRIDAY Voice, and FRIDAY would sound like two people. `ReplyEngineLock` keeps a reply on the engine that spoke its
 * first clause:
 *
 *   - the engine that spoke first is asked first for every later clause (`order`);
 *   - a clause an engine could not make is asked of the same engine once more (`retryOnce`) before another engine is
 *     tried;
 *   - when another engine does take over, the reply keeps that one from then on and says so once, in plain words
 *     (`takeoverNote`), so the owner can read why the voice changed.
 *
 * A fresh lock is made for each reply; nothing here is stored or timed.
 */

export class ReplyEngineLock {
  private slot: string | null = null;
  private first: string | null = null;
  private said = false;

  /** The engine that spoke the last clause of this reply (a ladder id), or null before the first clause. */
  current(): string | null {
    return this.slot;
  }

  /** The candidate ids with the engine already speaking this reply first; the rest keep their order. */
  order<T extends string>(candidates: readonly T[]): T[] {
    const locked = this.slot as T | null;
    if (locked === null || !candidates.includes(locked)) return [...candidates];
    return [locked, ...candidates.filter((id) => id !== locked)];
  }

  /** Record which engine really made a clause. The first one becomes the engine of the reply. */
  settle(engine: string | null | undefined): void {
    if (!engine) return;
    if (this.first === null) this.first = engine;
    this.slot = engine;
  }

  /** True once when an engine other than the first one spoke a later clause; false after it was reported. */
  takeoverNote(): string {
    if (this.said || this.first === null || this.slot === null || this.slot === this.first)
      return "";
    this.said = true;
    return `The voice changed mid-reply: ${this.first} could not speak a clause, so ${this.slot} spoke the rest.`;
  }
}

/**
 * Make one clip; when the engine gives nothing, ask it once more before giving up. A stopped reply (`stale`) is
 * never asked again, and a clip that was made is returned as it is.
 */
export async function retryOnce<T>(
  make: () => Promise<T | null>,
  stale: () => boolean = () => false,
): Promise<T | null> {
  const first = await make();
  if (first !== null || stale()) return first;
  return make();
}
