/**
 * Nothing of FRIDAY may stay in a folder she has let go of. Windows does not remove a folder that is the working folder of
 * a live process or holds an open file; Linux does, so a leak there shows only on the owner's PC. `holdersOf` reads /proc
 * for every process (its threads share both tables) and says who still points into the folder; `removeReleased` is the
 * end of a test that started plugins, modules, tools or a whole desk: it waits as long as Windows retries (temp-dir.ts),
 * then fails with the names of what is left.
 */
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { TEMP_RM_OPTIONS } from "./temp-dir";

const GRACE_MS = 1500;

/** What /proc says, or nothing when the process or the handle has just gone. */
function read<T>(get: () => T): T | undefined {
  try {
    return get();
  } catch {
    return undefined;
  }
}

/** The inodes of a folder and all in it: a watch is listed by inode, not by name. */
function inodesOf(dir: string): Set<string> {
  const names = read(() => fs.readdirSync(dir, { recursive: true }) as string[]) ?? [];
  return new Set(
    [dir, ...names.map((name) => path.join(dir, name))].flatMap((file) => {
      const stat = read(() => fs.lstatSync(file));
      return stat ? [stat.ino.toString(16)] : [];
    }),
  );
}

/** Every process that works in `dir`, has a file of it open or watches it, one line each. Empty where /proc is missing. */
export function holdersOf(dir: string): string[] {
  const real = read(() => fs.realpathSync(dir));
  if (process.platform !== "linux" || !real) return [];
  const inside = (target?: string) =>
    target !== undefined && (target === real || target.startsWith(`${real}/`));
  let inodes: Set<string> | null = null;
  const found = new Set<string>();
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    const add = (what: string) => {
      const line = read(() => fs.readFileSync(`/proc/${pid}/cmdline`, "utf8")) ?? "";
      const who =
        pid === String(process.pid) ? "this process" : line.replace(/\0/g, " ").slice(0, 300);
      found.add(`${pid} ${what} (${who.trim()})`);
    };
    const cwd = read(() => fs.readlinkSync(`/proc/${pid}/cwd`));
    if (inside(cwd)) add(`works in ${cwd}`);
    for (const fd of read(() => fs.readdirSync(`/proc/${pid}/fd`)) ?? []) {
      const target = read(() => fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
      if (inside(target)) add(`has ${target} open`);
      if (target !== "anon_inode:inotify") continue;
      const info = read(() => fs.readFileSync(`/proc/${pid}/fdinfo/${fd}`, "utf8")) ?? "";
      for (const [, ino] of info.matchAll(/\bino:([0-9a-f]+)/g))
        if ((inodes ??= inodesOf(real)).has(ino!)) add(`watches a folder in ${real}`);
    }
  }
  return [...found];
}

/** Removes a folder of a test; throws when something still holds it, as Windows would. */
export async function removeReleased(dir: string): Promise<void> {
  const until = performance.now() + GRACE_MS;
  let holders = holdersOf(dir);
  while (holders.length && performance.now() < until) {
    await sleep(25);
    holders = holdersOf(dir);
  }
  if (holders.length)
    throw new Error(`Windows could not remove ${dir}, it is still held:\n${holders.join("\n")}`);
  await fs.promises.rm(dir, TEMP_RM_OPTIONS);
}
