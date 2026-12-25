/** Shows the question `askConfirm` or `askText` put in line, and gives the keyboard back to where it was. */
import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from "react";
import { ownerQuestions } from "@/lib/friday/ask-owner";

const OwnerQuestionDialog = lazy(() => import("@/components/friday/OwnerQuestionDialog"));

export function OwnerQuestionHost() {
  const question = useSyncExternalStore(ownerQuestions.subscribe, ownerQuestions.get, () => null);
  const askedFrom = useRef<HTMLElement | null>(null);
  const open = question !== null;
  useEffect(() => ownerQuestions.attach(), []);
  useEffect(
    // Read when the question arrives, before its dialog takes the focus.
    () =>
      ownerQuestions.subscribe(() => {
        if (askedFrom.current || !ownerQuestions.get()) return;
        const from = document.activeElement;
        askedFrom.current = from instanceof HTMLElement && from !== document.body ? from : null;
      }),
    [],
  );
  useEffect(() => {
    if (!open) return;
    return () => {
      const back = askedFrom.current;
      askedFrom.current = null;
      window.setTimeout(() => {
        if (back?.isConnected) back.focus();
      }, 0);
    };
  }, [open]);

  if (!question) return null;
  return (
    <Suspense fallback={null}>
      <OwnerQuestionDialog key={question.id} question={question} />
    </Suspense>
  );
}
