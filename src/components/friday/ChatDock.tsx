import {
  forwardRef,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  Blocks,
  Boxes,
  Briefcase,
  Check,
  ClipboardCopy,
  Copy,
  CornerDownRight,
  Eraser,
  Library,
  MessageSquarePlus,
  Mic,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  Slash,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useNavigate, useRouter } from "@tanstack/react-router";
// Bundled locally so the small static mark renders inside the offline desktop app.
import logoUrl from "@/assets/friday-logo.png";
import {
  ActionsMenu,
  HistoryMenu,
  RenameChatField,
  SavedChatRows,
} from "@/components/friday/ChatHistoryMenus";
import { ModelQuickPick } from "@/components/friday/ModelQuickPick";
import { ChatTranscript } from "@/components/friday/ChatMessages";
import { IconAction, LevelSwitch } from "@/components/friday/ChatToolbar";
import {
  DockBox,
  remPx,
  useDockRows,
  useFrameBase,
  useFrameLevel,
} from "@/components/friday/main-frame";
import { slashTyped } from "@/components/friday/skills/slash-typed";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { resolveUiStyle } from "@/lib/friday/appearance";
import { isStopEverything } from "@/lib/friday/assistant-conduct";
import {
  attachmentDirective,
  attachmentHint,
  attachmentOwnerText,
  formatBytes,
  MAX_FILES,
  type Attachment,
} from "@/lib/friday/attachments";
import { brain, VOICE_SEND, type BrainState, type Message } from "@/lib/friday/brain-engine";
import { flatten, suggestCapabilities } from "@/lib/friday/capabilities";
import { isNotableRoute } from "@/lib/friday/capability-runtime";
import { stepInLine } from "@/lib/friday/runners-view";
import { useRunners } from "@/lib/friday/use-runners";
import { useCapabilityCards } from "@/lib/friday/capability-trees";
import { transcriptText } from "@/lib/friday/chat-export";
import type { ChatHistory } from "@/lib/friday/chat-history-controller";
import type { Session } from "@/lib/friday/chat-history";
import {
  chatLevel,
  DOCK_LINE_H,
  levelForKey,
  useChatLevel,
  useToolbarFit,
  visibleMessages,
  type ChatLevel,
} from "@/lib/friday/chat-level";
import {
  BUSY_SWITCH_MESSAGE,
  chatSendHold,
  chatStatusLabel,
  chatSwitchHold,
  kernelChatNotice,
  READING_MESSAGE,
} from "@/lib/friday/chat-turn";
import { copyText } from "@/lib/friday/clipboard";
import { composer, type QueuedLine } from "@/lib/friday/composer";
import { warmForTyping } from "@/lib/friday/pc-model-plan";
import { isDesktopApp, refreshWorkspaceScan } from "@/lib/friday/desktop";
import {
  armDiagramExplanation,
  clearDiagramExplanation,
  enrichDiagramOcr,
  readAttachmentDiagrams,
} from "@/lib/friday/flow-diagram";
import { flowStudio } from "@/lib/friday/flow-studio-store";
import { library, looksLikeLibraryTeach, shouldAutoTeach } from "@/lib/friday/library-engine";
import { isSheetName } from "@/lib/friday/library-logic";
import { modelRegistry } from "@/lib/friday/model-registry";
import { routeTarget } from "@/lib/friday/notifications";
import { readLocalState, writeState } from "@/lib/friday/persist";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";
import { mergeTurnExtra, turnAwarenessExtra } from "@/lib/friday/turn-awareness";
import { shallowEqual } from "@/lib/friday/use-assistant-mode";
import { useBrainSlice } from "@/lib/friday/use-brain";
import { useCapabilityGroups } from "@/lib/friday/use-capability-groups";
import { useChatHistory } from "@/lib/friday/use-chat-history";
import { useKernelLive, useKernelStatus } from "@/lib/friday/use-kernel-status";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { usePreferences } from "@/lib/friday/use-preferences";
import { isPlainStop } from "@/lib/friday/wake-word";
import { cn } from "@/lib/utils";

/**
 * Conversation + chat, docked directly under the FRIDAY graphic.
 *
 * Everything lives in one panel at one of three levels (chat-level.ts):
 * Compact shows the last few messages under the graphic, Expanded shows every
 * message under a smaller graphic, and Full chat covers the graphic with a
 * saved-chats rail and a centred conversation. The input stays uncontrolled at
 * the bottom; its words and files live in the shared composer store. Nothing
 * polls, and each part reads only its own piece of the state: the header, the
 * transcript, the composer and the toolbar are drawn apart, and the words of a
 * streaming reply reach the one line that shows them.
 */

/** The composer grows with its text up to about eight lines, then scrolls. */
const INPUT_MAX_PX = 184;
/** The steps of a turn come with the first turn. */
const TurnTrace = lazy(() =>
  import("@/components/friday/TurnTrace").then((m) => ({ default: m.TurnTrace })),
);
const PromptsAsTyped = lazy(() =>
  import("@/components/friday/skills/PromptCommands").then((m) => ({ default: m.PromptsAsTyped })),
);

/** What the toolbar's menus show: fetched once the dock is idle, drawn only while a menu is open. */
const loadMenus = () => import("@/components/friday/ChatMenus");
const ModelsMenu = lazy(() => loadMenus().then((m) => ({ default: m.ModelsMenu })));
const CapabilitiesMenu = lazy(() => loadMenus().then((m) => ({ default: m.CapabilitiesMenu })));
const LibraryMenu = lazy(() => loadMenus().then((m) => ({ default: m.LibraryMenu })));
const ProjectsMenu = lazy(() => loadMenus().then((m) => ({ default: m.ProjectsMenu })));
const CommandsMenu = lazy(() => loadMenus().then((m) => ({ default: m.CommandsMenu })));

/** The box grows with the text and stops at `room` (what the transcript can give), a third of the window, or its cap. */
function fitInput(el: HTMLTextAreaElement | null, room: number | null = null) {
  if (!el) return;
  el.style.height = "auto";
  const window_ =
    typeof window === "undefined" ? INPUT_MAX_PX : Math.round(window.innerHeight * 0.35);
  const cap = Math.max(
    room === null ? 96 : 36,
    Math.min(window_, room ?? 320, room === null ? 320 : INPUT_MAX_PX),
  );
  el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
}

const RAIL_KEY = "friday.chat.rail";

/* ------------------------------------------------------------------ sending */

type Surface = "chat" | "voice";

/**
 * Send one line with its files: the one path for the box in the chat, the box in the voice window and a line that
 * waited. `typed` is what the owner wrote; a bare attachment has none and goes out with a stand-in line.
 */
function sendLine(input: {
  typed: string;
  files: Attachment[];
  surface: Surface;
  editing?: string | null;
}): { accepted: boolean; message: string | null } {
  const { typed, files, surface, editing = null } = input;
  const text = typed || "Analyse the attached file(s).";
  // Attached capabilities become a real instruction block plus concrete
  // model ids for this turn, not a cosmetic "[context: …]" suffix.
  // Explicit picks from the model menu pin this turn; empty = Auto, and the
  // free-first router chooses (and falls back on 429/quota) on its own.
  const { extra, modelIds: pinned } = composer.directive();
  const registry = modelRegistry.getSnapshot();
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
    ...(surface === "voice" ? VOICE_SEND : { routingSurface: "chat" as const }),
    // Only words the owner really typed count as his; the stand-in line for a bare attachment does not.
    ...(typed ? { promptOrigin: "typed" as const } : {}),
  };
  // An edited last message replaces that message and its answer; anything else is a new turn.
  const sent =
    (editing ? brain.resendEdited(editing, text, turnOptions) : null) ??
    brain.send(text, turnOptions);
  if (!sent.accepted) clearDiagramExplanation();
  return { accepted: sent.accepted, message: sent.message ?? null };
}

const runOffer = (runId: string, key: string) => void brain.runOffer(runId, key);
const sendChip = (prompt: string) => void brain.send(prompt);

/* ------------------------------------------------------------------ the header */

const liveRunOf = (state: BrainState) =>
  state.runs.find((run) => run.id === state.activeRunId) ?? state.runs[0] ?? null;

/** What the header says of the turn, as plain values: the words of a reply never draw it again. */
const selectHeader = (state: BrainState) => {
  const run = liveRunOf(state);
  const busy = Boolean(state.activeRunId);
  return {
    busy,
    count: state.messages.length,
    status: chatStatusLabel({
      busy,
      count: state.messages.length,
      executeDetail: run?.stages.find((stage) => stage.id === "execute")?.detail ?? "",
      hasAnswerText: Boolean(run?.answer),
    }),
    answered: run?.answeredBy?.line ?? "",
    badge: run?.answeredBy?.badge ?? "",
    route: run?.answeredBy?.route ?? null,
    open: Boolean(busy && run && state.activeRunId === run.id && !run.answeredBy?.line),
    runId: state.activeRunId || run?.id || "",
    startedAt: run?.startedAt ?? 0,
    modelId: run?.answeredBy?.modelId ?? "",
  };
};

const ChatHeader = memo(function ChatHeader({
  full,
  level,
  typing,
  searching,
  onSearch,
  sessions,
  history,
  onSwitch,
}: {
  full: boolean;
  /** The owner's level, at once on the switch even while the window still glides there. */
  level: ChatLevel;
  /** Words stand in the box: the model chip then says which model will answer them. */
  typing: boolean;
  searching: boolean;
  onSearch: () => void;
  sessions: Session[];
  history: ChatHistory;
  onSwitch: (id: string) => void;
}) {
  const head = useBrainSlice(selectHeader, shallowEqual);
  const drafting = typing && !head.busy;
  const showUsed = Boolean(head.answered && !head.open && !drafting);
  const stripRunId = head.runId;
  const stripBadge = showUsed ? head.badge : "";
  // The route line rides in the answered-by slot: always as the hover text, and in the strip when two models ran or
  // one stood in for another.
  const stripRoute = showUsed ? head.route : null;
  const stripRouteLine = stripRoute && isNotableRoute(stripRoute) ? stripRoute.reason : "";
  // Another runner answered because the first one could not load the model: said once, quietly, here.
  const lastStep = useRunners().state?.last;
  const stripRunner = showUsed ? stepInLine(lastStep, head) : "";
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            head.busy ? "bg-warning pulse-dot" : "bg-accent shadow-[0_0_8px_var(--color-accent)]",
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
          {head.status}
          {stripBadge ? ` · ${stripBadge}` : ""}
          {stripRouteLine ? ` · ${stripRouteLine}` : ""}
          {stripRunner ? ` · ${stripRunner}` : ""}
        </span>
        <ModelQuickPick surface="chat" typing={typing} />
        {stripRunId ? (
          <Suspense fallback={null}>
            <TurnTrace runId={stripRunId} />
          </Suspense>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-1">
        <IconAction
          icon={Search}
          label={searching ? "Close search" : "Search conversation"}
          below
          aria-pressed={searching}
          onClick={onSearch}
        />

        {/* Chat history / switch */}
        <HistoryMenu sessions={sessions} history={history} onSwitch={onSwitch} />

        <IconAction
          icon={MessageSquarePlus}
          label="New chat"
          below
          onClick={() => history.newChat()}
        />

        {/* Chat actions */}
        <ActionsMenu history={history} hasMessages={head.count > 0} busy={head.busy} />

        <LevelSwitch level={level} />
      </div>
    </>
  );
});

/* ------------------------------------------------------------------ the composer */

/** What another part of the window may do with the box. */
export type ComposerHandle = {
  /** Put the owner's last message back into the box, to change it and send it again. */
  edit: (message: Message) => void;
  focus: () => void;
  /** The room of the box changed: give its words the height they may have now. */
  fit: () => void;
};

const useAttached = () =>
  useSyncExternalStore(composer.subscribe, composer.getSnapshot, composer.getSnapshot);
const useComposerTurn = () =>
  useSyncExternalStore(composer.subscribe, composer.getTurn, composer.getTurn);

/** Related capabilities FRIDAY suggests for what is being typed, and the upkeep of the attached ones. */
const Suggestions = memo(function Suggestions({ draft, busy }: { draft: string; busy: boolean }) {
  const groups = useCapabilityGroups();
  const listing = useCapabilityCards();
  const listRead = !listing.supported || listing.items.length > 0;
  const attached = useAttached();
  const live = useMemo(() => flatten(groups), [groups]);
  // A capability that disappeared (model removed, plugin uninstalled) drops
  // itself the moment the live catalog changes.
  useEffect(() => {
    if (live.length && listRead) composer.reconcile(live);
  }, [live, listRead]);
  const suggestions = useMemo(
    () =>
      suggestCapabilities(
        draft,
        groups,
        attached.map((c) => c.id),
      ),
    [draft, groups, attached],
  );
  if (!suggestions.length || busy) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      <span className="text-meta-sm uppercase tracking-wider text-muted-foreground">suggested</span>
      {suggestions.map((s) => (
        <button
          key={s.id}
          type="button"
          title={s.detail ? `${s.group} · ${s.detail}` : s.group}
          aria-label={`Attach ${s.name}`}
          onClick={() => composer.toggle(s)}
          className="flex items-center gap-1 rounded-ctl border border-primary/25 bg-surface px-1.5 py-0.5 text-meta-sm text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
        >
          <Plus className="size-2.5" />
          {s.name}
        </button>
      ))}
    </div>
  );
});

/** Attached capabilities, files and the line that waits, each removable right here. */
const Attached = memo(function Attached({ onTakeBack }: { onTakeBack: () => void }) {
  const attached = useAttached();
  const { files, reading, queued } = useComposerTurn();
  if (!attached.length && !files.length && !reading && !queued) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {queued ? (
        <span className="flex max-w-full items-center gap-1 rounded-ctl border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-meta-sm text-accent">
          <CornerDownRight className="size-2.5 shrink-0" aria-hidden="true" />
          <button
            type="button"
            title="Goes out when this answer is done. Click to change it."
            onClick={onTakeBack}
            className="max-w-72 truncate hover:underline"
          >
            Next: {queued.text}
            {queued.files.length ? ` (+${queued.files.length} files)` : ""}
          </button>
          <button
            type="button"
            aria-label="Remove the waiting message"
            onClick={() => composer.takeQueued()}
            className="text-accent/70 hover:text-accent"
          >
            <X className="size-2.5" />
          </button>
        </span>
      ) : null}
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
            onClick={() => composer.removeFile(f.id)}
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
            onClick={() => composer.detach(cap.id)}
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
  );
});

/** The attach button and its menu: pick files, paste, remove. */
const AttachControl = memo(function AttachControl({
  onPick,
  onPasteText,
  onNotice,
}: {
  onPick: () => void;
  onPasteText: (text: string) => void;
  onNotice: (line: string | null) => void;
}) {
  const { files, reading } = useComposerTurn();
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) return onPasteText(text);
      // No words: a picture that was copied goes in as a file.
      const pictures: File[] = [];
      for (const item of (await navigator.clipboard.read?.()) ?? []) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) pictures.push(new File([await item.getType(type)], "clipboard.png", { type }));
      }
      onNotice(pictures.length ? composer.addFiles(pictures) : "The clipboard is empty.");
    } catch {
      onNotice("Windows did not let FRIDAY read the clipboard. Press Ctrl+V in the box instead.");
    }
  };
  return (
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
        <DropdownMenuItem onSelect={onPick} disabled={files.length + reading >= MAX_FILES}>
          <Paperclip className="size-4" /> Attach files…
          <span className="ml-auto text-meta-sm text-muted-foreground">
            {files.length}/{MAX_FILES}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void paste()}>
          <Copy className="size-4" /> Paste from clipboard
        </DropdownMenuItem>
        {files.length ? (
          <>
            <DropdownMenuSeparator />
            {files.map((f) => (
              <DropdownMenuItem key={f.id} onSelect={() => composer.removeFile(f.id)}>
                <X className="size-4" />
                <span className="truncate">{f.name}</span>
                <span className="ml-auto text-meta-sm text-muted-foreground">
                  {formatBytes(f.size)}
                </span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onSelect={() => composer.clearFiles()}>
              <Trash2 className="size-4" /> Remove all files
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

const selectActiveRun = (state: BrainState) => state.activeRunId;
const selectHasMessages = (state: BrainState) => state.messages.length > 0;

/**
 * The box the owner writes in, with its files, notices and the line that waits. The chat has it with the toolbar under
 * it; the voice window has the same box without one, and what is written there is answered aloud. The words, the files
 * and the waiting line live in the composer store, so a change of mode or page loses none of them.
 */
export const Composer = memo(
  forwardRef<
    ComposerHandle,
    {
      surface: Surface;
      /** The room the box may grow into without moving anything outside the dock, or null when it is free. */
      room?: (() => number | null) | undefined;
      toolbarRef?: RefObject<HTMLDivElement | null>;
      /** Words stand in the box, or none do. */
      onTyping?: (typing: boolean) => void;
      /** A line is about to go out, and it was taken: the voice window ends what she is saying and thinks along. */
      onSend?: () => void;
      onSent?: (text: string) => void;
      onStop?: () => void;
    }
  >(function Composer({ surface, room, toolbarRef, onTyping, onSend, onSent, onStop }, handle) {
    const chat = surface === "chat";
    const prefs = usePreferences();
    const activeRunId = useBrainSlice(selectActiveRun);
    const busy = activeRunId !== null;
    const { files, reading } = useComposerTurn();
    // Keep keystrokes out of React state: the box is uncontrolled, and React only hears when it is empty or not, so
    // the Send button updates once and not once per character.
    const [hasInput, setHasInput] = useState(() => Boolean(composer.draft().trim()));
    /** Why the last typed send did not start. The draft stays. */
    const [holdNotice, setHoldNotice] = useState<string | null>(null);
    /** A debounced copy of the draft, only used to compute suggestions. */
    const [draft, setDraft] = useState("");
    const fileRef = useRef<HTMLInputElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const roomRef = useRef(room);
    useEffect(() => {
      roomRef.current = room;
      onTyping?.(hasInput);
    });
    const kernel = useKernelStatus();
    const kernelLive = useKernelLive();
    const kernelNotice = kernelChatNotice({
      desktop: isDesktopApp(),
      connected: kernel.connected,
      polled: kernelLive.at !== null,
    });
    const visibleNotice = holdNotice === READING_MESSAGE && reading === 0 ? null : holdNotice;

    // Debounce the draft used for suggestions: they refresh a quarter second after the last key.
    const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(
      () => () => {
        if (draftTimer.current) clearTimeout(draftTimer.current);
      },
      [],
    );
    const fit = useCallback(() => fitInput(inputRef.current, roomRef.current?.() ?? null), []);

    const noteDraft = useCallback((value: string) => {
      if (!value.trim()) composer.setEditing(null);
      composer.setDraft(value);
      setHasInput(Boolean(value.trim()));
      if (draftTimer.current) clearTimeout(draftTimer.current);
      draftTimer.current = setTimeout(() => setDraft(value), 250);
    }, []);

    /** Put words into the box from outside a key press. */
    const put = useCallback(
      (value: string, focus = true) => {
        const textarea = inputRef.current;
        if (!textarea) return;
        textarea.value = value;
        noteDraft(value);
        fit();
        if (focus) {
          textarea.focus({ preventScroll: true });
          textarea.setSelectionRange(value.length, value.length);
        }
      },
      [fit, noteDraft],
    );

    useImperativeHandle(
      handle,
      () => ({
        edit: (message) => {
          if (brain.getSnapshot().activeRunId) return;
          put(message.text);
          composer.setEditing(message.id);
        },
        focus: () => inputRef.current?.focus({ preventScroll: true }),
        fit: () => {
          if (inputRef.current?.value) fit();
        },
      }),
      [fit, put],
    );

    // The words of last time are back in the box: give it their height before the first paint can show it wrong.
    useEffect(() => {
      if (composer.draft()) fit();
    }, [fit]);

    // Typing is live the moment FRIDAY opens — no click needed. Focus is taken
    // once after the first paint, and once more only if the OS window gains
    // focus later (Electron activation can swallow the first attempt). No
    // timers, no polling, and never while another field is in use. The voice
    // window keeps its keys (push-to-talk), so its box waits for a click.
    useEffect(() => {
      if (!chat) return;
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
    }, [chat]);

    const emptyBox = () => {
      if (draftTimer.current) clearTimeout(draftTimer.current);
      draftTimer.current = null;
      if (inputRef.current) inputRef.current.value = "";
      fit();
      setHasInput(false);
      setDraft("");
      setHoldNotice(null);
      window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    };

    const send = () => {
      const typed = inputRef.current?.value.trim() ?? "";
      const { files: now, reading: readingNow, editing } = composer.getTurn();
      const text = typed || (now.length ? "Analyse the attached file(s)." : "");
      if (readingNow > 0) {
        setHoldNotice(READING_MESSAGE);
        return;
      }
      if (!chatSendHold({ text, busy: false }).send) return;
      // A turn is running. "Stop" stops it, the kill switch never waits, and anything else goes out right after it.
      if (brain.getSnapshot().activeRunId && !isStopEverything(typed)) {
        if (isPlainStop(typed)) (onStop ?? brain.stop.bind(brain, "all"))();
        else composer.queue(text, surface);
        if (isPlainStop(typed)) {
          // The box is empty again: what he writes next is a new message, not the edit this one began as.
          composer.setDraft("");
          composer.setEditing(null);
        }
        emptyBox();
        return;
      }
      // An edited last message replaces that message and its answer; anything else is a new turn.
      onSend?.();
      const sent = sendLine({ typed, files: now, surface, editing });
      if (!sent.accepted) {
        const refused = chatSendHold({ text, busy: false, ...sent });
        if (refused.notice) setHoldNotice(refused.notice);
        return;
      }
      composer.sent();
      onSent?.(text);
      emptyBox();
    };

    // The line that waited goes out when the turn before it is done. After Stop, a failure or another chat it goes back
    // into the box instead: he may not want it any more, and no word of his is lost.
    const lastRun = useRef(activeRunId);
    const settleQueue = useCallback(
      (before: string | null) => {
        const waiting: QueuedLine | null = composer.getTurn().queued;
        if (!waiting) return;
        const { runs, activeRunId: running } = brain.getSnapshot();
        if (running) return;
        const done = before !== null && runs.find((run) => run.id === before)?.state === "done";
        if (done) {
          if (waiting.surface === surface) onSend?.();
          const sent = sendLine({
            typed: waiting.text,
            files: waiting.files,
            surface: waiting.surface,
          });
          if (sent.accepted) {
            composer.takeQueued();
            if (waiting.surface === surface) onSent?.(waiting.text);
            return;
          }
          if (sent.message) setHoldNotice(sent.message);
        }
        put(composer.unqueue(), false);
      },
      [onSend, onSent, put, surface],
    );
    useEffect(() => {
      const before = lastRun.current;
      lastRun.current = activeRunId;
      if (activeRunId) return;
      // A moment later: a turn that ends may still start its own repair.
      const timer = setTimeout(() => settleQueue(before), 0);
      return () => clearTimeout(timer);
    }, [activeRunId, settleQueue]);

    const insertCommand = useCallback(
      (command: string) => {
        // The menu that was pressed gives the focus back first.
        window.requestAnimationFrame(() => put(command + (inputRef.current?.value ?? "")));
      },
      [put],
    );

    /** A picked prompt takes the place of the "/…" typed so far. */
    const slashDraft = chat ? slashTyped(draft) : null;
    const replaceSlash = (command: string) => {
      put(command);
      setDraft(command);
    };

    // A draft from a link (`/?draft=`, the Tools page's Ask FRIDAY, validated by the route) lands in the box once when
    // the dock mounts, and is never sent on its own: an empty box takes it, a box with the owner's words keeps them
    // first. The link is then dropped from the address, so a reload never fills the box again.
    const navigate = useNavigate();
    const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null;
    useEffect(() => {
      if (!chat) return;
      const match = router?.state.matches.find((m) => m.routeId === "/");
      const linked = (match?.search as { draft?: unknown } | undefined)?.draft;
      if (typeof linked !== "string" || !linked || !inputRef.current) return;
      const typed = inputRef.current.value;
      put(typed.trim() ? `${typed}\n${linked}` : linked);
      void navigate({ to: "/", search: {}, replace: true });
    }, [chat, router, navigate, put]);

    const takeFiles = useCallback((list: Iterable<File>) => {
      const cut = composer.addFiles(list);
      if (cut) setHoldNotice(cut);
    }, []);
    const pick = useCallback(() => fileRef.current?.click(), []);
    const pasteText = useCallback(
      (text: string) => {
        const typed = inputRef.current?.value ?? "";
        put(typed ? `${typed} ${text.trim()}` : text.trim());
      },
      [put],
    );
    const takeBack = useCallback(() => put(composer.unqueue()), [put]);

    // FRIDAY Glass moves Attach and Send into the capsule composer row;
    // Classic keeps them in the toolbar. Each is rendered exactly once.
    const glassComposer = !chat || resolveUiStyle(prefs) === "glass";
    const attachControl = (
      <AttachControl onPick={pick} onPasteText={pasteText} onNotice={setHoldNotice} />
    );
    const canSend = hasInput || files.length > 0;
    const sendControl = (
      <>
        {busy ? (
          <Button
            size="sm"
            variant="destructive"
            className="friday-send h-7"
            title="Stop this answer"
            onClick={() => (onStop ? onStop() : brain.stop())}
          >
            <Square className="size-3.5" /> Stop
          </Button>
        ) : null}
        {!busy || canSend ? (
          <Button
            size="sm"
            className="friday-send h-7"
            title={busy ? "Send when this answer is done" : "Send"}
            disabled={!canSend || reading > 0}
            onClick={send}
          >
            <Send className="size-3.5" /> Send
          </Button>
        ) : null}
      </>
    );

    return (
      <div>
        <div className="friday-composer">
          {glassComposer ? attachControl : null}
          <Textarea
            ref={inputRef}
            // What stood in the box before this window was drawn; from here on the box owns its words.
            defaultValue={composer.draft()}
            onFocus={() => warmForTyping()}
            onChange={(e) => {
              fit();
              noteDraft(e.currentTarget.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            onPaste={(e) => {
              // A copied picture or file. Text that comes with a picture of itself (a table cell) is pasted as text.
              const data = e.clipboardData;
              if (!data.files.length || data.getData("text/plain")) return;
              e.preventDefault();
              takeFiles(data.files);
            }}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Message FRIDAY"
            placeholder="Type your message…"
            rows={1}
            className="min-h-9 resize-none rounded-2xl py-1.5 leading-6 border-primary/30 bg-card/55 px-3.5 font-mono text-sm cursor-text shadow-[inset_0_1px_0_0_var(--friday-glass-highlight)] transition-colors duration-150 motion-reduce:transition-none hover:border-primary/50 focus-visible:border-primary/70 focus-visible:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-primary)_18%,transparent)]"
          />
          {glassComposer ? sendControl : null}
        </div>
        {chat && kernelNotice ? (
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

        <Suggestions draft={chat ? draft : ""} busy={busy} />
        <Attached onTakeBack={takeBack} />

        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const all = Array.from(e.target.files ?? []);
            e.target.value = "";
            takeFiles(all);
          }}
        />

        {chat ? (
          <ChatToolbarRow
            rowRef={toolbarRef}
            busy={busy}
            onInsert={insertCommand}
            attach={glassComposer ? null : attachControl}
            send={glassComposer ? null : sendControl}
          />
        ) : null}
      </div>
    );
  }),
);

/* ------------------------------------------------------------------ the toolbar */

const readLibraryCount = () => library.list().length;
const readProjectCount = () => projectWorkspaces.list().length;

/** Copies the whole chat, and says so for a moment, like the copy button of one message. */
function CopyTranscript({ disabled }: { disabled: boolean }) {
  const [note, setNote] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), note === "copied" ? 1200 : 4000);
    return () => clearTimeout(timer);
  }, [note]);
  return (
    <IconAction
      icon={note === "copied" ? Check : ClipboardCopy}
      label={
        note === "copied"
          ? "Copied"
          : note === "failed"
            ? "Windows did not let FRIDAY copy"
            : "Copy transcript"
      }
      onClick={() =>
        void copyText(transcriptText()).then(
          (ok) => setNote(ok ? "copied" : "failed"),
          () => setNote("failed"),
        )
      }
      disabled={disabled}
    />
  );
}

/** Models, Capabilities, Library, Projects, Commands and the small actions. The menus are built while they are open. */
const ChatToolbarRow = function ChatToolbarRow({
  rowRef,
  busy,
  onInsert,
  attach,
  send,
}: {
  rowRef: RefObject<HTMLDivElement | null> | undefined;
  busy: boolean;
  onInsert: (command: string) => void;
  attach: React.ReactNode;
  send: React.ReactNode;
}) {
  const own = useRef<HTMLDivElement>(null);
  const toolbarRef = rowRef ?? own;
  const secondaryShown = useToolbarFit(toolbarRef);
  const hasMessages = useBrainSlice(selectHasMessages);
  const attached = useAttached();
  const picked = useModelRegistry().selected.length;
  const attachedModelCount = attached.filter((c) => c.kind === "models").length;
  const attachedCapabilityCount = attached.length - attachedModelCount;
  const [libraryCount, setLibraryCount] = useState(readLibraryCount);
  const [projectCount, setProjectCount] = useState(readProjectCount);
  useEffect(() => library.subscribe(() => setLibraryCount(readLibraryCount())), []);
  useEffect(() => projectWorkspaces.subscribe(() => setProjectCount(readProjectCount())), []);
  useEffect(() => {
    const idle = window.setTimeout(() => void loadMenus().catch(() => undefined), 1500);
    return () => window.clearTimeout(idle);
  }, []);

  // Secondary toolbar buttons in overflow order; the ones that do not fit
  // the measured width move into "More" with the very same menus.
  const secondary = [
    {
      id: "capabilities",
      label: "Capabilities",
      icon: Blocks,
      menu: <CapabilitiesMenu />,
      count: attachedCapabilityCount,
    },
    { id: "library", label: "Library", icon: Library, menu: <LibraryMenu />, count: libraryCount },
    {
      id: "projects",
      label: "Projects",
      icon: Briefcase,
      menu: <ProjectsMenu />,
      count: projectCount,
    },
    {
      id: "commands",
      label: "Commands",
      icon: Slash,
      menu: <CommandsMenu onInsert={onInsert} />,
      count: 0,
    },
  ];
  const shownSecondary = secondary.slice(0, secondaryShown);
  const moreSecondary = secondary.slice(secondaryShown);

  return (
    <div
      ref={toolbarRef}
      className="chat-toolbar mt-1.5 flex min-w-0 flex-wrap items-center justify-between gap-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {attach}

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
              {attachedModelCount || picked ? (
                <span className="rounded-ctl bg-primary/20 px-1 text-meta-sm text-primary">
                  {attachedModelCount + picked}
                </span>
              ) : null}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
            <Suspense fallback={null}>
              <ModelsMenu />
            </Suspense>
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
              <Suspense fallback={null}>{item.menu}</Suspense>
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
                    <Suspense fallback={null}>{item.menu}</Suspense>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <IconAction
          icon={RotateCcw}
          label="Regenerate last answer"
          variant="outline"
          onClick={() => brain.regenerate()}
          disabled={busy || !hasMessages}
        />

        <CopyTranscript disabled={!hasMessages} />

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

        {send}
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ the dock */

const selectDock = (state: BrainState) => ({
  messages: state.messages,
  activeRunId: state.activeRunId,
  approval: state.approval,
  extras: state.turnExtras,
});

export const ChatDock = memo(function ChatDock() {
  const state = useBrainSlice(selectDock, shallowEqual);
  const prefs = usePreferences();
  const bubbleStyle = prefs.fields["bubbleStyle"] ?? "Compact";
  const showTimestamps = prefs.toggles["chatTimestamps"] === true;
  const userBubbleClass =
    bubbleStyle === "Full"
      ? "bubble-user px-3.5 py-2.5 text-sm"
      : bubbleStyle === "Comfortable"
        ? "bubble-user px-3 py-2 text-sm"
        : "bubble-user px-2.5 py-1.5 text-xs";
  const picked = useChatLevel();
  const framed = useFrameLevel();
  const base = useFrameBase();
  // In the main window the text follows the window's glide; the switch shows the owner's pick at once.
  const level = framed ?? picked;
  const full = level === 3;
  const busy = Boolean(state.activeRunId);
  const [typing, setTyping] = useState(false);
  /** Why the last chat switch did not happen. */
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);
  const shownNotice = switchNotice === BUSY_SWITCH_MESSAGE && !busy ? null : switchNotice;
  // The saved-chats rail stays open or closed the way the owner left it.
  const [railOpen, setRailOpen] = useState(() => readLocalState<boolean>(RAIL_KEY) !== false);
  const toggleRail = () =>
    setRailOpen((open) => {
      writeState(RAIL_KEY, !open);
      return !open;
    });
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [dropping, setDropping] = useState(false);
  const { history, view: chatHistory } = useChatHistory(state.messages, busy);
  const sessions = chatHistory.sessions;

  const composerRef = useRef<ComposerHandle>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const glass = resolveUiStyle(prefs) === "glass";
  useDockRows(
    [headRef, footRef],
    // The composer with one line of text, its padding and the toolbar: what stands there whatever is typed.
    () =>
      (headerRef.current?.offsetHeight ?? 0) +
      (toolbarRef.current?.offsetHeight ?? 0) +
      remPx() * (2.25 + 1 + 0.375 + (glass ? 0.625 : 0)) +
      (glass ? 5 : 3),
    `${glass}:${full}`,
  );
  /** How tall the box may get before the dock would have to grow: it takes the room of the transcript, but one line. */
  const composerRoom = useCallback((): number | null => {
    if (!base || framed === 3) return null;
    const box = sectionRef.current?.querySelector("textarea");
    const rows = (headRef.current?.offsetHeight ?? 0) + (footRef.current?.offsetHeight ?? 0);
    return box ? base() - (rows - box.offsetHeight) - (DOCK_LINE_H * remPx()) / 16 - 2 : null;
  }, [base, framed]);
  // Another size has another room for a long draft. The window has set its new measure by the time this runs.
  useEffect(() => composerRef.current?.fit(), [picked, composerRoom]);

  const navigate = useNavigate();
  const openRoute = useCallback(
    (route: string) => void navigate(routeTarget(route) as never),
    [navigate],
  );
  const editLast = useCallback((message: Message) => composerRef.current?.edit(message), []);

  // One switch path for the history menu and the Full chat rail. The open chat is saved first.
  const switchChat = useCallback(
    (id: string) => {
      const idle = !brain.getSnapshot().activeRunId;
      if (idle) history.switchTo(id);
      setSwitchNotice(chatSwitchHold(idle).notice);
    },
    [history],
  );

  const renaming = chatHistory.renamingId
    ? (sessions.find((x) => x.id === chatHistory.renamingId) ?? null)
    : null;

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

  const closeSearch = useCallback(() => {
    setSearching(false);
    setQuery("");
  }, []);
  const toggleSearch = useCallback(
    () => (searching ? closeSearch() : setSearching(true)),
    [searching, closeSearch],
  );

  // The transcript fills what the header and the composer leave; on its own (no main window around it) Compact and
  // Expanded keep a height of their own.
  const transcriptClass = cn(
    "space-y-2 overflow-y-auto px-3 py-2 text-sm",
    framed !== null || full ? "min-h-0 flex-1" : level === 1 ? "max-h-[7.5rem]" : "max-h-88",
    full && "px-4 py-3",
  );

  return (
    <DockBox>
      <section
        ref={sectionRef}
        aria-label="Conversation"
        onKeyDown={(e) => {
          // Alt+1/2/3 switch the chat size only while focus is inside the chat.
          const next = levelForKey(e);
          if (next) {
            e.preventDefault();
            chatLevel.set(next);
          }
        }}
        // A file let go anywhere over the chat goes with the next message.
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          if (!dropping) setDropping(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDropping(false);
          setSwitchNotice(composer.addFiles(e.dataTransfer.files));
        }}
        className={cn(
          "friday-chat friday-interactive-region hud-panel relative flex shrink-0 flex-col overflow-hidden rounded-lg rounded-t-none border-t border-primary/20",
          framed !== null && "min-h-0 flex-1",
          full && "friday-chat-full min-h-0 flex-1 rounded-t-lg",
          dropping && "outline-2 -outline-offset-4 outline-dashed outline-primary/60",
        )}
      >
        <div ref={headRef} className="shrink-0">
          {/* Controls row — everything compact, inside the chat area */}
          <div
            ref={headerRef}
            // One row at every width: a second one would push the graphic away each time the status line grows.
            className="chat-header flex min-w-0 items-center justify-between gap-2 border-b border-primary/10 px-3 py-1.5"
          >
            <ChatHeader
              full={full}
              level={picked}
              typing={typing}
              searching={searching}
              onSearch={toggleSearch}
              sessions={sessions}
              history={history}
              onSwitch={switchChat}
            />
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

          {renaming ? (
            <RenameChatField key={renaming.id} session={renaming} history={history} />
          ) : null}
          {chatHistory.notice || shownNotice ? (
            <p className="px-3 py-1 text-meta-sm text-warning" role="status">
              {chatHistory.notice ?? shownNotice}{" "}
              <button
                type="button"
                className="underline hover:text-primary"
                onClick={() => {
                  setSwitchNotice(null);
                  history.dismissNotice();
                }}
              >
                Dismiss
              </button>
            </p>
          ) : null}
        </div>

        {/* Level 3 adds the saved-chats rail beside the conversation. The
            wrappers are display:contents at levels 1 and 2, so the composer
            below keeps its place in the tree through a level change. */}
        <div className={full ? "flex min-h-0 flex-1" : "contents"}>
          {full ? (
            <aside
              aria-label="Saved chats"
              className={cn(
                "flex shrink-0 flex-col border-r border-primary/10",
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
              runId={state.activeRunId}
              bounded={framed !== null || full}
              bubbleStyle={bubbleStyle}
              showTimestamps={showTimestamps}
              userBubbleClass={userBubbleClass}
              empty={
                searchingText
                  ? "No messages match that search."
                  : "FRIDAY is online. Ask anything — attach models, tools, skills or plugins below."
              }
              onEditLast={editLast}
              extras={state.extras}
              onChip={sendChip}
              onOpen={openRoute}
              onOffer={runOffer}
              className={transcriptClass}
            />

            {/* The rows under the text stand still while the window glides. */}
            <div ref={footRef} data-glide-hold className="flex shrink-0 flex-col">
              {state.approval ? (
                <div
                  role="alertdialog"
                  aria-label="Approval needed"
                  aria-describedby="chat-approval-reason"
                  className={cn(
                    "mx-3 mb-2 shrink-0 rounded-surface border border-warning/40 bg-warning/8 px-2.5 py-1.5",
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
              <div className="shrink-0 border-t border-primary/15 p-2">
                <div className={cn(full && "mx-auto w-full max-w-[96rem]")}>
                  <Composer
                    ref={composerRef}
                    surface="chat"
                    room={composerRoom}
                    toolbarRef={toolbarRef}
                    onTyping={setTyping}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </DockBox>
  );
});
