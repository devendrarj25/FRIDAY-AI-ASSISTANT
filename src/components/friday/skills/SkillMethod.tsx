/** The method of an instruction skill (SKILL.md) as FRIDAY reads it: a part at a time, its files, and its scripts. */
import { useCallback, useEffect, useState } from "react";
import { BookOpen, FileText, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { TIER_TONE, type Tier } from "@/components/friday/tools/tool-model";
import { deferEffect } from "@/lib/friday/defer-effect";
import { askSkill, scriptWords } from "./skill-test";

interface Method {
  instructions: string;
  left?: string[];
  references?: { path: string; title?: string; tokens: number }[];
  scripts?: { path: string; language: string; risk: Tier; runnable: boolean }[];
  asksFor?: string[];
}

interface Opened {
  title: string;
  text: string;
  ok: boolean;
}

export function SkillMethod({ id, onRan }: { id: string; onRan: () => void }) {
  const [method, setMethod] = useState<Method | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [args, setArgs] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const answer = await askSkill(id, {});
      if (answer.ok && answer.value) {
        setMethod(answer.value as unknown as Method);
        setError(null);
      } else setError(answer.error || "The method could not be read.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The method could not be read.");
    }
  }, [id]);
  useEffect(() => deferEffect(() => void load()), [load]);

  const open = async (title: string, input: Record<string, unknown>) => {
    setBusy(title);
    try {
      const answer = await askSkill(id, input);
      const { text, output } = (answer.value ?? {}) as Record<string, unknown>;
      setOpened({
        title,
        ok: answer.ok === true,
        text: answer.ok
          ? String(text ?? output ?? "") || "It printed nothing."
          : answer.error || "That did not work.",
      });
      if (input["script"]) onRan();
    } catch (failure) {
      setOpened({
        title,
        ok: false,
        text: failure instanceof Error ? failure.message : "That did not work.",
      });
    } finally {
      setBusy(null);
    }
  };

  if (error)
    return (
      <ErrorState title="The method could not be read" error={error} onRetry={() => void load()} />
    );
  if (!method) return <LoadingState label="Opening the method…" rows={4} />;
  return (
    <div className="space-y-4 text-meta">
      <pre
        tabIndex={0}
        aria-label="The method"
        className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 bg-background p-3 text-data-sm leading-relaxed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {method.instructions}
      </pre>
      {method.left?.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">More parts</h3>
          <div className="flex flex-wrap gap-1.5">
            {method.left.map((section) => (
              <Button
                key={section}
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy !== null}
                onClick={() => open(section, { section })}
              >
                <BookOpen className="size-3" />
                {section}
              </Button>
            ))}
          </div>
        </section>
      ) : null}
      {method.references?.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">Its files</h3>
          <div className="flex flex-wrap gap-1.5">
            {method.references.map((file) => (
              <Button
                key={file.path}
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                title={file.path}
                disabled={busy !== null}
                onClick={() => open(file.title || file.path, { reference: file.path })}
              >
                <FileText className="size-3" />
                {file.title || file.path}
              </Button>
            ))}
          </div>
        </section>
      ) : null}
      {method.scripts?.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">Its scripts</h3>
          <ul className="divide-y divide-border/60">
            {method.scripts.map((script) => (
              <li key={script.path} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="font-mono text-xs text-foreground">{script.path}</span>
                <StatusPill label={script.risk} tone={TIER_TONE[script.risk]} />
                {script.runnable ? (
                  <span className="ml-auto flex items-center gap-1.5">
                    <Input
                      aria-label={`Words after ${script.path}`}
                      placeholder="Its arguments"
                      value={args[script.path] ?? ""}
                      onChange={(event) =>
                        setArgs((all) => ({ ...all, [script.path]: event.target.value }))
                      }
                      className="h-7 w-44 font-mono text-xs"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      disabled={busy !== null}
                      aria-label={`Run ${script.path}`}
                      onClick={() =>
                        open(script.path, {
                          script: script.path,
                          args: scriptWords(args[script.path] ?? ""),
                        })
                      }
                    >
                      {busy === script.path ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Play className="size-3" />
                      )}
                      Run
                    </Button>
                  </span>
                ) : (
                  <span className="text-note text-muted-foreground">
                    A shell script: FRIDAY runs only JavaScript and Python.
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {method.asksFor?.length ? (
        <p className="text-note text-muted-foreground">
          It names these tools: {method.asksFor.join(", ")}. A method cannot allow itself anything;
          each still asks as always.
        </p>
      ) : null}
      {opened ? (
        <section className="space-y-1.5" role="region" aria-label={opened.title}>
          <h3 className="label-xs text-primary">{opened.title}</h3>
          <pre
            className={`max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 bg-background p-2 text-data-sm leading-relaxed ${opened.ok ? "" : "text-destructive"}`}
          >
            {opened.text}
          </pre>
        </section>
      ) : null}
    </div>
  );
}
