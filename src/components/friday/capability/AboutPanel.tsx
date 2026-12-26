/** What an open item is: what it may do in plain words, where it came from, its sandbox check and what it needs. */
import type { ReactNode } from "react";
import { StatusPill } from "@/components/friday/ui";
import { permissionLines } from "../tools/tool-model";
import type { CapabilityView } from "./capability-model";

const listField = (values: string[]) => (values.length ? values.join(", ") : "—");

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 gap-y-0.5 py-1.5 sm:grid-cols-[9rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  );
}

export function AboutPanel({
  row,
  mayDo = permissionLines(row),
}: {
  row: CapabilityView;
  /** What it may do, where the kind knows more than its list row says. */
  mayDo?: readonly string[] | undefined;
}) {
  const check = row.verification;
  return (
    <dl className="divide-y divide-border/60 text-meta">
      <Field name="What it may do">
        <ul className="list-disc space-y-0.5 pl-4">
          {mayDo.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Field>
      {row.description && row.description !== row.summary ? (
        <Field name="Description">
          <span className="whitespace-pre-wrap">{row.description}</span>
        </Field>
      ) : null}
      <Field name="Source">
        {row.origin === "app" ? "Ships with FRIDAY" : "Added by you"}
        {row.version ? ` · v${row.version}` : ""}
        {row.source?.url ? ` · ${row.source.url}` : ""}
      </Field>
      <Field name="Sandbox check">
        {check ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusPill
              label={check.ok ? "passed" : "failed"}
              tone={check.ok ? "accent" : "destructive"}
            />
            {check.at ? (
              <span className="text-note text-muted-foreground">
                {new Date(check.at).toLocaleString()}
              </span>
            ) : null}
          </span>
        ) : row.origin === "app" ? (
          "ships tested with FRIDAY"
        ) : (
          "not run yet"
        )}
      </Field>
      <Field name="Permissions">{listField(row.permissions)}</Field>
      <Field name="Needs">{listField(row.requires)}</Field>
      <Field name="Approval prompt">{row.approvalPrompt || "—"}</Field>
      {row.aliases.length ? (
        <Field name="Also answers to">
          <span className="font-mono text-note">{row.aliases.join(", ")}</span>
        </Field>
      ) : null}
      <Field name="Folder">
        <span className="break-all font-mono text-note">{row.path || "—"}</span>
      </Field>
    </dl>
  );
}
