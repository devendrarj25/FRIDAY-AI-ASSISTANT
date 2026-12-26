/**
 * The voice mode is honest about the brain: Local keeps a spoken turn on this PC's engines, Cloud answers it in the
 * cloud, Hybrid here first with the cloud behind it, Auto leaves the owner's own route. Typed chat is never touched,
 * and the privacy and billing firewalls still decide after it.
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
    ).toBe("cloud-only");
    // A value that is not a mode is ignored, and the ear and speaker decide.
    expect(
      voiceBrainRouteMode(
        { stageModes: { brain: "nonsense" }, earMode: "local", speakerMode: "local" },
        "voice",
      ),
    ).toBe("local-only");
  });

  it("Cloud and Hybrid move the brain with them, Auto leaves the owner's route alone", () => {
    const at = (mode: string, extra = {}) =>
      voiceBrainRouteMode({ earMode: mode, speakerMode: mode, ...extra }, "voice");
    expect(at("cloud")).toBe("cloud-only");
    expect(at("hybrid")).toBe("hybrid");
    expect(at("auto")).toBeUndefined();
    // "Keep speech on this PC" beats the word that was picked.
    expect(at("cloud", { privacyMode: true })).toBe("local-only");
    expect(at("hybrid", { privacyMode: true })).toBe("local-only");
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

  it("sets the route mode of a voice turn and marks only a Local one private for the router", () => {
    const at = engine.indexOf(
      "const voiceRoute = voiceBrainRouteMode(preferences.getSnapshot().voice, surface);",
    );
    expect(at).toBeGreaterThan(0);
    expect(engine).toContain("options = { ...options, routeMode: voiceRoute };");
    const route = engine.indexOf(
      'turnSensitive || voiceRoute === "local-only" ? "private" : this.privateTurn(text),',
    );
    expect(route).toBeGreaterThan(at);
  });

  it("a sensitive turn is private after the voice mode spoke, whatever it said", () => {
    const at = engine.indexOf("options = { ...options, routeMode: voiceRoute };");
    const own = engine.indexOf("privateRoutingContract(", at);
    expect(own).toBeGreaterThan(at);
    expect(engine.slice(own - 400, own)).toMatch(/turnSensitive/);
  });
});
