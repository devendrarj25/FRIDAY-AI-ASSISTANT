/**
 * Work setups: named sets of apps, folders, files and links that open together, with quiet, sound and model as optional
 * parts. The Work Setups toolkit holds them; this is its page. Opening one is asked by FRIDAY's own question box.
 */
import { AppWindow, Camera, FileDown, FileUp, Loader2, Play, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/friday/PageStates";
import { DataTable, EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { askConfirm, askText } from "@/lib/friday/ask-owner";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { READY_SETUPS, partWords, setupAction, type ReadySetup } from "@/lib/friday/work-setups";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { SetupDetails } from "./SetupDetails";
import { useSetups } from "./use-setups";
import type { AutomationsState } from "./use-automations";

export function SetupsPanel({
  state,
  openName,
  onOpen,
  onStart,
}: {
  state: AutomationsState;
  openName: string;
  onOpen: (name: string) => void;
  /** "Start it at a time or by words": the short form of New automation. */
  onStart: () => void;
}) {
  const kit = useSetups(state.supported);
  const { models } = useModelRegistry();
  const modelName = (id: string) => models.find((model) => model.id === id)?.label ?? id;
  const { setups, busy, act } = kit;
  const open = setups?.find((row) => row.name === openName);
  const has = (name: string) =>
    setups?.some((row) => row.name.toLowerCase() === name.toLowerCase()) ?? false;

  /** Saves what is open now; a name that is there already is only written over after a yes. */
  const capture = async () => {
    const name = await askText({
      title: "Save what is open now",
      label: "Name of the setup",
      value: "",
      confirmLabel: "Save it",
      check: (value) => (value.trim() ? "" : "Give it a name."),
    });
    if (!name) return;
    const answer = await act("capture", name.trim());
    if (
      answer.exists &&
      (await askConfirm({
        title: `Replace “${name.trim()}”?`,
        lines: ["A setup of this name is there. What is open now takes its place; its links stay."],
        confirmLabel: "Replace",
      }))
    )
      await act("capture", name.trim(), { replace: true });
  };
  const create = async () => {
    const name = await askText({
      title: "New work setup",
      label: "Name",
      value: "",
      confirmLabel: "Next",
      check: (value) =>
        !value.trim() ? "Give it a name." : has(value.trim()) ? "That name is taken." : "",
    });
    if (!name) return;
    const list = await askText({
      title: `What does “${name.trim()}” open?`,
      label: "One per line: an app, a folder, a file or a web address",
      value: "",
      multiline: true,
      confirmLabel: "Save it",
      check: (value) => (value.trim() ? "" : "Name at least one thing."),
    });
    if (!list) return;
    const answer = await act("save_setup", name.trim(), {
      open: list
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    });
    if (answer.ok) onOpen(name.trim());
  };
  const add = async (row: ReadySetup) => {
    const answer = await act("save_setup", row.name, {
      open: row.open,
      note: row.note,
      ...row.with,
    });
    if (answer.ok) onOpen(row.name);
  };
  const carry = async (mode: "export" | "import") => {
    const path = await askText({
      title: mode === "export" ? "Save all setups to a file" : "Take setups from a file",
      label: mode === "export" ? "File name in FRIDAY's folder" : "Full path of the file",
      value: mode === "export" ? "work-setups.json" : "",
      confirmLabel: mode === "export" ? "Save the file" : "Import",
      check: (value) => (value.trim() ? "" : "Say which file."),
    });
    if (!path) return;
    const answer = await setupAction("export_import", { mode, path: path.trim() });
    if (answer.ok)
      toast.success(
        mode === "export"
          ? `${Number(answer.value["exported"])} setups are in ${String(answer.value["path"])}.`
          : `${Number(answer.value["imported"])} setups came in.`,
      );
    else toast.error(answer.error);
    await kit.load();
  };

  const missing = READY_SETUPS.filter((row) => !has(row.name));
  return (
    <>
      <HudPanel
        title="Work setups"
        icon={AppWindow}
        hint={setups ? `${setups.length} saved` : "apps, folders and pages that open together"}
        actions={
          <span className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!state.supported || busy !== ""}
              onClick={() => void capture()}
            >
              {busy.startsWith("capture") ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Camera className="size-3.5" />
              )}
              Save what is open
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!state.supported || busy !== ""}
              onClick={() => void create()}
            >
              <Plus className="size-3.5" />
              New setup
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!setups?.length}
              onClick={() => void carry("export")}
            >
              <FileDown className="size-3.5" />
              Export
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!state.supported}
              onClick={() => void carry("import")}
            >
              <FileUp className="size-3.5" />
              Import
            </Button>
          </span>
        }
      >
        {!state.supported ? (
          <EmptyState
            icon={AppWindow}
            title="Work setups open programs on your PC"
            hint="Open FRIDAY there to make and use them."
          />
        ) : kit.error && !setups ? (
          <ErrorState
            title="The setups could not be read"
            error={kit.error}
            onRetry={() => void kit.load()}
          />
        ) : !setups ? (
          <LoadingState label="Reading your setups…" rows={3} />
        ) : setups.length ? (
          <DataTable
            pinLast
            rowKey={(index) => setups[index]?.name ?? index}
            columns={["Setup", "Opens", "Also sets", "Saved", "Do"]}
            rows={setups.map((row) => [
              <span key="n" className="flex min-w-[9rem] max-w-[18rem] flex-col whitespace-normal">
                <span className="font-medium text-foreground">{row.name}</span>
                <span className="text-note text-muted-foreground">{row.note}</span>
              </span>,
              <span
                key="o"
                className="line-clamp-2 block max-w-[24rem] whitespace-normal text-note text-muted-foreground"
                title={row.opens.join("\n")}
              >
                {row.items}: {row.opens.join(", ")}
              </span>,
              <span
                key="p"
                className="block max-w-[14rem] whitespace-normal text-note text-muted-foreground"
              >
                {partWords(row.with, modelName).join(", ") || "nothing else"}
              </span>,
              <span key="s" className="text-note text-muted-foreground">
                {row.savedAt ? relativeTime(Date.parse(row.savedAt), state.now) : ""}
              </span>,
              <span key="do" className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  className={SMALL_BUTTON}
                  disabled={busy !== ""}
                  aria-label={`Open the setup ${row.name}`}
                  onClick={() => void act("launch_setup", row.name)}
                >
                  {busy === `launch_setup:${row.name}` ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Play className="size-3" />
                  )}
                  Open
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-haspopup="dialog"
                  aria-label={`Details: ${row.name}`}
                  data-setup={row.name}
                  onClick={() => onOpen(row.name)}
                >
                  Details
                </Button>
              </span>,
            ])}
          />
        ) : (
          <EmptyState
            icon={AppWindow}
            title="No setup is saved yet"
            hint="Open what you need for one kind of work and save it, or take a ready one below."
          />
        )}
      </HudPanel>
      {state.supported && setups && missing.length ? (
        <HudPanel
          title="Ready setups"
          icon={Plus}
          hint="web pages and your own folders; add your apps after"
        >
          <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
            {missing.map((row) => (
              <li
                key={row.name}
                className="hud-tile flex items-start justify-between gap-2 rounded-surface px-3 py-2"
              >
                <span className="min-w-0">
                  <span className="block text-meta text-foreground">{row.name}</span>
                  <span className="block text-note text-muted-foreground">{row.note}</span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={busy !== ""}
                  aria-label={`Add the setup ${row.name}`}
                  onClick={() => void add(row)}
                >
                  {busy === `save_setup:${row.name}` ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : null}
                  Add
                </Button>
              </li>
            ))}
          </ul>
        </HudPanel>
      ) : null}
      {open ? (
        <SetupDetails
          key={open.name}
          setup={open}
          kit={kit}
          state={state}
          onStart={onStart}
          onRename={onOpen}
          onClose={() => onOpen("")}
        />
      ) : null}
    </>
  );
}
