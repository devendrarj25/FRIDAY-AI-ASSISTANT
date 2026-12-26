import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  Boxes,
  Briefcase,
  ChevronDown,
  ClipboardCopy,
  Copy,
  Download,
  Library,
  MessageSquarePlus,
  Mic,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  Plug,
  RotateCcw,
  Save,
  Search,
  Send,
  Slash,
  Sparkle,
  Square,
  Trash2,
  Wrench,
  Workflow,
  Blocks,
  History,
  Link2,
  Plus,
  X,
  Eraser,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCapabilities } from "@/lib/friday/capability-trees";
import { slashTyped } from "@/components/friday/skills/slash-typed";
import { LoadingState } from "@/components/friday/ui";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { brain, type Message } from "@/lib/friday/brain-engine";
import {
  BUSY_SWITCH_MESSAGE,
  BUSY_TURN_MESSAGE,
  chatSendHold,
  chatStatusLabel,
  chatSwitchHold,
  kernelChatNotice,
  READING_MESSAGE,
} from "@/lib/friday/chat-turn";
import { ChatTranscript } from "@/components/friday/ChatMessages";
import {
  ActionsMenu,
  HistoryMenu,
  RenameChatField,
  SavedChatRows,
} from "@/components/friday/ChatHistoryMenus";
import { transcriptText } from "@/lib/friday/chat-export";
import { isDesktopApp } from "@/lib/friday/desktop";
import { useKernelLive, useKernelStatus } from "@/lib/friday/use-kernel-status";
import { useChatHistory } from "@/lib/friday/use-chat-history";
import { IconAction, LevelSwitch } from "@/components/friday/ChatToolbar";
import {
  chatLevel,
  levelForKey,
  useChatLevel,
  useToolbarFit,
  visibleMessages,
} from "@/lib/friday/chat-level";
// Bundled locally so the small static mark renders inside the offline desktop app.
import logoUrl from "@/assets/friday-logo.png";
import { useBrain } from "@/lib/friday/use-brain";
import { models } from "@/lib/friday/models-engine";
import { useModels } from "@/lib/friday/use-models";
import {
  modelRegistry,
  groupModels,
  conversationEngineLabel,
  ROUTE_MODES,
  ROUTE_MODE_LABELS,
  ROUTE_MODE_HINTS,
  MODES_NEEDING_PICKS,
} from "@/lib/friday/model-registry";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { refreshWorkspaceScan, useWorkspaceScan } from "@/lib/friday/desktop";
import { composer } from "@/lib/friday/composer";
import { routeTarget } from "@/lib/friday/notifications";
import {
  buildCapabilityGroups,
  flatten,
  suggestCapabilities,
  type Capability,
  type CapabilityKind,
} from "@/lib/friday/capabilities";
import {
  attachmentDirective,
  attachmentOwnerText,
  MAX_FILES,
  attachmentHint,
  droppedNotice,
  fitAttachments,
  formatBytes,
  readAttachments,
  type Attachment,
} from "@/lib/friday/attachments";
import {
  armDiagramExplanation,
  clearDiagramExplanation,
  enrichDiagramOcr,
  readAttachmentDiagrams,
} from "@/lib/friday/flow-diagram";
import { flowStudio } from "@/lib/friday/flow-studio-store";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { mergeTurnExtra, turnAwarenessExtra } from "@/lib/friday/turn-awareness";
import { library, looksLikeLibraryTeach, shouldAutoTeach } from "@/lib/friday/library-engine";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";
import { isSheetName } from "@/lib/friday/library-logic";

import { cn } from "@/lib/utils";
import { copyText } from "@/lib/friday/clipboard";
import { readLocalState, writeState } from "@/lib/friday/persist";
import { usePreferences } from "@/lib/friday/use-preferences";
import { resolveUiStyle } from "@/lib/friday/appearance";
import { isNotableRoute } from "@/lib/friday/capability-runtime";
/**
 * Conversation + chat, docked directly under the FRIDAY graphic.
 *
 * Everything lives in one panel at one of three levels (chat-level.ts):
 * Compact shows the last few messages under the full graphic, Expanded shows
 * every message under a scaled-down graphic, and Full chat drops the graphic
 * for a saved-chats rail and a centred conversation. The input stays
 * uncontrolled at the bottom. Nothing polls — the transcript re-renders only
 * when the brain store emits.
 */

/** The composer grows with its text up to about eight lines, then scrolls. */
const INPUT_MAX_PX = 184;
/** The steps of a turn come with the first turn. */
const TurnTrace = lazy(() =>
  import("@/components/friday/TurnTrace").then((m) => ({ default: m.TurnTrace })),
);
/** The prompts come with the first menu or "/" that shows them. */
const PromptMenu = lazy(() =>
  import("@/components/friday/skills/PromptCommands").then((m) => ({ default: m.PromptMenu })),
);
const PromptsAsTyped = lazy(() =>
  import("@/components/friday/skills/PromptCommands").then((m) => ({ default: m.PromptsAsTyped })),
);

function fitInput(el: HTMLTextAreaElement | null) {
  if (!el) return;
  const before = el.offsetHeight;
  el.style.height = "auto";
  // The box grows with the text and stops at about a third of the window.
  const room = typeof window === "undefined" ? INPUT_MAX_PX : Math.round(window.innerHeight * 0.35);
  const cap = Math.max(96, Math.min(room, 320));
  const target = Math.min(el.scrollHeight, cap);
  // Start from the old height and move to the new one, so the box glides (the
  // height transition on the field; it is off under reduced motion).
  if (before > 0 && before !== target) {
    el.style.height = `${before}px`;
    void el.offsetHeight;
  }
  el.style.height = `${target}px`;
}

const COMMANDS = [
  { cmd: "/plan ", label: "Plan a goal step by step" },
  { cmd: "/code ", label: "Write or refactor code" },
  { cmd: "/research ", label: "Research a topic" },
  { cmd: "/explain ", label: "Explain something" },
  { cmd: "/remember ", label: "Save to long-term memory" },
  { cmd: "/status", label: "Report system status" },
];

/** Icon per capability group (the groups themselves are built from real state). */
const GROUP_ICONS: Record<CapabilityKind, typeof Boxes> = {
  models: Boxes,
  modules: Blocks,
  tools: Wrench,
  workflows: Workflow,
  skills: Sparkle,
  plugins: Plug,
  agents: Sparkle,
  connectors: Link2,
};

const RAIL_KEY = "friday.chat.rail";

/**
 * Local / cloud / auto / manual / multi picker plus the installed-only
 * toggle. Both model menus render the same block, and every choice goes
 * straight to the one authoritative router in the main process.
 */
function RouteModeControls({
  mode,
  showAll,
  hidden,
  picks,
}: {
  mode: string;
  showAll: boolean;
  hidden: number;
  picks: number;
}) {
  return (
    <>
      <DropdownMenuLabel className="text-note-sm uppercase text-muted-foreground">
        Routing mode
      </DropdownMenuLabel>
      {ROUTE_MODES.map((m) => (
        <DropdownMenuCheckboxItem
          key={m}
          checked={mode === m}
          onCheckedChange={() => void modelRegistry.setRouteMode(m)}
          onSelect={(e) => e.preventDefault()}
        >
          <span className="truncate">{ROUTE_MODE_LABELS[m]}</span>
          <span className="ml-auto text-meta-sm text-muted-foreground">{ROUTE_MODE_HINTS[m]}</span>
        </DropdownMenuCheckboxItem>
      ))}
      {MODES_NEEDING_PICKS.has(mode as (typeof ROUTE_MODES)[number]) && picks === 0 ? (
        <DropdownMenuLabel className="text-note-sm font-normal text-amber-400">
          Pick {mode === "multi" ? "one or more models" : "a model"} below — this mode runs only on
          your choice.
        </DropdownMenuLabel>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={showAll}
        onCheckedChange={(next) => modelRegistry.setShowAll(Boolean(next))}
        onSelect={(e) => e.preventDefault()}
      >
        <span className="truncate">Show every catalog model</span>
        {hidden > 0 ? (
          <span className="ml-auto text-meta-sm text-muted-foreground">+{hidden}</span>
        ) : null}
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
    </>
  );
}

export function ChatDock() {
  const state = useBrain();
  const modelsState = useModels();
  const registry = useModelRegistry();
  const prefs = usePreferences();
  const bubbleStyle = prefs.fields["bubbleStyle"] ?? "Compact";
  const showTimestamps = prefs.toggles["chatTimestamps"] === true;
  const userBubbleClass =
    bubbleStyle === "Full"
      ? "bubble-user px-3.5 py-2.5 text-sm"
      : bubbleStyle === "Comfortable"
        ? "bubble-user px-3 py-2 text-sm"
        : "bubble-user px-2.5 py-1.5 text-xs";
  // Keep keystrokes out of React state. This dock renders the transcript plus
  // every model/capability menu; controlling the textarea from here made each
  // character rebuild that entire tree and could stall packaged Electron on
  // slower Windows machines. React only needs to know when it is empty so the
  // Send button can update once, not once per character.
  const [hasInput, setHasInput] = useState(false);
  /** Why the last typed send or chat switch did not start. The draft stays. */
  const [holdNotice, setHoldNotice] = useState<string | null>(null);
  /** Debounced copy of the draft — only used to compute suggestions. */
  const [draft, setDraft] = useState("");

  const [files, setFiles] = useState<Attachment[]>([]);
  /** Files still being read: a send waits for them, so a file never rides on the next message. */
  const [reading, setReading] = useState(0);
  const level = useChatLevel();
  // The saved-chats rail stays open or closed the way the owner left it.
  const [railOpen, setRailOpen] = useState(() => readLocalState<boolean>(RAIL_KEY) !== false);
  const toggleRail = () =>
    setRailOpen((open) => {
      writeState(RAIL_KEY, !open);
      return !open;
    });
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const { history, view: chatHistory } = useChatHistory(state.messages, Boolean(state.activeRunId));
  const sessions = chatHistory.sessions;
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const secondaryShown = useToolbarFit(toolbarRef);
  // Capability catalog built from what really exists: the models engine and the
  // list the pages show (skills, plugins, agents, workflows, modules, tools).
  const scan = useWorkspaceScan();
  const listing = useCapabilities();
  const listed = listing.supported ? listing.items : undefined;
  const listRead = !listing.supported || listing.items.length > 0;
  const groups = useMemo(
    () => buildCapabilityGroups(modelsState, scan, listed),
    [modelsState, scan, listed],
  );
  const live = useMemo(() => flatten(groups), [groups]);
  // Attachments live in the shared composer store, so voice turns in Auto Mode
  // carry the same context as typed turns and selections survive restarts.
  const attached = useSyncExternalStore(
    composer.subscribe,
    composer.getSnapshot,
    composer.getSnapshot,
  );
  const attachedIds = useMemo(() => attached.map((c) => c.id), [attached]);
  // A capability that disappeared (model removed, plugin uninstalled) drops
  // itself the moment the live catalog changes.
  useEffect(() => {
    if (live.length && listRead) composer.reconcile(live);
  }, [live, listRead]);
  const modelGroup = useMemo(() => groups.find((g) => g.kind === "models") ?? null, [groups]);
  const capabilityGroups = useMemo(() => groups.filter((g) => g.kind !== "models"), [groups]);
  const attachedCapabilityCount = attached.filter((c) => c.kind !== "models").length;
  const attachedModelCount = attached.filter((c) => c.kind === "models").length;

  const navigate = useNavigate();
  const [libraryItems, setLibraryItems] = useState(() => library.list());
  const [projectsList, setProjectsList] = useState(() => projectWorkspaces.list());
  const [activeProjectId, setActiveProjectId] = useState(() => projectWorkspaces.activeId());
  const activeProject = useMemo(
    () => projectsList.find((p) => p.id === activeProjectId) ?? null,
    [projectsList, activeProjectId],
  );

  useEffect(() => {
    return library.subscribe(() => setLibraryItems(library.list()));
  }, []);

  useEffect(() => {
    return projectWorkspaces.subscribe(() => {
      setProjectsList(projectWorkspaces.list());
      setActiveProjectId(projectWorkspaces.activeId());
    });
  }, []);
  // Suggestions read a debounced copy of the draft, so typing never re-renders
  // the transcript on every keystroke.
  const suggestions = useMemo(
    () => suggestCapabilities(draft, groups, attachedIds),
    [draft, groups, attachedIds],
  );
  const busy = Boolean(state.activeRunId);
  const kernel = useKernelStatus();
  const kernelLive = useKernelLive();
  const kernelNotice = kernelChatNotice({
    desktop: isDesktopApp(),
    connected: kernel.connected,
    polled: kernelLive.at !== null,
  });
  const visibleNotice =
    ((holdNotice === BUSY_TURN_MESSAGE || holdNotice === BUSY_SWITCH_MESSAGE) && !busy) ||
    (holdNotice === READING_MESSAGE && reading === 0)
      ? null
      : holdNotice;
  const liveRun = state.runs.find((run) => run.id === state.activeRunId) ?? state.runs[0] ?? null;
  const executeDetail = liveRun?.stages.find((stage) => stage.id === "execute")?.detail ?? "";
  const statusLabel = chatStatusLabel({
    busy,
    count: state.messages.length,
    executeDetail,
    hasAnswerText: Boolean(liveRun?.answer),
  });
  const answeredLine = liveRun?.answeredBy?.line;
  const turnOpen = Boolean(busy && liveRun && state.activeRunId === liveRun.id && !answeredLine);
  const drafting = hasInput && !busy;
  const showUsed = Boolean(answeredLine && !turnOpen && !drafting);
  const engineLabel = conversationEngineLabel({
    routeMode: registry.routeMode,
    selected: registry.selected,
    models: registry.models,
    liveLabel: answeredLine || undefined,
    phase: showUsed ? "used" : "will",
  });
  const stripRunId = state.activeRunId || liveRun?.id || "";
  const stripBadge = showUsed ? liveRun?.answeredBy?.badge : "";
  // The route line rides in the answered-by slot: always as the hover text, and in the strip when two models ran or
  // one stood in for another.
  const stripRoute = showUsed ? liveRun?.answeredBy?.route : undefined;
  const stripRouteLine = stripRoute && isNotableRoute(stripRoute) ? stripRoute.reason : "";
  // Installed / reachable models only by default — the same rule the /models
  // page's "Installed" tab applies. "Show every catalog model" opens it up.
  const [modelQuery, setModelQuery] = useState("");
  const registryGroups = useMemo(() => {
    const groups = groupModels(registry.models, registry.showAll);
    const query = modelQuery.trim().toLowerCase();
    if (!query) return groups;
    return groups
      .map((group) => ({
        ...group,
        models: group.models.filter((model) =>
          `${model.choiceLabel || model.label} ${model.providerName || ""} ${(model.marks || []).join(" ")}`
            .toLowerCase()
            .includes(query),
        ),
      }))
      .filter((group) => group.models.length > 0);
  }, [registry.models, registry.showAll, modelQuery]);
  const selectableCount = useMemo(
    () =>
      groupModels(registry.models, registry.showAll).reduce(
        (count, group) => count + group.models.length,
        0,
      ),
    [registry.models, registry.showAll],
  );
  const hiddenModelCount = registry.showAll
    ? 0
    : registry.models.length - registry.models.filter((m) => m.available).length;

  // Typing is live the moment FRIDAY opens — no click needed. Focus is taken
  // once after the first paint, and once more only if the OS window gains
  // focus later (Electron activation can swallow the first attempt). No
  // timers, no polling, and never while another field is in use.
  useEffect(() => {
    const grab = () => {
      const el = inputRef.current;
      if (!el) return;
      const active = document.activeElement;
      const busyElsewhere =
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== el &&
        (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
      if (!busyElsewhere) el.focus({ preventScroll: true });
    };
    const raf = window.requestAnimationFrame(grab);
    window.addEventListener("focus", grab, { once: true });
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("focus", grab);
    };
  }, []);

  const byId = useMemo(() => new Map(live.map((c) => [c.id, c] as const)), [live]);
  const toggle = (id: string) => {
    const cap =
      byId.get(id) ??
      attached.find((c) => c.id === id) ??
      ({
        id,
        kind: (id.split(":")[0] as CapabilityKind) ?? "tools",
        group: id.split(":")[0] ?? "tool",
        name: id.split(":").slice(1).join(":") || id,
        live: false,
      } satisfies Capability);
    composer.toggle(cap);
  };
  const detach = (id: string) => composer.detach(id);

  // Debounce the draft used for suggestions: keystrokes stay out of the
  // transcript render path, suggestions refresh a quarter second later.
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteDraft = (value: string) => {
    if (!value.trim()) setEditingId(null);
    setHasInput(Boolean(value.trim()));
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => setDraft(value), 250);
  };
  useEffect(
    () => () => {
      if (draftTimer.current) clearTimeout(draftTimer.current);
    },
    [],
  );

  /** The message the composer is editing (its words went back into the box), or null. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const editLast = (message: Message) => {
    const textarea = inputRef.current;
    if (!textarea || brain.getSnapshot().activeRunId) return;
    setEditingId(message.id);
    textarea.value = message.text;
    fitInput(textarea);
    setHasInput(Boolean(message.text.trim()));
    textarea.focus({ preventScroll: true });
  };

  const send = () => {
    const typed = inputRef.current?.value.trim() ?? "";
    const text = typed || (files.length ? "Analyse the attached file(s)." : "");
    if (reading > 0) {
      setHoldNotice(READING_MESSAGE);
      return;
    }
    const held = chatSendHold({ text, busy });
    if (!held.send) {
      if (held.notice) setHoldNotice(held.notice);
      return;
    }
    // Attached capabilities become a real instruction block plus concrete
    // model ids for this turn, not a cosmetic "[context: …]" suffix.
    // Explicit picks from the model menu pin this turn; empty = Auto, and the
    // free-first router chooses (and falls back on 429/quota) on its own.
    const { extra, modelIds: pinned } = composer.directive();
    const diagramFiles = files;
    const diagramOptions = {
      cloudAllowed: registry.routeMode === "cloud-only" || registry.routeMode === "hybrid",
      ownerOptIn: registry.routeMode === "cloud-only",
      question: typed || "explain this",
    };
    const diagram = readAttachmentDiagrams(diagramFiles, diagramOptions);
    if (diagram?.graph) flowStudio.openBoard(diagram.graph, "chart");
    if (diagram?.uncertain.length) {
      void enrichDiagramOcr(diagramFiles, diagramOptions).then((enriched) => {
        if (!enriched?.graph) return;
        const board = flowStudio.getSnapshot().board;
        if (board?.id !== "diagram-image" && board?.id !== "diagram-unread") return;
        flowStudio.openBoard(enriched.graph, "chart");
        if (!typed && enriched.explanation) armDiagramExplanation(enriched.explanation);
      });
    }
    if (diagram?.explanation && !typed) armDiagramExplanation(diagram.explanation);
    else clearDiagramExplanation();
    // Attached files carry their actual extracted content into the turn.
    const fileBlock = attachmentDirective(files);
    const teachNotes: string[] = [];
    const libraryIds = files.map((item) => item.libraryId).filter(Boolean) as string[];
    for (const item of files) {
      if (item.libraryId && isSheetName(item.name)) {
        const books = library.importSheetIfBooks(item.libraryId);
        if (books?.imported) teachNotes.push(books.note);
      }
    }
    if (libraryIds.length && (looksLikeLibraryTeach(typed) || shouldAutoTeach())) {
      const taught = library.teachMany(
        libraryIds,
        looksLikeLibraryTeach(typed) ? "teach" : "chat-learn",
      );
      teachNotes.push(...taught.notes);
    }
    const combined = mergeTurnExtra(
      extra,
      fileBlock.extra,
      teachNotes.join("\n"),
      turnAwarenessExtra(text, { kind: "typed", forceLibrary: libraryIds.length > 0 }),
    );
    const fileWords = attachmentOwnerText(files);
    const turnOptions = {
      ...(combined ? { extra: combined } : {}),
      // The words inside the attachment, so the privacy check sees what the typed line never shows.
      ...(fileWords ? { ownerText: fileWords } : {}),
      ...(pinned.length ? { modelIds: pinned } : {}),
      routeMode: registry.routeMode,
      routingSurface: "chat" as const,
      // Only words the owner really typed count as his; the stand-in line for a bare attachment does not.
      ...(typed ? { promptOrigin: "typed" as const } : {}),
    };
    // An edited last message replaces that message and its answer; anything else is a new turn.
    const editing = editingId;
    const sent =
      (editing ? brain.resendEdited(editing, text, turnOptions) : null) ??
      brain.send(text, turnOptions);
    if (!sent.accepted) {
      clearDiagramExplanation();
      const refused = chatSendHold({
        text,
        busy: false,
        accepted: false,
        message: sent.message,
      });
      if (refused.notice) setHoldNotice(refused.notice);
      return;
    }
    setHoldNotice(null);
    setEditingId(null);

    if (draftTimer.current) {
      clearTimeout(draftTimer.current);
      draftTimer.current = null;
    }
    if (inputRef.current) inputRef.current.value = "";
    fitInput(inputRef.current);
    setHasInput(false);
    setDraft("");
    setFiles([]);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  const insertCommand = (command: string) => {
    const textarea = inputRef.current;
    if (!textarea) return;
    textarea.value = command + textarea.value;
    fitInput(textarea);
    setHasInput(Boolean(textarea.value.trim()));
    window.requestAnimationFrame(() => {
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  };

  /** A picked prompt takes the place of the "/…" typed so far. */
  const slashDraft = slashTyped(draft);
  const replaceSlash = (command: string) => {
    if (inputRef.current) inputRef.current.value = "";
    insertCommand(command);
    setDraft(command);
  };

  // One switch path for the history menu and the Full chat rail. The open chat is saved first.
  const switchChat = (id: string) => {
    const idle = !brain.getSnapshot().activeRunId;
    if (idle) history.switchTo(id);
    setHoldNotice(chatSwitchHold(idle).notice);
  };

  const renaming = chatHistory.renamingId
    ? (sessions.find((x) => x.id === chatHistory.renamingId) ?? null)
    : null;

  // A draft from a link (`/?draft=`, the Tools page's Ask FRIDAY, validated by the route) lands in the box once when
  // the dock mounts, and is never sent on its own: an empty box takes it, a box with the owner's words keeps them
  // first. The link is then dropped from the address, so a reload never fills the box again.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null;
  useEffect(() => {
    const match = router?.state.matches.find((m) => m.routeId === "/");
    const draft = (match?.search as { draft?: unknown } | undefined)?.draft;
    const textarea = inputRef.current;
    if (typeof draft !== "string" || !draft || !textarea) return;
    textarea.value = textarea.value.trim() ? `${textarea.value}\n${draft}` : draft;
    fitInput(textarea);
    setHasInput(true);
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    void navigate({ to: "/", search: {}, replace: true });
  }, [router, navigate]);

  const appendTranscript = (text: string) => {
    const value = text.trim();
    const textarea = inputRef.current;
    if (!value || !textarea) return;
    textarea.value = textarea.value ? `${textarea.value} ${value}` : value;
    fitInput(textarea);
    setHasInput(Boolean(textarea.value.trim()));
  };

  const searchingText = query.trim();
  const visible = useMemo(
    () =>
      visibleMessages(
        searchingText
          ? state.messages.filter((m) => m.text.toLowerCase().includes(searchingText.toLowerCase()))
          : state.messages,
        level,
        Boolean(searchingText),
      ),
    [state.messages, searchingText, level],
  );

  const closeSearch = () => {
    setSearching(false);
    setQuery("");
  };

  // Level 1 keeps today's preview height; 2 is taller; 3 fills the window.
  const transcriptClass = cn(
    "space-y-2 overflow-y-auto px-3 py-2 text-sm transition-[max-height] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
    level === 1 && "max-h-[7.5rem]",
    level === 2 && "max-h-[min(22rem,34vh)]",
    level === 3 && "max-h-none min-h-0 flex-1 px-4 py-3",
  );

  const capabilitiesMenu = (
    <>
      <DropdownMenuLabel>Select capabilities</DropdownMenuLabel>
      {capabilityGroups.map((g) => {
        const Icon = GROUP_ICONS[g.kind];
        const count = g.items.filter((item) => attachedIds.includes(item.id)).length;
        return (
          <DropdownMenuSub key={g.kind}>
            <DropdownMenuSubTrigger>
              <Icon className="size-4" /> {g.label}
              <span className="ml-auto text-meta-sm text-muted-foreground">
                {count ? `${count}/${g.items.length}` : g.items.length}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
              {g.items.length === 0 ? (
                <DropdownMenuItem disabled>Nothing installed yet</DropdownMenuItem>
              ) : null}
              {g.items.map((item) => (
                <DropdownMenuCheckboxItem
                  key={item.id}
                  checked={attachedIds.includes(item.id)}
                  onCheckedChange={() => toggle(item.id)}
                  onSelect={(e) => e.preventDefault()}
                >
                  <span className="truncate">{item.name}</span>
                  {item.detail ? (
                    <span className="ml-2 truncate text-meta-sm text-muted-foreground">
                      {item.detail}
                    </span>
                  ) : null}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      })}
      {attachedCapabilityCount ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() =>
              attached.filter((c) => c.kind !== "models").forEach((c) => composer.detach(c.id))
            }
          >
            <Trash2 className="size-4" /> Clear capabilities
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  );

  const libraryMenu = (
    <>
      <div className="flex items-center justify-between px-2 py-1.5">
        <DropdownMenuLabel className="p-0 text-xs font-semibold">Library</DropdownMenuLabel>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1.5 text-note-sm"
          onClick={() => navigate({ to: "/library" })}
        >
          Open full <ArrowRight className="size-3" />
        </Button>
      </div>
      <DropdownMenuSeparator />
      {libraryItems.length === 0 ? (
        <DropdownMenuItem disabled>No files in Library</DropdownMenuItem>
      ) : (
        libraryItems.slice(0, 6).map((item) => (
          <DropdownMenuItem
            key={item.id}
            onSelect={() => {
              void navigate({ to: "/library" });
            }}
          >
            <span className="truncate">{item.name}</span>
            <span className="ml-auto text-meta-sm text-muted-foreground">{item.type}</span>
          </DropdownMenuItem>
        ))
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => void navigate({ to: "/library" })}>
        View all in Library ({libraryItems.length})
      </DropdownMenuItem>
    </>
  );

  const projectsMenu = (
    <>
      <div className="flex items-center justify-between px-2 py-1.5">
        <DropdownMenuLabel className="p-0 text-xs font-semibold">Projects</DropdownMenuLabel>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1.5 text-note-sm"
          onClick={() => navigate({ to: "/projects" })}
        >
          Open full <ArrowRight className="size-3" />
        </Button>
      </div>
      {activeProject ? (
        <>
          <DropdownMenuSeparator />
          <div className="px-2 py-1">
            <div className="text-note-sm font-bold uppercase text-muted-foreground">
              Active Workspace
            </div>
            <div className="truncate text-xs font-medium text-primary">{activeProject.name}</div>
            <div className="text-meta-sm text-muted-foreground">{activeProject.kind}</div>
          </div>
        </>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-note-sm uppercase text-muted-foreground">
        Workspaces ({projectsList.length})
      </DropdownMenuLabel>
      {projectsList.length === 0 ? (
        <DropdownMenuItem disabled>No project workspaces</DropdownMenuItem>
      ) : (
        projectsList.slice(0, 5).map((p) => (
          <DropdownMenuItem
            key={p.id}
            onSelect={() => {
              void projectWorkspaces.setActive(p.id);
              void navigate({ to: "/projects" });
            }}
          >
            <span className="truncate">{p.name}</span>
            <span className="ml-auto text-meta-sm text-muted-foreground">{p.kind}</span>
          </DropdownMenuItem>
        ))
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => void navigate({ to: "/projects" })}>
        Manage Projects & Workspaces
      </DropdownMenuItem>
    </>
  );

  const commandsMenu = (
    <>
      <DropdownMenuLabel>Commands</DropdownMenuLabel>
      {COMMANDS.map((c) => (
        <DropdownMenuItem key={c.cmd} onSelect={() => insertCommand(c.cmd)}>
          <span className="font-mono text-xs text-primary">{c.cmd.trim()}</span>
          <span className="ml-2 truncate text-note text-muted-foreground">{c.label}</span>
        </DropdownMenuItem>
      ))}
      <Suspense fallback={null}>
        <PromptMenu onPick={insertCommand} />
      </Suspense>
    </>
  );

  // Secondary toolbar buttons in overflow order; the ones that do not fit
  // the measured width move into "More" with the very same menus.
  const secondary = [
    {
      id: "capabilities",
      label: "Capabilities",
      icon: Blocks,
      menu: capabilitiesMenu,
      count: attachedCapabilityCount,
    },
    {
      id: "library",
      label: "Library",
      icon: Library,
      menu: libraryMenu,
      count: libraryItems.length,
    },
    {
      id: "projects",
      label: "Projects",
      icon: Briefcase,
      menu: projectsMenu,
      count: projectsList.length,
    },
    { id: "commands", label: "Commands", icon: Slash, menu: commandsMenu, count: 0 },
  ];
  const shownSecondary = secondary.slice(0, secondaryShown);
  const moreSecondary = secondary.slice(secondaryShown);

  const full = level === 3;

  // FRIDAY Glass moves Attach and Send into the capsule composer row;
  // Classic keeps them in the toolbar. Each is rendered exactly once.
  const glassComposer = resolveUiStyle(prefs) === "glass";
  const attachControl = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="friday-attach h-7 gap-1 px-2 text-note"
          title="Attach files"
          aria-label="Attach files"
        >
          <Paperclip className="size-3.5" />
          <span className="chat-btn-text">Attach</span>
          {files.length ? (
            <span className="rounded-ctl bg-primary/20 px-1 text-meta-sm text-primary">
              {files.length}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>Attachments</DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={() => fileRef.current?.click()}
          disabled={files.length + reading >= MAX_FILES}
        >
          <Paperclip className="size-4" /> Attach files…
          <span className="ml-auto text-meta-sm text-muted-foreground">
            {files.length}/{MAX_FILES}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void navigator.clipboard
              ?.readText?.()
              .then((text) => text && appendTranscript(text))
              .catch(() => undefined);
          }}
        >
          <Copy className="size-4" /> Paste from clipboard
        </DropdownMenuItem>
        {files.length ? (
          <>
            <DropdownMenuSeparator />
            {files.map((f) => (
              <DropdownMenuItem
                key={f.id}
                onSelect={() => setFiles((list) => list.filter((x) => x.id !== f.id))}
              >
                <X className="size-4" />
                <span className="truncate">{f.name}</span>
                <span className="ml-auto text-meta-sm text-muted-foreground">
                  {formatBytes(f.size)}
                </span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onSelect={() => setFiles([])}>
              <Trash2 className="size-4" /> Remove all files
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const sendControl = (
    <>
      {busy ? (
        <Button
          size="sm"
          variant="destructive"
          className="friday-send h-7"
          onClick={() => brain.stop()}
        >
          <Square className="size-3.5" /> Stop
        </Button>
      ) : (
        <Button
          size="sm"
          className="friday-send h-7"
          disabled={(!hasInput && !files.length) || reading > 0}
          onClick={send}
        >
          <Send className="size-3.5" /> Send
        </Button>
      )}
    </>
  );

  return (
    <section
      aria-label="Conversation"
      onKeyDown={(e) => {
        // Alt+1/2/3 switch the chat size only while focus is inside the chat.
        const next = levelForKey(e);
        if (next) {
          e.preventDefault();
          chatLevel.set(next);
        }
      }}
      className={cn(
        "friday-chat friday-interactive-region hud-panel relative flex shrink-0 flex-col overflow-hidden rounded-lg rounded-t-none border-t border-primary/20",
        full && "friday-chat-full min-h-0 flex-1 rounded-t-lg",
      )}
    >
      {/* Controls row — everything compact, inside the chat area */}
      <div className="chat-header flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-primary/10 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              busy ? "bg-warning pulse-dot" : "bg-accent shadow-[0_0_8px_var(--color-accent)]",
            )}
          />
          {full ? (
            <img
              src={logoUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="size-4 shrink-0 object-contain"
            />
          ) : null}
          <h2 className="label-xs shrink-0 text-primary glow-text">Conversation</h2>
          <span
            role="status"
            aria-live="polite"
            className="truncate text-meta-sm text-muted-foreground"
            title={stripRoute?.reason || undefined}
          >
            {statusLabel}
            {engineLabel ? ` · ${engineLabel}` : ""}
            {stripBadge ? ` · ${stripBadge}` : ""}
            {stripRouteLine ? ` · ${stripRouteLine}` : ""}
          </span>
          {stripRunId ? (
            <Suspense fallback={null}>
              <TurnTrace runId={stripRunId} />
            </Suspense>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
          <IconAction
            icon={Search}
            label={searching ? "Close search" : "Search conversation"}
            below
            aria-pressed={searching}
            onClick={() => (searching ? closeSearch() : setSearching(true))}
          />

          {/* Chat history / switch */}
          <HistoryMenu sessions={sessions} history={history} onSwitch={switchChat} />

          <IconAction
            icon={MessageSquarePlus}
            label="New chat"
            below
            onClick={() => history.newChat()}
          />

          {/* Chat actions */}
          <ActionsMenu history={history} hasMessages={state.messages.length > 0} busy={busy} />

          <LevelSwitch level={level} />
        </div>
      </div>

      {searching ? (
        <div className="border-b border-primary/10 px-3 py-1.5">
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeSearch();
              }
            }}
            aria-label="Search this conversation"
            placeholder="Search this conversation…"
            className="h-7 border-primary/25 bg-surface font-mono text-xs"
          />
        </div>
      ) : null}

      {renaming ? <RenameChatField key={renaming.id} session={renaming} history={history} /> : null}
      {chatHistory.notice ? (
        <p className="px-3 py-1 text-meta-sm text-warning" role="status">
          {chatHistory.notice}{" "}
          <button
            type="button"
            className="underline hover:text-primary"
            onClick={() => history.dismissNotice()}
          >
            Dismiss
          </button>
        </p>
      ) : null}

      {/* Level 3 adds the saved-chats rail beside the conversation. The
          wrappers are display:contents at levels 1 and 2, so the composer
          below keeps its place in the tree and a draft survives a level
          change. */}
      <div className={full ? "flex min-h-0 flex-1" : "contents"}>
        {full ? (
          <aside
            aria-label="Saved chats"
            className={cn(
              "flex shrink-0 flex-col border-r border-primary/10 transition-[width] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
              railOpen ? "w-52" : "w-10",
            )}
          >
            <div className="flex items-center gap-1 border-b border-primary/10 px-1.5 py-1">
              <IconAction
                icon={railOpen ? PanelLeftClose : PanelLeftOpen}
                label={railOpen ? "Hide saved chats" : "Show saved chats"}
                below
                aria-expanded={railOpen}
                onClick={toggleRail}
              />
              {railOpen ? (
                <>
                  <span className="label-xs min-w-0 flex-1 truncate text-note-sm text-muted-foreground">
                    Saved chats
                  </span>
                  <IconAction
                    icon={Save}
                    label="Save this chat"
                    below
                    alignEnd
                    disabled={!state.messages.length}
                    onClick={() => history.saveNow()}
                  />
                </>
              ) : null}
            </div>
            {railOpen ? (
              <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
                <SavedChatRows
                  sessions={sessions}
                  currentId={chatHistory.currentId}
                  history={history}
                  onSwitch={switchChat}
                />
              </ul>
            ) : null}
          </aside>
        ) : null}

        <div className={full ? "flex min-h-0 min-w-0 flex-1 flex-col" : "contents"}>
          <ChatTranscript
            messages={visible}
            conversation={state.messages}
            level={level}
            busy={busy}
            bubbleStyle={bubbleStyle}
            showTimestamps={showTimestamps}
            userBubbleClass={userBubbleClass}
            empty={
              searchingText
                ? "No messages match that search."
                : "FRIDAY is online. Ask anything — attach models, tools, skills or plugins below."
            }
            onEditLast={editLast}
            extras={state.turnExtras}
            onChip={(prompt) => void brain.send(prompt)}
            onOpen={(route) => void navigate(routeTarget(route) as never)}
            onOffer={(runId, key) => void brain.runOffer(runId, key)}
            className={transcriptClass}
          />

          {state.approval ? (
            <div
              role="alertdialog"
              aria-label="Approval needed"
              aria-describedby="chat-approval-reason"
              className={cn(
                "mx-3 mb-2 rounded-surface border border-warning/40 bg-warning/8 px-2.5 py-1.5",
                full && "w-full max-w-[96rem] self-center",
              )}
            >
              <p className="text-note text-foreground">
                Approval needed for{" "}
                <span className="font-mono text-warning">{state.approval.tool}</span> (
                {state.approval.risk})
              </p>
              {/* What will run, as plain text: the reason is data, never markup. */}
              <p
                id="chat-approval-reason"
                className="mt-0.5 line-clamp-2 break-words text-note text-muted-foreground"
                title={state.approval.reason}
              >
                {state.approval.reason}
              </p>
              <div className="mt-1.5 flex gap-2">
                {/* Deny is the safe default: it takes focus, so Enter never approves. */}
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-note"
                  autoFocus
                  onClick={() => brain.approve(false)}
                >
                  Deny
                </Button>
                <Button size="sm" className="h-6 text-note" onClick={() => brain.approve(true)}>
                  Allow once
                </Button>
              </div>
            </div>
          ) : null}

          {/* Fixed input at the bottom of the main window */}
          <div className="border-t border-primary/15 p-2">
            <div className={cn(full && "mx-auto w-full max-w-[96rem]")}>
              <div className="friday-composer">
                {glassComposer ? attachControl : null}
                <Textarea
                  ref={inputRef}
                  defaultValue=""
                  onChange={(e) => {
                    fitInput(e.currentTarget);
                    noteDraft(e.currentTarget.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-label="Message FRIDAY"
                  placeholder="Type your message…"
                  className="min-h-9 resize-none rounded-2xl py-1.5 leading-6 border-primary/30 bg-card/55 px-3.5 font-mono text-sm cursor-text shadow-[inset_0_1px_0_0_var(--friday-glass-highlight)] transition-[border-color,box-shadow,height] duration-150 motion-reduce:transition-none hover:border-primary/50 focus-visible:border-primary/70 focus-visible:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-primary)_18%,transparent)]"
                />
                {glassComposer ? sendControl : null}
              </div>
              {kernelNotice ? (
                <p className="mt-1 text-meta-sm text-warning" role="status">
                  {kernelNotice}
                </p>
              ) : null}
              {visibleNotice ? (
                <p className="mt-1 text-meta-sm text-warning" role="status">
                  {visibleNotice}
                </p>
              ) : null}

              {/* "/…" is being typed: the prompts it may become. */}
              {slashDraft !== null && !busy ? (
                <Suspense fallback={null}>
                  <PromptsAsTyped typed={slashDraft} onPick={replaceSlash} />
                </Suspense>
              ) : null}

              {/* Related capabilities FRIDAY suggests for what is being typed. */}
              {suggestions.length && !busy ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <span className="text-meta-sm uppercase tracking-wider text-muted-foreground">
                    suggested
                  </span>
                  {suggestions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      title={s.detail ? `${s.group} · ${s.detail}` : s.group}
                      aria-label={`Attach ${s.name}`}
                      onClick={() => toggle(s.id)}
                      className="flex items-center gap-1 rounded-ctl border border-primary/25 bg-surface px-1.5 py-0.5 text-meta-sm text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                    >
                      <Plus className="size-2.5" />
                      {s.name}
                    </button>
                  ))}
                </div>
              ) : null}

              {/* Attached capabilities and files — each removable right here. */}
              {attached.length || files.length || reading ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  {reading ? (
                    <span role="status" className="text-meta-sm text-muted-foreground">
                      Reading {reading} {reading === 1 ? "file" : "files"}…
                    </span>
                  ) : null}
                  {files.map((f) => (
                    <span
                      key={f.id}
                      title={attachmentHint(f)}
                      className={cn(
                        "flex items-center gap-1 rounded-ctl border px-1.5 py-0.5 text-meta-sm",
                        f.error
                          ? "border-destructive/40 bg-destructive/10 text-destructive"
                          : "border-primary/30 bg-primary/10 text-primary",
                      )}
                    >
                      {f.name}
                      <span className="text-[0.75rem] opacity-80">{formatBytes(f.size)}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${f.name}`}
                        onClick={() => setFiles((list) => list.filter((x) => x.id !== f.id))}
                        className="text-primary/70 hover:text-primary"
                      >
                        <X className="size-2.5" />
                      </button>
                    </span>
                  ))}

                  {attached.map((cap) => (
                    <span
                      key={cap.id}
                      title={cap.detail ? `${cap.group} · ${cap.detail}` : cap.group}
                      className="flex items-center gap-1 rounded-ctl border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-meta-sm text-primary"
                    >
                      <span className="text-primary/60">{cap.group}</span>
                      {cap.name}
                      <button
                        type="button"
                        aria-label={`Remove ${cap.name}`}
                        onClick={() => detach(cap.id)}
                        className="text-primary/70 hover:text-primary"
                      >
                        <X className="size-2.5" />
                      </button>
                    </span>
                  ))}
                  {attached.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => composer.clear()}
                      className="rounded-ctl px-1 text-meta-sm text-muted-foreground hover:text-primary"
                    >
                      <Eraser className="size-3" aria-hidden="true" />
                      clear all
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div
                ref={toolbarRef}
                className="chat-toolbar mt-1.5 flex min-w-0 flex-wrap items-center justify-between gap-2"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {!glassComposer ? attachControl : null}

                  {/* Models — unified selection: default brain routing + per-turn pinned overrides */}
                  <DropdownMenu
                    onOpenChange={(open) => {
                      if (open) void modelRegistry.refresh();
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 gap-1 px-2 text-note"
                        title="Model selection and routing"
                        aria-label="Models"
                      >
                        <Boxes className="size-3.5" />
                        <span className="chat-btn-text">Models</span>
                        {attachedModelCount || registry.selected.length ? (
                          <span className="rounded-ctl bg-primary/20 px-1 text-meta-sm text-primary">
                            {attachedModelCount + registry.selected.length}
                          </span>
                        ) : null}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
                      <RouteModeControls
                        mode={registry.routeMode}
                        showAll={registry.showAll}
                        hidden={hiddenModelCount}
                        picks={registry.selected.length}
                      />

                      {/* Sub-section 1: Default brain routing (persistent) */}
                      <div className="px-2 py-1">
                        <div className="flex items-center justify-between text-note-sm font-bold uppercase text-muted-foreground">
                          <span>Default Brain</span>
                          <span className="text-meta-sm font-normal lowercase">
                            {registry.selected.length
                              ? `${registry.selected.length} picked`
                              : "auto"}
                          </span>
                        </div>
                        <div className="text-note-sm text-muted-foreground">
                          Persistent routing for all turns
                        </div>
                      </div>

                      <DropdownMenuCheckboxItem
                        checked={registry.selected.length === 0}
                        onCheckedChange={() => modelRegistry.clearSelection()}
                        onSelect={(e) => e.preventDefault()}
                      >
                        <span className="truncate">Auto</span>
                        <span className="ml-auto text-meta-sm text-muted-foreground">
                          {registry.policy}
                        </span>
                      </DropdownMenuCheckboxItem>
                      {selectableCount > 8 ? (
                        <div className="px-2 py-1">
                          <Input
                            value={modelQuery}
                            onChange={(event) => setModelQuery(event.target.value)}
                            onKeyDown={(event) => event.stopPropagation()}
                            placeholder="Search models"
                            aria-label="Search models"
                            className="h-7 text-note"
                          />
                        </div>
                      ) : null}
                      {registryGroups.map((group) => (
                        <div key={group.label}>
                          <DropdownMenuLabel className="text-note-sm uppercase text-muted-foreground">
                            {group.label}
                          </DropdownMenuLabel>
                          {group.models.map((m) => (
                            <DropdownMenuCheckboxItem
                              key={m.id}
                              checked={registry.selected.includes(m.id)}
                              disabled={
                                m.visibility === "disabled" || (m.visibility == null && !m.eligible)
                              }
                              onCheckedChange={() => modelRegistry.toggle(m.id)}
                              onSelect={(e) => e.preventDefault()}
                            >
                              <span className="truncate">{m.choiceLabel || m.label}</span>
                              <span className="ml-2 shrink-0 text-meta-sm text-muted-foreground">
                                {m.badge || (m.type === "local" ? "LOCAL" : "")}
                                {m.marks?.length ? ` · ${m.marks.join(", ")}` : ""}
                              </span>
                              {m.disabledReason ? (
                                <span className="ml-auto shrink-0 text-meta-sm text-muted-foreground">
                                  {m.disabledReason}
                                </span>
                              ) : null}
                            </DropdownMenuCheckboxItem>
                          ))}
                        </div>
                      ))}
                      {registry.hint ? (
                        <DropdownMenuLabel className="text-note-sm font-normal normal-case text-muted-foreground">
                          {registry.hint}
                        </DropdownMenuLabel>
                      ) : null}
                      {registry.loading ? (
                        <div className="px-2 py-1">
                          <LoadingState rows={0} />
                        </div>
                      ) : null}
                      {!registry.loading && !registryGroups.length ? (
                        <DropdownMenuLabel className="text-note-sm font-normal text-muted-foreground">
                          {registry.error ??
                            "No models detected yet — install Ollama or add an API key."}
                        </DropdownMenuLabel>
                      ) : null}
                      {!registry.loading && !registryGroups.length && registry.error ? (
                        <div className="px-2 pb-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 gap-1 px-2 text-note text-accent"
                            onClick={() => modelRegistry.refresh(true)}
                          >
                            <RotateCcw className="size-3" aria-hidden="true" />
                            Retry
                          </Button>
                        </div>
                      ) : null}

                      {/* Sub-section 2: Just for this message (per-turn override) */}
                      <DropdownMenuSeparator />
                      <div className="px-2 py-1">
                        <div className="flex items-center justify-between text-note-sm font-bold uppercase text-muted-foreground">
                          <span>Just for this message</span>
                          <span className="text-meta-sm font-normal lowercase">
                            {attachedModelCount ? `${attachedModelCount} pinned` : "none"}
                          </span>
                        </div>
                        <div className="text-note-sm text-muted-foreground">
                          Pin models to the composer for this turn only
                        </div>
                      </div>
                      {modelGroup?.items.length ? (
                        modelGroup.items.map((item) => (
                          <DropdownMenuCheckboxItem
                            key={item.id}
                            checked={attachedIds.includes(item.id)}
                            onCheckedChange={() => toggle(item.id)}
                            onSelect={(e) => e.preventDefault()}
                          >
                            <span className="truncate">{item.name}</span>
                            {item.detail ? (
                              <span className="ml-2 truncate text-meta-sm text-muted-foreground">
                                {item.detail}
                              </span>
                            ) : null}
                          </DropdownMenuCheckboxItem>
                        ))
                      ) : (
                        <DropdownMenuLabel className="text-note-sm font-normal text-muted-foreground">
                          No catalog models installed to pin
                        </DropdownMenuLabel>
                      )}
                      {attachedModelCount ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onSelect={() =>
                              attached
                                .filter((c) => c.kind === "models")
                                .forEach((c) => composer.detach(c.id))
                            }
                          >
                            <Trash2 className="size-4" /> Clear turn pinned models
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>

                  {/* Capabilities, Library (live with /library), Projects (live
                      with /projects) and slash commands. Whatever does not fit
                      the toolbar width moves into More with the same menu. */}
                  {shownSecondary.map((item) => (
                    <DropdownMenu
                      key={item.id}
                      onOpenChange={(open) => {
                        // Anything installed since the menu was last opened shows up now.
                        if (open && item.id === "capabilities") void refreshWorkspaceScan(true);
                      }}
                    >
                      <DropdownMenuTrigger asChild>
                        {item.id === "commands" ? (
                          <IconAction icon={Slash} label="Commands" variant="outline" />
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 gap-1 px-2 text-note"
                            title={item.label}
                            aria-label={item.label}
                          >
                            <item.icon className="size-3.5" />
                            <span className="chat-btn-text">{item.label}</span>
                            {item.count ? (
                              <span className="rounded-ctl bg-primary/20 px-1 text-meta-sm text-primary">
                                {item.count}
                              </span>
                            ) : null}
                          </Button>
                        )}
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="start"
                        className={cn(
                          "max-h-80 overflow-y-auto",
                          item.id === "capabilities" || item.id === "commands" ? "w-60" : "w-64",
                        )}
                      >
                        {item.menu}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ))}

                  {moreSecondary.length ? (
                    <DropdownMenu
                      onOpenChange={(open) => {
                        if (open && moreSecondary.some((item) => item.id === "capabilities"))
                          void refreshWorkspaceScan(true);
                      }}
                    >
                      <DropdownMenuTrigger asChild>
                        <IconAction icon={MoreHorizontal} label="More" variant="outline" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-56">
                        {moreSecondary.map((item) => (
                          <DropdownMenuSub key={item.id}>
                            <DropdownMenuSubTrigger>
                              <item.icon className="size-4" /> {item.label}
                              {item.count ? (
                                <span className="ml-auto text-meta-sm text-muted-foreground">
                                  {item.count}
                                </span>
                              ) : null}
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-80 w-64 overflow-y-auto">
                              {item.menu}
                            </DropdownMenuSubContent>
                          </DropdownMenuSub>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>

                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const all = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    if (!all.length) return;
                    const { take, dropped } = fitAttachments(files.length + reading, all.length);
                    const picked = all.slice(0, take);
                    const cut = droppedNotice(dropped);
                    if (cut) setHoldNotice(cut);
                    if (!picked.length) return;
                    // Files are actually read here, so FRIDAY analyses content, not names. Send waits for them.
                    setReading((n) => n + picked.length);
                    void readAttachments(picked)
                      .then((items) => setFiles((list) => [...list, ...items].slice(0, MAX_FILES)))
                      .finally(() => setReading((n) => Math.max(0, n - picked.length)));
                  }}
                />

                <div className="flex shrink-0 items-center gap-1">
                  <IconAction
                    icon={RotateCcw}
                    label="Regenerate last answer"
                    variant="outline"
                    onClick={() => brain.regenerate()}
                    disabled={busy || state.messages.length === 0}
                  />

                  <IconAction
                    icon={ClipboardCopy}
                    label="Copy transcript"
                    onClick={() => void copyText(transcriptText())}
                    disabled={state.messages.length === 0}
                  />

                  <Button
                    variant="outline"
                    size="sm"
                    className="chat-icon-btn relative h-7 px-2"
                    disabled
                    aria-label="Microphone off in chat"
                    title="Chat does not use the microphone. Auto mode listens."
                  >
                    <Mic className="size-3.5" />
                    <span aria-hidden="true" className="chat-hover-label chat-hover-label-end">
                      Mic off · Auto mode listens
                    </span>
                  </Button>

                  {!glassComposer ? sendControl : null}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
