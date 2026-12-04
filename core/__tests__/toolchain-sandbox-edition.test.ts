/**
 * Windows Sandbox row: the Windows edition is read from the registry (instant), and an edition that could not be
 * read is "unknown", never "not supported" (a slow PowerShell call used to turn a Pro PC into a skipped row).
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));

describe("sandboxEdition", () => {
  it("reads Home from the edition id, whatever the product name says", () => {
    for (const id of ["Core", "CoreN", "CoreSingleLanguage", "CoreCountrySpecific"]) {
      expect(toolchain.sandboxEdition(id, "Windows 11 Home")).toMatchObject({
        known: true,
        supported: false,
      });
    }
  });

  it("reads Pro, Enterprise and Education as supported", () => {
    for (const id of ["Professional", "ProfessionalWorkstation", "Enterprise", "Education"]) {
      expect(toolchain.sandboxEdition(id, "")).toMatchObject({ known: true, supported: true });
    }
  });

  it("falls back to the product name, and says unknown when nothing could be read", () => {
    expect(toolchain.sandboxEdition("", "Windows 10 Pro")).toMatchObject({
      known: true,
      supported: true,
    });
    expect(toolchain.sandboxEdition("", "")).toMatchObject({ known: false });
  });
});

describe("detectWindowsSandbox with an unreadable edition", () => {
  it("is not marked unsupported and does not shell out to PowerShell", async () => {
    let shelled = 0;
    const out = await toolchain.detectWindowsSandbox({
      win: true,
      exists: () => false,
      readEdition: async () => ({ id: "", caption: "" }),
      run: async () => {
        shelled += 1;
        return "";
      },
    });
    expect(shelled).toBe(0);
    expect(out.installed).toBe(false);
    expect(out.unsupported).toBeUndefined();
    expect(out.manual).toMatch(/could not read the Windows edition/);
  });

  it("marks a Home edition unsupported with the word Home in the note", async () => {
    const out = await toolchain.detectWindowsSandbox({
      win: true,
      exists: () => false,
      readEdition: async () => ({ id: "Core", caption: "Windows 11 Home" }),
    });
    expect(out.unsupported).toBe(true);
    expect(out.manual).toMatch(/Home/);
  });

  it("is ready when WindowsSandbox.exe exists", async () => {
    const out = await toolchain.detectWindowsSandbox({ win: true, exists: () => true });
    expect(out).toMatchObject({ installed: true, status: "Ready" });
  });
});
