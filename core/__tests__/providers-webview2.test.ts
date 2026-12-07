/**
 * The WebView2 Doctor/boot row. FRIDAY's window is Electron, which does not use WebView2, so the row is never
 * required (a PC without it must not raise the boot "Detecting runtimes" warning), and a runtime Edge Update
 * registered per user or in the 64-bit view is found. Fake registry answers; no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const providers = require_(path.join(import.meta.dirname, "../../electron/providers.cjs"));

const answer = (hive: string, pv: string) => async (_cmd: string, args: string[]) =>
  String(args[1]).startsWith(hive) ? `    pv    REG_SZ    ${pv}\r\n` : null;

describe("WebView2 component row", () => {
  it("is never required, present or absent", async () => {
    const absent = await providers.detectWebView2Component(async () => null);
    expect(absent).toMatchObject({
      id: "webview2",
      required: false,
      installed: false,
      status: "missing",
    });
    const present = await providers.detectWebView2Component(
      answer("HKLM\\SOFTWARE\\WOW6432Node", "131.0.1"),
    );
    expect(present).toMatchObject({
      required: false,
      installed: true,
      version: "131.0.1",
      status: "ok",
    });
  });

  it("finds a per-user and a 64-bit registration, not only the 32-bit one", async () => {
    const user = await providers.detectWebView2Component(answer("HKCU", "130.0.2"));
    expect(user).toMatchObject({ installed: true, version: "130.0.2" });
    const native = await providers.detectWebView2Component(
      answer("HKLM\\SOFTWARE\\Microsoft", "129.0.0"),
    );
    expect(native).toMatchObject({ installed: true, version: "129.0.0" });
  });

  it("reads 0.0.0.0 as not installed", async () => {
    const none = await providers.detectWebView2Component(answer("HKCU", "0.0.0.0"));
    expect(none.installed).toBe(false);
  });

  it("the boot warning lists only required components that are missing", () => {
    const required = providers.COMPONENTS.filter((c: { required?: boolean }) => c.required).map(
      (c: { id: string }) => c.id,
    );
    expect(required).not.toContain("webview2");
  });
});
