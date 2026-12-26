/** Folders: the FRIDAY folder, part by part. Which are read into the index, what each is for, and what is missing. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FolderCog, FolderOpen, FolderTree, Info, Loader2, Radar, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { WorkspaceSetup } from "@/components/friday/WorkspaceSetup";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  applyWorkspaceRoot,
  isDesktopApp,
  refreshWorkspaceScan,
  repairWorkspace,
  revealWorkspaceFolder,
  useWorkspaceRootState,
  useWorkspaceScan,
} from "@/lib/friday/desktop";
import {
  folderMap,
  folderReachable,
  folderReport,
  repairNow,
  tidyNow,
  undoTidyNow,
  type FolderFinding,
  type FolderReport,
} from "@/lib/friday/folder-health";
import { deferEffect } from "@/lib/friday/defer-effect";
import { FOLDERS_ADDRESS } from "@/lib/friday/folder-sections";
import {
  fromScanResult,
  mockScan,
  pickWorkspaceRoot,
  type WorkspaceScan,
} from "@/lib/friday/workspace";
import { usePageLink } from "@/lib/friday/use-page-section";
import { CapabilityToolbar } from "../capability/CapabilityToolbar";
import { SettleStrip, type SettleItem } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { SMALL_BUTTON } from "../tools/tool-button";
import {
  FOLDER_STATUS,
  folderRows,
  kindLabel,
  shownFolders,
  type FolderRow,
  type FolderSort,
  type FolderStatus,
} from "./folder-view";

const why = (error: unknown) => String((error as Error)?.message ?? error);

export function FoldersPage() {
  const root = useWorkspaceRootState();
  if (root === undefined)
    return (
      <AppShell title="Folders" subtitle="The FRIDAY folder, part by part" importStrip={false}>
        <HudPanel title="Folders" icon={FolderTree}>
          <LoadingState label="Looking for the FRIDAY folder…" />
        </HudPanel>
      </AppShell>
    );
  if (root === null) return <WorkspaceSetup />;
  return <Folders root={root} />;
}

function Folders({ root }: { root: string }) {
  const [search, go] = usePageLink(FOLDERS_ADDRESS);
  const navigate = useNavigate();
  const desktop = isDesktopApp();
  const result = useWorkspaceScan();
  const [busy, setBusy] = useState<Work | null>(null);
  const [failed, setFailed] = useState("");

  // Real scan on the desktop; the browser preview keeps its illustrative data.
  const scan = useMemo<WorkspaceScan | null>(() => {
    if (result?.exists) return fromScanResult(result);
    return desktop ? null : mockScan(root);
  }, [result, root, desktop]);
  const { whose, report, undoable, look } = useFolderReport(root);
  const rows = useMemo(() => (scan ? folderRows(scan, whose) : []), [scan, whose]);
  const section = search.section ?? "folders";
  const status: FolderStatus = search.status ?? "all";
  const missing = result?.missing ?? [];
  const gone = desktop && result?.exists === false;

  const during = async (what: Work, work: () => Promise<void>) => {
    setBusy(what);
    setFailed("");
    try {
      await work();
    } catch (error) {
      setFailed(why(error));
      toast.error(why(error));
    } finally {
      setBusy(null);
    }
  };
  const change = () =>
    during("change", async () => {
      const picked = await pickWorkspaceRoot();
      if (!picked) {
        if (!desktop) toast.error("The folder is chosen in the desktop app.");
        return;
      }
      const saved = await applyWorkspaceRoot(picked);
      if (saved === root) toast.info("FRIDAY stays in the same folder.");
      else toast.success(`FRIDAY's folder is now ${saved}. The old one was not deleted.`);
    });
  const rescan = () =>
    during("scan", async () => {
      const now = await refreshWorkspaceScan(true);
      await look(true);
      if (now?.exists)
        toast.success(`Read again: ${(now.totals?.files ?? 0).toLocaleString()} files.`);
      else if (desktop) throw new Error("The folder could not be read. Is its drive connected?");
      else toast.error("The folder is read in the desktop app.");
    });
  const repair = () =>
    during("repair", async () => {
      const yes = await askConfirm({
        title: `Create ${missing.length} missing ${missing.length === 1 ? "folder" : "folders"}?`,
        lines: [missing.join(", "), "Empty folders are made. Nothing that exists is changed."],
        confirmLabel: "Create",
      });
      if (!yes) return;
      await repairWorkspace();
      const now = await refreshWorkspaceScan(true);
      const left = now?.missing?.length ?? 0;
      if (left) throw new Error(`${left} could not be created. Is the drive full or read-only?`);
      toast.success(`Created ${missing.length}.`);
    });
  /** One yes for exactly the rows he sees, then the work, then a fresh look. */
  const settle = (
    what: Work,
    found: FolderFinding[],
    ask: { title: string; note: string; confirmLabel: string },
    work: () => Promise<{ ok: boolean; detail: string }>,
  ) =>
    during(what, async () => {
      const yes = await askConfirm({
        title: ask.title,
        lines: [...found.slice(0, 12).map((row) => `${row.path}: ${row.why}`), ask.note],
        confirmLabel: ask.confirmLabel,
      });
      if (!yes) return;
      const done = await work();
      await look();
      if (!done.ok) throw new Error(done.detail);
      toast.success(`Done: ${done.detail}.`);
    });
  const broken = (report?.rows ?? []).filter((row) => row.fix === "repair");
  const loose = (report?.rows ?? []).filter((row) => row.fix === "tidy");
  const things = (n: number) => `${n} ${n === 1 ? "thing" : "things"}`;
  const settling: SettleItem[] = [
    ...(broken.length
      ? [
          {
            id: "own-files",
            text: `${broken.length} of FRIDAY's own files ${broken.length === 1 ? "is" : "are"} missing or changed`,
            detail: broken.map((row) => `${row.path}: ${row.why}`).join("\n"),
            tone: "destructive" as const,
            action: {
              label: "Repair",
              busy: busy === "own-files",
              disabled: busy !== null,
              run: () =>
                void settle(
                  "own-files",
                  broken,
                  {
                    title: `Repair ${broken.length === 1 ? "this file" : `these ${broken.length} files`} of the app?`,
                    note: "Only a copy with the checksum of this version is used, and a changed file is kept in backup first.",
                    confirmLabel: "Repair",
                  },
                  repairNow,
                ),
            },
          },
        ]
      : []),
    ...(loose.length
      ? [
          {
            id: "tidy",
            text: `${things(loose.length)} misplaced, left over or there twice`,
            detail: loose.map((row) => `${row.path}: ${row.why}`).join("\n"),
            tone: "warning" as const,
            action: {
              label: "Tidy",
              busy: busy === "tidy",
              disabled: busy !== null,
              run: () =>
                void settle(
                  "tidy",
                  loose,
                  {
                    title: `Move ${things(loose.length)}?`,
                    note: "Nothing is deleted: it goes to backup or to its right place, and Undo brings all of it back.",
                    confirmLabel: "Tidy",
                  },
                  () => tidyNow(loose),
                ),
            },
          },
        ]
      : report?.lastTidy && undoable
        ? [
            {
              id: "undo-tidy",
              text: `${things(report.lastTidy.moved)} tidied away`,
              tone: "warning" as const,
              action: {
                label: "Undo",
                busy: busy === "undo",
                disabled: busy !== null,
                run: () =>
                  void during("undo", async () => {
                    const done = await undoTidyNow(report.lastTidy!.id);
                    await look();
                    if (!done.ok) throw new Error(done.detail);
                    toast.success(`Done: ${done.detail}.`);
                  }),
              },
            },
          ]
        : []),
  ];
  const open = async (folder?: string) => {
    if (!desktop) return void toast.error("Folders open in the desktop app.");
    const done = await revealWorkspaceFolder(folder).catch(() => false);
    if (!done)
      toast.error(`${folder ?? "The FRIDAY folder"} could not be opened. Press Rescan now.`);
  };
  const show = (next: FolderStatus) => go({ section: "folders", status: next });
  const count = (key: FolderStatus) => {
    const has = FOLDER_STATUS.find((row) => row.key === key)!.has;
    return rows.filter(has).length;
  };

  return (
    <AppShell
      title="Folders"
      subtitle={root}
      importStrip={false}
      actions={
        <>
          <Button size="sm" variant="outline" onClick={() => change()} disabled={busy !== null}>
            {busy === "change" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FolderCog className="size-4" />
            )}
            Change folder
          </Button>
          <Button size="sm" variant="outline" onClick={() => open()} disabled={busy !== null}>
            <FolderOpen className="size-4" /> Open folder
          </Button>
          <Button size="sm" onClick={() => rescan()} disabled={busy !== null}>
            {busy === "scan" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Rescan now
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="The FRIDAY folder at a glance"
          tiles={[
            {
              key: "files",
              label: "Files",
              value: scan ? scan.files.toLocaleString() : null,
              state: `in ${count("files")} folders`,
              tone: "primary",
              on: section === "folders" && status === "files",
              does: "Show folders with files",
              onPress: () => show("files"),
            },
            {
              key: "folders",
              label: "Folders",
              value: scan ? rows.length : null,
              state: scan ? `${scan.folders.toLocaleString()} with those inside` : "",
              tone: "primary",
              on: section === "folders" && status === "all",
              does: "Show all folders",
              onPress: () => show("all"),
            },
            {
              key: "indexed",
              label: "Indexed",
              value: scan ? count("indexed") : null,
              state: "FRIDAY can find things in them",
              tone: "accent",
              on: section === "folders" && status === "indexed",
              does: "Show indexed folders",
              onPress: () => show("indexed"),
            },
            {
              key: "skipped",
              label: "Skipped",
              value: scan ? count("skipped") : null,
              state: "cache, logs, backups",
              tone: "muted",
              on: section === "folders" && status === "skipped",
              does: "Show skipped folders",
              onPress: () => show("skipped"),
            },
            {
              key: "missing",
              label: "Missing",
              value: result ? missing.length : desktop ? null : 0,
              state: missing.length ? "can be created" : "the layout is whole",
              tone: missing.length ? "warning" : "muted",
            },
          ]}
        />
        <SettleStrip
          items={[
            ...settling,
            ...(missing.length
              ? [
                  {
                    id: "missing",
                    text: `${missing.length} ${missing.length === 1 ? "folder" : "folders"} of the layout ${missing.length === 1 ? "is" : "are"} missing`,
                    detail: missing.join(", "),
                    tone: "warning" as const,
                    action: {
                      label: `Create ${missing.length} missing`,
                      busy: busy === "repair",
                      disabled: busy !== null,
                      run: () => void repair(),
                    },
                  },
                ]
              : []),
          ]}
        />
        <SectionPageTabs
          address={FOLDERS_ADDRESS}
          label="Folders sections"
          value={section}
          onChange={(next) => go({ section: next })}
          icons={{ folders: FolderTree, how: Info }}
          badges={scan ? { folders: { count: rows.length } } : {}}
        />
        <SectionPanel address={FOLDERS_ADDRESS} value={section}>
          {section === "how" ? (
            <HowItWorks scannedAt={scan?.scannedAt ?? ""} />
          ) : gone || (failed && !scan) ? (
            <HudPanel title="Recognised folders" icon={FolderTree}>
              <ErrorState
                title="The FRIDAY folder could not be read"
                error={
                  failed || `${root} is not there. Connect its drive, or choose another folder.`
                }
                onRetry={() => void rescan()}
              />
            </HudPanel>
          ) : !scan ? (
            <HudPanel title="Recognised folders" icon={FolderTree}>
              <LoadingState label="Scanning the workspace…" />
            </HudPanel>
          ) : (
            <FolderList
              rows={rows}
              scannedAt={scan.scannedAt}
              status={status}
              count={count}
              onStatus={show}
              onOpen={(folder) => void open(folder)}
              onPage={(row) => void navigate({ to: row.page!.to } as never)}
            />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="folders"
          about="She sees where the FRIDAY folder is, its parts, and what is missing. Ask where something is kept."
          placeholder="Where are my chats kept?"
          shape={(text) => `Folders: ${text}`}
          extra={() =>
            [
              `FRIDAY FOLDER: ${root}`,
              ...rows.map(
                (row) =>
                  `- ${row.name}: ${row.about}, ${row.files} files${row.indexed ? "" : ", not indexed"}`,
              ),
              missing.length ? `missing: ${missing.join(", ")}` : "nothing is missing",
              ...(report?.rows ?? [])
                .slice(0, 40)
                .map((row) => `- ${row.path}: ${row.state}, ${row.why}`),
            ].join("\n")
          }
        />
      </div>
    </AppShell>
  );
}

type Work = "change" | "scan" | "repair" | "own-files" | "tidy" | "undo";
/** Undo of a tidying stands on the page for a day; in chat it can be asked for later too. */
const UNDO_SHOWN_MS = 86_400_000;

/** Whose each folder is, and the last look at what lies in it; `look(true)` looks again now. */
function useFolderReport(root: string) {
  const [whose, setWhose] = useState<Record<string, string>>({});
  const [report, setReport] = useState<FolderReport | null>(null);
  const [undoable, setUndoable] = useState(false);
  const look = useCallback(async (fresh = false) => {
    if (!folderReachable()) return;
    const seen = await folderReport({ fresh }).catch(() => null);
    setReport(seen);
    setUndoable(Boolean(seen?.lastTidy && Date.now() - seen.lastTidy.at < UNDO_SHOWN_MS));
  }, []);
  useEffect(() => {
    let live = true;
    const cancel = deferEffect(() => void look());
    if (folderReachable())
      void folderMap()
        .then((map) => {
          if (live && map?.rows)
            setWhose(
              Object.fromEntries(
                map.rows.map((row) => [row.path.slice(0, -1).toLowerCase(), row.label]),
              ),
            );
        })
        .catch(() => undefined);
    return () => {
      live = false;
      cancel();
    };
  }, [look, root]);
  return { whose, report, undoable, look };
}

/**
 * The list in a narrow window. The shared table keeps its last column in view, over whatever does not fit, so nothing may
 * be too wide: what a folder is for wraps, and with less room long names wrap, the buttons stand one under the other and
 * the headings wrap. Under 36rem (large letters in a zoomed window) the last column lets go instead of covering another.
 */
const TABLE_ROOM = [
  "@container @max-[44rem]:[&_table]:min-w-0 @max-[44rem]:[&_th]:whitespace-normal",
  "@max-[44rem]:[&_td:not(:last-child)]:pr-2 @max-[44rem]:[&_th:not(:last-child)]:pr-2",
  "@max-[36rem]:[&_td:last-child]:static @max-[36rem]:[&_th:last-child]:static",
].join(" ");
const CELL = {
  name: "block w-max max-w-[18rem] truncate font-mono text-xs @max-[64rem]:max-w-[10rem] @max-[64rem]:whitespace-normal @max-[64rem]:break-words @max-[51rem]:max-w-[8rem] @max-[44rem]:max-w-[6.5rem]",
  what: "block min-w-[7rem] whitespace-normal text-note text-muted-foreground @max-[44rem]:min-w-[5rem]",
  buttons: "flex items-center gap-1 @max-[51rem]:flex-col @max-[51rem]:items-start",
};

function FolderList({
  rows,
  scannedAt,
  status,
  count,
  onStatus,
  onOpen,
  onPage,
}: {
  rows: FolderRow[];
  scannedAt: string;
  status: FolderStatus;
  count: (status: FolderStatus) => number;
  onStatus: (status: FolderStatus) => void;
  onOpen: (folder: string) => void;
  onPage: (row: FolderRow) => void;
}) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState("all");
  const [sort, setSort] = useState<FolderSort>("name");
  const searchRef = useRef<HTMLInputElement>(null);
  const shown = shownFolders(rows, { text, status, kind, sort });
  const kinds = [...new Set(rows.map((row) => row.kind))];
  return (
    <HudPanel
      title="Recognised folders"
      icon={FolderTree}
      hint={`${shown.length} shown of ${rows.length}, last scan ${scannedAt}`}
    >
      <CapabilityToolbar
        searchRef={searchRef}
        search={{
          value: text,
          onChange: setText,
          label: "Search folders",
          placeholder: "Search a folder or what it is for",
        }}
        selects={[
          {
            label: "Kind",
            value: kind,
            options: [
              { key: "all", label: "All kinds" },
              ...kinds.map((key) => ({ key, label: kindLabel(key) })),
            ],
            onChange: setKind,
          },
          {
            label: "Sort",
            value: sort,
            options: [
              { key: "name", label: "Name" },
              { key: "files", label: "Most files" },
            ],
            onChange: (next) => setSort(next as FolderSort),
          },
        ]}
        status={{
          value: status,
          tabs: FOLDER_STATUS.map((row) => ({
            key: row.key,
            label: `${row.label} (${count(row.key)})`,
          })),
          onChange: (next) => onStatus(next as FolderStatus),
        }}
        filtered={Boolean(text) || kind !== "all" || status !== "all"}
        onClear={() => {
          setText("");
          setKind("all");
          onStatus("all");
        }}
      />
      {shown.length ? (
        <div className={TABLE_ROOM}>
          <DataTable
            pinLast
            step={20}
            rowKey={(at) => shown[at]?.path ?? at}
            columns={["Folder", "What", "Files", "Sub-folders", "Index", "Do"]}
            rows={shown.map((row) => [
              <span key="n" className={CELL.name} title={row.path}>
                {row.name}
              </span>,
              <span key="w" className={CELL.what}>
                {row.about}
                {row.whose ? ` · ${row.whose}` : ""}
              </span>,
              <span key="f" className="font-mono text-xs">
                {row.files.toLocaleString()}
              </span>,
              <span key="s" className="font-mono text-xs text-muted-foreground">
                {row.stack?.match(/^\d+/)?.[0] ?? "—"}
              </span>,
              <StatusPill
                key="i"
                label={row.indexed ? "indexed" : "skipped"}
                tone={row.indexed ? "accent" : "muted"}
              />,
              <span key="d" className={CELL.buttons}>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Open ${row.name}`}
                  onClick={() => onOpen(row.name)}
                >
                  Open
                </Button>
                {row.page ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className={SMALL_BUTTON}
                    title={`Shown on the ${row.page.label} page`}
                    aria-label={`${row.page.label} page for ${row.name}`}
                    onClick={() => onPage(row)}
                  >
                    {row.page.label}
                  </Button>
                ) : null}
              </span>,
            ])}
          />
        </div>
      ) : (
        <EmptyState
          icon={FolderTree}
          title="No folder fits"
          hint="Clear filters to see all of them."
        />
      )}
    </HudPanel>
  );
}

function HowItWorks({ scannedAt }: { scannedAt: string }) {
  return (
    <HudPanel title="How detection works" icon={Info}>
      <ul className="space-y-1.5 text-meta text-muted-foreground">
        <li>· the canonical FRIDAY layout is mapped, legacy names included</li>
        <li>· node_modules, venv, .git and build output are skipped</li>
        <li>· cache, temp, logs, backups and downloads are not indexed</li>
        <li>· everything else is indexed as code, documents or data</li>
        <li>· Change folder moves FRIDAY to another folder; the old one is never deleted</li>
        <li>· to let FRIDAY read a folder of your own, add it to a collection in Library</li>
      </ul>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Radar className="size-3.5 text-success" />
        Watching for changes · full re-scan on every app restart
        {scannedAt ? ` · last scan ${scannedAt}` : ""}
      </p>
    </HudPanel>
  );
}
