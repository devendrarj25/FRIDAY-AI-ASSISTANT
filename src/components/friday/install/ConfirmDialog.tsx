import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";

/** One question the owner answers before anything runs: the words, the yes, and (optionally) an explicit no. */
export type Confirm = {
  title: string;
  lines: string[];
  confirmLabel: string;
  /** Removes or resets something: the yes is drawn as a destructive button. */
  destructive?: boolean;
  run: () => void;
  /** A second way to say yes, with its own button ("Remove with its data"). */
  also?: { label: string; run: () => void };
  /** Runs on its own no button ("Decline": a job that waits for the OK is declined). Closing the dialog any other way changes nothing. */
  decline?: { label: string; run: () => void };
};

/** The page's one confirmation dialog, on the shared AlertDialog (the same one "Downloads for this PC" uses). */
export function ConfirmDialog({
  pending,
  onClose,
}: {
  pending: Confirm | null;
  onClose: () => void;
}) {
  return (
    <AlertDialog open={pending !== null} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-1.5">
              {pending?.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            onClick={() => {
              const decline = pending?.decline?.run;
              onClose();
              decline?.();
            }}
          >
            {pending?.decline?.label ?? "Cancel"}
          </AlertDialogCancel>
          {pending?.also ? (
            <AlertDialogAction
              className={buttonVariants({ variant: "outline" })}
              onClick={() => {
                const run = pending.also?.run;
                onClose();
                run?.();
              }}
            >
              {pending.also.label}
            </AlertDialogAction>
          ) : null}
          <AlertDialogAction
            className={
              pending?.destructive ? buttonVariants({ variant: "destructive" }) : undefined
            }
            onClick={() => {
              const run = pending?.run;
              onClose();
              run?.();
            }}
          >
            {pending?.confirmLabel ?? "OK"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
