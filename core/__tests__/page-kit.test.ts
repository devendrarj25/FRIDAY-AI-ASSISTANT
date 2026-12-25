// @vitest-environment jsdom
/**
 * The shared pieces every page is built from: addresses with sections, the page tabs, the questions that took the place
 * of window.prompt and window.confirm, the Ask FRIDAY panel, the notification rows, the class merge that keeps colours,
 * and the page that opens at its top.
 */
import { act, createElement } from "react";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askConfirm, askText, ownerQuestions } from "../../src/lib/friday/ask-owner";
import { groupNotices, matchesNotice } from "../../src/lib/friday/notice-view";
import type { Notification } from "../../src/lib/friday/notifications";
import { pageChat, turnsOf } from "../../src/lib/friday/page-chat";
import { PAGE_SCROLLERS } from "../../src/lib/friday/page-scroll";
import { sectionLink } from "../../src/lib/friday/section-link";
import { TOOLS_ADDRESS } from "../../src/lib/friday/tool-sections";
import { cn } from "../../src/lib/utils";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

const sources = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    return entry.isDirectory() ? sources(rel) : /\.tsx?$/.test(entry.name) ? [rel] : [];
  });

const type = async (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) ?? null;

describe("the address of a page", () => {
  const address = sectionLink({
    path: "/plugins",
    tree: "plugins",
    sections: [
      { key: "list", label: "Plugins" },
      { key: "events", label: "Events" },
    ],
  });

  it("reads only what the page has; a status opens the list and an action needs its item", () => {
    expect(address.parse({ section: "events", item: "plugins/installed/x#run" })).toEqual({
      section: "events",
      item: "plugins/installed/x",
      action: "run",
      status: undefined,
    });
    expect(address.parse({ section: "nope", status: "off", action: "run" })).toEqual({
      section: "list",
      item: undefined,
      action: undefined,
      status: "off",
    });
    for (const item of ["tools/a/b", "plugins/../b", "plugins/a", "plugins/a/b/c", 7])
      expect(address.parse({ item }).item).toBeUndefined();
  });

  it("writes the link as a search and as text, and a plain page takes plain ids", () => {
    expect(address.route({ item: "plugins/installed/x", section: "events" })).toBe(
      "/plugins?section=events&item=plugins%2Finstalled%2Fx",
    );
    expect(address.route({})).toBe("/plugins");
    const plain = sectionLink({ path: "/doctor", sections: [{ key: "now", label: "Now" }] });
    expect(plain.parse({ item: "GPU driver" }).item).toBe("GPU driver");
    expect(plain.parse({ item: "../x" }).item).toBeUndefined();
  });

  it("keeps the Tools page's own word for an item, and reads the shared one", () => {
    const id = "tools/system/files";
    expect(TOOLS_ADDRESS.parse({ tool: id }).item).toBe(id);
    expect(TOOLS_ADDRESS.parse({ item: id }).item).toBe(id);
    expect(TOOLS_ADDRESS.link({ item: id }).search).toMatchObject({ tool: id });
  });

  it("draws the tabs with a count and a read-out warning, and the open section follows the address", async () => {
    const { SectionPageTabs, SectionPanel } =
      await import("../../src/components/friday/SectionPageTabs");
    const { usePageSection } = await import("../../src/lib/friday/use-page-section");
    function Page() {
      const [section, setSection] = usePageSection(address);
      return createElement(
        "div",
        null,
        createElement(SectionPageTabs<"list" | "events">, {
          address,
          label: "Plugins sections",
          value: section,
          onChange: setSection,
          badges: { list: { count: 3 }, events: { warning: "one waits" } },
        }),
        createElement(SectionPanel<"list" | "events">, {
          address,
          value: section,
          children: section,
        }),
      );
    }
    const view = await mountInRouter(createElement(Page), "/plugins");
    const panel = () => document.getElementById("plugins-panel");
    expect(panel()?.textContent).toBe("list");
    expect(document.getElementById("plugins-tab-list")?.textContent).toBe("Plugins3");
    expect(document.getElementById("plugins-tab-events")?.textContent).toContain("one waits");
    await click(document.getElementById("plugins-tab-events"));
    await settle(4);
    expect(panel()?.textContent).toBe("events");
    expect(panel()?.getAttribute("aria-labelledby")).toBe("plugins-tab-events");
    await view.go("/plugins", { section: "list" });
    await settle(4);
    expect(panel()?.textContent).toBe("list");
    await view.unmount();
  });
});

describe("questions to the owner", () => {
  const host = async () => {
    const { OwnerQuestionHost } = await import("../../src/components/friday/OwnerQuestionHost");
    await import("../../src/components/friday/OwnerQuestionDialog");
    return mountInRouter(
      createElement(
        "div",
        null,
        createElement("button", { type: "button", id: "from" }, "Start"),
        createElement(OwnerQuestionHost),
      ),
    );
  };

  it("answers no when nothing can show the question", async () => {
    await expect(askConfirm({ title: "Go?", confirmLabel: "Go" })).resolves.toBe(false);
    await expect(askText({ title: "Name", label: "Name", confirmLabel: "OK" })).resolves.toBeNull();
    expect(ownerQuestions.get()).toBeNull();
  });

  it("asks one after another: a yes is a yes, Cancel is a no, and the focus goes back", async () => {
    const view = await host();
    document.getElementById("from")!.focus();
    let first: Promise<boolean>;
    let second: Promise<boolean>;
    await act(async () => {
      first = askConfirm({ title: "Delete it?", lines: ["It goes."], confirmLabel: "Delete" });
      second = askConfirm({ title: "And that?", confirmLabel: "Delete that" });
    });
    await settle(6);
    expect(document.body.textContent).toContain("It goes.");
    expect(document.body.textContent).not.toContain("And that?");
    await click(button("Delete"));
    await settle(6);
    await expect(first!).resolves.toBe(true);
    expect(document.body.textContent).toContain("And that?");
    await click(button("Cancel"));
    await settle(6);
    await expect(second!).resolves.toBe(false);
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("from"));
    await view.unmount();
  });

  it("takes a text, says why it cannot be used, and gives null on Cancel", async () => {
    const view = await host();
    let answer: Promise<string | null>;
    const ask = () =>
      askText({
        title: "New file",
        label: "Path inside the project",
        value: "src/new.ts",
        confirmLabel: "Create",
        check: (value) => (value.includes("..") ? "It must stay inside the project." : ""),
      });
    await act(async () => {
      answer = ask();
    });
    await settle(6);
    const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    expect(field.value).toBe("src/new.ts");
    await type(field, "  ");
    expect(button("Create")?.disabled).toBe(true);
    await type(field, "../x.ts");
    await click(button("Create"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "It must stay inside the project.",
    );
    await type(field, "src/x.ts");
    await click(button("Create"));
    await expect(answer!).resolves.toBe("src/x.ts");
    await settle(6);
    await act(async () => {
      answer = ask();
    });
    await settle(6);
    await click(button("Cancel"));
    await expect(answer!).resolves.toBeNull();
    await view.unmount();
  });

  it("window.prompt and window.confirm reach no new file", () => {
    // The desktop app throws on prompt() and stops the window on confirm(). These files still wait for their page's
    // own change; the list only gets shorter.
    const waiting = new Set([
      "src/components/friday/FinetunePanel.tsx",
      "src/components/friday/MemoryConsole.tsx",
      "src/components/friday/MemoryControls.tsx",
      "src/components/friday/SelfAutonomyPanels.tsx",
      "src/components/friday/settings/AdvancedSettings.tsx",
      "src/components/friday/settings/MemorySettings.tsx",
      "src/components/friday/settings/ReleaseBrowser.tsx",
      "src/components/friday/settings/VoiceSettings.tsx",
      "src/components/friday/settings/updates/HistoryTab.tsx",
      "src/components/friday/settings/updates/useUpdateInstalls.ts",
      "src/components/friday/settings/updates/useUpdatesController.ts",
      "src/lib/friday/use-chat-history.ts",
      "src/routes/doctor.tsx",
      "src/routes/library.tsx",
      "src/routes/logs.tsx",
      "src/routes/projects.tsx",
      "src/routes/sandbox.tsx",
      "src/routes/self-management.tsx",
      "src/routes/tasks.tsx",
    ]);
    const found = sources("src").filter((file) => /window\.(?:prompt|confirm)\(/.test(read(file)));
    expect(found.filter((file) => !waiting.has(file))).toEqual([]);
    expect(read("src/components/friday/AppShell.tsx")).toContain("<OwnerQuestionHost />");
  });
});

describe("Ask FRIDAY on a page", () => {
  afterEach(() => pageChat.clear("import"));

  it("shows only the turns asked from its own page", () => {
    const messages = [
      { id: "1", role: "user" as const, text: "doctor?", runId: "a" },
      { id: "2", role: "user" as const, text: "terminal?", runId: "b" },
      { id: "3", role: "friday" as const, text: "ok", runId: "b" },
      { id: "4", role: "friday" as const, text: "note" },
    ];
    expect(turnsOf(messages, ["b"]).map((m) => m.id)).toEqual(["2", "3"]);
    pageChat.addTurn("doctor", "a");
    expect(pageChat.get("terminal").turns).toEqual([]);
    pageChat.clear("doctor");
  });

  it("is closed at first, answers in its own lines, and gives the question back when it failed", async () => {
    const { AskFridayPanel } = await import("../../src/components/friday/AskFridayPanel");
    const answer = vi.fn(async (text: string) => {
      if (text === "bad") throw new Error("no repo picked");
      return `about ${text}`;
    });
    const view = await mountInRouter(
      createElement(AskFridayPanel, {
        page: "import",
        about: "What is here.",
        placeholder: "Ask",
        answer,
      }),
    );
    const open = button("Open")!;
    expect(open.getAttribute("aria-expanded")).toBe("false");
    await click(open);
    const field = document.querySelector<HTMLInputElement>('[aria-label="Ask FRIDAY"]')!;
    await type(field, "this zip");
    await click(button("Ask"));
    await settle(4);
    expect(document.body.textContent).toContain("about this zip");
    await type(field, "bad");
    await click(button("Ask"));
    await settle(4);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("no repo picked");
    expect(field.value).toBe("bad");
    await view.unmount();
  });
});

describe("the notification list", () => {
  const notice = (id: string, over: Partial<Notification> = {}): Notification => ({
    id,
    level: "error",
    title: "Rate limit for 10.0.0.1",
    detail: "Try again in 5 min",
    source: "hub",
    at: 1,
    read: false,
    ...over,
  });

  it("shows equal alerts once, and different ones apart", () => {
    const groups = groupNotices([
      notice("a"),
      notice("b", { title: "Rate limit for 10.0.0.2", detail: "Try again in 9 min" }),
      notice("c", { source: "doctor" }),
      notice("d", { detail: "Another reason" }),
    ]);
    expect(groups.map((g) => g.ids)).toEqual([["a", "b"], ["c"], ["d"]]);
    expect(groups[0]!.item.id).toBe("a");
  });

  it("filters what waits for the owner and what failed", () => {
    const levels = ["info", "success", "warn", "error", "action"] as const;
    const shown = (filter: "all" | "needs" | "errors") =>
      levels.filter((level) => matchesNotice({ level }, filter));
    expect(shown("all")).toHaveLength(5);
    expect(shown("needs")).toEqual(["warn", "error", "action"]);
    expect(shown("errors")).toEqual(["error"]);
  });

  it("draws the badge inside the bell, so the strip never cuts it", () => {
    const centre = read("src/components/friday/NotificationCenter.tsx");
    expect(centre).toContain("absolute top-0 right-0 grid min-w-[1.125rem]");
    expect(centre).not.toMatch(/absolute -top-1/);
  });
});

describe("the look stays as it is", () => {
  it("keeps the text colour before a caption class, and the drawn size after one", () => {
    for (const caption of [
      "text-meta",
      "text-meta-sm",
      "text-data",
      "text-data-sm",
      "text-note",
      "text-note-sm",
    ]) {
      expect(cn("bg-primary text-primary-foreground", `h-7 ${caption}`)).toBe(
        `bg-primary text-primary-foreground h-7 ${caption}`,
      );
      // Chips written with the size first were drawn without it; that is the size on screen, so it stays.
      expect(cn(caption, "text-primary")).toBe("text-primary");
      // A size next to a caption is left alone, as before.
      expect(cn("text-xs", caption)).toBe(`text-xs ${caption}`);
      expect(cn(caption, "hover:text-primary")).toBe(`${caption} hover:text-primary`);
    }
    expect(cn("text-note", "text-meta")).toBe("text-meta");
    expect(cn("text-accent", "text-warning")).toBe("text-warning");
  });

  it("names no size the merge would drop in the shared chips", () => {
    const ui = read("src/components/friday/ui.tsx");
    const pill = ui.slice(
      ui.indexOf("export function StatusPill"),
      ui.indexOf("export function toneForStatus"),
    );
    expect(pill).not.toMatch(/text-(?:meta|note|data)/);
  });

  it("the first frame's colours do not reach the Daylight page", () => {
    const html = read("src/renderer/index.html");
    const style = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
    const rules = [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map((m) => ({ on: m[1]!.replace(/\/\*[\s\S]*?\*\//g, "").trim(), does: m[2]! }))
      .filter((rule) => /(?:^|,\s*)(?:html|body)\b/.test(rule.on));
    const colours = rules.filter((rule) => /background|color:/.test(rule.does));
    expect(colours).toHaveLength(1);
    expect(colours[0]!.on.split(/,\s*/)).toEqual([
      "html:not(.theme-daylight)",
      "html:not(.theme-daylight) body",
    ]);
    expect(colours[0]!.does).toContain("#030b1a");
  });
});

describe("a page opens at its top", () => {
  it("both routers name the element that scrolls", () => {
    expect(PAGE_SCROLLERS).toEqual(["main.friday-page"]);
    for (const file of ["src/router.tsx", "src/renderer/App.tsx"])
      expect(read(file), relative(root, file)).toContain("scrollToTopSelectors: PAGE_SCROLLERS");
    const shell = read("src/components/friday/AppShell.tsx");
    expect(shell).toMatch(/<main\s+className=\{cn\(\s*"friday-page /);
  });
});
