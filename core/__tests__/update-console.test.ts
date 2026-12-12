// The coloured console of update:root and update:app (scripts/update-console.cjs): head, DONE rows, download row, state
// words. Drawn into a fake console with an injected clock, so no real timer or date is involved.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const updateConsole = req("../../scripts/update-console.cjs");

const ESC = "\x1b";

function fakeConsole(isTTY = true) {
  const chunks: string[] = [];
  const stream = {
    isTTY,
    columns: 100,
    write(text: string) {
      chunks.push(String(text));
      return true;
    },
    on() {},
    once() {},
    removeListener() {},
  };
  return { stream, text: () => chunks.join(""), chunks };
}

const strip = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function make(clock = { t: 0 }) {
  const fake = fakeConsole();
  const ui = updateConsole.create({
    stream: fake.stream,
    env: { FORCE_COLOR: "1", FRIDAY_ASCII: "1" },
    now: () => clock.t,
    force: true,
    activity: { boardIsActive: () => false },
  });
  return { ui, fake, clock };
}

describe("update console: the live look", () => {
  it("draws the head with the green bar and the step words", () => {
    const { ui, fake } = make();
    ui.step(3, 8, "Checking the archive");
    ui.done();
    const text = fake.text();
    expect(text).toContain(ESC);
    expect(text).toContain("▬");
    expect(strip(text)).toContain("[FRIDAY] update 3/8");
    expect(strip(text)).toContain("Checking the archive");
  });

  it("closes a step with the green tick and DONE in Ns, and a failed one with the red cross", () => {
    const { ui, fake, clock } = make();
    ui.step(1, 8, "Reading the folder");
    clock.t = 4000;
    ui.step(2, 8, "Comparing");
    clock.t = 5000;
    ui.endStep(false, 7);
    const plain = strip(fake.text());
    expect(plain).toMatch(/√ Reading the folder\s+DONE in 4s/);
    expect(plain).toMatch(/× Comparing\s+FAILED \(exit 7\) after 1s/);
    expect(fake.text()).toContain(`${ESC}[32m√`);
  });

  it("paints the state words of the final table and leaves the rest as it is", () => {
    const rows = [
      "State     What      Detail",
      "--------  --------  ------",
      "DONE      sources   x",
      "UPDATED   files     y",
      "KEPT      data      z",
      "NOTICE    npm       n",
      "FAILED    build     f",
      "NEEDS YOU  src/a.txt  e",
    ].join("\n");
    const painted = updateConsole.paintTable(rows);
    expect(strip(painted)).toBe(rows);
    const lines = painted.split("\n");
    expect(lines[0]).toBe("State     What      Detail");
    expect(lines[1]).not.toContain(ESC);
    expect(lines[2]).toContain(`${ESC}[1;32mDONE${ESC}[0m`);
    expect(lines[3]).toContain(`${ESC}[1;32mUPDATED${ESC}[0m`);
    expect(lines[4]).toContain(`${ESC}[33mKEPT${ESC}[0m`);
    expect(lines[5]).toContain(`${ESC}[33mNOTICE${ESC}[0m`);
    expect(lines[6]).toContain(`${ESC}[1;31mFAILED${ESC}[0m`);
    expect(lines[7]).toContain(`${ESC}[1;36mNEEDS YOU${ESC}[0m`);
  });

  it("shows a download as a bar row and ends it with DONE and the size", () => {
    const { ui, fake } = make();
    const dl = ui.download({ id: "FRIDAY-main.zip", approxBytes: 1_000_000 });
    dl.progress({ received: 500_000, total: 1_000_000, speedBps: 2_000_000, percent: 50 });
    dl.finish({ ok: true, bytes: 1_000_000, seconds: 1, speed: 1_000_000, sha: false });
    const plain = strip(fake.text());
    expect(plain).toContain("FRIDAY-main.zip");
    expect(plain).toMatch(/DONE/);
    expect(plain).not.toMatch(/sha256 ok/);
  });

  it("names sha256 ok only when a digest was checked", () => {
    const { ui, fake } = make();
    const dl = ui.download({ id: "FRIDAY-Setup.exe", approxBytes: 1_000_000 });
    dl.finish({ ok: true, bytes: 1_000_000, seconds: 1, speed: 1_000_000, sha: true });
    expect(strip(fake.text())).toMatch(/sha256 ok/);
  });
});

describe("update console: the plain fallback", () => {
  it("is off for a pipe, NO_COLOR, a dumb terminal and FRIDAY_LIVE_LINE=0", () => {
    const tty = fakeConsole(true).stream;
    const pipe = fakeConsole(false).stream;
    expect(updateConsole.liveWanted(tty, { FORCE_COLOR: "1" })).toBe(true);
    expect(updateConsole.liveWanted(pipe, {})).toBe(false);
    expect(updateConsole.liveWanted(tty, { NO_COLOR: "1" })).toBe(false);
    expect(updateConsole.liveWanted(tty, { TERM: "dumb" })).toBe(false);
    expect(updateConsole.liveWanted(tty, { FORCE_COLOR: "1", FRIDAY_LIVE_LINE: "0" })).toBe(false);
    expect(updateConsole.create({ stream: pipe, env: {} })).toBeNull();
  });

  it("keeps the plain words: no escape code in the head text a log would hold", () => {
    expect(strip(updateConsole.headLine(8, 8, "Verifying", 100))).toBe(
      "[FRIDAY] update 8/8 " + "▬".repeat(24) + " Verifying",
    );
    expect(updateConsole.headLine(2, 8, "Narrow", 20)).not.toContain("▬");
  });
});
