/** What was applied from the sandbox to FRIDAY's own source, and everything that happened here. */
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Boxes, Loader2, RotateCcw } from "lucide-react";
import { Github } from "@/components/friday/icons/github";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { HUB_ADDRESS } from "@/lib/friday/hub-sections";
import { historyWord } from "./sandbox-model";
import type { Sandbox } from "./use-sandbox";

const time = (at?: number) => (at ? new Date(at).toLocaleString() : "—");

export function SandboxHistory({ sandbox }: { sandbox: Sandbox }) {
  const navigate = useNavigate();
  const applies = sandbox.summary?.applies ?? [];
  const history = sandbox.summary?.history ?? [];
  const nameOf = (id?: string) =>
    id ? (sandbox.projects.find((project) => project.id === id)?.name ?? id) : "—";
  const toHub = async (row: (typeof applies)[number]) => {
    if (!(await sandbox.toHub(row))) return;
    toast.success("It is a change set in Friday Hub now.", {
      action: {
        label: "Open it",
        onClick: () => void navigate(HUB_ADDRESS.link({ section: "changes" }) as never),
      },
    });
  };
  return (
    <>
      <HudPanel title="Applied upgrades" hint="roll back restores the exact previous files">
        {applies.length ? (
          <ul className="space-y-1.5">
            {applies.map((row) => (
              <li
                key={row.applyId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-border bg-surface px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-foreground">
                    {nameOf(row.projectId)}
                    {row.rolledBackAt ? <StatusPill label="rolled back" tone="muted" /> : null}
                  </p>
                  <p
                    className="truncate text-meta text-muted-foreground"
                    title={(row.files ?? []).join("\n")}
                  >
                    {row.files?.length ?? 0} file(s) · {time(row.at)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={Boolean(row.rolledBackAt) || sandbox.busy(`hub:${row.applyId}`)}
                    title="Give it a branch and a pull request in Friday Hub"
                    onClick={() => toHub(row)}
                  >
                    <Github className="size-3.5" /> To Friday Hub
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={Boolean(row.rolledBackAt) || sandbox.busy(`rollback:${row.applyId}`)}
                    title={row.rolledBackAt ? `Rolled back ${time(row.rolledBackAt)}` : undefined}
                    onClick={() => sandbox.rollback(row)}
                  >
                    {sandbox.busy(`rollback:${row.applyId}`) ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="size-3.5" />
                    )}
                    Rollback
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Boxes}
            title="Nothing applied yet"
            hint="Compare a project with FRIDAY's source under Projects, Proposed changes, and approve the files."
          />
        )}
      </HudPanel>
      <HudPanel title="Sandbox history" hint="kept across restarts">
        {history.length ? (
          <DataTable
            step={20}
            columns={["When", "What", "Project", "Detail"]}
            rows={history.map((entry) => [
              <span key="t" className="whitespace-nowrap text-meta text-muted-foreground">
                {time(entry.at)}
              </span>,
              <span key="k" className="flex items-center gap-2 text-xs text-foreground">
                {historyWord(entry.kind)}
                {entry.ok === false ? <StatusPill label="failed" tone="destructive" /> : null}
              </span>,
              <span key="p" className="text-xs text-muted-foreground">
                {nameOf(entry.projectId)}
              </span>,
              <span key="d" className="text-meta text-muted-foreground">
                {entry.detail ?? ""}
              </span>,
            ])}
          />
        ) : (
          <EmptyState title="No sandbox activity yet." />
        )}
      </HudPanel>
    </>
  );
}
