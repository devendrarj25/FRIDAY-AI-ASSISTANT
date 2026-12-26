/**
 * The commands of the Terminal page that need no typing: a ready list by purpose, and the owner's own saved lines. A
 * press puts a line in the console or runs it there, through the same approval as a typed one. Saved lines live in the
 * FRIDAY folder (`friday.terminal.v1`); a line that holds a key or a password is refused.
 */
import { looksSensitive } from "./brain/memory-policy";
import { restoreFromDisk, readLocalState, writeState } from "./persist";
import type { TerminalShell } from "./terminal";
import { classifyCommand, classifyConsoleInput } from "./terminal-command";

export type ShellFamily = "any" | "powershell" | "cmd" | "unix";

export type ReadyCommand = {
  id: string;
  group: string;
  label: string;
  about: string;
  command: string;
  shell: ShellFamily;
};

const SHELLS_OF: Record<ShellFamily, readonly string[]> = {
  any: ["cmd", "powershell", "pwsh", "git-bash", "bash", "wsl", "sh"],
  powershell: ["pwsh", "powershell"],
  cmd: ["cmd"],
  unix: ["git-bash", "wsl", "bash", "sh"],
};
const FAMILY_NAME: Record<ShellFamily, string> = {
  any: "a command shell",
  powershell: "PowerShell",
  cmd: "Command Prompt",
  unix: "Git Bash or WSL",
};

type Row = readonly [id: string, label: string, about: string, command: string];
const list = (group: string, shell: ShellFamily, rows: readonly Row[]): ReadyCommand[] =>
  rows.map(([id, label, about, command]) => ({ id, group, label, about, command, shell }));

/** Every ready line, by what it is for. `<name>` marks a word the owner fills in first. */
export const READY_COMMANDS: readonly ReadyCommand[] = [
  ...list("This PC", "powershell", [
    [
      "pc-summary",
      "PC in short",
      "Windows version, name, memory and the last start",
      "Get-ComputerInfo -Property OsName,OsVersion,CsName,CsModel,CsTotalPhysicalMemory,OsLastBootUpTime",
    ],
    [
      "pc-uptime",
      "How long it has been on",
      "Days, hours and minutes since the last start",
      "(Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime",
    ],
    [
      "pc-memory",
      "Memory sticks",
      "Maker, part number, speed and size of each",
      "Get-CimInstance Win32_PhysicalMemory | Select-Object Manufacturer,PartNumber,Speed,@{n='GB';e={$_.Capacity/1GB}}",
    ],
    [
      "pc-graphics",
      "Graphics cards",
      "Name, driver version and driver date",
      "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,DriverDate",
    ],
  ]),
  ...list("This PC", "cmd", [
    ["pc-full", "Full system report", "Everything Windows says about this PC", "systeminfo"],
    [
      "pc-battery",
      "Battery report",
      "Writes battery-report.html in the folder the console is in",
      "powercfg /batteryreport /output battery-report.html",
    ],
  ]),
  ...list("Disk and folders", "powershell", [
    [
      "disk-drives",
      "Free space on every drive",
      "Used and free space of each drive",
      "Get-PSDrive -PSProvider FileSystem",
    ],
    [
      "disk-largest",
      "20 largest files here",
      "Looks through this folder and all folders in it",
      "Get-ChildItem -Recurse -File -ErrorAction SilentlyContinue | Sort-Object Length -Descending | Select-Object -First 20 @{n='MB';e={[math]::Round($_.Length/1MB,1)}},FullName",
    ],
    [
      "disk-folders",
      "Size of each folder here",
      "Largest first, in MB",
      "Get-ChildItem -Directory | ForEach-Object { [pscustomobject]@{ Folder = $_.Name; MB = [math]::Round((Get-ChildItem $_.FullName -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1MB, 1) } } | Sort-Object MB -Descending",
    ],
    [
      "disk-today",
      "Files changed today",
      "Every file here that was written today",
      "Get-ChildItem -Recurse -File -ErrorAction SilentlyContinue | Where-Object LastWriteTime -gt (Get-Date).Date | Select-Object LastWriteTime,FullName",
    ],
    [
      "disk-health",
      "Disk health",
      "Kind, size and health of each disk",
      "Get-PhysicalDisk | Select-Object FriendlyName,MediaType,HealthStatus,Size",
    ],
    [
      "disk-hash",
      "Checksum of a file",
      "SHA-256, to compare with the one a site publishes",
      "Get-FileHash <file> -Algorithm SHA256",
    ],
  ]),
  ...list("Disk and folders", "cmd", [
    ["disk-tree", "Folder tree", "Every folder and file here, as a tree", "tree /f"],
    [
      "disk-find",
      "Find words in files",
      "Searches the text and note files here",
      'findstr /s /i /n /c:"<words>" *.txt *.md *.log *.json',
    ],
  ]),
  ...list("Network", "cmd", [
    ["net-config", "Network settings", "Addresses, gateway and DNS of every card", "ipconfig /all"],
    ["net-ping", "Is the internet there?", "Four pings to 1.1.1.1", "ping -n 4 1.1.1.1"],
    ["net-wifi", "WiFi signal", "Network name, signal and speed", "netsh wlan show interfaces"],
    ["net-dns", "Look up a site", "The addresses behind a name", "nslookup <site>"],
    ["net-trace", "Way to a site", "Each step on the way, with its delay", "tracert <site>"],
    [
      "net-who",
      "Who uses a port",
      "The last number in each row is the program's id",
      "netstat -ano | findstr :<port>",
    ],
    [
      "net-flush",
      "Forget saved site addresses",
      "Clears the DNS cache; helps when a site moved",
      "ipconfig /flushdns",
    ],
  ]),
  ...list("Network", "powershell", [
    [
      "net-ports",
      "Open ports on this PC",
      "What listens, and which program it is",
      "Get-NetTCPConnection -State Listen | Sort-Object LocalPort | Select-Object LocalAddress,LocalPort,@{n='Program';e={(Get-Process -Id $_.OwningProcess).ProcessName}}",
    ],
    [
      "net-test",
      "Can this PC reach a site?",
      "Tries port 443 of the site",
      "Test-NetConnection <site> -Port 443",
    ],
  ]),
  ...list("Programs", "powershell", [
    [
      "app-memory",
      "Programs that use the most memory",
      "The first 15, in MB",
      "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 15 Name,Id,@{n='MB';e={[math]::Round($_.WorkingSet64/1MB)}}",
    ],
    [
      "app-cpu",
      "Programs that used the most processor time",
      "The first 15, in seconds since they started",
      "Get-Process | Sort-Object CPU -Descending | Select-Object -First 15 Name,Id,@{n='Seconds';e={[math]::Round($_.CPU)}}",
    ],
    [
      "app-startup",
      "What starts with Windows",
      "Programs in the start-up folders and the registry",
      "Get-CimInstance Win32_StartupCommand | Select-Object Name,Location,Command",
    ],
    [
      "app-services",
      "Services that run",
      "Every Windows service that is on now",
      "Get-Service | Where-Object Status -eq Running",
    ],
  ]),
  ...list("Programs", "cmd", [
    ["app-list", "Installed programs", "What winget sees on this PC", "winget list"],
    ["app-updates", "Programs with an update", "Lists them; installs nothing", "winget upgrade"],
    ["app-end", "End a program", "By its id, from the lists above", "taskkill /pid <number>"],
  ]),
  ...list("Windows care", "powershell", [
    [
      "win-errors",
      "Last Windows errors",
      "20 newest critical and error events",
      "Get-WinEvent -FilterHashtable @{LogName='System';Level=1,2} -MaxEvents 20 | Format-Table TimeCreated,ProviderName,Message -Wrap",
    ],
    [
      "win-updates",
      "Last Windows updates",
      "The 10 newest, with the day",
      "Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 10 HotFixID,Description,InstalledOn",
    ],
    [
      "win-defender",
      "Virus protection",
      "Is it on, and how old are its signatures",
      "Get-MpComputerStatus | Select-Object AntivirusEnabled,RealTimeProtectionEnabled,AntivirusSignatureLastUpdated,QuickScanEndTime",
    ],
    [
      "win-firewall",
      "Firewall",
      "On or off for each kind of network",
      "Get-NetFirewallProfile | Select-Object Name,Enabled",
    ],
    [
      "win-devices",
      "Devices with a problem",
      "Hardware Windows cannot use as it is",
      "Get-PnpDevice -PresentOnly | Where-Object Status -ne OK | Select-Object Status,Class,FriendlyName",
    ],
  ]),
  ...list("Git", "any", [
    ["git-status", "What changed", "Files that are new, changed or staged", "git status"],
    ["git-log", "Last 20 commits", "One line each", "git log --oneline -n 20"],
    ["git-diff", "How much changed", "Lines added and removed in each file", "git diff --stat"],
    ["git-branches", "Branches", "Here and on the server", "git branch -a"],
  ]),
  ...list("Code and models", "any", [
    ["dev-node", "Node.js version", "Which one the console finds", "node -v"],
    ["dev-npm", "Packages with an update", "Of the project the console is in", "npm outdated"],
    ["dev-python", "Python version", "Which one the console finds", "python --version"],
    ["dev-pip", "Python packages", "Installed ones, with their version", "pip list"],
    ["ai-models", "Models on this PC", "What Ollama holds, with the size", "ollama list"],
    ["ai-running", "Models that run now", "And where: graphics card or processor", "ollama ps"],
    ["ai-card", "NVIDIA card", "Use, memory, heat and driver", "nvidia-smi"],
  ]),
  ...list("Git Bash and WSL", "unix", [
    ["nix-disk", "Free space", "Of every mounted disk", "df -h"],
    ["nix-sizes", "Size of each item here", "Smallest first", "du -sh * | sort -h"],
    ["nix-list", "Everything in this folder", "Hidden files too", "ls -la"],
    ["nix-system", "System name and version", "The kernel this shell runs on", "uname -a"],
  ]),
];

export const READY_GROUPS: readonly string[] = [
  ...new Set(READY_COMMANDS.map((command) => command.group)),
];

/** The words a line still needs from the owner: `<site>` gives "site". Pure. */
export const blanksOf = (command: string): string[] => [
  ...new Set([...command.matchAll(/<([a-z][a-z ]{0,20})>/g)].map((match) => match[1]!)),
];

/** Would the console ask before it runs this? Pure. */
export const asksFirst = (command: string): boolean => classifyCommand(command) === "exec";

/** The line as the console takes it: a command it would read as a sentence gets the `!` that says it is one. Pure. */
export const consoleLine = (command: string): string =>
  classifyConsoleInput(command).kind === "ask" ? `!${command}` : command;

/** The shell of this PC a line runs in: the one in use when it fits, else the first of its family; or why none. Pure. */
export function shellFor(
  family: ShellFamily,
  shells: readonly TerminalShell[],
  current: string,
): { shell: string } | { missing: string } {
  const fits = SHELLS_OF[family];
  const here = (id: string) => shells.some((shell) => shell.id === id && shell.available);
  if (fits.includes(current) && here(current)) return { shell: current };
  const found = fits.find(here);
  return found ? { shell: found } : { missing: `${FAMILY_NAME[family]} is not on this PC` };
}

export type SavedCommand = {
  id: string;
  label: string;
  command: string;
  shell: string;
  at: number;
};

const NAMESPACE = "friday.terminal.v1";
const MAX_SAVED = 200;
type Kept = { saved: SavedCommand[] };

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** Rows as they may be kept: a name, a line, no secret; anything else is left out. */
function clean(value: unknown): SavedCommand[] {
  const rows = (value as Kept | null)?.saved;
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  return rows
    .flatMap((row: Partial<SavedCommand> | null, index) => {
      const command = text(row?.command, 2000);
      const id = text(row?.id, 60) || `saved-${index}`;
      if (!command || seen.has(id) || looksSensitive(command)) return [];
      seen.add(id);
      return [
        {
          id,
          label: text(row?.label, 80) || command.slice(0, 80),
          command,
          shell: text(row?.shell, 30),
          at: Number(row?.at) || 0,
        },
      ];
    })
    .slice(0, MAX_SAVED);
}

let saved: readonly SavedCommand[] = clean(readLocalState<Kept>(NAMESPACE));
const listeners = new Set<() => void>();
let next = 0;

const set = (rows: readonly SavedCommand[], write = true) => {
  saved = rows;
  if (write) writeState(NAMESPACE, { saved: rows });
  for (const listener of [...listeners]) listener();
};
restoreFromDisk<Kept>(NAMESPACE, (value) => set(clean(value), false));

export type SaveAnswer = { ok: true; id: string } | { ok: false; error: string };

/** The owner's own lines: one name each, newest first. */
export const savedCommands = {
  get: (): readonly SavedCommand[] => saved,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  /** Keeps a line under a name. With `id` it changes that one. */
  save(input: { label: string; command: string; shell: string; id?: string }): SaveAnswer {
    const command = text(input.command, 2000);
    const label = text(input.label, 80);
    if (!command) return { ok: false, error: "There is no command to save." };
    if (!label) return { ok: false, error: "Give it a name first." };
    if (looksSensitive(command))
      return { ok: false, error: "That line holds a key or a password, so it is not saved." };
    const taken = saved.find((row) => row.command === command && row.id !== input.id);
    if (taken) return { ok: false, error: `It is already saved as "${taken.label}".` };
    const old = saved.find((row) => row.id === input.id);
    if (!old && saved.length >= MAX_SAVED)
      return { ok: false, error: `${MAX_SAVED} commands are kept at most. Remove one first.` };
    const id = old?.id ?? `saved-${Date.now().toString(36)}-${(next += 1)}`;
    const row = { id, label, command, shell: input.shell, at: old?.at ?? Date.now() };
    set(old ? saved.map((one) => (one.id === id ? row : one)) : [row, ...saved]);
    return { ok: true, id };
  },
  remove(id: string): SavedCommand | null {
    const gone = saved.find((row) => row.id === id) ?? null;
    if (gone) set(saved.filter((row) => row.id !== id));
    return gone;
  },
  /** Puts a removed line back where it was in time. */
  putBack(row: SavedCommand): void {
    if (saved.some((one) => one.id === row.id || one.command === row.command)) return;
    set([...saved, row].sort((a, b) => b.at - a.at));
  },
};

/** For the combined backup: the saved lines, and how many of a file came back (a line that is here already is kept). */
export const savedTerminalCommands = (): Kept => ({ saved: [...saved] });
export function restoreTerminalCommands(value: unknown): number {
  const lines = new Set(saved.map((row) => row.command));
  const ids = new Set(saved.map((row) => row.id));
  const fresh = clean(value)
    .filter((row) => !lines.has(row.command) && !ids.has(row.id))
    .slice(0, MAX_SAVED - saved.length);
  if (fresh.length) set([...saved, ...fresh].sort((a, b) => b.at - a.at));
  return fresh.length;
}
