/**
 * FRIDAY brain catalog — identity, agents, memory layers, intent rules,
 * workspace tree and update targets.
 *
 * Pure data + pure helpers. All runtime state lives in brain-engine.ts.
 */

import type { RoutingTask } from "./model-catalog";

/* ---------------------------------------------------------------- identity */

export const identity = {
  name: "FRIDAY",
  role: "Personal AI Assistant",
  owner: "Devendra Singh Meena",
  handle: "devendrarj25",
  voice: "Professional, calm, friendly female tone",
  traits: [
    "Helpful",
    "Intelligent",
    "Organized",
    "Technical",
    "Honest",
    "Creative",
    "Explains decisions clearly",
    "Adapts to the user's working style",
    "Never acts without confirmation on important changes",
  ],
  charter:
    "FRIDAY is not a language model. She keeps her own identity, memory, reasoning layer, workflows and personality while orchestrating local and cloud models through official APIs and supported runtimes.",
} as const;

/* ------------------------------------------------------------------ agents */

export type AgentId =
  | "developer"
  | "research"
  | "coding"
  | "automation"
  | "vision"
  | "voice"
  | "security"
  | "learning"
  | "workflow"
  | "monitor"
  | "installer"
  | "update";

export type AgentSpec = {
  id: AgentId;
  name: string;
  duty: string;
  task: RoutingTask;
  tools: string[];
  risk: "safe" | "write" | "exec";
};

export const agentSpecs: AgentSpec[] = [
  {
    id: "developer",
    name: "Developer Agent",
    duty: "Project structure, architecture calls, repo hygiene",
    task: "reasoning",
    tools: ["fs.read", "git.status"],
    risk: "safe",
  },
  {
    id: "coding",
    name: "Coding Agent",
    duty: "Write, refactor and review code",
    task: "coding",
    tools: ["fs.read", "fs.write", "shell.run"],
    risk: "write",
  },
  {
    id: "research",
    name: "Research Agent",
    duty: "Read long sources and synthesise findings",
    task: "research",
    tools: ["http.get", "memory.search"],
    risk: "safe",
  },
  {
    id: "automation",
    name: "Automation Agent",
    duty: "Chain tools into repeatable jobs",
    task: "fast",
    tools: ["workflow.run", "shell.run"],
    risk: "exec",
  },
  {
    id: "vision",
    name: "Vision Agent",
    duty: "Screenshots, documents, diagrams, OCR",
    task: "vision",
    tools: ["vision.describe", "fs.read"],
    risk: "safe",
  },
  {
    id: "voice",
    name: "Voice Agent",
    duty: "Speech in, spoken answers out",
    task: "voice",
    tools: ["stt.transcribe", "tts.speak"],
    risk: "safe",
  },
  {
    id: "security",
    name: "Security Agent",
    duty: "Permission gates, secret hygiene, risk review",
    task: "reasoning",
    tools: ["policy.check"],
    risk: "safe",
  },
  {
    id: "learning",
    name: "Learning Agent",
    duty: "Write lessons and preferences into memory",
    task: "embedding",
    tools: ["memory.write"],
    risk: "safe",
  },
  {
    id: "workflow",
    name: "Workflow Agent",
    duty: "Plan multi-step work and schedule it",
    task: "reasoning",
    tools: ["workflow.plan", "scheduler.add"],
    risk: "safe",
  },
  {
    id: "monitor",
    name: "Monitor Agent",
    duty: "Watch CPU, GPU, VRAM, disk and job health",
    task: "fast",
    tools: ["system.probe"],
    risk: "safe",
  },
  {
    id: "installer",
    name: "Installer Agent",
    duty: "Install runtimes, engines and models from official sources",
    task: "fast",
    tools: ["installer.run"],
    risk: "exec",
  },
  {
    id: "update",
    name: "Update Agent",
    duty: "Check app, plugins, modules, agents and providers",
    task: "fast",
    tools: ["update.check"],
    risk: "safe",
  },
];

export const agentById = new Map(agentSpecs.map((a) => [a.id, a]));

/* ------------------------------------------------------------------ intent */

export type IntentId =
  | "coding"
  | "research"
  | "reasoning"
  | "vision"
  | "voice"
  | "automation"
  | "system"
  | "memory"
  | "install"
  | "self-app"
  | "pc-hardware"
  | "pc-software"
  | "apps-running"
  | "local-runner"
  | "local-model"
  | "cloud-provider"
  | "files-and-root"
  | "fix-repair"
  | "settings"
  | "chat";

/** A phrase that decides more than one loose word does: counted with its weight, in any of the three scripts. */
export type IntentPhrase = { p: string; w: number };

export type IntentRule = {
  id: IntentId;
  label: string;
  keywords: string[];
  /** Weighted phrases (a trailing `*` is a stem). They count for `w` words each, so a clear phrase outranks a stray word. */
  phrases?: IntentPhrase[];
  /** An awareness or operations category: it asks about FRIDAY, this PC, her runners and models, or her settings. */
  awareness?: boolean;
  agents: AgentId[];
  tasks: RoutingTask[];
};

export const intentRules: IntentRule[] = [
  {
    id: "coding",
    label: "Coding",
    keywords: [
      "code",
      "bug",
      "refactor",
      "function",
      "typescript",
      "python",
      "compile",
      "test",
      "=repo",
      "repository",
      "git",
      "build",
      "कोड",
      "बग",
      "टेस्ट",
      "फंक्शन",
      "रिफैक्टर",
      "कंपाइल",
    ],
    agents: ["coding", "developer", "security"],
    tasks: ["coding", "reasoning"],
  },
  {
    id: "research",
    label: "Research",
    keywords: [
      "research",
      "find",
      "compare",
      "source",
      "docs",
      "explain",
      "summarise",
      "summarize",
      "read",
      "रिसर्च",
      "स्रोत",
      "सार",
      "खोजो",
    ],
    agents: ["research", "learning"],
    tasks: ["research", "embedding"],
  },
  {
    id: "reasoning",
    label: "Reasoning",
    keywords: [
      "plan",
      "design",
      "architecture",
      "strategy",
      "decide",
      "why",
      "trade-off",
      "tradeoff",
      "योजना",
      "आर्किटेक्चर",
      "निर्णय",
      "डिज़ाइन",
    ],
    agents: ["workflow", "developer"],
    tasks: ["reasoning", "brain"],
  },
  {
    id: "vision",
    label: "Vision",
    keywords: [
      "screenshot",
      "image",
      "picture",
      "diagram",
      "ocr",
      "scan",
      "photo",
      "स्क्रीनशॉट",
      "तस्वीर",
      "फोटो",
      "इमेज",
    ],
    agents: ["vision"],
    tasks: ["vision"],
  },
  {
    id: "voice",
    label: "Voice",
    keywords: [
      "speak",
      "say",
      "voice",
      "audio",
      "listen",
      "transcribe",
      "dictate",
      "आवाज़",
      "आवाज",
      "बोलो",
      "सुनाओ",
      "ऑडियो",
    ],
    agents: ["voice"],
    tasks: ["voice", "speech"],
  },
  {
    id: "automation",
    label: "Automation",
    keywords: [
      "automate",
      "workflow",
      "schedule",
      "every day",
      "cron",
      "pipeline",
      "batch",
      "ऑटोमेट",
      "वर्कफ़्लो",
      "वर्कफ्लो",
      "शेड्यूल",
    ],
    agents: ["automation", "workflow", "security"],
    tasks: ["fast", "reasoning"],
  },
  {
    id: "system",
    label: "System",
    keywords: [
      "cpu",
      "gpu",
      "vram",
      "ram",
      "disk",
      "status",
      "temperature",
      "monitor",
      "performance",
      "सीपीयू",
      "डिस्क",
      "स्टेटस",
      "तापमान",
      "परफॉर्मेंस",
    ],
    agents: ["monitor"],
    tasks: ["fast"],
  },
  {
    id: "memory",
    label: "Memory",
    keywords: [
      "remember",
      "forget",
      "note",
      "preference",
      "recall",
      "knowledge",
      "याद रखना",
      "भूल जाओ",
      "पसंद",
    ],
    agents: ["learning"],
    tasks: ["embedding"],
  },
  {
    id: "install",
    label: "Install / update",
    keywords: [
      "install",
      "download",
      "update",
      "upgrade",
      "runtime",
      "driver",
      "model",
      "इंस्टॉल",
      "डाउनलोड",
      "अपडेट",
      "ड्राइवर",
    ],
    agents: ["installer", "update", "security"],
    tasks: ["fast"],
  },
  {
    id: "self-app",
    label: "About FRIDAY herself",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "your own code", w: 2 },
      { p: "your components", w: 2 },
      { p: "your brain", w: 2 },
      { p: "how do you work", w: 2 },
      { p: "how are you built", w: 2 },
      { p: "your architecture", w: 2 },
      { p: "your own architecture", w: 2 },
      { p: "your own parts", w: 2 },
      { p: "your modules", w: 2 },
      { p: "tum kaise kaam", w: 2 },
      { p: "apne baare", w: 2 },
      { p: "tumhara brain", w: 2 },
      { p: "tumhare components", w: 2 },
      { p: "तुम कैसे काम", w: 2 },
      { p: "तुम्हारा दिमाग", w: 2 },
      { p: "अपने बारे", w: 2 },
      { p: "तुम्हारे कंपोनेंट", w: 2 },
    ],
    agents: ["developer"],
    tasks: ["brain"],
  },
  {
    id: "pc-hardware",
    label: "PC hardware",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "my gpu", w: 2 },
      { p: "my cpu", w: 2 },
      { p: "my ram", w: 2 },
      { p: "graphics card", w: 2 },
      { p: "how much ram", w: 2 },
      { p: "which gpu", w: 2 },
      { p: "pc specs", w: 2 },
      { p: "my specs", w: 2 },
      { p: "hardware", w: 1 },
      { p: "processor", w: 1 },
      { p: "mera gpu", w: 2 },
      { p: "meri gpu", w: 2 },
      { p: "mera cpu", w: 2 },
      { p: "meri ram", w: 2 },
      { p: "kitni ram", w: 2 },
      { p: "mera pc kaisa", w: 2 },
      { p: "मेरा जीपीयू", w: 2 },
      { p: "मेरी रैम", w: 2 },
      { p: "कितनी रैम", w: 2 },
      { p: "प्रोसेसर", w: 1 },
    ],
    agents: ["monitor"],
    tasks: ["fast"],
  },
  {
    id: "pc-software",
    label: "Installed software",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "installed software", w: 2 },
      { p: "installed apps", w: 2 },
      { p: "installed programs", w: 2 },
      { p: "what software", w: 2 },
      { p: "which software", w: 2 },
      { p: "kaun se software", w: 2 },
      { p: "kaunse software", w: 2 },
      { p: "kaun kaun si apps", w: 2 },
      { p: "kaun kaun se apps", w: 2 },
      { p: "kaun se apps", w: 2 },
      { p: "apps installed", w: 2 },
      { p: "programs installed", w: 2 },
      { p: "इंस्टॉल्ड सॉफ्टवेयर", w: 2 },
      { p: "कौन से सॉफ्टवेयर", w: 2 },
      { p: "कौन कौन से ऐप", w: 2 },
    ],
    agents: ["monitor", "installer"],
    tasks: ["fast"],
  },
  {
    id: "apps-running",
    label: "Running apps",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "running apps", w: 2 },
      { p: "running programs", w: 2 },
      { p: "what is running", w: 2 },
      { p: "what's running", w: 2 },
      { p: "open apps", w: 2 },
      { p: "task manager", w: 2 },
      { p: "kya chal raha", w: 2 },
      { p: "kaun si app chal", w: 2 },
      { p: "chal raha hai", w: 1 },
      { p: "chal rahi hai", w: 1 },
      { p: "chal rahi apps", w: 2 },
      { p: "चल रहे ऐप", w: 2 },
      { p: "क्या चल रहा", w: 2 },
      { p: "कौन सा ऐप चल", w: 2 },
    ],
    agents: ["monitor"],
    tasks: ["fast"],
  },
  {
    id: "local-runner",
    label: "Local runners",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "ollama", w: 2 },
      { p: "lm studio", w: 2 },
      { p: "llama.cpp", w: 2 },
      { p: "llama server", w: 2 },
      { p: "inference server", w: 2 },
      { p: "model runner", w: 2 },
      { p: "which runner", w: 2 },
      { p: "runner", w: 2 },
      { p: "ओलामा", w: 2 },
      { p: "रनर", w: 1 },
    ],
    agents: ["monitor", "installer"],
    tasks: ["fast"],
  },
  {
    id: "local-model",
    label: "Local models",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "local model", w: 2 },
      { p: "local models", w: 2 },
      { p: "downloaded model", w: 2 },
      { p: "model loaded", w: 2 },
      { p: "loaded model", w: 2 },
      { p: "gguf", w: 2 },
      { p: "which model", w: 1 },
      { p: "lokal model", w: 2 },
      { p: "kaun sa model", w: 2 },
      { p: "लोकल मॉडल", w: 2 },
      { p: "कौन सा मॉडल", w: 2 },
      { p: "मॉडल लोड", w: 2 },
    ],
    agents: ["installer", "monitor"],
    tasks: ["fast"],
  },
  {
    id: "cloud-provider",
    label: "Cloud providers",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "cloud model", w: 2 },
      { p: "cloud models", w: 2 },
      { p: "api key", w: 2 },
      { p: "provider", w: 1 },
      { p: "openrouter", w: 2 },
      { p: "groq", w: 2 },
      { p: "gemini", w: 2 },
      { p: "free tier", w: 2 },
      { p: "paid model", w: 2 },
      { p: "free model", w: 2 },
      { p: "model is free", w: 2 },
      { p: "free models", w: 2 },
      { p: "क्लाउड मॉडल", w: 2 },
      { p: "फ्री मॉडल", w: 2 },
      { p: "एपीआई की", w: 2 },
    ],
    agents: ["security", "update"],
    tasks: ["fast"],
  },
  {
    id: "files-and-root",
    label: "Files and FRIDAY's folder",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "root folder", w: 2 },
      { p: "project folder", w: 2 },
      { p: "your folder", w: 2 },
      { p: "where is the file", w: 2 },
      { p: "which file", w: 2 },
      { p: "folder structure", w: 2 },
      { p: "kaun si file", w: 2 },
      { p: "file kahan", w: 2 },
      { p: "folder kahan", w: 2 },
      { p: "रूट फोल्डर", w: 2 },
      { p: "फाइल कहाँ", w: 2 },
      { p: "फोल्डर कहाँ", w: 2 },
    ],
    agents: ["developer"],
    tasks: ["reasoning"],
  },
  {
    id: "fix-repair",
    label: "Fix and repair",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "fix yourself", w: 2 },
      { p: "repair yourself", w: 2 },
      { p: "fix this", w: 1 },
      { p: "not working", w: 2 },
      { p: "keeps crashing", w: 2 },
      { p: "something is broken", w: 2 },
      { p: "kharab ho", w: 2 },
      { p: "theek kar", w: 2 },
      { p: "kaam nahi kar", w: 2 },
      { p: "खुद को ठीक", w: 2 },
      { p: "ठीक कर", w: 2 },
      { p: "काम नहीं कर", w: 2 },
      { p: "खराब हो", w: 2 },
    ],
    agents: ["developer", "coding", "monitor"],
    tasks: ["reasoning", "coding"],
  },
  {
    id: "settings",
    label: "Settings",
    keywords: [],
    awareness: true,
    phrases: [
      { p: "settings", w: 1 },
      { p: "turn on", w: 1 },
      { p: "turn off", w: 1 },
      { p: "switch on", w: 1 },
      { p: "switch off", w: 1 },
      { p: "change the setting", w: 2 },
      { p: "setting badlo", w: 2 },
      { p: "settings badlo", w: 2 },
      { p: "on kar do", w: 1 },
      { p: "off kar do", w: 1 },
      { p: "सेटिंग", w: 2 },
      { p: "चालू कर", w: 1 },
    ],
    agents: ["developer"],
    tasks: ["brain"],
  },
  { id: "chat", label: "Conversation", keywords: [], agents: ["developer"], tasks: ["brain"] },
];

const keywordCache = new Map<string, RegExp>();

/**
 * A keyword counts when the word starts there: "plan" is in "planning" but not in "airplane", and "ram" is not in
 * "program". Long keywords may carry a short ending ("install" in "installing"); short ones ("ram", "say", "why")
 * must be the whole word. Letters and vowel marks from any script count as letters, so Devanagari is not cut in
 * the middle. A keyword ending in `*` is a stem and may carry any ending.
 */
function keywordRegExp(keyword: string): RegExp {
  let rx = keywordCache.get(keyword);
  if (!rx) {
    const stem = keyword.endsWith("*");
    // "=word" is the whole word and nothing longer ("=repo" is not "report").
    const exact = keyword.startsWith("=");
    const core = (stem ? keyword.slice(0, -1) : exact ? keyword.slice(1) : keyword).normalize(
      "NFC",
    );
    const escaped = core.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const ending = stem || exact ? "" : core.length >= 4 ? "[\\p{L}\\p{M}]{0,4}" : "";
    const guard = "\\p{L}\\p{M}\\p{N}";
    rx = new RegExp(
      stem ? `(?<![${guard}])${escaped}` : `(?<![${guard}])${escaped}${ending}(?![${guard}])`,
      "iu",
    );
    keywordCache.set(keyword, rx);
  }
  return rx;
}

/** A hit is cancelled when the owner says not to ("not working" stays a problem; "don't turn off" is not an order). */
const NEGATED_BEFORE =
  /(?:\b(?:don'?t|do not|never|not|without|no)|\b(?:mat|na|nahi|nahin)|(?:मत|ना|नहीं|बिना))\s+(?:\S+\s+){0,1}$/iu;

function negatedAt(value: string, rx: RegExp, phrase: string): boolean {
  const at = value.search(rx);
  if (at <= 0) return false;
  // "not working" and "kaam nahi kar" are the phrase itself; only a refusal in front of a phrase cancels it.
  if (/^(?:not|nahi|नहीं)\b/i.test(phrase)) return false;
  return NEGATED_BEFORE.test(value.slice(Math.max(0, at - 24), at));
}

export type IntentMatch = {
  rule: IntentRule;
  /** Words and phrases that matched, weighted: a phrase counts for its weight, a keyword for one. */
  weight: number;
  matched: string[];
};

/** Every rule that matched, best first, with its weight. The order of the catalog breaks ties, so older rules keep winning a tie. */
export function scoreIntents(text: string): IntentMatch[] {
  const value = String(text || "").normalize("NFC");
  const rows: IntentMatch[] = [];
  for (const rule of intentRules) {
    if (!rule.keywords.length && !rule.phrases?.length) continue;
    const matched: string[] = [];
    let weight = 0;
    for (const keyword of rule.keywords) {
      if (keywordRegExp(keyword).test(value)) {
        matched.push(keyword);
        weight += 1;
      }
    }
    for (const phrase of rule.phrases ?? []) {
      const rx = keywordRegExp(phrase.p);
      if (!rx.test(value) || negatedAt(value, rx, phrase.p)) continue;
      matched.push(phrase.p);
      weight += phrase.w;
    }
    if (weight > 0) rows.push({ rule, weight, matched });
  }
  return rows.sort((a, b) => b.weight - a.weight);
}

export function analyseIntent(text: string): {
  rule: IntentRule;
  score: number;
  matched: string[];
  /** The next-best rule, when one matched at all. */
  runnerUp: IntentRule | null;
  /** The best rule's weight minus the runner-up's: 0 means the words do not decide between them. */
  margin: number;
  /** No keyword matched anywhere: the catalog has no opinion, and "chat" is only the default. */
  novel: boolean;
} {
  const scored = scoreIntents(text);
  const fallback = intentRules[intentRules.length - 1]!;
  const top = scored[0];
  const next = scored[1];
  const best = top?.rule ?? fallback;
  const weight = top?.weight ?? 0;
  const score = Math.min(0.98, 0.55 + weight * 0.12);
  return {
    rule: best,
    score: Number(score.toFixed(2)),
    matched: top?.matched ?? [],
    runnerUp: next?.rule ?? null,
    margin: weight - (next?.weight ?? 0),
    novel: weight === 0,
  };
}

/* ------------------------------------------------------------ memory model */

export type MemoryLayer = "conversation" | "long-term" | "project" | "knowledge";

export const memoryLayers: { id: MemoryLayer; label: string; note: string }[] = [
  {
    id: "conversation",
    label: "Conversation memory",
    note: "The current session, trimmed to the active context window",
  },
  {
    id: "long-term",
    label: "Long-term memory",
    note: "Preferences, habits, lessons FRIDAY wrote after a failure",
  },
  {
    id: "project",
    label: "Project memory",
    note: "Per-repository facts, conventions and open threads",
  },
  {
    id: "knowledge",
    label: "Knowledge base",
    note: "Approved documents and notes, embedded for recall",
  },
];

/* --------------------------------------------------------------- pipeline */

export type StageId =
  | "intent"
  | "agents"
  | "models"
  | "memory"
  | "execute"
  | "collect"
  | "reason"
  | "respond"
  | "persist";

export const pipelineStages: { id: StageId; label: string; note: string }[] = [
  { id: "intent", label: "Intent analysis", note: "Classify the request and its risk" },
  { id: "agents", label: "Select agents", note: "Activate the specialists this request needs" },
  { id: "models", label: "Select models", note: "Route each task to its best model" },
  {
    id: "memory",
    label: "Load memory",
    note: "Recall conversation, project and knowledge context",
  },
  { id: "execute", label: "Execute tools", note: "Run tools and workflows, gated by permission" },
  { id: "collect", label: "Collect results", note: "Merge every agent's output" },
  { id: "reason", label: "Reason & validate", note: "Check the merged answer for contradictions" },
  { id: "respond", label: "Generate response", note: "Compose FRIDAY's own voice" },
  { id: "persist", label: "Save memory", note: "Write what is worth keeping" },
];

/* -------------------------------------------------------------- workspace */

export const workspaceTree = [
  { name: "Core", note: "Kernel, bridge, identity" },
  { name: "Memory", note: "SQLite + vector store" },
  { name: "Knowledge", note: "Approved documents" },
  { name: "Projects", note: "Per-repo project memory" },
  { name: "Plugins", note: "Installed plugins" },
  { name: "Modules", note: "Manifest modules" },
  { name: "Agents", note: "Agent definitions and logs" },
  { name: "Workflows", note: "Saved automations" },
  { name: "Logs", note: "Rotating run logs" },
  { name: "Cache", note: "Transient artefacts" },
  { name: "Backups", note: "Snapshots before risky changes" },
  { name: "Settings", note: "kernel.yaml, models.yaml" },
  { name: "Temp", note: "Scratch space" },
  { name: "Testing", note: "Test harnesses" },
  { name: "Experimental", note: "Unstable features" },
  { name: "Assets", note: "Images, audio, voices" },
  { name: "Downloads", note: "Model and runtime downloads" },
] as const;

/* ----------------------------------------------------------- update flow */

export type UpdateTarget = {
  id: string;
  label: string;
  channel: string;
};

export const updateTargets: UpdateTarget[] = [
  { id: "app", label: "FRIDAY application", channel: "github releases" },
  { id: "plugins", label: "Plugins", channel: "plugin registry" },
  { id: "modules", label: "Modules", channel: "manifest index" },
  { id: "agents", label: "Agents", channel: "bundled definitions" },
  { id: "providers", label: "AI providers", channel: "official provider APIs" },
  { id: "tools", label: "Developer tools", channel: "winget / vendor" },
  { id: "workflows", label: "Workflows", channel: "workspace" },
];

/* ------------------------------------------------------- self improvement */

export type SuggestionKind =
  | "prompt"
  | "workflow"
  | "plugin"
  | "module"
  | "automation"
  | "model"
  | "routing"
  | "performance"
  | "memory"
  | "docs";

export const suggestionSeeds: {
  kind: SuggestionKind;
  title: string;
  rationale: string;
  impact: "low" | "medium" | "high";
}[] = [
  {
    kind: "routing",
    title: "Send short replies to the fast model",
    rationale:
      "The last runs used the 32B brain for one-line answers — the fast model returns them ~6× quicker at the same quality.",
    impact: "medium",
  },
  {
    kind: "prompt",
    title: "Add the user's code style to the coding system prompt",
    rationale:
      "Three recent code answers needed a style correction; folding the rule into the prompt removes the round-trip.",
    impact: "high",
  },
  {
    kind: "workflow",
    title: "Nightly project memory compaction",
    rationale: "Project memory grew past the recall budget; compacting keeps recall precise.",
    impact: "medium",
  },
  {
    kind: "performance",
    title: "Keep the embedding model resident",
    rationale:
      "It was loaded and unloaded 11 times today; keeping it resident costs 1.2 GB VRAM and saves the reload each time.",
    impact: "medium",
  },
  {
    kind: "memory",
    title: "Drop stale cache entries older than 30 days",
    rationale: "Cache holds entries no run has touched in a month.",
    impact: "low",
  },
  {
    kind: "automation",
    title: "Auto-benchmark models after install",
    rationale: "Routing decisions are better when every installed model has a fresh benchmark.",
    impact: "medium",
  },
  {
    kind: "docs",
    title: "Document the approval policy in the workspace",
    rationale: "New modules keep requesting exec without explaining why.",
    impact: "low",
  },
];
