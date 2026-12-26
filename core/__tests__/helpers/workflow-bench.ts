/**
 * Runs a shipped workflow from its real file: the one run engine, the real preload, the approval gate of main.cjs and
 * the real toolkits on a throwaway FRIDAY folder. Faked are only what a test must not touch or what this machine may not
 * have: the internet, the connected services, the model, the Windows readings, and the kernel's work on files and media
 * (its file actions really move, copy and write inside the folder). Tasks and reminders live in the page's own stores, so
 * a test file that uses this needs the jsdom environment.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  answerWorkflowRun,
  privateStepValue,
  resetWorkflowRuns,
  runWorkflow,
  undoWorkflowRun,
  type RunTrigger,
  type StepCallOptions,
  type WorkflowRunHost,
  type WorkflowRunResult,
  type WorkflowStepResult,
} from "../../../src/lib/friday/brain/workflow-engine";
import type { ConnectorTool } from "../../../src/lib/friday/connectors";
import { invokeToolPack } from "../../../src/lib/friday/brain/tool-forge";
import {
  listWorkflowPacks,
  type WorkflowPackManifest,
} from "../../../src/lib/friday/brain/workflow-forge";
import { attachDeskServices } from "../../../src/lib/friday/desk-bridge";
import { openDesktop, type OwnerDesktop } from "./owner-desktop";
import { removeReleased } from "./released";

// Toolkits answer loose JSON.
export type Any = any;
type Args = Record<string, Any>;
export type Fake = (args: Args) => unknown;
export type Service = { id: string; name: string; actions: Record<string, Fake> };
export type RunOptions = {
  inputs?: Args;
  /** Answers by the id of the ask step; one that is not named gets a yes. `false` declines the question. */
  answers?: Record<string, Args | false>;
  /** The owner's answer to the list of changes. */
  yes?: boolean;
  preview?: boolean;
  trigger?: RunTrigger;
  prompt?: string;
};
export type Ran = WorkflowRunResult & {
  notices: { title: string; text: string; level: string }[];
  /** What a step answered, the owner's private ones too. */
  value: (id: string) => Any;
  step: (id: string) => WorkflowStepResult | undefined;
};

export type WorkflowBench = {
  home: string;
  desk: OwnerDesktop;
  /** `tools/x/kit#action` → what it answers instead of the real one; an Error is a failure. */
  fakes: Record<string, Fake>;
  services: Service[];
  /** Every call of a tool, newest last. */
  calls: { ref: string; args: Args }[];
  /** What the model says, by the words it was asked. Without one no model answers. */
  think: ((prompt: string, localOnly: boolean) => string) | null;
  /** The real toolkit, for the state before and after. */
  tool: (ref: string, args?: Args) => Promise<Any>;
  file: (name: string, content?: string | Buffer) => string;
  read: (name: string) => string;
  has: (name: string) => boolean;
  packs: () => Promise<WorkflowPackManifest[]>;
  run: (id: string, options?: RunOptions) => Promise<Ran>;
  undo: (runId: string) => Promise<WorkflowRunResult>;
  close: () => Promise<void>;
};

export function openWorkflowBench(): WorkflowBench {
  const home = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "friday-workflow-bench-")),
  );
  // The plugin host writes its log through main's telemetry, which this desk has no part of.
  (globalThis as Any).telemetry ??= { recordLog: () => undefined };
  const desk = openDesktop(home);
  desk.answer = () => 0;
  const page = window as unknown as { friday?: unknown };
  const before = page.friday;
  page.friday = desk.friday;
  localStorage.clear();
  const leaveDesk = attachDeskServices(desk.friday);

  const inside = (name: unknown) => {
    const full = path.resolve(home, String(name));
    if (path.relative(home, full).startsWith("..")) throw new Error("outside the folder");
    return full;
  };
  const put = (name: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(inside(name)), { recursive: true });
    fs.writeFileSync(inside(name), content);
    return name;
  };
  const free = (args: Args, to: unknown) => {
    if (fs.existsSync(inside(to)) && !args["overwrite"])
      throw new Error(`${String(to)} is already there`);
    fs.mkdirSync(path.dirname(inside(to)), { recursive: true });
    return inside(to);
  };
  const FILES = "tools/filesystem/files";
  /** The kernel's part of the toolkits, on the real files of the folder. */
  const kernel: Record<string, Fake> = {
    [`${FILES}#mkdir`]: (a) => {
      fs.mkdirSync(inside(a["path"]), { recursive: true });
      return { ok: true, path: a["path"] };
    },
    [`${FILES}#write`]: (a) => ({ ok: true, path: put(String(a["path"]), String(a["content"])) }),
    [`${FILES}#move`]: (a) => {
      fs.renameSync(inside(a["from"]), free(a, a["to"]));
      return { ok: true, from: a["from"], to: a["to"] };
    },
    [`${FILES}#copy`]: (a) => {
      fs.copyFileSync(inside(a["from"]), free(a, a["to"]));
      return { ok: true, from: a["from"], to: a["to"] };
    },
    "tools/documents/documents#make": (a) => {
      free(a, a["path"]);
      return { ok: true, path: put(String(a["path"]), JSON.stringify(a["spec"])) };
    },
  };

  /** Notes and the model's cards go through the kernel's memory and model. */
  const notes: { title: string; text: string }[] = [];
  Object.assign(kernel, {
    "tools/productivity/notes-memory#note_add": (a: Args) => {
      notes.push({ title: a["title"], text: a["text"] });
      return { ok: true, id: `note-${notes.length}`, answer: "Saved the note." };
    },
    "tools/productivity/notes-memory#recall": (a: Args) => {
      const words = String(a["query"]).toLowerCase().split(/\s+/);
      const found = notes.filter((note) =>
        words.some((word) => `${note.title} ${note.text}`.toLowerCase().includes(word)),
      );
      return {
        ok: true,
        count: found.length,
        items: found,
        answer: found.map((note) => note.text).join("\n"),
      };
    },
    "tools/knowledge/study-cards#make_from_text": (a: Args) => {
      const cards = String(a["text"])
        .split(/\.\s*/)
        .map((line) => / is (?:the )?/.exec(line) && line.split(/ is (?:the )?/))
        .filter((pair): pair is string[] => Boolean(pair))
        .map(([front, back]) => ({ front, back }));
      return { ok: true, cards, answer: cards.map((card) => card.front).join("\n") };
    },
  } satisfies Record<string, Fake>);

  const bench: WorkflowBench = {
    home,
    desk,
    fakes: {},
    services: [],
    calls: [],
    think: null,
    tool: async (ref, args = {}) => {
      const answer = await call(ref, args);
      if (!answer.ok) throw new Error(answer.error);
      return answer.value;
    },
    file: (name, content = "x") => put(name, content),
    read: (name) => fs.readFileSync(inside(name), "utf8"),
    has: (name) => fs.existsSync(inside(name)),
    packs: listWorkflowPacks,
    run,
    undo: (runId) => undoWorkflowRun(runId, { host: host([]) }),
    close: async () => {
      resetWorkflowRuns();
      leaveDesk();
      await desk.close();
      page.friday = before;
      await removeReleased(home);
    },
  };

  async function call(ref: string, args: Args, options?: StepCallOptions): Promise<Any> {
    const [id = "", action = ""] = ref.split("#");
    const fake = bench.fakes[ref] ?? kernel[ref];
    if (fake) {
      try {
        const value = (await fake(args)) as Any;
        if (value instanceof Error) return { ok: false, error: value.message };
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error: String((error as Error).message) };
      }
    }
    return id.startsWith("plugins/")
      ? invokeToolPack(ref, args, options as never)
      : invokeToolPack(id, { action, ...args }, options as never);
  }

  const host = (notices: Ran["notices"]): WorkflowRunHost => ({
    notify: ({ title, text, level }) => void notices.push({ title, text, level }),
    halted: () => false,
    sleep: async () => undefined,
    think: async ({ prompt, localOnly }) => {
      if (!bench.think) throw new Error("no model");
      return bench.think(prompt, localOnly);
    },
    invokeTool: async (id, input, options) => {
      const { action, prompt: _prompt, ...args } = (input ?? {}) as Args;
      const ref = id.includes("#") ? id : `${id}#${action}`;
      bench.calls.push({ ref, args });
      return call(ref, args, options);
    },
    listConnectors: async () =>
      ["google-calendar", "google-gmail", "outlook", "github"].map((id) => ({
        id,
        name: bench.services.find((row) => row.id === id)?.name ?? id,
        connected: bench.services.some((row) => row.id === id),
      })),
    connectorTools: () =>
      bench.services.flatMap((row) =>
        Object.keys(row.actions).map(
          (action) =>
            ({
              connectorId: row.id,
              connectorName: row.name,
              action: { id: action, label: action, risk: "safe", inputs: [] },
            }) as unknown as ConnectorTool,
        ),
      ),
    invokeConnector: async (tool, params) => {
      const row = bench.services.find((item) => item.id === tool.connectorId)!;
      const data = row.actions[tool.action.id]!(params ?? {});
      return data instanceof Error ? { ok: false, error: data.message } : { ok: true, data };
    },
  });

  async function run(id: string, options: RunOptions = {}): Promise<Ran> {
    const notices: Ran["notices"] = [];
    desk.dialogs.length = 0;
    bench.calls.length = 0;
    desk.answer = () => (options.yes === false ? 1 : 0);
    const with_ = host(notices);
    let result = await runWorkflow(id, {
      dryRun: options.preview === true,
      allowDisabled: true,
      host: with_,
      ...(options.preview ? {} : { trigger: options.trigger ?? { kind: "page" } }),
      ...(options.inputs ? { inputs: options.inputs } : {}),
      ...(options.prompt ? { prompt: options.prompt } : {}),
    });
    for (let turn = 0; turn < 12 && result.waitingFor?.kind === "ask"; turn += 1) {
      const said = options.answers?.[result.waitingFor.step];
      result = await answerWorkflowRun(
        result.runId,
        said === false ? { declined: true } : (said ?? { answer: true }),
        { host: with_ },
      );
      if (result.state === "waiting" && result.error) break;
    }
    const step = (stepId: string) =>
      result.steps.filter((row) => row.id === stepId || row.key === stepId).at(-1);
    return {
      ...result,
      notices,
      step,
      value: (stepId) => {
        const found = step(stepId);
        return found?.private ? privateStepValue(result.runId, found.key) : found?.value;
      },
    };
  }
  return bench;
}
