/**
 * The notice store keeps what an earlier writer knew: a row that records the same item again without its Install Manager
 * id keeps the one already there, and `permanent` (a failure no retry fixes) survives the round trip to the file.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const notices = req(path.join(repo, "scripts/setup-notices.cjs"));

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-notice-id-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
});
const base = {
  id: "voice:whisper-model",
  kind: "voice",
  label: "speech model",
  reason: "not downloaded",
};

describe("recordNotice keeps the Install Manager id of an earlier record", () => {
  it("an entry without one keeps the id the previous record of the same item had", () => {
    const root = temp();
    notices.recordNotice(
      { ...base, installManagerId: "voice:faster-whisper-small" },
      { root, print: false },
    );
    notices.recordNotice({ ...base, reason: "still not downloaded" }, { root, print: false });
    const [entry] = notices.readNotices(root);
    expect(entry.reason).toBe("still not downloaded");
    expect(entry.installManagerId).toBe("voice:faster-whisper-small");
  });

  it("an entry that names one replaces the old one, and another item is untouched", () => {
    const root = temp();
    notices.recordNotice({ ...base, installManagerId: "voice:old" }, { root, print: false });
    notices.recordNotice({ ...base, installManagerId: "voice:new" }, { root, print: false });
    notices.recordNotice({ ...base, id: "voice:other" }, { root, print: false });
    const byId = Object.fromEntries(
      notices.readNotices(root).map((n: { id: string }) => [n.id, n]),
    );
    expect(byId["voice:whisper-model"].installManagerId).toBe("voice:new");
    expect(byId["voice:other"].installManagerId).toBe("");
  });
});

describe("permanent round-trips through the file", () => {
  it("is kept when it is true and left out otherwise", () => {
    const root = temp();
    notices.recordNotice({ ...base, permanent: true }, { root, print: false });
    notices.recordNotice({ ...base, id: "voice:b", permanent: "yes" }, { root, print: false });
    notices.recordNotice({ ...base, id: "voice:c" }, { root, print: false });
    const byId = Object.fromEntries(
      notices.readNotices(root).map((n: { id: string }) => [n.id, n]),
    );
    expect(byId["voice:whisper-model"].permanent).toBe(true);
    expect("permanent" in byId["voice:b"]).toBe(false);
    expect("permanent" in byId["voice:c"]).toBe(false);
  });
});
