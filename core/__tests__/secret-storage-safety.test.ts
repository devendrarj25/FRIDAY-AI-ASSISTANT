/**
 * FRIDAY · secret storage safety
 *
 * Tokens and API keys live in exactly two canonical, encrypted places inside
 * the selected FRIDAY root:
 *   <FRIDAY_ROOT>/config/provider-keys.json      — model provider keys
 *   <FRIDAY_ROOT>/security/credentials/secrets.json — every other secret
 *
 * They are never written to browser storage, never logged and never handed
 * back to the renderer. This test keeps that contract mechanical.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const sources = walk(path.join(ROOT, "src"));

describe("no secret ever reaches browser storage", () => {
  it("never writes a key/token/secret/password into localStorage or sessionStorage", () => {
    const offenders: string[] = [];
    for (const file of sources) {
      const text = fs.readFileSync(file, "utf8");
      const writes = text.match(/(local|session)Storage\.setItem\([^)]*\)/g) ?? [];
      for (const call of writes) {
        // The stored VALUE must not be a credential. Names such as
        // "friday.n8n" or a storage KEY constant are fine.
        if (/\b(apiKey|api_key|token|secret|password|credential)\b/i.test(call))
          offenders.push(`${path.relative(ROOT, file)} → ${call}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("never lets the n8n API key into the page: no field for it, no storage, no request of its own", () => {
    const dir = path.join(ROOT, "src/components/friday/n8n");
    const files = [
      path.join(ROOT, "src/routes/n8n.tsx"),
      path.join(ROOT, "src/lib/friday/n8n-page.ts"),
      ...fs.readdirSync(dir).map((name) => path.join(dir, name)),
    ];
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/type="password"|X-N8N-API-KEY|localStorage/i);
      expect(text, file).not.toMatch(/\bconnectConnector\b/);
    }
    // A key an older build may have written is taken out, and only the address and hook are written back.
    expect(fs.readFileSync(path.join(ROOT, "src/lib/friday/n8n-page.ts"), "utf8")).toContain(
      "writeState(OLD_CONNECTION, { base, hook })",
    );
  });
});

describe("canonical credential stores", () => {
  const credentials = fs.readFileSync(path.join(ROOT, "electron/credentials.cjs"), "utf8");
  const models = fs.readFileSync(path.join(ROOT, "electron/models.cjs"), "utf8");
  const preload = fs.readFileSync(path.join(ROOT, "electron/preload.cjs"), "utf8");

  it("encrypts with the OS store and refuses plain text in a packaged app", () => {
    expect(credentials).toContain("secretBox.setEntry");
    expect(credentials).toContain("productionMode()");
    expect(models).toContain("productionMode()");
    expect(models).toContain("secretBox.setEntry");
    expect(models).toMatch(/refuses to save this credential/);
  });

  it("stores secrets only inside the selected FRIDAY root", () => {
    expect(credentials).toContain('path.join(root, "security", "credentials")');
    expect(models).toContain('path.join(root, "config", "provider-keys.json")');
    expect(credentials).not.toMatch(/app\.getPath\("userData"\)/);
  });

  it("never exposes a stored secret over the preload bridge", () => {
    // Presence only: `models:keys` maps ids → true; there is no getter that
    // returns a key, and no generic secret read channel.
    expect(preload).toContain('ipcRenderer.invoke("models:keys")');
    expect(preload).not.toMatch(/getProviderKey|readSecret|secrets:get/);
  });
});
