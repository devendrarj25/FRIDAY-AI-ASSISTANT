/**
 * The prompts of the MCP servers the owner connected. A server is started only when its prompts are asked for. What it
 * offers is a text from outside: it is shown first, and used or kept only when the owner says so.
 */
import { useCallback, useEffect, useState } from "react";
import { Loader2, Plug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { askText } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import type { SavedPrompt } from "@/lib/friday/prompt-library";
import { plain } from "@/lib/friday/brain/section-words";

type Offered = {
  name: string;
  title: string;
  description: string;
  inputs: { name: string; required: boolean }[];
};
type Server = { id: string; name: string; enabled?: boolean };
type Read =
  { state: "reading" } | { state: "read"; prompts: Offered[] } | { state: "failed"; error: string };
type Desk = {
  listMcpServers?: () => Promise<{ ok: boolean; servers?: Server[]; error?: string }>;
  mcpServerExtras?: (id: string) => Promise<{ ok: boolean; prompts?: Offered[]; error?: string }>;
  readMcpExtra?: (
    id: string,
    wanted: { prompt: string; args: Record<string, string> },
  ) => Promise<{ ok: boolean; text?: string; error?: string }>;
};
const desk = () => window.friday as unknown as Desk | undefined;
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ServerPrompts({
  onUse,
  onConnect,
  saved,
}: {
  /** Opens the text as a new prompt of the owner, to read, change and keep. */
  onUse: (prompt: Partial<SavedPrompt>) => void;
  onConnect: () => void;
  saved: readonly SavedPrompt[];
}) {
  const [servers, setServers] = useState<Server[] | null>(null);
  const [error, setError] = useState("");
  const [reads, setReads] = useState<Readonly<Record<string, Read>>>({});
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const answer = await desk()?.listMcpServers?.();
      if (!answer?.ok) throw new Error(answer?.error || "The servers could not be read.");
      setServers(answer.servers ?? []);
    } catch (failure) {
      setError(reason(failure));
    }
  }, []);
  useEffect(() => deferEffect(() => void load()), [load]);

  const read = async (server: Server) => {
    const put = (next: Read) => setReads((now) => ({ ...now, [server.id]: next }));
    put({ state: "reading" });
    try {
      const answer = await desk()?.mcpServerExtras?.(server.id);
      if (!answer?.ok) throw new Error(answer?.error || "The server did not answer.");
      put({ state: "read", prompts: answer.prompts ?? [] });
    } catch (failure) {
      put({ state: "failed", error: reason(failure) });
    }
  };

  const take = async (server: Server, prompt: Offered) => {
    const args: Record<string, string> = {};
    for (const input of prompt.inputs) {
      const value = await askText({
        title: prompt.title || prompt.name,
        label: `${input.name}${input.required ? "" : " (may stay empty)"}`,
        lines: [`${server.name} asks for this to write the prompt.`],
        confirmLabel: "Next",
        optional: !input.required,
      });
      if (value === null) return;
      if (value.trim()) args[input.name] = value.trim();
    }
    setBusy(`${server.id}/${prompt.name}`);
    try {
      const answer = await desk()?.readMcpExtra?.(server.id, { prompt: prompt.name, args });
      if (!answer?.ok || !answer.text?.trim())
        throw new Error(answer?.error || "The server gave no text for it.");
      onUse({
        name: (prompt.title || prompt.name).slice(0, 80),
        about: `From ${server.name}: ${prompt.description || prompt.name}`.slice(0, 200),
        // A server's text fills nothing in by itself: its braces are only braces.
        text: answer.text.replace(/\{(?=clipboard|snippet|uuid)/g, "{ "),
        category: "mine",
        material: "maybe",
      });
    } catch (failure) {
      toast.error(reason(failure));
    } finally {
      setBusy("");
    }
  };

  if (error)
    return (
      <ErrorState title="The servers could not be read" error={error} onRetry={() => void load()} />
    );
  if (!servers) return <LoadingState label="Looking for connected servers…" rows={3} />;
  const on = servers.filter((server) => server.enabled !== false);
  if (!on.length)
    return (
      <EmptyState
        icon={Plug}
        title="No MCP server is connected"
        hint="A server you connect can bring prompts of its own. They show here."
        action={
          <Button size="sm" variant="outline" onClick={onConnect}>
            Connect a server
          </Button>
        }
      />
    );
  return (
    <ul className="divide-y divide-border/60">
      {on.map((server) => {
        const got = reads[server.id];
        return (
          <li key={server.id} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-foreground">{server.name}</p>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={got?.state === "reading"}
                title="Starts the server when it is not running"
                onClick={() => void read(server)}
              >
                {got?.state === "reading" ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {got?.state === "read" ? "Read again" : "Read its prompts"}
              </Button>
            </div>
            {got?.state === "failed" ? (
              <p role="alert" className="text-xs text-warning">
                {got.error}
              </p>
            ) : null}
            {got?.state === "read" && !got.prompts.length ? (
              <p className="text-note text-muted-foreground">This server offers no prompts.</p>
            ) : null}
            {got?.state === "read" && got.prompts.length ? (
              <ul className="space-y-1">
                {got.prompts.map((prompt) => {
                  const kept = saved.some(
                    (one) => plain(one.name) === plain(prompt.title || prompt.name),
                  );
                  return (
                    <li
                      key={prompt.name}
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm text-foreground">
                          {prompt.title || prompt.name}
                        </p>
                        <p className="break-words text-note text-muted-foreground">
                          {prompt.description || "It says nothing about itself."}
                          {prompt.inputs.length
                            ? ` Asks for ${prompt.inputs.map((one) => one.name).join(", ")}.`
                            : ""}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className={SMALL_BUTTON}
                        disabled={Boolean(busy)}
                        aria-label={`Read ${prompt.title || prompt.name} and keep it`}
                        onClick={() => void take(server, prompt)}
                      >
                        {busy === `${server.id}/${prompt.name}` ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : null}
                        {kept ? "Read again" : "Read and keep"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
