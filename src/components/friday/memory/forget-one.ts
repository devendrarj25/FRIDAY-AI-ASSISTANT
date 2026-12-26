import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { forgetRow, type MemoryRow } from "./memory-rows";

/** Forgets one, with the way back in the notice. One without a way back is asked about first. */
export async function forgetOne(row: MemoryRow): Promise<boolean> {
  if (
    row.sensitive &&
    !(await askConfirm({
      title: "Forget this private memory?",
      lines: ["Its words are in the vault of this PC. Once forgotten they cannot be brought back."],
      confirmLabel: "Forget",
      destructive: true,
    }))
  )
    return false;
  const back = forgetRow(row);
  toast.success(`Forgotten: ${row.title.slice(0, 60)}`, {
    ...(back
      ? {
          action: {
            label: "Undo",
            onClick: () =>
              void back().then((ok) =>
                ok
                  ? toast.success("Back in memory")
                  : toast.error("It was not kept again: off the record is on."),
              ),
          },
        }
      : {}),
  });
  return true;
}
