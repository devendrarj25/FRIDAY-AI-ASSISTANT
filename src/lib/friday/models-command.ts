/**
 * Ask FRIDAY about her own models and providers, in plain words.
 *
 * "Which models are installed?", "which providers are connected?", "any model
 * cooling down?", "how many tokens have I used?", "what is the router doing?"
 * and "download qwen2.5 1.5b" are answered from the same stores the Models page
 * reads, with no model call, so the answer is the page's answer and never a
 * guess. Anything that is not clearly one of these questions returns null and
 * goes on to the normal brain.
 */
import {
  apiIdFor,
  modelCatalog,
  modelById,
  providerById,
  routingTasks,
  type ModelSpec,
  type RoutingTask,
} from "./model-catalog";
import { buildFleetSnapshot, answerFleetQuestion } from "./brain/fleet-snapshot";
import { refreshRuntime, runtimeSnapshot } from "./capability-runtime";
import type { GovernorStatusWithRunners } from "./runner-status";
import { preferences } from "./preferences";
import { runnerChoices, runnerName, runnersLine } from "./runners-view";
import { pickRunner, refreshRunners, runnersSnapshot } from "./use-runners";
import { formatTokens, modelLive, modelLiveState, type ModelLiveState } from "./model-live";
import { modelRegistry, type RegistryState } from "./model-registry";
import { models as modelsStore, formatGb, isJobActive, type ModelsState } from "./models-engine";
import { canonicalCommand, isDirectAsk } from "./installer-answers";
import { cachedGpuState, readGpuState } from "./brain/pc-awareness";
import type { GpuState } from "./gpu-state";
import { actionMode, autonomyAllows } from "./brain/action-risk";
import type {
  EngineResult,
  GovernorEvictResult,
  GovernorRelieveResult,
  RunnersState,
} from "./desktop";

export type ModelsView = {
  models: ModelsState;
  registry: RegistryState;
  live: ModelLiveState;
  now: number;
  /** Runner status from the shared capability store, when the desktop reported one. */
  runners?: GovernorStatusWithRunners | null;
  /** The GPU manager's last state (gpu:state), so the fleet can say whether she computes on the GPU and why not. */
  gpu?: Pick<GpuState, "headline" | "compute" | "fallback"> | null;
  /** Which runner serves the models here (`runners:state`), when the desktop reported it. */
  chain?: RunnersState | null;
};

const list = (items: string[], max = 8) =>
  items.length <= max
    ? items.join(", ")
    : `${items.slice(0, max).join(", ")} and ${items.length - max} more`;

function installedLine(view: ModelsView): string {
  // The models of FRIDAY's plan and his own are not all in the catalogue; they are installed all the same.
  const local = [...modelCatalog, ...(view.models.ownSpecs ?? [])].filter(
    (m) => m.kind === "local" && view.models.installed[m.id],
  );
  const imported = view.models.imported.filter((m) => m.state === "ready").map((m) => m.name);
  const downloading = view.models.jobs.filter((j) => isJobActive(j.phase));
  const parts: string[] = [];
  if (local.length) {
    parts.push(
      `${local.length} local model(s) installed: ${list(local.map((m) => `${m.name} (${formatGb(m.sizeGb)})`))}.`,
    );
  } else {
    parts.push(
      view.models.lastScanAt
        ? "No local model is installed yet."
        : "I have not scanned this PC for local models yet, so I cannot say what is installed.",
    );
  }
  if (imported.length) parts.push(`Your own models, ready: ${list(imported)}.`);
  if (downloading.length) {
    parts.push(
      `Downloading now: ${list(downloading.map((j) => `${j.label ?? j.modelId} ${Math.round(j.progress)}%`))}.`,
    );
  }
  return parts.join(" ");
}

function providersLine(view: ModelsView): string {
  const rows = Object.values(view.models.providerState);
  const cloud = rows.filter((p) => providerById.get(p.id)?.kind === "cloud" && p.apiKey);
  const local = rows.filter((p) => providerById.get(p.id)?.kind === "local" && p.online);
  const name = (id: string) => providerById.get(id as never)?.name ?? id;
  const cloudText = cloud.length
    ? `Cloud connected: ${list(cloud.map((p) => `${name(p.id)} (${p.models} model(s)${p.error ? `, ${p.error}` : ""})`))}.`
    : "No cloud provider has a key yet.";
  const localText = local.length
    ? `Local engines answering: ${list(local.map((p) => `${name(p.id)} (${p.models})`))}.`
    : "No local engine is answering.";
  return `${cloudText} ${localText}`;
}

function healthLine(view: ModelsView): string {
  const rows = Object.values(view.live.byId)
    .map((row) => ({ row, state: modelLiveState(row, view.now) }))
    .filter(({ state }) =>
      ["Quarantined", "Rate limited", "Cooling down", "Recovering"].includes(state.state),
    );
  if (!rows.length) return "No model is cooling down or quarantined right now.";
  const label = (id: string) => view.registry.models.find((m) => m.id === id)?.label ?? id;
  return rows
    .map(
      ({ row, state }) => `${label(row.modelId)}: ${state.state.toLowerCase()} — ${state.detail}`,
    )
    .join(" ");
}

function tokensLine(view: ModelsView): string {
  const { totals } = view.live;
  if (!totals.requests) return "No model has answered since I started counting.";
  const top = Object.values(view.live.byId)
    .sort((a, b) => b.promptTokens + b.completionTokens - (a.promptTokens + a.completionTokens))
    .slice(0, 3)
    .map((row) => {
      const label = view.registry.models.find((m) => m.id === row.modelId)?.label ?? row.modelId;
      return `${label} ≈${formatTokens(row.promptTokens + row.completionTokens)}`;
    });
  return `${totals.requests} request(s), about ${formatTokens(totals.tokens)} tokens in total and ${formatTokens(totals.todayTokens)} today (counted from text length, not billed figures). Most used: ${list(top)}.`;
}

function routerLine(view: ModelsView): string {
  const { registry, live } = view;
  const last = live.decisions[live.decisions.length - 1];
  const lastLabel = last
    ? (registry.models.find((m) => m.id === last.modelId)?.label ?? last.modelId)
    : null;
  return [
    `Router mode ${registry.routeMode}, cost policy ${registry.policy}, quality ${registry.qualityTarget}, strategy ${registry.strategy}.`,
    registry.selected.length
      ? `You picked ${registry.selected.length} model(s) for chat.`
      : "No model is pinned, so I choose.",
    lastLabel ? `Last tried: ${lastLabel} (${last!.outcome}).` : "I have not routed a request yet.",
    registry.hint,
  ]
    .filter(Boolean)
    .join(" ");
}

function freeLine(view: ModelsView): string {
  const free = view.registry.models.filter((m) => m.type === "cloud" && m.access === "free");
  const paid = view.registry.models.filter((m) => m.type === "cloud" && m.access === "paid");
  const unknown = view.registry.models.filter((m) => m.type === "cloud" && m.access === "unknown");
  return `Cloud models I can see: ${free.length} free, ${paid.length} paid, ${unknown.length} unknown cost. Local models are always free.`;
}

const HAS = (re: RegExp, text: string) => re.test(text);

/** The answer for a question about models or providers, or null when it is not one. */
export function answerModelsQuestion(text: string, view: ModelsView): string | null {
  const t = text.toLowerCase().trim();
  if (t.length < 6 || t.length > 220) return null;
  // Only a clear, short, direct question gets the fixed inventory; "mere kahne ki kya jarurat hai ... sirf ek model ke
  // bharose chalogi kya tum" mentions "model" but is a whole thought for the chat model.
  if (!isDirectAsk(t)) return null;
  if (view.chain && asksForRunner(t)) return runnersLine(view.chain);
  const fleet = answerFleetQuestion(
    t,
    buildFleetSnapshot({
      registry: view.registry,
      system: view.models.system,
      live: view.live,
      runners: view.runners ?? null,
      gpu: view.gpu ?? null,
      now: view.now,
    }),
  );
  if (fleet) return fleet;
  const about = HAS(/\b(models?|providers?|router|routing|tokens?|cooldown|quarantin\w*)\b/, t);
  if (!about) return null;
  const asks = HAS(
    /\b(which|what|kaun\s*s[ei]|kon\s*s[ei]|kya|kitn\w*|how\s+many|show|list|dikha\w*|batao|bata\w*|status|any|koi|is|are)\b/,
    t,
  );
  if (!asks) return null;

  if (HAS(/\b(cooldown|cooling|quarantin\w*|rate.?limit\w*|blocked|recovering)\b/, t)) {
    return healthLine(view);
  }
  if (
    HAS(/\btokens?\b/, t) &&
    HAS(/\b(used|usage|spent|consumed|so far|today|aaj|kharch\w*)\b/, t)
  ) {
    return tokensLine(view);
  }
  if (
    HAS(/\b(router|routing)\b/, t) ||
    HAS(/\bwhich model (are you|is being|did you) us\w*\b/, t)
  ) {
    return routerLine(view);
  }
  if (HAS(/\b(free|paid|cost|price|sasta|muft)\b/, t) && HAS(/\bmodels?\b/, t))
    return freeLine(view);
  if (HAS(/\bproviders?\b/, t)) return providersLine(view);
  if (HAS(/\b(installed|downloaded|download\s*hue|install\s*hue|have|hain|hai|available)\b/, t)) {
    return `${installedLine(view)} ${providersLine(view)}`;
  }
  return null;
}

/** "Which runner is main?", "main runner kaunsa hai", "llama.cpp chal raha hai kya", "is llama.cpp running". */
function asksForRunner(t: string): boolean {
  const asks = HAS(/\b(which|what|is|kya|kaun\s*s[aei]|kon\s*s[aei]|batao|bata\w*|status)\b/, t);
  if (!asks) return false;
  if (HAS(/\b(main|default|first|pehl[ae])\b/, t) && HAS(/\brunners?\b/, t)) return true;
  return (
    HAS(/\bllama[\s.-]*cpp\b/, t) &&
    HAS(/\b(running|runs?|chal\w*|chalu|on|ready|installed|version|status)\b/, t)
  );
}

/** A catalog model the words name exactly, or null (never a guess between two). */
export function modelNamed(text: string): ModelSpec | null {
  return catalogModelNamed(text, true);
}

function catalogModelNamed(text: string, localOnly: boolean): ModelSpec | null {
  const t = ` ${text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.:]+/gu, " ")
    .trim()} `;
  const hits = modelCatalog.filter((m) => {
    if (localOnly && m.kind !== "local") return false;
    const forms = [m.name, m.id].map(
      (n) =>
        ` ${n
          .toLowerCase()
          .replace(/[^\p{L}\p{N}.:]+/gu, " ")
          .trim()} `,
    );
    return forms.some((f) => f.trim().length >= 4 && t.includes(f));
  });
  if (hits.length === 0) return null;
  const longest = Math.max(...hits.map((m) => m.name.length));
  const best = hits.filter((m) => m.name.length === longest);
  return best.length === 1 ? best[0]! : null;
}

function currentView(): ModelsView {
  return {
    models: modelsStore.getSnapshot(),
    registry: modelRegistry.getSnapshot(),
    live: modelLive.getSnapshot(),
    now: Date.now(),
    runners: runtimeSnapshot().status as GovernorStatusWithRunners | null,
    gpu: cachedGpuState(),
    chain: runnersSnapshot().state,
  };
}

/** What the words call each routing job, English and Hinglish. */
const TASK_WORDS: Array<[RegExp, RoutingTask]> = [
  [/\b(coding|code|coder|programming)\b/, "coding"],
  [/\b(reasoning|thinking)\b/, "reasoning"],
  [/\b(vision|images?)\b/, "vision"],
  [/\b(research)\b/, "research"],
  [/\b(fast|quick)\b/, "fast"],
  [/\b(chat|general|brain|everyday)\b/, "brain"],
];

/** "use qwen for coding", "coding ke liye qwen use karo", "clear the coding model". Null when it is not one. */
export function parseRolePreference(
  text: string,
): { task: RoutingTask; model: ModelSpec | null } | { clear: RoutingTask } | null {
  const t = text.toLowerCase().trim();
  if (t.length > 160) return null;
  const taskIn = (chunk: string) => TASK_WORDS.find(([re]) => re.test(chunk))?.[1] ?? null;
  const clear =
    /^(?:clear|reset|remove|hata\w*)\s+(?:the\s+)?(.+?)(?:\s+(?:model|preference|choice))?$/.exec(
      t,
    );
  if (clear) {
    const task = taskIn(clear[1]!);
    return task ? { clear: task } : null;
  }
  const en =
    /^(?:please\s+)?(?:use|prefer|set|pin|make)\s+(.+?)\s+(?:for|as the)\s+(.+?)(?:\s+(?:model|tasks?|work|jobs?))?$/.exec(
      t,
    );
  const hi =
    /^(.+?)\s+(?:ke\s+li[yae]e?|k\s+liye)\s+(.+?)\s+(?:use\s+karo|rakho|lagao|set\s+karo|chuno)$/.exec(
      t,
    );
  const forward = en ? { model: en[1]!, job: en[2]! } : hi ? { model: hi[2]!, job: hi[1]! } : null;
  if (!forward) return null;
  const task = taskIn(forward.job);
  if (!task) return null;
  const model = catalogModelNamed(forward.model, false);
  return model ? { task, model } : null;
}

/** Store the owner's pick for a job in the one Task routing store, and say exactly what it does and does not do. */
function setRolePreference(parsed: NonNullable<ReturnType<typeof parseRolePreference>>): string {
  const label = (task: RoutingTask) => routingTasks.find((t) => t.key === task)?.label ?? task;
  if ("clear" in parsed) {
    modelsStore.assign(parsed.clear, null);
    return `${label(parsed.clear)} has no preferred model now. I choose again.`;
  }
  const model = parsed.model!;
  modelsStore.assign(parsed.task, model.id);
  const limit =
    model.kind === "local"
      ? "It runs on this PC."
      : "It is used only while it is free and your privacy rules allow it; I never spend money on a preference.";
  return `${label(parsed.task)} will prefer ${modelById.get(model.id)?.name ?? model.name} from now on. ${limit} I still skip it if it is down or cooling down.`;
}

/** Brain entry point. Questions are answered; "download/install <model>" starts the same job the button does. */
export function handleModelsCommand(text: string): string | null {
  // "models scan karo", "qwen 2b download karo": the Hinglish and Devanagari forms read as their English twins.
  const message = canonicalCommand(text.trim());
  const lower = message.toLowerCase();
  if (/^(refresh|rescan|scan)\s+(the\s+)?(models?|providers?)\b/.test(lower)) {
    void modelsStore.scan();
    void modelRegistry.refresh(true);
    void modelLive.refresh();
    return "Scanning this PC and every connected provider for models now. The Models page updates as results arrive.";
  }
  const preference = parseRolePreference(message);
  if (preference) return setRolePreference(preference);
  const install = /^(download|install|pull)\s+(the\s+)?(.+?)(\s+model)?$/.exec(lower);
  if (install) {
    const spec = modelNamed(install[3]!);
    if (!spec) return null;
    const view = currentView();
    if (view.models.installed[spec.id]) return `${spec.name} is already installed.`;
    modelsStore.install(spec.id);
    return `Downloading ${spec.name} (${formatGb(spec.sizeGb)}). It installs and verifies itself; progress is in the Models page.`;
  }
  // Ask the live stores for fresh data first so the next answer is current.
  const answer = answerModelsQuestion(message, currentView());
  if (answer) {
    void modelLive.refresh();
    void refreshRuntime();
  }
  return answer;
}

/* ------------------------------------------------------------ runtime control */

/**
 * "Unload qwen", "qwen unload karo", "GPU free karo", "VRAM खाली करो", "llama.cpp band karo", "start llama server",
 * "load qwen3:8b", "GPU use karo": the lifecycle commands the Models page has as buttons, from chat and voice in
 * English, Hinglish and Devanagari. Parsing only; `runRuntimeRequest` acts, behind `runtimeDecision`.
 */
export type RuntimeRequest =
  | { kind: "unload"; model: string }
  | { kind: "relieve"; gpuOnly: boolean }
  | { kind: "load"; model: string }
  | { kind: "engine"; op: "start" | "stop" | "restart"; engine: string; name: string }
  /** Which runner is asked first for every model, and which one takes one model. */
  | { kind: "first-runner"; engine: "llamacpp" | "ollama"; name: string }
  | { kind: "model-runner"; model: string; engine: "llamacpp" | "ollama"; name: string }
  | { kind: "compute"; compute: "gpu" | "cpu" | "auto" };

/** The local engines FRIDAY can start and stop (electron/models.cjs ENGINE_CONTROL ids), by the names people use. */
const ENGINE_ALIASES: Array<[RegExp, string, string]> = [
  [/^(?:the\s+)?ollama(?:\s+(?:server|engine|service))?$/i, "ollama", "Ollama"],
  [/^(?:the\s+)?lm\s*studio(?:\s+(?:server|engine))?$/i, "lmstudio", "LM Studio"],
  [
    /^(?:the\s+)?(?:llama[\s.-]*cpp|llama[\s-]*server|llama\s+engine)(?:\s+(?:server|engine))?$/i,
    "llamacpp",
    "llama.cpp",
  ],
  [/^(?:the\s+)?vllm(?:\s+(?:server|engine))?$/i, "vllm", "vLLM"],
  [/^(?:the\s+)?local\s*ai(?:\s+(?:server|engine))?$/i, "localai", "LocalAI"],
  [/^(?:the\s+)?jan(?:\s+(?:server|engine|app))?$/i, "jan", "Jan"],
  [/^(?:the\s+)?kobold(?:\s*cpp)?(?:\s+(?:server|engine))?$/i, "koboldcpp", "KoboldCpp"],
  [/^(?:the\s+)?onnx(?:\s*runtime)?(?:\s+(?:runner|server|engine))$/i, "onnx", "ONNX runner"],
  [
    /^(?:the\s+)?(?:transformers|hugging\s*face\s+runner|hf\s+runner)(?:\s+(?:server|engine))?$/i,
    "transformers",
    "Hugging Face runner",
  ],
];

/** The engine a name means, or null ("docker" is a tool service, not a model engine). */
export function engineNamed(text: string): { id: string; name: string } | null {
  const t = String(text ?? "").trim();
  for (const [re, id, name] of ENGINE_ALIASES) if (re.test(t)) return { id, name };
  return null;
}

const MEMORY_NOUN = String.raw`(?:the\s+|my\s+)?(?:gpu|vram|video\s+memory|graphics\s+memory|memory|ram|जीपीयू|वीरैम|मेमोरी|रैम)`;
const RELIEVE: RegExp[] = [
  new RegExp(
    String.raw`^(?:free|clear|release|empty)\s+(?:up\s+)?${MEMORY_NOUN}(?:\s+(?:memory|now))?$`,
    "iu",
  ),
  new RegExp(
    String.raw`^${MEMORY_NOUN}\s+(?:free|khali|khaali|clear|saaf|खाली|फ्री|साफ)(?:\s+(?:kar|karo|kar\s*do|kardo|kijiye|करो|कर\s*दो|कीजिए))?$`,
    "iu",
  ),
  /^unload\s+(?:all|every(?:thing)?|sab|sabhi|saare|सब|सभी)(?:\s+(?:the\s+)?models?|\s+मॉडल)?(?:\s+(?:from\s+)?(?:the\s+)?(?:gpu|vram|memory))?$/iu,
  /^unload\s+(?:all|sab|sabhi)\s+(?:models?\s+)?(?:idle|unused)(?:\s+models?)?$/iu,
];
const GPU_ONLY = /gpu|vram|video|graphics|जीपीयू|वीरैम/iu;

/** The runtime command this line is, or null. Questions ("are you using the GPU?") are never commands. */
export function parseRuntimeRequest(text: string): RuntimeRequest | null {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 160 || /\?\s*$/.test(raw)) return null;
  const t = canonicalCommand(raw)
    .replace(/[.!।]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  for (const re of RELIEVE) if (re.test(t)) return { kind: "relieve", gpuOnly: GPU_ONLY.test(t) };
  // "use the GPU", "GPU use karo", "switch to GPU", "जीपीयू इस्तेमाल करो": the compute setting, never a question.
  const compute =
    /^(?:use|switch\s+to|run\s+on|compute\s+on)\s+(?:the\s+)?(gpu|cpu)$/i.exec(t) ??
    /^(gpu|cpu)\s+(?:use|istemal|istemaal|par\s+chalao|pe\s+chalao|pr\s+chalao)\s+(?:karo|kar\s*do|kardo|kijiye)$/i.exec(
      t,
    ) ??
    /^(जीपीयू|सीपीयू)\s+(?:इस्तेमाल|यूज़|यूज|उपयोग)\s+(?:करो|कर\s*दो|कीजिए)$/u.exec(t);
  if (compute) {
    const word = compute[1]!.toLowerCase();
    return { kind: "compute", compute: word === "cpu" || word === "सीपीयू" ? "cpu" : "gpu" };
  }
  // "qwen ko GPU se hatao", "unload qwen from the gpu".
  const fromGpu =
    /^(.+?)\s+(?:ko\s+)?(?:gpu|vram|memory|ram)\s+se\s+(?:hatao|hata\s*do|nikalo|nikaal\s*do|unload\s+karo|utaro)$/i.exec(
      t,
    ) ??
    /^(?:unload|offload|remove|evict)\s+(.+?)\s+from\s+(?:the\s+)?(?:gpu|vram|memory|ram)$/i.exec(
      t,
    );
  if (fromGpu) {
    // "sab models ko GPU se hatao": every idle model, not one named "sab models".
    if (ALL_WORD.test(fromGpu[1]!)) return { kind: "relieve", gpuOnly: true };
    const model = cleanModel(fromGpu[1]!);
    return looksLikeModel(model) ? { kind: "unload", model } : null;
  }
  // "offload this to the cloud", "unload karo", "unload it" are not a model: only a name that reads as one counts.
  const unload = /^(?:unload|offload|evict)\s+(?:the\s+)?(.+?)(\s+(?:model|मॉडल))?$/iu.exec(t);
  if (unload) {
    const model = cleanModel(unload[1]!);
    return model && (unload[2] || looksLikeModel(model)) ? { kind: "unload", model } : null;
  }
  // "load X" is a model only when it reads as one (a tag, a catalog model, or "... model"): "load my last chat" is not.
  const load =
    /^(?:load|warm\s*up|preload|pre-?warm)\s+(?:the\s+)?(.+?)(\s+(?:model|मॉडल))?$/iu.exec(t);
  if (load) {
    const model = cleanModel(load[1]!);
    if (model && (load[2] || /^[\w.-]+:[\w.-]+$/.test(model) || modelNamed(model)))
      return { kind: "load", model };
  }
  const chosen = parseRunnerChoice(t);
  if (chosen) return chosen;
  const engine = /^(start|stop|restart)\s+(?:the\s+)?(.+)$/i.exec(t);
  if (engine) {
    const named = engineNamed(engine[2]!);
    if (named)
      return {
        kind: "engine",
        op: engine[1]!.toLowerCase() as "start" | "stop" | "restart",
        engine: named.id,
        name: named.name,
      };
  }
  return null;
}

/** The runners a model can be moved between: the two that read the same files. */
function chainRunner(text: string): { engine: "llamacpp" | "ollama"; name: string } | null {
  const named = engineNamed(text);
  return named?.id === "llamacpp" || named?.id === "ollama"
    ? { engine: named.id, name: named.name }
    : null;
}

const DO = String.raw`(?:karo|kar\s*do|kardo|banao|bana\s*do|rakho|kijiye)`;

/** "llama.cpp ko main runner banao", "use ollama first"; "qwen ko ollama par chalao", "run qwen3:8b on llama.cpp". */
function parseRunnerChoice(t: string): RuntimeRequest | null {
  const first =
    /^(?:use|try|make|set)\s+(.+?)\s+(?:first|(?:as\s+|to\s+)?(?:the\s+|my\s+)?(?:main|default)(?:\s+runner)?)$/i.exec(
      t,
    ) ??
    new RegExp(
      String.raw`^(.+?)\s+(?:ko\s+)?(?:main|default|first|pehl[ae])(?:\s+runner)?(?:\s+(?:use|on))?\s+${DO}$`,
      "i",
    ).exec(t);
  const main = first && chainRunner(first[1]!);
  if (main) return { kind: "first-runner", ...main };
  const move =
    /^(?:run|serve|move)\s+(.+?)\s+(?:on|in|with|to)\s+(.+)$/i.exec(t) ??
    /^(.+?)\s+(?:ko\s+)?(\S+(?:\s+(?:cpp|server))?)\s+(?:par|pe|pr|me|mein|se)\s+(?:chalao|chala\s*do|run\s+karo|rakho)$/i.exec(
      t,
    );
  const to = move && chainRunner(move[2]!);
  if (!move || !to) return null;
  const model = cleanModel(move[1]!.replace(/\s+ko$/i, ""));
  return looksLikeModel(model) ? { kind: "model-runner", model, ...to } : null;
}

const ALL_WORD = /^(?:all|every(?:thing)?|sab|sabhi|saare|सब|सभी)(?:\s|$)/iu;
/** Words that are never a model's name ("unload it", "unload karo", "offload this"). */
const NOT_A_MODEL =
  /^(?:it|this|that|these|those|them|me|karo|kar|do|please|now|abhi|ise|isko|use|usko|ye|yeh|wo|woh|इसे|उसे)$/iu;

/**
 * Whether a name reads as a model: an engine tag ("qwen3:8b"), a catalog model, a model loaded now, or one short name
 * of letters and digits ("qwen", "llama3.2"). A phrase ("this to the cloud") never does.
 */
function looksLikeModel(name: string): boolean {
  if (!name || NOT_A_MODEL.test(name)) return false;
  if (/^[\w./-]+:[\w.-]+$/.test(name) || modelNamed(name)) return true;
  if (residentNamed(runtimeSnapshot().status as GovernorStatusWithRunners | null, name))
    return true;
  return /^(?=.*\p{L})[\p{L}\p{N}._-]{2,60}$/u.test(name);
}

function cleanModel(text: string): string {
  return String(text ?? "")
    .replace(/^(?:the|my|ye|yeh|wo|woh)\s+/i, "")
    .replace(/\s+(?:model|मॉडल)$/iu, "")
    .trim()
    .slice(0, 120);
}

/** What the autonomy dial says about a runtime command: run now, ask first, or refuse (Stop everything). */
export function runtimeDecision(_req: RuntimeRequest): "run" | "approve" | "block" {
  // Every runtime action is reversible (a model loads again, an engine starts again); none is destructive.
  return autonomyAllows("reversible", actionMode());
}

/** The approval-card label for a runtime command. */
export function runtimeLabel(req: RuntimeRequest): string {
  switch (req.kind) {
    case "unload":
      return `unload ${req.model} from memory`;
    case "relieve":
      return req.gpuOnly ? "free video memory (idle models)" : "free memory (idle models)";
    case "load":
      return `load ${req.model}`;
    case "engine":
      return `${req.op} ${req.name}`;
    case "first-runner":
      return `use ${req.name} first for the models on this PC`;
    case "model-runner":
      return `run ${req.model} on ${req.name}`;
    case "compute":
      return `set Compute to ${req.compute.toUpperCase()}`;
  }
}

/**
 * True for a command that only frees the PC (unload one model, stop an engine): Stop everything halts starts and
 * loads, never a release, so these still run (behind the dial) while halted. Free memory goes through the governor,
 * which refuses while halted on its own.
 */
export function runtimeFreesOnly(req: RuntimeRequest): boolean {
  return req.kind === "unload" || (req.kind === "engine" && req.op === "stop");
}

export const RUNTIME_HALTED =
  "Stop everything is on, so I am not starting, loading or changing anything. Resume FRIDAY first.";

type RuntimeBridge = {
  governorStatus?: () => Promise<unknown>;
  governorEvict?: (id: string, runner?: string) => Promise<GovernorEvictResult>;
  governorRelieve?: (options?: { gpuOnly?: boolean }) => Promise<GovernorRelieveResult>;
  prewarmModel?: (payload: {
    trigger?: string;
    ids?: string[];
  }) => Promise<{ status: string; reason?: string }>;
  startModelEngine?: (id: string, selectedModel?: string) => Promise<EngineResult>;
  stopModelEngine?: (id: string) => Promise<EngineResult>;
  gpuSetMode?: (change: {
    compute?: string;
  }) => Promise<{ ok: boolean; mode?: { compute?: string } }>;
};

let bridgeOverride: RuntimeBridge | null = null;
/** Tests inject a fake desktop bridge; null restores window.friday. */
export function setRuntimeBridgeForTests(bridge: RuntimeBridge | null): void {
  bridgeOverride = bridge;
}
const runtimeBridge = (): RuntimeBridge | null =>
  bridgeOverride ??
  (typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: RuntimeBridge }).friday ?? null));

/** The prewarm's skip reasons (electron/model-prewarm.cjs), in plain words. */
const LOAD_SKIP: Record<string, string> = {
  "no-local-model": "it is not a model on this PC I can load ahead",
  tier: "this PC's performance tier does not warm models ahead",
  disabled: "warming ahead is switched off",
  busy: "the PC is busy right now",
  recent: "it was warmed a moment ago",
  error: "the warm-up hit an error",
};

const NO_DESKTOP = "I can only manage models and engines from the desktop app.";
const gb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);

/** The loaded model a name means: exact id first, then the first id that contains every word of the name. */
function residentNamed(
  status: GovernorStatusWithRunners | null,
  name: string,
): { id: string; runner: string } | null {
  const rows = (status?.runners?.runners ?? []).flatMap((r) =>
    (r.resident ?? []).filter((m) => m.state === "ready").map((m) => ({ id: m.id, runner: r.id })),
  );
  const want = name.toLowerCase().replace(/\s+/g, " ").trim();
  const exact = rows.find((r) => r.id.toLowerCase() === want);
  if (exact) return exact;
  const words = want.split(/[\s:]+/).filter(Boolean);
  return (
    rows.find((r) => {
      const id = r.id.toLowerCase().replace(/[-_]/g, " ");
      return words.every((w) => id.includes(w));
    }) ?? null
  );
}

/**
 * Act on a runtime command the dial already allowed (or the owner approved), and say what really happened, read
 * back from the runner manager and the governor afterwards. Never throws.
 */
export async function runRuntimeRequest(req: RuntimeRequest): Promise<string> {
  const api = runtimeBridge();
  if (!api) return NO_DESKTOP;
  try {
    switch (req.kind) {
      case "relieve": {
        if (!api.governorRelieve) return NO_DESKTOP;
        const out = await api.governorRelieve({ gpuOnly: req.gpuOnly });
        void refreshRuntime();
        if (out.reason === "halted") return RUNTIME_HALTED;
        if (!out.ok)
          return "Nothing to free: every loaded model is in use, pinned (voice, or kept loaded by you), or nothing is loaded.";
        return `Freed ${out.freed.map((f) => f.id).join(", ")}${out.freedMb ? ` (about ${gb(out.freedMb)})` : ""}. Models in use and pinned ones stay.`;
      }
      case "unload": {
        if (!api.governorEvict) return NO_DESKTOP;
        const status = ((await api.governorStatus?.().catch(() => null)) ??
          runtimeSnapshot().status) as GovernorStatusWithRunners | null;
        const hit = residentNamed(status, req.model);
        const out = await api.governorEvict(hit?.id ?? req.model, hit?.runner);
        void refreshRuntime();
        if (out.ok)
          return `Unloaded ${out.id}${out.freedMb ? `, about ${gb(out.freedMb)} freed` : ""}. It loads again when a task needs it.`;
        if (out.reason === "in-use")
          return `${out.id} is answering right now; I will not pull it out mid-task.`;
        if (out.reason === "unsupported")
          return `${out.runner ?? "That runner"} cannot unload one model on its own. Say "stop ${out.runner ?? "the engine"}" to free it.`;
        if (out.reason === "not-resident")
          return `${req.model} is not loaded right now, so there is nothing to unload.`;
        return `${out.id || req.model} did not unload: ${out.error || out.reason || "the engine refused"}.`;
      }
      case "load": {
        if (!api.prewarmModel) return NO_DESKTOP;
        const spec = modelNamed(req.model);
        const id = req.model.includes(":") ? req.model : spec ? apiIdFor(spec) : req.model;
        const out = await api.prewarmModel({ trigger: "model-switch", ids: [id] });
        void refreshRuntime();
        if (out.status === "skipped" && out.reason === "resident")
          return `${req.model} is already loaded.`;
        if (out.status === "skipped" && out.reason === "halted") return RUNTIME_HALTED;
        if (out.status === "skipped" || out.status === "failed")
          return `I did not load ${req.model}: ${LOAD_SKIP[out.reason ?? ""] ?? out.reason ?? "the load failed"}. It still loads on its own when a chat needs it.`;
        return `Loading ${req.model} now; it stays while in use and leaves after its idle time.`;
      }
      case "engine": {
        if (!api.startModelEngine || !api.stopModelEngine) return NO_DESKTOP;
        let out: EngineResult;
        if (req.op === "stop") out = await api.stopModelEngine(req.engine);
        else if (req.op === "start") out = await api.startModelEngine(req.engine);
        else {
          await api.stopModelEngine(req.engine);
          out = await api.startModelEngine(req.engine);
        }
        void refreshRuntime();
        void refreshRunners();
        const did = { start: "started", stop: "stopped", restart: "restarted" }[req.op];
        return out.ok
          ? `${req.name} ${did}.${out.detail ? ` ${out.detail}` : ""}`
          : `${req.name} was not ${did}: ${out.error || out.detail || "the engine did not answer"}.`;
      }
      case "first-runner": {
        preferences.setToggle("llamaRunnerEnabled", req.engine === "llamacpp");
        return req.engine === "llamacpp"
          ? "llama.cpp goes first now. The other runners take what it cannot run."
          : 'Ollama goes first now. Say "use llama.cpp first" to go back.';
      }
      case "model-runner": {
        await refreshRunners();
        const rows = runnersSnapshot().state?.llamacpp.models ?? [];
        const words = req.model
          .toLowerCase()
          .split(/[\s:]+/)
          .filter(Boolean);
        const hits = rows.filter((row) => words.every((w) => row.tag.toLowerCase().includes(w)));
        const row =
          rows.find((one) => one.tag.toLowerCase() === req.model.toLowerCase()) ?? hits[0];
        if (!row) return `I found no model called ${req.model} on this PC.`;
        if (hits.length > 1 && row.tag.toLowerCase() !== req.model.toLowerCase())
          return `Several models match: ${list(hits.map((one) => one.tag))}. Say the full name.`;
        if (!runnerChoices(row).includes(req.engine))
          return `${row.tag} cannot run on ${req.name}. It runs on ${runnerName(row.runner)}.`;
        const why = await pickRunner(row.tag, req.engine === "llamacpp" ? "" : req.engine);
        return why
          ? `${row.tag} stays on ${runnerName(row.runner)}: ${why.replace(/[.\s]+$/, "")}.`
          : `${row.tag} runs on ${req.name} from the next turn.`;
      }
      case "compute": {
        if (!api.gpuSetMode) return NO_DESKTOP;
        const out = await api.gpuSetMode({ compute: req.compute });
        const state = await readGpuState(true);
        if (!out.ok) return "The GPU setting was not saved.";
        const now = state
          ? state.compute.onGpu
            ? ` I compute on ${state.compute.adapter || "the GPU"} now.`
            : state.fallback.active && state.fallback.text
              ? ` I am still on the CPU: ${state.fallback.text.replace(/[.\s]+$/, "")}.`
              : ""
          : "";
        return `Compute is set to ${req.compute.toUpperCase()}; speech uses it at once, the kernel from its next start.${now}`;
      }
    }
  } catch (error) {
    return `That did not work: ${String((error as Error)?.message || error)}.`;
  }
  return NO_DESKTOP;
}
