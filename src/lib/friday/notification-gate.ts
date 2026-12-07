/**
 * FRIDAY · notification gate (renderer side)
 *
 * Connects the pure `NoticeGate` to the real boot screen and the main process's start-up flow. Nothing user-facing
 * (popup, bell row, badge, system notification) happens until the boot screen has gone AND the start-up flow has
 * reported its background stages over. While it is closed the notification store holds what arrives in memory; when it
 * opens the store releases it through the normal rules and the wiring runs one settle scan.
 */

import { isDesktopApp, whenBootDone } from "./desktop";
import { NoticeGate } from "./notification-policy";
import { notifications } from "./notifications";
import { onStartupReport } from "./startup";

/** If the start-up flow never reports its end, notices open anyway this long after the boot screen (ms). */
export const STARTUP_FALLBACK_MS = 90_000;

export const noticeGate = new NoticeGate(isDesktopApp());

let started = false;

/** Idempotent. Holds the store at once, releases it when the gate opens. */
export function startNoticeGate(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  if (!noticeGate.isOpen) notifications.hold();
  noticeGate.whenOpen(() => notifications.release());
  whenBootDone(() => {
    noticeGate.markBootDone();
    if (!noticeGate.isOpen) {
      setTimeout(() => noticeGate.markStartup({}), STARTUP_FALLBACK_MS);
    }
  });
  if (isDesktopApp()) onStartupReport((state) => noticeGate.markStartup(state));
}
