/**
 * The owner's yes at the approval gate. A change to FRIDAY herself is not allowed in silence while her last Brain check
 * got worse: then the owner is asked once more, with what got worse. Every place with an Allow button goes through here.
 */
import { askConfirm } from "../ask-owner";
import { SELF_CHANGE_KINDS, governance } from "./governance";

/** Allows a waiting item. False: the owner took the yes back, or the item no longer waits. */
export async function allowGateItem(id: string): Promise<boolean> {
  const item = governance.get(id);
  if (item?.stage !== "waiting-approval") return false;
  // The history of the Brain checks loads only for the change it speaks about, never with the first window.
  const worse = SELF_CHANGE_KINDS.has(item.kind)
    ? (await import("./bank-history")).latestRegressions()
    : [];
  if (
    worse.length &&
    !(await askConfirm({
      title: "Allow this change anyway?",
      lines: [item.title, `The last Brain check scored worse on: ${worse.slice(0, 5).join(", ")}.`],
      confirmLabel: "Allow anyway",
      destructive: true,
    }))
  )
    return false;
  governance.approve(id);
  return true;
}
