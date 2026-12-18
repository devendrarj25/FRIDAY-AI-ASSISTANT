import { toast } from "sonner";
import { ModelPanel } from "../ModelPanel";
import { Button } from "@/components/ui/button";
import {
  explainChoice,
  probeOwnerMessage,
  refreshOwnerMessage,
  signupGuide,
} from "@/lib/friday/free-board";

/** Free cloud models: how FRIDAY picks them and where to sign up. */
export function FreeModels() {
  return (
    <ModelPanel
      title="Free models"
      actions={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => toast(refreshOwnerMessage())}>
            Refresh free list
          </Button>
          <Button size="sm" variant="outline" onClick={() => toast(probeOwnerMessage())}>
            Test my free models
          </Button>
        </div>
      }
    >
      <p className="text-xs text-muted-foreground">{explainChoice("chat")}</p>
      <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
        {signupGuide().map((row) => (
          <li key={row.id}>
            <a className="underline" href={row.href} target="_blank" rel="noreferrer">
              {row.label}
            </a>
            <span> — {row.dataUse}</span>
          </li>
        ))}
      </ul>
    </ModelPanel>
  );
}
