/**
 * The adapters of the runner manager (electron/runner-manager.cjs): one small object per runner that turns "is it up, can it
 * start, start it, stop it, load this model, unload it, what is loaded" into the calls the owners already have. Nothing new
 * is started here and no launch argument is built: Ollama, LM Studio, llama.cpp, vLLM, the Hugging Face runner and the other
 * servers go through `models.cjs` (`ENGINE_CONTROL`, `ensureEngine`, `stopEngine`, `ollamaWarm`, `ollamaUnload`,
 * `ollamaRunning`), FRIDAY Core through `startCore` and `stopCore`, whisper.cpp, CTranslate2 and ONNX Runtime through the
 * kernel bridge and the speech and wake workers that already hold them.
 *
 * Pure apart from the injected owners; every owner function is optional and a missing one just means that operation does
 * nothing. A failure is an answer (`{ ok: false, error }`), never a throw.
 */
"use strict";

const OLLAMA_ROLE_OF = {
  chat: "best",
  code: "best",
  vision: "vision",
  ocr: "vision",
  embedding: "embed",
};

const failure = (error) => ({ ok: false, error: String(error?.message || error).slice(0, 300) });

/**
 * @param {object} deps
 * @param {object} deps.models          electron/models.cjs (ENGINE_CONTROL, engineStatus, ensureEngine, stopEngine, ollamaWarm,
 *                                      ollamaUnload, ollamaRunning, startCore, stopCore, coreEndpoint)
 * @param {(role:string)=>(string|number|null)} [deps.keepAliveFor]  the keep_alive of a model class (model-residency)
 * @param {{ready:()=>boolean|Promise<boolean>}} [deps.kernel]  the kernel bridge: is the Python kernel answering
 * @param {{releaseIdle:(ms:number)=>any, status?:()=>any}} [deps.speech]  electron/stt.cjs (the Whisper worker)
 * @param {{ping:()=>boolean|Promise<boolean>, start?:()=>any, stop?:()=>any}} [deps.whisperCpp]  electron/whisper-cpp.cjs server
 * @param {()=>(string|null)} [deps.userData]  where the owner's own engine addresses are stored (for the loaded-model read)
 * @param {(id:string)=>boolean} [deps.installed]  true when a runner of the Install Manager is on disk
 */
function createRunnerAdapters({
  models,
  keepAliveFor = () => null,
  kernel = null,
  speech = null,
  whisperCpp = null,
  userData = () => null,
  installed = () => true,
} = {}) {
  const control = models?.ENGINE_CONTROL || {};
  const adapters = {};

  /** The engine status rows, read once per burst of questions (the probe is a few HTTP pings). */
  let statusAt = 0;
  let statusRows = null;
  const engineRow = async (id) => {
    if (!statusRows || Date.now() - statusAt > 2000) {
      statusRows = await Promise.resolve(models?.engineStatus?.()).catch(() => []);
      statusAt = Date.now();
    }
    return (Array.isArray(statusRows) ? statusRows : []).find((row) => row.id === id) || null;
  };

  for (const id of Object.keys(control)) {
    const spec = control[id];
    const isOllama = id === "ollama";
    adapters[id] = {
      probe: () => Promise.resolve(spec.probe?.()).then(Boolean, () => false),
      canStart: async () => {
        if (!installed(id)) return false;
        return Boolean((await engineRow(id))?.canStart);
      },
      start: async (opts = {}) => {
        const result = await models.ensureEngine?.(id, opts);
        return result?.ok
          ? { ok: true, external: result.started === false }
          : failure(result?.error || `${id} did not start`);
      },
      stop: async () => {
        const result = await models.stopEngine?.(id);
        return result?.ok ? { ok: true } : failure(result?.error || "the engine did not stop");
      },
      // Only Ollama takes a per-model load and unload; the other servers load their model with the first request.
      ...(isOllama
        ? {
            loadModel: async ({ model, role }) => {
              const keep = keepAliveFor(OLLAMA_ROLE_OF[role] || role || "best");
              const result = await models.ollamaWarm?.(String(model?.id || ""), keep ?? undefined);
              return result && result.ok === false
                ? failure(result.error || "Ollama did not load the model")
                : { ok: true };
            },
            unloadModel: async ({ model }) => {
              const result = await models.ollamaUnload?.(String(model?.id || ""));
              return { ok: Boolean(result?.ok ?? result) };
            },
            loaded: async () => {
              const r = await models.ollamaRunning?.();
              return r?.ok
                ? r.models.map((m) => ({ id: m.id, sizeMb: Math.round((m.sizeGb || 0) * 1024) }))
                : [];
            },
          }
        : {
            // The other servers hold a model per their own report (LM Studio loaded instances, llama.cpp's one model).
            // Read-only: the engine's model list, kept to the models it says are loaded.
            loaded: async () => {
              const row = await models.localEngine?.(id, userData());
              if (!row?.online) return [];
              return (row.models || [])
                .filter((m) => m && m.loaded !== false && !m.notice)
                .map((m) => ({
                  id: String(m.id),
                  sizeMb: m.sizeGb ? Math.round(m.sizeGb * 1024) : null,
                }));
            },
          }),
    };
  }

  // FRIDAY Core: the own llama.cpp build with its own free port; one model per process.
  adapters["friday-core"] = {
    probe: () => Boolean(models?.coreEndpoint?.()),
    canStart: () => typeof models?.startCore === "function" && installed("friday-core"),
    start: async (opts = {}) => {
      const result = await models.startCore?.(opts);
      return result?.ok ? { ok: true } : failure(result?.error || "FRIDAY Core did not start");
    },
    stop: async () => ({ ok: Boolean(await models.stopCore?.()) }),
  };

  // Kernel libraries: no process of their own, so "start" is "the kernel answers" and the kernel's own idle timers unload.
  const kernelUp = async () => {
    try {
      return Boolean(await kernel?.ready?.());
    } catch {
      return false;
    }
  };
  const kernelAdapter = (extra = {}) => ({
    probe: kernelUp,
    canStart: kernelUp,
    start: async () =>
      (await kernelUp()) ? { ok: true, external: true } : failure("the kernel is not answering"),
    stop: async () => ({ ok: true }),
    ...extra,
  });
  adapters.ctranslate2 = kernelAdapter({
    unloadModel: async () => ({ ok: Boolean(await speech?.releaseIdle?.(0)) }),
  });
  adapters.onnxruntime = kernelAdapter();
  if (whisperCpp) {
    adapters["whisper-cpp"] = {
      probe: () => Promise.resolve(whisperCpp.ping?.()).then(Boolean, () => false),
      canStart: () => installed("whisper-cpp"),
      start: async () => {
        const r = await whisperCpp.start?.();
        return r === false || r?.ok === false
          ? failure(r?.error || "whisper.cpp did not start")
          : { ok: true };
      },
      stop: async () => {
        await whisperCpp.stop?.();
        return { ok: true };
      },
    };
  }
  return adapters;
}

module.exports = { createRunnerAdapters, OLLAMA_ROLE_OF };
