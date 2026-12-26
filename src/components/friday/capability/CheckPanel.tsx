/** "Check it": runs the sandbox check of an item (check-item.ts) and shows each thing that was checked. */
import { useState, type ReactNode } from "react";
import { Check, FlaskConical, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { checkItem, type CheckedKind, type CheckLine, type CheckResult } from "./check-item";
import { useWords } from "./words";

export function CheckPanel({
  id,
  kind,
  supported,
  more,
  children,
}: {
  id: string;
  kind: CheckedKind;
  supported: boolean;
  /** Checks of the page itself, run after the sandbox one. */
  more?: () => Promise<CheckLine[]>;
  children?: ReactNode;
}) {
  const words = useWords();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      const first = await checkItem(id, kind);
      const own = more ? await more() : [];
      setResult({
        ...first,
        ok: first.ok && own.every((line) => line.ok),
        checks: [...first.checks, ...own],
      });
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : "The check broke off.";
      setResult({ ok: false, checks: [], error, ms: 0 });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-2 text-meta">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="label-xs text-primary">Check it</h3>
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={!supported || busy}
          onClick={() => void run()}
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <FlaskConical className="size-3.5" />
          )}
          Run its check
        </Button>
        {result ? (
          <span role="status" className="flex items-center gap-2 text-note text-muted-foreground">
            <StatusPill
              label={result.ok ? "passed" : "not passed"}
              tone={result.ok ? "accent" : "destructive"}
            />
            {result.checks.filter((line) => line.ok).length} of {result.checks.length} ok
            {result.ms ? <span className="font-mono">{result.ms} ms</span> : null}
          </span>
        ) : null}
      </div>
      <p className="text-note text-muted-foreground">
        A copy of this {words.one} runs its own examples in a throwaway folder with sample files.
        Nothing of yours is read or changed.
      </p>
      {children}
      {result?.checks.length ? (
        <ul className="divide-y divide-border/60" aria-label="What was checked">
          {result.checks.map((line, i) => (
            <li key={`${i}-${line.name}`} className="flex items-start gap-2 py-1.5">
              {line.ok ? (
                <Check className="mt-0.5 size-3.5 shrink-0 text-accent" aria-label="ok" />
              ) : (
                <X className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-label="not ok" />
              )}
              <span className="min-w-0 break-words text-foreground">
                {line.name}
                {line.detail ? (
                  <span className="text-muted-foreground">: {line.detail}</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {result && !result.ok && !result.checks.some((line) => !line.ok) ? (
        <p className="whitespace-pre-wrap break-words text-destructive">{result.error}</p>
      ) : null}
    </section>
  );
}
