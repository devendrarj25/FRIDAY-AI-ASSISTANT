/** Why a list could not be read, with the way to try again. */
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "../tools/tool-button";

export function DeviceNote({ text, onRetry }: { text: string | null; onRetry: () => void }) {
  if (!text) return null;
  return (
    <p role="status" className="mb-3 flex flex-wrap items-center gap-2 text-xs text-warning">
      <span className="min-w-0 break-words">{text}</span>
      <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={onRetry}>
        Retry
      </Button>
      {/Install Manager/i.test(text) ? (
        <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
          <Link to="/install-manager">Open Install Manager</Link>
        </Button>
      ) : null}
    </p>
  );
}
