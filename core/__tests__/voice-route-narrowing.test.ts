/**
 * The voice mode is honest about the brain (1.4): Local keeps a spoken turn on this PC's engines, so Local's
 * "everything stays on this PC" is true. It only ever narrows: Cloud, Hybrid and Auto leave the owner's chat route as
 * it is, typed chat is never touched, and the privacy and billing firewalls still decide after it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { voiceBrainRouteMode } from "../../src/lib/friday/brain/cognitive-route";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("voiceBrainRouteMode", () => {
  it("Local listening and speaking keep the voice brain local", () => {
    expect(voiceBrainRouteMode({ earMode: "local", speakerMode: "local" }, "voice")).toBe(
      "local-only",
    );
    expect(voiceBrainRouteMode({ engineMode: "local" }, "voice")).toBe("local-only");
  });

  it("a stored brain stage decides on its own", () => {
    expect(voiceBrainRouteMode({ stageModes: { brain: "local" }, earMode: "cloud" }, "voice")).toBe(
      "local-only",
    );
    expect(
      voiceBrainRouteMode(
        { stageModes: { brain: "cloud" }, earMode: "local", speakerMode: "local" },
        "voice",
      ),
    ).toBeUndefined();
    // A value that is not a mode is ignored, and the ear and speaker decide.
    expect(
      voiceBrainRouteMode(
        { stageModes: { brain: "nonsense" }, earMode: "local", speakerMode: "local" },
        "voice",
      ),
    ).toBe("local-only");
  });

  it("Cloud, Hybrid and Auto leave the owner's route alone", () => {
    for (const mode of ["cloud", "hybrid", "auto"]) {
      expect(voiceBrainRouteMode({ earMode: mode, speakerMode: mode }, "voice")).toBeUndefined();
    }
    // Only one stage local is not the Local mode.
    expect(
      voiceBrainRouteMode({ earMode: "local", speakerMode: "cloud" }, "voice"),
    ).toBeUndefined();
  });

  it("never touches typed chat, the phone surface or a missing preference", () => {
    expect(voiceBrainRouteMode({ earMode: "local", speakerMode: "local" }, "chat")).toBeUndefined();
    expect(
      voiceBrainRouteMode({ earMode: "local", speakerMode: "local" }, "phone"),
    ).toBeUndefined();
    expect(
      voiceBrainRouteMode({ earMode: "local", speakerMode: "local" }, undefined),
    ).toBeUndefined();
    expect(voiceBrainRouteMode(null, "voice")).toBeUndefined();
  });
});

describe("the brain applies it before the route and keeps the firewalls", () => {
  const engine = source("src/lib/friday/brain-engine.ts");

  it("narrows the route mode of a voice turn and marks the turn private for the router", () => {
    const at = engine.indexOf(
      "const voiceRoute = voiceBrainRouteMode(preferences.getSnapshot().voice, surface);",
    );
    expect(at).toBeGreaterThan(0);
    expect(engine).toContain("options = { ...options, routeMode: voiceRoute };");
    const route = engine.indexOf(
      'turnSensitive || voiceRoute ? "private" : this.privateTurn(text),',
    );
    expect(route).toBeGreaterThan(at);
  });

  it("only narrows: the value is never a cloud route", () => {
    expect(engine).not.toMatch(/voiceRoute[^\n]*"cloud/);
  });
});
