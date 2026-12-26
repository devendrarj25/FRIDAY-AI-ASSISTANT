import { useState } from "react";
import { FolderOpen, Plus, TriangleAlert, X } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/friday/ask-owner";
import type { ModelImportItem } from "@/lib/friday/desktop";
import { checkSupport, ownModelSpec, type SystemProfile } from "@/lib/friday/model-catalog";
import { fitChip, fitFromSupport } from "@/lib/friday/model-chips";
import { formatGb, models as engine } from "@/lib/friday/models-engine";
import { SELECT_CLASS } from "../chat/chat-bits";
import { ModelChipPill } from "../ModelChipPill";

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * One thing the owner picked, before anything is copied: what it is, whether it fits this PC, and which program will
 * run it. The table that decides is config/model-runners.json. A file nothing here runs says why; the ones that can run
 * code when they are opened are added only after his yes.
 */
export function ImportCard({
  item,
  name,
  system,
  onDone,
  onLook,
  onVoice,
}: {
  item: ModelImportItem;
  /** The display name he typed, or "". */
  name: string;
  system: SystemProfile;
  onDone: () => void;
  /** Look at another path instead (the folder a lone weight file lies in). */
  onLook: (path: string) => void;
  onVoice: () => void;
}) {
  const [choice, setChoice] = useState(item.choice || "");
  const [runner, setRunner] = useState(item.runners?.[0]?.id ?? "");
  const title = name || item.name || fileName(item.path);

  if (!item.ok) {
    return (
      <li data-import-look="refused" className="hud-tile space-y-1.5 rounded-surface p-3">
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 break-words text-sm">{fileName(item.path)}</p>
          <Button size="sm" variant="ghost" aria-label={`Put ${title} away`} onClick={onDone}>
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <p className="text-meta text-warning">{item.error}.</p>
        {item.sound ? (
          <Button size="sm" variant="outline" onClick={onVoice}>
            Open Settings &gt; Voice
          </Button>
        ) : null}
      </li>
    );
  }

  const picked = item.choices?.find((one) => one.path === choice);
  const sizeGb = (picked?.bytes ?? item.bytes ?? 0) / 1024 ** 3;
  const support = checkSupport(
    ownModelSpec({ provider: "ollama", tag: title, sizeGb, kind: item.kind }),
    system,
  );
  const fit = fitFromSupport(support.level);
  const chosen = item.runners?.find((one) => one.id === runner);
  const refused = item.stores === false;

  const add = async () => {
    if (item.runsCode) {
      const yes = await askConfirm({
        title: `Add ${title}?`,
        lines: [
          "PyTorch files can run code when a program opens them.",
          "Add it only when you trust where it comes from. A Safetensors version is safer.",
        ],
        confirmLabel: "Add it",
        destructive: true,
      });
      if (!yes) return;
    }
    void engine.importModel({
      path: item.path,
      ...(name ? { name } : {}),
      ...(choice ? { choice } : {}),
      ...(item.projector ? { projector: item.projector } : {}),
      ...(runner ? { runner } : {}),
      ...(item.runsCode ? { acceptCode: true } : {}),
    });
    onDone();
  };

  return (
    <li data-import-look={item.kind} className="hud-tile space-y-2 rounded-surface p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <p className="truncate text-sm font-medium" title={item.path}>
            {title}
          </p>
          <p className="text-meta text-muted-foreground">
            {[
              item.kindLabel,
              item.format,
              item.quant,
              sizeGb ? formatGb(Math.round(sizeGb * 100) / 100) : "",
              item.parts ? `${item.parts} parts` : "",
              item.projector ? "with its vision part" : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <span className="shrink-0" title={support.reason}>
          {fit ? (
            <ModelChipPill chip={fitChip(fit)} />
          ) : (
            <StatusPill label={support.level} tone={support.tone} />
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-meta text-muted-foreground">
        {item.choices?.length ? (
          <label className="flex min-w-0 items-center gap-2">
            <span>Which file</span>
            <select
              aria-label={`Which file of ${title}`}
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              className={`${SELECT_CLASS} min-w-0 max-w-[18rem]`}
            >
              {item.choices.map((one) => (
                <option key={one.path} value={one.path}>
                  {[
                    fileName(one.path),
                    formatGb(Math.round((one.bytes / 1024 ** 3) * 100) / 100),
                  ].join(" · ")}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex items-center gap-2">
          <span>Runs with</span>
          {item.runners && item.runners.length > 1 ? (
            <select
              aria-label={`Runs with: ${title}`}
              value={runner}
              onChange={(event) => setRunner(event.target.value)}
              className={SELECT_CLASS}
            >
              {item.runners.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                  {one.installed ? "" : " (not installed)"}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-foreground">{chosen?.name ?? "nothing here yet"}</span>
          )}
        </label>
      </div>

      {chosen && !chosen.installed ? (
        <p className="text-meta text-muted-foreground">
          {chosen.package
            ? `${chosen.name} is not on this PC. FRIDAY installs it first, then goes on by herself.`
            : `${chosen.name} is a program of its own. Install and start it yourself.`}
        </p>
      ) : null}
      {item.reason ? <p className="text-meta text-muted-foreground">{item.reason}</p> : null}
      {item.runsCode ? (
        <p className="flex items-start gap-1.5 text-meta text-warning">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          These files can run code when they are opened. You will be asked first.
        </p>
      ) : null}
      {item.skipped?.length ? (
        <p className="text-meta text-muted-foreground">
          Too big to belong to a model, so left out: {item.skipped.join(", ")}.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {refused ? null : (
          <Button size="sm" onClick={() => void add()}>
            <Plus className="size-4" aria-hidden="true" />
            {chosen ? "Add this model" : "Keep the file"}
          </Button>
        )}
        {item.useFolder ? (
          <Button size="sm" variant="outline" onClick={() => onLook(item.useFolder!)}>
            <FolderOpen className="size-4" aria-hidden="true" />
            Use its whole folder
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onDone}>
          Not now
        </Button>
      </div>
    </li>
  );
}
