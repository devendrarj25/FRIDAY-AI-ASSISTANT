/** One work setup: what it opens, what else it sets, what starts it, and what it would do now. */
import { useEffect, useState, type FormEvent } from "react";
import { Eye, Loader2, Pencil, Play, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/friday/ui";
import { askConfirm, askText } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import {
  SETUPS_TOOL,
  setupAction,
  type SetupItem,
  type SetupParts,
  type WorkSetup,
} from "@/lib/friday/work-setups";
import { DetailsSheet } from "../capability/DetailsSheet";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { SetupsState } from "./use-setups";
import type { AutomationsState } from "./use-automations";

const TABS = [
  { key: "opens", label: "What it opens" },
  { key: "sets", label: "Also sets" },
  { key: "starts", label: "Starts by itself" },
];
const VOLUMES = [0, 20, 40, 60, 80, 100];

export function SetupDetails({
  setup,
  kit,
  state,
  onStart,
  onRename,
  onClose,
}: {
  setup: WorkSetup;
  kit: SetupsState;
  state: AutomationsState;
  onStart: () => void;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const { name } = setup;
  const { act, busy } = kit;
  const [tab, setTab] = useState("opens");
  const [items, setItems] = useState<SetupItem[] | null>(null);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const [text, setText] = useState("");
  const { models } = useModelRegistry();

  // Read again after every save: `savedAt` is new then.
  useEffect(
    () =>
      deferEffect(() => {
        void setupAction("show_setup", { name }).then((answer) => {
          setItems(answer.ok ? ((answer.value["items"] as SetupItem[]) ?? []) : null);
          setError(answer.ok ? "" : (answer.error ?? "It could not be read."));
        });
      }),
    [name, setup.savedAt],
  );

  const look = async () => {
    const answer = await act("preview", name, {}, true);
    if (!answer.ok) return;
    setItems((answer.value["items"] as SetupItem[]) ?? []);
    const { wouldOpen, alreadyOpen, cannotOpen } = answer.value as Record<string, number>;
    setPreview(
      `Now it would open ${wouldOpen ?? 0}; ${alreadyOpen ?? 0} are open already${cannotOpen ? `; ${cannotOpen} cannot open` : ""}. Nothing was opened.`,
    );
    setTab("opens");
  };
  const addItem = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    const answer = await act("save_setup", name, { mode: "add", open: [text.trim()] });
    if (answer.ok) setText("");
  };
  const set = (part: keyof SetupParts, value: SetupParts[keyof SetupParts] | undefined) =>
    void act("save_setup", name, value === undefined ? { leave: [part] } : { [part]: value }, true);
  const rename = async () => {
    const to = await askText({
      title: `Another name for “${name}”`,
      label: "Name",
      value: name,
      confirmLabel: "Rename",
      check: (value) => (value.trim() ? "" : "Give it a name."),
    });
    if (!to || to.trim() === name) return;
    const answer = await act("rename_setup", name, { to: to.trim() });
    if (answer.ok) onRename(to.trim());
  };
  const remove = async () => {
    const yes = await askConfirm({
      title: `Remove “${name}”?`,
      lines: ["Only the saved list goes. No app, file or folder is touched."],
      confirmLabel: "Remove",
      destructive: true,
    });
    if (yes && (await act("delete_setup", name)).ok) onClose();
  };
  const starters = (state.list?.rows ?? []).filter(
    (row) => row.source === "workflow" && row.own && row.name.startsWith(`Open ${name}`),
  );
  const parts = setup.with ?? {};
  const working = (action: string) => busy === `${action}:${name}`;

  return (
    <DetailsSheet
      title={name}
      badges={<StatusPill label={`${setup.items} to open`} tone="muted" />}
      summary={setup.note || "A set of apps, folders and pages that open together."}
      header={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            className={SMALL_BUTTON}
            disabled={busy !== ""}
            onClick={() => void act("launch_setup", name)}
          >
            {working("launch_setup") ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Play className="size-3" />
            )}
            Open it
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy !== ""}
            onClick={() => void look()}
          >
            {working("preview") ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Eye className="size-3" />
            )}
            What would open
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy !== ""}
            title="Asks its windows to close, and puts quiet and the model back"
            onClick={() => void act("close_setup", name)}
          >
            {working("close_setup") ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <X className="size-3" />
            )}
            Close its windows
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={busy !== ""}
            onClick={() => void rename()}
          >
            <Pencil className="size-3" />
            Rename
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={busy !== ""}
            onClick={() => void remove()}
          >
            <Trash2 className="size-3" />
            Remove
          </Button>
        </div>
      }
      tabs={TABS}
      value={tab}
      onTab={setTab}
      onClose={onClose}
      idPrefix="setup"
      backTo={`[data-setup="${CSS.escape(name)}"]`}
    >
      {tab === "opens" ? (
        <div className="space-y-3">
          {preview ? (
            <p role="status" className="text-meta text-foreground">
              {preview}
            </p>
          ) : null}
          {error ? <p className="text-meta text-destructive">{error}</p> : null}
          <ul className="divide-y divide-border/60">
            {(items ?? []).map((item) => (
              <li key={`${item.what}:${item.opens}`} className="flex items-start gap-2 py-2">
                <StatusPill label={item.what} tone="muted" />
                <span className="min-w-0 flex-1">
                  <span className="block text-meta text-foreground">{item.name}</span>
                  <span className="block break-all text-note text-muted-foreground">
                    {item.opens}
                  </span>
                  {item.why ? (
                    <span className="block text-note text-warning">{item.why}</span>
                  ) : null}
                </span>
                {item.status ? (
                  <span className="text-note text-muted-foreground">{item.status}</span>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  className={SMALL_BUTTON}
                  disabled={busy !== "" || (items?.length ?? 0) < 2}
                  title={
                    (items?.length ?? 0) < 2
                      ? "The last one stays: remove the setup instead"
                      : undefined
                  }
                  aria-label={`Take ${item.name} out`}
                  onClick={() => void act("save_setup", name, { remove: [item.opens] })}
                >
                  <X className="size-3" />
                </Button>
              </li>
            ))}
          </ul>
          <form onSubmit={addItem} className="flex gap-2">
            <Input
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-label="Add an app, a folder, a file or a web address"
              placeholder="Excel, D:\Work, Downloads, https://…"
              className="h-8 text-xs"
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              className="h-8"
              disabled={busy !== "" || !text.trim()}
            >
              Add
            </Button>
          </form>
        </div>
      ) : tab === "sets" ? (
        <div className="space-y-3">
          <p className="text-note text-muted-foreground">
            Set when the setup opens. Quiet and the model go back when you close it here.
          </p>
          <label className="flex flex-wrap items-center gap-2 text-meta text-foreground">
            <span className="w-40">FRIDAY</span>
            <select
              className={SELECT_CLASS}
              disabled={busy !== ""}
              value={parts.quiet === undefined ? "" : parts.quiet ? "quiet" : "speak"}
              onChange={(event) =>
                set("quiet", event.target.value ? event.target.value === "quiet" : undefined)
              }
            >
              <option value="">as she is</option>
              <option value="quiet">keeps quiet: no sound, speech or pop-up</option>
              <option value="speak">may speak and show pop-ups</option>
            </select>
          </label>
          <label className="flex flex-wrap items-center gap-2 text-meta text-foreground">
            <span className="w-40">Sound of the PC</span>
            <select
              className={SELECT_CLASS}
              disabled={busy !== ""}
              value={parts.volume ?? ""}
              onChange={(event) =>
                set("volume", event.target.value ? Number(event.target.value) : undefined)
              }
            >
              <option value="">as it is</option>
              {[...new Set([...VOLUMES, ...(parts.volume !== undefined ? [parts.volume] : [])])]
                .sort((a, b) => a - b)
                .map((level) => (
                  <option key={level} value={level}>
                    {level}%
                  </option>
                ))}
            </select>
          </label>
          <label className="flex flex-wrap items-center gap-2 text-meta text-foreground">
            <span className="w-40">Model that answers</span>
            <select
              className={`${SELECT_CLASS} max-w-xs`}
              disabled={busy !== ""}
              value={parts.model ?? ""}
              onChange={(event) => set("model", event.target.value || undefined)}
            >
              <option value="">as it is</option>
              <option value="auto">FRIDAY chooses</option>
              {[
                ...models.map((model) => ({ id: model.id, name: model.label || model.id })),
                ...(parts.model &&
                parts.model !== "auto" &&
                !models.some((m) => m.id === parts.model)
                  ? [{ id: parts.model, name: `${parts.model} (not here now)` }]
                  : []),
              ].map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        <div className="space-y-3 text-meta">
          {starters.length ? (
            <ul className="divide-y divide-border/60">
              {starters.map((row) => (
                <li key={row.id} className="flex items-center gap-2 py-2">
                  <span className="min-w-0 flex-1 text-foreground">{row.starts.join(", ")}</span>
                  <StatusPill label={row.on ? "on" : "paused"} tone={row.on ? "accent" : "muted"} />
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    onClick={() => state.goto(`/automations?item=${encodeURIComponent(row.id)}`)}
                  >
                    Details
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">
              Nothing opens it by itself. You can always say “open my {name} setup”.
            </p>
          )}
          <p className="text-muted-foreground">
            In chat and voice it opens when the action “Open a setup” of the Work Setups tool is on;
            it asks you first.
          </p>
          <span className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={onStart}>
              Start it at a time or by words
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              onClick={() => state.goto(`/tools?tool=${encodeURIComponent(SETUPS_TOOL)}`)}
            >
              Open the Work Setups tool
            </Button>
          </span>
        </div>
      )}
    </DetailsSheet>
  );
}
