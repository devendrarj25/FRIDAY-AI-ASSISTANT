import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Keep-mode uninstall, data folder inside the program folder.
 *
 * An old pointer or a silent install can leave the FRIDAY root inside "<root>\App". The uninstaller moves the data
 * out before electron-builder's unconditional `RMDir /r $INSTDIR`. These tests EXECUTE the shipped guard region
 * against a simulated file tree (the move helper is a PowerShell process that cannot run here, so its three outcomes
 * are simulated): when the data could not be moved out in full, the uninstall must stop and remove nothing.
 */
const nsh = readFileSync(
  path.resolve(__dirname, "..", "..", "installer", "build", "installer.nsh"),
  "utf8",
).replace(/\r\n/g, "\n");

/** The shipped guard: from the keep-mode condition to the FRIDAY Test branch that follows it. */
function guardRegion(): string {
  const macroAt = nsh.indexOf("!macro customUnInstall");
  const guardAt = nsh.indexOf("LAST-LINE DATA GUARD", macroAt);
  const start = nsh.indexOf('${If} $FridayUnMode == "keep"', guardAt);
  const end = nsh.indexOf("; TEST is a separate installed product", start);
  expect(guardAt).toBeGreaterThan(macroAt);
  expect(end).toBeGreaterThan(start);
  return nsh.slice(start, end);
}

class UninstallAborted extends Error {}

type Move = "full" | "partial" | "none";
type World = {
  /** Every folder or file that exists, as backslash paths. */
  tree: Set<string>;
  vars: Record<string, string>;
  reg: Record<string, string>;
  boxes: string[];
  ran: string[];
  /** The process environment the installer sets for the helper it starts (System::Call SetEnvironmentVariable). */
  env: Record<string, string>;
  renameFails: boolean;
  helper: Move;
  /** A path the partial helper run could not move (a locked file). */
  locked: string;
  /** 8.3 spellings the long-path call resolves (lower-case short segment -> long segment). */
  short?: Record<string, string>;
  /** Inputs the full-path call cannot answer for. */
  unnormalisable?: string[];
  /** Junctions: a folder spelled here (lower-case key) is really the folder named by the value. */
  junctions?: Record<string, string>;
  /** Called when the data-move note is written: a chance for the world to change between two instructions. */
  onNote?: (world: World) => void;
};

const under = (tree: Set<string>, base: string) =>
  [...tree].filter((p) => p === base || p.startsWith(`${base}\\`));

function relocate(world: World, from: string, to: string, skip?: string): void {
  for (const item of under(world.tree, from)) {
    if (skip && item === skip) continue;
    world.tree.delete(item);
    world.tree.add(`${to}${item.slice(from.length)}`);
  }
}

/** Body of a named shipped NSIS function or macro (the guard calls the path normaliser and a name probe). */
function shippedBody(kind: "Function" | "!macro", name: string): string {
  const start = nsh.indexOf(`${kind} ${name}`);
  const end = nsh.indexOf(kind === "Function" ? "FunctionEnd" : "!macroend", start);
  expect(start, `${kind} ${name} is shipped`).toBeGreaterThan(-1);
  return nsh.slice(nsh.indexOf("\n", start) + 1, end);
}

/** What Windows' GetFullPathNameW does to a drive path: slashes, "." and ".." segments, doubled separators. */
function fullPath(input: string): string | null {
  // A network path: \\host\share\...
  const unc = /^\\\\(?!\?)([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]+(.*))?$/.exec(input);
  if (unc) {
    const rest: string[] = [];
    for (const part of (unc[3] ?? "").split(/[\\/]+/)) {
      if (part === "" || part === ".") continue;
      if (part === "..") rest.pop();
      else rest.push(part);
    }
    return `\\\\${unc[1]}\\${unc[2]}${rest.length ? `\\${rest.join("\\")}` : ""}`;
  }
  const m = /^(\\\\\?\\)?([A-Za-z]:)[\\/]?(.*)$/.exec(input);
  if (!m) return null;
  const segments: string[] = [];
  for (const part of m[3]!.split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  const trailing = /[\\/]$/.test(input) && segments.length > 0 ? "\\" : "";
  return `${m[1] ?? ""}${m[2]}\\${segments.join("\\")}${trailing}`;
}

/** The folder a spelling really is on disk once junctions are followed, or null when it does not exist. */
function realFolder(world: World, input: string): string | null {
  const trimmed = input.replace(/\\$/, "");
  let real = trimmed;
  for (const [from, to] of Object.entries(world.junctions ?? {})) {
    const low = trimmed.toLowerCase();
    if (low === from.toLowerCase() || low.startsWith(`${from.toLowerCase()}\\`))
      real = `${to}${trimmed.slice(from.length)}`;
  }
  return [...world.tree].find((p) => p.toLowerCase() === real.toLowerCase()) ?? null;
}

/** How GetFinalPathNameByHandleW spells a real folder: the NT prefix, and "UNC\\" for a network share. */
function ntSpelling(real: string): string {
  return real.startsWith("\\\\") ? `\\\\?\\UNC\\${real.slice(2)}` : `\\\\?\\${real}`;
}

function runGuard(world: World, text?: string): void {
  const handles: string[] = [];
  // The value stack of Push and Pop, shared by every function the text calls (as in NSIS).
  const pushed: string[] = [];
  const expand = (text: string) =>
    text.replace(/\$([A-Za-z_]\w*|\d)/g, (whole, name: string) => world.vars[name] ?? whole);
  const arg = (text: string) => expand(text.trim().replace(/^"|"$/g, ""));
  let errors = false;
  const run = (text: string): void => {
    const stack: { taken: boolean; active: boolean }[] = [];
    const live = () => stack.every((f) => f.active);
    const test = (condition: string): boolean => {
      const exists = /^\$\{FileExists\}\s+(.+)$/.exec(condition);
      if (exists) return under(world.tree, arg(exists[1]!).replace(/\\\*\.\*$/, "")).length > 0;
      if (condition === "${Errors}") return errors;
      const compare = /^(.+?)\s+(==|!=)\s+(.+)$/.exec(condition);
      if (!compare) throw new Error(`unsupported condition: ${condition}`);
      // NSIS string comparison is case-insensitive.
      const same = arg(compare[1]!).toLowerCase() === arg(compare[3]!).toLowerCase();
      return compare[2] === "==" ? same : !same;
    };
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith(";")) continue;
      const head = /^\$\{(If|AndIf|OrIf)\}\s+(.+)$/.exec(line);
      if (head) {
        const value = test(head[2]!);
        if (head[1] === "If") stack.push({ taken: value, active: value });
        else {
          const frame = stack[stack.length - 1]!;
          frame.taken = head[1] === "AndIf" ? frame.taken && value : frame.taken || value;
          frame.active = frame.taken;
        }
        continue;
      }
      if (line === "${Else}") {
        const frame = stack[stack.length - 1]!;
        frame.active = !frame.taken;
        continue;
      }
      if (line === "${EndIf}") {
        stack.pop();
        continue;
      }
      if (!live()) continue;
      if (/^DetailPrint\b/.test(line)) continue;
      const push = /^Push\s+\$(\w+)$/.exec(line);
      if (push) {
        pushed.push(world.vars[push[1]!] ?? "");
        continue;
      }
      const pop = /^Pop\s+\$(\w+)$/.exec(line);
      if (pop) {
        world.vars[pop[1]!] = pushed.pop() ?? "";
        continue;
      }
      if (line === "ClearErrors") {
        errors = false;
        continue;
      }
      if (line === "Abort") throw new UninstallAborted();
      const call = /^Call\s+(un\.\w+)$/.exec(line);
      if (call) {
        // Only prints the refusal reason to the install-files list (in lines that fit it), like DetailPrint, which is skipped above.
        if (call[1] === "un.FridayDetailWrap") continue;
        run(shippedBody("Function", call[1]!));
        continue;
      }
      const macro = /^!insertmacro\s+(\w+)\s+"(.*)"$/.exec(line);
      if (macro) {
        run(shippedBody("!macro", macro[1]!).replace(/\$\{Suffix\}/g, macro[2]!));
        continue;
      }
      const box = /^MessageBox\s+(\S+)\s+"(.*)"\s+\/SD\s+(\S+)$/.exec(line);
      if (box) {
        world.boxes.push(expand(box[2]!));
        continue;
      }
      if (line.startsWith("MessageBox"))
        throw new Error(`a MessageBox without /SD hangs a silent uninstall: ${line}`);
      const rename = /^Rename\s+(".*?")\s+(".*?")$/.exec(line);
      if (rename) {
        if (world.renameFails) errors = true;
        else relocate(world, arg(rename[1]!), arg(rename[2]!));
        continue;
      }
      const setEnv =
        /^System::Call\s+'Kernel32::SetEnvironmentVariable\(t "(\w+)",\s*t "(.*)"\)'$/.exec(line);
      if (setEnv) {
        world.env[setEnv[1]!] = expand(setEnv[2]!);
        continue;
      }
      // Windows path APIs the normaliser uses, simulated: GetFullPathNameW(in, size, out, 0) -> length.
      const full =
        /^System::Call\s+'Kernel32::GetFullPathNameW\(w (\w+),[^,]*,\s*w \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
          line,
        );
      if (full) {
        const input = world.vars[full[1]!] ?? "";
        const out = world.unnormalisable?.includes(input) ? null : fullPath(input);
        world.vars[full[2]!] = out ?? "";
        world.vars[full[3]!] = String(out ? out.length : 0);
        continue;
      }
      // CreateFileW(path, ...) -> a handle, -1 when the folder cannot be opened (it does not exist). Junctions are followed.
      const open = /^System::Call\s+'Kernel32::CreateFileW\(w (\w+),[^)]*\)i \.(\w+)'$/.exec(line);
      if (open) {
        const real = realFolder(world, world.vars[open[1]!] ?? "");
        const handle = real === null ? -1 : handles.push(real) + 7000;
        world.vars[open[2]!] = String(handle);
        continue;
      }
      // GetFinalPathNameByHandleW(handle, out, size, 0) -> length of the "\\?\"-prefixed real path.
      const final =
        /^System::Call\s+'Kernel32::GetFinalPathNameByHandleW\(i (\w+),\s*w \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
          line,
        );
      if (final) {
        const real = handles[Number(world.vars[final[1]!]) - 7001];
        const spelled = real === undefined ? "" : ntSpelling(real);
        world.vars[final[2]!] = spelled;
        world.vars[final[3]!] = String(spelled.length);
        continue;
      }
      if (/^System::Call\s+'Kernel32::CloseHandle\(i \w+\)'$/.test(line)) continue;
      const readReg = /^ReadRegStr\s+\$(\w+)\s+\w+\s+"(.+?)"\s+"(.+?)"$/.exec(line);
      if (readReg) {
        world.vars[readReg[1]!] = world.reg[`${readReg[2]}\\${readReg[3]}`] ?? "";
        continue;
      }
      // The two environment variables the root guard reads (ProgramData, PUBLIC) come from the world's own table.
      const readEnv = /^ReadEnvStr\s+\$(\w+)\s+"?(\w+)"?$/.exec(line);
      if (readEnv) {
        world.vars[readEnv[1]!] = world.vars[`ENV_${readEnv[2]!}`] ?? "";
        continue;
      }
      // GetLongPathNameW(in, out, size) -> length, 0 when the path does not exist; gives the on-disk spelling.
      const long =
        /^System::Call\s+'Kernel32::GetLongPathNameW\(w (\w+),\s*w \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
          line,
        );
      if (long) {
        const input = world.vars[long[1]!] ?? "";
        const trailing = input.endsWith("\\") && input.length > 3 ? "\\" : "";
        const expanded = input
          .replace(/\\$/, "")
          .split("\\")
          .map((part) => world.short?.[part.toLowerCase()] ?? part)
          .join("\\");
        const onDisk = [...world.tree].find((p) => p.toLowerCase() === expanded.toLowerCase());
        world.vars[long[2]!] = onDisk ? `${onDisk}${trailing}` : "";
        world.vars[long[3]!] = String(onDisk ? onDisk.length : 0);
        continue;
      }
      const intop = /^IntOp\s+\$(\w+)\s+(\S+)\s+([+&-])\s+(\S+)$/.exec(line);
      if (intop) {
        const a = Number(expand(intop[2]!));
        const b = Number(expand(intop[4]!));
        world.vars[intop[1]!] = String(
          intop[3] === "+"
            ? a + b
            : intop[3] === "&"
              ? Number(BigInt.asUintN(32, BigInt(a)) & BigInt(b))
              : a - b,
        );
        continue;
      }
      // GetFileAttributesW(path) answers for the name itself and never follows it: a junction reads 0x410 (reparse point and
      // folder), a folder reached through a junction above it 16, a path that is not there -1. "." and ".." are resolved by
      // spelling first, as Windows does.
      const attrs = /^System::Call\s+'Kernel32::GetFileAttributesW\(w "(.*)"\)i \.(\w+)'$/.exec(
        line,
      );
      if (attrs) {
        const spelled = (fullPath(arg(`"${attrs[1]!}"`)) ?? "").replace(/^(.{3,}?)\\$/, "$1");
        const link = Object.keys(world.junctions ?? {}).some(
          (from) => from.toLowerCase() === spelled.toLowerCase(),
        );
        world.vars[attrs[2]!] = link ? "1040" : realFolder(world, spelled) !== null ? "16" : "-1";
        continue;
      }
      if (line.startsWith("nsExec::ExecToLog")) {
        // What the helper process really receives: NSIS turns $$ into $ and $\' into a plain apostrophe.
        world.ran.push(expand(line).replace(/\$\$/g, "$").replace(/\$\\'/g, "'"));
        // The helper's exit code: 0 unless the test gives another (4 is "the destination is on another drive").
        pushed.push(world.vars["__exit"] ?? "0");
        // The helper reads its two folders from its environment, as the shipped command does.
        const from = world.env["FRIDAY_UN_FROM"] ?? "";
        const to = world.env["FRIDAY_UN_TO"] ?? "";
        if (!from || !to) continue;
        if (world.helper === "full") relocate(world, from, to);
        if (world.helper === "partial") relocate(world, from, to, world.locked);
        continue;
      }
      const strlen = /^StrLen\s+\$(\w+)\s+(.+)$/.exec(line);
      if (strlen) {
        world.vars[strlen[1]!] = String(arg(strlen[2]!).length);
        continue;
      }
      // StrCpy dest source [maxlen] [startoffset], as NSIS reads it.
      const strcpy = /^StrCpy\s+\$(\w+)\s+(".*?")(?:\s+(\$?\w+))?(?:\s+(\$?\w+))?$/.exec(line);
      if (strcpy) {
        const source = arg(strcpy[2]!);
        const start = strcpy[4] === undefined ? 0 : Number(expand(strcpy[4]));
        const length = strcpy[3] === undefined ? undefined : Number(expand(strcpy[3]));
        world.vars[strcpy[1]!] =
          length === undefined ? source.slice(start) : source.slice(start, start + length);
        continue;
      }
      const delReg = /^DeleteRegValue\s+\w+\s+"(.+?)"\s+"(.+?)"$/.exec(line);
      if (delReg) {
        delete world.reg[`${delReg[1]}\\${delReg[2]}`];
        continue;
      }
      const writeReg = /^WriteRegStr\s+\w+\s+"(.+?)"\s+"(.+?)"\s+(".*?")$/.exec(line);
      if (writeReg) {
        world.reg[`${writeReg[1]}\\${writeReg[2]}`] = arg(writeReg[3]!);
        if (writeReg[2] === "DataMoveNote") world.onNote?.(world);
        continue;
      }
      throw new Error(`unsupported NSIS instruction in the move guard: ${line}`);
    }
  };
  run(text ?? guardRegion());
}

const INSTDIR = "D:\\Apps\\FRIDAY\\App";
const DATA = `${INSTDIR}\\data-root`;
const POINTER = "Software\\FRIDAY\\WorkspacePath";

function world(over: Partial<World> = {}): World {
  const tree = new Set<string>([
    INSTDIR,
    `${INSTDIR}\\FRIDAY.exe`,
    DATA,
    `${DATA}\\memory`,
    `${DATA}\\memory\\notes.db`,
    `${DATA}\\database`,
    `${DATA}\\database\\friday.db`,
    "C:\\Users\\owner",
  ]);
  return {
    tree,
    vars: { INSTDIR, FridayUnRoot: DATA, FridayUnMode: "keep", PROFILE: "C:\\Users\\owner" },
    reg: { [POINTER]: DATA },
    boxes: [],
    ran: [],
    env: {},
    renameFails: false,
    helper: "full",
    locked: `${DATA}\\database\\friday.db`,
    ...over,
  };
}

describe("keep-mode uninstall with the data folder inside the program folder", () => {
  it("moves the data out by rename and re-points the pointer", () => {
    const w = world();
    runGuard(w);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY\\memory\\notes.db")).toBe(true);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY")).toBe(true);
    expect(w.tree.has(`${DATA}`)).toBe(false);
    expect(w.reg[POINTER]).toBe("C:\\Users\\owner\\FRIDAY");
    expect(w.boxes).toEqual([]);
    expect(w.ran).toEqual([]);
  });

  it("falls back to the move helper when the rename fails, and still succeeds when it moves everything", () => {
    const w = world({ renameFails: true, helper: "full" });
    runGuard(w);
    expect(w.ran).toHaveLength(1);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY\\database\\friday.db")).toBe(true);
    expect(under(w.tree, DATA)).toEqual([]);
    expect(w.reg[POINTER]).toBe("C:\\Users\\owner\\FRIDAY");
  });

  it("stops the uninstall, with a message, when the helper moves nothing", () => {
    const w = world({ renameFails: true, helper: "none" });
    expect(() => runGuard(w)).toThrow(UninstallAborted);
    expect(w.boxes).toHaveLength(1);
    expect(w.boxes[0]).toContain(DATA);
    // Nothing moved, nothing removed, and the pointer still names the folder that holds the data.
    expect(under(w.tree, DATA)).toHaveLength(5);
    expect(w.reg[POINTER]).toBe(DATA);
  });

  it("stops the uninstall when the helper moved only part of the data", () => {
    const w = world({ renameFails: true, helper: "partial" });
    expect(() => runGuard(w)).toThrow(UninstallAborted);
    expect(w.boxes).toHaveLength(1);
    // The locked file is still beside the program, so the pointer must not move to a half copy.
    expect(w.tree.has(w.locked)).toBe(true);
    expect(w.reg[POINTER]).toBe(DATA);
  });

  it("does nothing when the data folder is not inside the program folder", () => {
    const outside = "C:\\Users\\owner\\FRIDAY-data";
    const w = world({ reg: { [POINTER]: outside } });
    w.vars["FridayUnRoot"] = outside;
    w.tree.add(outside);
    w.tree.add(`${outside}\\memory`);
    runGuard(w);
    expect(w.tree.has(`${outside}\\memory`)).toBe(true);
    expect(w.reg[POINTER]).toBe(outside);
    expect(w.boxes).toEqual([]);
  });

  it("stops with a message that also names where the part that was already moved went", () => {
    const w = world({ renameFails: true, helper: "partial" });
    expect(() => runGuard(w)).toThrow(UninstallAborted);
    expect(w.boxes[0]).toContain(DATA);
    expect(w.boxes[0]).toContain("C:\\Users\\owner\\FRIDAY");
    // The log line names it too, and the stop branch still only reports and stops.
    expect(guardRegion()).toMatch(
      /DetailPrint "[^"\n]*\$4[^"\n]*"\n\s*MessageBox MB_OK\|MB_ICONSTOP/,
    );
  });

  it("does not take a sibling folder whose name starts with the program folder's name for a folder inside it", () => {
    const sibling = "D:\\Apps\\FRIDAY\\App-data";
    const w = world({ reg: { [POINTER]: sibling }, renameFails: true, helper: "full" });
    w.vars["FridayUnRoot"] = sibling;
    w.tree.add(sibling);
    w.tree.add(`${sibling}\\memory`);
    runGuard(w);
    expect(w.tree.has(`${sibling}\\memory`)).toBe(true);
    expect(w.reg[POINTER]).toBe(sibling);
    expect(w.ran).toEqual([]);
    expect(w.boxes).toEqual([]);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY")).toBe(false);
  });

  it("still takes a folder inside the program folder, however deep, and the program folder itself", () => {
    const deep = `${INSTDIR}\\a\\b`;
    const w = world();
    w.vars["FridayUnRoot"] = deep;
    w.tree.add(`${INSTDIR}\\a`);
    w.tree.add(deep);
    w.tree.add(`${deep}\\memory`);
    runGuard(w);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY\\memory")).toBe(true);
    const same = world();
    same.vars["FridayUnRoot"] = INSTDIR;
    runGuard(same);
    expect(same.reg[POINTER]).toBe("C:\\Users\\owner\\FRIDAY");
  });

  it("passes the two folders to the move helper in its environment, never inside its command line", () => {
    const w = world({ renameFails: true, helper: "full" });
    runGuard(w);
    expect(w.env["FRIDAY_UN_FROM"]).toBe(DATA);
    expect(w.env["FRIDAY_UN_TO"]).toBe("C:\\Users\\owner\\FRIDAY");
    expect(w.ran).toHaveLength(1);
    expect(w.ran[0]).toContain("$env:FRIDAY_UN_FROM");
    expect(w.ran[0]).toContain("$env:FRIDAY_UN_TO");
    expect(w.ran[0]).not.toContain(DATA);
    expect(w.ran[0]).not.toMatch(/-(LiteralPath|Destination) '/);
    expect(under(w.tree, DATA)).toEqual([]);
  });

  it("moves a folder whose name, or whose owner's profile name, holds an apostrophe, without injection", () => {
    const quoted = `${INSTDIR}\\O'Brien'; Remove-Item C:\\ -Recurse; '`;
    const w = world({ renameFails: true, helper: "full" });
    w.vars["FridayUnRoot"] = quoted;
    w.vars["PROFILE"] = "C:\\Users\\O'Neil";
    w.tree.add(quoted);
    w.tree.add(`${quoted}\\memory`);
    w.tree.add("C:\\Users\\O'Neil");
    runGuard(w);
    // No part of either path is in the command text, so no apostrophe in a name can end a quote.
    expect(w.ran[0]).not.toContain("O'");
    expect(w.ran[0]).not.toContain("Remove-Item");
    expect(w.env["FRIDAY_UN_FROM"]).toBe(quoted);
    expect(w.env["FRIDAY_UN_TO"]).toBe("C:\\Users\\O'Neil\\FRIDAY");
    expect(w.tree.has("C:\\Users\\O'Neil\\FRIDAY\\memory")).toBe(true);
  });
});

describe("the inside-the-program-folder test normalises both sides first", () => {
  const OUT = "C:\\Users\\owner\\FRIDAY";
  const movedOut = (w: World) => w.tree.has(`${OUT}\\memory\\notes.db`);

  it("takes forward slashes, doubled and trailing separators, and dot segments for what they are", () => {
    for (const spelled of [
      "D:/Apps/FRIDAY/App/data-root",
      "D:\\Apps\\FRIDAY\\App\\\\data-root\\",
      "D:\\Apps\\FRIDAY\\App\\data-root\\.",
      "D:\\Apps\\FRIDAY\\data\\..\\App\\data-root",
      "d:\\apps\\friday\\app\\DATA-ROOT",
    ]) {
      const w = world({ reg: { [POINTER]: spelled } });
      w.vars["FridayUnRoot"] = spelled;
      runGuard(w);
      expect(movedOut(w), spelled).toBe(true);
      expect(under(w.tree, DATA), spelled).toEqual([]);
      expect(w.reg[POINTER], spelled).toBe(OUT);
    }
  });

  it("takes the program folder itself, spelled with a trailing separator or a dot segment, as inside", () => {
    for (const spelled of [`${INSTDIR}\\`, `${INSTDIR}\\.`, "D:/Apps/FRIDAY/App/"]) {
      const w = world();
      w.vars["FridayUnRoot"] = spelled;
      runGuard(w);
      expect(w.reg[POINTER], spelled).toBe(OUT);
      expect(under(w.tree, INSTDIR), spelled).toEqual([]);
    }
  });

  it("does not take a path that only looks like it is inside, once the dot segments are resolved", () => {
    const outside = "D:\\Apps\\FRIDAY\\data";
    for (const spelled of [`${INSTDIR}\\..\\data`, "D:/Apps/FRIDAY/App/../data/"]) {
      const w = world({ reg: { [POINTER]: spelled } });
      w.vars["FridayUnRoot"] = spelled;
      w.tree.add(outside);
      w.tree.add(`${outside}\\memory`);
      runGuard(w);
      expect(w.tree.has(`${outside}\\memory`), spelled).toBe(true);
      expect(w.reg[POINTER], spelled).toBe(spelled);
      expect(w.boxes, spelled).toEqual([]);
    }
  });

  it("resolves an 8.3 short name to its long spelling before comparing", () => {
    const short = "D:\\APPS\\FRIDAY~1\\APP\\DATA-RO~1";
    const w = world({
      reg: { [POINTER]: short },
      short: { "friday~1": "FRIDAY", "data-ro~1": "data-root" },
    });
    w.vars["FridayUnRoot"] = short;
    runGuard(w);
    expect(movedOut(w)).toBe(true);
    expect(w.reg[POINTER]).toBe(OUT);
  });

  it("takes a path it cannot normalise as inside and moves it out, never leaving it to the program folder's removal", () => {
    const odd = "D:\\Elsewhere\\FRIDAY";
    const w = world({ reg: { [POINTER]: odd }, unnormalisable: [odd] });
    w.vars["FridayUnRoot"] = odd;
    w.tree.add(odd);
    w.tree.add(`${odd}\\memory`);
    w.tree.add(`${odd}\\memory\\notes.db`);
    runGuard(w);
    expect(movedOut(w)).toBe(true);
    expect(under(w.tree, odd)).toEqual([]);
    // The same for a program folder that cannot be normalised: the data is moved, not trusted to be elsewhere.
    const p = world({ unnormalisable: [INSTDIR] });
    runGuard(p);
    expect(under(p.tree, DATA)).toEqual([]);
    expect(p.reg[POINTER]).toBe(OUT);
  });

  it("is shipped as one function that asks Windows for the full and the long path and treats a failure as unknown", () => {
    const fn = shippedBody("Function", "un.FridayNormalizePath");
    expect(fn).toContain("Kernel32::GetFullPathNameW");
    expect(fn).toContain("Kernel32::GetLongPathNameW");
    expect(fn).toMatch(/\$R2 == 0[\s\S]*?StrCpy \$FridayUnPath ""/);
    // Both folders go through it before they are compared.
    const region = guardRegion();
    expect([...region.matchAll(/Call un\.FridayNormalizePath/g)]).toHaveLength(2);
    expect(region.indexOf("Call un.FridayNormalizePath")).toBeLessThan(region.indexOf("Rename "));
  });
});

describe("the preserved data folder never reuses a name that is taken", () => {
  const PROFILE = "C:\\Users\\owner";
  const taken = (w: World, ...names: string[]) => {
    for (const name of names) {
      w.tree.add(`${PROFILE}\\${name}`);
      w.tree.add(`${PROFILE}\\${name}\\keep.txt`);
    }
  };

  it("uses FRIDAY-preserved when FRIDAY exists, and leaves the existing folder alone", () => {
    const w = world();
    taken(w, "FRIDAY");
    runGuard(w);
    expect(w.tree.has(`${PROFILE}\\FRIDAY-preserved\\memory\\notes.db`)).toBe(true);
    expect(w.tree.has(`${PROFILE}\\FRIDAY\\keep.txt`)).toBe(true);
    expect(w.tree.has(`${PROFILE}\\FRIDAY\\memory`)).toBe(false);
    expect(w.reg[POINTER]).toBe(`${PROFILE}\\FRIDAY-preserved`);
  });

  it("counts up to a free FRIDAY-preserved-<n> and points the pointer at the folder that really holds the data", () => {
    const w = world();
    taken(w, "FRIDAY", "FRIDAY-preserved", "FRIDAY-preserved-2");
    runGuard(w);
    expect(w.tree.has(`${PROFILE}\\FRIDAY-preserved-3\\memory\\notes.db`)).toBe(true);
    expect(w.reg[POINTER]).toBe(`${PROFILE}\\FRIDAY-preserved-3`);
    // Nothing was merged into, or moved under, an older folder.
    for (const old of ["FRIDAY", "FRIDAY-preserved", "FRIDAY-preserved-2"]) {
      expect(under(w.tree, `${PROFILE}\\${old}`), old).toEqual([
        `${PROFILE}\\${old}`,
        `${PROFILE}\\${old}\\keep.txt`,
      ]);
    }
  });

  it("hands the move helper a destination that does not exist yet, so it renames instead of moving inside a folder", () => {
    const w = world({ renameFails: true, helper: "full" });
    taken(w, "FRIDAY", "FRIDAY-preserved");
    runGuard(w);
    expect(w.env["FRIDAY_UN_TO"]).toBe(`${PROFILE}\\FRIDAY-preserved-2`);
    expect(w.tree.has(`${PROFILE}\\FRIDAY-preserved-2\\memory\\notes.db`)).toBe(true);
    expect(w.reg[POINTER]).toBe(`${PROFILE}\\FRIDAY-preserved-2`);
  });

  it("stops and says where the data is when every name up to FRIDAY-preserved-9 is taken", () => {
    const w = world();
    taken(w, "FRIDAY", "FRIDAY-preserved");
    for (let n = 2; n <= 9; n += 1) taken(w, `FRIDAY-preserved-${n}`);
    expect(() => runGuard(w)).toThrow(UninstallAborted);
    expect(w.boxes).toHaveLength(1);
    expect(w.boxes[0]).toContain(DATA);
    expect(under(w.tree, DATA)).toHaveLength(5);
    expect(w.reg[POINTER]).toBe(DATA);
  });

  it("records where the data is when it stops, so a silent update that is stopped still says it", () => {
    for (const helper of ["none", "partial"] as const) {
      const w = world({ renameFails: true, helper });
      expect(() => runGuard(w)).toThrow(UninstallAborted);
      const note = w.reg["Software\\FRIDAY\\DataMoveNote"] ?? "";
      expect(note, helper).toContain(DATA);
      expect(note, helper).toContain(`${PROFILE}\\FRIDAY`);
    }
  });

  it("removes the note again once the data is proven moved", () => {
    for (const renameFails of [false, true]) {
      const w = world({ renameFails, helper: "full" });
      runGuard(w);
      expect(w.reg["Software\\FRIDAY\\DataMoveNote"], String(renameFails)).toBeUndefined();
      expect(w.reg[POINTER]).toBe(`${PROFILE}\\FRIDAY`);
    }
  });
});

/** Runs shipped NSIS text (a call to one function) in the same simulated world as the guard region. */
function runShipped(w: World, text: string): void {
  runGuard(w, text);
}

function normalise(w: World, input: string): string {
  w.vars["FridayUnPath"] = input;
  runShipped(w, "Call un.FridayNormalizePath");
  return w.vars["FridayUnPath"] ?? "";
}

describe("the path normaliser follows junctions and drops NT prefixes", () => {
  it("drops the NT prefix of a drive path and of a network path, in any case, before it resolves dot segments", () => {
    const w = world();
    expect(normalise(w, "\\\\?\\D:\\Apps\\FRIDAY")).toBe("D:\\Apps\\FRIDAY");
    expect(normalise(w, "\\\\?\\D:\\.")).toBe("D:\\");
    expect(normalise(w, "\\\\?\\D:\\Apps\\..\\Apps\\FRIDAY\\")).toBe("D:\\Apps\\FRIDAY");
    expect(normalise(w, "\\\\?\\UNC\\host\\share\\FRIDAY\\")).toBe("\\\\host\\share\\FRIDAY");
    expect(normalise(w, "\\\\?\\unc\\host\\share\\FRIDAY")).toBe("\\\\host\\share\\FRIDAY");
  });

  it("answers with the real folder when the spelling goes through a junction, for the folder and for a parent", () => {
    const w = world({ junctions: { "d:\\elsewhere\\friday": DATA } });
    expect(normalise(w, "D:\\Elsewhere\\FRIDAY")).toBe(DATA);
    expect(normalise(w, "d:/elsewhere/friday/memory/")).toBe(`${DATA}\\memory`);
    // The prefix Windows puts on the real path is not left in the answer.
    expect(normalise(w, "D:\\Elsewhere\\FRIDAY").startsWith("\\\\?\\")).toBe(false);
  });

  it("falls back to the spelling-only answer when the folder does not exist", () => {
    const w = world();
    expect(normalise(w, "D:\\Nowhere\\a\\..\\b")).toBe("D:\\Nowhere\\b");
    expect(normalise(w, "D:/Nowhere/b/")).toBe("D:\\Nowhere\\b");
  });

  it("still answers empty for a path Windows cannot normalise", () => {
    const w = world({ unnormalisable: ["D:\\Odd"] });
    expect(normalise(w, "D:\\Odd")).toBe("");
  });

  it("leaves the scratch registers of its caller alone (Push and Pop), and the stack balanced", () => {
    const w = world({ junctions: { "d:\\elsewhere\\friday": DATA } });
    for (const name of ["R0", "R1", "R2", "R3"]) w.vars[name] = `keep-${name}`;
    normalise(w, "\\\\?\\UNC\\host\\share\\x");
    normalise(w, "D:\\Elsewhere\\FRIDAY");
    normalise(w, "D:\\Nowhere");
    for (const name of ["R0", "R1", "R2", "R3"]) expect(w.vars[name], name).toBe(`keep-${name}`);
    const fn = shippedBody("Function", "un.FridayNormalizePath");
    const pushes = [...fn.matchAll(/^\s*Push \$(R\d)$/gm)].map((m) => m[1]);
    const pops = [...fn.matchAll(/^\s*Pop \$(R\d)$/gm)].map((m) => m[1]);
    expect(pushes).toEqual(["R0", "R1", "R2", "R3"]);
    expect(pops).toEqual(["R3", "R2", "R1", "R0"]);
  });

  it("is shipped with the junction-following calls, in the order open, ask, close, and with the backup-semantics flag", () => {
    const fn = shippedBody("Function", "un.FridayNormalizePath");
    const open = fn.indexOf("Kernel32::CreateFileW");
    const ask = fn.indexOf("Kernel32::GetFinalPathNameByHandleW");
    const close = fn.indexOf("Kernel32::CloseHandle");
    expect(open).toBeGreaterThan(fn.indexOf("Kernel32::GetFullPathNameW"));
    expect(ask).toBeGreaterThan(open);
    expect(close).toBeGreaterThan(ask);
    // FILE_FLAG_BACKUP_SEMANTICS (0x02000000) is what lets CreateFileW open a folder.
    expect(fn).toMatch(/Kernel32::CreateFileW\([^)]*i 33554432[^)]*\)/);
    // A failed open (-1, 0) never reaches the answer: the spelling-only result stays.
    expect(fn).toMatch(/\$R2 != "?-1"?/);
    const strip = shippedBody("Function", "un.FridayStripNtPrefix");
    expect(strip).toContain('"\\\\?\\UNC\\"');
    expect(strip).toContain('"\\\\?\\"');
    expect([...fn.matchAll(/Call un\.FridayStripNtPrefix/g)].length).toBeGreaterThanOrEqual(2);
  });

  it("makes a keep-uninstall move the data when the pointer reaches the program folder through a junction", () => {
    // The root is spelled outside the program folder, but the folder is the one inside it.
    const w = world({ junctions: { "d:\\elsewhere\\friday": DATA } });
    w.vars["FridayUnRoot"] = "D:\\Elsewhere\\FRIDAY";
    w.reg[POINTER] = "D:\\Elsewhere\\FRIDAY";
    runGuard(w);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY\\memory\\notes.db")).toBe(true);
    expect(under(w.tree, DATA)).toEqual([]);
    expect(w.reg[POINTER]).toBe("C:\\Users\\owner\\FRIDAY");
  });

  it("makes a keep-uninstall move the data when the program folder itself is spelled through a junction", () => {
    // INSTDIR is spelled under C:, but "Programs" is a junction to D:\Real; the pointer names the real folder.
    const via = "C:\\Users\\owner\\AppData\\Local\\Programs\\FRIDAY\\App";
    const real = "D:\\Real\\FRIDAY\\App";
    const w = world({
      junctions: { "c:\\users\\owner\\appdata\\local\\programs": "D:\\Real" },
    });
    for (const p of [real, `${real}\\data-root`, `${real}\\data-root\\memory`]) w.tree.add(p);
    w.tree.add(`${real}\\data-root\\memory\\notes.db`);
    w.vars["INSTDIR"] = via;
    w.vars["FridayUnRoot"] = `${real}\\data-root`;
    w.reg[POINTER] = `${real}\\data-root`;
    runGuard(w);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY\\memory\\notes.db")).toBe(true);
    expect(under(w.tree, `${real}\\data-root`)).toEqual([]);
  });
});

describe("the root guard refuses a drive, a system folder and a folder above the program's parent, in both modes", () => {
  const drive = (w: World) => {
    w.vars["WINDIR"] = "C:\\Windows";
    w.vars["PROGRAMFILES"] = "C:\\Program Files (x86)";
    w.vars["PROGRAMFILES64"] = "C:\\Program Files";
    for (const p of ["D:\\Apps", "D:\\Apps\\FRIDAY", "C:\\Windows", "C:\\Program Files"])
      w.tree.add(p);
    return w;
  };
  // A folder Setup made is named by the OwnedRoot mark; the ownership tests below turn it off.
  const canonical = (root: string) => (fullPath(root) ?? root).replace(/\\$/, "");
  const guarded = (
    root: string,
    mode: "keep" | "delete",
    over: Partial<World> = {},
    marked = true,
  ): World => {
    const w = drive(world(over));
    if (marked) {
      w.reg["Software\\FRIDAY\\OwnedRoot"] = canonical(root);
      w.reg[POINTER] = canonical(root);
    }
    w.vars["FridayUnRoot"] = root;
    w.vars["FridayUnMode"] = mode;
    runShipped(w, "Call un.FridayRefuseUnsafeRoot");
    return w;
  };
  const guard = (
    root: string,
    mode: "keep" | "delete",
    over: Partial<World> = {},
    marked = true,
  ): string => guarded(root, mode, over, marked).vars["FridayUnRoot"] ?? "";

  const refused = [
    "D:\\",
    "D:\\\\",
    "D:\\.",
    "D:/",
    "D:",
    "\\\\?\\D:\\",
    "D:\\Apps\\..",
    "C:\\Users\\owner",
    "C:\\Users\\owner\\",
    "c:\\users\\OWNER",
    "C:\\Windows",
    "C:\\Program Files",
    "C:\\Program Files (x86)",
    "D:\\Apps",
    "D:\\Apps\\FRIDAY\\..",
  ];
  it.each(["keep", "delete"] as const)("clears every unsafe spelling in %s mode", (mode) => {
    for (const root of refused) expect(guard(root, mode), `${mode} ${root}`).toBe("");
  });

  it("clears a junction that really is the profile, a drive, or a folder above the program's parent", () => {
    const over = {
      junctions: {
        "d:\\link": "C:\\Users\\owner",
        "e:\\alias": "D:\\Apps",
        "e:\\sys": "C:\\Windows",
      },
    };
    for (const mode of ["keep", "delete"] as const)
      for (const root of ["D:\\Link", "E:\\Alias", "E:\\Sys\\"])
        expect(guard(root, mode, over), `${mode} ${root}`).toBe("");
  });

  it("keeps an ordinary root: the program's parent, the program folder, a folder inside it, an unrelated folder", () => {
    const fine = [
      "D:\\Apps\\FRIDAY",
      "D:\\Apps\\FRIDAY\\",
      "D:/Apps/FRIDAY",
      INSTDIR,
      DATA,
      "E:\\FRIDAY-data",
      "D:\\Apps\\FRIDAY-data",
      "D:\\Apps\\FRI",
      "C:\\Users\\owner\\FRIDAY",
      "C:\\Users\\owner\\Documents\\FRIDAY",
    ];
    // What stays is the folder as Windows spells it, so a quoted argument built from it never ends in a backslash.
    for (const mode of ["keep", "delete"] as const)
      for (const root of fine) expect(guard(root, mode), `${mode} ${root}`).toBe(canonical(root));
    expect(guard("D:\\Apps\\FRIDAY\\", "delete")).toBe("D:\\Apps\\FRIDAY");
    expect(guard("D:/Apps/FRIDAY", "keep")).toBe("D:\\Apps\\FRIDAY");
  });

  it("refuses the shell folders and the folder that holds the profile in both modes, even with a FRIDAY marker inside", () => {
    const shell = {
      DOCUMENTS: "C:\\Users\\owner\\Documents",
      DESKTOP: "C:\\Users\\owner\\Desktop",
      APPDATA: "C:\\Users\\owner\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\owner\\AppData\\Local",
    };
    // The user folders a person most often drops a project into, and the two shared ones.
    const more = [
      "C:\\Users\\owner\\Downloads",
      "C:\\Users\\owner\\Pictures",
      "C:\\Users\\owner\\Music",
      "C:\\Users\\owner\\Videos",
      "C:\\Users\\owner\\OneDrive",
      "C:\\ProgramData",
      "C:\\Users\\Public",
    ];
    const stale = [
      "C:\\Users",
      "C:\\Users\\",
      "C:\\Users\\owner\\..",
      ...Object.values(shell),
      ...more,
      "c:\\users\\OWNER\\documents\\",
      "c:\\users\\owner\\DOWNLOADS\\",
    ];
    for (const mode of ["keep", "delete"] as const)
      for (const root of stale) {
        const w = drive(world());
        for (const p of [...Object.values(shell), ...more]) w.tree.add(p);
        w.tree.add("C:\\Users");
        Object.assign(w.vars, shell);
        w.vars["ENV_ProgramData"] = "C:\\ProgramData";
        w.vars["ENV_PUBLIC"] = "C:\\Users\\Public";
        // Even a folder that carries the mark is refused: the mark proves who made it, not that it is safe to erase.
        w.reg["Software\\FRIDAY\\OwnedRoot"] = canonical(root);
        w.tree.add(`${root}\\workspace.json`);
        w.vars["FridayUnRoot"] = root;
        w.vars["FridayUnMode"] = mode;
        runShipped(w, "Call un.FridayRefuseUnsafeRoot");
        expect(w.vars["FridayUnRoot"], `${mode} ${root}`).toBe("");
      }
  });

  it("compares the shell folders after normalising, so a junction that is the profile still matches", () => {
    const over = {
      junctions: { "e:\\mydocs": "C:\\Users\\owner\\Documents", "e:\\me": "C:\\Users\\owner" },
    };
    for (const mode of ["keep", "delete"] as const)
      for (const root of ["E:\\MyDocs", "E:\\Me"]) {
        const w = drive(world(over));
        w.tree.add("C:\\Users\\owner\\Documents");
        w.tree.add("E:\\MyDocs");
        w.tree.add("E:\\Me");
        w.vars["DOCUMENTS"] = "C:\\Users\\owner\\Documents";
        w.vars["FridayUnRoot"] = root;
        w.vars["FridayUnMode"] = mode;
        runShipped(w, "Call un.FridayRefuseUnsafeRoot");
        expect(w.vars["FridayUnRoot"], `${mode} ${root}`).toBe("");
      }
  });

  it("delete mode erases a whole folder only when OwnedRoot, the mark Setup writes, names it; any other folder is kept", () => {
    const stranger = ["E:\\Stuff", "C:\\Users\\owner\\Projects", "D:\\Apps\\Other"];
    for (const root of stranger) {
      // Not refused (customUnInstall removes FRIDAY's own data folders from it), and not owned: never RMDir /r.
      const w = guarded(root, "delete", {}, false);
      expect(w.vars["FridayUnRoot"], `delete ${root}`).toBe(root);
      expect(w.vars["FridayUnOwned"], `delete ${root}`).toBe("0");
      expect(w.vars["FridayUnRefused"] ?? "0", `delete ${root}`).toBe("0");
      // Keep mode never deletes the folder, so the move guard still handles it as before.
      expect(guard(root, "keep", {}, false), `keep ${root}`).toBe(root);
      // The mark and the pointer naming a folder are not enough: it must also be the folder THIS program folder is in. The app
      // and the CMD script rewrite WorkspacePath without touching OwnedRoot.
      expect(guarded(root, "delete", {}, true).vars["FridayUnOwned"], `marked ${root}`).toBe("0");
    }
    // The program folder's parent is not a mark: Downloads or a project adopted as the root has it after the first run.
    for (const root of ["D:\\Apps\\FRIDAY", "D:/Apps/FRIDAY/", "D:\\Apps\\FRIDAY\\App\\.."]) {
      const w = guarded(root, "delete", {}, false);
      expect(w.vars["FridayUnOwned"], root).toBe("0");
      expect(w.vars["FridayUnRoot"], root).toBe("D:\\Apps\\FRIDAY");
      expect(guarded(root, "delete", {}, true).vars["FridayUnOwned"], `marked ${root}`).toBe("1");
    }
    // Neither the database file, nor workspace.json or friday.json next to a data folder, nor a bare data folder marks
    // a folder: after the first run any adopted folder has them.
    const shapes: string[][] = [
      ["database\\friday.sqlite3"],
      ["database\\friday.db"],
      ...["workspace.json", "friday.json"].flatMap((file) =>
        ["database", "memory", "models", "config"].map((folder) => [file, folder]),
      ),
      ["database", "memory", "config"],
    ];
    for (const shape of shapes) {
      const w = drive(world());
      w.tree.add("E:\\Stuff");
      for (const part of shape) w.tree.add(`E:\\Stuff\\${part}`);
      w.vars["FridayUnRoot"] = "E:\\Stuff";
      w.vars["FridayUnMode"] = "delete";
      runShipped(w, "Call un.FridayRefuseUnsafeRoot");
      expect(w.vars["FridayUnRoot"], shape.join(" + ")).toBe("E:\\Stuff");
      expect(w.vars["FridayUnOwned"], shape.join(" + ")).toBe("0");
    }
  });

  it("proves an adopted folder by the registry, not by its content: Setup's own record, the pointer and the parent of App are one plain folder", () => {
    const ROOT = "D:\\Apps\\FRIDAY";
    const adopted = (reg: Record<string, string>, over: Partial<World> = {}, confirmed = false) => {
      const w = drive(world(over));
      w.tree.add(`${ROOT}\\App`);
      w.tree.add(`${ROOT}\\App\\FRIDAY.exe`);
      w.tree.add(`${ROOT}\\scripts`);
      w.vars["INSTDIR"] = `${ROOT}\\App`;
      for (const [key, value] of Object.entries(reg)) w.reg[`Software\\FRIDAY\\${key}`] = value;
      w.vars["FridayUnRoot"] = ROOT;
      w.vars["FridayUnMode"] = "delete";
      if (confirmed) w.vars["FridayUnConfirmRoot"] = "1";
      runShipped(w, "Call un.FridayRefuseUnsafeRoot");
      return w;
    };
    const record = { WorkspacePath: ROOT, AdoptedRoot: ROOT, AdoptedPreexisting: "," };
    // Adopted, unmarked, full of setup and build output: PROVEN, but not owned until the owner confirms the whole folder.
    const asked = adopted(record);
    expect(asked.vars["FridayUnProven"]).toBe("1");
    expect(asked.vars["FridayUnOwned"]).toBe("0");
    expect(asked.vars["FridayUnRoot"]).toBe(ROOT);
    // The explicit confirmation (the page's YES, or /DELETEROOT after the in-app question) lifts it to owned for this uninstall.
    const confirmed = adopted(record, {}, true);
    expect(confirmed.vars["FridayUnProven"]).toBe("1");
    expect(confirmed.vars["FridayUnOwned"]).toBe("1");
    // The confirmation lifts nothing that is not proven.
    for (const reg of [
      { WorkspacePath: ROOT }, // no record by Setup
      { WorkspacePath: "D:\\Other", AdoptedRoot: ROOT }, // the pointer names another folder
      { WorkspacePath: ROOT, AdoptedRoot: "D:\\Other" }, // Setup adopted another folder
    ]) {
      const w = adopted(reg, {}, true);
      expect(w.vars["FridayUnProven"], JSON.stringify(reg)).toBe("0");
      expect(w.vars["FridayUnOwned"], JSON.stringify(reg)).toBe("0");
    }
    // Keep mode never reads the confirmation, and a program folder that is not FRIDAY's proves nothing.
    const noProgram = drive(world());
    noProgram.tree.add(`${ROOT}\\App`);
    noProgram.vars["INSTDIR"] = `${ROOT}\\App`;
    noProgram.tree.delete(`${INSTDIR}\\FRIDAY.exe`);
    for (const [key, value] of Object.entries(record))
      noProgram.reg[`Software\\FRIDAY\\${key}`] = value;
    noProgram.vars["FridayUnRoot"] = ROOT;
    noProgram.vars["FridayUnMode"] = "delete";
    noProgram.vars["FridayUnConfirmRoot"] = "1";
    runShipped(noProgram, "Call un.FridayRefuseUnsafeRoot");
    expect(noProgram.vars["FridayUnProven"]).toBe("0");
    // A link anywhere on the pointer, the folder as written or the parent of App: never proven, never deleted through.
    const linked = adopted(record, { junctions: { "d:\\apps\\friday": "D:\\Work" } }, true);
    expect(linked.vars["FridayUnOwned"]).toBe("0");
    // A drive, a profile or a Windows folder is refused whatever the record says.
    for (const bad of ["D:\\", "C:\\Users\\owner", "C:\\Windows"]) {
      const w = drive(world());
      w.tree.add(`${bad}\\App`);
      w.vars["INSTDIR"] = `${bad}\\App`;
      w.reg["Software\\FRIDAY\\AdoptedRoot"] = bad;
      w.reg[POINTER] = bad;
      w.vars["FridayUnRoot"] = bad;
      w.vars["FridayUnMode"] = "delete";
      w.vars["FridayUnConfirmRoot"] = "1";
      runShipped(w, "Call un.FridayRefuseUnsafeRoot");
      expect(w.vars["FridayUnOwned"], bad).toBe("0");
      expect(w.vars["FridayUnProven"], bad).toBe("0");
      expect(w.vars["FridayUnRoot"], bad).toBe("");
    }
  });

  it("never owns a folder reached through a junction or a symbolic link, however well its spellings agree", () => {
    // The owner's project D:\Work is reached as E:\Link; the program folder, the mark and the pointer all name E:\Link. After
    // the junctions are followed all four read D:\Work, so the whole-folder delete would erase the project.
    const linked = (over: Record<string, string>, junctions: Record<string, string>) => {
      const w = drive(world({ junctions }));
      for (const p of ["D:\\Work", "D:\\Work\\App", "D:\\Work\\App\\FRIDAY.exe", "D:\\Work\\src"])
        w.tree.add(p);
      w.vars["INSTDIR"] = over["INSTDIR"] ?? "E:\\Link\\App";
      w.reg["Software\\FRIDAY\\OwnedRoot"] = over["OwnedRoot"] ?? "E:\\Link";
      w.reg[POINTER] = over["WorkspacePath"] ?? "E:\\Link";
      w.vars["FridayUnRoot"] = over["FridayUnRoot"] ?? "E:\\Link";
      w.vars["FridayUnMode"] = "delete";
      runShipped(w, "Call un.FridayRefuseUnsafeRoot");
      return w;
    };
    const link = { "e:\\link": "D:\\Work" };
    // Every spelling through the link, or only one of the four through it: never owned, never refused (the named folders
    // may still go), and the folder that would be deleted is the real one.
    for (const over of [
      {},
      { INSTDIR: "D:\\Work\\App", OwnedRoot: "D:\\Work", WorkspacePath: "D:\\Work" },
      { INSTDIR: "D:\\Work\\App", OwnedRoot: "D:\\Work", FridayUnRoot: "D:\\Work" },
      { INSTDIR: "D:\\Work\\App", WorkspacePath: "D:\\Work", FridayUnRoot: "D:\\Work" },
      { OwnedRoot: "D:\\Work", WorkspacePath: "D:\\Work", FridayUnRoot: "D:\\Work" },
      { FridayUnRoot: "E:\\Link\\", OwnedRoot: "E:\\Link\\." },
    ]) {
      const w = linked(over, link);
      expect(w.vars["FridayUnOwned"], JSON.stringify(over)).toBe("0");
      expect(w.vars["FridayUnRoot"], JSON.stringify(over)).toBe("D:\\Work");
      expect(w.vars["FridayUnRefused"] ?? "0", JSON.stringify(over)).toBe("0");
    }
    // The control: the same folder with no link anywhere is owned.
    const plain = linked(
      {
        INSTDIR: "D:\\Work\\App",
        OwnedRoot: "D:\\Work",
        WorkspacePath: "D:\\Work",
        FridayUnRoot: "D:\\Work",
      },
      {},
    );
    expect(plain.vars["FridayUnOwned"]).toBe("1");
    // A link ABOVE the folder (the drive's folder is reached through it) is not the folder itself: still owned.
    const above = linked(
      {
        INSTDIR: "E:\\Up\\Work\\App",
        OwnedRoot: "E:\\Up\\Work",
        WorkspacePath: "E:\\Up\\Work",
        FridayUnRoot: "E:\\Up\\Work",
      },
      { "e:\\up": "D:" },
    );
    expect(above.vars["FridayUnOwned"]).toBe("1");
  });

  it("owned is reset on every call, and a refused folder is neither owned nor kept as the root", () => {
    const w = drive(world());
    w.reg["Software\\FRIDAY\\OwnedRoot"] = "E:\\Stuff";
    w.vars["FridayUnOwned"] = "1";
    w.vars["FridayUnRoot"] = "C:\\Windows";
    w.vars["FridayUnMode"] = "delete";
    runShipped(w, "Call un.FridayRefuseUnsafeRoot");
    expect(w.vars["FridayUnOwned"]).toBe("0");
    expect(w.vars["FridayUnRoot"]).toBe("");
    // A refusal in delete mode is recorded so the pointer is kept; in keep mode nothing is deleted, so nothing is recorded.
    expect(w.vars["FridayUnRefused"]).toBe("1");
    const keep = drive(world());
    keep.vars["FridayUnRoot"] = "C:\\Windows";
    keep.vars["FridayUnMode"] = "keep";
    runShipped(keep, "Call un.FridayRefuseUnsafeRoot");
    expect(keep.vars["FridayUnRefused"]).toBeUndefined();
    const none = drive(world());
    none.vars["FridayUnRoot"] = "";
    none.vars["FridayUnOwned"] = "1";
    runShipped(none, "Call un.FridayRefuseUnsafeRoot");
    expect(none.vars["FridayUnOwned"]).toBe("0");
  });

  it("a folder holding only workspace.json or friday.json is not owned in delete mode, as a monorepo root is not", () => {
    for (const file of ["workspace.json", "friday.json"]) {
      for (const extra of [[], ["src", "packages", "node_modules"]]) {
        const w = drive(world());
        for (const part of ["E:\\Mono", `E:\\Mono\\${file}`, ...extra.map((e) => `E:\\Mono\\${e}`)])
          w.tree.add(part);
        w.vars["FridayUnRoot"] = "E:\\Mono";
        w.vars["FridayUnMode"] = "delete";
        runShipped(w, "Call un.FridayRefuseUnsafeRoot");
        expect(w.vars["FridayUnOwned"], `${file} ${extra.join(",")}`).toBe("0");
      }
    }
  });

  it("never refuses an empty pointer, and never invents one", () => {
    expect(guard("", "delete")).toBe("");
    expect(guard("", "keep")).toBe("");
  });

  it("refuses a folder Windows cannot place when it would be deleted, and leaves it to the keep-mode move when it would be kept", () => {
    const odd = "D:\\Odd\\FRIDAY";
    expect(guard(odd, "delete", { unnormalisable: [odd] })).toBe("");
    expect(guard(odd, "keep", { unnormalisable: [odd] })).toBe(odd);
    // A program folder Windows cannot place leaves the ancestor test undecided: nothing is deleted then either.
    expect(guard("D:\\Apps\\FRIDAY", "delete", { unnormalisable: [`${INSTDIR}\\..`] })).toBe("");
    expect(guard("D:\\Apps\\FRIDAY", "keep", { unnormalisable: [`${INSTDIR}\\..`] })).toBe(
      "D:\\Apps\\FRIDAY",
    );
  });

  it("leaves the scratch registers of its caller alone", () => {
    const w = drive(world());
    w.vars["FridayUnRoot"] = "C:\\Windows";
    for (const name of ["R0", "R1", "R2", "R3"]) w.vars[name] = `keep-${name}`;
    runShipped(w, "Call un.FridayRefuseUnsafeRoot");
    for (const name of ["R0", "R1", "R2", "R3"]) expect(w.vars[name], name).toBe(`keep-${name}`);
  });

  it("runs on the pointer after the raw drive test and before the data guard, the stop script and any delete", () => {
    const body = nsh.slice(
      nsh.indexOf("!macro customUnInstall"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInstall")),
    );
    const call = body.indexOf("Call un.FridayRefuseUnsafeRoot");
    expect(call).toBeGreaterThan(body.indexOf('StrLen $0 "$FridayUnRoot"'));
    expect(call).toBeLessThan(body.indexOf("LAST-LINE DATA GUARD"));
    expect(call).toBeLessThan(body.indexOf("close-friday.ps1"));
    expect(call).toBeLessThan(body.indexOf('RMDir /r /REBOOTOK "$FridayUnRoot"'));
    expect(call).toBeLessThan(body.indexOf("remove-source-root-data.ps1"));
    // One call, in the body both modes share (not inside the keep-only or delete-only branch).
    expect([...body.matchAll(/Call un\.FridayRefuseUnsafeRoot/g)]).toHaveLength(1);
    expect(body.slice(0, call).match(/\$\{If\}/g)?.length).toBe(
      body.slice(0, call).match(/\$\{EndIf\}/g)?.length,
    );
  });
});

describe("the move note stays until the data it names is gone", () => {
  const NOTE = "Software\\FRIDAY\\DataMoveNote";
  const FROM = "Software\\FRIDAY\\DataMoveFrom";
  const installPart = () => {
    const start = nsh.indexOf("; A move note of an earlier stopped uninstall");
    const end = nsh.indexOf("; The installed EXE prefers", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return nsh.slice(start, end);
  };
  const install = (product: string, still: boolean, withFrom = true) => {
    const w = world();
    w.reg[NOTE] = "Uninstall stopped, nothing removed.";
    if (withFrom) w.reg[FROM] = DATA;
    if (!still) for (const item of under(w.tree, DATA)) w.tree.delete(item);
    runGuard(w, installPart().replace(/\$\{PRODUCT_NAME\}/g, product));
    return w;
  };

  it("an installation keeps the note while the folder it names still holds data", () => {
    const w = install("FRIDAY", true);
    expect(w.reg[NOTE]).toBeDefined();
    expect(w.reg[FROM]).toBe(DATA);
  });

  it("an installation drops the note once that folder is gone, and one without a recorded folder", () => {
    for (const w of [install("FRIDAY", false), install("FRIDAY", true, false)]) {
      expect(w.reg[NOTE]).toBeUndefined();
      expect(w.reg[FROM]).toBeUndefined();
    }
  });

  it("a FRIDAY Test installation never touches the note, so Setup & Doctor can still read it", () => {
    for (const still of [true, false]) {
      const w = install("FRIDAY Test", still);
      expect(w.reg[NOTE], String(still)).toBeDefined();
      expect(w.reg[FROM], String(still)).toBe(DATA);
    }
    // The only delete sits inside the branch that is closed to FRIDAY Test.
    const part = installPart();
    expect(part.indexOf('${If} "${PRODUCT_NAME}" != "FRIDAY Test"')).toBeGreaterThan(-1);
    expect(part.indexOf('${If} "${PRODUCT_NAME}" != "FRIDAY Test"')).toBeLessThan(
      part.indexOf('DeleteRegValue HKCU "Software\\FRIDAY" "DataMoveNote"'),
    );
    expect(part.match(/DeleteRegValue HKCU "Software\\FRIDAY" "DataMoveNote"/g)).toHaveLength(1);
  });

  it("a stopped uninstall records the folder that still holds the data beside the note, a proven move removes both", () => {
    for (const helper of ["none", "partial"] as const) {
      const w = world({ renameFails: true, helper });
      expect(() => runGuard(w)).toThrow(UninstallAborted);
      expect(w.reg[FROM], helper).toBe(DATA);
    }
    for (const renameFails of [false, true]) {
      const w = world({ renameFails, helper: "full" });
      runGuard(w);
      expect(w.reg[NOTE], String(renameFails)).toBeUndefined();
      expect(w.reg[FROM], String(renameFails)).toBeUndefined();
    }
  });

  it("a real keep uninstall drops a note whose folder is gone, before the key is tried for removal", () => {
    const body = nsh.slice(
      nsh.indexOf("!macro customUnInstall"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInstall")),
    );
    const keep = body.indexOf('DetailPrint "Keeping the FRIDAY data folder and its pointer');
    const tidy = body.indexOf('"DataMoveFrom"', keep);
    expect(tidy).toBeGreaterThan(keep);
    expect(tidy).toBeLessThan(body.indexOf('DeleteRegKey /ifempty HKCU "Software\\FRIDAY"', keep));
  });
});

describe("the preserved folder name is checked again right before the move", () => {
  const PROFILE = "C:\\Users\\owner";

  it("stops, and nests nothing, when the chosen name appears after the first check", () => {
    for (const renameFails of [false, true]) {
      const w = world({
        renameFails,
        helper: "full",
        onNote: (world) => {
          world.tree.add(`${PROFILE}\\FRIDAY`);
          world.tree.add(`${PROFILE}\\FRIDAY\\keep.txt`);
        },
      });
      expect(() => runGuard(w), String(renameFails)).toThrow(UninstallAborted);
      expect(w.boxes, String(renameFails)).toHaveLength(1);
      expect(w.boxes[0]).toContain(DATA);
      expect(w.ran, String(renameFails)).toEqual([]);
      expect(under(w.tree, DATA), String(renameFails)).toHaveLength(5);
      expect(w.tree.has(`${PROFILE}\\FRIDAY\\data-root`), String(renameFails)).toBe(false);
      expect(under(w.tree, `${PROFILE}\\FRIDAY`), String(renameFails)).toEqual([
        `${PROFILE}\\FRIDAY`,
        `${PROFILE}\\FRIDAY\\keep.txt`,
      ]);
      expect(w.reg[POINTER], String(renameFails)).toBe(DATA);
      expect(w.reg["Software\\FRIDAY\\DataMoveNote"], String(renameFails)).toContain(DATA);
    }
  });

  it("checks after the note is written and before the rename", () => {
    const region = guardRegion();
    const note = region.indexOf(
      'WriteRegStr HKCU "Software\\FRIDAY" "DataMoveNote" "The FRIDAY data folder',
    );
    const rename = region.indexOf("Rename ");
    const recheck = region.indexOf('${If} ${FileExists} "$4"', note);
    expect(recheck).toBeGreaterThan(note);
    expect(recheck).toBeLessThan(rename);
  });

  it("the move helper moves with one call that fails when the destination exists, never test-then-move", () => {
    const region = guardRegion();
    const helper = region.slice(region.indexOf("nsExec::ExecToLog"));
    const line = helper.slice(0, helper.indexOf("\n"));
    // [System.IO.Directory]::Move is one operation: it throws when the destination appears, and nothing is nested.
    expect(line).toContain("[System.IO.Directory]::Move($$f, $$t)");
    expect(line).not.toContain("Test-Path");
    // A failed move is "not moved" (exit 3); the proof after it reads the folder, not the exit code.
    expect(line).toContain("exit 3");
    // There is no other move: a different volume is refused before anything is touched, never emulated with
    // a destination created by hand and the children moved one by one (Move-Item moves files across drives,
    // not folders, which split the data and left every rerun to split it again).
    const refuse = line.indexOf("GetPathRoot([System.IO.Path]::GetFullPath($$f)) -ne");
    expect(refuse).toBeGreaterThan(-1);
    expect(line).toContain("GetPathRoot([System.IO.Path]::GetFullPath($$t))");
    expect(refuse).toBeLessThan(line.indexOf("[System.IO.Directory]::Move($$f, $$t)"));
    // The different volume has its own code (exit 4), so the stop message can say why without asking to close programs.
    expect(line.slice(refuse, line.indexOf("[System.IO.Directory]::Move"))).toContain("exit 4");
    expect(line.slice(line.indexOf("[System.IO.Directory]::Move"))).toContain("catch { exit 3 }");
    for (const forbidden of [
      "Move-Item",
      "Copy-Item",
      "New-Item",
      "Get-ChildItem",
      "Remove-Item",
      "robocopy",
      "xcopy",
      "-Force",
    ])
      expect(line, forbidden).not.toContain(forbidden);
    expect([...line.matchAll(/Directory\]::Move/g)]).toHaveLength(1);
  });

  it("a different volume stays where it is: the stop message says the data was not moved", () => {
    const region = guardRegion();
    const stop = region.slice(region.indexOf('${If} ${FileExists} "$FridayUnRoot\\*.*"'));
    expect(stop).toContain("never copied to another drive");
    expect(stop).toContain("Your data is still in: $FridayUnRoot");
    expect(stop.indexOf("Abort")).toBeGreaterThan(stop.indexOf("never copied to another drive"));
    // The helper's exit 4 (another drive) gets its own message: closing programs cannot help, so it is not asked for.
    const other = stop.slice(stop.indexOf('${If} $0 == "4"'), stop.indexOf("${EndIf}"));
    expect(other).toContain("MessageBox MB_OK|MB_ICONSTOP");
    expect(other).toContain("is on a different drive than your data");
    expect(other).toContain("Your data is still in: $FridayUnRoot");
    expect(other).not.toContain("Close FRIDAY");
    expect(other.indexOf("Abort")).toBeGreaterThan(other.indexOf("MessageBox"));
    // $0 is cleared before the rename, so a rename that worked never reads an old exit code as "another drive".
    const region2 = guardRegion();
    expect(region2.indexOf('StrCpy $0 ""')).toBeGreaterThan(-1);
    expect(region2.indexOf('StrCpy $0 ""')).toBeLessThan(region2.indexOf("Rename "));
  });

  it("stops with the other-drive message when the helper reports another drive, and moves nothing", () => {
    const w = world({ renameFails: true, helper: "none" });
    w.vars["__exit"] = "4";
    expect(() => runGuard(w)).toThrow(UninstallAborted);
    expect(w.boxes).toHaveLength(1);
    expect(w.boxes[0]).toContain("is on a different drive than your data");
    expect(w.boxes[0]).not.toContain("Close FRIDAY");
    expect(under(w.tree, DATA)).toHaveLength(5);
  });

  it("a destination that appears makes the helper move nothing: the folder it names is left as it was", () => {
    // The helper cannot run here; this pins what the simulation stands for. The world's "none" helper is the
    // exit-3 outcome and must stop the uninstall with the data and the note intact.
    const w = world({ renameFails: true, helper: "none" });
    expect(() => runGuard(w)).toThrow(UninstallAborted);
    expect(under(w.tree, DATA)).toHaveLength(5);
    expect(w.reg["Software\\FRIDAY\\DataMoveNote"]).toContain(DATA);
  });
});

describe("a pointer that names the program's own files is corrected to the FRIDAY folder, never moved", () => {
  const ROOT = "D:\\Apps\\FRIDAY";
  const RES = `${INSTDIR}\\resources`;
  /** Runs the shipped correction on a pointer, with the program's resources folder (it holds app.asar) in place. */
  const repaired = (pointer: string, extra: string[] = []): World => {
    const w = world({ reg: { [POINTER]: pointer } });
    w.vars["FridayUnRoot"] = pointer;
    for (const item of [ROOT, RES, `${RES}\\app.asar`, `${RES}\\kernel`, ...extra])
      w.tree.add(item);
    for (const name of ["R0", "R1", "R2", "R3", "FridayUnPath"]) w.vars[name] = `keep-${name}`;
    runShipped(w, "Call un.FridayRepairPointer");
    for (const name of ["R0", "R1", "R2", "R3", "FridayUnPath"])
      expect(w.vars[name], `${pointer}: ${name}`).toBe(`keep-${name}`);
    return w;
  };

  it("takes <root>\\App\\resources, a folder inside it, and a folder in App holding app.asar for program files", () => {
    for (const [pointer, extra] of [
      [RES, []],
      [`${RES}\\`, []],
      [`${RES}\\kernel`, []],
      ["d:/apps/friday/app/RESOURCES", []],
      [
        `${INSTDIR}\\resources.old`,
        [`${INSTDIR}\\resources.old`, `${INSTDIR}\\resources.old\\app.asar`],
      ],
    ] as const) {
      const w = repaired(pointer, [...extra]);
      expect(w.vars["FridayUnRoot"], pointer).toBe(ROOT);
      expect(w.reg[POINTER], pointer).toBe(ROOT);
      // Nothing is moved: the program's files stay for the program folder's own removal, the data stays where it is.
      expect(w.tree.has(`${RES}\\app.asar`), pointer).toBe(true);
      expect(w.tree.has(`${DATA}\\memory\\notes.db`), pointer).toBe(true);
      expect(w.boxes, pointer).toEqual([]);
      expect(w.ran, pointer).toEqual([]);
    }
  });

  it("takes the program folder itself for program files only when none of FRIDAY's data folders are in it", () => {
    const plain = repaired(INSTDIR);
    expect(plain.vars["FridayUnRoot"]).toBe(ROOT);
    expect(plain.reg[POINTER]).toBe(ROOT);
    for (const data of ["database", "memory", "models", "config", "conversations"]) {
      const legacy = repaired(INSTDIR, [`${INSTDIR}\\${data}`, `${INSTDIR}\\${data}\\x`]);
      expect(legacy.vars["FridayUnRoot"], data).toBe(INSTDIR);
      expect(legacy.reg[POINTER], data).toBe(INSTDIR);
    }
    const marked = repaired(INSTDIR, [`${INSTDIR}\\root.json`]);
    expect(marked.vars["FridayUnRoot"]).toBe(INSTDIR);
  });

  it("leaves a real data folder inside App, look-alikes, the root itself, an outside folder and no pointer as they are", () => {
    const sibling = "D:\\Apps\\FRIDAY\\App-resources";
    for (const pointer of [
      DATA,
      `${INSTDIR}\\resources-backup`,
      sibling,
      ROOT,
      "C:\\Users\\owner\\FRIDAY-data",
      "",
    ]) {
      const w = repaired(pointer, [
        sibling,
        `${sibling}\\app.asar`,
        `${INSTDIR}\\resources-backup`,
      ]);
      expect(w.vars["FridayUnRoot"], pointer).toBe(pointer);
      if (pointer) expect(w.reg[POINTER], pointer).toBe(pointer);
      else expect(w.reg[POINTER], "no pointer").toBe("");
    }
  });

  it("after the correction the keep guard moves nothing, asks nothing and stops nothing", () => {
    const w = repaired(RES);
    runGuard(w);
    expect(w.boxes).toEqual([]);
    expect(w.ran).toEqual([]);
    expect(w.tree.has("C:\\Users\\owner\\FRIDAY")).toBe(false);
    expect(w.reg[POINTER]).toBe(ROOT);
    expect(w.reg["Software\\FRIDAY\\DataMoveNote"]).toBeUndefined();
  });

  it("is called wherever the pointer is read, before anything uses it", () => {
    const init = nsh.slice(
      nsh.indexOf("!macro customUnInit"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInit")),
    );
    const read = init.indexOf('ReadRegStr $FridayUnRoot HKCU "Software\\FRIDAY" "WorkspacePath"');
    expect(init.indexOf("Call un.FridayRepairPointer")).toBeGreaterThan(read);
    expect(init.indexOf("Call un.FridayRepairPointer")).toBeLessThan(
      init.indexOf("${If} ${Silent}"),
    );
    const page = shippedBody("Function", "un.FridayDataPagePre");
    const pageRead = page.indexOf(
      'ReadRegStr $FridayUnRoot HKCU "Software\\FRIDAY" "WorkspacePath"',
    );
    expect(page.indexOf("Call un.FridayRepairPointer")).toBeGreaterThan(pageRead);
    expect(page.indexOf("Call un.FridayRepairPointer")).toBeLessThan(
      page.indexOf("Call un.FridayProbeOwned"),
    );
    expect(page.indexOf("Call un.FridayRepairPointer")).toBeLessThan(
      page.indexOf("FRIDAY folder: $FridayUnRoot"),
    );
    const body = nsh.slice(
      nsh.indexOf("!macro customUnInstall"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInstall")),
    );
    const call = body.indexOf("Call un.FridayRepairPointer");
    expect(call).toBeGreaterThan(
      body.indexOf('StrCpy $FridayUnRoot "$INSTDIR" ${FRIDAY_APP_TAIL}'),
    );
    expect(call).toBeLessThan(body.indexOf('StrLen $0 "$FridayUnRoot"'));
    expect(call).toBeLessThan(body.indexOf("Call un.FridayRefuseUnsafeRoot"));
    expect(call).toBeLessThan(body.indexOf("is inside the program folder: it is not deleted,"));
    expect(call).toBeLessThan(body.indexOf("LAST-LINE DATA GUARD"));
  });
});
