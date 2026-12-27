/**
 * The chat dock, Auto mode and the main process keep the history, rename, attachment, kernel-notice, spoken-reply
 * and model-resync rules. Source contracts: the pieces are pinned where they are used.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const dock = read("src/components/friday/ChatDock.tsx");
const menus = read("src/components/friday/ChatHistoryMenus.tsx");
const messages = read("src/components/friday/ChatMessages.tsx");
const auto = read("src/lib/friday/assistant-mode.ts");
const main = read("electron/main.cjs");

describe("chat history in the dock", () => {
  it("uses the one history owner and no window.prompt", () => {
    expect(dock).toMatch(/useChatHistory\(/);
    expect(dock).not.toMatch(/window\.prompt/);
    expect(menus).not.toMatch(/window\.prompt/);
    expect(dock).not.toMatch(/slice\(0, 40\)/);
  });

  it("New chat, Delete chat, Delete and Rename go through the history controller", () => {
    expect(dock).toMatch(/history\.newChat\(\)/);
    expect(menus).toMatch(/history\.deleteOpenChat\(\)/);
    expect(menus).toMatch(/history\.deleteSaved\(/);
    expect(menus).toMatch(/history\.beginRename\(/);
    expect(menus).toMatch(/aria-label="Rename chat"/);
  });

  it("the transcript is read when an item is used, so a streaming reply does not rebuild the menus", () => {
    expect(menus).toMatch(/memo\(function HistoryMenu/);
    expect(menus).toMatch(/memo\(function ActionsMenu/);
    expect(menus).not.toMatch(/useBrain\(/);
  });
});

describe("attachments, edit and the kernel notice", () => {
  it("Send waits for a file that is still being read and a cut is said out loud", () => {
    expect(dock).toMatch(/readingNow > 0/);
    expect(dock).toMatch(/READING_MESSAGE/);
    // Picked, pasted and dropped files take one road (composer-draft.test.ts drives it).
    expect(dock.match(/composer\.addFiles\(/g)!.length).toBeGreaterThanOrEqual(3);
    const store = read("src/lib/friday/composer.ts");
    expect(store).toMatch(/droppedNotice\(dropped\)/);
    expect(store).toMatch(/fitAttachments\(/);
  });

  it("the last typed message can be edited and sent again", () => {
    expect(dock).toMatch(/brain\.resendEdited\(/);
    expect(messages).toMatch(/aria-label="Edit and resend this message"/);
  });

  it("the dock says when the local AI service is restarting, from the shared status", () => {
    expect(dock).toMatch(/useKernelStatus\(\)/);
    expect(dock).toMatch(/kernelChatNotice\(/);
  });
});

describe("Auto mode and the main process", () => {
  it("never reads aloud a reply to a line typed in Chat", () => {
    expect(auto).toMatch(/chatSurfaceRunIds\(messages\)\.has\(activeRunId\)/);
    expect(auto).toMatch(/isChatSurfaceReply\(m, chatRuns\)/);
  });

  it("a kernel restart in a turn puts the model list back before the retry", () => {
    expect(main).toMatch(/async function restartKernelAndResync/);
    expect(main.match(/await restartKernelAndResync\(\{ reason: "chat" \}\)/g)).toHaveLength(2);
    expect(main).toMatch(/lastKernelSyncHash = "";\n\s+await syncKernelModels\(true\)/);
  });

  it("the update gate counts a turn from its start", () => {
    expect(main).toMatch(/chatsInFlight\.add\(requestId\)/);
    expect(main).toMatch(/Math\.max\(activeChats\.size, chatsInFlight\.size\)/);
  });

  it("chat deltas are merged for a frame and every other chat event flushes them first", () => {
    expect(main).toMatch(/createDeltaMerger/);
    expect(main).toMatch(/startsWith\("chat:"\)\) chatDeltas\.flush\(\)/);
  });
});
