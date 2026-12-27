// @vitest-environment jsdom
/**
 * The voice window says why she cannot hear, think or speak, and one press mends it; and its model chip changes the
 * choice of voice alone. The real window with injected state: no microphone, no speech engine, no model.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  const Check = (props: {
    children?: ReactNode;
    checked?: boolean;
    onCheckedChange?: () => void;
  }) =>
    createElement(
      "button",
      { "data-checked": String(props.checked === true), onClick: () => props.onCheckedChange?.() },
      props.children,
    );
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuSub: Pass,
    DropdownMenuSubTrigger: Pass,
    DropdownMenuSubContent: Pass,
    DropdownMenuLabel: Pass,
    DropdownMenuSeparator: () => createElement("hr"),
    DropdownMenuItem: Pass,
    DropdownMenuCheckboxItem: Check,
  };
});
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  useNavigate: () => () => undefined,
}));

import { AutoMode } from "../../src/components/friday/AutoMode";
import { ModelsMenu } from "../../src/components/friday/ChatMenus";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { modelRegistry, type RegistryModel } from "../../src/lib/friday/model-registry";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { liveStatus, LIVE_OFF } from "../../src/lib/friday/voice-engine/live-status";

const d = assistantMode as unknown as {
  state: Record<string, unknown>;
  callHold: boolean;
  callHoldLifted: boolean;
  startRecognition: () => void;
  checkCall: () => Promise<void>;
  syncLiveConversation: () => void;
  emit: () => void;
};
const realStart = d.startRecognition;
let mounted: Mounted | null = null;

beforeAll(async () => {
  await preferences.hydrate();
});
beforeEach(() => {
  autonomy.reset();
  d.startRecognition = () => undefined;
  // What the session finds out by itself in this window without a desktop is not the subject.
  d.checkCall = async () => undefined;
  d.syncLiveConversation = () => undefined;
  d.callHold = false;
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    speaking: false,
    voiceState: "LISTENING",
    error: null,
    live: LIVE_OFF,
    tts: { engine: null, voice: "", lastSpokenAt: null, lastError: null },
  });
  d.emit();
  vi.spyOn(modelRegistry, "refresh").mockResolvedValue(undefined);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  d.startRecognition = realStart;
  delete (d as Partial<typeof d>).checkCall;
  delete (d as Partial<typeof d>).syncLiveConversation;
  d.callHold = false;
  d.state["mode"] = "manual";
  d.state["voiceState"] = "OFF";
  preferences.setVoice({ speakReplies: true, liveConversation: false });
  await modelRegistry.setVoiceRoute({ follow: true });
  vi.restoreAllMocks();
});

const reason = (id: string) =>
  mounted!.container.querySelector<HTMLElement>(`[data-voice-reason="${id}"]`);
const press = async (id: string) => {
  await click(reason(id)!.querySelector("button")!);
  await settle();
};

describe("the notice row of the voice window", () => {
  it("a call: Listen anyway opens listening for this call and the line goes", async () => {
    d.callHold = true;
    mounted = await mount(createElement(AutoMode));
    expect(reason("listen-in-call")?.textContent).toContain("Listen anyway");
    await press("listen-in-call");
    expect(assistantMode.heldByCall()).toBe(false);
    expect(reason("listen-in-call")).toBeNull();
  });

  it("silent replies and a voice that failed each have their press", async () => {
    preferences.setVoice({ speakReplies: false });
    mounted = await mount(createElement(AutoMode));
    await press("speak-replies");
    expect(preferences.getSnapshot().voice.speakReplies).toBe(true);
    expect(reason("speak-replies")).toBeNull();
    const fix = vi.spyOn(assistantMode, "fixVoice").mockImplementation(() => undefined);
    d.state["tts"] = { engine: "none", voice: "", lastSpokenAt: null, lastError: "no engine" };
    d.emit();
    await settle();
    await press("fix-voice");
    expect(fix).toHaveBeenCalledOnce();
  });

  it("a Live talk that did not start says why with its repair, only while it is wanted", async () => {
    d.state["live"] = liveStatus("blocked", "no-key");
    d.emit();
    mounted = await mount(createElement(AutoMode));
    expect(mounted.container.textContent).not.toContain("Cloud needs a free Gemini key");
    preferences.setVoice({ liveConversation: true });
    await settle();
    expect(mounted.container.textContent).toContain("Cloud needs a free Gemini key");
    expect(mounted.container.textContent).toContain("Add key");
  });
});

describe("the model menu of the voice window", () => {
  const item = (label: string) =>
    [...mounted!.container.querySelectorAll<HTMLElement>("[data-checked]")].find((row) =>
      row.textContent?.startsWith(label),
    )!;

  it("follows the chat, takes a choice of its own on a press, and leaves the choice of the chat alone", async () => {
    (modelRegistry as unknown as { emit: (patch: object) => void }).emit({
      at: 1,
      models: [
        { id: "gem", label: "Gem", type: "cloud", available: true, eligible: true, priority: 1 },
      ] as unknown as RegistryModel[],
    });
    const chat = modelRegistry.choiceFor("chat");
    mounted = await mount(createElement(ModelsMenu, { surface: "voice" }));
    expect(item("Same as chat").dataset["checked"]).toBe("true");
    await click(item("Cloud only"));
    await settle();
    expect(modelRegistry.choiceFor("voice")).toMatchObject({ follow: false, mode: "cloud-only" });
    expect(item("Same as chat").dataset["checked"]).toBe("false");
    await click(item("Gem"));
    expect(modelRegistry.choiceFor("voice").ids).toEqual(["gem"]);
    await click(item("Manual"));
    await click(item("Gem")); // the pin again takes it away
    expect(modelRegistry.choiceFor("voice").ids).toEqual([]);
    await click(item("Same as chat"));
    expect(modelRegistry.getSnapshot().voiceRoute.follow).toBe(true);
    expect(modelRegistry.choiceFor("chat")).toEqual(chat);
    // What is pinned to one written message has no place here.
    expect(mounted.container.textContent).not.toContain("Just for this message");
  });
});
