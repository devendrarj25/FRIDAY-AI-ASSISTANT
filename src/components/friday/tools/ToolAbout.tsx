/** What an open toolkit is: what it may do in plain words, where it came from, its sandbox check and what it needs. */
import type { ReactNode } from "react";
import { StatusPill } from "@/components/friday/ui";
import { permissionLines, type ToolkitView } from "./tool-model";

const listField = (values: string[]) => (values.length ? values.join(", ") : "—");

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 gap-y-0.5 py-1.5 sm:grid-cols-[9rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  );
}

export function ToolAbout({ tool }: { tool: ToolkitView }) {
  const check = tool.verification;
  return (
    <dl className="divide-y divide-border/60 text-meta">
      <Field name="What it may do">
        <ul className="list-disc space-y-0.5 pl-4">
          {permissionLines(tool).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Field>
      {tool.description && tool.description !== tool.summary ? (
        <Field name="Description">
          <span className="whitespace-pre-wrap">{tool.description}</span>
        </Field>
      ) : null}
      <Field name="Source">
        {tool.origin === "app" ? "Ships with FRIDAY" : "Added by you"}
        {tool.version ? ` · v${tool.version}` : ""}
        {tool.source?.url ? ` · ${tool.source.url}` : ""}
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
        ) : tool.origin === "app" ? (
          "ships tested with FRIDAY"
        ) : (
          "not run yet"
        )}
      </Field>
      <Field name="Permissions">{listField(tool.permissions)}</Field>
      <Field name="Needs">{listField(tool.requires)}</Field>
      <Field name="Approval prompt">{tool.approvalPrompt || "—"}</Field>
      {tool.aliases.length ? (
        <Field name="Also answers to">
          <span className="font-mono text-note">{tool.aliases.join(", ")}</span>
        </Field>
      ) : null}
      <Field name="Folder">
        <span className="break-all font-mono text-note">{tool.path || "—"}</span>
      </Field>
    </dl>
  );
}
