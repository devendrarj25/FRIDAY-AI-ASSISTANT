/**
 * A module as the owner uses it: the real preload, the real handlers and gate of main.cjs, the shipped tools and plugins and
 * his real books, on a throwaway workspace (owner-desktop.ts). `yes` answers every question; `asked` are the questions.
 */
import fs from "node:fs";
import path from "node:path";
import { openDesktop, type OwnerDesktop } from "./owner-desktop";
import { removeReleased } from "./released";
import { makeTemp } from "./temp-dir";

// Electron modules answer loose JSON; each test pins what it reads.
type Any = any;

export type ModuleBench = {
  desk: OwnerDesktop;
  workspace: string;
  file: (...parts: string[]) => string;
  write: (name: string, body: string | Buffer) => string;
  on: (id: string) => Promise<void>;
  run: (id: string, action: string, args?: Record<string, unknown>) => Promise<Any>;
  /** The question of every change since the last look. */
  asked: () => string[];
  close: () => Promise<void>;
};

export async function moduleBench(): Promise<ModuleBench> {
  const workspace = makeTemp("friday-module-app-");
  // The plugin host writes its log through main's telemetry, which this walk has no part of.
  (globalThis as Any).telemetry ??= { recordLog: () => undefined };
  const desk = openDesktop(workspace);
  (window as unknown as { friday: unknown }).friday = desk.friday;
  (await import("../../../src/lib/friday/desk-bridge")).attachDeskServices(desk.friday);
  desk.answer = () => 0;
  // Some tools fetch by themselves; here they reach only what the test gives them, never the internet.
  const online = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    const body = desk.web(String(url instanceof Request ? url.url : url));
    if (body === undefined) throw new Error("getaddrinfo ENOTFOUND");
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      headers: { "content-type": typeof body === "string" ? "text/html" : "application/json" },
    });
  }) as typeof fetch;
  let seen = 0;
  const file = (...parts: string[]) => path.join(workspace, ...parts);
  return {
    desk,
    workspace,
    file,
    write: (name, body) => {
      const target = file(...name.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body);
      return target;
    },
    on: async (id) => {
      const done = await desk.friday.setCapabilityEnabled(id, true);
      if (!done?.ok) throw new Error(`${id} was not turned on: ${done?.error}`);
    },
    run: (id, action, args = {}) =>
      desk.friday.invokeModulePack(id, { action, args }, { trigger: "page" }),
    asked: () => {
      const news = desk.dialogs.slice(seen).map((one) => one.message);
      seen = desk.dialogs.length;
      return news;
    },
    close: async () => {
      globalThis.fetch = online;
      await desk.close();
      await removeReleased(workspace);
    },
  };
}
