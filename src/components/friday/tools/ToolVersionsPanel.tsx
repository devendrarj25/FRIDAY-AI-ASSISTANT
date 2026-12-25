/**
 * The versions of a tool the owner added: the one that is live, the older ones main keeps, each with what is different
 * and Roll back, and, for a tool that came from an online source, whether that source has a newer one.
 */
import { useCallback, useEffect, useState } from "react";
import { Download, History, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import {
  checkToolUpdate,
  toolPackVersions,
  type ToolPackVersion,
  type ToolUpdateCheck,
} from "@/lib/friday/brain/tool-forge";
import { deferEffect } from "@/lib/friday/defer-effect";
import { diffLines, rollBackLines } from "./tool-authoring";
import type { ToolkitView } from "./tool-model";
import type { ToolLifecycle } from "./use-tool-lifecycle";

/** Sources that can be asked again; a file from this PC cannot. */
const ONLINE = /^(?:git|github|url|marketplace)$/i;

export function ToolVersionsPanel({
  tool,
  supported,
  lifecycle,
}: {
  tool: ToolkitView;
  supported: boolean;
  lifecycle: ToolLifecycle;
}) {
  const [versions, setVersions] = useState<ToolPackVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<ToolUpdateCheck | null>(null);

  const load = useCallback(async () => {
    const result = await toolPackVersions(tool.id);
    if (result.ok) {
      setVersions(result.versions);
      setError(null);
    } else setError(result.error || "The versions could not be read.");
  }, [tool.id]);
  useEffect(() => deferEffect(() => void load()), [load, tool.version, tool.verification?.at]);

  const online = tool.source !== null && ONLINE.test(tool.source.type);
  const check = async () => {
    setChecking(true);
    try {
      setFound(await checkToolUpdate(tool.id));
    } finally {
      setChecking(false);
    }
  };
  const changes = diffLines(found?.diff);
  const busy = lifecycle.working(tool.id, "update") || lifecycle.working(tool.id, "rollback");
  return (
    <div className="space-y-3 text-meta">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill label="live" tone="accent" />
        <span className="font-mono text-foreground">v{tool.version || "1.0.0"}</span>
        <span className="min-w-0 break-all text-note text-muted-foreground">
          {tool.source?.url
            ? `from ${tool.source.url}${tool.source.ref ? ` at ${tool.source.ref.slice(0, 12)}` : ""}`
            : "written or added on this PC"}
        </span>
        {online ? (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto h-7 px-2 text-note"
            disabled={!supported || checking || busy}
            onClick={() => check()}
          >
            {checking ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Check for update
          </Button>
        ) : null}
      </div>
      {online ? null : (
        <p className="text-note text-muted-foreground">
          This tool has no online source, so there is nothing to check for a newer version.
        </p>
      )}
      {found ? (
        <div role="status" className="space-y-1.5 rounded-ctl border border-primary/20 p-3">
          {!found.ok ? (
            <p className="break-words text-destructive">
              {found.error || "The source could not be read."}
            </p>
          ) : found.available ? (
            <>
              <p className="text-foreground">
                v{found.latest} is available. You have v{found.current || tool.version}.
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-note text-muted-foreground">
                {(changes.length
                  ? changes
                  : ["Same actions, risks and permissions; only the code changed."]
                ).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <Button
                size="sm"
                className="h-7 px-2 text-note"
                disabled={busy}
                onClick={() =>
                  lifecycle.update(tool, changes, () => {
                    setFound(null);
                    void load();
                  })
                }
              >
                {lifecycle.working(tool.id, "update") ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Download className="size-3.5" />
                )}
                Update
              </Button>
            </>
          ) : (
            <p className="text-foreground">You have the newest version of its source.</p>
          )}
        </div>
      ) : null}
      {error ? (
        <ErrorState
          title="The versions could not be read"
          error={error}
          onRetry={() => void load()}
        />
      ) : versions === null ? (
        <LoadingState label="Reading the versions…" rows={3} />
      ) : versions.length ? (
        <ul className="divide-y divide-border/60" aria-label={`Older versions of ${tool.name}`}>
          {versions.map((v) => {
            const lines = rollBackLines(tool, v);
            return (
              <li key={v.stamp} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-foreground">v{v.version || "?"}</span>
                    <span className="text-note text-muted-foreground">
                      {new Date(v.at).toLocaleString()}
                    </span>
                  </p>
                  {v.reason ? <p className="text-note text-muted-foreground">{v.reason}</p> : null}
                  {lines.map((line) => (
                    <p key={line} className="text-note text-warning">
                      {line}
                    </p>
                  ))}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-note"
                  disabled={!supported || busy}
                  onClick={() => lifecycle.rollBack(tool, v, lines, () => void load())}
                >
                  <RotateCcw className="size-3" />
                  Roll back
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          icon={History}
          title="No older version yet"
          hint="Each save or update keeps the version before it here, the newest five."
        />
      )}
    </div>
  );
}
