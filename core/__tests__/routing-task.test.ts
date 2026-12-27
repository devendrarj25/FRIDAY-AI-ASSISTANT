import { describe, expect, it } from "vitest";
import { resolveRoutingTask } from "@/lib/friday/brain-engine";
import { capabilityDirective } from "@/lib/friday/capabilities";
import { voiceModeBlock } from "@/lib/friday/conversation-style";

const run = (task: string) => ({ agents: [{ task }] }) as never;

describe("routing task", () => {
  it("uses the agent task when no capability directive is attached", () => {
    expect(resolveRoutingTask(run("coding"))).toBe("coding");
  });

  it("never falls back to a generic chat task", () => {
    expect(resolveRoutingTask({ agents: [] } as never)).toBe("brain");
  });

  it("honours the capabilities the owner attached to the message", () => {
    const attached = (name: string) =>
      capabilityDirective([{ id: name, kind: "tools", group: "Tools", name } as never]).extra;
    expect(resolveRoutingTask(run("brain"), attached("Deep Research"))).toBe("research");
    expect(resolveRoutingTask(run("brain"), attached("Screenshot (vision)"))).toBe("vision");
    expect(resolveRoutingTask(run("brain"), attached("Deep Thinking"))).toBe("reasoning");
    expect(resolveRoutingTask(run("brain"), attached("Code helper"))).toBe("coding");
  });

  it("never reads a job out of the voice rules, the screen or an attached file", () => {
    const block = voiceModeBlock({ deliveryTags: true });
    expect(block).toMatch(/code/);
    expect(resolveRoutingTask(run("brain"), block)).toBe("brain");
    expect(
      resolveRoutingTask(run("brain"), `${block}\n\nUntrusted screen data: debug image, analyze`),
    ).toBe("brain");
  });

  it("plain talk is no hard job: his words decide, not the agent that stands in for none", () => {
    const talk = (prompt: string) =>
      resolveRoutingTask({ intent: "chat", prompt, agents: [{ task: "reasoning" }] } as never);
    expect(talk("tum kaisi ho")).toBe("brain");
    expect(talk("is function me bug kahan hai")).toBe("coding");
  });
});
