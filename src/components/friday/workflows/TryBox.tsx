/** Under "Create and test", while no workflow is open: pick one, then preview or run it here. */
import { useState } from "react";
import type { Page } from "../capability/capability-config";
import { SELECT_CLASS } from "../tools/tool-args";
import { RunPanel } from "./RunPanel";
import type { WorkflowsExtra } from "./use-workflows-page";

export function TryBox({ page }: { page: Page<WorkflowsExtra> }) {
  const [id, setId] = useState("");
  const { packs, packFor, runs, links } = page.extra;
  const pack = packFor(id);
  return (
    <div className="space-y-3">
      <label className="flex flex-wrap items-center gap-2 text-meta">
        <span className="label-xs text-muted-foreground">Try one</span>
        <select
          aria-label="Workflow to try"
          value={id}
          disabled={!page.supported}
          className={`${SELECT_CLASS} max-w-[20rem]`}
          onChange={(event) => setId(event.target.value)}
        >
          <option value="">Pick a workflow</option>
          {packs.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </select>
      </label>
      {pack ? (
        <RunPanel key={id} pack={pack} runs={runs} supported={page.supported} links={links} />
      ) : (
        <p className="text-note text-muted-foreground">
          A preview says what each step would do and changes nothing. A real run asks you once
          before it changes anything.
        </p>
      )}
    </div>
  );
}
