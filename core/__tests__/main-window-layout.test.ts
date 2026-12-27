/**
 * Main-window layout: Auto Mode HUD/stats and Manual ChatDock toolbars
 * must wrap instead of overlaying the live graphic or each other.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ChatTranscript } from "../../src/components/friday/ChatMessages";
import { IconAction, LevelSwitch } from "../../src/components/friday/ChatToolbar";
import type { Message } from "../../src/lib/friday/brain-engine";
import { Search } from "lucide-react";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("Auto Mode HUD is a reserved row, not an overlay", () => {
  const ui = source("src/components/friday/AutoMode.tsx");
  const circuit = source("src/components/friday/NeuralCircuit.tsx");
  const frame = source("src/components/friday/main-frame.tsx");

  it("keeps the voice bar in one row over the graphic and the numbers in one under it", () => {
    expect(ui).not.toContain("absolute left-3 top-3");
    expect(ui).not.toContain("absolute inset-x-3 bottom-3");
    expect(ui).toMatch(
      /<BarRowBox\s+keep="stop"\s+className="flex max-w-full shrink-0 flex-nowrap items-center gap-1\.5 overflow-x-clip/,
    );
    // Its own row, whose height the graphic's box does not include (chat-level.ts mainLayout, main-layout.test.ts).
    expect(frame).toContain("hud-status absolute inset-x-0 flex select-none items-center");
    expect(source("src/components/friday/MainWindow.tsx")).toContain("<HudStatusRow");
  });

  it("reuses the HudPanel toolbar wrap on the caption bar", () => {
    expect(ui).toContain(
      "voice-strip flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-primary/15 px-3 py-1",
    );
  });

  it("shows WORKING/IDLE on the status row in both modes, never over a card", () => {
    expect(circuit).toContain('{working ? "WORKING" : "IDLE"}');
    expect(circuit).not.toContain("absolute right-3 top-3");
    expect(circuit).not.toContain("<HudBadge");
    expect(frame).toContain("<HudBadge");
  });
});

describe("Manual ChatDock toolbars wrap at the window minimum", () => {
  const dock = source("src/components/friday/ChatDock.tsx");

  it("wraps the composer actions like HudPanel; the header above them is one row (below)", () => {
    expect(dock).toContain("flex min-w-0 items-center justify-between gap-2 border-b");
    expect(dock).toContain("flex min-w-0 flex-wrap items-center justify-between gap-2");
    expect(dock).toContain("flex min-w-0 flex-wrap items-center gap-1");
  });
});

describe("Manual + Auto status stays on live stores", () => {
  it("does not open a chat microphone; Auto mode retries when faster-whisper appears", () => {
    const dock = source("src/components/friday/ChatDock.tsx");
    expect(dock).toContain("Chat does not use the microphone. Auto mode listens.");
    expect(dock).not.toContain("DesktopDictation");
    const assistant = source("src/lib/friday/assistant-mode.ts");
    expect(assistant).toContain('installed["faster-whisper"]');
    expect(assistant).toContain("this.startRecognition()");
  });

  it("Auto Mode still reads the assistant, brain and live stores", () => {
    const ui = source("src/components/friday/AutoMode.tsx");
    // The voice state through named slices, the whole state only for the open side pane.
    expect(ui).toContain("useAssistantSlice(selectBar, shallowEqual)");
    expect(ui).toContain("useAssistantSlice(selectCaptions, shallowEqual)");
    expect(ui).toContain("useAssistantMode()");
    // The brain, the task ledger and the voice cue reach the HUD strip through the one selector hook.
    expect(source("src/components/friday/main-frame.tsx")).toContain("useFridayHud(selectSession)");
    expect(ui).toContain("useFridayHud(selectRunLabel)");
    expect(ui).not.toContain("useBrain()");
    expect(ui).not.toContain("useFridayLive()");
    const live = source("src/lib/friday/use-friday-live.ts");
    expect(live).toMatch(/brain\.subscribe\(/);
    expect(live).toMatch(/ledger\.subscribe\(/);
    expect(live).toMatch(/assistantLive\.subscribe\(/);
  });

  it("does not offer hands-free or awake while a voice error is showing", () => {
    const ui = source("src/components/friday/AutoMode.tsx");
    expect(ui).toContain("voice.handsFree && !voice.error");
    expect(ui).toContain("voice.awake && !voice.error");
  });
});

describe("Manual chat levels: Compact, Expanded, Full chat", () => {
  const route = source("src/routes/index.tsx");
  const win = source("src/components/friday/MainWindow.tsx");
  const dock = source("src/components/friday/ChatDock.tsx");

  it("has one graphic for both modes and every level, outside everything a press replaces", () => {
    expect(route).toContain("<Stage />");
    expect(route).toContain("<MainWindow />");
    expect(win.match(/<NeuralCircuit /g)).toHaveLength(1);
    expect(win).toContain("<NeuralCircuit parked={parked} onSelectNode={showNode} />");
    expect(win).not.toMatch(/key=\{mode\}/);
    expect(win.match(/<ChatDock \/>/g)).toHaveLength(1);
    // No other screen of the app draws a graphic of its own.
    for (const file of ["AutoMode.tsx", "ChatDock.tsx"])
      expect(source(`src/components/friday/${file}`)).not.toContain("<NeuralCircuit");
  });

  it("the transcript is a bounded column in the main window, so an open search row never puts it on the composer", () => {
    expect(source("src/components/friday/ChatMessages.tsx")).toContain(
      'cn("relative", bounded && "flex min-h-0 flex-1 flex-col")',
    );
    expect(dock).toContain("bounded={framed !== null || full}");
  });

  it("changes size by moving, not by laying the page out on every frame", () => {
    for (const file of [
      "ChatDock.tsx",
      "ChatMessages.tsx",
      "AutoMode.tsx",
      "MainWindow.tsx",
      "main-frame.tsx",
    ])
      expect(source(`src/components/friday/${file}`), file).not.toMatch(
        /transition-\[(?:max-)?(?:height|width)|(?<!:)transition-none|transition-all/,
      );
    expect(win).toContain("translateY(");
    expect(win).toMatch(/duration: GLIDE_MS,\s*easing: GLIDE_EASE,\s*fill: "both"/);
    expect(dock).not.toContain("setExpanded");
    expect(dock).not.toContain("ChevronsUpDown");
  });

  it("keeps the composer uncontrolled with Enter to send and the IME check", () => {
    // The words of last time, from the store that outlives this component (composer-draft.test.ts).
    expect(dock).toContain("defaultValue={composer.draft()}");
    expect(dock).not.toMatch(/<Textarea[^>]*\svalue=/);
    expect(dock).toContain('e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing');
    expect(dock).toContain("INPUT_MAX_PX");
    // Level wrappers are display:contents, so the composer never remounts.
    expect(dock).toContain('full ? "flex min-h-0 flex-1" : "contents"');
    expect(dock).toContain('full ? "flex min-h-0 min-w-0 flex-1 flex-col" : "contents"');
  });

  it("Alt+1/2/3 stays inside the chat region; no global shortcut, no polling", () => {
    expect(dock).toContain("levelForKey(e)");
    for (const file of [
      "src/components/friday/ChatDock.tsx",
      "src/components/friday/ChatMessages.tsx",
      "src/components/friday/ChatToolbar.tsx",
      "src/lib/friday/chat-level.ts",
    ]) {
      const text = source(file);
      expect(text).not.toContain('addEventListener("keydown"');
      expect(text).not.toContain("globalShortcut");
      expect(text).not.toContain("Ctrl+Space");
      expect(text).not.toContain("setInterval");
    }
  });

  it("uses the existing saved-chat store and actions for the Full chat rail", () => {
    expect(dock).toContain('aria-label="Saved chats"');
    // One switch path: the open chat is saved first, a running reply holds the switch, a delete asks first.
    expect(dock).toContain("chatSwitchHold(idle)");
    expect(dock).toContain("history.switchTo(id)");
    const controller = source("src/lib/friday/chat-history-controller.ts");
    expect(controller).toContain("storeSessions(view.sessions.filter((s) => s.id !== id))");
    expect(controller).toContain("deps.confirm(");
    expect(source("src/lib/friday/chat-history.ts").match(/const SESSION_KEY = /g)).toHaveLength(1);
    expect(dock).not.toContain("SESSION_KEY");
    expect(dock).toContain("library.subscribe(");
    expect(source("src/components/friday/ChatMenus.tsx")).toContain("library.subscribe(");
    expect(dock).toContain("projectWorkspaces.subscribe(");
  });
});

describe("Manual chat controls: labels, cursor, glass", () => {
  const dock = source("src/components/friday/ChatDock.tsx");
  const css = source("src/styles.css");

  it("names the history control, in the dock's menu file", () => {
    const menus = source("src/components/friday/ChatHistoryMenus.tsx");
    expect(menus).toContain('label="Chat history"');
    expect(dock).toContain("<HistoryMenu");
  });

  it("keeps the header on one row, so a longer status line never moves the graphic", () => {
    const header = /className="(chat-header [^"]*)"/.exec(dock)?.[1] ?? "";
    expect(header).toContain("items-center justify-between");
    expect(header).not.toContain("flex-wrap");
    // The status and the chips give way; the buttons keep their size.
    expect(dock).toContain('<div className="flex min-w-0 flex-1 items-center gap-2">');
    expect(dock).toContain('<div className="flex shrink-0 items-center justify-end gap-1">');
  });

  it("names every icon-only control and keeps the chat mic off", () => {
    for (const label of [
      'label={searching ? "Close search" : "Search conversation"}',
      'label="New chat"',
      'label="Regenerate last answer"',
      // At rest; for a moment after the press it says that it copied, or that Windows refused.
      ': "Copy transcript"',
      '? "Copied"',
      'label="Commands"',
      'label="More"',
      'aria-label="Attach files"',
      'aria-label="Models"',
      'aria-label="Message FRIDAY"',
      'aria-label="Microphone off in chat"',
    ]) {
      expect(dock).toContain(label);
    }
    expect(dock).toMatch(/disabled\s+aria-label="Microphone off in chat"/);
    expect(dock).not.toContain("FileSearch");
    expect(dock).toContain('aria-live="polite"');
  });

  it("renders icon buttons with an overlaid label and a radio level switch", () => {
    const button = renderToStaticMarkup(
      createElement(IconAction, { icon: Search, label: "Search conversation" }),
    );
    expect(button).toContain('aria-label="Search conversation"');
    expect(button).toContain('title="Search conversation"');
    expect(button).toContain("chat-hover-label");
    const levels = renderToStaticMarkup(createElement(LevelSwitch, { level: 2 }));
    expect(levels).toContain('role="radiogroup"');
    expect(levels.match(/role="radio"/g)).toHaveLength(3);
    expect(levels).toContain('aria-checked="true" aria-label="Expanded (Alt+2)"');
    expect(levels).toContain('aria-label="Full chat (Alt+3)"');
  });

  it("pins the cursor and glass rules, keeping the global reset", () => {
    expect(css).toContain("html,\nbody,\n#root {\n  cursor: default;\n}");
    expect(css).toContain(
      ".friday-chat button:disabled {\n  pointer-events: auto;\n  cursor: not-allowed;\n}",
    );
    expect(css).toContain(".friday-chat-messages {\n  cursor: auto;\n  user-select: text;\n}");
    expect(css).toContain(".chat-level-switch button {\n  cursor: pointer;\n}");
    expect(css).toContain(
      ".hud-viewport .neural-circuit {\n  cursor: default;\n  user-select: none;\n}",
    );
    // Only the Blur setting switches the Full chat blur off. Neon glow never does.
    expect(css).not.toContain("html.no-glow .friday-chat-full");
    expect(css).toContain("html.no-blur .friday-chat-full");
    expect(css).toMatch(/\.chat-hover-label \{[\s\S]*?transition:[\s\S]*?max-width 180ms/);
    expect(css).toContain("@container friday-chat (max-width: 48rem)");
    expect(dock).toContain("friday-chat friday-interactive-region hud-panel");
  });
});

describe("Manual chat transcript rows", () => {
  const msg = (id: string, role: Message["role"], text: string): Message => ({
    id,
    role,
    text,
    at: 0,
  });
  const conversation = [
    msg("u1", "user", "Write a script"),
    msg("f1", "friday", "Here:\n```bash\necho hi\n```\nDone."),
    msg("u2", "user", "Again"),
    msg("f2", "friday", "Plain answer."),
  ];
  const render = (over: Partial<Parameters<typeof ChatTranscript>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(ChatTranscript, {
        messages: conversation,
        conversation,
        level: 1,
        busy: false,
        bubbleStyle: "Compact",
        showTimestamps: false,
        userBubbleClass: "user-bubble",
        empty: "empty",
        className: "transcript",
        ...over,
      }),
    );

  it("gives every message a Copy, code a Copy code, and Regenerate only on the newest answer", () => {
    const html = render();
    expect(html.match(/aria-label="Copy message"/g)).toHaveLength(2);
    expect(html.match(/aria-label="Copy answer"/g)).toHaveLength(2);
    expect(html.match(/aria-label="Copy code"/g)).toHaveLength(1);
    expect(html.match(/aria-label="Regenerate this answer"/g)).toHaveLength(1);
    expect(html).toContain("<code>echo hi</code>");
    expect(html).toContain('role="log"');
    expect(html).toContain("friday-chat-messages");
    expect(render({ busy: true })).not.toContain("Regenerate this answer");
    expect(html).toContain('aria-live="polite"');
    expect(render({ busy: true })).toContain('aria-live="off" aria-busy="true"');
    // A search result that is not the newest answer never offers Regenerate.
    expect(render({ messages: conversation.slice(0, 2) })).not.toContain("Regenerate this answer");
  });

  it("honours timestamps, bubble style and centres the Full chat column", () => {
    const stamp =
      /mt-0\.5 text-meta-sm text-muted-foreground|ml-2 font-mono text-muted-foreground/g;
    expect(render().match(stamp)).toBeNull();
    expect(render({ showTimestamps: true }).match(stamp)).toHaveLength(4);
    const full = render({ level: 3, bubbleStyle: "Comfortable" });
    expect(full).toContain("mx-auto w-full max-w-[96rem]");
    expect(full).toContain("text-sm");
    expect(render({ level: 1, bubbleStyle: "Comfortable" })).not.toContain(
      "whitespace-pre-wrap font-sans leading-relaxed text-sm",
    );
    expect(render({ messages: [], conversation: [] })).toContain("empty");
  });

  it("draws both sides as glass bubbles and caps the user column only once", () => {
    const html = render();
    expect(html).toContain("bubble-friday");
    expect(html).toContain("flex min-w-0 max-w-[85%] flex-col items-end");
    expect(html).toContain("w-fit max-w-full whitespace-pre-wrap text-left user-bubble");
    const dock = readFileSync(resolve(process.cwd(), "src/components/friday/ChatDock.tsx"), "utf8");
    expect(dock).not.toMatch(/userBubbleClass[\s\S]{0,400}max-w-\[/);
    expect(dock).toContain('"bubble-user px-2.5 py-1.5 text-xs"');
    const voice = readFileSync(
      resolve(process.cwd(), "src/components/friday/VoiceTranscript.tsx"),
      "utf8",
    );
    expect(voice).toContain('user ? "bubble-user" : "bubble-friday"');
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const glass = css.slice(css.indexOf("/* Conversation bubbles"));
    expect(glass).toContain(".bubble-user:hover");
    expect(glass).toContain("prefers-reduced-motion: reduce");
    // The hover halo is a pseudo-element layer that only fades; no-glow drops it, reduced motion keeps it instant.
    expect(glass).toContain(".bubble-user:hover::after");
    expect(glass).toContain("html.no-glow .bubble-user::after");
    expect(glass).not.toMatch(
      /\.bubble-user,\s*\.bubble-friday\s*\{[^}]*transition:[^}]*box-shadow/,
    );
    expect(glass).toContain("prefers-reduced-transparency: reduce");
  });
});

describe("full-width chat and slim composer", () => {
  const dock = readFileSync("src/components/friday/ChatDock.tsx", "utf8");
  it("uses the window at Full size and does not cap the column at 48rem", () => {
    expect(dock).not.toContain("max-w-[48rem]");
    expect(dock).toContain("max-w-[96rem]");
  });
  it("starts the composer slim and lets it grow with the text and the window", () => {
    expect(dock).toContain("min-h-9 resize-none");
    expect(dock).toContain("window.innerHeight * 0.35");
  });
});
