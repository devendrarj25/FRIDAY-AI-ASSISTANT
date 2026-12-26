/**
 * Files a change with the approval gate and answers as soon as it is known what happens: it is done (or refused), or it
 * waits for the owner. `governance.submit` itself answers only after his decision, which can be hours later, so a page
 * that waited for it would stand still with its buttons off.
 */
import { governance, type GovAction, type GovItem } from "./governance";

export type GateAnswer = {
  /** It stands in the list of approvals now. */
  waiting: boolean;
  /** The item as it is now. */
  item: GovItem;
  /** The item after the decision and the work; the same as `item` when it did not have to wait. */
  settled: Promise<GovItem>;
};

/** The approvals this window waits for. One from before a restart is not here: a yes to it starts nothing. */
const live = new Set<string>();
export const isGateLive = (id: string): boolean => live.has(id);

export function submitGate(action: GovAction): Promise<GateAnswer> {
  return new Promise((resolve, reject) => {
    const before = new Set(governance.getSnapshot().items.map((item) => item.id));
    let settled: Promise<GovItem> | null = null;
    let done = false;
    const look = () => {
      const mine = governance
        .getSnapshot()
        .items.find(
          (item) =>
            !before.has(item.id) &&
            item.title === action.title &&
            item.stage === "waiting-approval",
        );
      if (!mine || !settled || done) return;
      done = true;
      off();
      live.add(mine.id);
      const gone = () => void live.delete(mine.id);
      settled.then(gone, gone);
      resolve({ waiting: true, item: mine, settled });
    };
    const off = governance.subscribe(look);
    settled = governance.submit(action);
    settled.then(
      (item) => {
        off();
        if (!done) resolve({ waiting: false, item, settled: Promise.resolve(item) });
        done = true;
      },
      (failure) => {
        off();
        if (!done) reject(failure);
        done = true;
      },
    );
    look();
  });
}
