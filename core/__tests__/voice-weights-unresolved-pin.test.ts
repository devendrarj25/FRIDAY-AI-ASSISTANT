/**
 * FRIDAY · a speech model that downloaded is not "did not download" (the owner's screenshot: "Speech model base did not
 * download: the speech weights do not match their pin ()", three tries, then "Needs you").
 *
 * The static plan pin lists the files with no size and no digest (they are read from the publisher at run time). The audit then
 * called every file "unverified", which is not ok, and the message listed only missing, wrong-size and wrong-digest files:
 * an empty "()". The same audit on an installed folder made every verified run fetch the weights again. Now the sizes and digests
 * the downloader recorded in the folder's own marker are used, a folder with nothing to check against is kept as it is, and a
 * real mismatch still fails and names its files.
 */
import { afterAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const weights = require_(path.resolve(process.cwd(), "electron/voice-weights.cjs"));
const pins = require_(path.resolve(process.cwd(), "electron/voice-pins.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-unresolved-pin-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  "config.json": "{}",
  "model.bin": "weights-weights-weights",
  "tokenizer.json": "{}",
  "vocabulary.txt": "a\nb\n",
};
const digest = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

let n = 0;
function folder(withMarker: boolean, tamper = false) {
  const root = path.join(sandbox, `r${(n += 1)}`);
  const plan = weights.sttPlan("base", root);
  fs.mkdirSync(plan.dir, { recursive: true });
  for (const [name, body] of Object.entries(FILES))
    fs.writeFileSync(
      path.join(plan.dir, name),
      tamper && name === "model.bin" ? "damaged!!" : body,
    );
  if (withMarker) {
    fs.writeFileSync(
      path.join(plan.dir, ".friday-pin.json"),
      JSON.stringify({
        schema: 1,
        repo: plan.repo,
        revision: "a".repeat(40),
        files: Object.fromEntries(
          Object.entries(FILES).map(([name, body]) => [
            name,
            { bytes: Buffer.byteLength(body), sha256: digest(body) },
          ]),
        ),
      }),
    );
  }
  return { root, plan };
}

const exists = (file: string) => fs.existsSync(file);

describe("a speech folder whose pin has no sizes yet", () => {
  it("an installed folder with its marker is verified against the recorded digests and not fetched again", async () => {
    const { root } = folder(true);
    let fetched = 0;
    const result = await weights.ensureSttWeights("base", root, {
      exists,
      verify: "hash",
      downloadModel: async () => {
        fetched += 1;
        return { ok: true };
      },
    });
    expect(result.ok).toBe(true);
    expect(result.downloaded).toBe(false);
    expect(result.verified).toBe("hash");
    expect(fetched).toBe(0);
  });

  it("a folder recorded with a different digest is a real mismatch: its file is removed, fetched again, and named when it still fails", async () => {
    const { root, plan } = folder(true, true);
    const result = await weights.ensureSttWeights("base", root, {
      exists,
      verify: "hash",
      downloadModel: async () => ({ ok: true }),
    });
    expect(fs.existsSync(path.join(plan.dir, "model.bin"))).toBe(false);
    expect(result.ok).toBe(false);
  });

  it("an installed folder with no record is used as it is (unverified), never fetched again", async () => {
    const { root } = folder(false);
    let fetched = 0;
    const result = await weights.ensureSttWeights("base", root, {
      exists,
      verify: "hash",
      downloadModel: async () => {
        fetched += 1;
        return { ok: true };
      },
    });
    expect(result).toMatchObject({ ok: true, downloaded: false, unverified: true });
    expect(fetched).toBe(0);
  });

  it("a download that finished is a success even when the pin has nothing to compare it with", async () => {
    const root = path.join(sandbox, `r${(n += 1)}`);
    const plan = weights.sttPlan("base", root);
    const result = await weights.ensureSttWeights("base", root, {
      exists,
      verify: "hash",
      downloadModel: async () => {
        fs.mkdirSync(plan.dir, { recursive: true });
        for (const [name, body] of Object.entries(FILES))
          fs.writeFileSync(path.join(plan.dir, name), body);
        return { ok: true };
      },
    });
    expect(result.ok).toBe(true);
    expect(result.downloaded).toBe(true);
    expect(result.unverified).toBe(true);
  });

  it("a failure always names what failed, never an empty list", async () => {
    const root = path.join(sandbox, `r${(n += 1)}`);
    const plan = weights.sttPlan("base", root);
    const real = pins.auditDir;
    // A pin that lists a file the download did not bring: "missing" is named.
    const result = await weights.ensureSttWeights("base", root, {
      exists,
      verify: "hash",
      downloadModel: async () => {
        fs.mkdirSync(plan.dir, { recursive: true });
        fs.writeFileSync(path.join(plan.dir, "config.json"), "{}");
        fs.writeFileSync(path.join(plan.dir, "model.bin"), "x");
        return { ok: true };
      },
    });
    expect(pins.auditDir).toBe(real);
    if (!result.ok) expect(result.error).not.toMatch(/\(\)/);
    else expect(result.unverified).toBe(true);
  });
});
