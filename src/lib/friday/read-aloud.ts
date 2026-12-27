/**
 * "Sunao": the press on an answer. The voice session loads after the first frame (assistant-live.ts), so a press that
 * comes earlier waits for it instead of doing nothing.
 */
import { assistantLive } from "./assistant-live";

type Session = NonNullable<ReturnType<typeof assistantLive.engine>>;

function withSession(run: (session: Session) => void): void {
  const now = assistantLive.engine();
  if (now) {
    run(now);
    return;
  }
  const off = assistantLive.subscribe(() => {
    const session = assistantLive.engine();
    if (!session) return;
    queueMicrotask(() => off());
    run(session);
  });
}

/** Read this answer aloud, or stop when it is the one being read. */
export const pressSunao = (id: string, text: string, privateAnswer = false): void =>
  withSession((session) => session.readAloud(id, text, { private: privateAnswer }));

/** The pointer is on the button: her voice is loaded before the press. */
export const warmSunao = (): void => assistantLive.engine()?.warmReadAloud();
