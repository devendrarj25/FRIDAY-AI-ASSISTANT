/**
 * FRIDAY · the main runner joined to the rest of the app: electron/llama-service.cjs and the memory model's server
 * (electron/embed-server.cjs) get what they need to know from the governor, the plan and the settings, and the kernel, the
 * pages and electron/models.cjs learn from them where a model is served.
 *
 * main.cjs calls `createMainRunner` once and hands the four entry points to its own IPC and session wiring. Nothing here
 * decides about models: which one answers a turn is the router's business, which program serves it is the service's.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

/** How long the start of a server waits for the kernel to know the new address, so the next turn finds it. */
const KERNEL_WAIT_MS = 1500;
/**
 * Video memory the memory model needs to be worth a place on the card, with room for the desktop beside it (MB). A card
 * of up to 8 GB belongs to the chat model and the ear, also while neither is loaded: they would come back to less room.
 */
const EMBED_ROOM_MB = 3000;
const SMALL_GPU_GB = 8;

/**
 * How many chat models may be in memory at once: the number of the PC's tier, and one alone where the memory is one
 * narrow place (no card, a card of up to 8 GB, a model split between the card and RAM).
 */
function modelsAtOnce({ vramGb = 0, placement = "", tierMax = 1, smallGpuGb = SMALL_GPU_GB } = {}) {
  if (!(Number(vramGb) > smallGpuGb) || placement === "hybrid" || placement === "cpu") return 1;
  return Math.max(1, Math.floor(Number(tierMax)) || 1);
}

/**
 * @param {object} deps
 * @param {object} deps.models          electron/models.cjs
 * @param {object} deps.residency       electron/model-residency.cjs (tier numbers, pins)
 * @param {() => string} deps.root
 * @param {() => boolean} deps.enabled  the owner's switch "Use llama.cpp first" (`llamaRunnerEnabled`, on by default)
 * @param {() => object} [deps.picks]   the runner the owner chose for a model himself, by tag ("ollama" or "llamacpp")
 * @param {() => object|null} deps.governorStatus  `governor.status()` (halted, leases, resident)
 * @param {() => object|null} deps.facts
 * @param {(tag: string) => object} deps.specOf    the residency spec of a tag, for its pin
 * @param {object} deps.leases          electron/load-lease.cjs: the memory model loads in its background lane
 * @param {(method: string, params: object, timeoutMs: number) => Promise} deps.kernelRequest
 * @param {(answer: object) => void} deps.answerKernel   sends one answer on the session socket
 * @param {(channel: string, payload: object) => void} deps.send
 * @param {(tag: string) => Promise} deps.rewarm   load (and prime) a model held for a talk after a crash
 * @param {(tag: string) => Promise} [deps.openOther]  the server of a memory model another runner holds, or null
 * @param {() => void} deps.catalogueChanged       a model moved to another runner: the lists are read again
 */
function createMainRunner(deps) {
  const status = () => {
    try {
      return deps.governorStatus?.() || null;
    } catch {
      return null;
    }
  };
  const service = (deps.createService || require("./llama-service.cjs").createLlamaService)({
    root: deps.root,
    enabled: deps.enabled,
    halted: () => status()?.halted === true,
    facts: deps.facts,
    plan: () => deps.models.chatPlanNow?.() || null,
    ctxOf: (tag) => deps.models.ollamaNumCtx({ model: tag }),
    pickOf: (tag) => deps.picks?.()?.[require("./chat-files.cjs").tagKey(tag)] || "",
    draftOf: (tag) => deps.models.ollamaDraftOptions(tag),
    maxModels: () =>
      modelsAtOnce({
        vramGb: deps.facts()?.vramGb,
        placement: deps.models.chatPlanNow?.()?.placement?.kind,
        tierMax: deps.residency.maxChatModels(),
      }),
    isPinned: (tag) => deps.residency.isPinned(deps.specOf(tag)),
    // A turn holds a lease under the name of its model for as long as it runs.
    isBusy: (tag) =>
      (status()?.leases || []).some(
        (lease) => String(lease.owner).toLowerCase() === `chat:${String(tag).toLowerCase()}`,
      ),
    rewarm: deps.rewarm,
    log: deps.log,
  });

  const embedder = (deps.createEmbedder || require("./embed-server.cjs").createEmbedServer)({
    root: deps.root,
    fileOf: (tag) => memoryFile(tag),
    onCard: () => {
      if (!(Number(deps.facts()?.vramGb) > SMALL_GPU_GB)) return false;
      return Number(deps.freeVramMb?.()) >= EMBED_ROOM_MB;
    },
    admit: async (run) => {
      const slot = await deps.leases.runLoad("background", run, {
        waitMs: 3000,
        deadlineMs: 25_000,
      });
      return slot.ran ? slot.value : null;
    },
  });

  /** The file of a memory model: the tag's own (the one the other runner reads), for bge-m3 else FRIDAY's recall file. */
  function memoryFile(tag) {
    const row = service.fileOf(tag);
    if (row) return service.isEmbedding(row) ? row.model : "";
    if (!/^bge-m3(:|$)/i.test(String(tag || ""))) return "";
    try {
      const core = require("./friday-core.cjs");
      const planned = core.planAssets(deps.root(), "recall", {});
      return planned.ok
        ? planned.assets.find((a) => a.kind === "model" && a.present)?.dest || ""
        : "";
    } catch {
      return "";
    }
  }

  deps.models.setMainRunner(service, embedder);

  /* ------------------------------------------------------------------ the kernel */

  let sentTable = "";
  /** Tell the kernel where the models are. Only a change is sent; a new kernel (`force`) gets the table again. */
  async function syncKernel({ force = false } = {}) {
    const table = service.kernelTable();
    const text = JSON.stringify(table);
    if (!force && text === sentTable) return true;
    sentTable = text;
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), deps.kernelWaitMs ?? KERNEL_WAIT_MS);
      timer.unref?.();
    });
    const sent = Promise.resolve(deps.kernelRequest("runner.sync", table, 10_000)).then(
      () => true,
      () => {
        // The kernel was not there: the next change, or its next start, sends it again.
        if (sentTable === text) sentTable = "";
        return false;
      },
    );
    return Promise.race([sent, late]).finally(() => clearTimeout(timer));
  }

  let shown = "";
  service.onChange(async () => {
    const table = service.kernelTable();
    const names = Object.keys(table.models).sort().join("|");
    await syncKernel();
    const now = await state();
    deps.send("runners:changed", now);
    if (names !== shown) {
      shown = names;
      deps.catalogueChanged?.();
    }
  });

  /**
   * The kernel asks inside a turn: `fallback` (llama.cpp gave no answer: is the next runner ready?) or `embed` (where is
   * the memory model?). It waits for a bounded time and goes on without an answer.
   */
  async function answerAsk(data) {
    const askId = String(data?.id || "");
    if (!askId) return;
    const tag = String(data.tag || "");
    let answer = { ok: false, reason: "unknown question" };
    try {
      if (status()?.halted) answer = { ok: false, reason: "everything is stopped" };
      else if (data.kind === "embed")
        answer = (await deps.openOther?.(tag)) || (await embedder.open(tag));
      else if (data.kind === "fallback") answer = await nextRunner(tag, String(data.reason || ""));
    } catch (error) {
      answer = { ok: false, reason: String(error?.message || error) };
    }
    deps.answerKernel({ askId, ...answer });
  }

  /**
   * A finished GGUF under the FRIDAY folder becomes a model with a tag: its record is written beside it and the lists are
   * read again. `parts`: `{ mmproj?, shards?, kind?, repo?, commit?, sha256? }` with whole paths. `{ ok }` is true when
   * llama.cpp takes it from here.
   */
  async function adopt(tag, file, { mmproj, ...more } = {}) {
    const files = require("./chat-files.cjs");
    const dir = path.dirname(file);
    const part = (one) => ({ file: path.relative(dir, one), size: fs.statSync(one).size });
    const row = files.writeRecord(
      deps.root(),
      tag,
      { ...part(file), ...(mmproj ? { mmproj: part(mmproj) } : {}), ...more },
      { dir },
    );
    await service.filesChanged();
    return { ok: Boolean(row) && (service.serves(tag) || service.isEmbedding(row)) };
  }

  /**
   * llama.cpp gave no answer in a turn. Ollama takes over when it is installed and has the model. When nobody else has it,
   * llama.cpp loads it again and the same turn asks once more (`again`): a talk must not lose its only brain.
   */
  async function nextRunner(tag, why) {
    const other = await secondRunner(tag).catch((error) => ({
      ok: false,
      reason: String(error?.message || error),
    }));
    service.failedInTurn(tag, why, other.ok ? "ollama" : null);
    let answer = other;
    if (!other.ok && !status()?.halted) {
      const slot = await deps.leases.runLoad("voice", () => service.ensure(tag));
      if (slot.ran && slot.value?.ok) answer = { ok: false, again: true };
    }
    // The kernel took this model off its table when it failed: it gets the table as it is now.
    void syncKernel({ force: true });
    return answer;
  }

  /** Ollama, started when it is down: `{ ok }`, or why it cannot take the model. */
  async function secondRunner(tag) {
    const holds = async () => {
      const seen = await deps.models.ollamaModels();
      if (!seen.online) return null;
      if (seen.models.some((m) => sameTag(m.id, tag))) return { ok: true };
      // The file is FRIDAY's own: Ollama gets a second name of it, never a copy, and only when its digest is known, since
      // a turn does not wait for gigabytes to be read.
      const linked = await require("./chat-files.cjs").linkIntoOllama(deps.root(), tag, {
        digestOf: () => Promise.reject(new Error("Ollama does not have this model")),
        ...(deps.link || {}),
      });
      return linked.ok ? { ok: true } : { ok: false, reason: linked.reason };
    };
    const now = await holds();
    if (now) return now;
    const up = await deps.models.startEngine("ollama");
    return up?.ok
      ? (await holds()) || { ok: false, reason: "Ollama did not answer" }
      : { ok: false, reason: `Ollama did not start (${up?.error || "unknown reason"})` };
  }

  /* ------------------------------------------------------------------ what the page reads */

  /** The state of the runners (`runners:state`): the main one, the order of the others, and the last change of runner. */
  async function state() {
    const { last, ...llamacpp } = service.state();
    return {
      main: "llamacpp",
      enabled: llamacpp.enabled,
      llamacpp,
      chain: await chain(llamacpp),
      last,
    };
  }

  async function chain(llamacpp) {
    const installed = deps.installed || (() => false);
    const others = ["ollama", "onnx", "transformers"].map((id) => ({
      id,
      installed: installed(id),
      running: Boolean(deps.isRunning?.(id)),
    }));
    return [
      { id: "llamacpp", installed: llamacpp.installed, running: llamacpp.running },
      ...others,
    ];
  }

  /** The owner's "Try again" on one model. */
  async function retry(tag) {
    const result = await service.retry(String(tag || ""));
    return { ...result, state: await state() };
  }

  return {
    service,
    embedder,
    state,
    retry,
    adopt,
    answerAsk,
    /** The kernel is up (its first start or a new one): it knows no address yet. */
    onKernelReady: () => {
      sentTable = "";
      return syncKernel({ force: true });
    },
    /** The switch or the plan changed, or Stop everything ended. */
    settle: () => service.settle(),
    /** Stop everything: both servers end now, whatever they were doing. */
    halt: () => {
      embedder.stop();
      return service.stop("everything is stopped");
    },
    filesChanged: () => service.filesChanged(),
  };
}

const sameTag = (a, b) =>
  require("./chat-files.cjs").tagKey(a) === require("./chat-files.cjs").tagKey(b);

module.exports = { createMainRunner, modelsAtOnce };
