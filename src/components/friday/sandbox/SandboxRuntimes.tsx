/** The programs a project may need (Node.js, Python, Go and more): which are on this PC, and the way to get the rest. */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Download, Loader2, Package, PackageOpen, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  StatusPill,
} from "@/components/friday/ui";
import { cn } from "@/lib/utils";
import { plainReason, sortedRuntimes } from "./sandbox-model";
import type { Sandbox } from "./use-sandbox";

export function SandboxRuntimes({ sandbox }: { sandbox: Sandbox }) {
  const [show, setShow] = useState("all");
  const { runtime, summary, progress } = sandbox;
  const tools = sortedRuntimes(runtime?.tools ?? []);
  const here = tools.filter((tool) => tool.ok);
  const rows = show === "ready" ? here : show === "missing" ? tools.filter((t) => !t.ok) : tools;
  return (
    <HudPanel
      title="Runtime"
      icon={Package}
      hint={runtime ? `${here.length} of ${tools.length} on this PC` : "looking"}
      actions={
        <>
          <Button asChild size="sm" variant="ghost">
            <Link to="/install-manager">
              <PackageOpen className="size-3.5" /> Install Manager
            </Link>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={sandbox.busy("runtimes")}
            onClick={() => sandbox.detectRuntimes()}
          >
            <RefreshCw className={cn("size-3.5", sandbox.busy("runtimes") && "animate-spin")} />{" "}
            Detect
          </Button>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <FilterTabs
          label="Show runtimes"
          value={show}
          onChange={setShow}
          tabs={[
            { key: "all", label: `All (${tools.length})` },
            { key: "ready", label: `Ready (${here.length})` },
            { key: "missing", label: `Missing (${tools.length - here.length})` },
          ]}
        />
        <p className="min-w-0 truncate text-meta text-muted-foreground" title={summary?.base}>
          Sandbox folder: {summary?.base ?? "not read yet"}
        </p>
      </div>
      {runtime === null ? (
        <LoadingState label="Looking for programs on this PC…" rows={5} />
      ) : !tools.length ? (
        <EmptyState title="The programs could not be read" hint="Press Detect to look again." />
      ) : (
        <DataTable
          pinLast
          columns={["Program", "State", "Version", "Do"]}
          rowKey={(index) => rows[index]?.id ?? index}
          rows={rows.map((tool) => {
            const busy = sandbox.busy(`runtime:${tool.id}`);
            return [
              <span key="n" className="text-xs text-foreground">
                {tool.label}
              </span>,
              <StatusPill
                key="s"
                label={tool.ok ? "ready" : tool.required ? "needed" : "optional dev tool"}
                tone={tool.ok ? "accent" : tool.required ? "warning" : "muted"}
              />,
              <span key="v" className="text-meta text-muted-foreground" title={tool.path ?? ""}>
                {busy && progress?.id === tool.id ? progress.text : plainReason(tool.detail)}
              </span>,
              tool.ok ? (
                <span key="d" className="text-meta text-muted-foreground">
                  —
                </span>
              ) : (
                <Button
                  key="d"
                  size="sm"
                  variant="outline"
                  className="h-7"
                  disabled={busy}
                  aria-label={`Install ${tool.label}`}
                  title={`From ${tool.source}`}
                  onClick={() => sandbox.installRuntime(tool.id, tool.label)}
                >
                  {busy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Download className="size-3.5" />
                  )}
                  {busy ? "Installing…" : "Install"}
                </Button>
              ),
            ];
          })}
        />
      )}
    </HudPanel>
  );
}
