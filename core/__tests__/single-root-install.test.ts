import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  lstatSync,
  rmdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";

const projectRoot = resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const contract = require_(join(projectRoot, "electron/friday-contract.cjs"));
const nsh = readFileSync(join(projectRoot, "installer/build/installer.nsh"), "utf8");

/**
 * ONE ROOT: the user picks a single folder; the program lives in <root>\App and
 * every data folder is its sibling. These tests EXECUTE the shipped
 * customUnInstall body against a real folder tree instead of only grepping it,
 * so "keep removes only App" and "delete removes the whole root" are proven
 * outcomes, not claims about text.
 */

/** Body of an NSIS macro from the shipped script. */
function macroBody(name: string): string {
  const start = new RegExp(`^!macro ${name}(?=\\s|$)`, "m").exec(nsh)?.index ?? -1;
  const end = nsh.indexOf("!macroend", start);
  return nsh.slice(nsh.indexOf("\n", start) + 1, end);
}

type Env = {
  vars: Record<string, string>;
  reg: Record<string, string>;
  deferred: string[];
  /** Owned roots the detached sweeper removes only when they are empty (never recursively). */
  deferredEmpty?: string[];
  /** Commands the script ran through nsExec::ExecToLog (a PowerShell helper cannot run here, so it is recorded). */
  ran?: string[];
  /** Environment variables the script set for the detached sweeper through System::Call. */
  sweepEnv?: Record<string, string>;
  /** The NSIS stack: Push and Pop of a variable save and restore it, as a function's scratch registers do. */
  stack?: string[];
  /** The message boxes the script showed (a silent run answers each by its /SD default). */
  boxes?: string[];
  /** The lines the script wrote to the install log with DetailPrint, variables expanded. */
  details?: string[];
  /** Files a program still holds open: RMDir /r removes everything around them, never them (Windows' own behaviour). */
  locked?: string[];
  /** Open FindFirst handles of the real folder tree. */
  finds?: Record<string, string[]>;
  /** Files the script has open (FileOpen): where each goes and what was written to it so far. */
  files?: Record<string, { path: string; text: string; utf16: boolean; read?: string }>;
};

/** The uninstall section stopped (Abort): nothing after it runs, the stock RMDir of the program folder included. */
class UninstallStopped extends Error {}

/** A junction or a symbolic link (lstat sees the name itself, never what it points to). */
function isLink(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * RMDir /r as Windows does it with a busy file: everything else goes, the busy file and the folders above it stay. Like NSIS's
 * own walk (it tests only the folder attribute, never the reparse point), it walks into a junction or a symbolic link to a
 * folder at ANY depth and deletes what that link points to, then the link itself.
 */
function removeAround(target: string, locked: string[]): void {
  const held = locked.filter((l) => l === target || l.startsWith(`${target}${sep}`));
  if (held.includes(target)) return;
  if (isLink(target)) {
    if (existsSync(target))
      for (const name of readdirSync(target)) removeAround(join(target, name), held);
    rmSync(target, { force: true });
    return;
  }
  let folder: boolean;
  try {
    folder = lstatSync(target).isDirectory();
  } catch {
    return;
  }
  if (!folder) {
    rmSync(target, { force: true });
    return;
  }
  for (const name of readdirSync(target)) removeAround(join(target, name), held);
  if (held.length === 0) rmSync(target, { recursive: true, force: true });
}

/** A file's text, or "" when it cannot be read. */
function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** NSIS text as the program writes it: $\r, $\n, $\", $\' and $$ are escapes; the rest goes through `expand`. */
function nsisText(raw: string, expand: (text: string) => string): string {
  const escapes: Record<string, string> = {
    "$\\r": "\r",
    "$\\n": "\n",
    '$\\"': '"',
    "$\\'": "'",
    $$: "$",
  };
  return raw
    .split(/(\$\\[rn"']|\$\$)/)
    .map((part) => escapes[part] ?? expand(part))
    .join("");
}

/**
 * What the detached sweeper does once the uninstaller has exited: the program folder (and, for the explicit removal of a source
 * checkout, the whole root) goes recursively; an owned root goes only when it is empty by then (a plain, non-recursive remove).
 */
function sweepLater(env: Env): void {
  for (const target of env.deferred) rmSync(target, { recursive: true, force: true });
  for (const target of env.deferredEmpty ?? []) {
    try {
      rmdirSync(target);
    } catch {
      /* not empty: something of the owner's is in it, and it stays */
    }
  }
}

/** Body of a named NSIS function from the shipped script. */
function functionBody(name: string): string {
  const start = nsh.indexOf(`Function ${name}`);
  const end = nsh.indexOf("FunctionEnd", start);
  return nsh.slice(nsh.indexOf("\n", start) + 1, end);
}

/**
 * Minimal NSIS interpreter covering exactly the instructions customUnInstall
 * uses. Anything it does not understand is a hard failure, so the test cannot
 * silently pass over a command that would delete data on Windows.
 */
function runNsis(body: string, env: Env): void {
  const expand = (text: string) =>
    text
      .replace(/\$\{PRODUCT_NAME\}/g, env.vars["PRODUCT_NAME"] ?? "")
      .replace(/\$\{PRODUCT_FILENAME\}/g, env.vars["PRODUCT_NAME"] ?? "")
      .replace(/\$\{MENU_FILENAME\}/g, env.vars["PRODUCT_NAME"] ?? "")
      .replace(/\$([A-Za-z_][A-Za-z0-9_]*|\d)/g, (whole, name: string) =>
        name in env.vars ? env.vars[name]! : whole,
      );
  // NSIS paths use backslashes; run them through the host separator so the
  // real filesystem work below happens on Linux CI exactly as on Windows.
  const arg = (text: string) => expand(text.trim().replace(/^"|"$/g, "")).replace(/\\/g, sep);

  const lines = body.split("\n").map((l) => l.trim());
  // Condition stack: each frame says whether its branch currently executes.
  const stack: { taken: boolean; active: boolean }[] = [];
  const live = () => stack.every((f) => f.active);

  const test = (condition: string): boolean => {
    const fileExists = /^\$\{FileExists\}\s+(.+)$/.exec(condition);
    if (fileExists) {
      const target = arg(fileExists[1]!).replace(/[\\/]\*\.\*$/, "");
      return existsSync(target);
    }
    if (condition === "${Errors}") return false;
    // A silent uninstall (the scripted form): a test turns it on with __silent.
    if (condition === "${Silent}") return env.vars["__silent"] === "1";
    // electron-builder's own switch: true in the old uninstaller that an upgrade runs first.
    if (condition === "${isUpdated}") return env.vars["__updated"] === "1";
    const compare = /^(.+?)\s+(==|!=|<|>)\s+(.+)$/.exec(condition);
    if (!compare) throw new Error(`unsupported condition: ${condition}`);
    if (compare[2] === "<") return Number(arg(compare[1]!)) < Number(arg(compare[3]!));
    if (compare[2] === ">") return Number(arg(compare[1]!)) > Number(arg(compare[3]!));
    // NSIS compares strings with == and != without regard to case (only StrCmpS and S== see case).
    const text = (raw: string) =>
      nsisText(raw.trim().replace(/^"|"$/g, ""), expand).replace(/\\/g, sep).toLowerCase();
    const same = text(compare[1]!) === text(compare[3]!);
    return compare[2] === "==" ? same : !same;
  };

  // Labels of this body, for the loops (Goto and StrCmp jump to them; a jump starts with no open condition, as in NSIS
  // code that jumps only between whole blocks).
  const labels: Record<string, number> = {};
  lines.forEach((l, index) => {
    const label = /^([A-Za-z_]\w*):$/.exec(l);
    if (label) labels[label[1]!] = index;
  });
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.replace(/^;.*/, "");
    if (!line) continue;

    const iff = /^\$\{If\}\s+(.+)$/.exec(line);
    if (iff) {
      const value = test(iff[1]!);
      stack.push({ taken: value, active: value });
      continue;
    }
    const ifnot = /^\$\{IfNot\}\s+(.+)$/.exec(line);
    if (ifnot) {
      const value = !test(ifnot[1]!);
      stack.push({ taken: value, active: value });
      continue;
    }
    const orif = /^\$\{OrIf\}\s+(.+)$/.exec(line);
    if (orif) {
      const frame = stack[stack.length - 1]!;
      const value = frame.taken || test(orif[1]!);
      frame.taken = value;
      frame.active = value;
      continue;
    }
    const andif = /^\$\{AndIf\}\s+(.+)$/.exec(line);
    if (andif) {
      const frame = stack[stack.length - 1]!;
      const value = frame.taken && test(andif[1]!);
      frame.taken = value;
      frame.active = value;
      continue;
    }
    const andifnot = /^\$\{AndIfNot\}\s+(.+)$/.exec(line);
    if (andifnot) {
      const frame = stack[stack.length - 1]!;
      const value = frame.taken && !test(andifnot[1]!);
      frame.taken = value;
      frame.active = value;
      continue;
    }
    const elseif = /^\$\{ElseIf\}\s+(.+)$/.exec(line);
    if (elseif) {
      const frame = stack[stack.length - 1]!;
      const value = !frame.taken && test(elseif[1]!);
      frame.active = value;
      frame.taken = frame.taken || value;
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
    if (/^[A-Za-z_]\w*:$/.test(line)) continue;
    if (line === "Abort") throw new UninstallStopped();
    const jump = /^Goto\s+(\w+)$/.exec(line);
    if (jump) {
      if (labels[jump[1]!] === undefined) throw new Error(`Goto to a missing label: ${line}`);
      index = labels[jump[1]!]!;
      stack.length = 0;
      continue;
    }
    const strcmp = /^StrCmp\s+(".*?"|\S+)\s+(".*?"|\S+)\s+(\w+)(?:\s+(\w+))?$/.exec(line);
    if (strcmp) {
      const equal = arg(strcmp[1]!).toLowerCase() === arg(strcmp[2]!).toLowerCase();
      const target = equal ? strcmp[3] : strcmp[4];
      if (target) {
        if (labels[target] === undefined) throw new Error(`StrCmp to a missing label: ${line}`);
        index = labels[target]!;
        stack.length = 0;
      }
      continue;
    }

    if (line.startsWith("nsExec::ExecToLog")) {
      const command = expand(line);
      (env.ran ??= []).push(command);
      // With "__pwsh" set, the source-checkout helper really runs in PowerShell 7 on this folder tree.
      const pwshExe = env.vars["__pwsh"];
      if (pwshExe && command.includes("remove-source-root-data.ps1")) {
        const value = (name: string) => new RegExp(`-${name} "([^"]*)"`).exec(command)?.[1];
        const args = [
          "-NoProfile",
          "-NonInteractive",
          "-File",
          join(projectRoot, "installer/build/remove-source-root-data.ps1"),
        ];
        for (const name of ["Root", "Folders"]) {
          const given = value(name);
          if (given !== undefined) args.push(`-${name}`, given);
        }
        const status = spawnSync(pwshExe, args, { encoding: "utf8", timeout: 60_000 }).status;
        (env.stack ??= []).push(String(status ?? 1));
        continue;
      }
      // nsExec leaves the helper's exit code on the stack (the test's own code, else 0 for success).
      (env.stack ??= []).push(env.vars["__exitCode"] ?? "0");
      continue;
    }
    // electron-builder's own "is FRIDAY running" check (a silent uninstall calls it first); the test records the call.
    if (line === "Call un.checkAppRunning") {
      (env.ran ??= []).push("un.checkAppRunning");
      continue;
    }
    // A function the macro calls runs in the same state, exactly as NSIS shares its variables.
    const call = /^Call\s+(un\.\w+)$/.exec(line);
    if (call) {
      runNsis(functionBody(call[1]!), env);
      continue;
    }
    // Push and Pop of a variable save and restore it, so a function's scratch registers read as they do in NSIS.
    const push = /^Push\s+\$(\w+)$/.exec(line);
    if (push) {
      (env.stack ??= []).push(env.vars[push[1]!] ?? "");
      continue;
    }
    const pop = /^Pop\s+\$(\w+)$/.exec(line);
    if (pop) {
      env.vars[pop[1]!] = env.stack?.pop() ?? "";
      continue;
    }
    if (line.startsWith("DetailPrint")) {
      (env.details ??= []).push(expand(line.replace(/^DetailPrint\s+/, "").replace(/^"|"$/g, "")));
      continue;
    }
    // SetRebootFlag only changes what the last page offers; the uninstall itself does the same either way.
    if (/^(ClearErrors|SetShellVarContext|SetOutPath|SetErrorLevel|SetRebootFlag)\b/.test(line))
      continue;
    // CreateDirectory, FileOpen, FileWrite, FileWriteUTF16LE, FileWriteWord and FileClose on the real folder tree.
    const makeDir = /^CreateDirectory\s+(".*")$/.exec(line);
    if (makeDir) {
      mkdirSync(arg(makeDir[1]!), { recursive: true });
      continue;
    }
    const fileOpen = /^FileOpen\s+\$(\w+)\s+(".*?")\s+w$/.exec(line);
    if (fileOpen) {
      const handle = `file${Object.keys((env.files ??= {})).length}`;
      env.files[handle] = { path: arg(fileOpen[2]!), text: "", utf16: false };
      env.vars[fileOpen[1]!] = handle;
      continue;
    }
    const fileOpenRead = /^FileOpen\s+\$(\w+)\s+(".*?")\s+r$/.exec(line);
    if (fileOpenRead) {
      const target = arg(fileOpenRead[2]!);
      const handle = `file${Object.keys((env.files ??= {})).length}`;
      env.files[handle] = { path: target, text: "", utf16: false, read: readText(target) };
      env.vars[fileOpenRead[1]!] = handle;
      continue;
    }
    // One line with its line end, as NSIS reads it.
    const fileRead = /^FileRead\s+\$(\w+)\s+\$(\w+)$/.exec(line);
    if (fileRead) {
      const open = env.files?.[env.vars[fileRead[1]!] ?? ""];
      const read = /^[^\n]*\n?/.exec(open?.read ?? "")?.[0] ?? "";
      if (open?.read !== undefined) open.read = open.read.slice(read.length);
      env.vars[fileRead[2]!] = read;
      continue;
    }
    const fileWrite = /^FileWrite(UTF16LE)?\s+\$(\w+)\s+(`.*`|".*")$/.exec(line);
    if (fileWrite) {
      const open = env.files?.[env.vars[fileWrite[2]!] ?? ""];
      if (!open) throw new Error(`FileWrite to a file that is not open: ${line}`);
      open.text += nsisText(fileWrite[3]!.slice(1, -1), expand);
      continue;
    }
    const fileWord = /^FileWriteWord\s+\$(\w+)\s+(\d+)$/.exec(line);
    if (fileWord) {
      const open = env.files?.[env.vars[fileWord[1]!] ?? ""];
      if (!open) throw new Error(`FileWriteWord to a file that is not open: ${line}`);
      // 65279 is the byte order mark: the file is UTF-16 LE from here on.
      if (fileWord[2] === "65279") open.utf16 = true;
      else open.text += String.fromCharCode(Number(fileWord[2]));
      continue;
    }
    const fileClose = /^FileClose\s+\$(\w+)$/.exec(line);
    if (fileClose) {
      const handle = env.vars[fileClose[1]!] ?? "";
      const open = env.files?.[handle];
      if (open) {
        if (open.read === undefined)
          writeFileSync(
            open.path,
            open.utf16 ? Buffer.from(`\ufeff${open.text}`, "utf16le") : open.text,
          );
        delete env.files![handle];
      }
      continue;
    }
    // A message box is recorded; every one in the uninstaller carries a /SD default, so a silent run never waits.
    if (line.startsWith("MessageBox")) {
      if (!/\/SD\s+ID\w+/.test(line))
        throw new Error(`a MessageBox without /SD hangs a silent uninstall: ${line}`);
      (env.boxes ??= []).push(expand(line));
      continue;
    }
    // The few environment variables the script reads (ProgramData, PUBLIC) come from the test's own table.
    const readEnv = /^ReadEnvStr\s+\$(\w+)\s+"?(\w+)"?$/.exec(line);
    if (readEnv) {
      env.vars[readEnv[1]!] = env.vars[`ENV_${readEnv[2]!}`] ?? "";
      continue;
    }

    const rmdir = /^RMDir\s+(\/r\s+)?(?:\/REBOOTOK\s+)?(.+)$/.exec(line);
    if (rmdir) {
      const target = arg(rmdir[2]!);
      // RMDir /r given a junction or a link walks it as a folder (Windows resolves the path itself), so what it points
      // to is emptied before the link goes; RMDir without /r removes only the link.
      const link = ((): boolean => {
        try {
          return lstatSync(target).isSymbolicLink();
        } catch {
          return false;
        }
      })();
      if (rmdir[1] && link && existsSync(target))
        for (const name of readdirSync(target)) removeAround(join(target, name), env.locked ?? []);
      // A link a program holds open (a test lists it in `locked`) cannot be removed, as on Windows.
      if (link) {
        if (!(env.locked ?? []).includes(target)) rmSync(target, { force: true });
      } else if (!rmdir[1]) {
        // Without /r a folder goes only when it is empty, as in Windows: a folder with anything in it stays.
        if (existsSync(target) && readdirSync(target).length === 0)
          rmSync(target, { recursive: true, force: true });
      } else if (existsSync(target)) removeAround(target, env.locked ?? []);
      continue;
    }
    // FindFirst / FindNext / FindClose on the real folder tree: ".", "..", then the names in it, then "".
    const findFirst = /^FindFirst\s+\$(\w+)\s+\$(\w+)\s+("[^"]*")$/.exec(line);
    if (findFirst) {
      const folder = arg(findFirst[3]!).replace(/[\\/]\*\.\*$/, "");
      const handle = `find${Object.keys((env.finds ??= {})).length}`;
      env.finds[handle] = existsSync(folder) ? [".", "..", ...readdirSync(folder)] : [];
      env.vars[findFirst[1]!] = existsSync(folder) ? handle : "";
      env.vars[findFirst[2]!] = env.finds[handle]!.shift() ?? "";
      continue;
    }
    const findNext = /^FindNext\s+\$(\w+)\s+\$(\w+)$/.exec(line);
    if (findNext) {
      env.vars[findNext[2]!] = env.finds?.[env.vars[findNext[1]!] ?? ""]?.shift() ?? "";
      continue;
    }
    if (/^FindClose\s+\$\w+$/.test(line)) continue;
    const del = /^Delete\s+(.+)$/.exec(line);
    if (del) {
      const target = arg(del[1]!);
      if (!(env.locked ?? []).includes(target)) rmSync(target, { force: true });
      continue;
    }
    const rename = /^Rename\s+(".*?")\s+(".*?")$/.exec(line);
    if (rename) {
      const from = arg(rename[1]!);
      if (existsSync(from)) renameSync(from, arg(rename[2]!));
      continue;
    }
    const strlen = /^StrLen\s+\$(\w+)\s+(.+)$/.exec(line);
    if (strlen) {
      env.vars[strlen[1]!] = String(arg(strlen[2]!).length);
      continue;
    }
    const strcpy = /^StrCpy\s+\$(\w+)\s+(".*?"|\S+)(?:\s+(\S+))?(?:\s+(\S+))?$/.exec(line);
    if (strcpy) {
      const source = nsisText(strcpy[2]!.replace(/^"|"$/g, ""), expand).replace(/\\/g, sep);
      // "" as the length (StrCpy $a "text" "" 1) means: to the end, starting at the offset.
      const length =
        strcpy[3] !== undefined && strcpy[3] !== '""' ? Number(expand(strcpy[3])) : null;
      const offset = strcpy[4] !== undefined ? Number(expand(strcpy[4])) : null;
      let value = source;
      if (offset !== null) value = offset < 0 ? source.slice(offset) : source.slice(offset);
      else if (length !== null)
        value = length < 0 ? source.slice(0, length) : source.slice(0, length);
      if (length !== null && offset !== null)
        value = length < 0 ? source.slice(offset) : source.slice(offset, offset + length);
      env.vars[strcpy[1]!] = value;
      continue;
    }
    const readReg = /^ReadRegStr\s+\$(\w+)\s+\w+\s+"(.+?)"\s+"(.+?)"$/.exec(line);
    if (readReg) {
      env.vars[readReg[1]!] = env.reg[`${readReg[2]}\\${readReg[3]}`] ?? "";
      continue;
    }
    const writeReg = /^WriteRegStr\s+\w+\s+"(.+?)"\s+"(.+?)"\s+(".*?"|'.*')$/.exec(line);
    if (writeReg) {
      // A value in single quotes keeps its double quotes (a command line); the path inside it stays as Windows spells it.
      env.reg[`${writeReg[1]}\\${expand(writeReg[2]!)}`] = writeReg[3]!.startsWith("'")
        ? expand(writeReg[3]!.slice(1, -1))
        : arg(writeReg[3]!);
      continue;
    }
    const delRegValue = /^DeleteRegValue\s+\w+\s+"(.+?)"\s+"(.+?)"$/.exec(line);
    if (delRegValue) {
      delete env.reg[`${delRegValue[1]}\\${delRegValue[2]}`];
      continue;
    }
    const delRegKey = /^DeleteRegKey\s+(\/ifempty\s+)?\w+\s+"(.+?)"$/.exec(line);
    if (delRegKey) {
      const prefix = `${delRegKey[2]}\\`;
      const remaining = Object.keys(env.reg).filter((key) => key.startsWith(prefix));
      // "/ifempty" removes the key only when it still holds no values — that is
      // what keeps WorkspacePath alive through a keep-uninstall.
      if (delRegKey[1] && remaining.length) continue;
      for (const key of remaining) delete env.reg[key];
      continue;
    }
    // A macro with one text argument (the probes that pick a free preserved-folder name), run in the same state.
    const macroCall = /^!insertmacro\s+(\w+)((?:\s+(?:"[^"]*"|\w+))*)$/.exec(line);
    if (macroCall) {
      const header = new RegExp(`^!macro ${macroCall[1]!}([^\\n]*)$`, "m").exec(nsh)?.[1] ?? "";
      const params = header.trim().split(/\s+/).filter(Boolean);
      const given = [...(macroCall[2] ?? "").matchAll(/"([^"]*)"|(\w+)/g)].map(
        (x) => x[1] ?? x[2]!,
      );
      let text = macroBody(macroCall[1]!);
      params.forEach((param, index) => {
        text = text.split(`\${${param}}`).join(given[index] ?? "");
      });
      runNsis(text, env);
      continue;
    }
    const intop = /^IntOp\s+\$(\w+)\s+(\S+)\s+([+&/-])\s+(\S+)$/.exec(line);
    if (intop) {
      const a = Number(expand(intop[2]!));
      const b = Number(expand(intop[4]!));
      env.vars[intop[1]!] = String(
        intop[3] === "+"
          ? a + b
          : intop[3] === "&"
            ? Number(BigInt.asUintN(32, BigInt(a)) & BigInt(b))
            : intop[3] === "/"
              ? Math.trunc(a / b)
              : a - b,
      );
      continue;
    }
    // StrStrIW(haystack register, "needle"): non-zero when the haystack holds the needle, whatever the case.
    const strStr = /^System::Call 'Shlwapi::StrStrIW\(w (\w+), w "(.*)"\)i \.(\w+)'$/.exec(line);
    if (strStr) {
      const hay = (env.vars[strStr[1]!] ?? "").toLowerCase();
      env.vars[strStr[3]!] = hay.includes(expand(strStr[2]!).toLowerCase()) ? "1" : "0";
      continue;
    }
    // GetFileAttributesW(path): 1024 (0x400) for a symbolic link, 16 for a folder, -1 for a path that is not there.
    const attrs = /^System::Call 'Kernel32::GetFileAttributesW\(w "(.*)"\)i \.(\w+)'$/.exec(line);
    if (attrs) {
      // Windows resolves "." and ".." by spelling before it looks, and a trailing separator is not part of the name.
      const target = normalize(arg(`"${attrs[1]!}"`)).replace(/(.)[\\/]+$/, "$1");
      const kind = (): string => {
        try {
          const info = lstatSync(target);
          return info.isSymbolicLink() ? "1024" : info.isDirectory() ? "16" : "32";
        } catch {
          return "-1";
        }
      };
      env.vars[attrs[2]!] = kind();
      continue;
    }
    // The Windows path calls of the path normaliser, answered by the host: the full path resolves dot segments and
    // slashes; the long path answers only for what exists.
    const fullPathCall =
      /^System::Call 'Kernel32::GetFullPathNameW\(w (\w+),[^,]*,\s*w \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
        line,
      );
    if (fullPathCall) {
      const input = env.vars[fullPathCall[1]!] ?? "";
      const out = input ? normalize(input) : "";
      env.vars[fullPathCall[2]!] = out;
      env.vars[fullPathCall[3]!] = String(out.length);
      continue;
    }
    const longPathCall =
      /^System::Call 'Kernel32::GetLongPathNameW\(w (\w+),\s*w \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
        line,
      );
    if (longPathCall) {
      const input = env.vars[longPathCall[1]!] ?? "";
      const there = input !== "" && existsSync(input);
      env.vars[longPathCall[2]!] = there ? input : "";
      env.vars[longPathCall[3]!] = String(there ? input.length : 0);
      continue;
    }
    // The folder's stamp (FridayFolderStampBody: creation time, volume serial, file index high and low). A test that gives the
    // folder a stamp sets "__stamp" to "<time>-<serial>-<high>-<low>"; without it Windows is taken to give no answer.
    const stampOpen =
      /^System::Call 'Kernel32::CreateFileW\(w (\w+),[^)]*i 35651584, i 0\)i \.(\w+)'$/.exec(line);
    if (stampOpen) {
      env.vars[stampOpen[2]!] = env.vars["__stamp"] === undefined ? "-1" : "handle";
      continue;
    }
    if (line === "System::Alloc 52") {
      (env.stack ??= []).push("buffer");
      continue;
    }
    if (
      /^System::Free\s+\$\w+$/.test(line) ||
      /^System::Call 'Kernel32::CloseHandle\(i \w+\)'$/.test(line)
    )
      continue;
    const stampInfo =
      /^System::Call 'Kernel32::GetFileInformationByHandle\(i \w+, i \w+\)i \.(\w+)'$/.exec(line);
    if (stampInfo) {
      env.vars[stampInfo[1]!] = "1";
      continue;
    }
    const stampRead =
      /^System::Call '\*\$\w+\(i, l \.(\w+), l, l, i \.(\w+), i, i, i, i \.(\w+), i \.(\w+)\)'$/.exec(
        line,
      );
    if (stampRead) {
      const [born = "", serial = "", high = "", low = ""] = (env.vars["__stamp"] ?? "").split("-");
      env.vars[stampRead[1]!] = born;
      env.vars[stampRead[2]!] = serial;
      env.vars[stampRead[3]!] = high;
      env.vars[stampRead[4]!] = low;
      continue;
    }
    // The junction-following step of the path normaliser: this host has no junctions, so no folder is opened (a handle
    // of -1), and the spelling-only answer above stands.
    const openCall = /^System::Call 'Kernel32::CreateFileW\(w (\w+),[^)]*\)i \.(\w+)'$/.exec(line);
    if (openCall) {
      env.vars[openCall[2]!] = "-1";
      continue;
    }
    // The folders for the detached sweeper travel in its environment, not in its command line.
    const setEnv = /^System::Call 'Kernel32::SetEnvironmentVariable\(t "(\w+)", t "(.*)"\)'$/.exec(
      line,
    );
    if (setEnv) {
      (env.sweepEnv ??= {})[setEnv[1]!] = arg(setEnv[2]!);
      continue;
    }
    // The detached sweeper runs after the uninstaller exits; record its targets.
    if (line.startsWith("nsExec::Exec ")) {
      // The sweeper's targets are the variables in `$$t = @($$env:FRIDAY_SWEEP_APP, $$env:FRIDAY_SWEEP_ROOT)`;
      // an empty one is skipped by the helper (Where-Object { $$_ }).
      const list = /\$\$t = @\((.*?)\)/.exec(line)?.[1] ?? "";
      for (const match of list.matchAll(/\$\$env:(\w+)/g)) {
        const target = env.sweepEnv?.[match[1]!];
        if (target) env.deferred.push(target);
      }
      // FRIDAY_SWEEP_MORE: names of FRIDAY's a program still held in a folder that stays, "<path>|<path>|".
      if (/FRIDAY_SWEEP_MORE\)\.Split\(\[char\]124\)/.test(line))
        env.deferred.push(
          ...(env.sweepEnv?.["FRIDAY_SWEEP_MORE"] ?? "").split("|").filter((target) => target),
        );
      // FRIDAY_SWEEP_EMPTY: an owned root the sweeper removes only when it is empty (never recursively) once the program is gone.
      const emptyRoot = env.sweepEnv?.["FRIDAY_SWEEP_EMPTY"];
      if (emptyRoot && /Delete\([^)]*\$\$env:FRIDAY_SWEEP_EMPTY, \$\$false\)/.test(line))
        (env.deferredEmpty ??= []).push(emptyRoot);
      (env.stack ??= []).push("0");
      continue;
    }
    throw new Error(`unsupported NSIS instruction in customUnInstall: ${line}`);
  }
}

/** FRIDAY's own source checkout: a Git folder that holds FRIDAY's build script (a bare .git is every project's). */
function makeCheckout(root: string): void {
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, "scripts"), { recursive: true });
  writeFileSync(join(root, "scripts", "build-windows.cmd"), "@echo off");
}

/** A real installed layout: <root>/App plus populated sibling data folders. */
function buildInstall(place: (base: string) => string = (b) => join(b, "FRIDAY")): {
  base: string;
  root: string;
  instdir: string;
  env: Env;
} {
  const base = mkdtempSync(join(tmpdir(), "friday-install-"));
  const root = place(base);
  const instdir = join(root, "App");
  mkdirSync(join(instdir, "resources"), { recursive: true });
  writeFileSync(join(instdir, "FRIDAY.exe"), "program");
  mkdirSync(join(instdir, "runtime"), { recursive: true });
  for (const folder of ["database", "memory", "models", "config", "agents", "skills"]) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, "user-content"), folder);
  }
  // Windows always has these; create them so real renames/copies can happen.
  for (const shell of ["profile", "appdata", "localappdata", "temp"])
    mkdirSync(join(base, shell), { recursive: true });
  const env: Env = {
    vars: {
      PRODUCT_NAME: "FRIDAY",
      INSTDIR: instdir,
      FridayUnRoot: "",
      FridayUnMode: "",
      PROFILE: join(base, "profile"),
      APPDATA: join(base, "appdata"),
      LOCALAPPDATA: join(base, "localappdata"),
      TEMP: join(base, "temp"),
      SYSDIR: join(base, "sysdir"),
    },
    // Setup marks a folder it made (or found to be FRIDAY's own) in OwnedRoot: only a marked folder is erased as a whole.
    reg: {
      "Software\\FRIDAY\\WorkspacePath": root,
      "Software\\FRIDAY\\InstallPath": instdir,
      "Software\\FRIDAY\\OwnedRoot": root,
    },
    deferred: [],
  };
  return { base, root, instdir, env };
}

/** PowerShell 7 where this machine has it (PATH, FRIDAY_PWSH, or a FRIDAY_PWSH_PREFIX/<version>/pwsh install). */
function findPwsh(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  if (hasCommand("pwsh")) return "pwsh";
  const prefix = process.env["FRIDAY_PWSH_PREFIX"];
  if (prefix && existsSync(prefix))
    for (const version of readdirSync(prefix)) {
      const exe = join(prefix, version, "pwsh");
      if (existsSync(exe)) return exe;
    }
  return null;
}
const pwsh = findPwsh();

/** The registry of a folder Setup ADOPTED (found with files in it): no OwnedRoot, the adoption and what it already held. */
function adopt(env: Env, root: string, before = ","): void {
  delete env.reg["Software\\FRIDAY\\OwnedRoot"];
  env.reg["Software\\FRIDAY\\AdoptedRoot"] = root;
  env.reg["Software\\FRIDAY\\AdoptedPreexisting"] = before;
}

describe("single-root install layout", () => {
  it("puts the program in <root>/App and every data folder beside it", () => {
    expect(contract.PROGRAM_FOLDER).toBe("app");
    expect(contract.FOLDERS.app.aliases).toContain("App");
    // The program folder is never a data store — Setup replaces it wholesale.
    expect(contract.FOLDERS.app.children).toEqual([]);
    for (const name of ["database", "memory", "models", "config"])
      expect(contract.NAMES).toContain(name);
  });

  it("asks one folder question and derives the program folder from the answer", () => {
    expect(nsh).toContain("Where should FRIDAY live?");
    expect(nsh).toContain('StrCpy $INSTDIR "$FridayRoot\\${FRIDAY_APP_DIR}"');
    // The official program folder stays <root>\App; FRIDAY Test gets <root>\TestApp, so installing or removing Test
    // never touches the official program files (the two products share only the FRIDAY folder's resources).
    expect(nsh).toMatch(
      /!if "\$\{PRODUCT_NAME\}" == "FRIDAY Test"\r?\n\s+!define FRIDAY_APP_DIR "TestApp"[\s\S]*?!define FRIDAY_APP_TAIL "-8"\r?\n!else\r?\n\s+!define FRIDAY_APP_DIR "App"[\s\S]*?!define FRIDAY_APP_TAIL "-4"\r?\n!endif/,
    );
    // The installer smoke looks for the program where the installer puts it, for each product (FRIDAY Test Build
    // run 4 failed because the smoke still looked in <root>\\App after Test moved to <root>\\TestApp).
    const smoke = readFileSync(join(projectRoot, "scripts", "windows-installer-smoke.ps1"), "utf8");
    expect(smoke).toContain(
      '$appFolder = if ($Product -eq "FRIDAY Test") { "TestApp" } else { "App" }',
    );
    expect(smoke).toContain("$installDir = Join-Path $rootDir $appFolder");
    expect(smoke).not.toMatch(/\$installDir = Join-Path \$rootDir "App"/);
    // Defined for both passes: before the installer-only block, so the uninstaller pass sees it too.
    expect(nsh.indexOf('!define FRIDAY_APP_DIR "App"')).toBeLessThan(
      nsh.indexOf("!ifndef BUILD_UNINSTALLER"),
    );
    // No code line hard-codes the program folder any more.
    const code = nsh.split(/\r?\n/).filter((line) => !line.trim().startsWith(";"));
    expect(code.filter((line) => /"\\App"|\\App"|" -4$|" "" -4$/.test(line))).toEqual([]);
    expect(nsh).not.toContain("$FridayDataDir");
  });
});

describe("uninstall executed against a real folder tree", () => {
  it("keep mode removes only <root>/App and leaves all data byte-for-byte", () => {
    const { root, instdir, env } = buildInstall();
    runNsis(macroBody("customUnInstall"), env);
    // electron-builder's uninstall section ends with this unconditional line.
    rmSync(instdir, { recursive: true, force: true });

    expect(existsSync(instdir)).toBe(false);
    for (const folder of ["database", "memory", "models", "config", "agents", "skills"]) {
      expect(existsSync(join(root, folder, "user-content"))).toBe(true);
      expect(readFileSync(join(root, folder, "user-content"), "utf8")).toBe(folder);
    }
    expect(existsSync(root)).toBe(true);
    // The pointer survives so a later Setup reuses exactly this folder.
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    // The retrying sweeper also runs after a keep uninstall, for the program folder only: never the data root.
    expect(env.deferred).toEqual([instdir]);
    expect(env.sweepEnv).toEqual({
      FRIDAY_SWEEP_APP: instdir,
      FRIDAY_SWEEP_ROOT: "",
      FRIDAY_SWEEP_EMPTY: "",
      FRIDAY_SWEEP_FORGET: "",
    });
  });

  it("an update's old uninstaller (keep mode) starts no sweeper and keeps the pointers to the program it leaves", () => {
    const { instdir, env } = buildInstall();
    env.vars["__updated"] = "1";
    env.reg["Software\\FRIDAY\\PythonSetupPending"] = "runtime-repair-1";
    env.reg["Software\\FRIDAY\\LastInstallMode"] = "installed-or-repaired";
    runNsis(macroBody("customUnInstall"), env);
    expect(env.deferred).toEqual([]);
    expect(env.sweepEnv).toBeUndefined();
    expect(env.reg["Software\\FRIDAY\\InstallPath"]).toBe(instdir);
    expect(env.reg["Software\\FRIDAY\\PythonSetupPending"]).toBe("runtime-repair-1");
    expect(env.reg["Software\\FRIDAY\\LastInstallMode"]).toBe("installed-or-repaired");
  });

  it("delete mode removes the entire root, program folder included", () => {
    const { root, instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    // The detached sweeper finishes the job once the uninstaller exits.
    sweepLater(env);

    expect(env.deferred).toContain(instdir);
    expect(existsSync(root)).toBe(false);
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY"))).toEqual([]);
  });

  it("delete mode never erases a stale pointer to a user folder or to an unmarked folder, and erases a marked one", () => {
    for (const named of [false, true]) {
      const { base, instdir, env } = buildInstall();
      const documents = join(base, "profile", "Documents");
      const plain = join(base, "profile", "Projects");
      for (const folder of [documents, plain]) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "mine.txt"), "the owner's file");
      }
      env.vars["DOCUMENTS"] = documents;
      env.vars["FridayUnMode"] = "delete";
      // A pointer left over, or edited, so that it names a folder FRIDAY never made: the shell folder and a plain one.
      for (const stale of [documents, plain]) {
        env.reg["Software\\FRIDAY\\WorkspacePath"] = stale;
        env.vars["FridayUnRoot"] = named ? stale : "";
        runNsis(macroBody("customUnInstall"), env);
        expect(readFileSync(join(stale, "mine.txt"), "utf8"), `${named} ${stale}`).toBe(
          "the owner's file",
        );
        // The program folder itself is still removed, so a failed pointer never keeps the uninstall from finishing.
        expect(env.deferred, `${named} ${stale}`).not.toContain(stale);
      }
      // A workspace.json, a database folder or the program folder as a child are not marks: Downloads or a project
      // adopted as the root has all of them after the first run.
      env.reg["Software\\FRIDAY\\AdoptedRoot"] = plain;
      env.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",";
      writeFileSync(join(plain, "workspace.json"), "{}");
      mkdirSync(join(plain, "database"), { recursive: true });
      writeFileSync(join(plain, "database", "friday.sqlite3"), "db");
      mkdirSync(join(plain, "App"), { recursive: true });
      env.vars["INSTDIR"] = join(plain, "App");
      env.reg["Software\\FRIDAY\\WorkspacePath"] = plain;
      env.vars["FridayUnRoot"] = named ? plain : "";
      runNsis(macroBody("customUnInstall"), env);
      expect(readFileSync(join(plain, "mine.txt"), "utf8"), `${named} shape only`).toBe(
        "the owner's file",
      );
      expect(readFileSync(join(plain, "workspace.json"), "utf8"), `${named} shape only`).toBe("{}");
      expect(existsSync(join(plain, "database")), `${named} own folder`).toBe(false);
      // The same folder, once it carries the mark Setup writes, is FRIDAY's own folder: everything of hers goes. The owner's
      // file stays, and the folder around it, until he says yes to the question that names it (FridayUnKeepOthers "0").
      env.reg["Software\\FRIDAY\\OwnedRoot"] = plain;
      env.reg["Software\\FRIDAY\\WorkspacePath"] = plain;
      env.vars["FridayUnRoot"] = named ? plain : "";
      runNsis(macroBody("customUnInstall"), env);
      sweepLater(env);
      expect(
        existsSync(join(plain, "workspace.json")),
        `${named} marked: FRIDAY's own root file`,
      ).toBe(false);
      expect(readFileSync(join(plain, "mine.txt"), "utf8"), `${named} marked: his file`).toBe(
        "the owner's file",
      );
      env.reg["Software\\FRIDAY\\OwnedRoot"] = plain;
      env.reg["Software\\FRIDAY\\WorkspacePath"] = plain;
      env.vars["FridayUnRoot"] = named ? plain : "";
      env.vars["FridayUnKeepOthers"] = "0";
      runNsis(macroBody("customUnInstall"), env);
      sweepLater(env);
      expect(
        existsSync(join(plain, "mine.txt")),
        `${named} marked: his file goes with the folder`,
      ).toBe(false);
      rmSync(env.vars["INSTDIR"] ?? "", { recursive: true, force: true });
      sweepLater(env);
      expect(existsSync(plain), `${named} marked: the whole folder is gone`).toBe(false);
    }
  });

  it("a mark that names another folder marks nothing here, and a mark spelled differently still marks the same folder", () => {
    const other = buildInstall();
    other.env.reg["Software\\FRIDAY\\OwnedRoot"] = join(other.base, "Elsewhere");
    other.env.reg["Software\\FRIDAY\\AdoptedRoot"] = other.root;
    other.env.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",";
    other.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), other.env);
    expect(existsSync(join(other.root, "database", "user-content"))).toBe(false);
    expect(existsSync(other.root)).toBe(true);
    const spelled = buildInstall();
    spelled.env.reg["Software\\FRIDAY\\OwnedRoot"] = `${spelled.root}${sep}${sep}.${sep}`;
    spelled.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), spelled.env);
    sweepLater(spelled.env);
    rmSync(spelled.instdir, { recursive: true, force: true });
    expect(existsSync(spelled.root)).toBe(false);
  });

  it("an unmarked folder loses only FRIDAY's own data folders, never the folder, the files or the other folders in it", () => {
    const { root, instdir, env } = buildInstall();
    adopt(env, root);
    for (const keep of ["Taxes", "src", "documents"]) {
      mkdirSync(join(root, keep), { recursive: true });
      writeFileSync(join(root, keep, "mine.txt"), keep);
    }
    writeFileSync(join(root, "notes.txt"), "the owner's note");
    for (const own of ["conversations", "brain-data", "security", "voices", "runtime"]) {
      mkdirSync(join(root, own), { recursive: true });
      writeFileSync(join(root, own, "x"), own);
    }
    env.vars["FridayUnMode"] = "delete";
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);

    expect(existsSync(root)).toBe(true);
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("the owner's note");
    for (const keep of ["Taxes", "src", "documents"])
      expect(readFileSync(join(root, keep, "mine.txt"), "utf8"), keep).toBe(keep);
    // Folders FRIDAY itself fills are gone; shared folders of the contract (config, agents, skills) are not named.
    for (const own of [
      "database",
      "memory",
      "models",
      "conversations",
      "brain-data",
      "security",
      "voices",
      "runtime",
    ])
      expect(existsSync(join(root, own)), own).toBe(false);
    for (const shared of ["config", "agents", "skills"])
      expect(existsSync(join(root, shared, "user-content")), shared).toBe(true);
    // The sweeper is given the program folder only, and the stop script is not asked to release the folder.
    expect(env.deferred).toEqual([instdir]);
    expect(env.sweepEnv).toEqual({
      FRIDAY_SWEEP_APP: instdir,
      FRIDAY_SWEEP_ROOT: "",
      FRIDAY_SWEEP_EMPTY: "",
      FRIDAY_SWEEP_FORGET: "",
    });
    expect(env.ran.join("\n")).not.toContain("ReleaseRoot");
  });

  it("a marked folder is released and swept as a whole, as before", () => {
    const { root, instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    const script = join(instdir, "resources", "installer", "build");
    mkdirSync(script, { recursive: true });
    writeFileSync(join(script, "close-friday.ps1"), "param()");
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    expect(env.ran).toHaveLength(1);
    expect(env.ran[0]).toContain(`-ReleaseRoot "${root}"`);
    // An owned root that Delete all removed whole is handed to the sweeper to be removed recursively, so nothing is left.
    expect(env.sweepEnv).toEqual({
      FRIDAY_SWEEP_APP: instdir,
      FRIDAY_SWEEP_ROOT: root,
      FRIDAY_SWEEP_EMPTY: "",
      FRIDAY_SWEEP_FORGET: "",
    });
  });

  it("hands the helpers the folder as Windows spells it: a pointer with a trailing backslash is passed without it", () => {
    const { root, instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    env.reg["Software\\FRIDAY\\WorkspacePath"] = `${root}${sep}`;
    env.vars["FridayUnRoot"] = "";
    makeCheckout(root);
    const script = join(instdir, "resources", "installer", "build");
    mkdirSync(script, { recursive: true });
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    expect(env.ran).toHaveLength(1);
    // A quoted argument that ends in a backslash would swallow its closing quote and everything after it.
    expect(env.ran[0]).toContain(`-Root "${root}"`);
    expect(env.ran[0]).not.toMatch(/\\"\s*'?$/);
  });

  it("a Git folder that is not FRIDAY's source (no build script) is not a checkout: its data folder survives, named folders do not", () => {
    for (const marked of [false, true]) {
      const { root, instdir, env } = buildInstall();
      if (!marked) adopt(env, root);
      mkdirSync(join(root, ".git"), { recursive: true });
      writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main");
      for (const keep of [
        "data",
        "projects",
        "library",
        "workspace",
        "downloads",
        "logs",
        "cache",
        "state",
      ]) {
        mkdirSync(join(root, keep), { recursive: true });
        writeFileSync(join(root, keep, "mine.txt"), keep);
      }
      env.vars["FridayUnMode"] = "delete";
      env.ran = [];
      runNsis(macroBody("customUnInstall"), env);
      rmSync(instdir, { recursive: true, force: true });
      sweepLater(env);
      // The broad source cleaner never runs for a repository that is not FRIDAY's own.
      expect(env.ran.join("\n"), `marked ${marked}`).not.toContain("remove-source-root-data.ps1");
      if (!marked) {
        expect(readFileSync(join(root, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main");
        for (const keep of [
          "data",
          "projects",
          "library",
          "workspace",
          "downloads",
          "logs",
          "cache",
          "state",
        ])
          expect(readFileSync(join(root, keep, "mine.txt"), "utf8"), keep).toBe(keep);
        expect(existsSync(join(root, "database"))).toBe(false);
      } else {
        // In a folder FRIDAY itself marked as its own everything of hers goes. A Git folder without FRIDAY's source around it is
        // no name of hers: it stays, and is named, until the owner says yes to the question about it.
        rmSync(instdir, { recursive: true, force: true });
        expect(readFileSync(join(root, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main");
        expect(env.boxes!.at(-1)).toMatch(/not FRIDAY's, so they stay in:[\s\S]*\.git/);
        for (const gone of ["data", "projects", "library", "downloads", "state", "database"])
          expect(existsSync(join(root, gone)), gone).toBe(false);
      }
    }
  });

  it("a link inside an unmarked folder is never followed or deleted through", () => {
    const { base, root, instdir, env } = buildInstall();
    adopt(env, root);
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "precious.txt"), "not FRIDAY's");
    rmSync(join(root, "memory"), { recursive: true, force: true });
    symlinkSync(elsewhere, join(root, "memory"), "dir");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    expect(readFileSync(join(elsewhere, "precious.txt"), "utf8")).toBe("not FRIDAY's");
    // The ordinary data folders beside it were removed.
    expect(existsSync(join(root, "database"))).toBe(false);
    const fn = functionBody("un.FridayRemoveOwnFolder");
    expect(fn).toContain("GetFileAttributesW");
    expect(fn).toContain("IntOp $R1 $R1 & 1024");
  });

  it("a data folder that was in the adopted folder before FRIDAY came stays; the others go", () => {
    const { root, instdir, env } = buildInstall();
    delete env.reg["Software\\FRIDAY\\OwnedRoot"];
    env.reg["Software\\FRIDAY\\AdoptedRoot"] = root;
    env.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",models,database,";
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    for (const kept of ["models", "database"])
      expect(readFileSync(join(root, kept, "user-content"), "utf8"), kept).toBe(kept);
    expect(existsSync(join(root, "memory"))).toBe(false);
    // The list is read whole-word: "model" or "data" would not protect "models" or "database".
    expect(functionBody("un.FridayRemoveOwnFolder")).toContain('w ",$FridayUnPath,"');
  });

  it("an unmarked source checkout never reaches the broad cleaner: only the named folders that were not there before go", () => {
    const { root, instdir, env } = buildInstall();
    makeCheckout(root);
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main");
    mkdirSync(join(root, "runtime"), { recursive: true });
    writeFileSync(join(root, "runtime", "python.exe"), "py");
    adopt(env, root, ",models,database,");
    env.vars["FridayUnMode"] = "delete";
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    // The broad cleaner (25 folders and the config state) never runs: the helper is handed exactly the named folders that
    // were not there before, and nothing else in the checkout.
    const helper = env.ran.filter((l) => l.includes("remove-source-root-data.ps1"));
    expect(helper).toHaveLength(1);
    expect(helper[0]).toContain(`-Root "${root}" -Folders "memory,runtime,"`);
    for (const kept of ["models", "database", "config", "agents", "skills"])
      expect(readFileSync(join(root, kept, "user-content"), "utf8"), kept).toBe(kept);
    expect(readFileSync(join(root, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main");
    expect(existsSync(join(root, "scripts", "build-windows.cmd"))).toBe(true);
    expect(env.deferred).toEqual([instdir]);
  });

  it("an unmarked folder with no record of what it held before FRIDAY came keeps every data folder in it", () => {
    // A pointer the app or the CMD script rewrote to a folder Setup never adopted (a checkout, a project), or an adoption
    // record that names another folder: nothing tells which data folders are FRIDAY's, so none is deleted.
    for (const record of ["none", "elsewhere"]) {
      const { base, root, instdir, env } = buildInstall();
      delete env.reg["Software\\FRIDAY\\OwnedRoot"];
      if (record === "elsewhere") adopt(env, join(base, "Elsewhere"));
      env.vars["FridayUnMode"] = "delete";
      runNsis(macroBody("customUnInstall"), env);
      rmSync(instdir, { recursive: true, force: true });
      for (const folder of ["database", "memory", "models", "config"])
        expect(
          readFileSync(join(root, folder, "user-content"), "utf8"),
          `${record} ${folder}`,
        ).toBe(folder);
      expect(env.deferred, record).toEqual([instdir]);
      // What stayed is named to the owner, and the pointer to it stays, so nothing is orphaned.
      expect(env.reg["Software\\FRIDAY\\WorkspacePath"], record).toBe(root);
      expect(env.boxes ?? [], record).toHaveLength(1);
      expect(env.boxes![0], record).toMatch(/Kept in it: memory, database, models,/);
    }
  });

  it("a delete-all that leaves FRIDAY's folders behind keeps the pointer and the app's data, and names what stayed", () => {
    const { root, instdir, env } = buildInstall();
    adopt(env, root, ",models,");
    env.reg["Software\\FRIDAY\\PythonSetupPending"] = "runtime-repair-1";
    const userData = join(env.vars["APPDATA"]!, "FRIDAY");
    mkdirSync(userData, { recursive: true });
    writeFileSync(join(userData, "settings.json"), "{}");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    expect(existsSync(join(root, "memory"))).toBe(false);
    expect(readFileSync(join(root, "models", "user-content"), "utf8")).toBe("models");
    // The pointer and the adoption record stay, so a later Setup or the owner still finds the folder; the program's values go.
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    expect(env.reg["Software\\FRIDAY\\AdoptedRoot"]).toBe(root);
    expect(env.reg["Software\\FRIDAY\\AdoptedPreexisting"]).toBe(",models,");
    expect(env.reg["Software\\FRIDAY\\InstallPath"]).toBeUndefined();
    expect(env.reg["Software\\FRIDAY\\PythonSetupPending"]).toBeUndefined();
    expect(existsSync(join(userData, "settings.json"))).toBe(true);
    expect(env.boxes ?? []).toHaveLength(1);
    expect(env.boxes![0]).toContain("/SD IDOK");
    expect(env.boxes![0]).toContain(root);
    expect(env.boxes![0]).toMatch(/Kept in it: models, your other files/);
    expect(env.boxes![0]).not.toContain("Nothing of FRIDAY");
    // The same facts go to the uninstall list as short lines: the folder alone, then one line per kept item.
    const log = env.details ?? [];
    const at = log.indexOf("Kept in:");
    expect(log.slice(at, at + 5)).toEqual([
      "Kept in:",
      `  ${root}`,
      "  - models",
      "  - your other files and FRIDAY's settings",
      "FRIDAY's pointer to the folder was kept.",
    ]);
    // The complete-removal line is written only where the whole key goes.
    const body = macroBody("customUnInstall");
    const nothing = body.indexOf("Nothing of FRIDAY is left");
    expect(nothing).toBeGreaterThan(-1);
    expect(body.lastIndexOf('DeleteRegKey HKCU "Software\\FRIDAY"', nothing)).toBeGreaterThan(
      body.lastIndexOf("$FridayUnKept", nothing),
    );
  });

  it("a source checkout's data folders are emptied by the helper, which keeps the placeholders Git tracks", () => {
    // S2: the CMD checkout is the FRIDAY folder. Its eight data folders are tracked as .gitkeep skeletons, the owner's chats
    // and database are real data in them, and models holds tracked source (so it was there before and stays).
    const { root, instdir, env } = buildInstall();
    makeCheckout(root);
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main");
    for (const folder of ["memory", "conversations", "brain-data", "database", "memory/archived"]) {
      mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(join(root, folder, ".gitkeep"), "");
    }
    writeFileSync(join(root, "memory", "archived", "chat.db"), "the owner's chat");
    mkdirSync(join(root, "models", "cloud"), { recursive: true });
    writeFileSync(join(root, "models", "cloud", "index.ts"), "export {}");
    adopt(env, root, ",models,");
    env.vars["FridayUnMode"] = "delete";
    env.ran = [];
    if (pwsh) env.vars["__pwsh"] = pwsh;
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    const helper = env.ran.filter((l) => l.includes("remove-source-root-data.ps1"));
    expect(helper).toHaveLength(1);
    expect(helper[0]).toContain('-Folders "memory,conversations,brain-data,database,"');
    // No folder of a checkout is removed with RMDir /r: the tracked placeholders stay.
    expect(existsSync(join(root, "memory", ".gitkeep"))).toBe(true);
    expect(readFileSync(join(root, "models", "cloud", "index.ts"), "utf8")).toBe("export {}");
    expect(readFileSync(join(root, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main");
    if (pwsh) {
      // Run for real: the owner's data in them is gone, every placeholder and all source stay.
      expect(existsSync(join(root, "memory", "archived", "chat.db"))).toBe(false);
      expect(existsSync(join(root, "memory", "archived", ".gitkeep"))).toBe(true);
      expect(existsSync(join(root, "database", "user-content"))).toBe(false);
      expect(existsSync(join(root, "database", ".gitkeep"))).toBe(true);
      expect(readFileSync(join(root, "models", "user-content"), "utf8")).toBe("models");
      expect(existsSync(join(root, "scripts", "build-windows.cmd"))).toBe(true);
    }
  });

  it("an adoption record that is not a list (empty, or not starting with a comma) is no record: every data folder stays", () => {
    for (const record of ["", "models", undefined]) {
      const { root, instdir, env } = buildInstall();
      adopt(env, root);
      if (record === undefined) delete env.reg["Software\\FRIDAY\\AdoptedPreexisting"];
      else env.reg["Software\\FRIDAY\\AdoptedPreexisting"] = record;
      env.vars["FridayUnMode"] = "delete";
      runNsis(macroBody("customUnInstall"), env);
      rmSync(instdir, { recursive: true, force: true });
      for (const folder of ["database", "memory", "models"])
        expect(existsSync(join(root, folder, "user-content")), `${String(record)} ${folder}`).toBe(
          true,
        );
    }
  });

  it("a FRIDAY folder that is FRIDAY's own app-data folder is never swept with its app data", () => {
    // An adopted root at %LOCALAPPDATA%\\FRIDAY, %LOCALAPPDATA%\\Programs\\FRIDAY or %APPDATA%\\FRIDAY Test: the delete-all
    // sweep of those folders would take the owner's other files with them right after the dialog said they stay.
    for (const [kind, place] of [
      ["local", (b: string) => join(b, "la", "FRIDAY")],
      ["programs", (b: string) => join(b, "la", "Programs", "FRIDAY")],
      ["test", (b: string) => join(b, "ra", "FRIDAY Test")],
    ] as const) {
      const { base, root, instdir, env } = buildInstall(place);
      env.vars["LOCALAPPDATA"] = join(base, "la");
      env.vars["APPDATA"] = join(base, "ra");
      writeFileSync(join(root, "notes.txt"), "the owner's note");
      adopt(env, root);
      env.vars["FridayUnMode"] = "delete";
      runNsis(macroBody("customUnInstall"), env);
      rmSync(instdir, { recursive: true, force: true });
      expect(readFileSync(join(root, "notes.txt"), "utf8"), kind).toBe("the owner's note");
      expect(readFileSync(join(root, "config", "user-content"), "utf8"), kind).toBe("config");
    }
    // Even a folder FRIDAY owns is never swept by those lines while it is the registered FRIDAY folder or holds it: the
    // whole-folder delete (and the detached sweeper) are the only ways it goes.
    const { base, root, env } = buildInstall((b) => join(b, "la", "FRIDAY"));
    env.vars["LOCALAPPDATA"] = join(base, "la");
    env.vars["FridayUnMode"] = "keep";
    writeFileSync(join(root, "notes.txt"), "kept");
    runNsis(macroBody("customUnInstall"), env);
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("kept");
  });

  it("when anything of FRIDAY stays, the app-data folders stay too", () => {
    const { base, root, instdir, env } = buildInstall();
    adopt(env, root, ",models,");
    for (const folder of ["FRIDAY", "Programs/FRIDAY", "FRIDAY Test"]) {
      mkdirSync(join(env.vars["LOCALAPPDATA"]!, folder), { recursive: true });
      writeFileSync(join(env.vars["LOCALAPPDATA"]!, folder, "state.json"), "{}");
    }
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    for (const folder of ["FRIDAY", "Programs/FRIDAY", "FRIDAY Test"])
      expect(existsSync(join(env.vars["LOCALAPPDATA"]!, folder, "state.json")), folder).toBe(true);
    expect(base).toBeTruthy();
    // A complete removal still sweeps them.
    const owned = buildInstall();
    for (const folder of ["FRIDAY", "Programs/FRIDAY"]) {
      mkdirSync(join(owned.env.vars["LOCALAPPDATA"]!, folder), { recursive: true });
      writeFileSync(join(owned.env.vars["LOCALAPPDATA"]!, folder, "state.json"), "{}");
    }
    owned.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), owned.env);
    for (const folder of ["FRIDAY", "Programs/FRIDAY"])
      expect(existsSync(join(owned.env.vars["LOCALAPPDATA"]!, folder)), folder).toBe(false);
  });

  it("a source-checkout cleanup that did not finish keeps the pointer and says so", () => {
    const { root, env } = buildInstall();
    makeCheckout(root);
    env.vars["FridayUnMode"] = "delete";
    env.vars["__exitCode"] = "3";
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    expect(env.ran.join("\n")).toContain("remove-source-root-data.ps1");
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    expect(env.boxes ?? []).toHaveLength(1);
    expect(env.boxes![0]).toContain("code 3");
  });

  it("is owned only when the mark, the registered folder and the parent of THIS program folder are one folder", () => {
    // The app and the CMD script rewrite WorkspacePath without touching OwnedRoot: mark and pointer naming another
    // folder, even both the same one, never make that folder this uninstaller's to erase.
    const { base, instdir, env } = buildInstall();
    const other = join(base, "OtherFriday");
    for (const folder of ["database", "memory", "models"]) {
      mkdirSync(join(other, folder), { recursive: true });
      writeFileSync(join(other, folder, "user-content"), folder);
    }
    writeFileSync(join(other, "notes.txt"), "not FRIDAY's");
    env.reg["Software\\FRIDAY\\OwnedRoot"] = other;
    env.reg["Software\\FRIDAY\\WorkspacePath"] = other;
    env.vars["FridayUnRoot"] = other;
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    sweepLater(env);
    expect(readFileSync(join(other, "notes.txt"), "utf8")).toBe("not FRIDAY's");
    expect(existsSync(other)).toBe(true);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe("");
    expect(env.deferred).toEqual([instdir]);
    // The pointer that the mark and the program folder agree on is owned: the control case.
    const fine = buildInstall();
    fine.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), fine.env);
    expect(fine.env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe(fine.root);
    expect(fine.env.sweepEnv?.["FRIDAY_SWEEP_EMPTY"]).toBe("");
    // A mark that is right but a pointer rewritten to another folder: not owned either.
    const moved = buildInstall();
    moved.env.reg["Software\\FRIDAY\\WorkspacePath"] = other;
    moved.env.vars["FridayUnRoot"] = moved.root;
    moved.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), moved.env);
    expect(moved.env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe("");
  });

  it("a refused delete keeps the pointer and the app's user data, says so, and does not claim a complete removal", () => {
    for (const kind of ["downloads", "pictures", "onedrive", "programdata", "public", "drive"]) {
      const { base, instdir, env } = buildInstall();
      const folder =
        kind === "drive"
          ? "D"
          : kind === "programdata"
            ? join(base, "ProgramData")
            : kind === "public"
              ? join(base, "Public")
              : join(
                  base,
                  "profile",
                  kind === "onedrive"
                    ? "OneDrive"
                    : kind === "downloads"
                      ? "Downloads"
                      : "Pictures",
                );
      if (kind !== "drive") {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "mine.txt"), "the owner's file");
      }
      env.vars["ENV_ProgramData"] = join(base, "ProgramData");
      env.vars["ENV_PUBLIC"] = join(base, "Public");
      env.vars["FridayUnMode"] = "delete";
      env.reg["Software\\FRIDAY\\WorkspacePath"] = folder;
      env.vars["FridayUnRoot"] = folder;
      const userData = join(env.vars["APPDATA"]!, "FRIDAY");
      mkdirSync(userData, { recursive: true });
      writeFileSync(join(userData, "settings.json"), "{}");
      runNsis(macroBody("customUnInstall"), env);
      if (kind !== "drive")
        expect(readFileSync(join(folder, "mine.txt"), "utf8"), kind).toBe("the owner's file");
      expect(env.reg["Software\\FRIDAY\\WorkspacePath"], kind).toBe(folder);
      expect(existsSync(join(userData, "settings.json")), kind).toBe(true);
      expect(env.boxes ?? [], kind).toHaveLength(1);
      expect(env.boxes![0], kind).toContain("/SD IDOK");
      expect(env.boxes![0], kind).toContain("never delete");
      // The program folder is still swept; the refused folder never is.
      expect(env.deferred, kind).toEqual([instdir]);
    }
  });

  it("a delete that was not refused still removes the pointer and says nothing about a refusal", () => {
    const { env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY"))).toEqual([]);
    expect(env.boxes ?? []).toEqual([]);
  });

  it("delete mode on a source checkout keeps the owner's source and Git history and hands the data to the helper", () => {
    const { root, instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    // The FRIDAY folder is also the Git checkout the app was built from.
    makeCheckout(root);
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "app.ts"), "export {}");
    mkdirSync(join(root, "kernel"), { recursive: true });
    writeFileSync(join(root, "kernel", "main.py"), "print('kernel')");
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);

    // Nothing in the script removed the folder or the source in it.
    expect(existsSync(root)).toBe(true);
    expect(readFileSync(join(root, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main");
    expect(readFileSync(join(root, "src", "app.ts"), "utf8")).toBe("export {}");
    expect(readFileSync(join(root, "kernel", "main.py"), "utf8")).toBe("print('kernel')");
    // The data is removed by the helper, which was asked about exactly this folder.
    expect(env.ran).toHaveLength(1);
    expect(env.ran[0]).toContain("remove-source-root-data.ps1");
    expect(env.ran[0]).toContain(`-Root "${root}"`);
    expect(env.deferred).not.toContain(root);
    // The rest of a complete removal still happens.
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY"))).toEqual([]);
  });

  it("delete mode on a source checkout removes the whole folder when the owner chose complete removal", () => {
    const { root, instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    env.vars["FridayUnWipeSource"] = "1";
    makeCheckout(root);
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "app.ts"), "export {}");
    mkdirSync(join(root, "release"), { recursive: true });
    writeFileSync(join(root, "release", "FRIDAY-Setup.exe"), "installer");
    // The stop script ships with the program; the uninstaller runs it only when it is there.
    const stopScript = join(instdir, "resources", "installer", "build");
    mkdirSync(stopScript, { recursive: true });
    writeFileSync(join(stopScript, "close-friday.ps1"), "param()");
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);

    // The folder, the source, the Git history and the build output are all gone, like any FRIDAY folder.
    expect(existsSync(root)).toBe(false);
    expect(env.deferred).toContain(root);
    // Programs running from or standing in the folder were stopped first; the data-only helper never ran.
    expect(env.ran).toHaveLength(1);
    expect(env.ran[0]).toContain("close-friday.ps1");
    expect(env.ran[0]).toContain(`-ReleaseRoot "${root}"`);
    expect(env.ran.join("\n")).not.toContain("remove-source-root-data.ps1");
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY"))).toEqual([]);
  });

  it("a checkout is kept when the choice is unset or 0, as in a silent uninstall", () => {
    for (const wipe of [undefined, "0"]) {
      const { root, instdir, env } = buildInstall();
      env.vars["FridayUnMode"] = "delete";
      if (wipe !== undefined) env.vars["FridayUnWipeSource"] = wipe;
      makeCheckout(root);
      writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main");
      env.ran = [];
      runNsis(macroBody("customUnInstall"), env);
      rmSync(instdir, { recursive: true, force: true });
      sweepLater(env);
      expect(existsSync(join(root, ".git", "HEAD"))).toBe(true);
      expect(env.deferred).not.toContain(root);
    }
  });

  it("a registered folder that is a whole drive is never deleted or released, even in delete mode", () => {
    for (const drive of ["D:\\", "D:", "D"]) {
      const { instdir, env } = buildInstall();
      env.vars["FridayUnMode"] = "delete";
      env.reg["Software\\FRIDAY\\WorkspacePath"] = drive;
      env.ran = [];
      runNsis(macroBody("customUnInstall"), env);
      // No stop script and no sweep for a drive root; only the program folder is the sweeper's target.
      expect(env.ran.join("\n")).not.toContain("ReleaseRoot");
      expect(env.deferred).toEqual([instdir]);
    }
  });

  it("sweeps the program folder and the root through the environment, not the command line", () => {
    const { root, instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    // An owned root removed whole is handed to the sweeper recursively (the sweeper takes what a program still held).
    expect(env.sweepEnv).toEqual({
      FRIDAY_SWEEP_APP: instdir,
      FRIDAY_SWEEP_ROOT: root,
      FRIDAY_SWEEP_EMPTY: "",
      FRIDAY_SWEEP_FORGET: "",
    });
  });

  it("removes only the graphics choice FRIDAY itself wrote, and keeps one the owner made", () => {
    const key = "Software\\Microsoft\\DirectX\\UserGpuPreferences\\$INSTDIR\\FRIDAY.exe";
    for (const [value, kept] of [
      ["GpuPreference=2;", false],
      ["GpuPreference=1;", true],
    ] as const) {
      const { env } = buildInstall();
      env.reg[key] = value;
      runNsis(macroBody("customUnInstall"), env);
      expect(key in env.reg, value).toBe(kept);
    }
  });

  it("a source checkout is also recognised by its build script when there is no .git", () => {
    const { root, instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts", "build-windows.cmd"), "@echo off");
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    expect(existsSync(join(root, "scripts", "build-windows.cmd"))).toBe(true);
    expect(env.ran).toHaveLength(1);
  });

  it("keep mode on a source checkout never calls the helper", () => {
    const { root, instdir, env } = buildInstall();
    makeCheckout(root);
    env.ran = [];
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    expect(env.ran).toEqual([]);
    expect(existsSync(join(root, "database", "user-content"))).toBe(true);
  });

  const RUN = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\\FRIDAY";
  const APPROVED =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run\\FRIDAY";

  it("a real keep uninstall removes the sign-in start entry and the old run's markers, and nothing of the data", () => {
    const { root, instdir, env } = buildInstall();
    env.reg[RUN] = join(instdir, "FRIDAY.exe");
    env.reg[APPROVED] = "02 00 00 00";
    const userData = join(env.vars["APPDATA"]!, "FRIDAY");
    mkdirSync(userData, { recursive: true });
    for (const name of ["gpu-fallback.json", "lifecycle.json", "owned-pids.json", "Local State"]) {
      writeFileSync(join(userData, name), "x");
    }
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });

    expect(env.reg[RUN]).toBeUndefined();
    expect(env.reg[APPROVED]).toBeUndefined();
    for (const name of ["gpu-fallback.json", "lifecycle.json", "owned-pids.json"]) {
      expect(existsSync(join(userData, name)), name).toBe(false);
    }
    // Other files of the app's user-data folder are not this uninstaller's to remove.
    expect(existsSync(join(userData, "Local State"))).toBe(true);
    for (const folder of ["database", "memory", "models", "config", "agents", "skills"]) {
      expect(existsSync(join(root, folder, "user-content"))).toBe(true);
    }
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
  });

  it("the uninstaller an upgrade runs first keeps the sign-in start entry", () => {
    const { instdir, env } = buildInstall();
    env.vars["__updated"] = "1";
    env.reg[RUN] = join(instdir, "FRIDAY.exe");
    env.reg[APPROVED] = "02 00 00 00";
    runNsis(macroBody("customUnInstall"), env);
    expect(env.reg[RUN]).toBe(join(instdir, "FRIDAY.exe"));
    expect(env.reg[APPROVED]).toBe("02 00 00 00");
  });

  it("a delete-all uninstall removes the sign-in entry and its approval flag", () => {
    const { instdir, env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    env.reg[RUN] = join(instdir, "FRIDAY.exe");
    env.reg[APPROVED] = "02 00 00 00";
    runNsis(macroBody("customUnInstall"), env);
    expect(env.reg[RUN]).toBeUndefined();
    expect(env.reg[APPROVED]).toBeUndefined();
  });

  it("rescues data that an older build left inside the program folder", () => {
    const { base, instdir, env } = buildInstall();
    // Pointer from a legacy install: the root sits *inside* $INSTDIR.
    const nested = join(instdir, "data-root");
    mkdirSync(join(nested, "memory"), { recursive: true });
    writeFileSync(join(nested, "memory", "user-content"), "memory");
    env.reg["Software\\FRIDAY\\WorkspacePath"] = nested;

    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });

    const preserved = join(base, "profile", "FRIDAY");
    expect(existsSync(join(preserved, "memory", "user-content"))).toBe(true);
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(preserved);
  });
});

describe("the app-data sweep of an uninstall takes no link, no missing folder, and no folder that is or holds the FRIDAY folder", () => {
  const SWEEP_NAMES = [
    "roaming",
    "local",
    "programs",
    "roamingTest",
    "localTest",
    "cache",
    "updater",
    "bootstrap",
  ] as const;
  type SweepName = (typeof SWEEP_NAMES)[number];
  /** The folders the uninstaller clears with RMDir /r once nothing of FRIDAY is kept, each named as the script spells it. */
  const targetsIn = (base: string): Record<SweepName, string> => ({
    roaming: join(base, "appdata", "FRIDAY"),
    local: join(base, "localappdata", "FRIDAY"),
    programs: join(base, "localappdata", "Programs", "FRIDAY"),
    roamingTest: join(base, "appdata", "FRIDAY Test"),
    localTest: join(base, "localappdata", "FRIDAY Test"),
    cache: join(base, "localappdata", "friday-cache"),
    updater: join(base, "localappdata", "friday-updater"),
    bootstrap: join(base, "temp", "friday-bootstrap"),
  });
  /** Makes each folder real, with a file in it that a sweep would take. */
  const seed = (folders: string[]) => {
    for (const folder of folders) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "state.json"), "{}");
    }
  };
  // The install-files list cannot wrap a line: the refusal is four short lines, the folder alone on the second.
  const SUFFIX = ["It is a link, is not there, or is or holds", "the FRIDAY folder."];
  const refusal = (folder: string) => ["Not sweeping:", `  ${folder}`, ...SUFFIX].join("\n");
  const refusals = (env: Env) => {
    const lines = env.details ?? [];
    return lines.flatMap((line, at) =>
      line === "Not sweeping:" ? [lines.slice(at, at + 4).join("\n")] : [],
    );
  };
  const refused = (env: Env, folder: string) => refusals(env).includes(refusal(folder));
  /** An owned folder (mark, pointer and the program folder's parent agree) at <app-data folder>\data or at the folder itself. */
  const ownedAt = (holder: SweepName, shape: "inside" | "is") =>
    buildInstall((base) =>
      shape === "inside" ? join(targetsIn(base)[holder], "data") : targetsIn(base)[holder],
    );

  it("sweeps every app-data folder of an owned folder elsewhere", () => {
    const { env } = buildInstall();
    const targets = targetsIn(env.vars["PROFILE"]!.replace(/[\\/]profile$/, ""));
    seed(Object.values(targets));
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    for (const [name, folder] of Object.entries(targets))
      expect(existsSync(folder), name).toBe(false);
    // Each folder is swept once. The cache and updater lines run a second time later in the uninstaller and find them
    // gone: a folder that is not there is refused too, so nothing is swept twice and nothing else is refused.
    expect(refusals(env)).toEqual([refusal(targets.cache), refusal(targets.updater)]);
  });

  it("never sweeps an app-data folder that holds the owned FRIDAY folder, and still sweeps the others", () => {
    // The FRIDAY folder sits INSIDE %LOCALAPPDATA%\FRIDAY (or another app-data name): sweeping that folder would take
    // the owner's other files in it along with the app data. Only the owned folder itself goes, by the whole-folder delete.
    for (const holder of ["roaming", "local", "programs", "roamingTest", "localTest"] as const) {
      const { env, root, base } = ownedAt(holder, "inside");
      const targets = targetsIn(base);
      const held = targets[holder];
      seed(Object.values(targets));
      writeFileSync(join(held, "owner-note.txt"), "the owner's note");
      env.vars["FridayUnMode"] = "delete";
      runNsis(macroBody("customUnInstall"), env);
      expect(readFileSync(join(held, "owner-note.txt"), "utf8"), holder).toBe("the owner's note");
      expect(readFileSync(join(held, "state.json"), "utf8"), holder).toBe("{}");
      expect(existsSync(join(root, "database")), `${holder} owned folder erased`).toBe(false);
      expect(refused(env, held), holder).toBe(true);
      for (const [name, other] of Object.entries(targets))
        if (name !== holder && !other.startsWith(held))
          expect(existsSync(other), `${holder} sweeps ${name}`).toBe(false);
    }
  });

  it("an owned folder that is the app-data folder is erased whole, and the sweep that follows finds nothing to take", () => {
    for (const holder of ["roaming", "local", "programs", "roamingTest", "localTest"] as const) {
      const { env, base } = ownedAt(holder, "is");
      const targets = targetsIn(base);
      seed(Object.values(targets).filter((folder) => folder !== targets[holder]));
      env.vars["FridayUnMode"] = "delete";
      runNsis(macroBody("customUnInstall"), env);
      expect(existsSync(join(targets[holder], "database")), holder).toBe(false);
      expect(refused(env, targets[holder]), holder).toBe(true);
      for (const [name, other] of Object.entries(targets))
        if (name !== holder && !other.startsWith(targets[holder]))
          expect(existsSync(other), `${holder} sweeps ${name}`).toBe(false);
    }
  });

  it("refuses a folder that holds the FRIDAY folder, whichever of the two sources that name it says so", () => {
    // $FridayUnRoot (read when the uninstaller starts) and the registered WorkspacePath (read again at the sweep) are
    // compared apart: each alone must keep the cache, updater and bootstrap folders (swept even when the app-data
    // folders are not) out of the sweep when the FRIDAY folder lies inside one of them.
    for (const holder of ["cache", "updater", "bootstrap"] as const)
      for (const source of ["root", "pointer"] as const) {
        const { base, env } = buildInstall();
        const targets = targetsIn(base);
        const held = join(targets[holder], "data");
        const elsewhere = join(base, "Elsewhere");
        const label = `${holder} holds it by the ${source}`;
        mkdirSync(elsewhere, { recursive: true });
        mkdirSync(join(held, "memory"), { recursive: true });
        seed([targets[holder]]);
        writeFileSync(join(targets[holder], "owner-note.txt"), "the owner's note");
        env.vars["FridayUnMode"] = "delete";
        env.vars["FridayUnRoot"] = source === "root" ? held : elsewhere;
        env.reg["Software\\FRIDAY\\WorkspacePath"] = source === "root" ? elsewhere : held;
        runNsis(macroBody("customUnInstall"), env);
        expect(readFileSync(join(targets[holder], "owner-note.txt"), "utf8"), label).toBe(
          "the owner's note",
        );
        expect(existsSync(join(held, "memory")), label).toBe(true);
        expect(refused(env, targets[holder]), label).toBe(true);
      }
  });

  it("never sweeps a link, and never follows it into the folder it names", () => {
    for (const name of SWEEP_NAMES) {
      const { env, base } = buildInstall();
      const targets = targetsIn(base);
      const named = join(base, "Elsewhere");
      mkdirSync(named, { recursive: true });
      writeFileSync(join(named, "theirs.txt"), "not FRIDAY's");
      seed(Object.values(targets).filter((folder) => folder !== targets[name]));
      mkdirSync(join(targets[name], ".."), { recursive: true });
      symlinkSync(named, targets[name], "dir");
      env.vars["FridayUnMode"] = "delete";
      runNsis(macroBody("customUnInstall"), env);
      expect(lstatSync(targets[name]).isSymbolicLink(), name).toBe(true);
      expect(readFileSync(join(named, "theirs.txt"), "utf8"), name).toBe("not FRIDAY's");
      expect(refused(env, targets[name]), name).toBe(true);
    }
  });

  it("leaves a folder that is not there alone and says so", () => {
    const { env, base } = buildInstall();
    const targets = targetsIn(base);
    seed([targets.cache]);
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    for (const name of ["roaming", "local", "programs", "roamingTest", "localTest"] as const) {
      expect(existsSync(targets[name]), name).toBe(false);
      expect(refused(env, targets[name]), name).toBe(true);
    }
    expect(existsSync(targets.cache)).toBe(false);
  });
});

describe("Setup records the folder it was started from, for the app to find a CMD build beside it", () => {
  const install = macroBody("customInstall");
  const SOURCE = "Software\\FRIDAY\\InstallSourceDir";

  it("writes InstallSourceDir = $EXEDIR for each product, except when the update helper starts Setup", () => {
    expect(install).toContain('WriteRegStr HKCU "Software\\FRIDAY" "InstallSourceDir" "$EXEDIR"');
    expect(install).toContain(
      'WriteRegStr HKCU "Software\\FRIDAY Test" "InstallSourceDir" "$EXEDIR"',
    );
    // An update runs from the updater's own download folder: that must not replace the folder Setup came from.
    const at = install.indexOf('"InstallSourceDir"');
    expect(install.lastIndexOf("${IfNot} ${isUpdated}", at)).toBeGreaterThan(
      install.indexOf('"WorkspacePath"'),
    );
    // The registry key is written after the program folder pointer, never before the root is known.
    expect(at).toBeGreaterThan(install.indexOf('"WorkspacePath"'));
  });

  it("is never read by the uninstaller: nothing reads it for a delete", () => {
    expect(nsh).not.toMatch(/ReadReg\w*\s[^\n]*InstallSourceDir/);
    expect(nsh).not.toMatch(/\$\{?InstallSourceDir/);
    // Not a path any RMDir or Delete could take: the only mentions are the two writes and the two removals.
    const mentions = nsh.split(/\r?\n/).filter((l) => l.includes("InstallSourceDir"));
    expect(
      mentions.every(
        (l) => /^\s*(WriteRegStr|DeleteRegValue)\b/.test(l) || l.trim().startsWith(";"),
      ),
    ).toBe(true);
  });

  it("a real keep uninstall forgets it, an update's uninstall keeps it, a delete-all removes the whole key", () => {
    const keep = buildInstall();
    keep.env.reg[SOURCE] = "E:\\Builds\\1.2.5.8";
    runNsis(macroBody("customUnInstall"), keep.env);
    expect(keep.env.reg[SOURCE]).toBeUndefined();
    expect(keep.env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(keep.root);

    const update = buildInstall();
    update.env.vars["__updated"] = "1";
    update.env.reg[SOURCE] = "E:\\Builds\\1.2.5.8";
    runNsis(macroBody("customUnInstall"), update.env);
    expect(update.env.reg[SOURCE]).toBe("E:\\Builds\\1.2.5.8");

    const wipe = buildInstall();
    wipe.env.vars["FridayUnMode"] = "delete";
    wipe.env.reg[SOURCE] = "E:\\Builds\\1.2.5.8";
    runNsis(macroBody("customUnInstall"), wipe.env);
    expect(Object.keys(wipe.env.reg).filter((k) => k.startsWith("Software\\FRIDAY\\"))).toEqual([]);
  });
});

describe("a folder made by a CMD build reads as an existing FRIDAY folder", () => {
  // The report the folder page shows reads the folder through FridayRootScan, which a silent Setup runs too.
  const detect = functionBody("FridayRootScan");
  // The folders named directly and the ones named through the one-line detection macro.
  const probed = [
    ...[...detect.matchAll(/\$FridayRoot\\([^"*\s]+?)\\\*\.\*/g)].map((m) => m[1]!),
    ...[...detect.matchAll(/!insertmacro FridayDetectFolder "([^"]+)"/g)].map((m) => m[1]!),
  ];
  const known = new Set(
    [
      ...(contract.NAMES as string[]).flatMap((name: string) => [
        name,
        ...contract.FOLDERS[name].aliases,
      ]),
      ...(contract.DATA_SUBPATHS as string[]),
    ].map((x: string) => x.replace(/\//g, "\\").toLowerCase()),
  );

  it("recognises the runtime, cache and installer folders and the contract's alias spellings", () => {
    for (const folder of ["runtime", "cache", "installer", "downloads", "updates"]) {
      expect(probed, folder).toContain(folder);
    }
    for (const alias of [
      "db",
      "data\\models",
      "data\\state",
      "cache\\models",
      "resources\\voices",
    ]) {
      expect(probed, alias).toContain(alias);
    }
  });

  it("looks only for folders the storage contract names (a name or an alias), so no folder is invented", () => {
    expect(probed.length).toBeGreaterThan(8);
    for (const folder of probed) expect(known.has(folder.toLowerCase()), folder).toBe(true);
  });

  it("only reports and reuses: detection creates, moves and removes nothing", () => {
    expect(detect).not.toMatch(/\b(CreateDirectory|RMDir|Rename|Delete|CopyFiles)\b/);
    const page = functionBody("FridayRootDetect");
    expect(page).not.toMatch(/\b(CreateDirectory|RMDir|Rename|Delete|CopyFiles)\b/);
    expect(page).toContain("it will be validated and reused, never overwritten");
    // A folder the CMD build made is recognised by its own script, so it is reused as it is.
    expect(detect).toContain("scripts\\build-windows.cmd");
  });
});

describe("no RMDir reaches above the program folder or into a folder the owner chose to keep", () => {
  it("every RMDir targets the program folder's own parts, FRIDAY's caches or - only in delete mode - the root", () => {
    const targets = nsh
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^RMDir\b/.test(l))
      .map((l) => l.replace(/^RMDir\s+(\/r\s+)?(\/REBOOTOK\s+)?/, ""));
    for (const t of targets) {
      expect(t, t).not.toContain("..");
      expect(t, t).not.toMatch(/^"\$INSTDIR"$/);
      // Setup removes nothing of the FRIDAY folder by name but its own safety copy of the program (backup\App.previous).
      // The empty safety-copy folder (plain RMDir, so only when nothing is in it) goes after a successful install.
      if (/^"\$FridayRoot/.test(t))
        expect([
          "$FridayRoot\\backup\\${FRIDAY_APP_DIR}.previous",
          "$FridayRoot\\backup",
        ]).toContain(t.replace(/"/g, ""));
    }
    // The program folder's own safety copy and its restore: every other RMDir on a register path sits in those two functions.
    for (const name of ["FridayAppAside", "FridayAppSettle"]) {
      expect(functionBody(name), name).not.toContain("$FridayRoot\\App\\");
      for (const line of functionBody(name)
        .split(/\r?\n/)
        .filter((l) => /^\s*RMDir\b/.test(l)))
        expect(line.trim(), `${name}: ${line}`).toMatch(/^RMDir \/r "\$R[01](\.partial)?"$/);
    }
    const root = targets.filter((t) => t.startsWith('"$FridayUnRoot'));
    // The whole folder (only for the owner's explicit removal of a source checkout), FRIDAY Test's own profile, and one named
    // entry: a data folder of an unmarked folder (un.FridayRemoveOwnFolder), or one of FRIDAY's own names in a folder it
    // owns (un.FridayEraseOne, called only from un.FridayEraseOwnData), never TestApp, never an unknown entry.
    // Three lines name it: RMDir /r in un.FridayRemoveOwnFolder and in un.FridayEraseOne, and the plain RMDir (no /r)
    // that removes only a link in un.FridayEraseOne.
    expect(root.filter((t) => t === '"$FridayUnRoot\\$FridayUnPath"')).toHaveLength(3);
    const beside = functionBody("un.FridayEraseOne");
    expect(beside).toContain('RMDir /r "$FridayUnRoot\\$FridayUnPath"');
    expect(beside.match(/^\s*RMDir "\$FridayUnRoot\\\$FridayUnPath"\r?$/gm)).toHaveLength(1);
    expect(functionBody("un.FridayRemoveOwnFolder")).toContain(
      'RMDir /r "$FridayUnRoot\\$FridayUnPath"',
    );
    const own = functionBody("un.FridayEraseOwnData");
    expect(own).toContain('${If} ${FileExists} "$FridayUnRoot\\TestApp\\FRIDAY.exe"');
    expect(own).toContain('${OrIf} $FridayUnTestKeep == "1"');
    // It reads the names, closes the list, and hands each of FRIDAY's own to un.FridayEraseOne: no delete of its own.
    expect(own).not.toMatch(/RMDir|Delete/);
    expect(own.indexOf("FindClose")).toBeLessThan(own.indexOf("Call un.FridayEraseOne"));
    expect(own.indexOf("Call un.FridayIsOwnName")).toBeLessThan(own.indexOf("Push $R1", 200));
    expect(nsh.match(/Call un\.FridayEraseOne\b/g)).toHaveLength(1);
    expect(nsh.match(/Call un\.FridayEraseOwnData\b/g)).toHaveLength(1);
    expect([...new Set(root)].sort()).toEqual([
      '"$FridayUnRoot"',
      '"$FridayUnRoot\\$FridayUnPath"',
      // FRIDAY's own leftovers, plain RMDir (empty only): the safety-copy folder and the log folder.
      '"$FridayUnRoot\\backup"',
      '"$FridayUnRoot\\logs"',
      '"$FridayUnRoot\\profiles\\test"',
    ]);
    // That named folder comes only from the macro, which is called with FRIDAY's own data folders and nothing else.
    const named = [...nsh.matchAll(/!insertmacro FridayUnOwnFolder "([^"]+)"/g)].map((m) => m[1]!);
    expect(named.sort()).toEqual(
      [
        "brain-data",
        "conversations",
        "database",
        "memory",
        "models",
        "runtime",
        "security",
        "voices",
      ].sort(),
    );
    for (const folder of named)
      expect(contract.OWNERSHIP.data.concat(["models"]), folder).toContain(folder);
    // A plain RMDir (it removes a folder only when it is empty, or a link itself) is used in three places: the clean-up after
    // a refusal, which walks up from the program folder with that one line, and the link branch of the Delete all beside
    // FRIDAY Test, which removes a junction without walking it, and the link walk before every recursive delete.
    const plain = nsh
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^RMDir\s+"/.test(l));
    expect(plain).toEqual([
      'RMDir "$R1"',
      'RMDir "$R0\\friday-write-probe"',
      'RMDir "$FridayRoot\\backup"',
      // The link-only removal of the walk that runs before every recursive delete (un.FridayUnlinkNested).
      'RMDir "$R4\\$R1"',
      'RMDir "$FridayUnRoot\\$FridayUnPath"',
      // Empty-only removals of FRIDAY's own leftovers, in file order: the safety-copy folder after Setup, the log folder and the
      // safety-copy folder after Delete all in a folder FRIDAY did not make, and the safety-copy folder after a keep-uninstall.
      'RMDir "$FridayUnRoot\\logs"',
      'RMDir "$FridayUnRoot\\backup"',
      'RMDir "$FridayUnRoot\\backup"',
      // Last of all, once the program folder is gone: the erased folder itself, when it is empty (customRemoveFiles).
      'RMDir "$FridayUnSweep"',
      'RMDir "$FridayUnSweepEmpty"',
    ]);
    expect(functionBody("FridayDropEmptyFolders")).toContain('RMDir "$R1"');
    const besideBody = functionBody("un.FridayEraseOne");
    const linkAt = besideBody.indexOf('RMDir "$FridayUnRoot\\$FridayUnPath"');
    expect(besideBody.lastIndexOf("${Else}", linkAt)).toBeGreaterThan(besideBody.indexOf("& 1024"));
    // The walk's plain RMDir removes only a name whose reparse-point bit is set: a link, never a folder with content.
    const walk = functionBody("un.FridayUnlinkNested");
    const unlinkAt = walk.indexOf('RMDir "$R4\\$R1"');
    expect(unlinkAt).toBeGreaterThan(walk.indexOf("IntOp $R3 $R2 & 1024"));
    expect(walk.lastIndexOf("${If} $R3 != 0", unlinkAt)).toBeGreaterThan(
      walk.indexOf("IntOp $R3 $R2 & 1024"),
    );
    expect(walk).not.toMatch(/RMDir \/r/);
    // The whole-folder delete sits behind the mark test, and behind the owner's confirmed removal of a source checkout.
    const wholeAt = nsh.indexOf('RMDir /r /REBOOTOK "$FridayUnRoot"');
    expect(nsh.lastIndexOf('${If} $FridayUnOwned == "1"', wholeAt)).toBeGreaterThan(
      nsh.lastIndexOf('${If} $FridayUnMode == "delete"', wholeAt),
    );
    const wholeLines = nsh.slice(nsh.lastIndexOf("${If}", wholeAt - 1), wholeAt);
    // Behind the whole flag and the link walk; a source folder reaches it only past the branch that keeps the code.
    expect(wholeLines).toContain('$FridayUnLinkSafe == "1"');
    const flag = nsh.lastIndexOf('${If} $FridayUnWhole == "1"', wholeAt);
    expect(flag).toBeGreaterThan(nsh.lastIndexOf("Call un.FridayListForeign", wholeAt));
    const keepsCode = nsh.lastIndexOf('${AndIf} $FridayUnWipeSource != "1"', wholeAt);
    expect(nsh.slice(keepsCode, wholeAt)).toContain("remove-source-root-data.ps1");
    expect(nsh.match(/^\s*RMDir \/r[^\n]*"\$FridayUnRoot"\r?$/gm)).toHaveLength(1);
    // The whole-root removal sits inside the delete branch, behind the explicit choice.
    const at = nsh.indexOf('RMDir /r /REBOOTOK "$FridayUnRoot"');
    expect(nsh.lastIndexOf('${If} $FridayUnMode == "delete"', at)).toBeGreaterThan(
      nsh.lastIndexOf('${If} $FridayUnMode == "keep"', at),
    );
    // Nothing removes a data folder of the root by name.
    for (const t of targets)
      expect(t, t).not.toMatch(/\\(database|memory|models|config|agents|skills)\b/);
  });
});

describe("the data guard sees through a path spelled to look outside the program folder", () => {
  it("rescues data whose pointer reaches the program folder through a dot segment", () => {
    const { base, root, instdir, env } = buildInstall();
    const nested = join(instdir, "data-root");
    mkdirSync(join(nested, "memory"), { recursive: true });
    writeFileSync(join(nested, "memory", "user-content"), "memory");
    // Starts in the data folder "database", walks back out and into App: it is inside App all the same.
    env.reg["Software\\FRIDAY\\WorkspacePath"] =
      `${root}${sep}database${sep}..${sep}App${sep}data-root`;

    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });

    const preserved = join(base, "profile", "FRIDAY");
    expect(existsSync(join(preserved, "memory", "user-content"))).toBe(true);
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(preserved);
  });

  it("keeps a real FRIDAY folder in the profile and puts the rescued data beside it, in a free name", () => {
    const { base, instdir, env } = buildInstall();
    const nested = join(instdir, "data-root");
    mkdirSync(join(nested, "memory"), { recursive: true });
    writeFileSync(join(nested, "memory", "user-content"), "memory");
    env.reg["Software\\FRIDAY\\WorkspacePath"] = nested;
    for (const name of ["FRIDAY", "FRIDAY-preserved"]) {
      mkdirSync(join(base, "profile", name), { recursive: true });
      writeFileSync(join(base, "profile", name, "mine.txt"), name);
    }

    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });

    const preserved = join(base, "profile", "FRIDAY-preserved-2");
    expect(readFileSync(join(preserved, "memory", "user-content"), "utf8")).toBe("memory");
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(preserved);
    for (const name of ["FRIDAY", "FRIDAY-preserved"]) {
      expect(readFileSync(join(base, "profile", name, "mine.txt"), "utf8")).toBe(name);
      expect(existsSync(join(base, "profile", name, "data-root"))).toBe(false);
    }
  });
});

/* ------------------------------------------------------------------------------------------------------------------
 * A small NSIS machine for the installer pass (customInit, the folder checks, the folder page's leave function) and for
 * the uninstaller's start-up checks. It runs the SHIPPED text on a virtual disk, so "a refused folder writes nothing",
 * "a silent Setup exits with code 2" and "the build folder beside Setup is adopted" are proven outcomes, not text. An
 * instruction it does not know is a hard failure, so no new line of the script can slip past it unrun.
 * ---------------------------------------------------------------------------------------------------------------- */

class NsisAbort extends Error {}
/** Quit: Setup ends at once, with the exit code SetErrorLevel left (no page, no later section). */
class NsisQuit extends Error {}

type Disk = {
  vars: Record<string, string>;
  reg: Record<string, string>;
  /** Process environment variables ReadEnvStr answers from. */
  env: Record<string, string>;
  /** Folders and files that exist, as backslash paths (compared case-insensitively). */
  tree: Set<string>;
  silent: boolean;
  updated: boolean;
  /** The raw command line of the process (GetCommandLineW). */
  cmdline: string;
  /** What the folder page's edit box holds when the page is left. */
  pageText: string;
  /** Answers to the next message boxes, used only when the run is not silent. */
  answers: string[];
  boxes: { text: string; answer: string }[];
  exit: number;
  /** Drive kind by lower-case "d:\" (GetDriveTypeW): 2 removable, 3 fixed, 4 network, 1 not ready. */
  drives: Record<string, number>;
  written: Record<string, string>;
  /** Folders a CreateDirectory made (the customInstall step), and folders a SetOutPath made (electron-builder's .onInit). */
  created: string[];
  made: string[];
  /** 8.3 spellings GetLongPathNameW resolves (lower-case short segment -> long segment). */
  short: Record<string, string>;
  /** Open FindFirst handles: the names still to be handed out. */
  finds: Record<string, string[]>;
  stack: string[];
  /** Free bytes of the drive the folder is on ("unknown": Windows gives no answer); default 1 TB. */
  freeBytes?: string;
  /** True when a file cannot be created in the nearest existing folder above the chosen one. */
  unwritable?: boolean;
  /** The update lock's last write and the clock, as 100 ns file times (see FridayUpdateLockGate). */
  lockWrite?: string;
  now?: string;
  /** True when CopyFiles stops half way (a locked or unreadable file). */
  copyFails?: boolean;
  /** Folder sizes ${GetSize} answers in KB, by lower-case path (default: the number of entries under it). */
  sizes?: Record<string, number>;
  /** The lines the script wrote to the install log with DetailPrint, variables expanded. */
  details?: string[];
  /** The text each page label was given with NSD_SetText, by variable name. */
  pageLabels?: Record<string, string>;
  /** Folders that are links (a junction or a symbolic link): GetFileAttributesW adds the reparse-point bit 1024. */
  links?: string[];
  /** Creation times GetFileTime answers, by lower-case path (a folder made again gets a new one). */
  born?: Record<string, string>;
  /** NTFS file ids (nFileIndexLow) GetFileInformationByHandle answers, by lower-case path; a folder made again gets a new
   * one even when tunnelling hands it the old creation time. The volume serial is VOLUME_SERIAL, the high part 0. */
  fileIds?: Record<string, string>;
  /** NSIS's error flag: ClearErrors clears it, a Rename that fails sets it, ${Errors} reads it. */
  errors?: boolean;
  /** Folders a running program holds open (lower-case path): Windows refuses to rename them or anything above them. */
  locked?: string[];
  /** What GetTickCount answers (milliseconds since Windows started). */
  tick?: string;
};

const VOLUME_SERIAL = "3735928559";
/** Where Setup appends its one-line notes (a refusal, or a check Windows could not answer). */
const NOTE_FILE = "C:\\Users\\owner\\AppData\\Local\\Temp\\friday-setup-refusal.txt";
/** The folder tree without Setup's note file: a refusal changes nothing else. */
const withoutNote = (tree: Iterable<string>) => [...tree].filter((t) => t !== NOTE_FILE).sort();
/** The OwnedRootStamp of a folder: creation time, volume serial, file index high and low, as installer.nsh writes it. */
const stampOf = (born: string, id = "4096") => `${born}-${VOLUME_SERIAL}-0-${id}`;

/** electron-builder's own keys (multiUser.nsh): Software\${APP_GUID} and the Apps & Features entry. A stand-in GUID. */
const APP_GUID = "8a4c2f6e-0b1d-5e7a-9c3f-2d6b8e1a4c70";
const INSTALL_KEY = `Software\\${APP_GUID}`;
const UNINSTALL_KEY = `Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP_GUID}`;
/** The version this Setup writes as DisplayVersion (installer/build/friday-version.nsh). */
const SETUP_VERSION =
  /!define FRIDAY_DISPLAY_VERSION "([^"]+)"/.exec(
    readFileSync(join(projectRoot, "installer/build/friday-version.nsh"), "utf8"),
  )?.[1] ?? "";
/** electron-builder's template, where the keys customInit reads are defined (multiUser.nsh). */
const MULTI_USER = readFileSync(
  join(projectRoot, "node_modules/app-builder-lib/templates/nsis/multiUser.nsh"),
  "utf8",
);
/** The defines electron-builder sets before customInit is inserted, read from its own template. */
const DEFINED = new Set([...MULTI_USER.matchAll(/^!define \/ifndef (\w+)/gm)].map((m) => m[1]!));

/** NSIS's IntCmp reads the leading digits of a value (myatoi). */
const atoi = (value: string): number => Number(/^\d+/.exec(value)?.[0] ?? "0");

/**
 * WordFunc's VersionCompare, step by step as /usr/share/nsis/Include/WordFunc.nsh does it: "0" equal, "1" the first is newer,
 * "2" the second is newer. Parts split at dots; more leading zeros make a part smaller; the rest compares as "1<part>".
 */
function versionCompare(first: string, second: string): string {
  let a = first;
  let b = second;
  for (;;) {
    const da = a.indexOf(".");
    const db = b.indexOf(".");
    let pa = da < 0 ? a : a.slice(0, da);
    let pb = db < 0 ? b : b.slice(0, db);
    a = da < 0 ? "" : a.slice(da + 1);
    b = db < 0 ? "" : b.slice(db + 1);
    if (pa + pb === "") return "0";
    const za = /^0*/.exec(pa)![0].length;
    const zb = /^0*/.exec(pb)![0].length;
    if (za === pa.length) pa = "0";
    if (zb === pb.length) pb = "0";
    if (pa === "0") {
      if (pb === "0") continue;
      return "2";
    }
    if (pb === "0") return "1";
    if (za < zb) return "1";
    if (za > zb) return "2";
    const x = atoi(`1${pa}`);
    const y = atoi(`1${pb}`);
    if (x < y) return "2";
    if (x > y) return "1";
  }
}

const lc = (value: string) => value.toLowerCase();

function addPath(disk: Disk, path: string): void {
  const parts = path.split("\\");
  for (let i = 1; i <= parts.length; i++) disk.tree.add(parts.slice(0, i).join("\\"));
}

const exists = (disk: Disk, path: string): boolean => {
  const p = lc(path.replace(/\\\*\.\*$/, "").replace(/\\$/, ""));
  return [...disk.tree].some((t) => lc(t) === p || lc(t).startsWith(`${p}\\`));
};

/** What Windows' GetFullPathNameW answers for a path (drive and network forms; a relative path becomes absolute). */
function fullPathOf(input: string): string {
  if (!input) return "";
  const p = input.replace(/\//g, "\\");
  let head: string;
  let rest: string;
  const unc = /^\\\\([^\\]+)\\([^\\]+)(.*)$/.exec(p);
  if (unc) {
    head = `\\\\${unc[1]}\\${unc[2]}`;
    rest = unc[3] ?? "";
  } else if (/^[A-Za-z]:/.test(p)) {
    head = p.slice(0, 2);
    rest = p.slice(2);
  } else return `C:\\work\\${p}`;
  const segments: string[] = [];
  for (const part of rest.split(/\\+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") segments.pop();
    else segments.push(part.replace(/[. ]+$/, ""));
  }
  const trailing = /\\$/.test(rest) && segments.length > 0 ? "\\" : "";
  return `${head}\\${segments.join("\\")}${trailing}`;
}

function nshFunction(name: string): string {
  const start = new RegExp(`^Function ${name.replace(/\./g, "\\.")}\\r?$`, "m").exec(nsh);
  if (!start) throw new Error(`Function ${name} is not shipped`);
  const end = nsh.indexOf("\nFunctionEnd", start.index);
  return nsh.slice(start.index + start[0].length, end);
}

function nshMacro(name: string): { params: string[]; body: string } {
  const start = new RegExp(`^!macro ${name}(?=\\s|$)([^\\n]*)$`, "m").exec(nsh);
  if (!start) throw new Error(`!macro ${name} is not shipped`);
  const end = nsh.indexOf("\n!macroend", start.index);
  return {
    params: (start[1] ?? "").trim().split(/\s+/).filter(Boolean),
    body: nsh.slice(start.index + start[0].length, end),
  };
}

function newDisk(over: Partial<Disk> = {}): Disk {
  const disk: Disk = {
    vars: {
      PRODUCT_NAME: "FRIDAY",
      PROFILE: "C:\\Users\\owner",
      DOCUMENTS: "C:\\Users\\owner\\Documents",
      DESKTOP: "C:\\Users\\owner\\Desktop",
      APPDATA: "C:\\Users\\owner\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\owner\\AppData\\Local",
      PROGRAMFILES: "C:\\Program Files (x86)",
      PROGRAMFILES64: "C:\\Program Files",
      WINDIR: "C:\\Windows",
      TEMP: "C:\\Users\\owner\\AppData\\Local\\Temp",
      EXEDIR: "C:\\Users\\owner\\Downloads",
      INSTDIR: "C:\\Users\\owner\\AppData\\Local\\Programs\\FRIDAY",
    },
    reg: {},
    env: { ProgramData: "C:\\ProgramData", PUBLIC: "C:\\Users\\Public" },
    tree: new Set<string>(),
    silent: true,
    updated: false,
    cmdline: '"C:\\Users\\owner\\Downloads\\FRIDAY-Setup.exe" /S',
    pageText: "",
    answers: [],
    boxes: [],
    exit: 0,
    drives: { "c:\\": 3, "d:\\": 3, "e:\\": 2, "z:\\": 4 },
    written: {},
    created: [],
    made: [],
    short: {},
    finds: {},
    stack: [],
    ...over,
  };
  // Folders a refused path points at hold something in real life, so removing an empty one is never the right answer.
  for (const file of [
    "C:\\Users\\owner\\Documents\\letter.docx",
    "C:\\Users\\owner\\Downloads\\FRIDAY-Setup.exe",
    "C:\\Users\\owner\\Desktop\\a.lnk",
    "C:\\Windows\\notepad.exe",
    "C:\\Program Files\\Common Files\\x.dll",
    "C:\\ProgramData\\Microsoft\\x",
    "C:\\Users\\Public\\Documents\\x",
  ])
    addPath(disk, file);
  for (const folder of [
    "C:\\Users\\owner\\Documents",
    "C:\\Users\\owner\\Downloads",
    "C:\\Users\\owner\\Desktop",
    "C:\\Windows",
    "C:\\Program Files",
    "C:\\ProgramData",
    "C:\\Users\\Public",
    "C:\\Users\\owner\\AppData\\Local\\Temp",
    "D:\\",
    "E:\\",
  ])
    addPath(disk, folder);
  // And some are EMPTY on a real PC (a fresh profile's Music, Videos, Pictures): Setup must never take one of them away.
  for (const empty of [
    "C:\\Users\\owner\\Music",
    "C:\\Users\\owner\\Videos",
    "C:\\Users\\owner\\Pictures",
    "D:\\Empty",
  ])
    addPath(disk, empty);
  return disk;
}

/** Runs shipped NSIS text on the disk. Labels, Goto and StrCmp are supported for the functions that loop. */
function runNsh(disk: Disk, text: string): void {
  const expand = (value: string): string =>
    value
      .replace(/\$\\r/g, "\r")
      .replace(/\$\\n/g, "\n")
      .replace(/\$\\t/g, "\t")
      .replace(/\$\\'/g, "'")
      .replace(/\$\\"/g, '"')
      // The program folder of the product being built: FRIDAY Test has its own (TestApp), as the !if at the top defines.
      .replace(
        /\$\{FRIDAY_APP_DIR\}/g,
        disk.vars["PRODUCT_NAME"] === "FRIDAY Test" ? "TestApp" : "App",
      )
      .replace(/\$\{FRIDAY_DEFAULT_ROOT_NAME\}/g, "FRIDAY-AI-ASSISTANT")
      .replace(/\$\{FRIDAY_APP_TAIL\}/g, disk.vars["PRODUCT_NAME"] === "FRIDAY Test" ? "-8" : "-4")
      // The free-space floors are read from the shipped script's own defines.
      .replace(
        /\$\{(FRIDAY_NEED_\w+)\}/g,
        (_all, name: string) => new RegExp(`^!define ${name} (\\d+)`, "m").exec(nsh)?.[1] ?? "",
      )
      .replace(/\$\{FRIDAY_MAIN_APP_DIR\}/g, "App")
      .replace(/\$\{FRIDAY_MAIN_APP_TAIL\}/g, "-4")
      .replace(/\$\{FRIDAY_TEST_APP_DIR\}/g, "TestApp")
      .replace(/\$\{FRIDAY_TEST_APP_TAIL\}/g, "-8")
      .replace(
        /\$\{FRIDAY_DATA_VERSION\}/g,
        disk.vars["PRODUCT_NAME"] === "FRIDAY Test" ? "DataVersionTest" : "DataVersion",
      )
      .replace(/\$\{PRODUCT_NAME\}/g, disk.vars["PRODUCT_NAME"] ?? "")
      .replace(/\$\{PRODUCT_FILENAME\}/g, disk.vars["PRODUCT_NAME"] ?? "")
      .replace(/\$\{NSIS_MAX_STRLEN\}/g, "8192")
      .replace(/\$\{BST_CHECKED\}/g, "1")
      .replace(/\$\{INSTALL_REGISTRY_KEY\}/g, INSTALL_KEY)
      .replace(/\$\{UNINSTALL_REGISTRY_KEY\}/g, UNINSTALL_KEY)
      .replace(/\$\{FRIDAY_DISPLAY_VERSION\}/g, disk.vars["__setupVersion"] ?? SETUP_VERSION)
      .replace(/\$([A-Za-z_]\w*|\d)/g, (_all, name: string) => disk.vars[name] ?? "");
  const arg = (value: string) => expand(value.trim().replace(/^"|"$/g, ""));
  const same = (a: string, b: string) => lc(a) === lc(b);
  /** The folder or file as it is spelled on the disk, or undefined when it is not there. */
  const onDisk = (path: string): string | undefined => {
    const want = lc(path.replace(/\\$/, ""));
    return [...disk.tree].find((t) => lc(t) === want);
  };

  const answer = (spec: { sd: string | undefined }): string => {
    if (disk.silent) return spec.sd ?? "IDOK";
    return disk.answers.shift() ?? spec.sd ?? "IDOK";
  };
  const MB =
    /^MessageBox\s+\S+\s+"(.*?)"(?:\s+\/SD\s+(\w+))?(?:\s+(ID\w+)(?:\s+(\S+))?)?(?:\s+(ID\w+)\s+(\S+))?$/s;
  const box = (
    command: string,
  ): { jump: string | undefined; target: string | undefined; yes: boolean } => {
    const m = MB.exec(command);
    if (!m) throw new Error(`unsupported MessageBox: ${command}`);
    const given = answer({ sd: m[2] });
    disk.boxes.push({ text: expand(m[1]!), answer: given });
    // Two answers may each jump: "IDNO label IDCANCEL label".
    if (m[5] && given === m[5]) return { jump: m[5], target: m[6], yes: true };
    return { jump: m[3], target: m[4], yes: given === m[3] };
  };

  const test = (condition: string): boolean => {
    let m = /^\$\{FileExists\}\s+(.+)$/.exec(condition);
    if (m) return exists(disk, arg(m[1]!));
    if (condition === "${Silent}") return disk.silent;
    if (condition === "${isUpdated}") return disk.updated;
    if (condition === "${Errors}") return disk.errors === true;
    m = /^\$\{Cmd\}\s+`(.+)`$/.exec(condition);
    if (m) return box(m[1]!).yes;
    m = /^(.+?)\s+(==|!=|<=|>=|<|>)\s+(.+)$/.exec(condition);
    if (!m) throw new Error(`unsupported condition: ${condition}`);
    const left = arg(m[1]!);
    const right = arg(m[3]!);
    if (m[2] === "<=") return Number(left) <= Number(right);
    if (m[2] === ">=") return Number(left) >= Number(right);
    if (m[2] === "<") return Number(left) < Number(right);
    if (m[2] === ">") return Number(left) > Number(right);
    return m[2] === "==" ? same(left, right) : !same(left, right);
  };

  const exec = (source: string): void => {
    // A line that ends with " \" continues on the next one (long message texts).
    const lines: string[] = [];
    for (const raw of source.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith(";")) continue;
      const last = lines[lines.length - 1];
      if (last !== undefined && last.endsWith(" \\"))
        lines[lines.length - 1] = `${last.slice(0, -2)} ${line}`;
      else lines.push(line);
    }
    const labels: Record<string, number> = {};
    lines.forEach((line, index) => {
      const label = /^([A-Za-z_]\w*):$/.exec(line);
      if (label) labels[label[1]!] = index;
    });
    let frames: { taken: boolean; active: boolean; dead: boolean }[] = [];
    const live = () => frames.every((f) => f.active);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      let m = /^\$\{(If|IfNot|AndIf|AndIfNot|OrIf|OrIfNot)\}\s+(.+)$/.exec(line);
      if (m) {
        const kind = m[1]!;
        const negate = kind.endsWith("Not");
        if (kind === "If" || kind === "IfNot") {
          // A condition inside a branch that does not run is never evaluated (a message box would be asked).
          if (!live()) frames.push({ taken: true, active: false, dead: true });
          else {
            const value = negate ? !test(m[2]!) : test(m[2]!);
            frames.push({ taken: value, active: value, dead: false });
          }
        } else {
          const frame = frames[frames.length - 1]!;
          const outerLive = frames.slice(0, -1).every((f) => f.active);
          if (!frame.dead && outerLive) {
            // As in NSIS: AndIf is asked only while the chain is true so far, OrIf only while it is false.
            if (kind.startsWith("And") && frame.taken)
              frame.taken = negate ? !test(m[2]!) : test(m[2]!);
            else if (kind.startsWith("Or") && !frame.taken)
              frame.taken = negate ? !test(m[2]!) : test(m[2]!);
            frame.active = frame.taken;
          }
        }
        continue;
      }
      if (line === "${Else}") {
        const frame = frames[frames.length - 1]!;
        frame.active = frame.dead ? false : !frame.taken;
        continue;
      }
      if (line === "${EndIf}") {
        frames.pop();
        continue;
      }
      // A compile-time switch on a define electron-builder sets before customInit is inserted; it nests like ${If}.
      m = /^!ifdef\s+(\w+)$/.exec(line);
      if (m) {
        const on = DEFINED.has(m[1]!);
        frames.push({ taken: on, active: on, dead: false });
        continue;
      }
      // This machine runs the installer pass: a macro defined in the script is defined here.
      m = /^!ifmacrodef\s+(\w+)$/.exec(line);
      if (m) {
        const on = new RegExp(`^!macro ${m[1]!}(?=\\s|$)`, "m").test(nsh);
        frames.push({ taken: on, active: on, dead: false });
        continue;
      }
      if (line === "!else") {
        const frame = frames[frames.length - 1]!;
        frame.active = !frame.taken;
        continue;
      }
      if (line === "!endif") {
        frames.pop();
        continue;
      }
      if (live() && line.startsWith("!error")) throw new Error(`NSIS !error: ${line}`);
      if (!live()) continue;
      if (labels[line.replace(/:$/, "")] !== undefined && line.endsWith(":")) continue;

      m = /^Goto\s+(\w+)$/.exec(line);
      if (m) {
        i = labels[m[1]!]!;
        frames = [];
        continue;
      }
      m = /^StrCmp(S?)\s+(".*?"|\S+)\s+(".*?"|\S+)\s+(\w+)(?:\s+(\w+))?$/.exec(line);
      if (m) {
        // StrCmp is case-insensitive, StrCmpS is not.
        const equal = m[1] ? arg(m[2]!) === arg(m[3]!) : same(arg(m[2]!), arg(m[3]!));
        const target = equal ? m[4]! : m[5];
        // "0" means the next instruction, as in NSIS (a jump of 0 lines).
        if (target && target !== "0") {
          if (labels[target] === undefined) throw new Error(`StrCmp to a missing label: ${line}`);
          i = labels[target]!;
          frames = [];
        }
        continue;
      }
      if (line === "Abort") throw new NsisAbort();
      if (line === "Quit") throw new NsisQuit();
      if (line === "ClearErrors") {
        disk.errors = false;
        continue;
      }
      // Rename moves a folder on the same volume in one step. It fails (and sets the error flag) when the source is not
      // there, the target already is, or a program holds the folder or something inside it open.
      m = /^Rename\s+("[^"]*")\s+("[^"]*")$/.exec(line);
      if (m) {
        const from = arg(m[1]!).replace(/\\$/, "");
        const to = arg(m[2]!).replace(/\\$/, "");
        const held = (disk.locked ?? []).some(
          (l) => l === lc(from) || l.startsWith(`${lc(from)}\\`),
        );
        if (!exists(disk, from) || exists(disk, to) || held) {
          disk.errors = true;
          continue;
        }
        for (const t of [...disk.tree]) {
          if (lc(t) === lc(from) || lc(t).startsWith(`${lc(from)}\\`)) {
            disk.tree.delete(t);
            disk.tree.add(`${to}${t.slice(from.length)}`);
          }
        }
        addPath(disk, to);
        continue;
      }
      m = /^System::Call\s+'Kernel32::GetTickCount\(\)i \.(\w+)'$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = disk.tick ?? "4242";
        continue;
      }
      // The update lock (FridayUpdateLockGate): its text is the "written" entry of the lock's path, its last write is
      // "lockWrite" and the clock "now" (both 100 ns file times), so a test can make it fresh, stale or a hand-over.
      m = /^FileOpen\s+\$(\w+)\s+("[^"]*")\s+r$/.exec(line);
      if (m) {
        const file = arg(m[2]!);
        disk.errors = !exists(disk, file);
        disk.vars[m[1]!] = file;
        continue;
      }
      m = /^FileRead\s+\$(\w+)\s+\$(\w+)(?:\s+(\d+))?$/.exec(line);
      if (m) {
        const text = disk.written[disk.vars[m[1]!]!] ?? "";
        disk.vars[m[2]!] = (text.split("\n")[0] ?? "").slice(0, Number(m[3] ?? 1023));
        continue;
      }
      m = /^System::Call\s+'Shlwapi::StrStrIW\(w (\w+), w "(.*)"\)i \.(\w+)'$/.exec(line);
      if (m) {
        const hay = lc(disk.vars[m[1]!] ?? "");
        disk.vars[m[3]!] = hay.includes(lc(m[2]!)) ? "1" : "0";
        continue;
      }
      m =
        /^System::Call\s+'Kernel32::GetFileTime\(i (\w+), i 0, i 0, \*l \.(\w+)\)i \.(\w+)'$/.exec(
          line,
        );
      if (m) {
        disk.vars[m[2]!] = disk.lockWrite ?? "";
        disk.vars[m[3]!] = disk.lockWrite === undefined ? "0" : "1";
        continue;
      }
      m = /^System::Call\s+'Kernel32::GetSystemTimeAsFileTime\(\*l \.(\w+)\)'$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = disk.now ?? "0";
        continue;
      }
      m = /^System::Int64Op\s+\$(\w+)\s+-\s+\$(\w+)$/.exec(line);
      if (m) {
        disk.stack.push(String(BigInt(disk.vars[m[1]!] || "0") - BigInt(disk.vars[m[2]!] || "0")));
        continue;
      }
      m = /^System::Int64Op\s+\$(\w+)\s+>\s+(\d+)$/.exec(line);
      if (m) {
        disk.stack.push(BigInt(disk.vars[m[1]!] || "0") > BigInt(m[2]!) ? "1" : "0");
        continue;
      }
      m = /^Call\s+([\w.]+)$/.exec(line);
      if (m) {
        exec(nshFunction(m[1]!));
        continue;
      }
      m = /^!insertmacro\s+(\w+)((?:\s+(?:"[^"]*"|\w+))*)$/.exec(line);
      if (m) {
        const macro = nshMacro(m[1]!);
        const given = [...(m[2] ?? "").matchAll(/"([^"]*)"|(\w+)/g)].map((x) => x[1] ?? x[2]!);
        let body = macro.body;
        macro.params.forEach((param, index) => {
          body = body.split(`\${${param}}`).join(given[index] ?? "");
        });
        exec(body);
        continue;
      }
      if (line.startsWith("MessageBox")) {
        const result = box(line);
        if (result.yes && result.target && /^\+\d+$/.test(result.target))
          i += Number(result.target.slice(1)) - 1;
        else if (result.yes && result.target) {
          // "IDYES label": the answer jumps to a label of the same function.
          if (labels[result.target] === undefined)
            throw new Error(`MessageBox jumps to a missing label: ${line}`);
          i = labels[result.target]!;
          frames = [];
        }
        continue;
      }
      // The state of a checkbox on a custom page: the test names it in vars as "STATE_<variable>" ("1" ticked).
      m = /^\$\{NSD_GetState\}\s+\$(\w+)\s+\$(\w+)$/.exec(line);
      if (m) {
        disk.vars[m[2]!] = disk.vars[`STATE_${m[1]!}`] ?? "0";
        continue;
      }
      // When this Setup process started, in the units of a file time; a folder SetOutPath made is younger, any other older.
      m = /^System::Call\s+'Kernel32::GetProcessTimes\(i -1, \*l \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
        line,
      );
      if (m) {
        disk.vars[m[1]!] = disk.vars["__processStart"] ?? "150";
        disk.vars[m[2]!] = "1";
        continue;
      }
      // CreateFileW opens what exists (a handle names it); anything else gives -1.
      m = /^System::Call\s+'Kernel32::CreateFileW\(w (\w+),[^)]*\)i \.(\w+)'$/.exec(line);
      if (m) {
        const found = onDisk(disk.vars[m[1]!] ?? "");
        disk.vars[m[2]!] = found === undefined ? "-1" : `handle:${found}`;
        continue;
      }
      m =
        /^System::Call\s+'Kernel32::GetFinalPathNameByHandleW\(i (\w+), w \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
          line,
        );
      if (m) {
        const real = (disk.vars[m[1]!] ?? "").replace(/^handle:/, "");
        disk.vars[m[2]!] = real ? `\\\\?\\${real}` : "";
        disk.vars[m[3]!] = String(disk.vars[m[2]!]!.length);
        continue;
      }
      m = /^System::Call\s+'Kernel32::GetFileTime\(i (\w+), \*l \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
        line,
      );
      if (m) {
        const real = lc((disk.vars[m[1]!] ?? "").replace(/^handle:/, ""));
        disk.vars[m[2]!] =
          disk.born?.[real] ?? (disk.made.some((f) => lc(f) === real) ? "200" : "100");
        disk.vars[m[3]!] = "1";
        continue;
      }
      if (/^System::Call\s+'Kernel32::CloseHandle\(i \w+\)'$/.test(line)) continue;
      // A 52-byte BY_HANDLE_FILE_INFORMATION buffer: Alloc leaves its address on the stack, Free gives it back.
      m = /^System::Alloc\s+52$/.exec(line);
      if (m) {
        disk.stack.push(`buffer${disk.stack.length}`);
        continue;
      }
      if (/^System::Free\s+\$\w+$/.test(line)) continue;
      m =
        /^System::Call\s+'Kernel32::GetFileInformationByHandle\(i (\w+), i (\w+)\)i \.(\w+)'$/.exec(
          line,
        );
      if (m) {
        disk.vars[`__info:${disk.vars[m[2]!] ?? ""}`] = lc(
          (disk.vars[m[1]!] ?? "").replace(/^handle:/, ""),
        );
        disk.vars[m[3]!] = "1";
        continue;
      }
      // Reads creation time (offset 4), volume serial (28) and file index high (44) and low (48) from that buffer.
      m =
        /^System::Call\s+'\*\$(\w+)\(i, l \.(\w+), l, l, i \.(\w+), i, i, i, i \.(\w+), i \.(\w+)\)'$/.exec(
          line,
        );
      if (m) {
        const real = disk.vars[`__info:${disk.vars[m[1]!] ?? ""}`] ?? "";
        disk.vars[m[2]!] =
          disk.born?.[real] ?? (disk.made.some((f) => lc(f) === real) ? "200" : "100");
        disk.vars[m[3]!] = VOLUME_SERIAL;
        disk.vars[m[4]!] = "0";
        disk.vars[m[5]!] = disk.fileIds?.[real] ?? "4096";
        continue;
      }
      // GetFileAttributesW: 16 for a folder, 32 for a file, -1 for nothing (this disk has no links). A path with something
      // under it is a folder; a leaf is a file when its name has a dot (the tests name every file with one), else an empty folder.
      m = /^System::Call\s+'Kernel32::GetFileAttributesW\(w "(.*)"\)i \.(\w+)'$/.exec(line);
      if (m) {
        const path = arg(`"${m[1]!}"`);
        const found = onDisk(path);
        const folder = [...disk.tree].some((t) => lc(t).startsWith(`${lc(path)}\\`));
        const link = (disk.links ?? []).some((l) => lc(l) === lc(path.replace(/\\$/, "")));
        disk.vars[m[2]!] =
          found === undefined
            ? "-1"
            : link
              ? "1040"
              : folder || !/\./.test(found.split("\\").pop() ?? "")
                ? "16"
                : "32";
        continue;
      }
      // The free space of the drive (GetDiskFreeSpaceExW): bytes, 1 TB unless a test says otherwise; "unknown" fails the call.
      m =
        /^System::Call\s+'Kernel32::GetDiskFreeSpaceExW\(w (\w+), \*l \.(\w+), \*l, \*l\) i \.(\w+)'$/.exec(
          line,
        );
      if (m) {
        const free = disk.freeBytes ?? "1000000000000";
        disk.vars[m[2]!] = free === "unknown" ? "0" : free;
        disk.vars[m[3]!] = free === "unknown" ? "0" : "1";
        continue;
      }
      // ${GetTime} "" "L" ...: the local date and time, fixed so a log line is the same on every run.
      m = /^\$\{GetTime\}\s+""\s+"L"\s+((?:\$\w+\s*)+)$/.exec(line);
      if (m) {
        const names = [...m[1]!.matchAll(/\$(\w+)/g)].map((x) => x[1]!);
        ["06", "12", "2026", "05", "10", "30", "15"].forEach((v, index) => {
          if (names[index]) disk.vars[names[index]!] = v;
        });
        continue;
      }
      m = /^System::Int64Op\s+\$(\w+)\s+\/\s+(\d+)$/.exec(line);
      if (m) {
        disk.stack.push(String(BigInt(disk.vars[m[1]!] || "0") / BigInt(m[2]!)));
        continue;
      }
      // The write probe of FridayRootSpace: a file by that name is made and removed, and is no trace in the folder tree.
      m = /^FileOpen\s+\$(\w+)\s+("[^"]*friday-write-probe\.tmp")\s+w$/.exec(line);
      if (m) {
        disk.errors = disk.unwritable === true;
        disk.vars[m[1]!] = "probe";
        continue;
      }
      if (/^Delete\s+"[^"]*friday-write-probe\.tmp"$/.test(line)) continue;
      // Delete removes one file (the safety copy's "extracted" flag, a leftover note).
      m = /^Delete\s+("[^"]*")$/.exec(line);
      if (m) {
        const file = lc(arg(m[1]!));
        for (const t of [...disk.tree]) if (lc(t) === file) disk.tree.delete(t);
        continue;
      }
      // CopyFiles /SILENT "<folder>\*.*" "<destination>": the folder's whole tree appears under the destination. A test that
      // sets "copyFails" models a locked or unreadable file: the copy stops half way and NSIS's error flag is set.
      m = /^CopyFiles\s+\/SILENT\s+("[^"]*")\s+("[^"]*")$/.exec(line);
      if (m) {
        const from = lc(
          arg(m[1]!)
            .replace(/\\\*\.\*$/, "")
            .replace(/\\$/, ""),
        );
        const to = arg(m[2]!).replace(/\\$/, "");
        const names = [...disk.tree].filter((t) => lc(t).startsWith(`${from}\\`));
        const take = disk.copyFails === true ? names.slice(0, Math.floor(names.length / 2)) : names;
        addPath(disk, to);
        for (const t of take) disk.tree.add(`${to}${t.slice(from.length)}`);
        disk.errors = disk.copyFails === true;
        continue;
      }
      // ${GetSize} "<folder>" "/S=0K" $size $files $folders: the emulator counts the folder's entries (a test may also give
      // "sizes" by lower-case path); two trees that were copied whole read the same, a half copy does not.
      m = /^\$\{GetSize\}\s+("[^"]*")\s+"[^"]*"\s+\$(\w+)\s+\$(\w+)\s+\$(\w+)$/.exec(line);
      if (m) {
        const folder = lc(arg(m[1]!).replace(/\\$/, ""));
        const inside = [...disk.tree].filter((t) => lc(t).startsWith(`${folder}\\`));
        disk.vars[m[2]!] = String(disk.sizes?.[folder] ?? inside.length);
        disk.vars[m[3]!] = String(inside.length);
        disk.vars[m[4]!] = "0";
        continue;
      }
      m = /^System::Int64Op\s+\$(\w+)\s+([<>])\s+\$(\w+)$/.exec(line);
      if (m) {
        const a = BigInt(disk.vars[m[1]!] || "0");
        const b = BigInt(disk.vars[m[3]!] || "0");
        disk.stack.push((m[2] === "<" ? a < b : a > b) ? "1" : "0");
        continue;
      }
      m = /^DetailPrint\s+"(.*)"$/.exec(line);
      if (m) {
        (disk.details ??= []).push(expand(m[1]!));
        continue;
      }
      if (/^(DetailPrint|SetShellVarContext|Nop)\b/.test(line)) continue;
      // SetOutPath makes the folder and every folder above it that is missing (a "." or ".." part makes nothing).
      m = /^SetOutPath\s+("[^"]*")$/.exec(line);
      if (m) {
        makeFolders(disk, arg(m[1]!));
        continue;
      }
      // RMDir without /r removes a folder only when nothing is in it; with /r it is not simulated here. It has no guard of its
      // own: an empty drive ("E:\\") is removed too, so only the script's own checks keep a drive safe.
      // RMDir /r removes the folder and everything under it (a link only as a link: the tests never point one inside).
      m = /^RMDir\s+\/r\s+("[^"]*")$/.exec(line);
      if (m) {
        const folder = lc(arg(m[1]!).replace(/\\$/, ""));
        for (const t of [...disk.tree])
          if (lc(t) === folder || lc(t).startsWith(`${folder}\\`)) disk.tree.delete(t);
        continue;
      }
      m = /^RMDir\s+("[^"]*")$/.exec(line);
      if (m) {
        const folder = lc(arg(m[1]!).replace(/\\$/, ""));
        const self = (t: string) => lc(t) === folder || lc(t) === `${folder}\\`;
        const hasChildren = [...disk.tree].some((t) => lc(t).startsWith(`${folder}\\`) && !self(t));
        if (!hasChildren) for (const t of [...disk.tree]) if (self(t)) disk.tree.delete(t);
        continue;
      }
      m = /^FindFirst\s+\$(\w+)\s+\$(\w+)\s+("[^"]*")$/.exec(line);
      if (m) {
        const folder = arg(m[3]!).replace(/\\\*\.\*$/, "");
        if (!exists(disk, folder)) {
          disk.vars[m[1]!] = "";
          disk.vars[m[2]!] = "";
          continue;
        }
        const prefix = `${lc(folder).replace(/\\$/, "")}\\`;
        const names = new Set<string>();
        for (const t of disk.tree)
          if (lc(t).startsWith(prefix) && t.length > prefix.length)
            names.add(t.slice(prefix.length).split("\\")[0]!);
        const handle = `find${Object.keys(disk.finds).length}`;
        disk.finds[handle] = [".", "..", ...names];
        disk.vars[m[1]!] = handle;
        disk.vars[m[2]!] = disk.finds[handle]!.shift() ?? "";
        continue;
      }
      m = /^FindNext\s+\$(\w+)\s+\$(\w+)$/.exec(line);
      if (m) {
        disk.vars[m[2]!] = disk.finds[disk.vars[m[1]!] ?? ""]?.shift() ?? "";
        continue;
      }
      if (/^FindClose\s+\$\w+$/.test(line)) continue;
      m = /^SetErrorLevel\s+(\d+)$/.exec(line);
      if (m) {
        disk.exit = Number(m[1]);
        continue;
      }
      m = /^Push\s+("[^"]*"|\$\w+)$/.exec(line);
      if (m) {
        disk.stack.push(arg(m[1]!));
        continue;
      }
      m = /^Pop\s+\$(\w+)$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = disk.stack.pop() ?? "";
        continue;
      }
      m = /^StrLen\s+\$(\w+)\s+(.+)$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = String(arg(m[2]!).length);
        continue;
      }
      m = /^IntOp\s+\$(\w+)\s+(\S+)\s+([+&/-])\s+(\S+)$/.exec(line);
      if (m) {
        const a = Number(expand(m[2]!));
        const b = Number(expand(m[4]!));
        disk.vars[m[1]!] = String(
          m[3] === "+"
            ? a + b
            : m[3] === "&"
              ? Number(BigInt.asUintN(32, BigInt(a)) & BigInt(b))
              : m[3] === "/"
                ? Math.trunc(a / b)
                : a - b,
        );
        continue;
      }
      // StrCpy dest source [maxlen] [offset], as NSIS reads it: a negative offset counts from the end, a negative
      // maxlen drops that many characters from the end.
      m = /^StrCpy\s+\$(\w+)\s+("[^"]*"|\S+)(?:\s+("[^"]*"|\S+))?(?:\s+(\S+))?$/.exec(line);
      if (m) {
        const source = arg(m[2]!);
        const limit = m[3] === undefined ? "" : arg(m[3]);
        const offset = m[4] === undefined ? 0 : Number(expand(m[4]));
        const start = offset < 0 ? Math.max(0, source.length + offset) : offset;
        let value = source.slice(start);
        if (limit !== "") {
          const n = Number(limit);
          value = n < 0 ? value.slice(0, Math.max(0, value.length + n)) : value.slice(0, n);
        }
        disk.vars[m[1]!] = value;
        continue;
      }
      m = /^ReadRegStr\s+\$(\w+)\s+\w+\s+"(.+?)"\s+"(.+?)"$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = disk.reg[`${expand(m[2]!)}\\${expand(m[3]!)}`] ?? "";
        continue;
      }
      m = /^\$\{VersionCompare\}\s+("[^"]*")\s+("[^"]*")\s+\$(\w+)$/.exec(line);
      if (m) {
        disk.vars[m[3]!] = versionCompare(arg(m[1]!), arg(m[2]!));
        continue;
      }
      m = /^WriteRegStr\s+\w+\s+"(.+?)"\s+"(.+?)"\s+("[^"]*")$/.exec(line);
      if (m) {
        disk.reg[`${expand(m[1]!)}\\${expand(m[2]!)}`] = arg(m[3]!);
        continue;
      }
      m = /^DeleteRegValue\s+\w+\s+"(.+?)"\s+"(.+?)"$/.exec(line);
      if (m) {
        delete disk.reg[`${m[1]}\\${m[2]}`];
        continue;
      }
      m = /^ReadEnvStr\s+\$(\w+)\s+"?(\w+)"?$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = disk.env[m[2]!] ?? "";
        continue;
      }
      m = /^\$\{GetFileName\}\s+("[^"]*")\s+\$(\w+)$/.exec(line);
      if (m) {
        disk.vars[m[2]!] = arg(m[1]!).split("\\").pop() ?? "";
        continue;
      }
      m = /^\$\{DirState\}\s+("[^"]*")\s+\$(\w+)$/.exec(line);
      if (m) {
        const folder = arg(m[1]!);
        const prefix = `${lc(folder).replace(/\\$/, "")}\\`;
        const children = [...disk.tree].filter(
          (t) => lc(t).startsWith(prefix) && t.length > prefix.length,
        );
        disk.vars[m[2]!] = !exists(disk, folder) ? "-1" : children.length > 0 ? "1" : "0";
        continue;
      }
      // A label of a custom page keeps the text it was given, by the name of its variable.
      m = /^\$\{NSD_SetText\}\s+\$(\w+)\s+"(.*)"$/.exec(line);
      if (m) {
        (disk.pageLabels ??= {})[m[1]!] = arg(m[2]!);
        continue;
      }
      m = /^\$\{NSD_GetText\}\s+\$\w+\s+\$(\w+)$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = disk.pageText;
        continue;
      }
      m = /^CreateDirectory\s+("[^"]*")$/.exec(line);
      if (m) {
        const folder = arg(m[1]!);
        addPath(disk, folder);
        // The write probe's folder on a drive root is made and removed within the same check: it is no trace of Setup.
        if (!/\\friday-write-probe$/.test(folder)) disk.created.push(folder);
        continue;
      }
      // FileOpen "w" starts the file empty, "a" keeps what is in it (FileSeek ... END then appends).
      m = /^FileOpen\s+\$(\w+)\s+("[^"]*")\s+([wa])$/.exec(line);
      if (m) {
        const file = arg(m[2]!);
        addPath(disk, file);
        if (m[3] === "w" || disk.written[file] === undefined) disk.written[file] = "";
        disk.vars[m[1]!] = file;
        disk.errors = false;
        continue;
      }
      if (/^FileSeek\s+\$\w+\s+0\s+END$/.test(line)) continue;
      m = /^FileWrite\s+\$(\w+)\s+("[^"]*")$/.exec(line);
      if (m) {
        disk.written[disk.vars[m[1]!]!] += arg(m[2]!);
        continue;
      }
      if (/^FileClose\s+\$\w+$/.test(line)) continue;
      m = /^System::Call\s+'Kernel32::GetCommandLineW\(\)w \.(\w+)'$/.exec(line);
      if (m) {
        disk.vars[m[1]!] = disk.cmdline;
        continue;
      }
      m =
        /^System::Call\s+'Kernel32::GetFullPathNameW\(w (\w+),[^,]*,\s*w \.(\w+),[^)]*\)i \.(\w+)'$/.exec(
          line,
        );
      if (m) {
        // "__fullPathFails" models a call that gives no answer (0, nothing written), as Windows may for an odd path.
        const out = disk.vars["__fullPathFails"] === "1" ? "" : fullPathOf(disk.vars[m[1]!] ?? "");
        disk.vars[m[2]!] = out;
        disk.vars[m[3]!] = String(out.length);
        continue;
      }
      // GetLongPathNameW(in, out, size) -> length, 0 when the path is not there; answers with the spelling on disk.
      m =
        /^System::Call\s+'Kernel32::GetLongPathNameW\(w (\w+), w \.(\w+), i [^)]*\)i \.(\w+)'$/.exec(
          line,
        );
      if (m) {
        const input = (disk.vars[m[1]!] ?? "").replace(/\\$/, "");
        const expanded = input
          .split("\\")
          .map((part) => disk.short[lc(part)] ?? part)
          .join("\\");
        const onDisk = [...disk.tree].find((t) => lc(t) === lc(expanded));
        disk.vars[m[2]!] = onDisk ?? "";
        disk.vars[m[3]!] = String(onDisk ? onDisk.length : 0);
        continue;
      }
      m = /^System::Call\s+'Kernel32::GetDriveTypeW\(w (\w+)\)i \.(\w+)'$/.exec(line);
      if (m) {
        disk.vars[m[2]!] = String(disk.drives[lc(disk.vars[m[1]!] ?? "")] ?? 1);
        continue;
      }
      throw new Error(`unsupported NSIS instruction in the installer machine: ${line}`);
    }
  };
  exec(text);
}

/** Runs one shipped function; returns true when it ended in Abort. */
function runFunction(disk: Disk, name: string): boolean {
  try {
    runNsh(disk, `Call ${name}`);
    return false;
  } catch (error) {
    if (error instanceof NsisAbort) return true;
    throw error;
  }
}

function runInstallerMacro(disk: Disk, name: string): boolean {
  try {
    runNsh(disk, nshMacro(name).body);
    return false;
  } catch (error) {
    if (error instanceof NsisAbort) return true;
    throw error;
  }
}

function settle(disk: Disk, root: string, files: string[] = []): void {
  addPath(disk, root);
  for (const file of files) addPath(disk, `${root}\\${file}`);
}

/**
 * What SetOutPath does on a drive path: NSIS walks the path as it is written and calls CreateDirectory on every literal prefix,
 * so "C:\\a\\..\\b" makes C:\\a (the prefix "C:\\a") and then C:\\b; a prefix that resolves to a folder that is there makes nothing.
 */
function makeFolders(disk: Disk, path: string): void {
  if (!/^[A-Za-z]:\\/.test(path)) return;
  let literal = path.slice(0, 2);
  for (const part of path.slice(3).split("\\")) {
    if (part === "") continue;
    literal = `${literal}\\${part}`;
    const real = fullPathOf(literal).replace(/\\$/, "");
    if (real.length > 3 && !exists(disk, real)) {
      addPath(disk, real);
      disk.made.push(real);
    }
  }
}

/**
 * The order of electron-builder's own .onInit (installer.nsi), which runs before customInit. First NSIS itself puts a "/D="
 * value (upper case only, as its own word) into $INSTDIR, which is otherwise empty (the template sets no InstallDir), and
 * SetOutPath $INSTDIR makes that folder and every missing folder above it. Only then does initMultiUser
 * (multiUser.nsh setInstallModePerUser) replace $INSTDIR with the folder an earlier installation remembers, or the default
 * <local app data>\Programs\FRIDAY, and let GetDParameter ("/D=" or "/d=") win again. So the /D= folder exists before any
 * check of ours runs, and a remembered or default folder is never made by .onInit.
 */
function startSetup(disk: Disk): void {
  const native = / \/D=(.*)$/.exec(disk.cmdline);
  disk.vars["INSTDIR"] = native ? native[1]! : "";
  makeFolders(disk, disk.vars["INSTDIR"] ?? "");
  const remembered = disk.reg[`${INSTALL_KEY}\\InstallLocation`];
  disk.vars["INSTDIR"] = remembered || `${disk.vars["LOCALAPPDATA"] ?? ""}\\Programs\\FRIDAY`;
  const parameters = disk.cmdline.replace(/^("[^"]*"|\S*)/, "");
  const given = /\/[Dd]=(.*)$/.exec(parameters);
  if (given) disk.vars["INSTDIR"] = given[1]!;
}

describe("Setup checks the folder in one place, for the wizard page and for a silent Setup", () => {
  const refuse = (root: string, over: Partial<Disk> = {}): { msg: string; disk: Disk } => {
    const disk = newDisk(over);
    disk.vars["FridayRoot"] = root;
    disk.vars["FridayIsUpdate"] = over.updated ? "1" : "0";
    runNsh(disk, "Call FridayValidateRoot");
    return { msg: disk.vars["FridayRootMsg"] ?? "unset", disk };
  };

  it("accepts a plain folder on a local drive, a folder inside the profile and a removable drive", () => {
    for (const ok of [
      "D:\\FRIDAY",
      "D:\\Programs\\My FRIDAY",
      "E:\\FRIDAY",
      "C:\\Users\\owner\\FRIDAY",
      "C:\\Users\\owner\\Downloads\\FRIDAY",
    ])
      expect(refuse(ok).msg, ok).toBe("");
  });

  it("keeps one spelling: one trailing backslash goes, so D:\\FRIDAY\\ and D:\\FRIDAY are the same folder", () => {
    const { disk, msg } = refuse("D:\\FRIDAY\\");
    expect(msg).toBe("");
    expect(disk.vars["FridayRoot"]).toBe("D:\\FRIDAY");
  });

  it("refuses a network path, a device path, a relative path and a path that is not in Windows' own spelling", () => {
    for (const bad of [
      "\\\\nas\\share\\FRIDAY",
      "\\\\?\\D:\\FRIDAY",
      "\\\\.\\D:\\FRIDAY",
      "FRIDAY",
      "..\\FRIDAY",
      "D:FRIDAY",
      "D:\\.",
      "D:\\..",
      "D:\\FRIDAY\\.",
      "D:\\FRIDAY\\..\\Other",
      "D:\\a\\..\\FRIDAY",
      "D:/FRIDAY",
      "D:\\\\FRIDAY",
      "D:\\FRIDAY.",
      "/D/FRIDAY",
      "1:\\FRIDAY",
    ])
      expect(refuse(bad).msg, bad).not.toBe("");
  });

  it("refuses a whole drive, an empty value and a path over 120 characters", () => {
    for (const bad of ["", "D:\\", "D:", "D"]) expect(refuse(bad).msg, bad).not.toBe("");
    const long = `D:\\${"a".repeat(60)}\\${"b".repeat(60)}`;
    expect(long.length).toBeGreaterThan(120);
    expect(refuse(long).msg).toContain("too long");
    expect(refuse(`D:\\${"a".repeat(100)}`).msg).toBe("");
  });

  it("refuses a network drive and a drive that is not ready", () => {
    expect(refuse("Z:\\FRIDAY").msg).toContain("local drive");
    expect(refuse("Q:\\FRIDAY").msg).toContain("local drive");
  });

  it("refuses the user and system folders themselves, in any spelling of the case, and allows folders inside them", () => {
    for (const folder of [
      "C:\\Users\\owner",
      "C:\\Users\\owner\\Downloads",
      "C:\\Users\\owner\\Pictures",
      "C:\\Users\\owner\\Music",
      "C:\\Users\\owner\\Videos",
      "C:\\Users\\owner\\OneDrive",
      "C:\\Users\\owner\\Documents",
      "C:\\Users\\owner\\Desktop",
      "C:\\Users\\owner\\AppData\\Roaming",
      "C:\\Users\\owner\\AppData\\Local",
      "C:\\Users",
      "C:\\ProgramData",
      "C:\\Users\\Public",
      "c:\\users\\OWNER\\downloads",
    ])
      expect(refuse(folder).msg, folder).toContain("cannot use");
    expect(refuse("C:\\ProgramData\\FRIDAY").msg).toBe("");
  });

  it("an update keeps a long or network folder an earlier Setup took; only the unsafe-list refusal is soft", () => {
    const long = `D:\\${"a".repeat(130)}`;
    expect(refuse(long, { updated: true }).msg).toBe("");
    expect(refuse("Z:\\FRIDAY", { updated: true }).msg).toBe("");
    // A network path, a relative one and a dotted one are wrong for any run.
    for (const hard of ["\\\\nas\\share\\FRIDAY", "D:\\.", "FRIDAY"]) {
      const { msg, disk } = refuse(hard, { updated: true });
      expect(msg, hard).not.toBe("");
      expect(disk.vars["FridayRootSoft"], hard).toBe("0");
    }
    // A folder on the unsafe list is reported, and marked soft: FridayRootGate lets an update that already lives there go on.
    for (const soft of ["C:\\Users\\owner\\Downloads", "C:\\Users\\owner\\Documents"]) {
      const { msg, disk } = refuse(soft, { updated: true });
      expect(msg, soft).not.toBe("");
      expect(disk.vars["FridayRootSoft"], soft).toBe("1");
    }
  });

  it("compares the unsafe list with the long spelling, so an 8.3 short name cannot slip past it", () => {
    const short = { short: { "owner~1": "owner", "downlo~1": "Downloads" } };
    for (const root of [
      "C:\\Users\\OWNER~1\\Downloads",
      "C:\\Users\\owner\\DOWNLO~1",
      "C:\\USERS\\OWNER~1",
    ]) {
      const { msg, disk } = refuse(root, short);
      expect(msg, root).toContain("cannot use");
      expect(disk.vars["FridayRoot"], root).toBe(
        root.toLowerCase().includes("downlo") ? "C:\\Users\\owner\\Downloads" : "C:\\Users\\owner",
      );
    }
    // A folder that is not there keeps the spelling it was typed with.
    expect(refuse("D:\\NotThereYet", short).disk.vars["FridayRoot"]).toBe("D:\\NotThereYet");
  });

  it("creates nothing, whatever the answer", () => {
    for (const root of ["D:\\FRIDAY", "D:\\.", "Z:\\FRIDAY"]) {
      const { disk } = refuse(root);
      expect(disk.created, root).toEqual([]);
      expect(Object.keys(disk.reg), root).toEqual([]);
    }
    for (const part of [
      nshFunction("FridayValidateRoot"),
      nshFunction("FridayRootOwnership"),
      nshFunction("FridayRootPageLeave"),
      nshMacro("customInit").body,
    ])
      expect(part).not.toMatch(/^\s*(CreateDirectory|WriteRegStr|FileOpen|RMDir|Delete)\b/m);
  });
});

describe("Setup finds a real /D= on the raw command line, and only that", () => {
  const detect = (cmdline: string) => {
    const disk = newDisk({ cmdline });
    runNsh(disk, "Call FridayDetectCmdRoot");
    return [disk.vars["FridayCmdRoot"], disk.vars["FridayCmdValue"]];
  };

  it("takes the value after /D= as it stands, with spaces in it", () => {
    expect(detect('"C:\\Setup.exe" /S /D=D:\\My Folder\\FRIDAY')).toEqual([
      "1",
      "D:\\My Folder\\FRIDAY",
    ]);
    expect(detect('"C:\\Setup.exe" /S --updated /D=E:\\FRIDAY\\App\\')).toEqual([
      "1",
      "E:\\FRIDAY\\App\\",
    ]);
  });

  it("reads /d= as well as /D=, because electron-builder's GetDParameter puts either into $INSTDIR", () => {
    // multiUser.nsh GetDParameter matches "/D=" or "/d=": a lower-case folder that was not read here would be installed
    // into without any check, or silently replaced by the remembered folder.
    expect(detect('"C:\\Setup.exe" /S /d=E:\\FRIDAY')).toEqual(["1", "E:\\FRIDAY"]);
    expect(detect('"C:\\Setup.exe" /S /D=E:\\FRIDAY')).toEqual(["1", "E:\\FRIDAY"]);
    expect(nshFunction("FridayDetectCmdRoot")).toContain('StrCmp $R1 "/D=" friday_cmd_found');
    expect(nshFunction("FridayDetectCmdRoot")).not.toContain("StrCmpS");
  });

  it("reads /D= wherever GetDParameter does: anywhere in the parameters, never in the program's own path", () => {
    expect(detect('"C:\\Setup.exe" /S')).toEqual(["0", ""]);
    // GetDParameter (multiUser.nsh) takes these too, so they are checked rather than silently dropped.
    expect(detect('"C:\\Setup.exe" /S --opt/D=x')).toEqual(["1", "x"]);
    expect(detect('"C:\\Setup.exe" /S "/D=C:\\My Dir\\FRIDAY"')).toEqual([
      "1",
      "C:\\My Dir\\FRIDAY",
    ]);
    expect(detect("C:\\Setup.exe /S /D=D:\\X")).toEqual(["1", "D:\\X"]);
    // The program's own path is not a parameter.
    expect(detect('"C:\\Users\\a/D=b\\Setup.exe" /S')).toEqual(["0", ""]);
    expect(detect("C:\\a/D=b\\Setup.exe /S")).toEqual(["0", ""]);
    expect(detect("")).toEqual(["0", ""]);
  });
});

describe("Setup adopts the folder of the CMD build it was started from", () => {
  const BUILD = "E:\\Build";
  const detect = (exedir: string, files: string[], over: Partial<Disk> = {}) => {
    const disk = newDisk(over);
    disk.vars["EXEDIR"] = exedir;
    for (const file of files) addPath(disk, file);
    runNsh(disk, "Call FridayDetectBuildRoot");
    return disk.vars["FridayBuildRoot"];
  };

  it("finds the folder with scripts\\build-windows.cmd from the installers folder, from release and from the folder itself", () => {
    const files = [`${BUILD}\\scripts\\build-windows.cmd`];
    expect(detect(`${BUILD}\\installer\\installers\\1.2.5.8`, files)).toBe(BUILD);
    expect(detect(`${BUILD}\\release`, files)).toBe(BUILD);
    expect(detect(BUILD, files)).toBe(BUILD);
  });

  it("also takes the build manifest as the proof, and stops after four levels, at a drive and at a network path", () => {
    expect(
      detect(`${BUILD}\\installer\\installers\\1.2.5.8`, [
        `${BUILD}\\installer\\manifests\\local-build.json`,
      ]),
    ).toBe(BUILD);
    expect(detect(`${BUILD}\\a\\b\\c\\d\\e`, [`${BUILD}\\scripts\\build-windows.cmd`])).toBe("");
    expect(detect(`${BUILD}\\a\\b\\c\\d`, [`${BUILD}\\scripts\\build-windows.cmd`])).toBe(BUILD);
    expect(
      detect("\\\\nas\\share\\installer\\installers\\1", [
        "\\\\nas\\share\\scripts\\build-windows.cmd",
      ]),
    ).toBe("");
    expect(detect("C:\\Users\\owner\\Downloads", [])).toBe("");
  });
});

describe("customInit: the root comes from /D, then the CMD build, then the remembered folder, then the default", () => {
  const BUILD = "E:\\Build";
  // The disk before anything ran, then electron-builder's own start (a /D= value into $INSTDIR, SetOutPath), then customInit.
  const run = (over: Partial<Disk> = {}, prepare?: (disk: Disk) => void) => {
    const disk = newDisk(over);
    prepare?.(disk);
    const before = [...disk.tree].sort();
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted, before };
  };
  const build = (disk: Disk) => {
    disk.vars["EXEDIR"] = `${BUILD}\\installer\\installers\\1.2.5.8`;
    settle(disk, BUILD, ["scripts\\build-windows.cmd", "models", "config", "database"]);
  };

  it("a silent /D= root is the one root; a trailing backslash or a \\App tail never turns it into App\\App", () => {
    for (const given of ["D:\\FRIDAY", "D:\\FRIDAY\\", "D:\\FRIDAY\\App", "D:\\FRIDAY\\App\\"]) {
      const { disk, aborted } = run({ cmdline: `"S.exe" /S /D=${given}` });
      expect(aborted, given).toBe(false);
      expect(disk.vars["FridayRoot"], given).toBe("D:\\FRIDAY");
      expect(disk.vars["INSTDIR"], given).toBe("D:\\FRIDAY\\App");
      expect(disk.vars["FridayRootOwned"], given).toBe("1");
      // Nothing is created by Setup's own checks. <root>\App (and the root) were made by electron-builder's SetOutPath
      // before customInit ran: a root that holds only that empty program folder is an empty root.
      expect(disk.created, given).toEqual([]);
      expect(disk.made.length, given).toBeGreaterThan(0);
    }
  });

  it("a fresh disk takes /S /D=D:\\FRIDAY\\App: the empty App that SetOutPath made does not make the root foreign", () => {
    const { disk, aborted } = run({ cmdline: '"S.exe" /S /D=D:\\FRIDAY\\App' });
    expect(aborted).toBe(false);
    expect(disk.made).toContain("D:\\FRIDAY\\App");
    expect(disk.vars["FridayRoot"]).toBe("D:\\FRIDAY");
    expect(disk.vars["INSTDIR"]).toBe("D:\\FRIDAY\\App");
    expect(disk.vars["FridayRootOwned"]).toBe("1");
    expect(disk.boxes).toEqual([]);
    expect(disk.exit).toBe(0);
  });

  it("a silent /D= that is not a plain drive path ends Setup with exit code 2 and writes nothing", () => {
    for (const given of [
      "D:\\.",
      "D:\\..",
      "D:\\FRIDAY\\..",
      "\\\\nas\\share\\FRIDAY",
      "FRIDAY",
      "D:",
      "D:\\",
      `D:\\${"x".repeat(130)}`,
      "C:\\Users\\owner\\Downloads",
      "C:\\Program Files\\FRIDAY",
      "C:\\Windows\\FRIDAY",
      "Z:\\FRIDAY",
    ]) {
      const { disk, aborted, before } = run({ cmdline: `"S.exe" /S /D=${given}` });
      expect(aborted, given).toBe(true);
      expect(disk.exit, given).toBe(2);
      expect(disk.boxes.length, given).toBeGreaterThan(0);
      expect(disk.created, given).toEqual([]);
      expect(disk.reg, given).toEqual({});
      // electron-builder made the folder before the check; a refusal takes the empty folders it made away again.
      const folders = (tree: Iterable<string>) =>
        [...tree].filter((t) => !/^[A-Za-z]:$/.test(t)).sort();
      expect(folders(withoutNote(disk.tree)), given).toEqual(folders(before));
      // It says why, in one line, for a hidden run that nobody watches.
      expect(disk.written[NOTE_FILE], given).toMatch(/^FRIDAY \S+ root-validation: .+\r\n$/);
    }
  });

  it("a refusal removes only EMPTY folders: an existing installation and the owner's files stay", () => {
    const { disk, aborted } = run({ cmdline: '"S.exe" /S /D=C:\\Users\\owner\\Downloads' });
    expect(aborted).toBe(true);
    expect(exists(disk, "C:\\Users\\owner\\Downloads\\FRIDAY-Setup.exe")).toBe(true);
    const body = nshFunction("FridayDropEmptyFolders");
    expect(body).not.toMatch(/RMDir\s+\/r/);
    // One plain RMDir, on the folder in its full spelling, and only after Windows has said this Setup made it.
    expect([...body.matchAll(/^\s*RMDir\s+(.+?)\s*$/gm)].map((m) => m[1])).toEqual(['"$R1"']);
    for (const call of ["GetProcessTimes", "GetFileTime", "System::Int64Op"])
      expect(body.indexOf(call), call).toBeLessThan(body.indexOf("RMDir"));
    // It stands outside the folder first: a folder the process stands in cannot be removed.
    expect(body.indexOf("SetOutPath")).toBeLessThan(body.indexOf("RMDir"));
    // The interactive stop in customInit and every refusal of a silent Setup run it.
    expect(nshMacro("customInit").body).toContain("Call FridayDropEmptyFolders");
    expect(nshMacro("FridayRootRefuse").body).toContain("Call FridayDropEmptyFolders");
  });

  it("a refusal never takes away a folder that was already there, even an empty user folder: only what this Setup made", () => {
    for (const given of [
      "C:\\Users\\owner\\Music",
      "C:\\Users\\owner\\Music\\App",
      "C:\\Users\\owner\\Videos\\",
      "C:\\Users\\owner\\Pictures\\FRIDAY\\..",
    ]) {
      const { disk, aborted, before } = run({ cmdline: `"S.exe" /S /D=${given}` });
      expect(aborted, given).toBe(true);
      expect(disk.exit, given).toBe(2);
      expect(withoutNote(disk.tree), given).toEqual(before);
    }
    // Every folder it did make goes again, however many levels SetOutPath had to make.
    const deep = run({ cmdline: '"S.exe" /S /D=Z:\\Deep\\Er\\FRIDAY\\App' });
    expect(deep.aborted).toBe(true);
    expect(deep.disk.made).toEqual([
      "Z:\\Deep",
      "Z:\\Deep\\Er",
      "Z:\\Deep\\Er\\FRIDAY",
      "Z:\\Deep\\Er\\FRIDAY\\App",
    ]);
    for (const made of deep.disk.made) expect(exists(deep.disk, made), made).toBe(false);
    // When Windows cannot say when Setup started, nothing is removed at all.
    const unknown = run({ cmdline: '"S.exe" /S /D=Z:\\FRIDAY' }, (d) => {
      d.vars["__processStart"] = "";
    });
    expect(exists(unknown.disk, "Z:\\FRIDAY")).toBe(true);
  });

  it("a refusal never removes a drive, even one that looks newer than Setup, and makes what NSIS makes for each literal part", () => {
    // A drive formatted after Setup started reads newer: only the script's own drive check keeps it.
    const drive = run({ cmdline: '"S.exe" /S /D=E:\\.' }, (d) => {
      d.vars["__processStart"] = "50";
    });
    expect(drive.aborted).toBe(true);
    expect(exists(drive.disk, "E:\\")).toBe(true);
    expect(withoutNote(drive.disk.tree)).toEqual(drive.before);
    // "Pictures\\New\\..\\FRIDAY": SetOutPath makes Pictures\\New and Pictures\\FRIDAY; both go, Pictures stays.
    const dotted = run({ cmdline: '"S.exe" /S /D=C:\\Users\\owner\\Pictures\\New\\..\\FRIDAY' });
    expect(dotted.disk.made).toEqual([
      "C:\\Users\\owner\\Pictures\\New",
      "C:\\Users\\owner\\Pictures\\FRIDAY",
    ]);
    expect(withoutNote(dotted.disk.tree)).toEqual(dotted.before);
  });

  it("refuses a folder that is, holds or lies inside an app-data folder an uninstall clears", () => {
    const local = "C:\\Users\\owner\\AppData\\Local";
    const roaming = "C:\\Users\\owner\\AppData\\Roaming";
    for (const given of [
      `${local}\\FRIDAY`,
      `${local}\\FRIDAY\\Data`,
      `${local}\\Programs\\FRIDAY`,
      `${local}\\Programs`,
      `${local}\\friday-cache\\x`,
      `${local}\\FRIDAY Test`,
      `${roaming}\\FRIDAY`,
      `${roaming}\\FRIDAY Test\\x`,
      "C:\\Users\\owner\\AppData",
    ]) {
      const { disk, aborted } = run({ cmdline: `"S.exe" /S /D=${given}` });
      expect(aborted, given).toBe(true);
      expect(disk.exit, given).toBe(2);
      expect(disk.boxes[0]?.text ?? "", given).toContain("uninstalling FRIDAY clears");
    }
    // A sibling whose name only starts the same is fine.
    expect(run({ cmdline: `"S.exe" /S /D=${local}\\FRIDAY-data` }).aborted).toBe(false);
    // An installation that already lives there is updated in place, adopted, never owned.
    const update = run({ updated: true, cmdline: '"S.exe" /S --updated --force-run' }, (d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = `${local}\\Programs\\FRIDAY`;
      settle(d, `${local}\\Programs\\FRIDAY`, ["App\\FRIDAY.exe", "memory\\a.db"]);
    });
    expect(update.aborted).toBe(false);
    expect(update.disk.vars["FridayRootOwned"]).toBe("0");
  });

  it("a data folder that holds only Git's placeholders is FRIDAY's skeleton, not something that was there before", () => {
    const BUILD_ROOT = "E:\\Build";
    const { disk } = run({}, (d) => {
      d.vars["EXEDIR"] = `${BUILD_ROOT}\\installer\\installers\\1.2.5.8`;
      settle(d, BUILD_ROOT, [
        "scripts\\build-windows.cmd",
        "memory\\.gitkeep",
        "memory\\archived\\.gitkeep",
        "conversations\\.gitignore",
        "brain-data\\goals\\.gitkeep",
        "database\\.gitkeep",
        "runtime",
        // The owner's own model file: models was there before, and stays.
        "models\\foo.gguf",
        "models\\cloud\\index.ts",
      ]);
    });
    expect(disk.vars["FridayRootOwned"]).toBe("0");
    expect(disk.vars["FridayRootPre"]).toBe(",models,");
    // Real data in a tracked folder is the owner's.
    const used = run({}, (d) => {
      d.vars["EXEDIR"] = `${BUILD_ROOT}\\release`;
      settle(d, BUILD_ROOT, ["scripts\\build-windows.cmd", "memory\\.gitkeep", "memory\\chat.db"]);
    });
    expect(used.disk.vars["FridayRootPre"]).toBe(",memory,");
  });

  it("a folder FRIDAY owned before (its mark is still there, the program was uninstalled) is re-adopted with its data recorded as the owner's", () => {
    const { disk } = run({ cmdline: '"S.exe" /S /D=D:\\Mine' }, (d) => {
      settle(d, "D:\\Mine", ["memory\\chat.db", "database\\friday.sqlite3", "models\\m.gguf"]);
      d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\Mine";
    });
    expect(disk.vars["FridayRootOwned"]).toBe("0");
    // Adopted means the folder may hold the owner's own data: everything in it is recorded as his, never as FRIDAY's.
    expect(disk.vars["FridayRootPre"]).toBe(",memory,database,models,");
  });

  it("follows the template: SetOutPath makes only a /D= folder, before the remembered folder replaces $INSTDIR", () => {
    // The app's silent update: no /D=, so .onInit's SetOutPath had an empty $INSTDIR and made nothing.
    const update = run({ updated: true, cmdline: '"S.exe" /S --updated' }, (d) => {
      d.reg[`${INSTALL_KEY}\\InstallLocation`] = "D:\\Old\\FRIDAY\\App";
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Old\\FRIDAY";
      settle(d, "D:\\Old\\FRIDAY", ["database\\friday.sqlite3"]);
    });
    expect(update.disk.made).toEqual([]);
    expect(update.disk.vars["INSTDIR"]).toBe("D:\\Old\\FRIDAY\\App");
    // A /D= folder is made before initMultiUser reads the remembered one.
    const given = run({ cmdline: '"S.exe" /S /D=D:\\New' }, (d) => {
      d.reg[`${INSTALL_KEY}\\InstallLocation`] = "D:\\Old\\FRIDAY\\App";
    });
    expect(given.disk.made).toEqual(["D:\\New"]);
    expect(given.disk.vars["FridayRoot"]).toBe("D:\\New");
  });

  it("a lower-case /d= folder is checked like /D=: an unsafe one is refused, a good one is the root", () => {
    const bad = run({ cmdline: '"S.exe" /S /d=Z:\\FRIDAY' }, (d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
    });
    expect(bad.aborted).toBe(true);
    expect(bad.disk.exit).toBe(2);
    expect(bad.disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\Data\\FRIDAY");
    const good = run({ cmdline: '"S.exe" /S /d=D:\\Chosen' }, (d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
    });
    expect(good.aborted).toBe(false);
    expect(good.disk.vars["FridayRoot"]).toBe("D:\\Chosen");
    expect(good.disk.vars["INSTDIR"]).toBe("D:\\Chosen\\App");
    // electron-builder never made a /d= folder, so nothing was there to take back.
    expect(good.disk.made).toEqual([]);
  });

  it("a silent Setup never opens a message box that waits: every box has a default answer", () => {
    expect(nshMacro("customInit").body).not.toMatch(/MessageBox(?!.*\/SD)/);
    for (const part of [
      nshMacro("FridayRejectProtected").body,
      nshMacro("FridayRootGate").body,
      nshFunction("FridayRootOwnership"),
    ])
      for (const line of part.split(/\r?\n/).filter((l) => l.includes("MessageBox")))
        expect(line, line).toContain("/SD");
  });

  it("without /D= the remembered folder wins over the folder the old Setup left in $INSTDIR (the silent update case)", () => {
    const { disk, aborted } = run(
      { updated: true, cmdline: '"S.exe" /S --updated --force-run' },
      (d) => {
        // electron-builder had already replaced $INSTDIR with the program folder an earlier install remembers.
        d.vars["INSTDIR"] = "C:\\Old\\FRIDAY\\App";
        d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
        settle(d, "D:\\Data\\FRIDAY", ["App\\FRIDAY.exe", "database\\friday.sqlite3"]);
      },
    );
    expect(aborted).toBe(false);
    expect(disk.vars["FridayRoot"]).toBe("D:\\Data\\FRIDAY");
    expect(disk.vars["INSTDIR"]).toBe("D:\\Data\\FRIDAY\\App");
  });

  it("an explicit /D= wins over the remembered folder and over the build folder", () => {
    const { disk } = run({ cmdline: '"S.exe" /S /D=D:\\Chosen' }, (d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
      build(d);
    });
    expect(disk.vars["FridayRoot"]).toBe("D:\\Chosen");
  });

  it("Setup started from the CMD build folder adopts that folder, before the remembered one, and reuses it as it is", () => {
    for (const silent of [true, false]) {
      const { disk, aborted } = run({ silent }, (d) => {
        d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
        build(d);
      });
      expect(aborted).toBe(false);
      expect(disk.vars["FridayRoot"]).toBe(BUILD);
      expect(disk.vars["INSTDIR"]).toBe(`${BUILD}\\App`);
      // The build folder holds the owner's models, config and database and a build script: it is FRIDAY's, never new.
      expect(disk.created).toEqual([]);
      // It holds the owner's models, config, database and a build script, but nobody made it for FRIDAY: adopted, not owned.
      if (silent) expect(disk.vars["FridayRootOwned"]).toBe("0");
      if (silent) expect(disk.boxes).toEqual([]);
    }
  });

  it("the app's own update never moves to a build folder, even when its Setup was started from one", () => {
    const { disk } = run({ updated: true }, (d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
      settle(d, "D:\\Data\\FRIDAY", ["App\\FRIDAY.exe"]);
      build(d);
    });
    expect(disk.vars["FridayRoot"]).toBe("D:\\Data\\FRIDAY");
  });

  it("falls back to the profile's FRIDAY folder when nothing is remembered, and never asks a question on the wizard", () => {
    const { disk, aborted } = run({ silent: false }, (d) => {
      // A foreign folder with that name must not raise a question before the owner has seen the folder page.
      settle(d, "C:\\Users\\owner\\FRIDAY", ["notes.txt"]);
    });
    expect(aborted).toBe(false);
    expect(disk.vars["FridayRoot"]).toBe("C:\\Users\\owner\\FRIDAY-AI-ASSISTANT");
    expect(disk.vars["INSTDIR"]).toBe("C:\\Users\\owner\\FRIDAY-AI-ASSISTANT\\App");
    expect(disk.boxes).toEqual([]);
  });

  it("an interactive /D= is kept as the folder the page shows, and the page does not read the registry over it", () => {
    const { disk } = run({ silent: false, cmdline: '"S.exe" /D=D:\\Chosen' }, (d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
    });
    expect(disk.vars["FridayRoot"]).toBe("D:\\Chosen");
    const create = nshFunction("FridayRootPageCreate")
      .split(/\r?\n/)
      .map((l) => l.trim());
    const guard = create.indexOf('${If} $FridayRoot == ""');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(create.findIndex((l) => l.startsWith("ReadRegStr")));
    expect(create.findIndex((l) => l.startsWith("ReadRegStr"))).toBeLessThan(
      create.findIndex((l) => l.startsWith("nsDialogs::Create")),
    );
  });

  it("a folder is FRIDAY's own only when it was new or empty, or its OwnedRoot mark and its program are both still there", () => {
    const owned = (root: string, prepare?: (d: Disk) => void, extra: Partial<Disk> = {}) =>
      run({ cmdline: `"S.exe" /S /D=${root}`, ...extra }, prepare).disk.vars["FridayRootOwned"];
    expect(owned("D:\\New")).toBe("1");
    expect(owned("D:\\Empty", (d) => settle(d, "D:\\Empty"))).toBe("1");
    expect(owned("D:\\OnlyApp", (d) => settle(d, "D:\\OnlyApp", ["App"]))).toBe("1");
    expect(owned("D:\\OnlyTest", (d) => settle(d, "D:\\OnlyTest", ["TestApp"]))).toBe("1");
    const mark = (root: string) => (d: Disk) => {
      d.reg["Software\\FRIDAY\\OwnedRoot"] = root;
    };
    expect(
      owned("D:\\Mine", (d) => {
        settle(d, "D:\\Mine", ["App\\FRIDAY.exe", "memory\\a"]);
        mark("D:\\Mine")(d);
      }),
    ).toBe("1");
    expect(
      owned("D:\\MineTest", (d) => {
        settle(d, "D:\\MineTest", ["TestApp\\FRIDAY.exe", "memory\\a"]);
        mark("D:\\MineTest")(d);
      }),
    ).toBe("1");
  });

  it("nothing else is owned, however much it looks like a FRIDAY folder: it is adopted", () => {
    const adopted = (name: string, files: string[], prepare?: (d: Disk) => void) => {
      const root = `D:\\${name}`;
      const { disk, aborted } = run({ cmdline: `"S.exe" /S /D=${root}` }, (d) => {
        settle(d, root, files);
        prepare?.(d);
      });
      // A silent Setup adopts without asking and without refusing; it never marks the folder.
      expect(aborted, name).toBe(false);
      expect(disk.vars["FridayRootOwned"], name).toBe("0");
      expect(disk.boxes, name).toEqual([]);
      expect(disk.exit, name).toBe(0);
      return disk;
    };
    adopted("Foreign", ["tax.pdf"]);
    adopted("OnlyConfig", ["config\\a.json"]);
    adopted("ModelsAndConfig", ["models\\m.gguf", "config\\a.json"]);
    for (const common of [
      "runtime",
      "cache",
      "installer",
      "downloads",
      "updates",
      "db",
      "agents",
      "skills",
    ])
      adopted(`Has-${common}`, [`${common}\\x`]);
    // A program folder with no mark, and the shape of a FRIDAY folder with no mark, are not proof either.
    adopted("AppNoMark", ["App\\FRIDAY.exe"]);
    adopted("ShapeNoMark", [
      "database\\friday.sqlite3",
      "App\\FRIDAY.exe",
      "memory\\a",
      "workspace.json",
    ]);
    adopted("AppAndOthers", ["App", "tax.pdf"]);
    // A stale mark whose folder now holds foreign files (no program in it), and a mark that names another folder.
    adopted("StaleMark", ["tax.pdf", "photos\\a.jpg"], (d) => {
      d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\StaleMark";
    });
    adopted("OtherMark", ["App\\FRIDAY.exe", "memory\\a"], (d) => {
      d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\Somewhere";
    });
    adopted("MarkNoProgram", ["memory\\a"], (d) => {
      d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\MarkNoProgram";
    });
  });

  it("an adopted folder records which of FRIDAY's own data folders were already in it", () => {
    const { disk } = run({ cmdline: '"S.exe" /S /D=D:\\Work' }, (d) =>
      settle(d, "D:\\Work", ["models\\m.gguf", "database\\mine.db", "docs\\a", "config\\c"]),
    );
    // Only the eight data folders Delete-all knows are listed; docs and config are never removed by it.
    expect(disk.vars["FridayRootPre"]).toBe(",database,models,");
    const none = run({ cmdline: '"S.exe" /S /D=D:\\Work2' }, (d) =>
      settle(d, "D:\\Work2", ["tax.pdf"]),
    );
    expect(none.disk.vars["FridayRootPre"]).toBe(",");
  });

  it("an update of a folder adopted earlier keeps its list and its answer, and never promotes it", () => {
    const stuff = (d: Disk) => {
      // After the first run it has FRIDAY's data folders and an installed program: it looks like a FRIDAY folder.
      settle(d, "D:\\Stuff", [
        "tax.pdf",
        "database\\friday.sqlite3",
        "App\\FRIDAY.exe",
        "models\\m",
      ]);
      d.reg["Software\\FRIDAY\\AdoptedRoot"] = "D:\\Stuff";
      d.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",models,";
    };
    const update = run({ updated: true, cmdline: '"S.exe" /S --updated /D=D:\\Stuff' }, stuff);
    expect(update.aborted).toBe(false);
    expect(update.disk.vars["FridayRootOwned"]).toBe("0");
    expect(update.disk.vars["FridayRootPre"]).toBe(",models,");
    expect(update.disk.boxes).toEqual([]);
    // The same folder from an older Setup (no memory of any adoption) is adopted too, never taken for FRIDAY's.
    const older = run({ updated: true, cmdline: '"S.exe" /S --updated /D=D:\\Stuff' }, (d) => {
      stuff(d);
      delete d.reg["Software\\FRIDAY\\AdoptedRoot"];
      delete d.reg["Software\\FRIDAY\\AdoptedPreexisting"];
    });
    expect(older.disk.vars["FridayRootOwned"]).toBe("0");
  });

  it("an update of a FRIDAY that lives in a folder now on the unsafe list goes on in place, with a warning, adopted", () => {
    const docs = "C:\\Users\\owner\\Documents";
    const lived = (d: Disk) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = docs;
      settle(d, docs, ["App\\FRIDAY.exe", "memory\\a"]);
    };
    const update = run({ updated: true, cmdline: '"S.exe" /S --updated --force-run' }, lived);
    expect(update.aborted).toBe(false);
    expect(update.disk.exit).toBe(0);
    expect(update.disk.vars["INSTDIR"]).toBe(`${docs}\\App`);
    expect(update.disk.vars["FridayRootOwned"]).toBe("0");
    expect(update.disk.boxes).toHaveLength(1);
    expect(update.disk.boxes[0]?.answer).toBe("IDOK");
    expect(update.disk.boxes[0]?.text).toContain("never deletes that folder");
    // A new installation keeps the hard refusal, and so does an update that has no program there to keep working.
    const fresh = run({ cmdline: `"S.exe" /S /D=${docs}` });
    expect(fresh.aborted).toBe(true);
    expect(fresh.disk.exit).toBe(2);
    const noProgram = run({ updated: true, cmdline: `"S.exe" /S --updated /D=${docs}` });
    expect(noProgram.aborted).toBe(true);
    expect(noProgram.disk.exit).toBe(2);
    // The soft way is for the unsafe list only: a dotted path is refused for an update as for a new installation.
    const dotted = run(
      { updated: true, cmdline: '"S.exe" /S --updated /D=C:\\Users\\owner\\Documents\\.' },
      lived,
    );
    expect(dotted.aborted).toBe(true);
  });
});

describe("the folder page: validation, ownership and the confirmation for a folder that is not FRIDAY's", () => {
  const leave = (typed: string, answers: string[] = [], prepare?: (disk: Disk) => void) => {
    const disk = newDisk({ silent: false, pageText: typed, answers });
    prepare?.(disk);
    const aborted = runFunction(disk, "FridayRootPageLeave");
    return { disk, aborted };
  };

  it("a new folder is accepted and marked as FRIDAY's; the page leaves the exit code alone", () => {
    const { disk, aborted } = leave("D:\\FRIDAY\\");
    expect(aborted).toBe(false);
    expect(disk.vars["INSTDIR"]).toBe("D:\\FRIDAY\\App");
    expect(disk.vars["FridayRootOwned"]).toBe("1");
    expect(disk.created).toEqual([]);
    expect(disk.exit).toBe(0);
  });

  it("a folder that only looks like FRIDAY's (config, models, a program with no mark) is asked about too", () => {
    for (const files of [
      ["config\\a.json"],
      ["models\\m", "config\\a"],
      ["App\\FRIDAY.exe", "database\\friday.sqlite3"],
    ]) {
      const asked = leave("D:\\Work", ["IDYES"], (d) => settle(d, "D:\\Work", files));
      expect(asked.aborted, files.join()).toBe(false);
      expect(asked.disk.boxes, files.join()).toHaveLength(1);
      expect(asked.disk.vars["FridayRootOwned"], files.join()).toBe("0");
      const refused = leave("D:\\Work", ["IDNO"], (d) => settle(d, "D:\\Work", files));
      expect(refused.aborted, files.join()).toBe(true);
    }
  });

  it("a folder adopted before is not asked about again", () => {
    const { disk, aborted } = leave("D:\\Work", [], (d) => {
      settle(d, "D:\\Work", ["tax.pdf"]);
      d.reg["Software\\FRIDAY\\AdoptedRoot"] = "D:\\Work";
    });
    expect(aborted).toBe(false);
    expect(disk.boxes).toEqual([]);
    expect(disk.vars["FridayRootOwned"]).toBe("0");
  });

  it("a refusal keeps the owner on the page: a message, an abort, no exit code, nothing created", () => {
    for (const typed of [
      "D:\\.",
      "\\\\nas\\share\\FRIDAY",
      "C:\\Users\\owner\\Downloads",
      "C:\\Users\\owner\\Pictures",
      "Z:\\FRIDAY",
      "C:\\Program Files\\FRIDAY",
    ]) {
      const { disk, aborted } = leave(typed);
      expect(aborted, typed).toBe(true);
      expect(disk.boxes.length, typed).toBe(1);
      expect(disk.exit, typed).toBe(0);
      expect(disk.created, typed).toEqual([]);
    }
  });

  it("a folder with other files in it needs a Yes, is then used unmarked, and No keeps the owner on the page", () => {
    const foreign = (disk: Disk) => settle(disk, "D:\\Stuff", ["tax.pdf", "photos\\a.jpg"]);
    const yes = leave("D:\\Stuff", ["IDYES"], foreign);
    expect(yes.aborted).toBe(false);
    expect(yes.disk.vars["FridayRootOwned"]).toBe("0");
    expect(yes.disk.vars["INSTDIR"]).toBe("D:\\Stuff\\App");
    expect(yes.disk.boxes[0]?.text).toContain("D:\\Stuff");
    expect(yes.disk.boxes[0]?.text).toContain("never deleted");
    const no = leave("D:\\Stuff", ["IDNO"], foreign);
    expect(no.aborted).toBe(true);
    expect(no.disk.vars["INSTDIR"]).toBe(newDisk().vars["INSTDIR"]);
    expect(no.disk.exit).toBe(0);
  });

  it("the program folder of an existing installation is taken for its parent, never nested as App\\App", () => {
    const { disk, aborted } = leave("D:\\FRIDAY\\App\\", [], (d) => {
      settle(d, "D:\\FRIDAY", ["App\\FRIDAY.exe", "database\\friday.sqlite3"]);
      d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\FRIDAY";
    });
    expect(aborted).toBe(false);
    expect(disk.vars["FridayRoot"]).toBe("D:\\FRIDAY");
    expect(disk.vars["INSTDIR"]).toBe("D:\\FRIDAY\\App");
    expect(disk.vars["FridayRootOwned"]).toBe("1");
  });
});

describe("customInstall makes the folder and the ownership mark only when files are installed", () => {
  const head = (() => {
    const body = nshMacro("customInstall").body;
    return body.slice(0, body.indexOf('DetailPrint "Verifying and repairing'));
  })();
  const install = (owned: string, over: Partial<Disk> = {}) => {
    const disk = newDisk({ silent: true, ...over });
    disk.vars["FridayRoot"] = "D:\\FRIDAY";
    disk.vars["FridayRootOwned"] = owned;
    disk.vars["FridayRootPre"] = ",models,";
    disk.vars["INSTDIR"] = "D:\\FRIDAY\\App";
    disk.vars["EXEDIR"] = "E:\\Build\\release";
    runNsh(disk, head);
    return disk;
  };

  it("creates the root, writes the pointer and, for a folder FRIDAY owns, the OwnedRoot mark in the registry", () => {
    const disk = install("1");
    expect(disk.created).toEqual(["D:\\FRIDAY"]);
    expect(disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\FRIDAY");
    expect(disk.reg["Software\\FRIDAY\\OwnedRoot"]).toBe("D:\\FRIDAY");
    // No file lands in the folder: the owner's Git checkout and Downloads stay as they were.
    expect(Object.keys(disk.written)).toEqual([]);
    // The one file customInstall may write is the safety copy's "extracted" flag, and only when that copy exists.
    expect(head).not.toMatch(/\bFileWrite\b/);
    expect(head.match(/\bFileOpen\b/g)).toHaveLength(1);
    const flagAt = head.indexOf("FileOpen");
    expect(
      head.lastIndexOf(
        '${If} ${FileExists} "$FridayRoot\\backup\\${FRIDAY_APP_DIR}.previous\\FRIDAY.exe"',
        flagAt,
      ),
    ).toBeGreaterThan(-1);
  });

  it("never marks a folder the owner adopted with files of his own in it, nor one nobody checked", () => {
    for (const owned of ["0", "", "refused"]) {
      const disk = install(owned);
      expect(disk.reg["Software\\FRIDAY\\OwnedRoot"], owned).toBeUndefined();
      expect(disk.reg["Software\\FRIDAY\\WorkspacePath"], owned).toBe("D:\\FRIDAY");
    }
    // An adopted folder is remembered as adopted, with the data folders it already had.
    const adopted = install("0");
    expect(adopted.reg["Software\\FRIDAY\\AdoptedRoot"]).toBe("D:\\FRIDAY");
    expect(adopted.reg["Software\\FRIDAY\\AdoptedPreexisting"]).toBe(",models,");
    const own = install("1");
    expect(own.reg["Software\\FRIDAY\\AdoptedRoot"]).toBeUndefined();
    expect(own.reg["Software\\FRIDAY\\AdoptedPreexisting"]).toBeUndefined();
  });

  it("writes the folder's creation time with the mark, and drops it with the mark", () => {
    const own = install("1", {
      born: { [lc("D:\\FRIDAY")]: "133790000000000000" },
      fileIds: { [lc("D:\\FRIDAY")]: "77" },
    });
    expect(own.reg["Software\\FRIDAY\\OwnedRootStamp"]).toBe(stampOf("133790000000000000", "77"));
    const adopted = newDisk({ silent: true });
    adopted.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\FRIDAY";
    adopted.reg["Software\\FRIDAY\\OwnedRootStamp"] = "133790000000000000";
    adopted.vars["FridayRoot"] = "D:\\FRIDAY";
    adopted.vars["FridayRootOwned"] = "0";
    adopted.vars["FridayRootPre"] = ",";
    runNsh(adopted, head);
    expect(adopted.reg["Software\\FRIDAY\\OwnedRoot"]).toBeUndefined();
    expect(adopted.reg["Software\\FRIDAY\\OwnedRootStamp"]).toBeUndefined();
    // A folder whose time Windows does not give keeps no stale stamp.
    const unknown = newDisk({ silent: true, born: { [lc("D:\\FRIDAY")]: "" } });
    unknown.reg["Software\\FRIDAY\\OwnedRootStamp"] = "1";
    unknown.vars["FridayRoot"] = "D:\\FRIDAY";
    unknown.vars["FridayRootOwned"] = "1";
    runNsh(unknown, head);
    expect(unknown.reg["Software\\FRIDAY\\OwnedRoot"]).toBe("D:\\FRIDAY");
    expect(unknown.reg["Software\\FRIDAY\\OwnedRootStamp"]).toBeUndefined();
  });

  it("a stale mark never survives a re-adoption, and a stale adoption never survives a mark", () => {
    const adopted = newDisk();
    adopted.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\FRIDAY";
    adopted.vars["FridayRoot"] = "D:\\FRIDAY";
    adopted.vars["FridayRootOwned"] = "0";
    adopted.vars["FridayRootPre"] = ",";
    runNsh(adopted, head);
    expect(adopted.reg["Software\\FRIDAY\\OwnedRoot"]).toBeUndefined();
    const owned = newDisk();
    owned.reg["Software\\FRIDAY\\AdoptedRoot"] = "D:\\FRIDAY";
    owned.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",models,";
    owned.vars["FridayRoot"] = "D:\\FRIDAY";
    owned.vars["FridayRootOwned"] = "1";
    runNsh(owned, head);
    expect(owned.reg["Software\\FRIDAY\\AdoptedRoot"]).toBeUndefined();
    expect(owned.reg["Software\\FRIDAY\\AdoptedPreexisting"]).toBeUndefined();
  });

  it("FRIDAY Test never writes, moves or removes the official FRIDAY's ownership marks", () => {
    // Both products share HKCU\Software\FRIDAY\WorkspacePath; the marks decide what the official uninstaller may erase.
    for (const owned of ["1", "0"]) {
      const disk = newDisk({ silent: true });
      disk.vars["PRODUCT_NAME"] = "FRIDAY Test";
      disk.vars["FridayRoot"] = "D:\\FRIDAY";
      disk.vars["FridayRootOwned"] = owned;
      disk.vars["FridayRootPre"] = ",models,";
      disk.vars["INSTDIR"] = "D:\\FRIDAY\\TestApp";
      disk.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\Official";
      disk.reg["Software\\FRIDAY\\AdoptedRoot"] = "D:\\Adopted";
      disk.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",memory,";
      runNsh(disk, head);
      expect(disk.reg["Software\\FRIDAY\\OwnedRoot"], owned).toBe("D:\\Official");
      expect(disk.reg["Software\\FRIDAY\\AdoptedRoot"], owned).toBe("D:\\Adopted");
      expect(disk.reg["Software\\FRIDAY\\AdoptedPreexisting"], owned).toBe(",memory,");
      // The shared folder pointer is still written, as before.
      expect(disk.reg["Software\\FRIDAY\\WorkspacePath"], owned).toBe("D:\\FRIDAY");
    }
  });

  it("starts in the user's own shell context and has one Abort: the new program is not whole, before anything is written", () => {
    expect(head.trimStart().startsWith("; The user's own folders")).toBe(true);
    expect(head).toContain("SetShellVarContext current");
    expect(head.indexOf("SetShellVarContext current")).toBeLessThan(head.indexOf("WriteRegStr"));
    const body = nshMacro("customInstall").body;
    // Only the refusal of an incomplete unpack (exit code 3, the previous program put back) may stop Setup; the Python block
    // after it never aborts, so the program, its shortcuts and its uninstaller are always registered.
    expect(body.match(/^\s*Abort\s*$/gm)).toHaveLength(1);
    const abortAt = body.search(/^\s*Abort\s*$/m);
    expect(body.lastIndexOf("SetErrorLevel 3", abortAt)).toBeGreaterThan(-1);
    expect(body.lastIndexOf("Call FridayAppSettle", abortAt)).toBeGreaterThan(-1);
    expect(abortAt).toBeLessThan(body.indexOf("CreateDirectory"));
    expect(abortAt).toBeLessThan(body.indexOf("WriteRegStr"));
    expect(body.slice(body.indexOf('DetailPrint "Verifying and repairing'))).not.toMatch(
      /^\s*(Abort|Quit)\s*$/m,
    );
  });
});

describe("a root left by the published release (no ownership marks) is granted Delete-all of FRIDAY's data folders only when every proof holds", () => {
  const ROOT = "D:\\FRIDAY";
  const UNINSTALLER = `"${ROOT}\\App\\Uninstall FRIDAY.exe" /currentuser`;
  /** What a FRIDAY 1.2.5.7 install holds: the program, its uninstaller, the app's own root files and the data folders. */
  const LEGACY_FILES = [
    "App\\FRIDAY.exe",
    "App\\Uninstall FRIDAY.exe",
    "config\\settings.json",
    "memory\\permanent\\a.txt",
    "conversations\\history\\a.txt",
    "brain-data\\knowledge\\a.txt",
    "database\\friday.sqlite3",
    "models\\local\\m.gguf",
    "voices\\v.wav",
    "downloads\\d.zip",
    "runtime\\setup-plan.json",
    "root.json",
    "permissions.json",
    "inventory.json",
  ];
  const legacy = (
    prepare?: (disk: Disk) => void,
    over: Partial<Disk> = {},
  ): { disk: Disk; aborted: boolean } => {
    const disk = newDisk({ updated: true, cmdline: '"S.exe" /S --updated --force-run', ...over });
    settle(disk, ROOT, LEGACY_FILES);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = ROOT;
    disk.reg[`${INSTALL_KEY}\\InstallLocation`] = `${ROOT}\\App`;
    disk.reg[`${UNINSTALL_KEY}\\UninstallString`] = UNINSTALLER;
    prepare?.(disk);
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted };
  };
  const granted = (disk: Disk) =>
    disk.vars["FridayRootOwned"] === "0" && disk.vars["FridayRootPre"] === ",";
  const head = (() => {
    const body = nshMacro("customInstall").body;
    return body.slice(0, body.indexOf('DetailPrint "Verifying and repairing'));
  })();

  it("grants it in the upgrade path: adopted, nothing marked as pre-existing, so Delete all can take the data folders", () => {
    const { disk, aborted } = legacy();
    expect(aborted).toBe(false);
    expect(disk.vars["FridayRootOwned"]).toBe("0");
    expect(disk.vars["FridayRootPre"]).toBe(",");
    expect(disk.boxes).toEqual([]);
    // customInstall then writes the adoption record the uninstaller reads: AdoptedRoot, and the list "," (nothing before).
    runNsh(disk, head);
    expect(disk.reg["Software\\FRIDAY\\AdoptedRoot"]).toBe(ROOT);
    expect(disk.reg["Software\\FRIDAY\\AdoptedPreexisting"]).toBe(",");
    expect(disk.reg["Software\\FRIDAY\\OwnedRoot"]).toBeUndefined();
    expect(disk.reg["Software\\FRIDAY\\OwnedRootStamp"]).toBeUndefined();
  });

  it("without the grant the data folders stay recorded as the owner's, exactly as before (control)", () => {
    const { disk } = legacy((d) => settle(d, ROOT, ["notes.txt"]));
    expect(disk.vars["FridayRootOwned"]).toBe("0");
    const pre = disk.vars["FridayRootPre"] ?? "";
    for (const name of [
      "memory",
      "conversations",
      "brain-data",
      "database",
      "models",
      "voices",
      "runtime",
    ])
      expect(pre, name).toContain(`,${name},`);
  });

  it("(a) the first entry that is not on FRIDAY's closed list ends the scan: a file or a folder of the owner's, any name", () => {
    for (const stranger of [
      "notes.txt",
      "taxes",
      "taxes\\2024.pdf",
      ".git",
      "package.json",
      "src\\a.ts",
      "Zeta.txt",
    ]) {
      const { disk } = legacy((d) => settle(d, ROOT, [stranger]));
      expect(granted(disk), stranger).toBe(false);
      expect(disk.vars["FridayRootOwned"], stranger).toBe("0");
    }
    // The scan stops at the first stranger: the shipped loop jumps out before it asks Windows about the next entry.
    const body = nshFunction("FridayLegacyRoot");
    const strangerAt = body.indexOf("friday_leg_fail");
    expect(strangerAt).toBeGreaterThan(-1);
    expect(body.indexOf("FindFirst")).toBeLessThan(
      body.indexOf('GetFileAttributesW(w "$FridayRoot\\$R1")'),
    );
    expect(body).toMatch(/StrCmp \$R4 "" friday_leg_fail/);
    expect(body).toContain("FindClose");
  });

  it("(a) the list is closed and is FRIDAY's own: every folder of the contract, the data folders and the root files, nothing else", () => {
    const names = [
      ...nshFunction("FridayLegacyRoot").matchAll(/!insertmacro FridayLegacy(Dir|File) "([^"]+)"/g),
    ].map((m) => `${m[1]}:${m[2]}`);
    const folders = names.filter((n) => n.startsWith("Dir:")).map((n) => n.slice(4).toLowerCase());
    for (const name of contract.NAMES) {
      const want = name === "app" ? "app" : name;
      expect(folders, name).toContain(want);
    }
    for (const name of ["testapp", "profiles", "conversations", "brain-data", "backup"])
      expect(folders, name).toContain(name);
    const files = names.filter((n) => n.startsWith("File:")).map((n) => n.slice(5));
    for (const name of [
      "root.json",
      "permissions.json",
      "inventory.json",
      "integrity.json",
      "registry.json",
      "boot.json",
      "workspace.json",
    ])
      expect(files, name).toContain(name);
    // Nothing a person keeps in a project or a download folder is on it.
    for (const bad of [
      "src",
      "kernel",
      "node_modules",
      ".git",
      "package.json",
      "downloads.zip",
      "notes.txt",
      "desktop.ini",
    ])
      expect([...folders, ...files.map((f) => f.toLowerCase())], bad).not.toContain(bad);
  });

  it("(a) a root the published release has already run in still proves legacy: the files its app writes are on the list", () => {
    // README.md, CHANGELOG.md, .gitignore and workspace.json.bak are written into the root by the app itself
    // (electron/workspace.cjs, root-registry.cjs); a real owner's root holds them, so they must not read as strangers.
    const own = ["README.md", "CHANGELOG.md", ".gitignore", "workspace.json.bak"];
    expect(granted(legacy((d) => settle(d, ROOT, own)).disk)).toBe(true);
    // One stranger beside them still stops the grant.
    expect(granted(legacy((d) => settle(d, ROOT, [...own, "notes.txt"])).disk)).toBe(false);
    // The Windows smoke seeds the same files, so it proves this against the real installer.
    const smoke = readFileSync(join(projectRoot, "scripts", "windows-installer-smoke.ps1"), "utf8");
    for (const name of own) expect(smoke, name).toContain(`"${name}"`);
  });

  it("(a) a root this build has already run in (the exact layout the hosted smoke read back) still proves legacy; a stranger still blocks", () => {
    const folders = [
      "agents",
      "ai",
      "assets",
      "backend",
      "backups",
      "brain-data",
      "browser",
      "cache",
      "config",
      "conversations",
      "core",
      "data",
      "database",
      "debug",
      "docs",
      "downloads",
      "experimental",
      "frontend",
      "installer",
      "knowledge",
      "library",
      "logs",
      "memory",
      "models",
      "modules",
      "plugins",
      "preferences",
      "projects",
      "providers",
      "runtime",
      "sandbox",
      "security",
      "skills",
      "state",
      "tasks",
      "temporary",
      "testing",
      "tools",
      "updates",
      "voices",
      "workflows",
      "workspace",
    ];
    const files = [
      ".gitignore",
      "boot.json",
      "CHANGELOG.md",
      "friday.json",
      "integrity.json",
      "inventory.json",
      "manifest.json",
      "permissions.json",
      "README.md",
      "registry.json",
      "root.json",
      "storage.json",
      "version.json",
      "workspace.json",
      "workspace.json.bak",
    ];
    const own = [...folders.map((f) => `${f}\\.keep`), ...files];
    expect(granted(legacy((d) => settle(d, ROOT, own)).disk)).toBe(true);
    expect(granted(legacy((d) => settle(d, ROOT, [...own, "notes.txt"])).disk)).toBe(false);
    // Every top-level folder the layout creates (the capability and data trees) is on the list, whatever its name.
    const listed = [...nshFunction("FridayLegacyRoot").matchAll(/FridayLegacyDir "([^"]+)"/g)].map(
      (m) => m[1]!.toLowerCase(),
    );
    const layout = JSON.parse(
      readFileSync(join(projectRoot, "config", "project-structure.json"), "utf8"),
    ) as {
      trees: Record<string, { folders?: string[] }>;
    };
    const program = new Set<string>(contract.OWNERSHIP.program as string[]);
    const tops = new Set<string>();
    for (const f of [
      ...(layout.trees["capabilities"]?.folders ?? []),
      ...(layout.trees["data"]?.folders ?? []),
    ])
      tops.add(f.split("/")[0]!);
    for (const top of tops) if (!program.has(top)) expect(listed, top).toContain(top.toLowerCase());
  });

  it("(b) an entry that is a junction or a symbolic link (reparse bit 1024), whatever its name, stops the grant", () => {
    for (const link of ["models", "memory", "App", "runtime", "config", "library", "root.json"]) {
      const { disk } = legacy((d) => {
        settle(d, ROOT, [link === "library" || link === "root.json" ? link : `${link}\\x.txt`]);
        d.links = [`${ROOT}\\${link}`];
      });
      expect(granted(disk), link).toBe(false);
    }
    // The root itself being a link is no grant either.
    expect(granted(legacy((d) => (d.links = [ROOT])).disk)).toBe(false);
    const body = nshFunction("FridayLegacyRoot");
    expect(body).toContain("& 1024");
    expect(body.indexOf('GetFileAttributesW(w "$FridayRoot\\$R1")')).toBeGreaterThan(
      body.indexOf("FindFirst"),
    );
    // The root itself is asked about first.
    expect(body.indexOf('GetFileAttributesW(w "$FridayRoot")')).toBeLessThan(
      body.indexOf("FindFirst"),
    );
  });

  it("(b) a root file name that is a folder is a stranger too", () => {
    expect(granted(legacy().disk)).toBe(true);
    expect(granted(legacy((d) => settle(d, ROOT, ["root.json\\x"])).disk)).toBe(false);
  });

  it("(c) every path is written the way Windows spells it before it is compared: short names and a trailing backslash", () => {
    // Setup is told the root with /D=; the registry (written by an older Setup) spells the same folder with a short name and
    // a trailing backslash. Windows would find the files through either spelling, so the short ones are on the disk too.
    const short = {
      short: { "friday~1": "FRIDAY" },
      cmdline: '"S.exe" /S --updated /D=D:\\FRIDAY',
    };
    const spelled = legacy((d) => {
      settle(d, "D:\\FRIDAY~1", ["App\\Uninstall FRIDAY.exe"]);
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY~1\\";
      d.reg[`${INSTALL_KEY}\\InstallLocation`] = "D:\\FRIDAY~1\\App\\";
      d.reg[`${UNINSTALL_KEY}\\UninstallString`] =
        '"D:\\FRIDAY~1\\App\\Uninstall FRIDAY.exe" /currentuser';
    }, short);
    expect(granted(spelled.disk)).toBe(true);
    // The same spellings with no short-name table: Windows would not equate them, and nothing is granted.
    const unlike = legacy(
      (d) => {
        settle(d, "D:\\FRIDAY~1", ["App\\Uninstall FRIDAY.exe"]);
        d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY~1\\";
        d.reg[`${INSTALL_KEY}\\InstallLocation`] = "D:\\FRIDAY~1\\App\\";
        d.reg[`${UNINSTALL_KEY}\\UninstallString`] =
          '"D:\\FRIDAY~1\\App\\Uninstall FRIDAY.exe" /currentuser';
      },
      { cmdline: '"S.exe" /S --updated /D=D:\\FRIDAY' },
    );
    expect(granted(unlike.disk)).toBe(false);
    const body = nshFunction("FridayNormalizeSpelling");
    expect(body.indexOf("GetFullPathNameW")).toBeGreaterThan(-1);
    expect(body.indexOf("GetFullPathNameW")).toBeLessThan(body.indexOf("GetLongPathNameW"));
    const legacyBody = nshFunction("FridayLegacyRoot");
    // WorkspacePath, InstallLocation, the uninstaller and the root are each normalised, and only then compared.
    expect((legacyBody.match(/Call FridayNormalizeSpelling/g) ?? []).length).toBeGreaterThanOrEqual(
      4,
    );
    expect(legacyBody.indexOf("Call FridayNormalizeSpelling")).toBeLessThan(
      legacyBody.indexOf("FindFirst"),
    );
    expect(legacyBody).toMatch(/ReadRegStr \$FridayNormIn HKCU "Software\\FRIDAY" "WorkspacePath"/);
  });

  it("(c) a different spelling of another folder is never taken for this one", () => {
    for (const change of [
      (d: Disk) => (d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Other"),
      (d: Disk) => (d.reg[`${INSTALL_KEY}\\InstallLocation`] = "D:\\Other\\App"),
      (d: Disk) => (d.reg[`${INSTALL_KEY}\\InstallLocation`] = ROOT),
      (d: Disk) =>
        (d.reg[`${UNINSTALL_KEY}\\UninstallString`] =
          '"D:\\Other\\App\\Uninstall FRIDAY.exe" /currentuser'),
      (d: Disk) =>
        (d.reg[`${UNINSTALL_KEY}\\UninstallString`] = `"${ROOT}\\App\\Elsewhere.exe" /currentuser`),
      (d: Disk) => delete d.reg[`${UNINSTALL_KEY}\\UninstallString`],
      (d: Disk) => delete d.reg[`${INSTALL_KEY}\\InstallLocation`],
    ]) {
      const { disk } = legacy(change);
      expect(granted(disk), change.toString()).toBe(false);
    }
  });

  it("(c) the program and its uninstaller must both be there", () => {
    const noProgram = legacy((d) => {
      for (const t of [...d.tree])
        if (lc(t).startsWith(lc(`${ROOT}\\App\\FRIDAY.exe`))) d.tree.delete(t);
    });
    expect(granted(noProgram.disk)).toBe(false);
    const noUninstaller = legacy((d) => {
      for (const t of [...d.tree]) if (lc(t).includes("uninstall friday.exe")) d.tree.delete(t);
    });
    expect(granted(noUninstaller.disk)).toBe(false);
  });

  it("(e) only in the upgrade path: a fresh install, a root with a mark, or one already adopted decides as before", () => {
    // No old uninstaller registered (a fresh install, or one whose registry entry is gone): nothing is granted.
    const fresh = legacy((d) => {
      delete d.reg[`${UNINSTALL_KEY}\\UninstallString`];
      delete d.reg[`${INSTALL_KEY}\\InstallLocation`];
    });
    expect(granted(fresh.disk)).toBe(false);
    // An adopted root keeps the list it was given then.
    const adopted = legacy((d) => {
      d.reg["Software\\FRIDAY\\AdoptedRoot"] = ROOT;
      d.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",models,";
    });
    expect(adopted.disk.vars["FridayRootPre"]).toBe(",models,");
    // A root with an old OwnedRoot mark that does not hold is adopted with the folders it holds: no grant either.
    const marked = legacy((d) => (d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\Elsewhere"));
    expect(granted(marked.disk)).toBe(false);
    // The shipped call sits behind both guards, and only in the branch of a folder that is not FRIDAY's own.
    const own = nshFunction("FridayRootOwnership");
    const guard = own.indexOf("Call FridayLegacyRoot");
    expect(guard).toBeGreaterThan(own.indexOf("Call FridayRootPreexisting"));
    const before = own.slice(0, guard);
    expect(before.lastIndexOf('${If} $R0 == ""')).toBeGreaterThan(-1);
    expect(before.slice(before.lastIndexOf('${If} $R0 == ""'))).toContain('${AndIf} $R1 == ""');
    expect(own.slice(guard, guard + 200)).toContain('StrCpy $FridayRootPre ","');
    // FRIDAY Test never earns it: it writes no marks.
    const test = legacy(undefined, { vars: { ...newDisk().vars, PRODUCT_NAME: "FRIDAY Test" } });
    expect(granted(test.disk)).toBe(false);
  });

  it("(e) the registry values are read in customInit, where electron-builder's keys exist, and never inside a plain function", () => {
    const probe = nshMacro("FridayLegacyProbe").body;
    expect(probe).toMatch(/!ifdef INSTALL_REGISTRY_KEY[\s\S]*!else\s+!error "/);
    expect(probe).toMatch(/!ifdef UNINSTALL_REGISTRY_KEY[\s\S]*!else\s+!error "/);
    expect(nshMacro("customInit").body).toContain("!insertmacro FridayLegacyProbe");
    for (const fn of ["FridayLegacyRoot", "FridayNormalizeSpelling", "FridayRootOwnership"])
      expect(nshFunction(fn), fn).not.toMatch(/REGISTRY_KEY/);
  });

  it("the wizard path grants it too, after the one question about the FRIDAY install already in the folder", () => {
    const disk = newDisk({ silent: false, updated: false, cmdline: '"S.exe"', answers: ["IDYES"] });
    settle(disk, ROOT, LEGACY_FILES);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = ROOT;
    disk.reg[`${INSTALL_KEY}\\InstallLocation`] = `${ROOT}\\App`;
    disk.reg[`${UNINSTALL_KEY}\\UninstallString`] = UNINSTALLER;
    startSetup(disk);
    expect(runInstallerMacro(disk, "customInit")).toBe(false);
    disk.pageText = ROOT;
    expect(runFunction(disk, "FridayRootPageLeave")).toBe(false);
    expect(disk.boxes).toHaveLength(1);
    expect(disk.vars["FridayRootOwned"]).toBe("0");
    expect(disk.vars["FridayRootPre"]).toBe(",");
  });

  it("creates nothing and writes nothing: the proof is read only", () => {
    const before = withoutNote(legacy().disk.tree);
    const { disk } = legacy();
    expect(withoutNote(disk.tree)).toEqual(before);
    expect(disk.created).toEqual([]);
    expect(disk.reg["Software\\FRIDAY\\AdoptedRoot"]).toBeUndefined();
    for (const fn of ["FridayLegacyRoot", "FridayNormalizeSpelling"])
      expect(nshFunction(fn), fn).not.toMatch(
        /^\s*(CreateDirectory|WriteRegStr|DeleteRegValue|FileOpen|RMDir|Delete|Rename)\b/m,
      );
  });
});

describe("the uninstaller reads OwnedRootStamp again before it calls a root owned, and fails closed", () => {
  const ROOT = "D:\\FRIDAY";
  const uninstall = (stamp: string | undefined, over: (d: Disk) => void = () => {}): Disk => {
    const disk = newDisk({ silent: true });
    settle(disk, ROOT, ["App\\FRIDAY.exe", "database\\friday.sqlite3"]);
    disk.vars["INSTDIR"] = `${ROOT}\\App`;
    disk.vars["FridayUnRoot"] = ROOT;
    disk.vars["FridayUnMode"] = "delete";
    disk.reg["Software\\FRIDAY\\OwnedRoot"] = ROOT;
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = ROOT;
    if (stamp !== undefined) disk.reg["Software\\FRIDAY\\OwnedRootStamp"] = stamp;
    over(disk);
    runNsh(disk, "Call un.FridayRefuseUnsafeRoot");
    return disk;
  };

  it("a stamp that still names this folder keeps it owned", () => {
    expect(uninstall(stampOf("100")).vars["FridayUnOwned"]).toBe("1");
  });

  it("a stamp of another folder (made again, moved, restored) leaves the root adopted: only the named data folders can go", () => {
    expect(uninstall(stampOf("999")).vars["FridayUnOwned"]).toBe("0");
    expect(uninstall("133790000000000000").vars["FridayUnOwned"]).toBe("0");
    expect(uninstall(stampOf("100", "77")).vars["FridayUnOwned"]).toBe("0");
    // A folder whose time Windows does not give cannot match a stamp that exists.
    expect(
      uninstall(stampOf("100"), (d) => (d.born = { [lc(ROOT)]: "" })).vars["FridayUnOwned"],
    ).toBe("0");
  });

  it("no stamp at all (a mark an older Setup wrote) is decided as before: the program is in the folder, so it is owned", () => {
    expect(uninstall(undefined).vars["FridayUnOwned"]).toBe("1");
  });

  it("the stamp is read and compared before FridayUnOwned is set to 1 and stays 1", () => {
    const body = nshFunction("un.FridayRefuseUnsafeRoot");
    const read = body.indexOf('ReadRegStr $R2 HKCU "Software\\FRIDAY" "OwnedRootStamp"');
    const first = body.indexOf('StrCpy $FridayUnOwned "1"');
    const link = body.indexOf("Call un.FridayIsLink");
    expect(read).toBeGreaterThan(-1);
    expect(first).toBeGreaterThan(-1);
    expect(body.indexOf("Call un.FridayFolderStamp")).toBeGreaterThan(first - 1);
    expect(body.indexOf("Call un.FridayFolderStamp")).toBeLessThan(link);
    expect(body.slice(read, link)).toContain('StrCpy $FridayUnOwned "0"');
  });
});

describe("Setup is per user, and a hidden update that cannot close FRIDAY stops with a code instead of a prompt", () => {
  it("forces the current-user install, which removes the all-users page and the elevation to another administrator", () => {
    expect(nshMacro("customInstallMode").body.trim()).toBe('StrCpy $isForceCurrentInstall "1"');
    expect(nsh).not.toContain("WriteRegStr HKLM");
    expect(readFileSync(join(projectRoot, "electron-builder.yml"), "utf8")).toContain(
      "perMachine: false",
    );
  });

  it("closes FRIDAY through an environment variable, never with the program folder inside a quoted PowerShell string", () => {
    const check = nshMacro("customCheckAppRunning").body;
    expect(check).toContain(
      'System::Call \'Kernel32::SetEnvironmentVariable(t "FRIDAY_CLOSE_DIR", t "$INSTDIR")\'',
    );
    expect(check).toContain("$$env:FRIDAY_CLOSE_DIR");
    // The folder is not spelled into the -Command text, where an apostrophe in a name would end the quote.
    const command = check.split(/\r?\n/).find((l) => l.includes("Get-CimInstance")) ?? "";
    expect(command).not.toContain("$INSTDIR");
    expect(check.indexOf("SetEnvironmentVariable")).toBeLessThan(check.indexOf("Get-CimInstance"));
  });

  it("answers its message by itself when nobody can and ends with a non-zero code, so the app's fallback runs", () => {
    const check = nshMacro("customCheckAppRunning").body;
    const at = check.indexOf("MessageBox");
    expect(at).toBeGreaterThan(-1);
    // Both the Setup and the uninstaller wording: a silent run answers Cancel by itself (Retry only for a person).
    const boxes = check.split(/\r?\n/).filter((l) => l.trim().startsWith("MessageBox"));
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box).toContain("MB_RETRYCANCEL");
      expect(box).toMatch(/\/SD IDCANCEL IDRETRY friday_close_again$/);
    }
    expect(check.indexOf("SetErrorLevel 2")).toBeGreaterThan(at);
    expect(check.indexOf("Quit")).toBeGreaterThan(check.indexOf("SetErrorLevel 2"));
    // The app's updater reads that code (electron/update-safety.cjs): a non-zero exit is its signal to fall back.
    const updater = readFileSync(join(projectRoot, "electron/update-safety.cjs"), "utf8");
    expect(updater).toContain('start "" /wait');
    // The old app is reopened only when Setup ended with a non-zero code, which the batch launcher also records.
    expect(updater).toContain('if not "%FRIDAY_SETUP_EXIT%"=="0" start "" "');
    expect(updater).toContain("last-setup-exit.txt");
  });
});

describe("the uninstaller starts only for a real FRIDAY program folder", () => {
  const start = (instdir: string, files: string[], extra: Partial<Disk> = {}) => {
    const disk = newDisk({ silent: true, cmdline: '"U.exe" /S _?=D:\\FRIDAY\\App', ...extra });
    disk.vars["INSTDIR"] = instdir;
    disk.vars["CMDLINE"] = disk.cmdline;
    for (const file of files) addPath(disk, file);
    const aborted = runInstallerMacro(disk, "customUnInit");
    return { disk, aborted };
  };

  it("starts for <root>\\App with FRIDAY.exe in it, in any spelling of the case", () => {
    expect(start("D:\\FRIDAY\\App", ["D:\\FRIDAY\\App\\FRIDAY.exe"]).aborted).toBe(false);
    expect(start("d:\\friday\\app", ["D:\\FRIDAY\\App\\FRIDAY.exe"]).aborted).toBe(false);
  });

  it("a broken installation can still be removed: its own uninstaller proves the folder when FRIDAY.exe is gone", () => {
    // An antivirus took FRIDAY.exe. electron-builder reads exit code 2 from the old uninstaller as a failed update and
    // stops the reinstall, so the uninstaller must start, as long as the folder is a program folder by its name and content.
    const broken = start("D:\\FRIDAY\\App", ["D:\\FRIDAY\\App\\Uninstall FRIDAY.exe"]);
    expect(broken.aborted).toBe(false);
    expect(broken.disk.exit).toBe(0);
    expect(broken.disk.vars["FridayUnMode"]).toBe("keep");
    // The name test stays: a folder that is not <something>\App never starts, even with an uninstaller file in it.
    for (const instdir of [
      "",
      "D:\\",
      "C:\\Users\\owner",
      "C:\\Users\\owner\\Downloads",
      "D:\\FRIDAY",
    ]) {
      const files = [`${instdir}\\Uninstall FRIDAY.exe`, `${instdir}\\FRIDAY.exe`];
      const refused = start(instdir, files);
      expect(refused.aborted, instdir).toBe(true);
      expect(refused.disk.exit, instdir).toBe(2);
    }
    // Neither the program nor the uninstaller in it: nothing proves the folder.
    expect(start("D:\\FRIDAY\\App", ["D:\\FRIDAY\\App\\readme.txt"]).aborted).toBe(true);
  });

  it("stops with exit code 2, before any mode is chosen or anything is touched, for anything else", () => {
    const cases: [string, string[]][] = [
      ["", []],
      ["D:\\", ["D:\\FRIDAY.exe"]],
      ["C:\\Users\\owner", ["C:\\Users\\owner\\FRIDAY.exe"]],
      ["C:\\Users\\owner\\Downloads", ["C:\\Users\\owner\\Downloads\\FRIDAY.exe"]],
      ["D:\\FRIDAY", ["D:\\FRIDAY\\FRIDAY.exe"]],
      ["D:\\FRIDAY\\App2", ["D:\\FRIDAY\\App2\\FRIDAY.exe"]],
      ["D:\\FRIDAY\\App", ["D:\\FRIDAY\\App\\other.exe"]],
      ["D:\\FRIDAY\\TestApp", ["D:\\FRIDAY\\TestApp\\FRIDAY.exe"]],
    ];
    for (const [instdir, files] of cases) {
      const { disk, aborted } = start(instdir, files);
      expect(aborted, instdir).toBe(true);
      expect(disk.exit, instdir).toBe(2);
      expect(disk.boxes[0]?.answer, instdir).toBe("IDOK");
      expect(disk.vars["FridayUnMode"], instdir).toBeUndefined();
    }
  });

  it("the check sits first in customUnInit, before the root is read and before the delete switch", () => {
    const body = nshMacro("customUnInit").body;
    expect(body.indexOf("FRIDAY.exe")).toBeGreaterThan(-1);
    expect(body.indexOf("FRIDAY.exe")).toBeLessThan(body.indexOf('StrCpy $FridayUnMode "keep"'));
    expect(body.indexOf("FRIDAY.exe")).toBeLessThan(body.indexOf("ReadRegStr $FridayUnRoot"));
    // The stock RMDir /r of the program folder comes after customUnInit; the uninstaller's own deletes come after it too.
    expect(body.indexOf("Abort")).toBeLessThan(body.indexOf("Call un.FridayDetectDeleteSwitch"));
  });
});

describe("/DELETEDATA counts only as a whole word of the command line", () => {
  const erase = (cmdline: string): string => {
    const disk = newDisk({ silent: true });
    disk.vars["INSTDIR"] = "D:\\FRIDAY\\App";
    disk.vars["CMDLINE"] = cmdline;
    addPath(disk, "D:\\FRIDAY\\App\\FRIDAY.exe");
    runInstallerMacro(disk, "customUnInit");
    return disk.vars["FridayUnMode"] ?? "";
  };

  it("erases for /S /DELETEDATA in either case, at the end or in the middle", () => {
    for (const cmd of [
      '"U.exe" /S /DELETEDATA',
      '"U.exe" /S /deletedata _?=D:\\FRIDAY\\App',
      '"U.exe" /DELETEDATA /S',
      '"U.exe" /S /DeleteData',
    ])
      expect(erase(cmd), cmd).toBe("delete");
  });

  it("keeps the data for a longer switch, text that merely ends in it, or a silent run without it", () => {
    for (const cmd of [
      '"U.exe" /S /DELETEDATAX',
      '"U.exe" /S /DELETEDATA2 _?=D:\\FRIDAY\\App',
      '"U.exe" /S x/DELETEDATA',
      '"U.exe" /S --not/DELETEDATA',
      '"U.exe" /S',
      '"C:\\a/DELETEDATA\\U.exe" /S',
    ])
      expect(erase(cmd), cmd).toBe("keep");
  });
});

describe("the questions about a folder FRIDAY does not own name every folder Delete-all can remove", () => {
  it("lists all eight, in the adoption question and in the uninstall page, as the code deletes them", () => {
    const named = [...nsh.matchAll(/!insertmacro FridayUnOwnFolder "([^"]+)"/g)].map((m) => m[1]!);
    expect(named).toHaveLength(8);
    const ask = nshFunction("FridayRootOwnership");
    const page = nshFunction("un.FridayDataPageLeave");
    for (const name of named) {
      expect(ask, `adoption question: ${name}`).toContain(name);
      expect(page, `uninstall page: ${name}`).toContain(name);
    }
    // The probe that records what was there before lists the same eight.
    const probed = [...nsh.matchAll(/!insertmacro FridayPreProbe "([^"]+)"/g)].map((m) => m[1]!);
    expect([...probed].sort()).toEqual([...named].sort());
  });
});

describe("the uninstall page asks again before it deletes from a folder FRIDAY did not mark", () => {
  const leave = nshFunction("un.FridayDataPageLeave");

  it("shows its own question for an unmarked folder, with No as the answer nobody gives and as the default button", () => {
    const at = leave.indexOf("Call un.FridayProbeOwned");
    expect(at).toBeGreaterThan(-1);
    const box = leave.slice(at, leave.indexOf("${EndIf}", at));
    expect(box).toContain("MB_DEFBUTTON2");
    expect(box).toContain("/SD IDNO IDYES friday_confirm_delete");
    expect(box).toContain("Abort");
    expect(box).toContain("Only FRIDAY's own data folders");
    expect(box).toContain("The folder and your other files stay");
    // It comes before the questions that name the whole folder, and never sets the "wipe the checkout" choice.
    expect(at).toBeLessThan(
      leave.indexOf("This permanently deletes FRIDAY, all her data AND her source code in:"),
    );
    expect(box).not.toContain("friday_confirm_wipe");
  });

  it("the whole-folder questions are reached only for a folder this uninstaller owns", () => {
    const at = leave.indexOf("Call un.FridayProbeOwned");
    const close = leave.indexOf("${EndIf}", at);
    // The unmarked branch ends in Abort (a No) or jumps away (a Yes): nothing after it runs for an unmarked folder.
    expect(leave.slice(at, close).trimEnd().endsWith("Abort")).toBe(true);
    expect(leave.indexOf("Call un.FridayDetectSource", close)).toBeGreaterThan(close);
  });
});

describe("the uninstall page asks the question that matches what the uninstall will really do", () => {
  // The uninstall page's Leave function, run as the owner answers it: the box is ticked, the question answered Yes.
  const leave = (prepare?: (disk: Disk) => void) => {
    const disk = newDisk({ silent: false, answers: ["IDYES"] });
    disk.vars["INSTDIR"] = "D:\\FRIDAY\\App";
    disk.vars["FridayUnRoot"] = "D:\\FRIDAY";
    disk.vars["FridayUnMode"] = "keep";
    disk.vars["FridayUnDeleteData"] = "box";
    disk.vars["STATE_FridayUnDeleteData"] = "1";
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
    disk.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\FRIDAY";
    settle(disk, "D:\\FRIDAY", ["App\\FRIDAY.exe", "memory\\a"]);
    prepare?.(disk);
    const aborted = runFunction(disk, "un.FridayDataPageLeave");
    return { disk, aborted };
  };

  it("a folder this uninstaller owns gets the whole-folder question", () => {
    const { disk, aborted } = leave();
    expect(aborted).toBe(false);
    expect(disk.boxes).toHaveLength(1);
    const text = disk.boxes[0]?.text ?? "";
    expect(text).toContain("This permanently deletes FRIDAY and all her data in:");
    expect(text).toContain("D:\\FRIDAY");
    expect(text).toContain("they are named next and you decide about them");
    expect(text).toContain("then the folder itself is removed");
    expect(text).toContain("Delete all FRIDAY data?");
    expect(text).not.toContain("that FRIDAY did not make stay");
    expect(text).not.toContain("EVERYTHING");
    expect(disk.vars["FridayUnMode"]).toBe("delete");
    expect(disk.vars["FridayUnWipeSource"]).toBe("0");
  });

  it("files FRIDAY did not make are named in a question of their own: Yes takes them, No keeps them, Cancel erases nothing", () => {
    const his = (answers: string[]) =>
      leave((d) => {
        settle(d, "D:\\FRIDAY", ["tax.txt", "Holiday\\a.jpg", "root.json.bak", "README.md"]);
        d.written["D:\\FRIDAY\\README.md"] = "# FRIDAY Workspace\n";
        d.answers = answers;
      });
    for (const [second, keep] of [
      ["IDYES", "0"],
      ["IDNO", "1"],
    ] as const) {
      const { disk, aborted } = his(["IDYES", second]);
      expect(aborted, second).toBe(false);
      expect(disk.boxes).toHaveLength(2);
      const text = disk.boxes[1]!.text;
      expect(text).toContain("FRIDAY did not make these files and folders in:\r\nD:\\FRIDAY");
      expect(text).toMatch(/\r\n(tax\.txt, Holiday|Holiday, tax\.txt)\r\n/);
      expect(disk.vars["FridayUnMode"], second).toBe("delete");
      expect(disk.vars["FridayUnKeepOthers"], second).toBe(keep);
    }
    const cancelled = his(["IDYES", "IDCANCEL"]);
    expect(cancelled.aborted).toBe(true);
    expect(cancelled.disk.vars["FridayUnMode"]).toBe("keep");
    expect(cancelled.disk.vars["FridayUnKeepOthers"]).toBe("1");
    // Nobody at the screen: his files stay.
    expect(nshFunction("un.FridayDataPageLeave")).toMatch(
      /MB_YESNOCANCEL\|MB_ICONEXCLAMATION\|MB_DEFBUTTON2[\s\S]*?\/SD IDNO IDNO friday_others_stay IDCANCEL friday_others_cancel/,
    );
  });

  it("an owned folder that also holds FRIDAY Test keeps the named erase and says its files stay", () => {
    const { disk, aborted } = leave((d) =>
      settle(d, "D:\\FRIDAY", ["App\\FRIDAY.exe", "TestApp\\FRIDAY.exe"]),
    );
    expect(aborted).toBe(false);
    const text = disk.boxes[0]?.text ?? "";
    expect(text).toContain("This permanently deletes FRIDAY's own program and data folders in:");
    expect(text).toContain("Files and folders of yours in it that FRIDAY did not make stay.");
    expect(text).toContain("FRIDAY Test is installed here too");
    expect(text).not.toContain("WHOLE folder");
  });

  it("a marked folder that this program folder is not in, or that the pointer no longer names, gets the folder-stays question", () => {
    const elsewhere = leave((d) => {
      d.vars["INSTDIR"] = "E:\\Other\\App";
      settle(d, "E:\\Other", ["App\\FRIDAY.exe"]);
    });
    const moved = leave((d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Elsewhere";
    });
    for (const { disk, aborted } of [elsewhere, moved]) {
      expect(aborted).toBe(false);
      expect(disk.boxes).toHaveLength(1);
      expect(disk.boxes[0]?.text).toContain("Only FRIDAY's own data folders");
      expect(disk.boxes[0]?.text).not.toContain("EVERYTHING");
      expect(disk.vars["FridayUnMode"]).toBe("delete");
      expect(disk.vars["FridayUnWipeSource"]).toBe("0");
    }
  });

  it("asking changes nothing the uninstall reads later: the folder, the refusal and the stack stay as they were", () => {
    const { disk } = leave((d) => {
      d.vars["FridayUnRoot"] = "D:\\FRIDAY\\";
      d.vars["FridayUnRefused"] = "0";
    });
    expect(disk.vars["FridayUnRoot"]).toBe("D:\\FRIDAY\\");
    expect(disk.vars["FridayUnRefused"]).toBe("0");
    expect(disk.stack).toEqual([]);
  });
});

describe("FRIDAY Test's own profile follows the keep or erase choice and survives every update", () => {
  const testInstall = (mode: "keep" | "delete" | "", updated = false) => {
    const { root, env } = buildInstall();
    env.vars["PRODUCT_NAME"] = "FRIDAY Test";
    env.vars["FridayUnMode"] = mode;
    if (updated) env.vars["__updated"] = "1";
    mkdirSync(join(root, "profiles", "test", "memory"), { recursive: true });
    writeFileSync(join(root, "profiles", "test", "memory", "chat.db"), "test chats");
    runNsis(macroBody("customUnInstall"), env);
    return { root };
  };
  const kept = (root: string) =>
    readFileSync(join(root, "profiles", "test", "memory", "chat.db"), "utf8");

  it("a keep-data uninstall (the default, and every silent one) keeps <root>\\profiles\\test byte for byte", () => {
    for (const mode of ["", "keep"] as const) {
      const { root } = testInstall(mode);
      expect(kept(root), mode).toBe("test chats");
      expect(existsSync(join(root, "database", "user-content")), mode).toBe(true);
    }
  });

  it("the old uninstaller an in-place update runs first keeps it, even with the erase choice set", () => {
    for (const mode of ["keep", "delete"] as const) {
      const { root } = testInstall(mode, true);
      expect(kept(root), mode).toBe("test chats");
      expect(existsSync(join(root, "database", "user-content")), mode).toBe(true);
    }
  });

  it("only the erase choice removes it, and nothing of the shared folder goes with it", () => {
    const { root } = testInstall("delete");
    expect(existsSync(join(root, "profiles", "test"))).toBe(false);
    expect(existsSync(join(root, "database", "user-content"))).toBe(true);
    expect(existsSync(join(root, "models", "user-content"))).toBe(true);
  });

  it("FRIDAY Test has no way to that choice today: no data page, and a silent /DELETEDATA is ignored for it", () => {
    const silent = nsh.slice(nsh.indexOf("Call un.FridayDetectDeleteSwitch"));
    expect(silent.slice(0, 200)).toContain('${AndIf} "${PRODUCT_NAME}" != "FRIDAY Test"');
    const page = functionBody("un.FridayDataPagePre");
    const testAt = page.indexOf('${If} "${PRODUCT_NAME}" == "FRIDAY Test"');
    expect(testAt).toBeGreaterThan(-1);
    expect(page.slice(testAt, page.indexOf("${EndIf}", testAt))).toContain("Abort");
  });

  it("the profile wipe sits behind the erase choice and the update switch in the shipped text", () => {
    const body = macroBody("customUnInstall")
      .split(/\r?\n/)
      .map((l) => l.trim());
    const at = body.indexOf('RMDir /r "$FridayUnRoot\\profiles\\test"');
    expect(at).toBeGreaterThan(-1);
    const testAt = body.lastIndexOf('${If} "${PRODUCT_NAME}" == "FRIDAY Test"', at);
    expect(body.lastIndexOf('${AndIf} $FridayUnMode == "delete"', at)).toBeGreaterThan(testAt);
    expect(body.lastIndexOf("${IfNot} ${isUpdated}", at)).toBeGreaterThan(
      body.lastIndexOf('${AndIf} $FridayUnMode == "delete"', at),
    );
    expect(body.indexOf("${EndIf}", body.lastIndexOf("${IfNot} ${isUpdated}", at))).toBeGreaterThan(
      at,
    );
  });
});

describe("an update with no WorkspacePath finds the folder from the program folder electron-builder remembers", () => {
  const run = (over: Partial<Disk> = {}, prepare?: (disk: Disk) => void) => {
    const disk = newDisk({ updated: true, cmdline: '"S.exe" /S --updated --force-run', ...over });
    prepare?.(disk);
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted };
  };

  it("takes the parent of <root>\\App as the root, adopts it when it holds no mark, and creates nothing", () => {
    for (const location of ["D:\\Old\\FRIDAY\\App", "D:\\Old\\FRIDAY\\App\\"]) {
      const { disk, aborted } = run({}, (d) => {
        d.reg[`${INSTALL_KEY}\\InstallLocation`] = location;
        settle(d, "D:\\Old\\FRIDAY", ["App\\FRIDAY.exe", "database\\friday.sqlite3"]);
      });
      expect(aborted, location).toBe(false);
      expect(disk.vars["FridayRoot"], location).toBe("D:\\Old\\FRIDAY");
      expect(disk.vars["INSTDIR"], location).toBe("D:\\Old\\FRIDAY\\App");
      expect(disk.vars["FridayRootOwned"], location).toBe("0");
      expect(disk.created, location).toEqual([]);
      expect(disk.made, location).toEqual([]);
      // Reading only: electron-builder's keys are never written or removed before its uninstallOldVersion runs.
      expect(disk.reg[`${INSTALL_KEY}\\InstallLocation`], location).toBe(location);
    }
  });

  it("keeps the root owned when its OwnedRoot mark names it, and the wizard shows it on the folder page", () => {
    for (const silent of [true, false]) {
      const { disk, aborted } = run({ silent }, (d) => {
        d.reg[`${INSTALL_KEY}\\InstallLocation`] = "D:\\Old\\FRIDAY\\App";
        d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\Old\\FRIDAY";
        settle(d, "D:\\Old\\FRIDAY", ["App\\FRIDAY.exe", "memory\\a"]);
      });
      expect(aborted).toBe(false);
      expect(disk.vars["FridayRoot"]).toBe("D:\\Old\\FRIDAY");
      if (silent) expect(disk.vars["FridayRootOwned"]).toBe("1");
      expect(disk.boxes).toEqual([]);
    }
  });

  it("WorkspacePath still wins, and an old program folder with no \\App tail is not a root", () => {
    const pointer = run({}, (d) => {
      d.reg[`${INSTALL_KEY}\\InstallLocation`] = "D:\\Old\\FRIDAY\\App";
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\Data\\FRIDAY";
      settle(d, "D:\\Data\\FRIDAY", ["App\\FRIDAY.exe"]);
    });
    expect(pointer.disk.vars["FridayRoot"]).toBe("D:\\Data\\FRIDAY");
    for (const location of [
      "C:\\Users\\owner\\AppData\\Local\\Programs\\FRIDAY",
      "D:\\App",
      "\\App",
      "",
    ]) {
      const { disk, aborted } = run({}, (d) => {
        d.reg[`${INSTALL_KEY}\\InstallLocation`] = location;
      });
      expect(aborted, location).toBe(false);
      expect(disk.vars["FridayRoot"], location).toBe("C:\\Users\\owner\\FRIDAY-AI-ASSISTANT");
    }
  });

  it("the remembered root goes through the same checks: an unsafe one is refused for a hand-run Setup", () => {
    const { disk, aborted } = run({ updated: false, cmdline: '"S.exe" /S' }, (d) => {
      d.reg[`${INSTALL_KEY}\\InstallLocation`] = "Z:\\FRIDAY\\App";
    });
    expect(disk.vars["FridayRoot"]).toBe("Z:\\FRIDAY");
    expect(aborted).toBe(true);
    expect(disk.exit).toBe(2);
  });

  it("reads electron-builder's key through its define, never a GUID written into the script", () => {
    const init = nshMacro("customInit").body;
    expect(nsh).toContain('ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"');
    expect(nsh).not.toMatch(/HKCU "Software\\\{?[0-9a-f]{8}-/i);
    expect(nsh).not.toMatch(
      /Write\w*Reg\w*\s+\w+\s+"\$\{(UN)?INSTALL_REGISTRY_KEY\}"\s+"(InstallLocation|UninstallString)"/,
    );
    const pointer = init.indexOf('"WorkspacePath"');
    expect(pointer).toBeGreaterThan(-1);
    expect(init.indexOf("FridayRootFromInstallLocation")).toBeGreaterThan(pointer);
    expect(init.indexOf("FridayRootFromInstallLocation")).toBeLessThan(
      init.indexOf('StrCpy $FridayRoot "$PROFILE\\${FRIDAY_DEFAULT_ROOT_NAME}"'),
    );
  });
});

describe("a keep-uninstall leaves the marks, and the next install keeps the folder FRIDAY's own without a question", () => {
  it("a keep-uninstall removes the program and leaves WorkspacePath, OwnedRoot, AdoptedRoot and AdoptedPreexisting", () => {
    const owned = buildInstall();
    runNsis(macroBody("customUnInstall"), owned.env);
    expect(existsSync(join(owned.root, "database", "user-content"))).toBe(true);
    expect(owned.env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(owned.root);
    expect(owned.env.reg["Software\\FRIDAY\\OwnedRoot"]).toBe(owned.root);
    const adopted = buildInstall();
    adopt(adopted.env, adopted.root, ",models,");
    runNsis(macroBody("customUnInstall"), adopted.env);
    expect(adopted.env.reg["Software\\FRIDAY\\AdoptedRoot"]).toBe(adopted.root);
    expect(adopted.env.reg["Software\\FRIDAY\\AdoptedPreexisting"]).toBe(",models,");
  });

  // The registry and the folder as a keep-uninstall leaves them: the data, no program, the pointer, the mark and the
  // stamp (the folder's creation time when Setup marked it, which is still its creation time).
  const BORN = "133790000000000000";
  const afterKeep =
    (root: string, mark = root) =>
    (d: Disk) => {
      settle(d, root, ["memory\\chat.db", "database\\friday.sqlite3", "models\\m.gguf"]);
      d.born = { ...d.born, [lc(root)]: BORN };
      d.reg["Software\\FRIDAY\\WorkspacePath"] = root;
      d.reg["Software\\FRIDAY\\OwnedRoot"] = mark;
      d.reg["Software\\FRIDAY\\OwnedRootStamp"] = stampOf(BORN);
    };

  it("a silent reinstall without /D= and with /D= keeps the folder owned and asks nothing", () => {
    for (const cmdline of ['"S.exe" /S', '"S.exe" /S /D=D:\\FRIDAY']) {
      const disk = newDisk({ cmdline });
      afterKeep("D:\\FRIDAY")(disk);
      startSetup(disk);
      expect(runInstallerMacro(disk, "customInit"), cmdline).toBe(false);
      expect(disk.vars["FridayRoot"], cmdline).toBe("D:\\FRIDAY");
      expect(disk.vars["FridayRootOwned"], cmdline).toBe("1");
      expect(disk.boxes, cmdline).toEqual([]);
    }
  });

  it("the wizard keeps it owned too: no 'already holds other files' question, in any spelling of the mark", () => {
    for (const mark of ["D:\\FRIDAY", "d:\\friday\\"]) {
      const disk = newDisk({ silent: false, pageText: "D:\\FRIDAY", cmdline: '"S.exe"' });
      afterKeep("D:\\FRIDAY", mark)(disk);
      startSetup(disk);
      expect(runInstallerMacro(disk, "customInit")).toBe(false);
      expect(runFunction(disk, "FridayRootPageLeave"), mark).toBe(false);
      expect(disk.vars["FridayRootOwned"], mark).toBe("1");
      expect(disk.boxes, mark).toEqual([]);
    }
  });

  it("a mark that names another folder, a link, or a mark with no pointer and no program is adopted, never owned", () => {
    const other = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY", "D:\\Elsewhere")(other);
    startSetup(other);
    runInstallerMacro(other, "customInit");
    expect(other.vars["FridayRootOwned"]).toBe("0");
    const asked = newDisk({ silent: false, pageText: "D:\\FRIDAY", answers: ["IDYES"] });
    afterKeep("D:\\FRIDAY", "D:\\Elsewhere")(asked);
    runFunction(asked, "FridayRootPageLeave");
    expect(asked.boxes).toHaveLength(1);
    expect(asked.vars["FridayRootOwned"]).toBe("0");
    for (const empty of [false, true]) {
      const link = newDisk({ cmdline: '"S.exe" /S /D=D:\\FRIDAY', links: ["D:\\FRIDAY"] });
      if (empty) settle(link, "D:\\FRIDAY");
      else afterKeep("D:\\FRIDAY")(link);
      startSetup(link);
      runInstallerMacro(link, "customInit");
      expect(link.vars["FridayRootOwned"], String(empty)).toBe("0");
    }
    const noPointer = newDisk({ cmdline: '"S.exe" /S /D=D:\\FRIDAY' });
    afterKeep("D:\\FRIDAY")(noPointer);
    delete noPointer.reg["Software\\FRIDAY\\WorkspacePath"];
    startSetup(noPointer);
    runInstallerMacro(noPointer, "customInit");
    expect(noPointer.vars["FridayRootOwned"]).toBe("0");
  });

  it("REPRO: the owner deletes the folder by hand and makes a new one with his files: adopted, and the wizard asks once", () => {
    // The pointer and the mark stay in HKCU; only the folder is new (a new creation time) and holds the owner's files.
    const remade = (d: Disk) => {
      afterKeep("D:\\FRIDAY")(d);
      d.born = { ...d.born, [lc("D:\\FRIDAY")]: "133800000000000000" };
      settle(d, "D:\\FRIDAY", ["tax.pdf"]);
    };
    for (const cmdline of ['"S.exe" /S', '"S.exe" /S /D=D:\\FRIDAY']) {
      const silent = newDisk({ cmdline });
      remade(silent);
      startSetup(silent);
      expect(runInstallerMacro(silent, "customInit"), cmdline).toBe(false);
      expect(silent.vars["FridayRootOwned"], cmdline).toBe("0");
      expect(silent.boxes, cmdline).toEqual([]);
    }
    for (const answer of ["IDYES", "IDNO"]) {
      const wizard = newDisk({
        silent: false,
        pageText: "D:\\FRIDAY",
        cmdline: '"S.exe"',
        answers: [answer],
      });
      remade(wizard);
      startSetup(wizard);
      expect(runInstallerMacro(wizard, "customInit")).toBe(false);
      const aborted = runFunction(wizard, "FridayRootPageLeave");
      expect(wizard.boxes, answer).toHaveLength(1);
      expect(wizard.boxes[0]?.text, answer).toContain("already holds other files");
      expect(aborted, answer).toBe(answer === "IDNO");
      expect(wizard.vars["FridayRootOwned"], answer).toBe(answer === "IDNO" ? "refused" : "0");
    }
  });

  it("a mark with no stamp (an older Setup wrote it) or an unreadable folder time is adopted when the program is gone", () => {
    const legacy = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY")(legacy);
    delete legacy.reg["Software\\FRIDAY\\OwnedRootStamp"];
    startSetup(legacy);
    runInstallerMacro(legacy, "customInit");
    expect(legacy.vars["FridayRootOwned"]).toBe("0");
    const blank = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY")(blank);
    blank.reg["Software\\FRIDAY\\OwnedRootStamp"] = "";
    blank.born = { [lc("D:\\FRIDAY")]: "" };
    startSetup(blank);
    runInstallerMacro(blank, "customInit");
    expect(blank.vars["FridayRootOwned"]).toBe("0");
    // With its program still in it, the mark alone keeps an installed folder owned, as before (an update of an older install).
    const installed = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY")(installed);
    delete installed.reg["Software\\FRIDAY\\OwnedRootStamp"];
    settle(installed, "D:\\FRIDAY", ["App\\FRIDAY.exe"]);
    startSetup(installed);
    runInstallerMacro(installed, "customInit");
    expect(installed.vars["FridayRootOwned"]).toBe("1");
  });

  it("REPRO: an adopted re-made folder records the owner's data folders, and Delete all keeps them", () => {
    const disk = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY")(disk);
    disk.born = { [lc("D:\\FRIDAY")]: "133800000000000000" };
    settle(disk, "D:\\FRIDAY", ["models\\mine.bin"]);
    startSetup(disk);
    expect(runInstallerMacro(disk, "customInit")).toBe(false);
    expect(disk.vars["FridayRootOwned"]).toBe("0");
    const body = nshMacro("customInstall").body;
    runNsh(disk, body.slice(0, body.indexOf('DetailPrint "Verifying and repairing')));
    const before = disk.reg["Software\\FRIDAY\\AdoptedPreexisting"] ?? "";
    expect(before).toContain(",models,");
    expect(before).not.toBe(",");
    expect(disk.reg["Software\\FRIDAY\\OwnedRoot"]).toBeUndefined();
    // The delete-all of the uninstaller then leaves that folder and the owner's file in it.
    const { root, env } = buildInstall();
    mkdirSync(join(root, "models"), { recursive: true });
    writeFileSync(join(root, "models", "mine.bin"), "owner");
    adopt(env, root, before);
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(readFileSync(join(root, "models", "mine.bin"), "utf8")).toBe("owner");
  });

  it("a folder made again under the same name with the old creation time (NTFS tunnelling) is still a new folder: adopted", () => {
    const tunnel = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY")(tunnel);
    tunnel.fileIds = { [lc("D:\\FRIDAY")]: "8192" };
    startSetup(tunnel);
    runInstallerMacro(tunnel, "customInit");
    expect(tunnel.vars["FridayRootOwned"]).toBe("0");
    expect(tunnel.vars["FridayRootPre"]).toBe(",memory,database,models,");
    // A stamp an earlier build wrote (the creation time alone) is never proof either.
    const old = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY")(old);
    old.reg["Software\\FRIDAY\\OwnedRootStamp"] = BORN;
    startSetup(old);
    runInstallerMacro(old, "customInit");
    expect(old.vars["FridayRootOwned"]).toBe("0");
  });

  it("an owned decision records no pre-existing data, whatever the mark says", () => {
    const disk = newDisk({ cmdline: '"S.exe" /S' });
    afterKeep("D:\\FRIDAY")(disk);
    startSetup(disk);
    runInstallerMacro(disk, "customInit");
    expect(disk.vars["FridayRootOwned"]).toBe("1");
    expect(disk.vars["FridayRootPre"]).toBe("");
  });

  it("a keep-uninstall writes the new stamp of a marked folder while its program is still in it", () => {
    const keep = macroBody("customUnInstall");
    const at = keep.indexOf('"OwnedRootStamp"');
    expect(at).toBeGreaterThan(
      keep.indexOf('DetailPrint "Keeping the FRIDAY data folder and its pointer'),
    );
    const part = keep.slice(
      keep.indexOf('DetailPrint "Keeping the FRIDAY data folder and its pointer'),
    );
    expect(part).toContain("Call un.FridayIsMarkedRoot");
    expect(part).toContain('${AndIf} ${FileExists} "$INSTDIR\\FRIDAY.exe"');
    expect(part.indexOf('${AndIf} ${FileExists} "$INSTDIR\\FRIDAY.exe"')).toBeLessThan(
      part.indexOf("Call un.FridayFolderStamp"),
    );
    expect(part).toContain("Call un.FridayFolderStamp");
    expect(part).toContain('WriteRegStr HKCU "Software\\FRIDAY" "OwnedRootStamp" "$FridayUnStamp"');
    // The installer and the uninstaller read the folder time the same way: one body.
    expect(functionBody("FridayFolderStamp")).toContain("!insertmacro FridayFolderStampBody");
    expect(functionBody("un.FridayFolderStamp")).toContain("!insertmacro FridayFolderStampBody");
    const stamp = nshMacro("FridayFolderStampBody").body;
    expect(stamp).toContain("Kernel32::GetFileInformationByHandle");
    expect(stamp).toContain('StrCpy ${VAR} "$R0-$R4-$R5-$R6"');
  });

  it("the stamp reads only what adding files or sub-folders to the folder never changes", () => {
    // BY_HANDLE_FILE_INFORMATION: attributes 0, creation time 4, last access 12, last write 20, volume serial 28, size 32 and
    // 36, link count 40, file index 44 and 48. Only the creation time, the volume serial and the file index are named; the
    // last access and last write times (which move whenever the folder gets or loses an entry), the attributes and the link
    // count are skipped. On NTFS, ReFS and FAT a root FRIDAY made and then filled with its own sub-folders keeps its stamp.
    // (Wine reports a changing change-time as the creation time, so its folders lose the stamp when they get an entry: that
    // is Wine, and the safe direction, the folder is then adopted and its data stays.)
    expect(nshMacro("FridayFolderStampBody").body).toContain(
      "System::Call '*$R3(i, l .R0, l, l, i .R4, i, i, i, i .R5, i .R6)'",
    );
  });
});

describe("a Setup run by hand never silently replaces a newer FRIDAY with an older one", () => {
  const newer = (() => {
    const parts = SETUP_VERSION.split(".");
    parts[parts.length - 1] = String(Number(parts[parts.length - 1]) + 1);
    return parts.join(".");
  })();
  const older = (() => {
    const parts = SETUP_VERSION.split(".").map(Number);
    if (parts[parts.length - 1]! > 0) parts[parts.length - 1]! -= 1;
    else parts[0]! -= 1;
    return parts.join(".");
  })();
  const run = (installed: string | null, over: Partial<Disk> = {}) => {
    const disk = newDisk({ cmdline: '"S.exe" /S /D=D:\\FRIDAY', ...over });
    if (installed !== null) disk.reg[`${UNINSTALL_KEY}\\DisplayVersion`] = installed;
    settle(disk, "D:\\FRIDAY", ["App\\FRIDAY.exe", "memory\\a"]);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
    disk.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\FRIDAY";
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted };
  };

  it("reads the setup version this build writes", () => {
    expect(SETUP_VERSION).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(versionCompare(newer, SETUP_VERSION)).toBe("1");
    expect(versionCompare(older, SETUP_VERSION)).toBe("2");
  });

  it("an older or equal installed FRIDAY (or none) goes on with no question, silent or wizard", () => {
    for (const installed of [null, older, SETUP_VERSION, "1.0.0"])
      for (const silent of [true, false]) {
        const { disk, aborted } = run(installed, { silent });
        expect(aborted, `${installed} ${silent}`).toBe(false);
        expect(disk.boxes, `${installed} ${silent}`).toEqual([]);
        expect(disk.exit).toBe(0);
      }
  });

  it("a silent Setup older than the installed FRIDAY stops with exit code 2, writes nothing and names the switch", () => {
    const { disk, aborted } = run(newer);
    expect(aborted).toBe(true);
    expect(disk.exit).toBe(2);
    expect(disk.boxes).toHaveLength(1);
    expect(disk.boxes[0]?.text).toContain("older than the installed FRIDAY");
    expect(disk.boxes[0]?.text).toContain("/ALLOWDOWNGRADE");
    expect(disk.boxes[0]?.answer).toBe("IDOK");
    // Nothing of FRIDAY is written; the only file is the one-line Setup note in %TEMP% that says why it stopped.
    expect(Object.keys(disk.written)).toEqual([NOTE_FILE]);
    expect(disk.written[NOTE_FILE]).toMatch(
      /^FRIDAY \S+ downgrade: the installed FRIDAY is \S+\r\n$/,
    );
    expect(disk.reg[`${UNINSTALL_KEY}\\DisplayVersion`]).toBe(newer);
  });

  it("a silent Setup with the whole-word switch /ALLOWDOWNGRADE goes on; a longer or partial word does not count", () => {
    for (const cmdline of [
      '"S.exe" /S /ALLOWDOWNGRADE /D=D:\\FRIDAY',
      '"S.exe" /allowdowngrade /S /D=D:\\FRIDAY',
      "S.exe /S /ALLOWDOWNGRADE",
    ]) {
      const { disk, aborted } = run(newer, { cmdline });
      expect(aborted, cmdline).toBe(false);
      expect(disk.boxes, cmdline).toEqual([]);
    }
    for (const cmdline of [
      '"S.exe" /S /ALLOWDOWNGRADEX /D=D:\\FRIDAY',
      '"S.exe" /S x/ALLOWDOWNGRADE /D=D:\\FRIDAY',
      '"C:\\ /ALLOWDOWNGRADE \\S.exe" /S /D=D:\\FRIDAY',
      '"S.exe" /S /D=D:\\FRIDAY /ALLOWDOWNGRADE',
    ]) {
      const { disk, aborted } = run(newer, { cmdline });
      expect(aborted, cmdline).toBe(true);
      expect(disk.exit, cmdline).toBe(2);
    }
  });

  it("the wizard asks once with No as the default: No stops Setup, Yes goes on", () => {
    const no = run(newer, { silent: false, cmdline: '"S.exe"', answers: ["IDNO"] });
    expect(no.aborted).toBe(true);
    expect(no.disk.boxes).toHaveLength(1);
    expect(no.disk.boxes[0]?.text).toContain("older than the installed FRIDAY");
    const line = nsh
      .split(/\r?\n/)
      .find((l) => l.includes("MB_YESNO") && l.includes("is older than $FridayVerWho ($0)"));
    expect(line).toContain("MB_DEFBUTTON2");
    expect(line).toContain("/SD IDNO");
    const yes = run(newer, { silent: false, cmdline: '"S.exe"', answers: ["IDYES"] });
    expect(yes.aborted).toBe(false);
    expect(yes.disk.vars["INSTDIR"]).toBe("D:\\FRIDAY\\App");
  });

  it("the app's own update (--updated) is never asked: the updater refuses a downgrade itself", () => {
    const { disk, aborted } = run(newer, { updated: true, cmdline: '"S.exe" /S --updated' });
    expect(aborted).toBe(false);
    expect(disk.boxes).toEqual([]);
  });
});

describe("Setup is per user only: /allusers is refused before electron-builder could restart it elevated", () => {
  const run = (cmdline: string, over: Partial<Disk> = {}) => {
    const disk = newDisk({ cmdline, ...over });
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted };
  };

  it("a silent or wizard Setup with /allusers or /ALLUSERS stops with exit code 2 and one message", () => {
    for (const cmdline of [
      '"S.exe" /S /allusers /D=D:\\New',
      '"S.exe" /S /ALLUSERS',
      "S.exe /AllUsers /S",
    ]) {
      const { disk, aborted } = run(cmdline);
      expect(aborted, cmdline).toBe(true);
      expect(disk.exit, cmdline).toBe(2);
      expect(disk.boxes, cmdline).toHaveLength(1);
      expect(disk.boxes[0]?.text, cmdline).toContain("/allusers");
      expect(disk.boxes[0]?.answer, cmdline).toBe("IDOK");
      expect(
        disk.made.filter((f) => exists(disk, f)),
        cmdline,
      ).toEqual([]);
    }
    const wizard = run('"S.exe" /allusers', { silent: false, answers: ["IDOK"] });
    expect(wizard.aborted).toBe(true);
    expect(wizard.disk.exit).toBe(2);
  });

  it("refuses everything electron-builder could read as all-users: a longer word, a value, a tab, inside another word", () => {
    for (const cmdline of [
      '"S.exe" /S /allusersX /D=D:\\New',
      '"S.exe" /S x/allusers',
      '"S.exe" /S /allusers=1',
      '"S.exe" /S\t/allusers',
      '"S.exe" /S /D=D:\\New /allusers',
    ]) {
      const { disk, aborted } = run(cmdline);
      expect(aborted, cmdline).toBe(true);
      expect(disk.exit, cmdline).toBe(2);
      expect(disk.boxes[0]?.text, cmdline).toContain("/allusers");
    }
  });

  it("/currentuser, /ALLOWDOWNGRADE, a /D= folder and the app's own update arguments are fine", () => {
    for (const cmdline of [
      '"S.exe" /S /currentuser',
      '"S.exe" /S /ALLOWDOWNGRADE /D=D:\\All users',
      '"S.exe" /S --updated --force-run',
    ]) {
      const { aborted, disk } = run(cmdline);
      expect(aborted, cmdline).toBe(false);
      expect(disk.boxes, cmdline).toEqual([]);
    }
    const safety = readFileSync(join(projectRoot, "electron/update-safety.cjs"), "utf8");
    expect(safety).toContain('const SILENT_UPDATE_ARGS = ["/S", "--updated", "--force-run"];');
    expect(safety.toLowerCase()).not.toContain("/allusers");
  });

  it("is checked first in customInit, before anything reads the registry or the folder", () => {
    const init = nshMacro("customInit").body;
    const at = init.indexOf("!insertmacro FridayRefuseAllUsers");
    expect(at).toBeGreaterThan(-1);
    expect(nshMacro("FridayRefuseAllUsers").body).toContain('StrCpy $FridayCmdWord "/allusers"');
    expect(nshMacro("FridayRefuseAllUsers").body).toContain("Call FridayHasCmdText");
    expect(at).toBeLessThan(init.indexOf("Call FridayDetectCmdRoot"));
  });
});

describe("the registry keys customInit reads are electron-builder's own defines, and a rename stops the build", () => {
  it("electron-builder's template defines both names this script uses", () => {
    expect(DEFINED.has("INSTALL_REGISTRY_KEY")).toBe(true);
    expect(DEFINED.has("UNINSTALL_REGISTRY_KEY")).toBe(true);
  });

  it("every !ifdef on them ends in !else with !error, so a renamed key cannot compile to nothing", () => {
    const lines = nsh.split(/\r?\n/).map((l) => l.trim());
    const opens = lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => /^!ifdef (UN)?INSTALL_REGISTRY_KEY$/.test(l));
    expect(opens.length).toBeGreaterThanOrEqual(2);
    for (const { l, i } of opens) {
      let depth = 0;
      let elseAt = -1;
      let end = -1;
      for (let j = i + 1; j < lines.length && end < 0; j++) {
        const x = lines[j]!;
        if (/^!if(n?def|macrodef)?\b/.test(x)) depth++;
        else if (x === "!endif" && depth === 0) end = j;
        else if (x === "!endif") depth--;
        else if (x === "!else" && depth === 0) elseAt = j;
      }
      expect(elseAt, l).toBeGreaterThan(i);
      expect(lines[elseAt + 1], l).toMatch(/^!error "/);
      expect(end, l).toBeGreaterThan(elseAt);
    }
  });
});

describe("the downgrade check reads pre-release versions the way the release line does", () => {
  const run = (setup: string, installed: string) => {
    const disk = newDisk({ cmdline: '"S.exe" /S /D=D:\\FRIDAY' });
    disk.vars["__setupVersion"] = setup;
    disk.reg[`${UNINSTALL_KEY}\\DisplayVersion`] = installed;
    settle(disk, "D:\\FRIDAY", ["App\\FRIDAY.exe"]);
    startSetup(disk);
    return { aborted: runInstallerMacro(disk, "customInit"), disk };
  };

  it("the model is WordFunc's VersionCompare: numbered parts, a pre-release number compares as a number", () => {
    expect(versionCompare("1.2.5.8-test.10", "1.2.5.8-test.9")).toBe("1");
    expect(versionCompare("1.2.5.8-test.9", "1.2.5.8-test.10")).toBe("2");
    expect(versionCompare("1.2.5.8", "1.2.5.8")).toBe("0");
    expect(versionCompare("1.2.5", "1.2.5.0")).toBe("0");
    expect(versionCompare("1.2.10.0", "1.2.9.9")).toBe("1");
    // WordFunc alone reads a pre-release as newer than its own release (the extra ".N" part): the guard compares the
    // release part first so that is never taken for a downgrade.
    expect(versionCompare("1.2.5.8-test.1", "1.2.5.8")).toBe("1");
  });

  it("refuses an older pre-release and an older release; lets a newer one and the release of an installed pre-release go on", () => {
    const refused: [string, string][] = [
      ["1.2.5.8-test.9", "1.2.5.8-test.10"],
      ["1.2.5.8-test.3", "1.2.5.8"],
      ["1.2.5.7", "1.2.5.8-test.1"],
    ];
    const allowed: [string, string][] = [
      ["1.2.5.8-test.10", "1.2.5.8-test.9"],
      ["1.2.5.8", "1.2.5.8-test.3"],
      ["1.2.5.8-test.3", "1.2.5.7"],
      ["1.2.5.8-test.3", "1.2.5.8-test.3"],
    ];
    for (const [setup, installed] of refused) {
      const { aborted, disk } = run(setup, installed);
      expect(aborted, `${setup} over ${installed}`).toBe(true);
      expect(disk.exit, `${setup} over ${installed}`).toBe(2);
    }
    for (const [setup, installed] of allowed) {
      const { aborted, disk } = run(setup, installed);
      expect(aborted, `${setup} over ${installed}`).toBe(false);
      expect(disk.boxes, `${setup} over ${installed}`).toEqual([]);
    }
  });
});

describe("the data remembers the newest FRIDAY that wrote it, so an older Setup after a keep-uninstall still asks", () => {
  const bump = (by: number) => {
    const parts = SETUP_VERSION.split(".").map(Number);
    parts[parts.length - 1]! += by;
    if (parts[parts.length - 1]! < 0) {
      parts[parts.length - 1] = 0;
      parts[0]! -= 1;
    }
    return parts.join(".");
  };
  const NEWER = bump(1);
  const OLDER = bump(-1);
  // The registry and folder a keep-uninstall leaves: no Apps & Features entry any more, only FRIDAY's own values.
  const afterKeep = (data: Record<string, string>, over: Partial<Disk> = {}) => {
    const disk = newDisk({ cmdline: '"S.exe" /S /D=D:\\FRIDAY', ...over });
    settle(disk, "D:\\FRIDAY", ["memory\\chat.db", "database\\friday.sqlite3"]);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
    for (const [name, value] of Object.entries(data)) disk.reg[`Software\\FRIDAY\\${name}`] = value;
    return disk;
  };
  const setup = (disk: Disk) => {
    startSetup(disk);
    return runInstallerMacro(disk, "customInit");
  };

  it("an older Setup run silently after a keep-uninstall stops with exit code 2 and names the newer version", () => {
    const disk = afterKeep({ DataVersion: NEWER });
    expect(setup(disk)).toBe(true);
    expect(disk.exit).toBe(2);
    expect(disk.boxes).toHaveLength(1);
    // Only the data remembers the newer FRIDAY (no Apps & Features entry any more): the message says so.
    expect(disk.boxes[0]?.text).toContain(
      `older than the FRIDAY that last used this data (${NEWER})`,
    );
    expect(disk.boxes[0]?.text).not.toContain("the installed FRIDAY");
    const allowed = afterKeep(
      { DataVersion: NEWER },
      { cmdline: '"S.exe" /S /ALLOWDOWNGRADE /D=D:\\FRIDAY' },
    );
    expect(setup(allowed)).toBe(false);
  });

  it("the wizard asks once with No as the default", () => {
    const no = afterKeep(
      { DataVersion: NEWER },
      { silent: false, cmdline: '"S.exe"', answers: ["IDNO"] },
    );
    expect(setup(no)).toBe(true);
    expect(no.boxes).toHaveLength(1);
    const yes = afterKeep(
      { DataVersion: NEWER },
      { silent: false, cmdline: '"S.exe"', answers: ["IDYES"] },
    );
    expect(setup(yes)).toBe(false);
  });

  it("an equal or older data version, or the app's own update, goes on with no question", () => {
    for (const value of [SETUP_VERSION, OLDER, "1.0.0"]) {
      const disk = afterKeep({ DataVersion: value });
      expect(setup(disk), value).toBe(false);
      expect(disk.boxes, value).toEqual([]);
    }
    const update = afterKeep(
      { DataVersion: NEWER },
      { updated: true, cmdline: '"S.exe" /S --updated' },
    );
    expect(setup(update)).toBe(false);
  });

  it("a missing, empty or garbled data version never blocks", () => {
    for (const value of [null, "", "abc", "v9.9.9.9", "9x", ".9", "-9", "99 99"]) {
      const disk = afterKeep(value === null ? {} : { DataVersion: value });
      expect(setup(disk), String(value)).toBe(false);
      expect(disk.boxes, String(value)).toEqual([]);
    }
  });

  it("the higher of the Apps & Features version and the data version decides", () => {
    const data = afterKeep({ DataVersion: NEWER });
    data.reg[`${UNINSTALL_KEY}\\DisplayVersion`] = OLDER;
    expect(setup(data)).toBe(true);
    const app = afterKeep({ DataVersion: OLDER });
    app.reg[`${UNINSTALL_KEY}\\DisplayVersion`] = NEWER;
    expect(setup(app)).toBe(true);
    const pre = afterKeep({ DataVersion: `${SETUP_VERSION}-test.1` });
    expect(setup(pre), "a release over its own pre-release").toBe(false);
  });

  it("FRIDAY Test and FRIDAY never gate each other: each has its own value", () => {
    const test = (data: Record<string, string>) => {
      const disk = afterKeep(data);
      disk.vars["PRODUCT_NAME"] = "FRIDAY Test";
      return setup(disk);
    };
    expect(test({ DataVersion: NEWER })).toBe(false);
    expect(test({ DataVersionTest: NEWER })).toBe(true);
    expect(setup(afterKeep({ DataVersionTest: NEWER }))).toBe(false);
  });

  it("Setup writes the version it installs, keeps a newer one an allowed downgrade went over, and Test writes its own", () => {
    const body = nshMacro("customInstall").body;
    const head = body.slice(0, body.indexOf('DetailPrint "Verifying and repairing'));
    const install = (product: string, existing?: Record<string, string>) => {
      const disk = newDisk({ silent: true });
      disk.vars["PRODUCT_NAME"] = product;
      disk.vars["FridayRoot"] = "D:\\FRIDAY";
      disk.vars["FridayRootOwned"] = "1";
      disk.vars["INSTDIR"] = "D:\\FRIDAY\\App";
      for (const [k, v] of Object.entries(existing ?? {})) disk.reg[`Software\\FRIDAY\\${k}`] = v;
      runNsh(disk, head);
      return disk.reg;
    };
    expect(install("FRIDAY")["Software\\FRIDAY\\DataVersion"]).toBe(SETUP_VERSION);
    expect(install("FRIDAY", { DataVersion: OLDER })["Software\\FRIDAY\\DataVersion"]).toBe(
      SETUP_VERSION,
    );
    expect(install("FRIDAY", { DataVersion: NEWER })["Software\\FRIDAY\\DataVersion"]).toBe(NEWER);
    expect(install("FRIDAY", { DataVersion: "abc" })["Software\\FRIDAY\\DataVersion"]).toBe(
      SETUP_VERSION,
    );
    const test = install("FRIDAY Test", { DataVersion: OLDER });
    expect(test["Software\\FRIDAY\\DataVersionTest"]).toBe(SETUP_VERSION);
    expect(test["Software\\FRIDAY\\DataVersion"]).toBe(OLDER);
    // One name per product, defined once with the program folder.
    expect(nsh).toMatch(
      /!if "\$\{PRODUCT_NAME\}" == "FRIDAY Test"\r?\n\s+!define FRIDAY_DATA_VERSION "DataVersionTest"\r?\n!else\r?\n\s+!define FRIDAY_DATA_VERSION "DataVersion"\r?\n!endif/,
    );
  });

  it("keep-uninstall keeps every ownership and version value; a complete removal leaves no FRIDAY key at all", () => {
    const fridayValues = (reg: Record<string, string>) =>
      Object.keys(reg)
        .filter((k) => k.startsWith("Software\\FRIDAY\\"))
        .map((k) => k.slice("Software\\FRIDAY\\".length))
        .sort();
    const owned = buildInstall();
    owned.env.reg["Software\\FRIDAY\\OwnedRootStamp"] = stampOf("1");
    owned.env.reg["Software\\FRIDAY\\DataVersion"] = SETUP_VERSION;
    owned.env.reg["Software\\FRIDAY\\DataVersionTest"] = SETUP_VERSION;
    owned.env.reg["Software\\FRIDAY\\InstallSourceDir"] = "E:\\Build";
    runNsis(macroBody("customUnInstall"), owned.env);
    expect(fridayValues(owned.env.reg)).toEqual(
      ["DataVersion", "DataVersionTest", "OwnedRoot", "OwnedRootStamp", "WorkspacePath"].sort(),
    );
    const adopted = buildInstall();
    adopt(adopted.env, adopted.root, ",models,");
    adopted.env.reg["Software\\FRIDAY\\DataVersion"] = SETUP_VERSION;
    runNsis(macroBody("customUnInstall"), adopted.env);
    expect(fridayValues(adopted.env.reg)).toEqual(
      ["AdoptedPreexisting", "AdoptedRoot", "DataVersion", "WorkspacePath"].sort(),
    );
    // Delete all that keeps something (an adopted folder's own models): the pointer, the record and the version stay.
    const partial = buildInstall();
    adopt(partial.env, partial.root, ",models,");
    partial.env.reg["Software\\FRIDAY\\DataVersion"] = SETUP_VERSION;
    partial.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), partial.env);
    expect(fridayValues(partial.env.reg)).toEqual(
      ["AdoptedPreexisting", "AdoptedRoot", "DataVersion", "WorkspacePath"].sort(),
    );
    // A complete removal of an owned folder: nothing of HKCU\\Software\\FRIDAY stays.
    const wipe = buildInstall();
    wipe.env.reg["Software\\FRIDAY\\OwnedRootStamp"] = stampOf("1");
    // The folder is the one Setup stamped: the uninstaller reads the stamp again and it still matches.
    wipe.env.vars["__stamp"] = stampOf("1");
    wipe.env.reg["Software\\FRIDAY\\DataVersion"] = SETUP_VERSION;
    wipe.env.reg["Software\\FRIDAY\\DataVersionTest"] = SETUP_VERSION;
    wipe.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), wipe.env);
    expect(fridayValues(wipe.env.reg)).toEqual([]);
  });
});

describe("no path ever reaches cmd.exe, where an & in a folder name would split the command", () => {
  it("every cmd.exe call in the installer and its helpers only starts PowerShell from the system folder", () => {
    const sources = [
      nsh,
      ...readdirSync(join(projectRoot, "installer/build"))
        .filter((f) => f.endsWith(".ps1"))
        .map((f) => readFileSync(join(projectRoot, "installer/build", f), "utf8")),
    ];
    for (const text of sources)
      for (const line of text.split(/\r?\n/).filter((l) => !/^\s*[;#]/.test(l))) {
        for (const m of line.matchAll(/cmd(?:\.exe)?\s+\/[ck]\b/gi)) {
          const rest = line.slice(m.index);
          expect(rest, line).toMatch(
            /^cmd\.exe \/c start "" \/min "\$SYSDIR\\WindowsPowerShell\\v1\.0\\powershell\.exe" /,
          );
          // The PowerShell it starts never calls cmd again, and takes its folders from the environment only.
          const ps = rest.slice(rest.indexOf("powershell.exe") + 14);
          expect(ps, line).not.toMatch(/\bcmd(\.exe)?\b/i);
          expect(ps, line).not.toMatch(/\$(INSTDIR|FridayUn\w+|FridayRoot|TEMP|EXEDIR|PROFILE)\b/);
        }
        expect(line, line).not.toMatch(/Start-Process\s+(-FilePath\s+)?["']?cmd/i);
      }
  });

  it("a root named D:\\A&B travels to the sweeper in its environment, exactly as it is", () => {
    const { root, env } = buildInstall((b) => join(b, "A&B"));
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe(root);
    const sweep = nsh.split(/\r?\n/).find((l) => l.includes("FRIDAY_SWEEP_ROOT) |")) ?? "";
    expect(sweep).toContain("try { [IO.Directory]::Delete(");
  });
});

describe("the old uninstaller an update runs first leaves the program folder to electron-builder's all-or-nothing move", () => {
  it("an update keeps App\\runtime and App\\resources\\app.asar.unpacked; a real uninstall removes them", () => {
    for (const updated of [true, false]) {
      const { instdir, env } = buildInstall();
      mkdirSync(join(instdir, "resources", "app.asar.unpacked"), { recursive: true });
      writeFileSync(join(instdir, "runtime", "python.exe"), "py");
      if (updated) env.vars["__updated"] = "1";
      runNsis(macroBody("customUnInstall"), env);
      expect(existsSync(join(instdir, "runtime", "python.exe")), String(updated)).toBe(updated);
      expect(existsSync(join(instdir, "resources", "app.asar.unpacked")), String(updated)).toBe(
        updated,
      );
    }
  });
});

describe("Delete all checks what really went, keeps FRIDAY Test when it is installed, and never erases data inside the program", () => {
  const keys = (reg: Record<string, string>, key: string) =>
    Object.keys(reg).filter((k) => k.startsWith(`${key}\\`));

  it("an owned Delete all that leaves a locked file keeps the pointer and the key, names it, and claims no complete removal", () => {
    const { root, env } = buildInstall();
    writeFileSync(join(root, "database", "friday.sqlite3"), "busy");
    env.locked = [join(root, "database", "friday.sqlite3")];
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(existsSync(join(root, "database", "friday.sqlite3"))).toBe(true);
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    expect(env.vars["FridayUnKept"]).toContain("database");
    expect((env.details ?? []).join("\n")).not.toContain("Nothing of FRIDAY is left");
    expect(env.boxes?.[0]).toContain("Kept in it:");
    // The status line of the uninstall list never wraps: the folder and each kept item are lines of their own.
    const log = env.details ?? [];
    const at = log.indexOf("Kept in:");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(log[at + 1]).toBe(`  ${root}`);
    expect(log.slice(at + 2, -1)).toContain("  - database (still in use)");
    expect(log.indexOf("FRIDAY's pointer to the folder was kept.")).toBeGreaterThan(at + 2);
  });

  it("an owned Delete all with nothing left still removes the whole key and says so", () => {
    const { env } = buildInstall();
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(keys(env.reg, "Software\\FRIDAY")).toEqual([]);
    expect((env.details ?? []).join("\n")).toContain("Nothing of FRIDAY is left");
  });

  it("a FRIDAY Test installed in the same folder keeps its program, its profile and its key through FRIDAY's Delete all", () => {
    const { root, env } = buildInstall();
    mkdirSync(join(root, "TestApp"), { recursive: true });
    writeFileSync(join(root, "TestApp", "FRIDAY.exe"), "test program");
    mkdirSync(join(root, "profiles", "test"), { recursive: true });
    writeFileSync(join(root, "profiles", "test", "chat.db"), "test chats");
    env.reg["Software\\FRIDAY Test\\InstallPath"] = join(root, "TestApp");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(readFileSync(join(root, "TestApp", "FRIDAY.exe"), "utf8")).toBe("test program");
    expect(readFileSync(join(root, "profiles", "test", "chat.db"), "utf8")).toBe("test chats");
    expect(existsSync(join(root, "memory"))).toBe(false);
    expect(existsSync(join(root, "database"))).toBe(false);
    expect(env.reg["Software\\FRIDAY Test\\InstallPath"]).toBe(join(root, "TestApp"));
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    expect(env.vars["FridayUnKept"]).toContain("FRIDAY Test");
    // The confirmation says so before anything is deleted.
    expect(functionBody("un.FridayDataPageLeave")).toContain("$FridayUnTestNote");
  });

  it("in delete mode a registered folder inside the program folder is refused and its data rescued, never erased", () => {
    const { base, instdir, env } = buildInstall();
    const nested = join(instdir, "data");
    mkdirSync(join(nested, "memory"), { recursive: true });
    writeFileSync(join(nested, "memory", "user-content"), "memory");
    env.reg["Software\\FRIDAY\\WorkspacePath"] = nested;
    env.reg["Software\\FRIDAY\\OwnedRoot"] = nested;
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    const preserved = join(base, "profile", "FRIDAY");
    expect(readFileSync(join(preserved, "memory", "user-content"), "utf8")).toBe("memory");
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(preserved);
    expect(env.vars["FridayUnRefused"]).toBe("1");
  });
});

describe("the uninstall page never offers Delete for a folder the uninstall would refuse", () => {
  const probe = (root: string) => {
    const disk = newDisk({ silent: false });
    disk.vars["INSTDIR"] = `${root}\\App`;
    disk.vars["FridayUnRoot"] = root;
    disk.vars["FridayUnMode"] = "keep";
    disk.vars["FridayUnRefused"] = "0";
    settle(disk, root, ["App\\FRIDAY.exe"]);
    runFunction(disk, "un.FridayProbeOwned");
    return disk;
  };

  it("the probe reports the refusal and changes nothing the uninstall reads later", () => {
    for (const root of ["C:\\Users\\owner\\Documents", "D:\\"]) {
      const disk = probe(root);
      expect(disk.vars["FridayUnProbeRefused"], root).toBe("1");
      expect(disk.vars["FridayUnRoot"], root).toBe(root);
      expect(disk.vars["FridayUnRefused"], root).toBe("0");
      expect(disk.vars["FridayUnMode"], root).toBe("keep");
    }
    expect(probe("D:\\FRIDAY").vars["FridayUnProbeRefused"]).toBe("0");
  });

  it("the box is shown but switched off for a refused folder", () => {
    const pre = nshFunction("un.FridayDataPagePre");
    const at = pre.indexOf('${If} $FridayUnProbeRefused == "1"');
    expect(at).toBeGreaterThan(pre.lastIndexOf("${NSD_CreateCheckbox} 0 56u"));
    expect(pre.slice(at, pre.indexOf("${EndIf}", at))).toContain(
      "EnableWindow $FridayUnDeleteData 0",
    );
  });
});

describe("electron-builder's --delete-app-data switch can never erase the FRIDAY folder", () => {
  const run = (place: (b: string) => string, cmdline: string) => {
    const { root, env } = buildInstall(place);
    adopt(env, root, ",memory,database,models,config,agents,skills,");
    env.vars["CMDLINE"] = cmdline;
    let aborted = false;
    try {
      runNsis(macroBody("customUnInstall"), env);
    } catch (error) {
      if (!(error instanceof UninstallStopped)) throw error;
      aborted = true;
    }
    return { root, env, aborted };
  };

  it("stops the uninstall, deleting nothing, when the switch would take a folder that is or holds the FRIDAY folder", () => {
    const { root, env, aborted } = run(
      (b) => join(b, "appdata", "FRIDAY"),
      '"U.exe" /S --delete-app-data _?=D:\\FRIDAY\\App',
    );
    expect(aborted).toBe(true);
    expect(readFileSync(join(root, "memory", "user-content"), "utf8")).toBe("memory");
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    expect(env.boxes?.[0]).toContain("--delete-app-data");
    expect(env.boxes?.[0]).toContain("/SD IDOK");
  });

  it("goes on as before when the FRIDAY folder is elsewhere, or without the switch", () => {
    expect(run((b) => join(b, "FRIDAY"), '"U.exe" /S --delete-app-data').aborted).toBe(false);
    expect(run((b) => join(b, "appdata", "FRIDAY"), '"U.exe" /S').aborted).toBe(false);
  });
});

describe("the Start-menu Uninstall shortcut", () => {
  it("is created by Setup beside FRIDAY's own shortcut and points at the real uninstaller", () => {
    const install = nshMacro("customInstall").body;
    expect(install).toContain(
      'CreateShortCut "$SMPROGRAMS\\${MENU_FILENAME}\\Uninstall ${PRODUCT_NAME}.lnk" "$INSTDIR\\${UNINSTALL_FILENAME}"',
    );
  });

  it("is removed by a real uninstall in both modes and kept by an update's old uninstaller", () => {
    for (const [mode, updated] of [
      ["keep", false],
      ["delete", false],
      ["keep", true],
    ] as const) {
      const { base, env } = buildInstall();
      const menu = join(base, "Programs");
      mkdirSync(join(menu, "FRIDAY"), { recursive: true });
      const link = join(menu, "FRIDAY", "Uninstall FRIDAY.lnk");
      writeFileSync(link, "link");
      env.vars["SMPROGRAMS"] = menu;
      env.vars["PRODUCT_NAME"] = "FRIDAY";
      env.vars["FridayUnMode"] = mode;
      if (updated) env.vars["__updated"] = "1";
      runNsis(macroBody("customUnInstall"), env);
      expect(existsSync(link), `${mode} updated=${updated}`).toBe(updated);
    }
  });
});

describe("Setup's first look at the folder: a drive root, an empty /D=, a moved folder, a synced folder, FRIDAY's own program", () => {
  const init = (over: Partial<Disk>, prepare?: (disk: Disk) => void) => {
    const disk = newDisk(over);
    prepare?.(disk);
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted };
  };
  const leave = (typed: string, answers: string[] = [], prepare?: (disk: Disk) => void) => {
    const disk = newDisk({ silent: false, pageText: typed, answers });
    prepare?.(disk);
    const aborted = runFunction(disk, "FridayRootPageLeave");
    return { disk, aborted };
  };

  it("the wizard text names the program folder with the define, so FRIDAY Test says TestApp", () => {
    const disk = newDisk({ silent: false, pageText: "D:\\FRIDAY" });
    settle(disk, "D:\\FRIDAY", ["database\\friday.sqlite3"]);
    runFunction(disk, "FridayRootDetect");
    expect(disk.pageLabels?.["FridayDetectedText"]).toContain("Only D:\\FRIDAY\\App is replaced.");
    const body = nshFunction("FridayRootDetect");
    expect(body).toContain("Only $FridayRoot\\${FRIDAY_APP_DIR} is replaced.");
    expect(body).not.toContain("\\App is replaced");
  });

  it("the detected-folder list reads (a, b) with no leading space or dangling comma", () => {
    const disk = newDisk({ silent: false, pageText: "D:\\FRIDAY" });
    settle(disk, "D:\\FRIDAY", ["database\\friday.sqlite3", "memory\\x"]);
    runFunction(disk, "FridayRootDetect");
    expect(disk.pageLabels?.["FridayDetectedText"]).toContain(
      "detected (database, memory) - it will be",
    );
  });

  it("the page text boxes are tall enough for their wrapped text, and the Browse button keeps a margin", () => {
    expect(nsh).toContain('${NSD_CreateLabel} 0 56u 100% 40u ""');
    expect(nsh).toContain('${NSD_CreateBrowseButton} 82% 38u 17% 12u "Browse..."');
    const boxes = nsh.match(/NSD_CreateCheckbox\} 0 52u 100% (\d+)u "Delete/g) ?? [];
    expect(boxes).toHaveLength(4);
    // Two lines of the wizard's text (8 units each) and the frame around them.
    for (const box of boxes)
      expect(Number(/(\d+)u "Delete/.exec(box)![1])).toBeGreaterThanOrEqual(20);
    // Nothing on the page lies over the control before it, and the last one ends inside the page (140 units).
    const page = nshFunction("un.FridayDataPagePre");
    const rows = [
      ...page.matchAll(/\$\{NSD_Create(?:Label|Checkbox)\} \d+u? (\d+)u? 9?[\d]+% (\d+)u/g),
    ].map((m) => [Number(m[1]), Number(m[1]) + Number(m[2])] as const);
    const starts = [...new Set(rows.map(([top]) => top))].sort((a, b) => a - b);
    expect(starts).toEqual([0, 28, 35, 52, 73, 93]);
    for (const [top, bottom] of rows.filter(([at]) => at !== 28)) {
      const next = starts.filter((at) => at !== 28).find((at) => at > top) ?? 140;
      expect(bottom, `${top}u`).toBeLessThanOrEqual(next);
    }
  });

  it("the wizard footer shows the four-part public version", () => {
    expect(nshMacro("customHeader").body).toContain(
      'BrandingText "${PRODUCT_NAME} ${FRIDAY_DISPLAY_VERSION}"',
    );
  });

  it("a Setup started from a drive root never takes the drive as the CMD build folder", () => {
    for (const exedir of ["D:", "D:\\"]) {
      const { disk, aborted } = init({ cmdline: '"S.exe" /S' }, (d) => {
        d.vars["EXEDIR"] = exedir;
        settle(d, "D:\\", ["scripts\\build-windows.cmd"]);
      });
      expect(aborted, exedir).toBe(false);
      expect(disk.vars["FridayBuildRoot"], exedir).toBe("");
      expect(disk.vars["FridayRoot"], exedir).toBe("C:\\Users\\owner\\FRIDAY-AI-ASSISTANT");
      expect(disk.exit, exedir).toBe(0);
    }
    // A real build folder one level down is still found.
    const { disk } = init({ cmdline: '"S.exe" /S' }, (d) => {
      d.vars["EXEDIR"] = "D:\\Build\\release";
      settle(d, "D:\\Build", ["scripts\\build-windows.cmd"]);
    });
    expect(disk.vars["FridayRoot"]).toBe("D:\\Build");
  });

  it("an empty /D= says to choose a folder, not that a drive is wrong", () => {
    for (const cmdline of ['"S.exe" /S /D=']) {
      const { disk, aborted } = init({ cmdline });
      expect(aborted, cmdline).toBe(true);
      expect(disk.exit, cmdline).toBe(2);
      expect(disk.boxes, cmdline).toHaveLength(1);
      expect(disk.boxes[0]?.text, cmdline).toBe("Please choose a folder.");
    }
    // A whole drive keeps its own reason.
    const drive = init({ cmdline: '"S.exe" /S /D=D:\\' });
    expect(drive.aborted).toBe(true);
    expect(drive.disk.boxes[0]?.text).toContain("not a whole drive");
  });

  it("a folder inside a OneDrive that Windows names in its environment gets the sync warning too", () => {
    const names = ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"];
    for (const name of names) {
      const place = `D:\\Cloud-${name}`;
      const prepare = (d: Disk) => {
        d.env[name] = place;
        settle(d, place);
      };
      const no = leave(`${place}\\FRIDAY`, ["IDNO"], prepare);
      expect(no.aborted, name).toBe(true);
      expect(no.disk.boxes[0]?.text, name).toContain("OneDrive");
      const yes = leave(`${place}\\FRIDAY`, ["IDYES"], prepare);
      expect(yes.aborted, name).toBe(false);
      expect(yes.disk.boxes, name).toHaveLength(1);
    }
    // No environment value, and a plain folder: no question.
    const plain = leave("D:\\FRIDAY");
    expect(plain.aborted).toBe(false);
    expect(plain.disk.boxes).toEqual([]);
  });

  it("the profile's OneDrive folder is asked about once, even when the environment names the same folder", () => {
    const { disk, aborted } = leave(
      "C:\\Users\\owner\\OneDrive\\FRIDAY",
      ["IDYES", "IDYES"],
      (d) => {
        d.env["OneDrive"] = "C:\\Users\\owner\\OneDrive";
        d.env["OneDriveConsumer"] = "C:\\Users\\owner\\OneDrive";
      },
    );
    expect(aborted).toBe(false);
    expect(disk.boxes).toHaveLength(1);
  });

  describe("a remembered folder that is gone (moved or deleted by hand)", () => {
    const gone = "D:\\Gone\\FRIDAY";
    const remembered = (d: Disk) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = gone;
    };

    it("a silent Setup passes over it to the next source instead of building an empty home there", () => {
      const first = init({ cmdline: '"S.exe" /S' }, remembered);
      expect(first.aborted).toBe(false);
      expect(first.disk.vars["FridayRoot"]).toBe("C:\\Users\\owner\\FRIDAY-AI-ASSISTANT");
      expect(first.disk.details?.join("\n")).toContain(`missing:\n  ${gone}`);
      // The program folder electron-builder remembers is the next source when it is really there.
      const next = init({ cmdline: '"S.exe" /S' }, (d) => {
        remembered(d);
        d.reg[`${INSTALL_KEY}\\InstallLocation`] = "E:\\Prog\\FRIDAY\\App";
        settle(d, "E:\\Prog\\FRIDAY", ["App\\FRIDAY.exe", "database\\friday.sqlite3"]);
      });
      expect(next.disk.vars["FridayRoot"]).toBe("E:\\Prog\\FRIDAY");
      // The CMD build folder is a source before it, and still wins.
      const built = init({ cmdline: '"S.exe" /S' }, (d) => {
        remembered(d);
        d.vars["EXEDIR"] = "E:\\Build\\release";
        settle(d, "E:\\Build", ["scripts\\build-windows.cmd"]);
      });
      expect(built.disk.vars["FridayRoot"]).toBe("E:\\Build");
      // The registry is only read: the old pointer stays until a new install writes its own.
      expect(first.disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(gone);
    });

    it("a silent update does the same when the remembered program folder is gone too", () => {
      const { disk, aborted } = init({ updated: true, cmdline: '"S.exe" /S --updated' }, (d) => {
        remembered(d);
        d.reg[`${INSTALL_KEY}\\InstallLocation`] = `${gone}\\App`;
      });
      expect(aborted).toBe(false);
      expect(disk.vars["FridayRoot"]).toBe("C:\\Users\\owner\\FRIDAY-AI-ASSISTANT");
    });

    it("a folder on a drive that is not there is not 'gone': the folder checks refuse it by name", () => {
      const { disk, aborted } = init({ cmdline: '"S.exe" /S' }, (d) => {
        d.reg["Software\\FRIDAY\\WorkspacePath"] = "Y:\\FRIDAY";
      });
      expect(aborted).toBe(true);
      expect(disk.exit).toBe(2);
      expect(disk.vars["FridayRoot"]).toBe("Y:\\FRIDAY");
      expect(disk.boxes[0]?.text).toContain("local drive");
      expect(disk.details ?? []).toEqual([]);
    });

    it("a remembered folder that is there still wins, and an explicit /D= is never second-guessed", () => {
      const there = init({ cmdline: '"S.exe" /S' }, (d) => {
        remembered(d);
        settle(d, gone, ["App\\FRIDAY.exe"]);
      });
      expect(there.disk.vars["FridayRoot"]).toBe(gone);
      expect(there.disk.details ?? []).toEqual([]);
      const given = init({ cmdline: '"S.exe" /S /D=D:\\New' }, remembered);
      expect(given.disk.vars["FridayRoot"]).toBe("D:\\New");
    });

    it("the wizard keeps it as the folder shown, says it is missing, and starts nothing", () => {
      const { disk, aborted } = init(
        { silent: false, cmdline: '"S.exe"', pageText: gone },
        remembered,
      );
      expect(aborted).toBe(false);
      expect(disk.vars["FridayRoot"]).toBe(gone);
      expect(disk.boxes).toEqual([]);
      expect(disk.details?.join("\n")).toContain(`missing:\n  ${gone}`);
      runFunction(disk, "FridayRootDetect");
      const note = disk.pageLabels?.["FridayDetectedText"] ?? "";
      expect(note).toContain("The folder FRIDAY used before is missing");
      expect(note).toContain(`${gone}\\App`);
      // Another folder typed on the page loses the note.
      disk.pageText = "D:\\Other";
      runFunction(disk, "FridayRootDetect");
      expect(disk.pageLabels?.["FridayDetectedText"]).not.toContain("used before");
    });
  });

  describe("a folder that holds the owner's own FRIDAY program, run by hand with no mark", () => {
    const own = (program: string) => (d: Disk) =>
      settle(d, "D:\\FRIDAY", [`${program}\\FRIDAY.exe`, "database\\friday.sqlite3"]);

    it("asks whether to keep using this FRIDAY install, with No as the default, and adopts it on Yes", () => {
      const yes = leave("D:\\FRIDAY", ["IDYES"], own("App"));
      expect(yes.aborted).toBe(false);
      expect(yes.disk.boxes).toHaveLength(1);
      const text = yes.disk.boxes[0]?.text ?? "";
      expect(text).toContain("This folder already holds a FRIDAY install:");
      expect(text).toContain("Keep using it?");
      expect(text).not.toContain("other files");
      expect(text).toContain("D:\\FRIDAY\\App");
      expect(yes.disk.vars["FridayRootOwned"]).toBe("0");
      const no = leave("D:\\FRIDAY", ["IDNO"], own("App"));
      expect(no.aborted).toBe(true);
      expect(no.disk.vars["FridayRootOwned"]).toBe("refused");
      // No answer at all is No.
      expect(nshFunction("FridayRootOwnership")).toMatch(/\/SD IDNO IDYES/);
    });

    it("any other folder keeps the old question about other files", () => {
      const other = leave("D:\\Stuff", ["IDYES"], (d) => settle(d, "D:\\Stuff", ["tax.pdf"]));
      expect(other.disk.boxes[0]?.text).toContain("This folder already holds other files:");
      expect(other.disk.boxes[0]?.text).toContain("Use this folder anyway?");
    });

    it("a silent Setup is unchanged: no question, the folder is adopted", () => {
      const { disk, aborted } = init({ cmdline: '"S.exe" /S /D=D:\\FRIDAY' }, own("App"));
      expect(aborted).toBe(false);
      expect(disk.boxes).toEqual([]);
      expect(disk.vars["FridayRootOwned"]).toBe("0");
    });
  });
});

describe("FRIDAY Test never moves an installed FRIDAY onto another folder through the shared pointer", () => {
  // FRIDAY is installed in D:\FRIDAY: its program, its key and the shared pointer the app reads first.
  const withFriday = (disk: Disk, pointer = true) => {
    settle(disk, "D:\\FRIDAY", ["App\\FRIDAY.exe", "memory\\chat.db"]);
    disk.reg["Software\\FRIDAY\\InstallPath"] = "D:\\FRIDAY\\App";
    if (pointer) disk.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
  };
  const testSetup = (cmdline: string, prepare?: (disk: Disk) => void) => {
    const disk = newDisk({ cmdline });
    disk.vars["PRODUCT_NAME"] = "FRIDAY Test";
    prepare?.(disk);
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted };
  };

  it("a silent Test Setup into another folder stops with code 2 and writes nothing", () => {
    const { disk, aborted } = testSetup('"S.exe" /S /D=D:\\Other', (d) => withFriday(d));
    expect(aborted).toBe(true);
    expect(disk.exit).toBe(2);
    expect(disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\FRIDAY");
    expect(Object.keys(disk.reg).filter((k) => k.startsWith("Software\\FRIDAY Test"))).toEqual([]);
    // The folder the /D= made for this Setup is taken back; FRIDAY's own folder is untouched.
    expect(exists(disk, "D:\\Other")).toBe(false);
    expect(exists(disk, "D:\\FRIDAY\\memory\\chat.db")).toBe(true);
    const text = disk.boxes[0]?.text ?? "";
    expect(text).toContain("D:\\FRIDAY");
    expect(text).toContain("FRIDAY Test shares that folder");
    // The refusal answers itself when nobody can (the gate shows the reason with a silent default).
    const gate = nshMacro("FridayRootGate").body;
    const shared = gate.slice(
      gate.indexOf("Call FridayTestSharedRoot"),
      gate.indexOf("Call FridayValidateRoot"),
    );
    expect(shared).toContain('MessageBox MB_ICONSTOP "$FridayRootMsg" /SD IDOK');
    expect(shared).toContain("!insertmacro FridayRootRefuse");
  });

  it("the wizard says why and stays on the folder page", () => {
    const { disk } = testSetup('"S.exe"', (d) => {
      d.silent = false;
      withFriday(d);
    });
    disk.pageText = "D:\\Other";
    const aborted = runFunction(disk, "FridayRootPageLeave");
    expect(aborted).toBe(true);
    expect(disk.exit).toBe(0);
    expect(disk.boxes.map((b) => b.text).join("\n")).toContain("D:\\FRIDAY");
    expect(disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\FRIDAY");
    // The same folder FRIDAY uses goes on.
    disk.pageText = "D:\\FRIDAY";
    disk.boxes = [];
    disk.answers = ["IDYES"];
    expect(runFunction(disk, "FridayRootPageLeave")).toBe(false);
    expect(disk.vars["INSTDIR"]).toBe("D:\\FRIDAY\\TestApp");
  });

  it("the folder FRIDAY uses is accepted, in any spelling of case or a trailing backslash", () => {
    for (const root of ["D:\\FRIDAY", "d:\\friday\\"]) {
      const { disk, aborted } = testSetup(`"S.exe" /S /D=${root}`, (d) => withFriday(d));
      expect(aborted, root).toBe(false);
      expect(lc(disk.vars["INSTDIR"] ?? ""), root).toBe(lc(`${root.replace(/\\$/, "")}\\TestApp`));
    }
  });

  it("with no pointer the folder of FRIDAY's program decides, and FRIDAY Test still cannot pick another", () => {
    const other = testSetup('"S.exe" /S /D=D:\\Other', (d) => withFriday(d, false));
    expect(other.aborted).toBe(true);
    expect(other.disk.exit).toBe(2);
    const same = testSetup('"S.exe" /S /D=D:\\FRIDAY', (d) => withFriday(d, false));
    expect(same.aborted).toBe(false);
  });

  it("without FRIDAY installed (no program where its key says), FRIDAY Test picks any folder as before", () => {
    const leftPointer = testSetup('"S.exe" /S /D=D:\\Other', (d) => {
      d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
      d.reg["Software\\FRIDAY\\InstallPath"] = "D:\\FRIDAY\\App";
    });
    expect(leftPointer.aborted).toBe(false);
    expect(leftPointer.disk.vars["INSTDIR"]).toBe("D:\\Other\\TestApp");
    const nothing = testSetup('"S.exe" /S /D=D:\\Other');
    expect(nothing.aborted).toBe(false);
  });

  it("FRIDAY itself is never held to its own pointer by this check", () => {
    const disk = newDisk({ cmdline: '"S.exe" /S /D=D:\\Other' });
    withFriday(disk);
    startSetup(disk);
    expect(runInstallerMacro(disk, "customInit")).toBe(false);
    expect(disk.vars["INSTDIR"]).toBe("D:\\Other\\App");
  });

  it("customInstall of FRIDAY Test never rewrites a pointer an installed FRIDAY uses, and writes it when FRIDAY is not there", () => {
    const body = nshMacro("customInstall").body;
    const head = body.slice(0, body.indexOf('DetailPrint "Verifying and repairing'));
    const install = (root: string, friday: boolean) => {
      const disk = newDisk({ silent: true });
      disk.vars["PRODUCT_NAME"] = "FRIDAY Test";
      if (friday) withFriday(disk);
      else disk.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
      disk.vars["FridayRoot"] = root;
      disk.vars["FridayRootOwned"] = "1";
      disk.vars["INSTDIR"] = `${root}\\TestApp`;
      runNsh(disk, head);
      return disk;
    };
    const kept = install("D:\\Other", true);
    expect(kept.reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\FRIDAY");
    expect((kept.details ?? []).join("\n")).toContain("D:\\FRIDAY");
    expect(install("D:\\FRIDAY", true).reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\FRIDAY");
    expect(install("D:\\Other", false).reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\Other");
  });

  it("is part of the one folder check, so the wizard and a silent Setup answer the same", () => {
    const gate = nshMacro("FridayRootGate").body;
    expect(gate.indexOf("Call FridayTestSharedRoot")).toBeGreaterThan(-1);
    expect(gate.indexOf("Call FridayTestSharedRoot")).toBeLessThan(
      gate.indexOf("Call FridayValidateRoot"),
    );
  });
});

describe("a FRIDAY Test update keeps the profile even when the old uninstaller deletes it", () => {
  const ROOT = "D:\\FRIDAY";
  const PROFILE = `${ROOT}\\profiles\\test`;
  const KEEP = `${ROOT}\\profiles\\.test-keep-4242`;
  /** An installed FRIDAY Test in D:\FRIDAY with chats in its profile, and the new Setup started as the app's update. */
  const installed = (product = "FRIDAY Test", over: Partial<Disk> = {}) => {
    const disk = newDisk({ updated: true, cmdline: '"S.exe" /S --updated --force-run', ...over });
    disk.vars["PRODUCT_NAME"] = product;
    settle(disk, ROOT, [
      "TestApp\\FRIDAY.exe",
      "profiles\\test\\memory\\chat.db",
      "models\\m.gguf",
    ]);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = ROOT;
    disk.reg[`${UNINSTALL_KEY}\\UninstallString`] =
      `"${ROOT}\\TestApp\\Uninstall FRIDAY Test.exe" /currentuser`;
    disk.reg[`${INSTALL_KEY}\\InstallLocation`] = `${ROOT}\\TestApp`;
    return disk;
  };
  /** What an uninstaller from before the fix does in the update: RMDir /r <root>\profiles\test, and the program goes. */
  const oldUninstaller = (disk: Disk) => {
    for (const t of [...disk.tree])
      if (lc(t).startsWith(lc(`${PROFILE}\\`)) || lc(t) === lc(PROFILE)) disk.tree.delete(t);
    for (const t of [...disk.tree])
      if (lc(t).startsWith(lc(`${ROOT}\\TestApp`))) disk.tree.delete(t);
  };
  const installHead = () => {
    const body = nshMacro("customInstall").body;
    return body.slice(0, body.indexOf('DetailPrint "Verifying and repairing'));
  };
  /** The install section in electron-builder's order: close the app, the old uninstaller, its result, the files, customInstall. */
  const update = (disk: Disk, oldExit = "0") => {
    startSetup(disk);
    expect(runInstallerMacro(disk, "customInit")).toBe(false);
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    const keptAside = exists(disk, KEEP);
    oldUninstaller(disk);
    disk.vars["R0"] = oldExit;
    try {
      runNsh(disk, nshMacro("customUnInstallCheck").body);
    } catch (error) {
      if (error instanceof NsisQuit) return { quit: true, keptAside };
      throw error;
    }
    addPath(disk, `${ROOT}\\TestApp\\FRIDAY.exe`);
    runNsh(disk, installHead());
    return { quit: false, keptAside };
  };

  it("the profile is set aside before the old uninstaller runs and is back after the install, byte for byte where it was", () => {
    const disk = installed();
    const run = update(disk);
    expect(run.keptAside).toBe(true);
    expect(run.quit).toBe(false);
    expect(exists(disk, `${PROFILE}\\memory\\chat.db`)).toBe(true);
    expect(exists(disk, KEEP)).toBe(false);
    expect(disk.reg["Software\\FRIDAY Test\\PendingProfile"]).toBeUndefined();
  });

  it("without the step the old uninstaller would have taken it (the model of the old build is real)", () => {
    const disk = installed();
    oldUninstaller(disk);
    expect(exists(disk, PROFILE)).toBe(false);
  });

  it("the name is written down before the move, so a Setup cut off in between leaves it findable", () => {
    const disk = installed();
    startSetup(disk);
    runInstallerMacro(disk, "customInit");
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    expect(disk.reg["Software\\FRIDAY Test\\PendingProfile"]).toBe(KEEP);
    const aside = nshFunction("FridayTestProfileAside");
    expect(aside.indexOf('WriteRegStr HKCU "Software\\FRIDAY Test" "PendingProfile"')).toBeLessThan(
      aside.indexOf("Rename "),
    );
  });

  it("the next FRIDAY Test Setup puts a profile an earlier, cut-off update left aside back first", () => {
    const disk = installed("FRIDAY Test", { updated: false, cmdline: '"S.exe" /S' });
    // The earlier update stopped after the move: the profile is under its kept name, the program and its key are gone.
    for (const t of [...disk.tree])
      if (
        lc(t).startsWith(lc(ROOT + "\\profiles\\test")) ||
        lc(t).startsWith(lc(ROOT + "\\TestApp"))
      )
        disk.tree.delete(t);
    settle(disk, `${ROOT}\\profiles\\.test-keep-77`, ["memory\\chat.db"]);
    disk.reg["Software\\FRIDAY Test\\PendingProfile"] = `${ROOT}\\profiles\\.test-keep-77`;
    delete disk.reg[`${UNINSTALL_KEY}\\UninstallString`];
    startSetup(disk);
    runInstallerMacro(disk, "customInit");
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    expect(exists(disk, `${PROFILE}\\memory\\chat.db`)).toBe(true);
    expect(exists(disk, `${ROOT}\\profiles\\.test-keep-77`)).toBe(false);
    expect(disk.reg["Software\\FRIDAY Test\\PendingProfile"]).toBeUndefined();
  });

  it("when the old uninstaller fails the profile goes back, the update stops with code 2 and its message answers itself", () => {
    const disk = installed();
    const run = update(disk, "2");
    expect(run.quit).toBe(true);
    expect(disk.exit).toBe(2);
    expect(exists(disk, `${PROFILE}\\memory\\chat.db`)).toBe(true);
    expect(exists(disk, KEEP)).toBe(false);
    expect(disk.reg["Software\\FRIDAY Test\\PendingProfile"]).toBeUndefined();
    expect(disk.boxes.map((b) => b.text)).toContain(
      "The old FRIDAY Test could not be removed (code 2). FRIDAY Test was not changed by this Setup.",
    );
  });

  it("when Windows cannot rename the profile (a program holds it), Setup stops with code 2 before anything is removed", () => {
    const disk = installed("FRIDAY Test", { locked: [lc(`${PROFILE}\\memory\\chat.db`)] });
    startSetup(disk);
    runInstallerMacro(disk, "customInit");
    let quit = false;
    try {
      runNsh(disk, nshMacro("FridayTestProfileAside").body);
    } catch (error) {
      if (!(error instanceof NsisQuit)) throw error;
      quit = true;
    }
    expect(quit).toBe(true);
    expect(disk.exit).toBe(2);
    expect(exists(disk, `${PROFILE}\\memory\\chat.db`)).toBe(true);
    expect(disk.reg["Software\\FRIDAY Test\\PendingProfile"]).toBeUndefined();
    expect(nshFunction("FridayTestProfileAside")).toMatch(
      /MessageBox MB_ICONSTOP "[^"]+" \/SD IDOK/,
    );
  });

  it("when a new profile appeared meanwhile both stay, and the install log names both", () => {
    const disk = installed();
    startSetup(disk);
    runInstallerMacro(disk, "customInit");
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    settle(disk, PROFILE, ["fresh.db"]);
    runNsh(disk, installHead());
    expect(exists(disk, `${PROFILE}\\fresh.db`)).toBe(true);
    expect(exists(disk, `${KEEP}\\memory\\chat.db`)).toBe(true);
    const log = (disk.details ?? []).join("\n");
    expect(log).toContain(PROFILE);
    expect(log).toContain(KEEP);
  });

  it("with no installed FRIDAY Test (no uninstaller to run), and for FRIDAY itself, nothing is moved", () => {
    const fresh = installed();
    delete fresh.reg[`${UNINSTALL_KEY}\\UninstallString`];
    runNsh(fresh, nshMacro("FridayTestProfileAside").body);
    expect(exists(fresh, `${PROFILE}\\memory\\chat.db`)).toBe(true);
    expect(fresh.reg["Software\\FRIDAY Test\\PendingProfile"]).toBeUndefined();
    const friday = installed("FRIDAY");
    runNsh(friday, nshMacro("FridayTestProfileAside").body);
    expect(exists(friday, `${PROFILE}\\memory\\chat.db`)).toBe(true);
  });

  it("with no pointer it guards the folder the old uninstaller falls back to: the parent of TestApp", () => {
    const disk = installed();
    delete disk.reg["Software\\FRIDAY\\WorkspacePath"];
    disk.reg[`${INSTALL_KEY}\\InstallLocation`] = `${ROOT}\\TestApp\\`;
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    expect(exists(disk, KEEP)).toBe(true);
    expect(exists(disk, PROFILE)).toBe(false);
  });

  it("runs after FRIDAY Test is closed and before electron-builder starts the old uninstaller", () => {
    const check = nshMacro("customCheckAppRunning").body;
    const closeFail = check.indexOf("SetErrorLevel 2");
    const aside = check.indexOf("!insertmacro FridayTestProfileAside");
    expect(aside).toBeGreaterThan(closeFail);
    expect(check.lastIndexOf("!ifmacrodef FridayTestProfileAside", aside)).toBeGreaterThan(
      closeFail,
    );
    // The uninstaller runs the same check: the macro exists only in Setup's pass (inside the installer-only block).
    const define = nsh.indexOf("!macro FridayTestProfileAside");
    expect(define).toBeGreaterThan(nsh.indexOf("!ifndef BUILD_UNINSTALLER"));
    expect(define).toBeLessThan(nsh.indexOf("!ifdef BUILD_UNINSTALLER"));
    // electron-builder's own install section: the app check comes before the old uninstaller, customInstall after it.
    const section = readFileSync(
      join(projectRoot, "node_modules/app-builder-lib/templates/nsis/installSection.nsh"),
      "utf8",
    );
    const appCheck = section.indexOf("!insertmacro CHECK_APP_RUNNING");
    const oldUninstall = section.indexOf("!insertmacro uninstallOldVersion SHELL_CONTEXT");
    expect(appCheck).toBeGreaterThan(-1);
    expect(oldUninstall).toBeGreaterThan(appCheck);
    expect(section.indexOf("!insertmacro customInstall")).toBeGreaterThan(oldUninstall);
  });
});

describe("a hidden update whose old uninstaller fails ends with a code, never a prompt nobody can answer", () => {
  const util = readFileSync(
    join(projectRoot, "node_modules/app-builder-lib/templates/nsis/include/installUtil.nsh"),
    "utf8",
  );
  const check = (exit: string, errors = false, product = "FRIDAY") => {
    const disk = newDisk({ updated: true });
    disk.vars["PRODUCT_NAME"] = product;
    disk.vars["R0"] = exit;
    disk.errors = errors;
    try {
      runNsh(disk, nshMacro("customUnInstallCheck").body);
      return { disk, quit: false };
    } catch (error) {
      if (error instanceof NsisQuit) return { disk, quit: true };
      throw error;
    }
  };

  it("electron-builder lets this hook replace its own check, whose message has no silent answer", () => {
    expect(util).toMatch(
      /!ifmacrodef customUnInstallCheck\r?\n\s+!insertmacro customUnInstallCheck\r?\n\s+Return/,
    );
    expect(util).toMatch(/MessageBox MB_OK\|MB_ICONEXCLAMATION "\$\(uninstallFailed\): \$R0"\r?\n/);
    // Both hooks are defined, one for each key the template may check.
    expect(nshMacro("customUnInstallCheckCurrentUser").body).toContain("FridayOldUninstallCheck");
  });

  it("a failed old uninstaller: FRIDAY's own words, answered by itself, exit code 2 and Quit like the template", () => {
    const { disk, quit } = check("5");
    expect(quit).toBe(true);
    expect(disk.exit).toBe(2);
    expect(disk.boxes.map((b) => b.text)).toEqual([
      "The old FRIDAY could not be removed (code 5). FRIDAY was not changed by this Setup.",
    ]);
    const body = nshMacro("FridayOldUninstallCheck").body;
    expect(body).toMatch(/MessageBox MB_OK\|MB_ICONEXCLAMATION "[^"]+" \/SD IDOK/);
    expect(body.indexOf("SetErrorLevel 2")).toBeLessThan(body.indexOf("Quit"));
  });

  it("a removed old version goes on; an uninstaller that could not start goes on too, as the template does", () => {
    const ok = check("0");
    expect(ok.quit).toBe(false);
    expect(ok.disk.exit).toBe(0);
    expect(ok.disk.boxes).toEqual([]);
    const missing = check("0", true);
    expect(missing.quit).toBe(false);
    expect((missing.disk.details ?? []).join("\n")).toContain("Not able to launch uninstaller");
  });
});

describe("FRIDAY's Delete all never takes a FRIDAY Test profile an update set aside", () => {
  it("an owned folder with profiles\\.test-keep-* keeps it, names it and keeps the pointer", () => {
    const { root, env } = buildInstall();
    mkdirSync(join(root, "profiles", ".test-keep-4242", "memory"), { recursive: true });
    writeFileSync(join(root, "profiles", ".test-keep-4242", "memory", "chat.db"), "test chats");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(
      readFileSync(join(root, "profiles", ".test-keep-4242", "memory", "chat.db"), "utf8"),
    ).toBe("test chats");
    expect(existsSync(join(root, "memory"))).toBe(false);
    expect(env.vars["FridayUnKept"]).toContain(".test-keep");
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    expect(env.deferred).not.toContain(root);
  });

  it("no un. delete list names a .test-keep folder", () => {
    const uninstaller = nsh.slice(nsh.indexOf("Var FridayUnMode"));
    expect(uninstaller).not.toMatch(/(RMDir|Delete)[^\n]*\.test-keep/);
  });
});

describe("FRIDAY's Delete all beside FRIDAY Test never deletes through a junction", () => {
  it("a top-level link (models -> another drive) loses only the link; the folder it points to and its files stay", () => {
    const { base, root, env } = buildInstall();
    mkdirSync(join(root, "TestApp"), { recursive: true });
    writeFileSync(join(root, "TestApp", "FRIDAY.exe"), "test program");
    const outside = join(base, "E-Models");
    mkdirSync(join(outside, "llm"), { recursive: true });
    writeFileSync(join(outside, "llm", "weights.gguf"), "weights");
    rmSync(join(root, "models"), { recursive: true, force: true });
    symlinkSync(outside, join(root, "models"), "dir");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(readFileSync(join(outside, "llm", "weights.gguf"), "utf8")).toBe("weights");
    expect(existsSync(join(root, "models"))).toBe(false);
    expect(existsSync(join(root, "memory"))).toBe(false);
    const log = (env.details ?? []).join("\n");
    expect(log).toMatch(
      /Removed only the link:\n {2}\S+models\nThe folder it points to was not touched\./,
    );
  });

  it("checks each entry the way un.FridayRemoveOwnFolder does, before any RMDir /r", () => {
    const erase = functionBody("un.FridayEraseOne");
    const probe = erase.indexOf("GetFileAttributesW");
    expect(probe).toBeGreaterThan(-1);
    expect(erase.indexOf("& 1024", probe)).toBeGreaterThan(probe);
    expect(erase.indexOf('RMDir /r "$FridayUnRoot')).toBeGreaterThan(erase.indexOf("& 1024"));
  });
});

describe("FRIDAY's own Setup never strands an installed FRIDAY Test by moving the shared pointer", () => {
  // FRIDAY Test is installed in D:\T and the shared pointer names D:\T.
  const withTest = (disk: Disk, pointer = "D:\\T") => {
    settle(disk, "D:\\T", ["TestApp\\FRIDAY.exe", "profiles\\test\\chat.db"]);
    disk.reg["Software\\FRIDAY Test\\InstallPath"] = "D:\\T\\TestApp";
    if (pointer) disk.reg["Software\\FRIDAY\\WorkspacePath"] = pointer;
  };
  const fridaySetup = (cmdline: string, over: Partial<Disk> = {}, prepare?: (d: Disk) => void) => {
    const disk = newDisk({ cmdline, ...over });
    prepare?.(disk);
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted };
  };

  it("a silent Setup into another folder stops with code 2 and keeps the pointer, unless /ALLOWTESTSPLIT is given", () => {
    const refused = fridaySetup('"S.exe" /S /D=D:\\Src', {}, (d) => withTest(d));
    expect(refused.aborted).toBe(true);
    expect(refused.disk.exit).toBe(2);
    expect(refused.disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBe("D:\\T");
    expect(refused.disk.boxes[0]?.text).toContain("D:\\T");
    expect(refused.disk.boxes[0]?.text).toContain("/ALLOWTESTSPLIT");
    expect(refused.disk.boxes[0]?.answer).toBe("IDOK");
    const allowed = fridaySetup('"S.exe" /S /ALLOWTESTSPLIT /D=D:\\Src', {}, (d) => withTest(d));
    expect(allowed.aborted).toBe(false);
    expect(allowed.disk.vars["INSTDIR"]).toBe("D:\\Src\\App");
    for (const cmdline of [
      '"S.exe" /S /ALLOWTESTSPLITX /D=D:\\Src',
      '"S.exe" /S x/ALLOWTESTSPLIT /D=D:\\Src',
    ])
      expect(fridaySetup(cmdline, {}, (d) => withTest(d)).aborted, cmdline).toBe(true);
  });

  it("the wizard asks with No as the default: No stays on the page, Yes goes on", () => {
    const ask = (answer: string) => {
      const { disk } = fridaySetup('"S.exe"', { silent: false }, (d) => withTest(d));
      disk.pageText = "D:\\Src";
      disk.answers = [answer];
      return { disk, aborted: runFunction(disk, "FridayRootPageLeave") };
    };
    const no = ask("IDNO");
    expect(no.aborted).toBe(true);
    expect(no.disk.exit).toBe(0);
    const text = no.disk.boxes.map((b) => b.text).join("\n");
    expect(text).toContain(
      "FRIDAY Test is installed in D:\\T. Using another folder leaves its data there. Continue?",
    );
    expect(ask("IDYES").aborted).toBe(false);
    const line =
      nsh.split(/\r?\n/).find((l) => l.includes("Using another folder leaves its data there")) ??
      "";
    expect(line).toContain("MB_DEFBUTTON2");
    expect(line).toContain("/SD IDNO IDYES");
  });

  it("the folder FRIDAY Test is in, a Setup with no FRIDAY Test installed, and an update that keeps the pointer go on as today", () => {
    expect(fridaySetup('"S.exe" /S /D=D:\\T', {}, (d) => withTest(d)).aborted).toBe(false);
    expect(
      fridaySetup(
        '"S.exe" /S /D=D:\\Src',
        {},
        (d) => (d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\T"),
      ).aborted,
    ).toBe(false);
    // A split that is already there (FRIDAY's pointer names D:\FRIDAY) is not made by this Setup: its update goes on.
    const update = fridaySetup('"S.exe" /S --updated --force-run', { updated: true }, (d) => {
      withTest(d, "D:\\FRIDAY");
      settle(d, "D:\\FRIDAY", ["App\\FRIDAY.exe", "memory\\a.db"]);
    });
    expect(update.aborted).toBe(false);
    expect(update.disk.vars["INSTDIR"]).toBe("D:\\FRIDAY\\App");
  });

  it("FRIDAY Test's own Setup is not asked this question", () => {
    const { aborted } = fridaySetup('"S.exe" /S /D=D:\\T', {}, (d) => {
      d.vars["PRODUCT_NAME"] = "FRIDAY Test";
      withTest(d);
    });
    expect(aborted).toBe(false);
  });
});

describe("a FRIDAY Test update does not carry the old Python runtime through electron-builder's file-by-file move", () => {
  const ROOT = "D:\\FRIDAY";
  const OLD = `${ROOT}\\TestApp-runtime-old-4242`;
  const installed = () => {
    const disk = newDisk({ updated: true, cmdline: '"S.exe" /S --updated --force-run' });
    disk.vars["PRODUCT_NAME"] = "FRIDAY Test";
    settle(disk, ROOT, [
      "TestApp\\FRIDAY.exe",
      "TestApp\\runtime\\.venv\\python.exe",
      "profiles\\test\\a.db",
    ]);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = ROOT;
    disk.reg[`${UNINSTALL_KEY}\\UninstallString`] = `"${ROOT}\\TestApp\\Uninstall FRIDAY Test.exe"`;
    disk.reg[`${INSTALL_KEY}\\InstallLocation`] = `${ROOT}\\TestApp`;
    startSetup(disk);
    runInstallerMacro(disk, "customInit");
    return disk;
  };
  const installHead = () => {
    const body = nshMacro("customInstall").body;
    return body.slice(0, body.indexOf('DetailPrint "Verifying and repairing'));
  };

  it("the runtime leaves the program folder in one rename before the old uninstaller, and goes after the install", () => {
    const disk = installed();
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    expect(exists(disk, `${ROOT}\\TestApp\\runtime`)).toBe(false);
    expect(exists(disk, `${OLD}\\.venv\\python.exe`)).toBe(true);
    expect(disk.reg["Software\\FRIDAY Test\\PendingRuntime"]).toBe(OLD);
    runNsh(disk, installHead());
    expect(exists(disk, OLD)).toBe(false);
    expect(disk.reg["Software\\FRIDAY Test\\PendingRuntime"]).toBeUndefined();
  });

  it("when the old uninstaller fails the runtime goes back into the old program folder", () => {
    const disk = installed();
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    disk.vars["R0"] = "2";
    expect(() => runNsh(disk, nshMacro("customUnInstallCheck").body)).toThrow(NsisQuit);
    expect(exists(disk, `${ROOT}\\TestApp\\runtime\\.venv\\python.exe`)).toBe(true);
    expect(exists(disk, OLD)).toBe(false);
    expect(disk.reg["Software\\FRIDAY Test\\PendingRuntime"]).toBeUndefined();
  });

  it("a runtime that cannot be renamed stays where it is and the update goes on (the stock move carries it as before)", () => {
    const disk = installed();
    disk.locked = [lc(`${ROOT}\\TestApp\\runtime\\.venv\\python.exe`)];
    runNsh(disk, nshMacro("FridayTestProfileAside").body);
    expect(exists(disk, `${ROOT}\\TestApp\\runtime\\.venv\\python.exe`)).toBe(true);
    expect(disk.reg["Software\\FRIDAY Test\\PendingRuntime"]).toBeUndefined();
    expect(disk.exit).toBe(0);
  });

  it("the folder it deletes later must carry the set-aside name: a pointer to anything else is never removed", () => {
    const disk = installed();
    disk.reg["Software\\FRIDAY Test\\PendingRuntime"] = `${ROOT}\\models`;
    settle(disk, ROOT, ["models\\m.gguf"]);
    runNsh(disk, installHead());
    expect(exists(disk, `${ROOT}\\models\\m.gguf`)).toBe(true);
  });
});

describe("the uninstall words match what really happens", () => {
  const leave = (prepare?: (disk: Disk) => void) => {
    const disk = newDisk({ silent: false, answers: ["IDYES"] });
    disk.vars["INSTDIR"] = "D:\\FRIDAY\\App";
    disk.vars["FridayUnRoot"] = "D:\\FRIDAY";
    disk.vars["FridayUnMode"] = "keep";
    disk.vars["FridayUnDeleteData"] = "box";
    disk.vars["STATE_FridayUnDeleteData"] = "1";
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
    disk.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\FRIDAY";
    settle(disk, "D:\\FRIDAY", ["App\\FRIDAY.exe", "memory\\a"]);
    prepare?.(disk);
    runFunction(disk, "un.FridayDataPageLeave");
    return disk.boxes[0]?.text ?? "";
  };

  it("the Delete all question says the folder stays when FRIDAY Test (or its set-aside profile) keeps it", () => {
    expect(leave()).toContain("the folder itself is removed");
    for (const files of [["TestApp\\FRIDAY.exe"], ["profiles\\.test-keep-9\\a.db"]]) {
      const text = leave((d) => settle(d, "D:\\FRIDAY", files));
      expect(text, files[0]).not.toContain("the folder itself is removed");
      expect(text, files[0]).toContain("the folder itself stays");
    }
  });

  it("what an owned Delete all keeps is explained by the real reason, not as a folder FRIDAY did not make", () => {
    const owned = buildInstall();
    mkdirSync(join(owned.root, "TestApp"), { recursive: true });
    writeFileSync(join(owned.root, "TestApp", "FRIDAY.exe"), "test program");
    owned.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), owned.env);
    const box = owned.env.boxes?.find((b) => b.includes("Kept in it:")) ?? "";
    expect(box).not.toContain("from a folder it did not make");
    expect(box).toContain("belongs to FRIDAY Test, or was still in use");
    expect(box).toContain(
      "is yours (FRIDAY Test is installed in this folder, so only FRIDAY's own folders and files went, by name)",
    );
    // A whole-folder removal that a program still held names it as in use, never as the owner's file.
    const whole = buildInstall();
    mkdirSync(join(whole.root, "memory"), { recursive: true });
    writeFileSync(join(whole.root, "memory", "busy.db"), "held");
    whole.env.locked = [join(whole.root, "memory", "busy.db")];
    whole.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), whole.env);
    const wholeBox = whole.env.boxes?.find((b) => b.includes("Kept in it:")) ?? "";
    expect(wholeBox).toContain("(still in use)");
    expect(wholeBox).not.toContain("yours, not FRIDAY's");
    // A per-user uninstall cannot have Windows delete at the next restart: the sweeper and the next sign-in retry it.
    expect(wholeBox).not.toContain("at the next restart");
    expect(wholeBox).toContain("FRIDAY keeps trying for a few minutes after this window closes");
    expect(wholeBox).toContain("once more at your next sign-in");
    const adopted = buildInstall();
    adopt(adopted.env, adopted.root, ",database,");
    adopted.env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), adopted.env);
    const kept = adopted.env.boxes?.find((b) => b.includes("Kept in it:")) ?? "";
    expect(kept).toContain("from a folder it did not make");
  });

  it("the comment on the set-aside profile names the app's own restore at boot", () => {
    const comment = nsh.slice(
      nsh.indexOf("; FRIDAY TEST'S PROFILE THROUGH AN UPDATE"),
      nsh.indexOf("!macro FridayTestProfileAside"),
    );
    expect(comment).not.toContain("does not do this yet");
    expect(comment).toContain("restoreTestProfile");
    expect(readFileSync(join(projectRoot, "electron/friday-paths.cjs"), "utf8")).toContain(
      "function restoreTestProfile(",
    );
  });
});

describe("the installer smoke's own paths install silently, fresh and as an update, and every refusal says why", () => {
  const CHECKOUT = "D:\\a\\FRIDAY-AI-ASSISTANT\\FRIDAY-AI-ASSISTANT";
  const ROOTS = [
    "D:\\a\\_temp\\friday-installer-smoke-0123456789abcdef0123456789abcdef\\FRIDAY",
    "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\friday-installer-smoke-0123456789abcdef0123456789abcdef\\FRIDAY",
  ];
  /** A hosted runner: the profile runneradmin (8.3 name RUNNER~1), the smoke's seeded data, Setup in the checkout's release\. */
  const runner = (root: string, args: string, old: boolean, over: Partial<Disk> = {}) => {
    const disk = newDisk({
      updated: args.includes("--updated"),
      cmdline: `"${CHECKOUT}\\release\\FRIDAY-Setup-1.2.5.7.exe" ${args}/D=${root}`,
      ...over,
    });
    Object.assign(disk.vars, {
      EXEDIR: `${CHECKOUT}\\release`,
      PROFILE: "C:\\Users\\runneradmin",
      DOCUMENTS: "C:\\Users\\runneradmin\\Documents",
      DESKTOP: "C:\\Users\\runneradmin\\Desktop",
      LOCALAPPDATA: "C:\\Users\\runneradmin\\AppData\\Local",
      APPDATA: "C:\\Users\\runneradmin\\AppData\\Roaming",
      TEMP: "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp",
    });
    disk.short = { "runner~1": "runneradmin" };
    settle(disk, CHECKOUT, ["scripts\\build-windows.cmd", "release\\FRIDAY-Setup-1.2.5.7.exe"]);
    settle(disk, "C:\\Users\\runneradmin\\AppData\\Local\\Temp", ["x.tmp"]);
    const real = root.trimEnd().replace("RUNNER~1", "runneradmin");
    settle(disk, real, [
      "config\\installer-smoke-sentinel.txt",
      "memory\\permanent\\installer-smoke-keep.txt",
      "database\\installer-smoke-keep.txt",
      "models\\local\\installer-smoke-keep.txt",
    ]);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = root;
    if (old) {
      // What the published 1.2.5.7 Setup leaves: its program, its keys, InstallPath and the pointer; no marks at all.
      settle(disk, real, ["App\\FRIDAY.exe", "App\\Uninstall FRIDAY.exe"]);
      disk.reg["Software\\FRIDAY\\InstallPath"] = `${root}\\App`;
      disk.reg[`${INSTALL_KEY}\\InstallLocation`] = `${root}\\App`;
      disk.reg[`${UNINSTALL_KEY}\\DisplayVersion`] = "1.2.5.7";
      disk.reg[`${UNINSTALL_KEY}\\UninstallString`] =
        `"${root}\\App\\Uninstall FRIDAY.exe" /currentuser`;
    }
    startSetup(disk);
    const aborted = runInstallerMacro(disk, "customInit");
    return { disk, aborted, real };
  };

  it("a silent fresh install and a silent update over a 1.2.5.7 install go on, with or without a space after /D=", () => {
    for (const root of ROOTS)
      for (const [args, old] of [
        ["/S ", false],
        ["/S ", true],
        ["/S --updated --force-run ", true],
        ["/S --updated --force-run ", false],
      ] as const)
        for (const tail of ["", " ", "  \t"]) {
          const label = `${root} ${args}${old ? "over 1.2.5.7" : "fresh"} tail=${JSON.stringify(tail)}`;
          const { disk, aborted, real } = runner(`${root}${tail}`, args, old);
          expect(aborted, label).toBe(false);
          expect(disk.exit, label).toBe(0);
          expect(disk.boxes, label).toEqual([]);
          expect(lc(disk.vars["INSTDIR"] ?? ""), label).toBe(lc(`${real}\\App`));
          expect(
            disk.written[`${disk.vars["TEMP"]}\\friday-setup-refusal.txt`],
            label,
          ).toBeUndefined();
        }
  });

  it("refuses before anything is removed when the drive is too full or the folder cannot be written, and says why", () => {
    const parent = ROOTS[0]!.replace(/\\FRIDAY$/, "");
    const free = (bytes: string, over: Record<string, unknown> = {}) => {
      const disk = newDisk({ cmdline: `"S.exe" /S /D=${ROOTS[0]!}`, freeBytes: bytes, ...over });
      settle(disk, parent, ["x.txt"]);
      startSetup(disk);
      return { disk, aborted: runInstallerMacro(disk, "customInit") };
    };
    // 1 GB free on a first install: refused with exit code 2 and a note, nothing created.
    const tight = free(String(1024 * 1024 * 1024));
    expect(tight.aborted).toBe(true);
    expect(tight.disk.exit).toBe(2);
    expect(
      tight.disk.boxes.some((b) => /needs about 6 GB free.*1024 MB are free/.test(b.text)),
    ).toBe(true);
    expect(tight.disk.written[NOTE_FILE]).toMatch(
      /not enough free space: 1024 MB free, 6144 MB needed/,
    );
    // Plenty of room, or a call Windows could not answer (no evidence): Setup goes on.
    expect(free(String(50 * 1024 * 1024 * 1024)).aborted).toBe(false);
    const unknown = free("unknown");
    expect(unknown.aborted).toBe(false);
    expect(unknown.disk.written[NOTE_FILE]).toContain("free-space: could not read the free space");
    // A folder the owner cannot write to is refused the same way.
    const locked = free(String(50 * 1024 * 1024 * 1024), { unwritable: true });
    expect(locked.aborted).toBe(true);
    expect(locked.disk.exit).toBe(2);
    expect(locked.disk.written[NOTE_FILE]).toMatch(/not writable/);
    // An update of an install that already has its Python environment needs less (3 GB).
    const update = newDisk({
      cmdline: `"S.exe" /S /D=${ROOTS[0]!}`,
      freeBytes: String(4 * 1024 * 1024 * 1024),
    });
    settle(update, ROOTS[0]!, ["runtime\\.venv\\pyvenv.cfg", "App\\FRIDAY.exe"]);
    startSetup(update);
    expect(runInstallerMacro(update, "customInit")).toBe(false);
  });

  it("the space check runs in the one shared folder check, before any old program is removed", () => {
    const gate = nsh.slice(
      nsh.indexOf("!macro FridayRootGate"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro FridayRootGate")),
    );
    expect(gate.indexOf("Call FridayRootSpace")).toBeGreaterThan(
      gate.indexOf("Call FridayValidateRoot"),
    );
    expect(gate.indexOf("Call FridayRootSpace")).toBeLessThan(
      gate.indexOf("Call FridayRootOwnership"),
    );
    expect(nsh).toContain("GetDiskFreeSpaceExW");
    expect(nsh).toContain("Free space needed on that drive: about");
  });

  it("a folder whose name only starts like a protected one is not refused: 'D:\\Windows-backup' is not inside 'D:\\Windows'", () => {
    const body = nshMacro("FridayRejectProtected").body;
    expect(body).toContain('StrCpy $3 "$FridayRoot" 1 $1');
    expect(body).toMatch(/\$\{If\} \$3 == "\\"\s+\$\{OrIf\} \$3 == ""/);
    const warn = nshMacro("FridayWarnSynced").body;
    expect(warn).toContain('StrCpy $3 "$FridayRoot" 1 $1');
    // Executed: the sibling folder passes, the folder itself and a folder inside it are refused.
    for (const [root, refused] of [
      ["C:\\Windows-backup\\FRIDAY", false],
      ["C:\\WindowsData\\FRIDAY", false],
      ["C:\\Windows\\FRIDAY", true],
    ] as const) {
      const disk = newDisk({ cmdline: `"S.exe" /S /D=${root}` });
      settle(disk, root.replace(/\\FRIDAY$/, ""), ["x.txt"]);
      startSetup(disk);
      const aborted = runInstallerMacro(disk, "customInit");
      const why = disk.written[NOTE_FILE] ?? "";
      expect(/inside the Windows folder/.test(why), root).toBe(refused);
      if (refused) expect(aborted, root).toBe(true);
    }
  });

  it("Setup keeps a durable install log with the runtime repair's reason, and the sweeper stands down when a new Setup has run", () => {
    const install = nsh.slice(nsh.indexOf("!macro customInstall"));
    expect(install).toContain("Call FridayInstallLog");
    expect(install).toContain("friday-runtime-status.txt");
    const logFn = nshFunction("FridayInstallLog");
    expect(logFn).toContain('"$FridayRoot\\logs\\setup.log"');
    expect(logFn).toContain("FileSeek $R7 0 END");
    const sweep = nsh.split(/\r?\n/).find((l) => l.includes("FRIDAY_SWEEP_ROOT) |")) ?? "";
    expect(sweep).toContain("-Name InstallPath");
    expect(sweep.indexOf("-Name InstallPath")).toBeLessThan(
      sweep.indexOf("[IO.Directory]::Delete("),
    );
  });

  it("a space after /D= was refused as a folder Windows spells differently; the value now ends where the folder ends", () => {
    const detect = nshFunction("FridayDetectCmdRoot");
    expect(detect.indexOf("friday_cmd_trim:")).toBeGreaterThan(detect.indexOf("friday_cmd_found:"));
    expect(detect.indexOf("friday_cmd_trim:")).toBeLessThan(
      detect.indexOf("keeps its closing quote"),
    );
  });

  it("a Windows call that gives no answer is no reason to refuse: the check is skipped and a note says so", () => {
    const drive = runner(ROOTS[0]!, "/S ", false, { drives: { "c:\\": 3, "d:\\": 0 } });
    expect(drive.aborted).toBe(false);
    const note = drive.disk.written[`${drive.disk.vars["TEMP"]}\\friday-setup-refusal.txt`] ?? "";
    expect(note).toMatch(
      /^FRIDAY \S+ unknown: GetDriveTypeW could not tell the kind of drive D:\\; the drive check was skipped\r\n$/,
    );
    const full = runner(ROOTS[0]!, "/S ", false);
    const again = newDisk({ cmdline: `"S.exe" /S /D=${ROOTS[0]!}` });
    again.vars["__fullPathFails"] = "1";
    settle(again, ROOTS[0]!, ["config\\x.txt"]);
    startSetup(again);
    expect(runInstallerMacro(again, "customInit")).toBe(false);
    expect(again.written[NOTE_FILE]).toContain("unknown: GetFullPathNameW gave no answer");
    expect(full.aborted).toBe(false);
    // Positive evidence still refuses: a network drive, a drive that is not there, a CD or RAM drive.
    for (const kind of [1, 4, 5, 6]) {
      const bad = runner(ROOTS[0]!, "/S ", false, { drives: { "c:\\": 3, "d:\\": kind } });
      expect(bad.aborted, String(kind)).toBe(true);
      expect(bad.disk.exit, String(kind)).toBe(2);
    }
  });

  it("every silent refusal appends '<product> <version> <guard>: <reason>' to %TEMP%\\friday-setup-refusal.txt", () => {
    const refused = (cmdline: string, prepare?: (d: Disk) => void) => {
      const disk = newDisk({ cmdline });
      prepare?.(disk);
      startSetup(disk);
      expect(runInstallerMacro(disk, "customInit"), cmdline).toBe(true);
      expect(disk.exit, cmdline).toBe(2);
      return disk.written[NOTE_FILE] ?? "";
    };
    expect(refused('"S.exe" /S /allusers /D=D:\\FRIDAY')).toMatch(/^FRIDAY \S+ allusers: /);
    expect(refused('"S.exe" /S /D=')).toMatch(/^FRIDAY \S+ root-validation: empty \/D= value\r\n$/);
    expect(refused('"S.exe" /S /D=D:\\')).toContain("root-validation: whole drive");
    expect(refused('"S.exe" /S /D=C:\\Program Files\\FRIDAY')).toContain(
      "root-validation: inside Program Files",
    );
    expect(refused('"S.exe" /S /D=Z:\\FRIDAY')).toContain("root-validation: drive type 4 (Z:\\)");
    expect(
      refused('"S.exe" /S /D=D:\\Src', (d) => {
        settle(d, "D:\\T", ["TestApp\\FRIDAY.exe"]);
        d.reg["Software\\FRIDAY Test\\InstallPath"] = "D:\\T\\TestApp";
        d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\T";
      }),
    ).toContain("test-split: FRIDAY Test is installed in D:\\T");
    expect(
      refused('"S.exe" /S /D=D:\\Other', (d) => {
        d.vars["PRODUCT_NAME"] = "FRIDAY Test";
        settle(d, "D:\\FRIDAY", ["App\\FRIDAY.exe"]);
        d.reg["Software\\FRIDAY\\InstallPath"] = "D:\\FRIDAY\\App";
        d.reg["Software\\FRIDAY\\WorkspacePath"] = "D:\\FRIDAY";
      }),
    ).toMatch(/^FRIDAY Test \S+ test-shared: /);
    expect(
      refused('"S.exe" /S /D=D:\\FRIDAY', (d) => {
        d.reg[`${UNINSTALL_KEY}\\DisplayVersion`] = "99.0.0.0";
      }),
    ).toContain("downgrade: the installed FRIDAY is 99.0.0.0");
    // Two refusals in a row are two lines: the file is appended to, never replaced.
    const disk = newDisk({ cmdline: '"S.exe" /S /D=' });
    disk.written[NOTE_FILE] = "FRIDAY 1.0.0.0 earlier: line\r\n";
    startSetup(disk);
    runInstallerMacro(disk, "customInit");
    expect(disk.written[NOTE_FILE]).toMatch(
      /^FRIDAY 1\.0\.0\.0 earlier: line\r\nFRIDAY \S+ root-validation: /,
    );
    // The note is written in ANSI (FileWrite), the reason lines are 7-bit text.
    expect(nshFunction("FridayWriteNote")).toMatch(
      /FileOpen \$R0 "\$TEMP\\friday-setup-refusal\.txt" a/,
    );
    expect(nshFunction("FridayWriteNote")).not.toContain("FileWriteUTF16LE");
  });

  it("the exits outside the folder gate leave a note too: app-running, the old uninstaller, FRIDAY Test's profile", () => {
    const check = nshMacro("customCheckAppRunning").body;
    expect(check).toContain(
      '!insertmacro FridaySetupNote "app-running: FRIDAY could not be closed (code $0)"',
    );
    expect(check.indexOf("app-running")).toBeLessThan(check.indexOf("SetErrorLevel 2"));
    const disk = newDisk({ updated: true });
    disk.vars["R0"] = "5";
    expect(() => runNsh(disk, nshMacro("customUnInstallCheck").body)).toThrow(NsisQuit);
    expect(disk.written[NOTE_FILE]).toMatch(/^FRIDAY \S+ old-uninstaller: code 5\r\n$/);
    expect(nshFunction("FridayTestProfileAside")).toContain('FridaySetupNote "test-profile: ');
  });

  it("the uninstaller the smoke starts with _?=<root>\\App on a runner starts, keep or /DELETEDATA", () => {
    for (const root of ROOTS)
      for (const extra of ["", " /DELETEDATA"]) {
        const instdir = `${root.replace("RUNNER~1", "runneradmin")}\\App`;
        const disk = newDisk({ silent: true, cmdline: `"U.exe" /S${extra} _?=${instdir}` });
        disk.vars["INSTDIR"] = instdir;
        disk.vars["CMDLINE"] = disk.cmdline;
        addPath(disk, `${instdir}\\FRIDAY.exe`);
        expect(runInstallerMacro(disk, "customUnInit"), `${root}${extra}`).toBe(false);
        expect(disk.vars["FridayUnMode"], `${root}${extra}`).toBe(extra ? "delete" : "keep");
      }
  });
});

describe("every line the uninstaller and Setup print to the install-files list fits it", () => {
  // The list has one line per entry and cannot wrap: a long line is cut at the right edge (about 95 characters at 100% scale,
  // about 63 at 150%). A sentence is written as lines of at most 60 characters; a folder is on a line of its own.
  const lines = [...nsh.matchAll(/^[ \t]*DetailPrint "(.*)"\r?$/gm)].map((m) => m[1]!);

  it("finds the status lines", () => {
    expect(lines.length).toBeGreaterThan(60);
  });

  it("a sentence is at most 60 characters and a folder never shares a line with words", () => {
    const tooLong: string[] = [];
    const mixed: string[] = [];
    for (const line of lines) {
      // $0 .. $9, $R0 .. $R9 hold a short value (a code or a name); every other variable holds a folder.
      const folder = /\$(?!R?\d\b)\w{2,}/.test(line) || /\$R?\d\\/.test(line);
      if (folder) {
        if (!/^ {2}\S+$/.test(line)) mixed.push(line);
      } else if (line.replace(/\$R?\d/g, "000").length > 60) tooLong.push(line);
    }
    expect(mixed).toEqual([]);
    expect(tooLong).toEqual([]);
  });

  it("the wrapper cuts a long text at spaces into lines of at most 58 characters and loses no word", () => {
    const text =
      "the profile, the folder that holds it, or a Documents, Downloads, Pictures, Music, Videos, Desktop, OneDrive, ProgramData, Public or application data folder";
    const env: Env = { vars: { FridayUnWrap: text }, reg: {} } as unknown as Env;
    runNsis(functionBody("un.FridayDetailWrap"), env);
    const out = env.details ?? [];
    expect(out.length).toBeGreaterThan(2);
    for (const line of out) expect(line.length).toBeLessThanOrEqual(58 + 2);
    expect(out.map((l) => l.trim()).join(" ")).toBe(text);
    // A word longer than the width (a path) is never cut: it stays whole, at the start of its line.
    const path = `D:${"/deep".repeat(25)}`;
    const long: Env = { vars: { FridayUnWrap: `Folder ${path} ok` }, reg: {} } as unknown as Env;
    runNsis(functionBody("un.FridayDetailWrap"), long);
    expect((long.details ?? []).some((l) => l.trim().startsWith(path))).toBe(true);
  });
});

describe("the program folder's safety copy: an update never leaves the PC with no program", () => {
  const ROOT = "D:\\FRIDAY";
  const COPY = `${ROOT}\\backup\\App.previous`;
  const installed = (over: Partial<Disk> = {}): Disk => {
    const disk = newDisk({ silent: true, ...over });
    settle(disk, ROOT, [
      "App\\FRIDAY.exe",
      "App\\resources\\app.asar",
      "App\\Uninstall FRIDAY.exe",
    ]);
    disk.vars["FridayRoot"] = ROOT;
    disk.vars["INSTDIR"] = `${ROOT}\\App`;
    return disk;
  };
  const has = (disk: Disk, path: string) => exists(disk, path);

  it("copies the installed program aside, verified, and renames it into place only when it is whole", () => {
    const disk = installed();
    runNsh(disk, "Call FridayAppAside");
    expect(has(disk, `${COPY}\\FRIDAY.exe`)).toBe(true);
    expect(has(disk, `${COPY}\\resources\\app.asar`)).toBe(true);
    expect(has(disk, `${COPY}.partial`)).toBe(false);
    // The original is untouched.
    expect(has(disk, `${ROOT}\\App\\FRIDAY.exe`)).toBe(true);
    const body = functionBody("FridayAppAside");
    expect(body.indexOf("CopyFiles")).toBeLessThan(body.indexOf("${GetSize}"));
    expect(body.indexOf("${GetSize}")).toBeLessThan(body.indexOf("Rename"));
    expect(body).toContain('"$R1.partial"');
  });

  it("copies nothing on a first install, and stops Setup (exit code 2, nothing removed) when the copy cannot be made", () => {
    const fresh = newDisk({ silent: true });
    settle(fresh, ROOT, ["logs\\setup.log"]);
    fresh.vars["FridayRoot"] = ROOT;
    runNsh(fresh, "Call FridayAppAside");
    expect(has(fresh, `${ROOT}\\backup`)).toBe(false);

    const locked = installed({ copyFails: true });
    expect(() => runNsh(locked, "Call FridayAppAside")).toThrow(NsisQuit);
    expect(locked.exit).toBe(2);
    expect(has(locked, `${COPY}.partial`)).toBe(false);
    expect(has(locked, COPY)).toBe(false);
    expect(has(locked, `${ROOT}\\App\\FRIDAY.exe`)).toBe(true);
    expect(locked.boxes.some((b) => /safe copy of the installed program/.test(b.text))).toBe(true);
    expect(locked.written[NOTE_FILE]).toMatch(/app-copy: the safe copy/);
  });

  it("puts the copy back when the old uninstaller ran and the new program is not whole (a cut-off Setup, the next run)", () => {
    const disk = installed();
    runNsh(disk, "Call FridayAppAside");
    // The old uninstaller removed the program; the unpack stopped half way.
    runNsh(disk, `RMDir /r "${ROOT}\\App"`);
    addPath(disk, `${ROOT}\\App\\uninstallerIcon.ico`);
    disk.vars["FridayAppRoot"] = ROOT;
    runNsh(disk, "Call FridayAppSettle");
    expect(has(disk, `${ROOT}\\App\\FRIDAY.exe`)).toBe(true);
    expect(has(disk, `${ROOT}\\App\\resources\\app.asar`)).toBe(true);
    expect(has(disk, `${ROOT}\\App\\uninstallerIcon.ico`)).toBe(false);
    expect(has(disk, COPY)).toBe(false);
    expect(disk.written[NOTE_FILE]).toMatch(/app-restored: the previous program was put back/);
  });

  it("drops the copy instead when the new program was unpacked whole, or the old uninstaller never ran", () => {
    const whole = installed();
    runNsh(whole, "Call FridayAppAside");
    runNsh(whole, `RMDir /r "${ROOT}\\App"`);
    settle(whole, ROOT, ["App\\FRIDAY.exe", "App\\resources\\app.asar", "App\\NEW.dll"]);
    addPath(whole, `${COPY}.extracted`);
    whole.vars["FridayAppRoot"] = ROOT;
    runNsh(whole, "Call FridayAppSettle");
    expect(has(whole, `${ROOT}\\App\\NEW.dll`)).toBe(true);
    expect(has(whole, COPY)).toBe(false);
    expect(has(whole, `${COPY}.extracted`)).toBe(false);

    const untouched = installed();
    runNsh(untouched, "Call FridayAppAside");
    untouched.vars["FridayAppRoot"] = ROOT;
    runNsh(untouched, "Call FridayAppSettle");
    expect(has(untouched, COPY)).toBe(false);
    expect(has(untouched, `${ROOT}\\App\\FRIDAY.exe`)).toBe(true);
    // No copy at all: nothing to do, and a half-made ".partial" is only scratch.
    const none = installed();
    addPath(none, `${COPY}.partial\\FRIDAY.exe`);
    none.vars["FridayAppRoot"] = ROOT;
    runNsh(none, "Call FridayAppSettle");
    expect(has(none, `${COPY}.partial`)).toBe(false);
    expect(has(none, `${ROOT}\\App\\FRIDAY.exe`)).toBe(true);
  });

  it("is settled from every place Setup can end: the next run, a failed install, the end of the wizard, the old uninstaller", () => {
    const init = nshMacro("customInit").body;
    expect(init).toContain("Call FridayAppSettle");
    expect(init.indexOf("Call FridayAppSettle")).toBeLessThan(
      init.indexOf("Call FridayRootSpace") === -1
        ? init.length
        : init.indexOf("Call FridayRootSpace"),
    );
    expect(nsh).toMatch(/Function \.onInstFailed[\s\S]*?Call FridayAppSettle[\s\S]*?FunctionEnd/);
    expect(nsh).toMatch(/Function \.onGUIEnd[\s\S]*?Call FridayAppSettle[\s\S]*?FunctionEnd/);
    expect(nshMacro("FridayOldUninstallCheck").body).toContain("Call FridayAppSettle");
    // The copy is made after FRIDAY is closed and before the old uninstaller runs (customCheckAppRunning), and removed last.
    const check = nshMacro("customCheckAppRunning").body;
    expect(check.indexOf("Call FridayAppAside")).toBeGreaterThan(
      check.indexOf("FridayTestProfileAside"),
    );
    const install = nshMacro("customInstall").body;
    expect(
      install.lastIndexOf('RMDir /r "$FridayRoot\\backup\\${FRIDAY_APP_DIR}.previous"'),
    ).toBeGreaterThan(install.indexOf("DisplayVersion"));
  });

  it("refuses an unpack that is not whole: the previous program comes back and Setup ends with exit code 3", () => {
    const disk = installed();
    runNsh(disk, "Call FridayAppAside");
    runNsh(disk, `RMDir /r "${ROOT}\\App"`);
    settle(disk, ROOT, ["App\\FRIDAY.exe"]);
    disk.vars["FridayRootOwned"] = "1";
    expect(runInstallerMacro(disk, "customInstall")).toBe(true);
    expect(disk.exit).toBe(3);
    expect(has(disk, `${ROOT}\\App\\resources\\app.asar`)).toBe(true);
    expect(has(disk, COPY)).toBe(false);
    expect(disk.boxes.some((b) => /could not be written completely/.test(b.text))).toBe(true);
    // Nothing was registered for a program that is not there.
    expect(disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBeUndefined();
  });

  it("counts the copy in the free space it asks for", () => {
    const body = functionBody("FridayRootSpace");
    expect(body).toContain('${GetSize} "$FridayRoot\\${FRIDAY_APP_DIR}"');
    expect(body.indexOf("${GetSize}")).toBeLessThan(body.indexOf("${If} $R2 < $R3"));
    // A 1 GB program on a drive with 3.5 GB free (3 GB floor) is refused, with the copy named in the message.
    const tight = installed({
      freeBytes: String(3.5 * 1024 * 1024 * 1024),
      sizes: { [lc(`${ROOT}\\App`)]: 1024 * 1024 },
    });
    settle(tight, ROOT, ["runtime\\.venv\\pyvenv.cfg"]);
    runNsh(tight, "Call FridayRootSpace");
    expect(tight.vars["FridayRootWhy"]).toMatch(
      /not enough free space: 3584 MB free, 4097 MB needed/,
    );
    expect(tight.vars["FridayRootMsg"]).toContain(
      "safe copy of the installed program, about 1025 MB",
    );
  });
});

describe("the provisional ownership mark: a Setup cut off before the end is recognised by the next one", () => {
  const ROOT = "D:\\FRIDAY";
  const marks = (disk: Disk) => ({
    owned: disk.reg["Software\\FRIDAY\\OwnedRoot"],
    pending: disk.reg["Software\\FRIDAY\\OwnedRootPending"],
    stamp: disk.reg["Software\\FRIDAY\\OwnedRootStamp"],
  });
  const born = { [lc(ROOT)]: "133790000000000000" };

  it("is written first (customCheckAppRunning, before any file is copied) for a folder Setup owns, and never for another", () => {
    const check = nshMacro("customCheckAppRunning").body;
    expect(check.indexOf("FridayProvisionalMark")).toBeLessThan(
      check.indexOf("Call FridayAppAside"),
    );
    const own = newDisk({ silent: true, born });
    settle(own, ROOT);
    own.vars["FridayRoot"] = ROOT;
    own.vars["FridayRootOwned"] = "1";
    runNsh(own, nshMacro("FridayProvisionalMark").body);
    expect(marks(own)).toEqual({
      owned: ROOT,
      pending: "1",
      stamp: stampOf("133790000000000000"),
    });
    for (const owned of ["0", "", "refused"]) {
      const other = newDisk({ silent: true, born });
      settle(other, ROOT);
      other.vars["FridayRoot"] = ROOT;
      other.vars["FridayRootOwned"] = owned;
      runNsh(other, nshMacro("FridayProvisionalMark").body);
      expect(marks(other), owned).toEqual({
        owned: undefined,
        pending: undefined,
        stamp: undefined,
      });
      expect(other.reg["Software\\FRIDAY\\AdoptedRoot"], owned).toBeUndefined();
    }
    // FRIDAY Test never writes the marks.
    const test = newDisk({ silent: true, born });
    test.vars["PRODUCT_NAME"] = "FRIDAY Test";
    settle(test, ROOT);
    test.vars["FridayRoot"] = ROOT;
    test.vars["FridayRootOwned"] = "1";
    runNsh(test, nshMacro("FridayProvisionalMark").body);
    expect(marks(test)).toEqual({ owned: undefined, pending: undefined, stamp: undefined });
  });

  it("makes the half-made folder (no program yet, no pointer) FRIDAY's own again, by its creation stamp", () => {
    const ownership = (over: Partial<Disk>, edit: (d: Disk) => void = () => {}) => {
      const disk = newDisk({ silent: true, born, ...over });
      settle(disk, ROOT, ["App\\uninstallerIcon.ico", "logs\\x"]);
      disk.vars["FridayRoot"] = ROOT;
      disk.reg["Software\\FRIDAY\\OwnedRoot"] = ROOT;
      disk.reg["Software\\FRIDAY\\OwnedRootStamp"] = stampOf("133790000000000000");
      edit(disk);
      runNsh(disk, "Call FridayRootOwnership");
      return disk.vars["FridayRootOwned"];
    };
    // Without the pending flag a non-empty folder with no program and no pointer is adopted, as before.
    expect(ownership({})).toBe("0");
    const pending = (d: Disk) => (d.reg["Software\\FRIDAY\\OwnedRootPending"] = "1");
    expect(ownership({}, pending)).toBe("1");
    // A folder deleted by hand and made again (another creation time or file id) is not recognised.
    expect(ownership({ born: { [lc(ROOT)]: "133800000000000000" } }, pending)).toBe("0");
    expect(ownership({ fileIds: { [lc(ROOT)]: "9999" } }, pending)).toBe("0");
    // A mark with no stamp, or a mark that names another folder, proves nothing.
    expect(
      ownership({}, (d) => (pending(d), delete d.reg["Software\\FRIDAY\\OwnedRootStamp"])),
    ).toBe("0");
    expect(
      ownership({}, (d) => (pending(d), (d.reg["Software\\FRIDAY\\OwnedRoot"] = "D:\\Other"))),
    ).toBe("0");
  });

  it("is made final (the pending flag cleared) once the files are copied, and an adopted folder never carries it", () => {
    const disk = newDisk({ silent: true, born });
    settle(disk, ROOT, ["App\\FRIDAY.exe", "App\\resources\\app.asar"]);
    disk.vars["FridayRoot"] = ROOT;
    disk.vars["INSTDIR"] = `${ROOT}\\App`;
    disk.vars["FridayRootOwned"] = "1";
    disk.reg["Software\\FRIDAY\\OwnedRootPending"] = "1";
    runNsh(disk, nshMacro("customInstall").body.split('DetailPrint "Verifying and repairing')[0]!);
    expect(marks(disk).pending).toBeUndefined();
    expect(marks(disk).owned).toBe(ROOT);
    const adopted = newDisk({ silent: true, born });
    settle(adopted, ROOT, ["App\\FRIDAY.exe", "App\\resources\\app.asar", "x.txt"]);
    adopted.vars["FridayRoot"] = ROOT;
    adopted.vars["INSTDIR"] = `${ROOT}\\App`;
    adopted.vars["FridayRootOwned"] = "0";
    adopted.vars["FridayRootPre"] = ",";
    adopted.reg["Software\\FRIDAY\\OwnedRootPending"] = "1";
    runNsh(
      adopted,
      nshMacro("customInstall").body.split('DetailPrint "Verifying and repairing')[0]!,
    );
    expect(marks(adopted)).toEqual({ owned: undefined, pending: undefined, stamp: undefined });
    expect(adopted.reg["Software\\FRIDAY\\AdoptedRoot"]).toBe(ROOT);
  });
});

describe("the space and write probe on a drive root", () => {
  it("probes an EMPTY drive root (it answers no file to a wildcard) instead of skipping the probes", () => {
    const body = functionBody("FridayRootSpace");
    expect(body).toContain('GetFileAttributesW(w "$R0\\")');
    const disk = newDisk({ silent: true, freeBytes: String(1024 * 1024 * 1024) });
    // Only the drive exists, with nothing in it: the tree holds the bare drive.
    disk.tree.add("G:");
    disk.drives["g:\\"] = 3;
    disk.vars["FridayRoot"] = "G:\\FRIDAY";
    runNsh(disk, "Call FridayRootSpace");
    expect(disk.vars["FridayRootWhy"]).toMatch(
      /not enough free space: 1024 MB free, 6144 MB needed on the drive of G:/,
    );
    // Room enough: a probe folder with a file in it is made and removed on the drive root, and leaves no trace.
    const roomy = newDisk({ silent: true });
    roomy.tree.add("G:");
    roomy.vars["FridayRoot"] = "G:\\FRIDAY";
    runNsh(roomy, "Call FridayRootSpace");
    expect(roomy.vars["FridayRootMsg"] ?? "").toBe("");
    expect([...roomy.tree].filter((t) => /write-probe/.test(t))).toEqual([]);
    // A drive root that cannot be written is refused, naming the drive.
    const locked = newDisk({ silent: true, unwritable: true });
    locked.tree.add("G:");
    locked.vars["FridayRoot"] = "G:\\FRIDAY";
    runNsh(locked, "Call FridayRootSpace");
    expect(locked.vars["FridayRootWhy"]).toBe("not writable: G:");
  });

  it("refuses a drive that is not there instead of skipping every probe", () => {
    const disk = newDisk({ silent: true });
    disk.vars["FridayRoot"] = "Q:\\FRIDAY";
    runNsh(disk, "Call FridayRootSpace");
    expect(disk.vars["FridayRootWhy"]).toMatch(
      /not writable: no drive or folder above Q:\\FRIDAY exists/,
    );
    expect(disk.vars["FridayRootMsg"]).toContain("The drive of this folder is not available");
  });
});

describe("a silent uninstall closes FRIDAY first, as the wizard does", () => {
  it("runs electron-builder's running-app check before anything is removed, except in an update's old uninstaller", () => {
    const body = macroBody("customUnInstall");
    const first = body.indexOf("Call un.checkAppRunning");
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(body.indexOf("RMDir"));
    expect(body.slice(Math.max(0, first - 120), first)).toContain("${AndIfNot} ${isUpdated}");
    const silent = buildInstall();
    silent.env.vars["__silent"] = "1";
    runNsis(macroBody("customUnInstall"), silent.env);
    expect(silent.env.ran).toContain("un.checkAppRunning");
    const wizard = buildInstall();
    runNsis(macroBody("customUnInstall"), wizard.env);
    expect(wizard.env.ran ?? []).not.toContain("un.checkAppRunning");
    const update = buildInstall();
    update.env.vars["__silent"] = "1";
    update.env.vars["__updated"] = "1";
    runNsis(macroBody("customUnInstall"), update.env);
    expect(update.env.ran ?? []).not.toContain("un.checkAppRunning");
  });

  it("closes FRIDAY or ends with exit code 2 before the program is touched (the shared close check)", () => {
    const check = macroBody("customCheckAppRunning");
    expect(check).toContain("SetErrorLevel 2");
    expect(check.indexOf("SetErrorLevel 2")).toBeLessThan(check.indexOf("Quit"));
    expect(check).toContain("/SD IDCANCEL IDRETRY friday_close_again");
    expect(check.indexOf("friday_close_again:")).toBeLessThan(check.indexOf("nsExec::ExecToStack"));
  });
});

describe("Delete all removes FRIDAY's own names in an owned folder, never anything else", () => {
  const listed = (): string[] =>
    [...nshMacro("FridayUnNames").body.matchAll(/!insertmacro \$\{Action\} "([^"]+)"/g)].map(
      (m) => m[1]!,
    );
  // Written into the root by the app (workspace.cjs, root-registry.cjs) and proven FRIDAY's by the legacy-root list, but
  // generic names an owner may keep for himself: the named erase of an adopted folder never takes them.
  const appWritten = ["workspace.json.bak", "README.md", "CHANGELOG.md", ".gitignore"];
  const rootFiles = (): string[] =>
    [...nsh.matchAll(/!insertmacro FridayLegacyFile "([^"]+)"/g)]
      .map((m) => m[1]!)
      .filter((name) => !appWritten.includes(name));
  const legacyDirs = (): string[] =>
    [...nsh.matchAll(/!insertmacro FridayLegacyDir "([^"]+)"/g)].map((m) => m[1]!);

  it("the list is the contract's folders and root files, and agrees with the legacy-root list", () => {
    const names = listed();
    for (const folder of contract.NEVER_DELETED) expect(names, folder).toContain(folder);
    for (const file of rootFiles()) expect(names, file).toContain(file);
    for (const file of appWritten) expect(names, file).not.toContain(file);
    // Every folder of the legacy proof list is FRIDAY's own, except the program folders and FRIDAY Test's profiles.
    for (const dir of legacyDirs().filter((d) => !["App", "TestApp", "profiles"].includes(d)))
      expect(names, dir).toContain(dir);
    // Nothing else: a name outside the contract and the root files is never listed.
    for (const name of names) {
      const kind = contract.classOf(name).kind;
      expect(kind === "unknown", name).toBe(false);
    }
    expect(names).not.toContain("App");
    expect(names).not.toContain("profiles");
    expect(new Set(names).size).toBe(names.length);
  });

  const seed = (root: string) => {
    for (const own of ["updates", "logs", "backup"]) {
      mkdirSync(join(root, own), { recursive: true });
      writeFileSync(join(root, own, "f"), own);
    }
    writeFileSync(join(root, "root.json"), "{}");
    mkdirSync(join(root, "My Photos"), { recursive: true });
    writeFileSync(join(root, "My Photos", "a.jpg"), "photo");
    writeFileSync(join(root, "notes.txt"), "mine");
  };

  it("an owned folder with files of the owner's: everything of FRIDAY's goes, the pointer and her app data too, his files stay", () => {
    const { base, root, instdir, env } = buildInstall();
    seed(root);
    // Her own small files under names anybody could use, and set-aside copies of hers, are not his.
    writeFileSync(join(root, "README.md"), "# FRIDAY Workspace\n\nThis folder holds ...");
    writeFileSync(join(root, "root.json.bak"), "{}");
    writeFileSync(join(root, "boot.json.corrupt-17"), "{}");
    writeFileSync(join(root, "registry.json.4120.7.tmp"), "{");
    writeFileSync(join(root, "CHANGELOG.md"), "# My band's changelog\n");
    mkdirSync(join(base, "appdata", "FRIDAY"), { recursive: true });
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    expect(readdirSync(root).sort()).toEqual(["CHANGELOG.md", "My Photos", "notes.txt"]);
    expect(readFileSync(join(root, "My Photos", "a.jpg"), "utf8")).toBe("photo");
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe("");
    // Only an empty folder may go later, never one with his files in it.
    expect(env.sweepEnv?.["FRIDAY_SWEEP_EMPTY"]).toBe(root);
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY\\"))).toEqual([]);
    expect(existsSync(join(base, "appdata", "FRIDAY"))).toBe(false);
    const box = env.boxes!.at(-1)!;
    expect(box).toContain("FRIDAY and all her data were removed.");
    for (const name of ["CHANGELOG.md", "My Photos", "notes.txt"]) expect(box).toContain(name);
    for (const name of ["README.md", "root.json", "boot.json"]) expect(box).not.toContain(name);
  });

  it("what a program still held of FRIDAY's beside his files is named and handed to the sweeper and the next sign-in by name", () => {
    const { root, instdir, env } = buildInstall();
    seed(root);
    const held = join(root, "database", "user-content");
    env.locked = [held];
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    const targets = readFileSync(
      join(env.vars["LOCALAPPDATA"]!, "FRIDAY-cleanup", "targets.txt"),
    ).toString("utf16le");
    expect(
      targets
        .replace(/^\ufeff/, "")
        .split("\r\n")
        .filter(Boolean),
    ).toEqual([`tree|${instdir}`, `empty|${root}`, `tree|${join(root, "database")}`, "forget"]);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_FORGET"]).toBe("1");
    expect(env.deferred.sort()).toEqual([instdir, join(root, "database")].sort());
    const box = env.boxes!.at(-1)!;
    expect(box).toContain("database (still in use)");
    expect(box).toContain("notes.txt (not FRIDAY's)");
    expect(box).toContain("at your next sign-in");
    // Until it is really gone the pointer stays, so nothing is orphaned.
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    sweepLater(env);
    expect(existsSync(join(root, "database"))).toBe(false);
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("mine");
  });

  it("a source folder: with the owner's yes to the code everything of hers goes, source included, and his files still stay", () => {
    const { root, instdir, env } = buildInstall();
    makeCheckout(root);
    for (const file of ["package.json", ".env.local", "README.md", "notes.txt"])
      writeFileSync(join(root, file), "x");
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "node_modules", "a"), { recursive: true });
    env.vars["FridayUnMode"] = "delete";
    env.vars["FridayUnWipeSource"] = "1";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    expect(readdirSync(root)).toEqual(["notes.txt"]);
  });

  it("with his yes the WHOLE owned folder goes: FRIDAY's names, the owner's files and folders, the program, and the pointer", () => {
    const { root, instdir, env } = buildInstall();
    seed(root);
    env.vars["FridayUnMode"] = "delete";
    env.vars["FridayUnKeepOthers"] = "0";
    runNsis(macroBody("customUnInstall"), env);
    // Everything but a file the running uninstaller itself holds is gone before the sweeper runs.
    for (const gone of [
      "database",
      "memory",
      "models",
      "config",
      "updates",
      "My Photos",
      "notes.txt",
      "root.json",
    ])
      expect(existsSync(join(root, gone)), gone).toBe(false);
    rmSync(instdir, { recursive: true, force: true });
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe(root);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_EMPTY"]).toBe("");
    sweepLater(env);
    expect(existsSync(root)).toBe(false);
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY"))).toEqual([]);
    expect(env.boxes?.find((b) => b.includes("Kept in it:"))).toBeUndefined();
  });

  it("an owned folder that still holds FRIDAY Test erases FRIDAY's own names only and keeps the owner's files", () => {
    const { root, instdir, env } = buildInstall();
    seed(root);
    mkdirSync(join(root, "TestApp"), { recursive: true });
    writeFileSync(join(root, "TestApp", "FRIDAY.exe"), "test program");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    for (const gone of [
      "database",
      "memory",
      "models",
      "config",
      "updates",
      "logs",
      "backup",
      "root.json",
    ])
      expect(existsSync(join(root, gone)), gone).toBe(false);
    expect(readFileSync(join(root, "My Photos", "a.jpg"), "utf8")).toBe("photo");
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("mine");
    expect(existsSync(join(root, "TestApp", "FRIDAY.exe"))).toBe(true);
    const box = env.boxes?.find((b) => b.includes("Kept in it:")) ?? "";
    expect(box).toContain("My Photos (not FRIDAY's)");
    expect(box).toContain("notes.txt (not FRIDAY's)");
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe("");
    expect(env.sweepEnv?.["FRIDAY_SWEEP_EMPTY"]).toBe("");
  });

  it("an adopted folder keeps the owner's files and the folder, and the sweeper never gets the root", () => {
    const { root, instdir, env } = buildInstall();
    adopt(env, root);
    seed(root);
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("mine");
    expect(readFileSync(join(root, "My Photos", "a.jpg"), "utf8")).toBe("photo");
    expect(existsSync(root)).toBe(true);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe("");
    expect(env.sweepEnv?.["FRIDAY_SWEEP_EMPTY"]).toBe("");
  });

  it("the sweeper removes the owned root recursively, and the reboot fallback is in the whole-folder RMDir", () => {
    const sweep = nsh.split(/\r?\n/).find((l) => l.includes("FRIDAY_SWEEP_ROOT) |")) ?? "";
    expect(sweep).toContain("Remove-Item -LiteralPath $$p -Recurse -Force");
    expect(nsh).toContain('RMDir /r /REBOOTOK "$FridayUnRoot"');
    // The empty-only sweeper path stays for a root that still holds FRIDAY Test.
    expect(sweep).toMatch(/\[IO\.Directory\]::Delete\([^)]*FRIDAY_SWEEP_EMPTY, \$\$false\)/);
  });

  it("says exactly that on the page, in the confirmation, and in the scripted form's log", () => {
    expect(nsh).toContain(
      "Delete all FRIDAY data too - the whole folder $FridayUnShown (cannot be undone)",
    );
    expect(nsh).toContain(
      "Delete all FRIDAY data too - FRIDAY's own program and data folders in $FridayUnShown; FRIDAY Test and your other files stay (cannot be undone)",
    );
    expect(nsh).toContain("This permanently deletes FRIDAY and all her data in:");
    expect(nsh).toContain("Delete them too?");
    // The adopted-folder and source-checkout wordings keep the safer rules.
    expect(nsh).toContain("The folder and your other files stay");
    expect(nsh).toContain("Files and folders of yours in it that FRIDAY did not make stay.");
    // No wording of the old whole-folder delete is left for a folder that is not an explicit source-checkout removal.
    expect(nsh).not.toContain(
      "This permanently deletes EVERYTHING in:$\\r$\\n$FridayUnRoot$FridayUnTestNote$\\r$\\n$\\r$\\nChats, memory, settings, credentials, models, runtimes and voices.$\\r$\\n$FridayUnFolderLine",
    );
  });
});

describe("Setup honours the shared update lock (system\\update.lock)", () => {
  const LOCK = "D:\\FRIDAY\\system\\update.lock";
  const NOW = "133000000000000000";
  const ago = (ms: number) => String(BigInt(NOW) - BigInt(ms) * 10000n);
  const gate = (opts: { text?: string; age?: number; updated?: boolean; noLock?: boolean }) => {
    const disk = newDisk({ now: NOW, lockWrite: ago(opts.age ?? 1000) });
    disk.vars["FridayRoot"] = "D:\\FRIDAY";
    disk.vars["FridayIsUpdate"] = opts.updated ? "1" : "0";
    addPath(disk, "D:\\FRIDAY");
    if (!opts.noLock) {
      addPath(disk, LOCK);
      disk.written[LOCK] = `${opts.text ?? '{"pid":4242,"who":"cmd","token":"t","host":"PC"}'}\n`;
    }
    const aborted = runFunction(disk, "FridayUpdateLockGate");
    return { aborted, disk };
  };

  it("goes on when no update holds a lock", () => {
    expect(gate({ noLock: true }).aborted).toBe(false);
  });

  it("stops a wizard Setup with exit code 2, a message and no change while another update holds a fresh lock", () => {
    const { aborted, disk } = gate({});
    expect(aborted).toBe(true);
    expect(disk.exit).toBe(2);
    expect(disk.boxes.map((b) => b.text).join("\n")).toMatch(
      /Another FRIDAY update is running[\s\S]*Nothing was changed/,
    );
    expect(exists(disk, LOCK)).toBe(true); // the lock is read, never removed
  });

  it("goes on for a lock handed over to this Setup, a stale lock and the silent --updated run", () => {
    const handoff =
      '{"pid":4242,"who":"in-app","token":"t","handoff":{"pid":77,"file":"x.exe","startedAt":1}}';
    expect(gate({ text: handoff }).aborted).toBe(false);
    expect(gate({ age: 11 * 60 * 1000 }).aborted).toBe(false);
    expect(gate({ age: 9 * 60 * 1000 }).aborted).toBe(true);
    expect(gate({ updated: true }).aborted).toBe(false);
  });

  it("treats a lock whose time cannot be read as held", () => {
    const disk = newDisk({ now: NOW });
    disk.vars["FridayRoot"] = "D:\\FRIDAY";
    disk.vars["FridayIsUpdate"] = "0";
    addPath(disk, LOCK);
    disk.written[LOCK] = '{"pid":1}\n';
    expect(runFunction(disk, "FridayUpdateLockGate")).toBe(true);
  });
});

describe("one root: the folder CMD runs in is the project root and the data root", () => {
  const repo = resolve(__dirname, "../..");
  const text = (file: string) => readFileSync(join(repo, file), "utf8");

  it("Setup adopts the folder a CMD build left it in before any recorded WorkspacePath", () => {
    const nsh = text("installer/build/installer.nsh");
    const init = nsh.slice(nsh.indexOf("!macro customInit"));
    expect(init.indexOf('StrCpy $FridayRoot "$FridayBuildRoot"')).toBeGreaterThan(-1);
    expect(init.indexOf('StrCpy $FridayRoot "$FridayBuildRoot"')).toBeLessThan(
      init.indexOf('ReadRegStr $FridayRoot HKCU "Software\\FRIDAY" "WorkspacePath"'),
    );
    // The chosen folder is written back as the pointer; the ownership marks stay.
    expect(nsh).toContain('WriteRegStr HKCU "Software\\FRIDAY" "WorkspacePath" "$FridayRoot"');
    expect(nsh).toContain('WriteRegStr HKCU "Software\\FRIDAY" "OwnedRoot" "$FridayRoot"');
    expect(nsh).toContain('WriteRegStr HKCU "Software\\FRIDAY" "AdoptedRoot" "$FridayRoot"');
  });

  it("no script takes the data folder from anywhere but the shared resolver", () => {
    for (const file of ["scripts/check-environment.cjs", "scripts/stage-toolchain.cjs"]) {
      expect(text(file)).toContain('require("./friday-root.cjs").workspaceRootOrDev(');
    }
    expect(text("scripts/setup-windows.ps1")).toContain("scripts/friday-root.cjs");
    expect(text("scripts/check-environment.cjs")).toContain(
      'const root = path.resolve(__dirname, "..");',
    );
  });

  it("the batch, PowerShell sources stay 7-bit ASCII with CRLF line ends", () => {
    for (const file of ["scripts/setup-windows.ps1", "scripts/build-windows.cmd"]) {
      const raw = readFileSync(join(repo, file));
      expect(
        raw.every((byte) => byte < 128),
        `${file} is not 7-bit ASCII`,
      ).toBe(true);
      const lf = raw.toString("latin1").split("\n").length - 1;
      const crlf = raw.toString("latin1").split("\r\n").length - 1;
      expect(crlf, `${file} has bare LF line ends`).toBe(lf);
    }
  });
});

describe("a pointer to the program's own resources folder is the FRIDAY folder's program files, never data", () => {
  /** The owner's PC: an earlier build wrote <root>\App\resources (it holds app.asar) into WorkspacePath. */
  const withResourcesPointer = (mode: "keep" | "delete") => {
    const made = buildInstall();
    const resources = join(made.instdir, "resources");
    writeFileSync(join(resources, "app.asar"), "asar");
    made.env.reg["Software\\FRIDAY\\WorkspacePath"] = resources;
    made.env.vars["FridayUnRoot"] = resources;
    made.env.vars["FridayUnMode"] = mode;
    return { ...made, resources };
  };

  it("keep data removes only the program folder: nothing is moved, nothing stops, and the pointer names the root", () => {
    const { base, root, instdir, env } = withResourcesPointer("keep");
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    expect(env.boxes ?? []).toEqual([]);
    expect(existsSync(join(base, "profile", "FRIDAY"))).toBe(false);
    expect(env.reg["Software\\FRIDAY\\DataMoveNote"]).toBeUndefined();
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    for (const folder of ["database", "memory", "models", "config", "agents", "skills"])
      expect(readFileSync(join(root, folder, "user-content"), "utf8"), folder).toBe(folder);
    expect(env.deferred).toEqual([instdir]);
  });

  it("Delete all of the owned root reaches the real FRIDAY folder and removes it whole", () => {
    const { root, instdir, env } = withResourcesPointer("delete");
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    expect(existsSync(root)).toBe(false);
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY"))).toEqual([]);
  });

  it("Delete all of a CMD build root Setup adopted is proven by the corrected pointer and goes whole once confirmed", () => {
    const { root, instdir, env } = withResourcesPointer("delete");
    adopt(env, root);
    makeCheckout(root);
    env.vars["FridayUnWipeSource"] = "1";
    env.vars["FridayUnConfirmRoot"] = "1";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    expect(env.vars["FridayUnProven"]).toBe("1");
    expect(existsSync(root)).toBe(false);
    expect(Object.keys(env.reg).filter((k) => k.startsWith("Software\\FRIDAY"))).toEqual([]);
  });

  it("a real old data folder inside the program folder still takes the keep guard's move", () => {
    const { base, instdir, env } = buildInstall();
    const legacy = join(instdir, "data-root");
    mkdirSync(join(legacy, "memory"), { recursive: true });
    writeFileSync(join(legacy, "memory", "notes.db"), "notes");
    env.reg["Software\\FRIDAY\\WorkspacePath"] = legacy;
    env.vars["FridayUnRoot"] = legacy;
    env.vars["FridayUnMode"] = "keep";
    runNsis(macroBody("customUnInstall"), env);
    expect(readFileSync(join(base, "profile", "FRIDAY", "memory", "notes.db"), "utf8")).toBe(
      "notes",
    );
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(join(base, "profile", "FRIDAY"));
  });
});

describe("a recursive delete never walks into a junction or a link inside the folder", () => {
  const outsideIn = (base: string) => {
    const outside = join(base, "OllamaModels");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "weights.gguf"), "the owner's model");
    return outside;
  };
  const untouched = (outside: string) =>
    readFileSync(join(outside, "weights.gguf"), "utf8") === "the owner's model";

  it("the interpreter's RMDir /r follows a nested link, as NSIS's own walk does (what the unlink pass protects against)", () => {
    const { base, root, env } = buildInstall();
    const outside = outsideIn(base);
    symlinkSync(outside, join(root, "models", "ollama"), "dir");
    runNsis(`RMDir /r "${root}"`, env);
    expect(existsSync(join(outside, "weights.gguf"))).toBe(false);
  });

  it("Delete all of an owned root removes a nested link as a link and leaves what it points to", () => {
    const { base, root, instdir, env } = buildInstall();
    const outside = outsideIn(base);
    symlinkSync(outside, join(root, "models", "ollama"), "dir");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    expect(untouched(outside)).toBe(true);
    expect(existsSync(root)).toBe(false);
    expect(env.details).toContain("Removed only the link (what it points to stays):");
  });

  it("the complete removal of a checkout, the named erase beside FRIDAY Test and an adopted folder's own data never follow one", () => {
    for (const shape of ["wipe-source", "beside-test", "adopted"] as const) {
      const { base, root, instdir, env } = buildInstall();
      const outside = outsideIn(base);
      env.vars["FridayUnMode"] = "delete";
      if (shape === "wipe-source") {
        makeCheckout(root);
        env.vars["FridayUnWipeSource"] = "1";
        mkdirSync(join(root, "sandbox", "task"), { recursive: true });
        symlinkSync(outside, join(root, "sandbox", "task", "node_modules"), "dir");
      } else {
        if (shape === "beside-test") {
          mkdirSync(join(root, "TestApp"), { recursive: true });
          writeFileSync(join(root, "TestApp", "FRIDAY.exe"), "test");
        } else adopt(env, root);
        mkdirSync(join(root, "memory", "cache"), { recursive: true });
        symlinkSync(outside, join(root, "memory", "cache", "linked"), "dir");
      }
      runNsis(macroBody("customUnInstall"), env);
      rmSync(instdir, { recursive: true, force: true });
      sweepLater(env);
      expect(untouched(outside), shape).toBe(true);
      if (shape === "wipe-source") expect(existsSync(root), shape).toBe(false);
      else expect(existsSync(join(root, "memory")), shape).toBe(false);
    }
  });

  it("FRIDAY Test's profile that is itself a link is never deleted through it", () => {
    const { base, root, env } = buildInstall();
    const outside = outsideIn(base);
    mkdirSync(join(root, "profiles"), { recursive: true });
    symlinkSync(outside, join(root, "profiles", "test"), "dir");
    env.vars["PRODUCT_NAME"] = "FRIDAY Test";
    env.vars["FridayUnRoot"] = root;
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(untouched(outside)).toBe(true);
    expect(env.vars["FridayUnLinkSafe"]).toBe("0");
  });

  it("an app-data folder with a link inside it is swept without following the link", () => {
    const { base, env } = buildInstall();
    const outside = outsideIn(base);
    const roaming = join(base, "appdata", "FRIDAY");
    mkdirSync(join(roaming, "Partitions"), { recursive: true });
    symlinkSync(outside, join(roaming, "Partitions", "linked"), "dir");
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(untouched(outside)).toBe(true);
    expect(existsSync(roaming)).toBe(false);
  });

  it("a link that cannot be removed stops the recursive delete, is named, and the sweeper never gets the root", () => {
    const { base, root, instdir, env } = buildInstall();
    const outside = outsideIn(base);
    const link = join(root, "models", "ollama");
    symlinkSync(outside, link, "dir");
    env.locked = [link];
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    rmSync(instdir, { recursive: true, force: true });
    sweepLater(env);
    expect(untouched(outside)).toBe(true);
    expect(readFileSync(join(root, "database", "user-content"), "utf8")).toBe("database");
    expect(env.vars["FridayUnLinkSafe"]).toBe("0");
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe("");
    const box = env.boxes?.find((b) => b.includes("Kept in it:")) ?? "";
    expect(box).toContain("a junction or link FRIDAY could not remove");
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
  });

  it("runs before every RMDir /r of the root, a named folder, FRIDAY Test's profile and an app-data folder", () => {
    const body = macroBody("customUnInstall");
    expect(body.match(/RMDir \/r[^\n]*"\$FridayUnRoot"/g)).toHaveLength(1);
    for (const target of ['RMDir /r /REBOOTOK "$FridayUnRoot"']) {
      const at = body.indexOf(target);
      expect(at, target).toBeGreaterThan(-1);
      expect(body.lastIndexOf("Call un.FridayUnlinkNested", at), target).toBeGreaterThan(
        body.lastIndexOf("SetOutPath", at),
      );
      expect(body.slice(body.lastIndexOf("${If}", at), at), target).toContain(
        '$FridayUnLinkSafe == "1"',
      );
    }
    const profile = body.indexOf('RMDir /r "$FridayUnRoot\\profiles\\test"');
    expect(body.lastIndexOf("Call un.FridayUnlinkNested", profile)).toBeGreaterThan(
      body.lastIndexOf('"${PRODUCT_NAME}" == "FRIDAY Test"', profile),
    );
    for (const fn of ["un.FridayEraseOne", "un.FridayRemoveOwnFolder"]) {
      const text = functionBody(fn);
      expect(text.indexOf("Call un.FridayUnlinkNested"), fn).toBeGreaterThan(-1);
      expect(text.indexOf("Call un.FridayUnlinkNested"), fn).toBeLessThan(
        text.indexOf('RMDir /r "$FridayUnRoot\\$FridayUnPath"'),
      );
    }
    expect(functionBody("un.FridayMaySweep")).toContain("Call un.FridayUnlinkNested");
    // The program folder too, before its runtime and electron-builder's own RMDir /r $INSTDIR.
    const app = body.indexOf('StrCpy $FridayUnPath "$INSTDIR"');
    expect(app).toBeGreaterThan(-1);
    expect(app).toBeLessThan(body.indexOf('RMDir /r "$INSTDIR\\runtime"'));
    expect(macroBody("customRemoveFiles")).toMatch(
      /\$\{If\} \$FridayUnAppSafe != "0"\r?\n\s*RMDir \/r \$INSTDIR/,
    );
  });
});

describe("Delete all that removes the whole folder treats what a program still held as in use", () => {
  it("the complete removal of a checkout names held files as in use, clears the app data, and lets the sweeper forget the pointer", () => {
    const { base, root, env } = buildInstall();
    makeCheckout(root);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "held.ts"), "export {}");
    writeFileSync(join(root, "memory", "busy.db"), "held");
    env.locked = [join(root, "src", "held.ts"), join(root, "memory", "busy.db")];
    const roaming = join(base, "appdata", "FRIDAY");
    mkdirSync(roaming, { recursive: true });
    writeFileSync(join(roaming, "settings.json"), "{}");
    env.vars["FridayUnMode"] = "delete";
    env.vars["FridayUnWipeSource"] = "1";
    runNsis(macroBody("customUnInstall"), env);
    expect(env.vars["FridayUnWhole"]).toBe("1");
    const box = env.boxes?.find((b) => b.includes("Kept in it:")) ?? "";
    expect(box).toContain("src (still in use)");
    expect(box).toContain("memory (still in use)");
    expect(box).not.toContain("yours, not FRIDAY's");
    expect(box).toContain("FRIDAY keeps trying for a few minutes");
    expect(existsSync(roaming)).toBe(false);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_ROOT"]).toBe(root);
    expect(env.sweepEnv?.["FRIDAY_SWEEP_FORGET"]).toBe("1");
  });
});

describe("keep-my-code Delete all stops FRIDAY's helpers in the checkout first and reads the cleaner's answer", () => {
  const checkout = () => {
    const made = buildInstall();
    makeCheckout(made.root);
    const scripts = join(made.instdir, "resources", "installer", "build");
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(scripts, "close-friday.ps1"), "param()");
    made.env.vars["FridayUnMode"] = "delete";
    made.env.ran = [];
    return made;
  };

  it("runs close-friday -HelperRoot on the checkout before the data cleaner, never -ReleaseRoot", () => {
    const { root, env } = checkout();
    runNsis(macroBody("customUnInstall"), env);
    expect(env.ran).toHaveLength(2);
    expect(env.ran![0]).toContain("close-friday.ps1");
    expect(env.ran![0]).toContain(`-HelperRoot "${root}"`);
    expect(env.ran![0]).not.toContain("-ReleaseRoot");
    expect(env.ran![1]).toContain("remove-source-root-data.ps1");
    expect(env.ran![1]).toContain(`-Root "${root}"`);
  });

  it("a cleaner that reports what it could not remove keeps the pointer and says why in the checkout's own words", () => {
    const { root, env } = checkout();
    env.vars["__exitCode"] = "1";
    runNsis(macroBody("customUnInstall"), env);
    expect(env.reg["Software\\FRIDAY\\WorkspacePath"]).toBe(root);
    const box = env.boxes?.find((b) => b.includes("Kept in it:")) ?? "";
    expect(box).toContain("the clean-up helper stopped with code 1");
    expect(box).toContain("could not remove all of its own data from your source checkout");
    expect(box).not.toContain("FRIDAY Test is installed in this folder");
    expect(existsSync(join(root, "scripts", "build-windows.cmd"))).toBe(true);
  });
});

describe("what a program still holds is retried at the next sign-in, not at a restart a per-user uninstall cannot use", () => {
  const cleanupOf = (env: Env) => join(env.vars["LOCALAPPDATA"]!, "FRIDAY-cleanup");
  const runOnce = "Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce\\FRIDAY-cleanup";
  const targets = (env: Env) =>
    readFileSync(join(cleanupOf(env), "targets.txt"))
      .toString("utf16le")
      .replace(/^\ufeff/, "")
      .split("\r\n")
      .filter(Boolean);

  it("a whole delete writes its folders to a UTF-16 file beside a fixed script, and registers only the script", () => {
    const { root, instdir, env } = buildInstall();
    writeFileSync(join(root, "memory", "busy.db"), "held");
    env.locked = [join(root, "memory", "busy.db")];
    env.vars["FridayUnMode"] = "delete";
    runNsis(macroBody("customUnInstall"), env);
    expect(targets(env)).toEqual([`tree|${instdir}`, `tree|${root}`, "forget"]);
    const command = env.reg[runOnce] ?? "";
    expect(command).toContain("WindowsPowerShell");
    expect(command).toContain(
      "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File",
    );
    expect(command).toContain(`-File "${cleanupOf(env)}\\finish.ps1"`);
    // The folders are never on the command line, and the entry stays short enough for RunOnce.
    expect(command).not.toContain(root);
    expect(
      command
        .replace(env.vars["SYSDIR"]!, "C:\\Windows\\system32")
        .replace(cleanupOf(env), "C:\\Users\\someone\\AppData\\Local\\FRIDAY-cleanup").length,
    ).toBeLessThan(260);
  });

  it("the script stands down for a new installation, cuts links before it deletes, and removes itself", () => {
    const { env } = buildInstall();
    runNsis(macroBody("customUnInstall"), env);
    const script = readFileSync(join(cleanupOf(env), "finish.ps1"), "latin1");
    expect([...script].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    expect(script).toContain("$key = 'HKCU:\\Software\\FRIDAY'");
    const standDown = script.indexOf("-Name InstallPath");
    expect(standDown).toBeGreaterThan(-1);
    expect(standDown).toBeLessThan(script.indexOf("[IO.Directory]::Delete("));
    expect(script.indexOf("Remove-FridayLinks $p")).toBeLessThan(
      script.indexOf("[IO.Directory]::Delete('\\\\?\\' + $p, $true)"),
    );
    expect(script).toContain("[IO.FileAttributes]::ReparsePoint");
    expect(script).toContain("try { $i.Delete() } catch { }");
    expect(script).toContain("[IO.Directory]::Delete('\\\\?\\' + $p, $false)");
    expect(script).toContain("if (-not $left -and ($lines -contains 'forget'))");
    expect(script.trimEnd().endsWith("Remove-Item -LiteralPath $here -Recurse -Force")).toBe(true);
    // A keep uninstall names only the program folder, and nothing it would forget.
    expect(targets(env)).toEqual([`tree|${env.vars["INSTDIR"]}`]);
  });

  it("an update's old uninstaller registers nothing", () => {
    const { env } = buildInstall();
    env.vars["__updated"] = "1";
    runNsis(macroBody("customUnInstall"), env);
    expect(env.reg[runOnce]).toBeUndefined();
    expect(existsSync(cleanupOf(env))).toBe(false);
  });

  it("the sweeper cuts links before its first delete and takes the entry back once nothing is left or Setup ran again", () => {
    const sweep = nsh.split(/\r?\n/).find((l) => l.includes("FRIDAY_SWEEP_ROOT) |")) ?? "";
    expect(sweep).toContain("function Remove-FridayLinks($$q)");
    expect(sweep).toContain(
      "[IO.FileAttributes]::ReparsePoint) { try { $$i.Delete() } catch { }; if ([IO.Directory]::Exists($$i.FullName) -or [IO.File]::Exists($$i.FullName)) { $$script:held = $$true } }",
    );
    // Every pass cuts the links first (a link can appear between passes), and Windows PowerShell 5.1's Remove-Item
    // -Recurse walks into a junction: it runs only when no link stayed, while .NET's Directory.Delete never follows one.
    const pass = sweep.indexOf(
      "$$script:held = $$false; Remove-FridayLinks $$p; try { [IO.Directory]::Delete(",
    );
    expect(pass).toBeGreaterThan(-1);
    expect(sweep).not.toContain("if ($$n -eq 0) { Remove-FridayLinks $$p }");
    expect(sweep.slice(pass)).toMatch(
      /^[^}]*\} catch \{ \}; if \(-not \$\$held\) \{ Remove-Item -LiteralPath \$\$p -Recurse -Force -ErrorAction SilentlyContinue \}/,
    );
    expect(sweep.split("Remove-Item -LiteralPath $$p -Recurse").length).toBe(2);
    expect(sweep).toContain(
      "if (-not $$left -or ($$k -and $$k.InstallPath)) { Remove-ItemProperty -LiteralPath $\\'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce$\\' -Name $\\'${PRODUCT_NAME}-cleanup$\\'",
    );
    expect(sweep).toContain("FRIDAY tries again at your next sign-in.");
    expect(sweep).not.toContain("next restart");
    // The cleanup is written before the sweeper starts, so a restart during the sweep still finishes the job.
    const body = macroBody("customUnInstall");
    expect(body.indexOf("Call un.FridayWriteCleanup")).toBeGreaterThan(-1);
    expect(body.indexOf("Call un.FridayWriteCleanup")).toBeLessThan(
      body.indexOf("nsExec::Exec 'cmd.exe /c start"),
    );
  });

  it("no restart is offered after a /REBOOTOK delete, and no message promises one", () => {
    const lines = nsh.split(/\r?\n/).map((l) => l.trim());
    lines.forEach((line, at) => {
      if (/^RMDir \/r \/REBOOTOK/.test(line))
        expect(lines[at + 1], line).toBe("SetRebootFlag false");
    });
    for (const box of lines.filter((l) => l.startsWith("MessageBox")))
      expect(box, box).not.toMatch(/(at|after) the next restart/);
  });
});

describe("a FRIDAY folder pointer inside the program folder: reinstall over it works and the old uninstaller keeps the root", () => {
  // The owner's PC: the CMD build root holds the program in App, and an earlier app wrote App\resources as the pointer.
  const ROOT = "D:\\FRIDAY-AI-ASSISTANT";
  const BAD = `${ROOT}\\App\\resources`;
  const installed = (over: Partial<Disk> = {}, pointer = BAD): Disk => {
    const disk = newDisk({ cmdline: '"S.exe" /S', ...over });
    settle(disk, ROOT, [
      "App\\FRIDAY.exe",
      "App\\Uninstall FRIDAY.exe",
      "App\\resources\\app.asar",
      "App\\resources\\installer\\build\\close-friday.ps1",
      "database\\friday.db",
      "memory\\notes.json",
      "models\\m.gguf",
    ]);
    disk.reg["Software\\FRIDAY\\WorkspacePath"] = pointer;
    disk.reg["Software\\FRIDAY\\AdoptedRoot"] = ROOT;
    disk.reg["Software\\FRIDAY\\AdoptedPreexisting"] = ",";
    disk.reg[`${INSTALL_KEY}\\InstallLocation`] = `${ROOT}\\App`;
    disk.reg[`${UNINSTALL_KEY}\\UninstallString`] =
      `"${ROOT}\\App\\Uninstall FRIDAY.exe" /currentuser`;
    return disk;
  };
  const setup = (disk: Disk): boolean => {
    startSetup(disk);
    return runInstallerMacro(disk, "customInit");
  };

  it("a Setup started outside the build root takes the folder that holds the program, never App\\resources\\App", () => {
    for (const silent of [true, false]) {
      const disk = installed({ silent });
      expect(setup(disk), String(silent)).toBe(false);
      expect(disk.vars["FridayRoot"], String(silent)).toBe(ROOT);
      expect(disk.vars["INSTDIR"], String(silent)).toBe(`${ROOT}\\App`);
      expect(disk.written[NOTE_FILE] ?? "", String(silent)).toContain(
        `root-repaired: ${BAD} lies inside a FRIDAY program folder; the FRIDAY folder is ${ROOT}`,
      );
      // Choosing the folder changes nothing on the PC: the pointer is put right only once FRIDAY is closed.
      expect(disk.reg["Software\\FRIDAY\\WorkspacePath"], String(silent)).toBe(BAD);
    }
  });

  it("an earlier nesting (App\\resources\\App\\resources) is undone too: the topmost program folder decides", () => {
    const nested = `${ROOT}\\App\\resources\\App\\resources`;
    const disk = installed({}, nested);
    settle(disk, `${ROOT}\\App\\resources\\App`, ["FRIDAY.exe", "resources\\app.asar"]);
    expect(setup(disk)).toBe(false);
    expect(disk.vars["FridayRoot"]).toBe(ROOT);
    expect(disk.vars["INSTDIR"]).toBe(`${ROOT}\\App`);
  });

  it("a half-removed program folder still counts by its registered place, and a typed folder inside it is repaired", () => {
    const disk = installed({ silent: false, answers: ["IDYES", "IDYES", "IDYES"] });
    // An interrupted uninstall took FRIDAY.exe and app.asar; the registered InstallLocation still names the folder.
    for (const gone of [`${ROOT}\\App\\FRIDAY.exe`, `${ROOT}\\App\\resources\\app.asar`])
      disk.tree.delete(gone);
    expect(setup(disk)).toBe(false);
    expect(disk.vars["FridayRoot"]).toBe(ROOT);
    disk.pageText = `${ROOT}\\App\\resources\\installer`;
    expect(runFunction(disk, "FridayRootPageLeave")).toBe(false);
    expect(disk.vars["FridayRoot"]).toBe(ROOT);
    expect(disk.vars["INSTDIR"]).toBe(`${ROOT}\\App`);
  });

  it("the folder page shows the repaired folder when it reads the pointer itself", () => {
    const disk = installed({ silent: false });
    disk.vars["FridayLegacyLoc"] = `${ROOT}\\App`;
    disk.vars["FridayRoot"] = "";
    runNsh(disk, nshFunction("FridayRootPageCreate").split("nsDialogs::Create")[0]!);
    expect(disk.vars["FridayRoot"]).toBe(ROOT);
  });

  it("a Setup started from the build root keeps it, and the pointer is put right before the old uninstaller runs", () => {
    for (const fromBuild of [true, false]) {
      const disk = installed();
      if (fromBuild) {
        disk.vars["EXEDIR"] = `${ROOT}\\installer\\installers\\1.3.5.7`;
        settle(disk, ROOT, ["scripts\\build-windows.cmd"]);
      }
      expect(setup(disk), String(fromBuild)).toBe(false);
      expect(disk.vars["INSTDIR"], String(fromBuild)).toBe(`${ROOT}\\App`);
      // customCheckAppRunning, once FRIDAY is closed: the installed (older) uninstaller then reads the real root.
      runNsh(disk, "Call FridayPointerHeal");
      expect(disk.reg["Software\\FRIDAY\\WorkspacePath"], String(fromBuild)).toBe(ROOT);
      expect(disk.written[NOTE_FILE] ?? "", String(fromBuild)).toContain(
        `pointer-repaired: WorkspacePath named the program's own files (${BAD}); it is now ${ROOT}`,
      );
      // Nothing is moved or deleted: only the registry value changed.
      expect(exists(disk, `${BAD}\\app.asar`), String(fromBuild)).toBe(true);
    }
  });

  it("the pointer heal touches only program files, never a real data folder an older build left inside App", () => {
    const heal = (pointer: string, prepare?: (disk: Disk) => void, product = "FRIDAY"): string => {
      const disk = installed({}, pointer);
      disk.vars["PRODUCT_NAME"] = product;
      disk.vars["FridayLegacyLoc"] = `${ROOT}\\App`;
      disk.vars["INSTDIR"] = `${ROOT}\\App`;
      prepare?.(disk);
      runNsh(disk, "Call FridayPointerHeal");
      return disk.reg["Software\\FRIDAY\\WorkspacePath"] ?? "";
    };
    // The resources folder, anything inside it, a trailing backslash, another spelling of the case: program files.
    expect(heal(BAD)).toBe(ROOT);
    expect(heal(`${BAD}\\`)).toBe(ROOT);
    expect(heal(`${BAD}\\installer`)).toBe(ROOT);
    expect(heal(`${ROOT}\\APP\\Resources`)).toBe(ROOT);
    // A folder inside App that holds app.asar is program files; the program folder with no data folders in it too.
    expect(heal(`${ROOT}\\App\\copy`, (d) => settle(d, `${ROOT}\\App\\copy`, ["app.asar"]))).toBe(
      ROOT,
    );
    expect(heal(`${ROOT}\\App`)).toBe(ROOT);
    // An older build's real data inside App keeps the uninstaller's own way (its data is moved out): unchanged.
    expect(heal(`${ROOT}\\App`, (d) => settle(d, `${ROOT}\\App`, ["database\\friday.db"]))).toBe(
      `${ROOT}\\App`,
    );
    expect(
      heal(`${ROOT}\\App\\data`, (d) => settle(d, `${ROOT}\\App\\data`, ["memory\\a.json"])),
    ).toBe(`${ROOT}\\App\\data`);
    // A neighbour whose name only starts like the resources folder, the right root, and another folder: unchanged.
    expect(heal(`${ROOT}\\App\\resources-old`)).toBe(`${ROOT}\\App\\resources-old`);
    expect(heal(ROOT)).toBe(ROOT);
    expect(heal("E:\\Elsewhere")).toBe("E:\\Elsewhere");
    expect(heal("")).toBe("");
    // FRIDAY Test leaves the pointer an installed FRIDAY reads to FRIDAY's own Setup.
    expect(heal(BAD, undefined, "FRIDAY Test")).toBe(BAD);
  });

  it("runs once FRIDAY is closed, before the ownership mark and the safety copy, and whether or not Setup owns the folder", () => {
    const check = nshMacro("customCheckAppRunning").body;
    const heal = check.indexOf("Call FridayPointerHeal");
    expect(heal).toBeGreaterThan(check.indexOf("Quit"));
    expect(heal).toBeLessThan(check.indexOf("!insertmacro FridayProvisionalMark"));
    expect(heal).toBeLessThan(check.indexOf("Call FridayAppAside"));
    // Setup's pass only (the function exists only there): NSIS marks uninstaller code with __UNINSTALL__.
    expect(check.slice(check.lastIndexOf("!ifdef __UNINSTALL__", heal), heal)).toContain("!else");
    expect(nshFunction("FridayPointerHeal")).not.toContain("FridayRootOwned");
    const define = nsh.indexOf("Function FridayPointerHeal");
    expect(define).toBeGreaterThan(nsh.indexOf("!ifndef BUILD_UNINSTALLER"));
    expect(define).toBeLessThan(nsh.indexOf("!ifdef BUILD_UNINSTALLER"));
  });
});

describe("Setup never accepts a FRIDAY folder inside a FRIDAY program folder, whatever its name", () => {
  const UNPACKED = "D:\\Builds\\win-unpacked";
  const check = (root: string): { msg: string; why: string } => {
    const disk = newDisk();
    settle(disk, UNPACKED, ["FRIDAY.exe", "resources\\app.asar"]);
    settle(disk, "D:\\Builds\\data");
    disk.vars["FridayRoot"] = root;
    disk.vars["FridayIsUpdate"] = "0";
    runNsh(disk, "Call FridayValidateRoot");
    return { msg: disk.vars["FridayRootMsg"] ?? "", why: disk.vars["FridayRootWhy"] ?? "" };
  };

  it("refuses the program folder itself and every folder below it, by the program folder's name", () => {
    for (const root of [UNPACKED, `${UNPACKED}\\data`, `${UNPACKED}\\resources\\deep\\er`]) {
      const { msg, why } = check(root);
      expect(msg, root).toContain("This folder is inside FRIDAY's program folder:");
      expect(msg, root).toContain(UNPACKED);
      expect(why, root).toBe(`inside a FRIDAY program folder (${UNPACKED})`);
    }
  });

  it("accepts the folder beside or above it", () => {
    for (const root of ["D:\\Builds", "D:\\Builds\\data", "D:\\FRIDAY"])
      expect(check(root).msg, root).toBe("");
  });

  it("a silent Setup told to use such a folder stops with exit code 2 and writes nothing", () => {
    const disk = newDisk({ cmdline: `"S.exe" /S /D=${UNPACKED}\\data` });
    settle(disk, UNPACKED, ["FRIDAY.exe", "resources\\app.asar"]);
    startSetup(disk);
    expect(runInstallerMacro(disk, "customInit")).toBe(true);
    expect(disk.exit).toBe(2);
    expect(disk.boxes[0]?.text ?? "").toContain("This folder is inside FRIDAY's program folder:");
    expect(disk.written[NOTE_FILE] ?? "").toContain("inside a FRIDAY program folder");
    expect(disk.reg["Software\\FRIDAY\\WorkspacePath"]).toBeUndefined();
  });
});
