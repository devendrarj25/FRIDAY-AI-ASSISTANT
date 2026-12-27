// Minimal, explicit bridge surface exposed to the renderer.
// The renderer can never run arbitrary system commands — only these calls.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const on = (channel) => (cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

/**
 * Telemetry rows arrive in batches (one message per 250 ms) and only while a page listens: the first listener tells the
 * main process to start feeding, the last one to stop. Each row still reaches the callback on its own.
 */
const watched = (channel) => (cb) => {
  const handler = (_e, rows) => {
    for (const row of Array.isArray(rows) ? rows : [rows]) cb(row);
  };
  ipcRenderer.on(channel, handler);
  ipcRenderer.send("telemetry:watch", 1);
  return () => {
    ipcRenderer.removeListener(channel, handler);
    ipcRenderer.send("telemetry:watch", -1);
  };
};

let chatSequence = 0;

/** Store identity of the selected FRIDAY folder; null before one is chosen. */
function storageIdentity() {
  try {
    return ipcRenderer.sendSync("state:identity") || null;
  } catch {
    return null;
  }
}

contextBridge.exposeInMainWorld("friday", {
  isDesktop: true,
  version: () => ipcRenderer.invoke("app:version"),
  paths: () => ipcRenderer.invoke("app:paths"),
  getBridgeConfig: () => ipcRenderer.invoke("bridge:config"),

  // Chat is brokered by the main process. The renderer only submits/cancels
  // requests and receives compact stream events; it never runs model work.
  sendChat: (request) => {
    const requestId = request?.requestId || `chat-${Date.now()}-${++chatSequence}`;
    ipcRenderer.send("chat:send", { ...request, requestId });
    return requestId;
  },
  abortChat: (requestId) => ipcRenderer.send("chat:abort", requestId),
  // Deliberate multi-model collaboration (hard task or owner-requested second
  // opinion). Returns every candidate's real answer for the Brain to reconcile.
  parallelChat: (request) => ipcRenderer.invoke("chat:parallel", request),
  onParallelChat: on("chat:parallel-done"),

  onChatDelta: on("chat:delta"),
  onChatTool: on("chat:tool"),
  onChatModelLoading: on("chat:model-loading"),
  onChatToolProposal: on("chat:tool-proposal"),
  onChatDone: on("chat:done"),
  onChatError: on("chat:error"),

  // One shared conversation across devices: turns that arrive from the paired
  // phone are mirrored here so the desktop chat stays in sync live.
  setActiveSession: (sessionId) => ipcRenderer.invoke("session:set-active", sessionId),
  onSessionMessage: on("session:message"),
  onSessionDelta: on("session:delta"),
  onCompanionCognize: on("companion:cognize"),
  companionCognizeAck: (sessionId) => ipcRenderer.invoke("companion:cognize-ack", sessionId),
  companionCognizeDone: (payload) => ipcRenderer.invoke("companion:cognize-done", payload),

  // Boot sequence.
  getBootSteps: () => ipcRenderer.invoke("boot:steps"),
  getBootPlan: () => ipcRenderer.invoke("boot:plan"),
  openBootLogs: () => ipcRenderer.invoke("boot:open-logs"),
  getBootSnapshot: () => ipcRenderer.invoke("boot:snapshot"),
  onBootStep: on("boot:step"),
  onBootProgress: on("boot:progress"),

  // Startup orchestration (scan → services → verify → readiness).
  getStartupState: () => ipcRenderer.invoke("startup:state"),
  runStartup: () => ipcRenderer.invoke("startup:run"),
  onStartupState: on("startup:state"),

  // A speech-to-speech engine on this PC (loopback only; the main process refuses any other address).
  realtimeOpen: (id, url) => ipcRenderer.invoke("realtime:open", id, url),
  realtimeOpenCloud: (id, providerId, model, consent) =>
    ipcRenderer.invoke("realtime:open-cloud", id, providerId, model, consent === true),
  liveTools: () => ipcRenderer.invoke("live:tools"),
  liveToolCall: (wire, args) => ipcRenderer.invoke("live:tool-call", String(wire || ""), args),
  voiceCloudSpeak: (provider, request) =>
    ipcRenderer.invoke("voice-cloud:speak", provider, request),
  voiceCloudTranscribe: (provider, request) =>
    ipcRenderer.invoke("voice-cloud:transcribe", provider, request),
  voiceCloudKeyStatus: () => ipcRenderer.invoke("voice-cloud:key-status"),
  voiceCloudListVoices: (provider) =>
    ipcRenderer.invoke("voice-cloud:list-voices", String(provider || "")),
  voiceStreamOpen: (id, kind, options) =>
    ipcRenderer.invoke("voice-stream:open", id, kind, options),
  voiceStreamSend: (id, message) => ipcRenderer.invoke("voice-stream:send", id, message),
  voiceStreamClose: (id) => ipcRenderer.invoke("voice-stream:close", id),
  onVoiceStreamOpened: on("voice-stream:opened"),
  onVoiceStreamEvent: on("voice-stream:event"),
  onVoiceStreamClosed: on("voice-stream:closed"),
  voiceCloudSaveKey: (provider, key) => ipcRenderer.invoke("voice-cloud:save-key", provider, key),
  realtimeSend: (id, event) => ipcRenderer.invoke("realtime:send", id, event),
  realtimeClose: (id) => ipcRenderer.invoke("realtime:close", id),
  onRealtimeOpened: on("realtime:opened"),
  onRealtimeEvent: on("realtime:event"),
  onRealtimeClosed: on("realtime:closed"),

  // Primary folder: native picker + persisted setting.
  pickFolder: () => ipcRenderer.invoke("workspace:pick"),
  getWorkspaceRoot: () => ipcRenderer.invoke("workspace:get"),
  setWorkspaceRoot: (path) => ipcRenderer.invoke("workspace:set", path),

  // Persisted FRIDAY preferences (settings page + voice configuration).
  getPreferences: () => ipcRenderer.invoke("prefs:get"),
  setPreferences: (value) => ipcRenderer.invoke("prefs:set", value),

  // Background life: the window hides into the tray instead of quitting, so the
  // renderer needs explicit show/hide and one real quit call.
  showWindow: () => ipcRenderer.send("window:show"),
  hideWindow: () => ipcRenderer.send("window:hide"),
  quitApp: () => ipcRenderer.invoke("app:quit"),
  reportVoiceState: (state) => ipcRenderer.send("voice:state", state),
  getTrayVoiceState: () => ipcRenderer.invoke("voice:tray-state"),
  onVoicePause: on("voice:pause"),
  onPttToggle: on("voice:ptt-toggle"),
  setPttShortcut: (on, accelerator) =>
    ipcRenderer.invoke(
      "voice:ptt-shortcut",
      on === true,
      typeof accelerator === "string" ? accelerator : undefined,
    ),
  // Tray menu requests for the voice session: { command: "mute" | "stop-speaking" | "open-voice-settings", muted? }.
  onVoiceTrayCommand: on("voice:tray-command"),

  // Neural voice (edge-tts): free, no key, natural Hindi / Indian-English.
  neuralVoiceStatus: () => ipcRenderer.invoke("voice:neural-status"),
  installNeuralVoice: () => ipcRenderer.invoke("voice:neural-install"),
  listNeuralVoices: () => ipcRenderer.invoke("voice:neural-voices"),
  speakNeural: (payload) => ipcRenderer.invoke("voice:neural-speak", payload),
  speakNeuralPcm: (payload) => ipcRenderer.invoke("voice:neural-speak-pcm", payload),
  // The same clause heard while it is made: frames come through onNeuralPcmFrame, the promise is the end of the stream.
  speakNeuralStream: (payload) => ipcRenderer.invoke("voice:neural-speak-stream", payload),
  onNeuralPcmFrame: on("voice:pcm-frame"),
  cancelNeuralPcm: (payload) => ipcRenderer.invoke("voice:neural-cancel-pcm", payload),
  echoShadow: (payload) => ipcRenderer.invoke("voice:echo-shadow", payload),
  restartTts: () => ipcRenderer.invoke("voice:restart-tts"),
  micAccessStatus: () => ipcRenderer.invoke("voice:mic-access"),
  permissionsReport: (options) => ipcRenderer.invoke("permissions:report", options),
  permissionsOpenPage: (id) => ipcRenderer.invoke("permissions:open-page", id),
  permissionsList: () => ipcRenderer.invoke("permissions:list"),
  permissionsNeeds: (id) => ipcRenderer.invoke("permissions:needs", id),
  permissionsOpen: (id) => ipcRenderer.invoke("permissions:open", id),
  permissionsNotNow: (id) => ipcRenderer.invoke("permissions:not-now", id),
  permissionsFirstRunDone: () => ipcRenderer.invoke("permissions:first-run-done"),
  permissionsClearNotNow: (id) => ipcRenderer.invoke("permissions:clear-not-now", id),
  openMicPrivacySettings: () => ipcRenderer.invoke("voice:open-mic-privacy"),
  duckAudio: (payload) => ipcRenderer.invoke("voice:duck", payload || {}),
  meetingStatus: () => ipcRenderer.invoke("voice:meeting"),
  clearVoiceprint: () => ipcRenderer.invoke("voice:voiceprint-clear"),
  voiceEnrollStatus: () => ipcRenderer.invoke("voice-enroll:status"),
  voiceEnrollSaveSample: (payload) => ipcRenderer.invoke("voice-enroll:save-sample", payload),
  voiceEnrollDeleteSample: (id) => ipcRenderer.invoke("voice-enroll:delete-sample", id),
  voiceEnrollReadSample: (id) => ipcRenderer.invoke("voice-enroll:read-sample", id),
  voiceEnrollBuild: () => ipcRenderer.invoke("voice-enroll:build"),
  voiceEnrollScore: (payload) => ipcRenderer.invoke("voice-enroll:score", payload),
  voiceEnrollClearRecordings: () => ipcRenderer.invoke("voice-enroll:clear-recordings"),
  voiceEnrollForget: () => ipcRenderer.invoke("voice-enroll:forget"),
  voicePrivacyStatus: () => ipcRenderer.invoke("voice-privacy:status"),
  voicePrivacyConsent: () => ipcRenderer.invoke("voice-privacy:consent"),
  voicePrivacySetRetention: (payload) => ipcRenderer.invoke("voice-privacy:set-retention", payload),
  voicePrivacyDeleteAll: () => ipcRenderer.invoke("voice-privacy:delete-all"),
  onVoicePartial: on("voice:partial"),
  onSystemResume: on("system:resume"),
  onSystemSuspend: on("system:suspend"),
  onSystemPressure: on("system:pressure"),
  getSystemPressure: () => ipcRenderer.invoke("system:pressure"),

  // Local voice-model library stored inside the workspace.
  importVoiceModel: (payload) => ipcRenderer.invoke("voice:import", payload),
  removeVoiceModel: (filePath) => ipcRenderer.invoke("voice:remove", filePath),
  listVoiceModels: () => ipcRenderer.invoke("voice:list"),
  // The owner's own voices for FRIDAY, made on this PC from a recording he gives.
  ownVoiceList: () => ipcRenderer.invoke("voice:own-list"),
  ownVoiceCheck: (payload) => ipcRenderer.invoke("voice:own-check", payload),
  ownVoiceMake: (payload) => ipcRenderer.invoke("voice:own-make", payload),
  ownVoiceRename: (payload) => ipcRenderer.invoke("voice:own-rename", payload),
  ownVoiceRemove: (id) => ipcRenderer.invoke("voice:own-remove", id),
  ownVoiceSample: (id) => ipcRenderer.invoke("voice:own-sample", id),
  ownVoiceExport: (id) => ipcRenderer.invoke("voice:own-export", id),
  // Make a voice from words (the optional voice designer kit).
  voiceDesignerStatus: () => ipcRenderer.invoke("voice:designer-status"),
  voiceDesignerDesign: (payload) => ipcRenderer.invoke("voice:designer-design", payload),
  voiceDesignerCancel: () => ipcRenderer.invoke("voice:designer-cancel"),
  voiceDesignerSave: (payload) => ipcRenderer.invoke("voice:designer-save", payload),
  voiceDesignerDrop: () => ipcRenderer.invoke("voice:designer-drop"),
  onVoiceDesigner: on("voice:designer-progress"),
  // One whole turn (hearing, thinking, speaking) without a microphone, with its real times.
  voiceTurnTest: (payload) => ipcRenderer.invoke("voice:turn-test", payload),
  onVoiceTurnTest: on("voice:turn-test-stage"),

  // Durable JSON state per namespace (chat, brain, memory, models, tasks).
  // The identity is read synchronously at bridge creation so the renderer can
  // discard a browser cache that belongs to a different or deleted root.
  storageIdentity: storageIdentity(),
  readAllState: () => ipcRenderer.sendSync("state:all"),
  getState: (namespace) => ipcRenderer.invoke("state:get", namespace),
  // Several namespaces in one round trip: { [namespace]: body | null }.
  getStateMany: (namespaces) => ipcRenderer.invoke("state:getMany", namespaces),
  // Re-validate every component against disk and rewrite the root's registry,
  // integrity and boot records.
  rebuildRootRegistry: () => ipcRenderer.invoke("root:registry"),
  setState: (namespace, value) => ipcRenderer.invoke("state:set", namespace, value),
  scrubState: (namespace, spec) => ipcRenderer.invoke("state:scrub", namespace, spec),
  // The words of a personal-sensitive memory row, sealed with the OS keystore (the row elsewhere is a stub).
  memoryVault: {
    status: () => ipcRenderer.invoke("memory-vault:status"),
    get: (ids) => ipcRenderer.invoke("memory-vault:get", ids),
    set: (id, entry) => ipcRenderer.invoke("memory-vault:set", id, entry),
    remove: (ids) => ipcRenderer.invoke("memory-vault:delete", ids),
  },
  // The nightly memory consolidator's run files: the rows a run touched, before it changed them, and the day's summary.
  memoryConsolidation: {
    write: (kind, name, body) => ipcRenderer.invoke("memory-consolidation:write", kind, name, body),
    read: (kind, name) => ipcRenderer.invoke("memory-consolidation:read", kind, name),
    list: (kind) => ipcRenderer.invoke("memory-consolidation:list", kind),
  },
  // Stop everything reaches the main process at once (the saved copy follows on a delay).
  signalHalted: (halted) => {
    try {
      return ipcRenderer.sendSync("autonomy:halt-sync", halted === true) === true;
    } catch {
      return false;
    }
  },

  // Workspace lifecycle.
  verifyWorkspace: (path) => ipcRenderer.invoke("workspace:verify", path),
  repairWorkspace: (path) => ipcRenderer.invoke("workspace:repair", path),
  scanWorkspace: (force) => ipcRenderer.invoke("workspace:scan", Boolean(force)),
  revealWorkspaceFolder: (relative) => ipcRenderer.invoke("workspace:reveal", relative),

  // Detection (never installs anything on its own).
  detectProviders: () => ipcRenderer.invoke("providers:detect"),
  listOllamaModels: () => ipcRenderer.invoke("providers:ollama-models"),
  detectComponents: () => ipcRenderer.invoke("components:detect"),
  detectHardware: () => ipcRenderer.invoke("hardware:detect"),
  gpuStatus: () => ipcRenderer.invoke("gpu:status"),
  // "Try the graphics card again": forgets the remembered driver strikes (a start that draws in software restarts).
  retryGpu: () => ipcRenderer.invoke("gpu:retry"),
  // The merged GPU state, the saved Graphics/Compute choice, and the buttons that act on them (electron/gpu-manager.cjs).
  gpuState: (options) => ipcRenderer.invoke("gpu:state", options),
  gpuSetMode: (change) => ipcRenderer.invoke("gpu:set-mode", change),
  gpuUseFastCard: () => ipcRenderer.invoke("gpu:use-fast-card"),
  // Whether the window is shown and the PC awake and unlocked: { state, window, suspended, locked, active, seq, at }.
  getVisibility: () => ipcRenderer.invoke("app:visibility"),
  onVisibility: on("app:visibility"),
  startupTimeline: () => ipcRenderer.invoke("startup:timeline"),
  hardwareFacts: (force) => ipcRenderer.invoke("hardware:facts", force === true),
  // The resource governor (electron/resource-governor.cjs): a read-only status and its one-line notices.
  governorStatus: () => ipcRenderer.invoke("governor:status"),
  // Chat and voice runtime control: unload one model, or free memory now (gated in the renderer, halt-checked in main).
  governorEvict: (id, runner) => ipcRenderer.invoke("governor:evict", id, runner),
  governorRelieve: (options) => ipcRenderer.invoke("governor:relieve", options),
  onGovernorNotice: on("governor:notice"),
  detectSensors: () => ipcRenderer.invoke("system:sensors"),
  detectSecurity: () => ipcRenderer.invoke("system:security"),
  detectReliability: () => ipcRenderer.invoke("system:reliability"),
  pcSoftware: (force) => ipcRenderer.invoke("system:software", force === true),
  pcApps: (force) => ipcRenderer.invoke("system:apps", force === true),
  pcPeripherals: (force) => ipcRenderer.invoke("system:peripherals", force === true),
  selfAtlas: () => ipcRenderer.invoke("self:atlas"),
  // The FRIDAY folder: "last", "look" (true reads every file), "map", "whose" (a path), "repair", "tidy" (paths), "undo".
  selfFolder: (op, value) => ipcRenderer.invoke("self:folder", op, value),
  openWindowsSecurity: () => ipcRenderer.invoke("system:open-security"),

  // Live measured telemetry (one shared sampler in the main process).
  systemMetrics: () => ipcRenderer.invoke("system:metrics"),
  subscribeSystemMetrics: () => ipcRenderer.invoke("system:metrics-subscribe"),
  unsubscribeSystemMetrics: () => ipcRenderer.invoke("system:metrics-unsubscribe"),
  onSystemMetrics: on("system:metrics"),

  // Live FRIDAY service health (one shared prober in the main process).
  systemHealth: () => ipcRenderer.invoke("system:health"),
  subscribeSystemHealth: () => ipcRenderer.invoke("system:health-subscribe"),
  unsubscribeSystemHealth: () => ipcRenderer.invoke("system:health-unsubscribe"),
  onSystemHealth: on("system:health"),
  openSource: (url) => ipcRenderer.invoke("components:open-source", url),

  // First-run bootstrap state (<root>/config/first-run.json).
  firstRunState: () => ipcRenderer.invoke("first-run:state"),
  completeFirstRun: (payload) => ipcRenderer.invoke("first-run:complete", payload || {}),

  // Models manager — real Ollama / local-server / cloud operations.
  modelsInventory: () => ipcRenderer.invoke("models:inventory"),
  searchModels: (query, options) =>
    ipcRenderer.invoke("models:search", query || "", options || null),
  aiSuggestModels: (payload) => ipcRenderer.invoke("models:ai-suggest", payload || null),
  testModelProvider: (id, apiKey, options) =>
    ipcRenderer.invoke("models:test-provider", id, apiKey || null, options || null),
  syncModelKnowledge: () => ipcRenderer.invoke("models:sync-catalog"),
  healModelProviders: () => ipcRenderer.invoke("models:heal"),
  previewModelRoute: (prompt, intentHint) =>
    ipcRenderer.invoke("models:preview-route", prompt || "", intentHint || ""),
  setProviderKey: (id, apiKey) => ipcRenderer.invoke("models:set-key", id, apiKey || null),
  setProviderEndpoint: (id, endpoint) =>
    ipcRenderer.invoke("models:set-endpoint", id, endpoint || null),
  providerEndpoints: () => ipcRenderer.invoke("models:endpoints"),
  providerKeys: () => ipcRenderer.invoke("models:keys"),
  providerRegistry: () => ipcRenderer.invoke("providers:registry"),
  sttStatus: (force, localOnly, warm) =>
    ipcRenderer.invoke("voice:stt-status", {
      force: Boolean(force),
      localOnly: typeof localOnly === "boolean" ? localOnly : undefined,
      warm: Boolean(warm),
    }),
  onSttProgress: on("voice:stt-progress"),
  installStt: (options) => ipcRenderer.invoke("voice:stt-install", options),
  restartKernel: (reason) =>
    ipcRenderer.invoke("kernel:restart", reason === "voice-heal" ? "voice-heal" : "manual"),
  transcribe: (payload) => ipcRenderer.invoke("voice:transcribe", payload),
  scoreTurn: (payload) => ipcRenderer.invoke("voice:score-turn", payload || {}),
  cancelTranscribe: (payload) => ipcRenderer.invoke("voice:cancel-transcribe", payload || {}),
  openSttStream: (payload) => ipcRenderer.invoke("voice:stt-stream-open", payload || {}),
  warmSttStream: (payload) => ipcRenderer.invoke("voice:stt-stream-warm", payload || {}),
  feedSttStream: (payload) => ipcRenderer.invoke("voice:stt-stream-feed", payload || {}),
  closeSttStream: (payload) => ipcRenderer.invoke("voice:stt-stream-close", payload || {}),
  wakeEngineStatus: (payload) => ipcRenderer.invoke("voice:wake-status", payload || {}),
  installWakeEngine: () => ipcRenderer.invoke("voice:wake-install"),
  detectWakeWord: (payload) => ipcRenderer.invoke("voice:wake-detect", payload),
  scoreWakeFrames: (payload) => ipcRenderer.invoke("voice:wake-frames", payload),
  verifyVoiceRuntime: (payload) => ipcRenderer.invoke("voice:verify", payload || {}),
  repairVoice: (request) => ipcRenderer.invoke("voice:repair", request || {}),
  // Retry on GPU: clears the speech card block and warms the ear on the card again (no microphone).
  retrySpeechGpu: () => ipcRenderer.invoke("voice:retry-gpu"),
  // The ear's named facts now (model, device, stage, card block): no probe and no load.
  earFacts: () => ipcRenderer.invoke("voice:ear-facts"),
  cancelVoiceRepair: () => ipcRenderer.invoke("voice:repair-cancel"),
  voiceBudget: () => ipcRenderer.invoke("voice:budget"),
  voiceModeStatus: () => ipcRenderer.invoke("voice:mode-status"),
  ownEar: (name) => ipcRenderer.invoke("voice:own-ear", name || ""),
  restoreVoiceModel: (id) => ipcRenderer.invoke("voice:restore", String(id || "")),
  modelRouteMode: () => ipcRenderer.invoke("models:route-mode"),
  modelQualityTarget: () => ipcRenderer.invoke("models:quality-target"),
  modelRouteStrategy: () => ipcRenderer.invoke("models:route-strategy"),
  modelManualFallback: () => ipcRenderer.invoke("models:manual-fallback"),
  modelVoiceRoute: () => ipcRenderer.invoke("models:voice-route"),
  setModelVoiceRoute: (value) => ipcRenderer.invoke("models:set-voice-route", value || {}),
  pcModelPlan: () => ipcRenderer.invoke("models:pc-plan"),
  modelSelection: () => ipcRenderer.invoke("models:selection"),
  modelAllowlist: () => ipcRenderer.invoke("models:allowlist"),
  modelBudget: () => ipcRenderer.invoke("models:budget"),
  networkStatus: (force) => ipcRenderer.invoke("system:network", force),

  setModelRouteMode: (mode) => ipcRenderer.invoke("models:set-route-mode", mode),
  setModelQualityTarget: (value) => ipcRenderer.invoke("models:set-quality-target", value),
  setModelRouteStrategy: (value) => ipcRenderer.invoke("models:set-route-strategy", value),
  setModelManualFallback: (value) => ipcRenderer.invoke("models:set-manual-fallback", value),
  setModelSelection: (ids) => ipcRenderer.invoke("models:set-selection", ids),
  keepLoadedModels: () => ipcRenderer.invoke("models:keep-loaded"),
  setKeepLoadedModels: (ids) => ipcRenderer.invoke("models:set-keep-loaded", ids),
  modelIdleMinutes: () => ipcRenderer.invoke("models:idle-minutes"),
  setModelIdleMinutes: (minutes) => ipcRenderer.invoke("models:set-idle-minutes", minutes),
  setModelIdlePolicy: (policy) => ipcRenderer.invoke("models:set-idle-policy", policy),
  startCapability: (id) => ipcRenderer.invoke("capabilities:start", id),
  stopCapability: (id) => ipcRenderer.invoke("capabilities:stop", id),
  prewarmModel: (payload) => ipcRenderer.invoke("models:prewarm", payload),
  setModelAllowlist: (value) => ipcRenderer.invoke("models:set-allowlist", value || {}),
  setModelBudget: (value) => ipcRenderer.invoke("models:set-budget", value || {}),
  recordSpend: (event) => ipcRenderer.invoke("models:record-spend", event || {}),
  providerModeReadiness: (mode) => ipcRenderer.invoke("providers:mode-readiness", mode || null),
  showModel: (model) => ipcRenderer.invoke("models:show", model),
  runningModels: () => ipcRenderer.invoke("models:running"),
  pullModel: (model, jobId) => ipcRenderer.invoke("models:pull", model, jobId || null),
  downloadModel: (payload) => ipcRenderer.invoke("models:download", payload || {}),
  pickModelFiles: (mode) => ipcRenderer.invoke("models:pick-files", mode || "file"),
  inspectModelImport: (paths) => ipcRenderer.invoke("models:inspect-import", paths || []),
  importModel: (payload) => ipcRenderer.invoke("models:import", payload || {}),
  removeModelImport: (payload) => ipcRenderer.invoke("models:remove-import", payload || {}),
  onModelImportProgress: on("models:import-progress"),
  // A dropped file's real path (the File object carries none inside the page).
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  listTransfers: () => ipcRenderer.invoke("models:transfers"),
  checkLauncherRelease: (id) => ipcRenderer.invoke("models:check-launcher", id || ""),
  transferModel: (jobId, action) => ipcRenderer.invoke("models:transfer", jobId, action),
  cancelModelJob: (jobId) => ipcRenderer.invoke("models:cancel", jobId),
  removeModel: (model, opts) => ipcRenderer.invoke("models:remove", model, opts),
  unloadModel: (model) => ipcRenderer.invoke("models:unload", model),
  probeModel: (model, prompt) => ipcRenderer.invoke("models:run-probe", model, prompt || null),
  routableModels: (force) => ipcRenderer.invoke("models:routable", Boolean(force)),
  catalogueStatus: () => ipcRenderer.invoke("models:catalogue-status"),
  catalogueRefresh: () => ipcRenderer.invoke("models:catalogue-refresh"),
  knowledgeStatus: () => ipcRenderer.invoke("models:knowledge-status"),
  verifyCapabilities: (modelId) => ipcRenderer.invoke("models:verify-capabilities", modelId || ""),
  // Dynamic registry for the chat model selector: free/paid classified, with
  // live health. API keys never cross this bridge — only model metadata does.
  modelRegistry: (force) => ipcRenderer.invoke("models:registry", Boolean(force)),
  modelUsagePolicy: () => ipcRenderer.invoke("models:policy"),
  setModelUsagePolicy: (policy) => ipcRenderer.invoke("models:set-policy", policy),
  // Billing safety — paid AI usage is locked in the main process by default.
  billingPolicy: () => ipcRenderer.invoke("billing:get"),
  setBillingPolicy: (patch) => ipcRenderer.invoke("billing:set", patch || {}),
  grantPaidUsage: (scope) => ipcRenderer.invoke("billing:grant", scope),
  setPaidKillSwitch: (on) => ipcRenderer.invoke("billing:kill-switch", Boolean(on)),
  providerAccessTiers: () => ipcRenderer.invoke("providers:access"),
  setProviderAccessTier: (id, tier, declaration) =>
    ipcRenderer.invoke("providers:set-access", id, tier, declaration || null),
  // Live billing + kernel-sync pushes, so the UI reflects a router decision the
  // moment it happens instead of on the next poll.
  onBillingState: on("models:billing"),
  onBillingBlocked: on("models:billing-blocked"),
  // Privacy / data-egress firewall — nothing leaves this PC without a fresh
  // confirmation, and the renderer can show what was asked and what was decided.
  privacyLastEgress: () => ipcRenderer.invoke("privacy:last"),
  classifyContent: (text) => ipcRenderer.invoke("privacy:classify", String(text || "")),
  onEgressPending: on("privacy:egress-pending"),
  onEgressDecided: on("privacy:egress-decided"),
  onKernelModelSync: on("models:kernel-sync"),

  // Connectivity graph — how every feature is wired to FRIDAY right now.
  connectivityGraph: () => ipcRenderer.invoke("connectivity:graph"),
  refreshConnectivity: () => ipcRenderer.invoke("connectivity:refresh"),
  onConnectivityChanged: on("connectivity:changed"),

  modelHealthState: () => ipcRenderer.invoke("models:health-state"),
  modelLiveStatus: () => ipcRenderer.invoke("models:live-status"),
  resetModelUsage: (modelId) => ipcRenderer.invoke("models:usage-reset", modelId || null),
  syncKernelModels: (force) => ipcRenderer.invoke("models:sync-kernel", Boolean(force)),
  selectModels: (task, preferred) =>
    ipcRenderer.invoke("models:select", task || "chat", preferred || []),
  modelHealth: (modelId) => ipcRenderer.invoke("models:health", modelId),
  modelEngines: () => ipcRenderer.invoke("models:engines"),
  startModelEngine: (id, selectedModel) =>
    ipcRenderer.invoke("models:engine-start", id, selectedModel || null),
  stopModelEngine: (id) => ipcRenderer.invoke("models:engine-stop", id),
  localModelStatus: () => ipcRenderer.invoke("models:local-status"),
  // Which runner serves each local model now, and "Try again" on one; never the key or the address of a server.
  runnersState: () => ipcRenderer.invoke("runners:state"),
  retryRunner: (tag) => ipcRenderer.invoke("runners:retry", { tag }),
  chooseRunner: (tag, runner) => ipcRenderer.invoke("runners:choose", { tag, runner }),
  onRunnersChanged: on("runners:changed"),
  // FRIDAY Core status (variant, installed, running, ready); never the key, port or endpoint.
  brainCoreStatus: () => ipcRenderer.invoke("brain:core-status"),
  llmEngineState: (payload) => ipcRenderer.invoke("llm-engine:state", payload),
  llmEngineBench: (payload) => ipcRenderer.invoke("llm-engine:bench", payload),
  generateImage: (payload) => ipcRenderer.invoke("image:generate", payload),
  rerankTexts: (payload) => ipcRenderer.invoke("memory:rerank-texts", payload),
  comfyuiStatus: () => ipcRenderer.invoke("comfyui:status"),
  comfyuiRun: (workflow) => ipcRenderer.invoke("comfyui:run", workflow),

  // Non-streaming kernel calls (chat history, memory, code runner).
  kernel: (method, params) => ipcRenderer.invoke("kernel:rpc", method, params || {}),
  // Owner permission policy for risky tools (allow / ask / deny per tool).
  toolPolicy: () => ipcRenderer.invoke("permissions:tool-policy"),
  setToolPolicy: (name, decision) =>
    ipcRenderer.invoke("permissions:set-tool-policy", name, decision),
  companionEnabled: () => ipcRenderer.invoke("companion:get"),
  setCompanionEnabled: (enabled) => ipcRenderer.invoke("companion:set", Boolean(enabled)),
  // One feature registry → the phone menu mirrors the desktop sidebar.
  publishCompanionFeatures: (payload) =>
    ipcRenderer.invoke("companion:publish-features", payload || []),
  companionRemote: () => ipcRenderer.invoke("companion:remote-get"),
  setCompanionRemote: (enabled) => ipcRenderer.invoke("companion:remote-set", Boolean(enabled)),

  // Plugins — shipped catalog from appRoot plus workspace packs. Enable is
  // capabilities.json (same store as the Plugins page). Hooks dispatch through
  // plugins:dispatch with capabilityRoots().
  listPlugins: () => ipcRenderer.invoke("plugins:list"),
  checkPluginUpdates: () => ipcRenderer.invoke("plugins:check-updates"),
  pluginInsights: () => ipcRenderer.invoke("plugins:insights"),
  loadPlugin: (id) => ipcRenderer.invoke("plugins:load", id),
  reloadPlugin: (id) => ipcRenderer.invoke("plugins:reload", id),
  unloadPlugin: (id) => ipcRenderer.invoke("plugins:unload", id),
  setPluginEnabled: (id, enabled) => ipcRenderer.invoke("plugins:set-enabled", id, enabled),
  // What a plugin may ask for and hear (one table each), and the owner's yes to what one asks.
  pluginFacts: () => ipcRenderer.invoke("plugins:facts"),
  grantPlugin: (id, allowed) => ipcRenderer.invoke("plugins:grant", id, allowed === true),
  invokePlugin: (id, command, args) => ipcRenderer.invoke("plugins:invoke", id, command, args),
  pluginTools: () => ipcRenderer.invoke("plugins:tools"),
  dispatchPluginHooks: (hook, payload, options) =>
    ipcRenderer.invoke("plugins:dispatch", hook, payload || {}, options || {}),
  onPluginEvent: on("plugin:event"),

  // Telemetry for the Diagnostics/Logs pages.
  telemetrySnapshot: () => ipcRenderer.invoke("telemetry:snapshot"),
  telemetryClear: () => ipcRenderer.invoke("telemetry:clear"),
  telemetryFiles: () => ipcRenderer.invoke("telemetry:files"),
  telemetryReadFile: (rel) => ipcRenderer.invoke("telemetry:read-file", rel),

  // Updates — always confirmed by the user before anything is applied.
  checkUpdates: () => ipcRenderer.invoke("updates:check"),
  applyUpdate: (update) => ipcRenderer.invoke("updates:apply", update),
  rollbackUpdate: (entry) => ipcRenderer.invoke("updates:rollback", entry),
  onUpdateProgress: on("updates:progress"),
  confirmRestart: (reason) => ipcRenderer.invoke("app:confirm-restart", reason),
  restartApp: (reason) => ipcRenderer.invoke("app:restart", reason),
  shutdownApp: (reason) => ipcRenderer.invoke("app:shutdown", reason),
  lifecyclePreview: () => ipcRenderer.invoke("app:lifecycle-preview"),
  uninstallInfo: () => ipcRenderer.invoke("app:uninstall-info"),
  uninstallApp: (mode) => ipcRenderer.invoke("app:uninstall", { mode }),
  restartState: () => ipcRenderer.invoke("app:restart-state"),
  onRestartRequired: on("app:restart-required"),

  // Import — stage a FRIDAY ZIP/folder, review the diff, then apply or roll back.
  pickImportZip: () => ipcRenderer.invoke("import:pick-zip"),
  pickImportFolder: () => ipcRenderer.invoke("import:pick-folder"),
  stageImportBytes: (name, bytes) => ipcRenderer.invoke("import:stage-bytes", name, bytes),
  stageImportFile: (id, relative, bytes) =>
    ipcRenderer.invoke("import:stage-file", id, relative, bytes),
  downloadImport: (url, name, token) => ipcRenderer.invoke("import:download", url, name, token),
  scanImport: (source) => ipcRenderer.invoke("import:scan", source),
  verifyImport: (scan) => ipcRenderer.invoke("import:verify", scan),
  inspectImport: (scan) => ipcRenderer.invoke("import:inspect", scan),
  repairImport: (scan, wanted) => ipcRenderer.invoke("import:repair", scan, wanted),
  verifyImportPacks: (scan) => ipcRenderer.invoke("import:verify-packs", scan),
  applyImport: (scan, options) => ipcRenderer.invoke("import:apply", scan, options),
  rollbackImport: (backup) => ipcRenderer.invoke("import:rollback", backup),
  revealImport: (target) => ipcRenderer.invoke("import:reveal", target),
  onImportProgress: on("import:progress"),

  // GitHub update source — FRIDAY's own repo (private supported) as a feed.
  githubConfig: () => ipcRenderer.invoke("github:config"),
  githubSetConfig: (patch) => ipcRenderer.invoke("github:set-config", patch),
  githubTest: (override) => ipcRenderer.invoke("github:test", override),
  githubConnection: (refresh) => ipcRenderer.invoke("github:connection", refresh === true),

  githubCheck: (override) => ipcRenderer.invoke("github:check", override),
  githubPull: (ref, options) => ipcRenderer.invoke("github:pull", ref, options),
  githubRecord: (payload) => ipcRenderer.invoke("github:record", payload),
  githubDownloadInstaller: (asset) => ipcRenderer.invoke("github:download-installer", asset),
  githubCancelDownload: () => ipcRenderer.invoke("github:cancel-download"),
  // Safe update — verify, back up, install, then health-check / roll back.
  githubInstallUpdate: (payload) => ipcRenderer.invoke("github:install-update", payload),
  githubUpdateState: (ack) =>
    ipcRenderer.invoke(
      "github:update-state",
      ack === true ? true : ack === "result" ? "result" : false,
    ),
  githubRollback: (backup) => ipcRenderer.invoke("github:rollback", backup),
  githubRunPreviousInstaller: () => ipcRenderer.invoke("github:run-previous-installer"),
  githubPortableCopies: () => ipcRenderer.invoke("github:portable-copies"),
  githubPortablePrune: (files) => ipcRenderer.invoke("github:portable-prune", { files }),
  githubTokenTest: (override) => ipcRenderer.invoke("github:token-test", override),
  // Update the whole FRIDAY folder from GitHub (the engine of `npm run update:root`, in a worker).
  rootUpdateStatus: () => ipcRenderer.invoke("root-update:status"),
  rootUpdateCheck: (payload) => ipcRenderer.invoke("root-update:check", payload),
  rootUpdateApply: (payload) => ipcRenderer.invoke("root-update:apply", payload),
  rootUpdatePickZip: () => ipcRenderer.invoke("root-update:pick-zip"),
  rootUpdateBuild: () => ipcRenderer.invoke("root-update:build"),
  rootUpdateCancel: () => ipcRenderer.invoke("root-update:cancel"),
  rootUpdateUndo: (payload) => ipcRenderer.invoke("root-update:undo", payload),
  rootUpdateRetrySetup: () => ipcRenderer.invoke("root-update:retry-setup"),
  rootUpdateSnapshots: () => ipcRenderer.invoke("root-update:snapshots"),
  rootUpdateRemoveSnapshot: (payload) => ipcRenderer.invoke("root-update:remove-snapshot", payload),
  rootUpdateTrustFolder: () => ipcRenderer.invoke("root-update:trust-folder"),
  onRootUpdateProgress: on("root-update:progress"),
  // An installed FRIDAY's background look at its folder: the build is older than the folder, or GitHub moved on.
  onRootUpdateStale: on("root-update:stale"),
  // Source push — development only, and only when the owner asks for it.
  githubSourceStatus: () => ipcRenderer.invoke("github:source-status"),
  githubSourceSync: () => ipcRenderer.invoke("github:source-sync"),
  githubPushSource: (input) => ipcRenderer.invoke("github:push-source", input),
  githubPushAndSync: (input) => ipcRenderer.invoke("github:push-and-sync", input),

  // Release control — reads plus one explicit "start the GitHub workflow" call.
  githubReleases: (override) => ipcRenderer.invoke("github:releases", override),
  githubInstallerBundles: (override) => ipcRenderer.invoke("github:installer-bundles", override),
  githubListReleases: (query) => ipcRenderer.invoke("github:list-releases", query),
  githubDownloadAsset: (input) => ipcRenderer.invoke("github:download-asset", input),
  githubApplySourceZip: (input) => ipcRenderer.invoke("github:apply-source-zip", input),
  githubCheckState: () => ipcRenderer.invoke("github:check-state"),
  githubAnalyze: (override) => ipcRenderer.invoke("github:analyze", override),
  githubDispatchRelease: (input) => ipcRenderer.invoke("github:dispatch-release", input),
  githubReleaseStatus: (override) => ipcRenderer.invoke("github:release-status", override),
  githubDispatchTestBuild: (input) => ipcRenderer.invoke("github:dispatch-test-build", input),
  githubReleaseRuns: (override) => ipcRenderer.invoke("github:release-runs", override),

  githubHubConnections: () => ipcRenderer.invoke("github:hub-connections"),
  githubHubAddConnection: (payload) => ipcRenderer.invoke("github:hub-add-connection", payload),
  githubHubRemoveConnection: (id) => ipcRenderer.invoke("github:hub-remove-connection", id),
  githubHubSelectConnection: (id) => ipcRenderer.invoke("github:hub-select-connection", id),
  githubHubTestConnection: (id) => ipcRenderer.invoke("github:hub-test-connection", id),
  githubHubWorkflows: () => ipcRenderer.invoke("github:hub-workflows"),
  githubHubDispatchWorkflow: (payload) =>
    ipcRenderer.invoke("github:hub-dispatch-workflow", payload),
  githubHubReleases: () => ipcRenderer.invoke("github:hub-releases"),
  githubCreateRepo: (payload) => ipcRenderer.invoke("github:create-repo", payload),
  githubPackagePush: (payload) => ipcRenderer.invoke("github:package-push", payload),

  onGithubUpdate: on("github:update-available"),
  onGithubConnection: on("github:connection"),
  onGithubUpdateHealth: on("github:update-health"),
  onGithubDownloadProgress: on("github:download-progress"),

  // Friday Hub · development / repo control.
  devWorkspace: () => ipcRenderer.invoke("dev:workspace"),
  devDiff: (file) => ipcRenderer.invoke("dev:diff", file),
  devValidate: (payload) => ipcRenderer.invoke("dev:validate", payload),
  devBranch: (payload) => ipcRenderer.invoke("dev:branch", payload),
  devPublish: (payload) => ipcRenderer.invoke("dev:publish", payload),
  devOpenPullRequest: (payload) => ipcRenderer.invoke("dev:open-pr", payload),
  devPullRequests: () => ipcRenderer.invoke("dev:pull-requests"),
  devChangeSets: () => ipcRenderer.invoke("dev:change-sets"),
  devQueueChangeSet: (entry) => ipcRenderer.invoke("dev:queue-change-set", entry),
  devUpdateChangeSet: (id, patch) => ipcRenderer.invoke("dev:update-change-set", id, patch),
  devRemoveChangeSet: (id) => ipcRenderer.invoke("dev:remove-change-set", id),
  devHistory: (payload) => ipcRenderer.invoke("dev:history", payload),
  devMergedPullRequests: () => ipcRenderer.invoke("dev:merged-prs"),
  devCommit: (sha) => ipcRenderer.invoke("dev:commit", sha),
  devRestorePreview: (sha) => ipcRenderer.invoke("dev:restore-preview", sha),
  devRevertCommit: (payload) => ipcRenderer.invoke("dev:revert-commit", payload),
  devRestoreCommit: (payload) => ipcRenderer.invoke("dev:restore-commit", payload),
  devCheckoutBranch: (payload) => ipcRenderer.invoke("dev:checkout-branch", payload),
  devListFiles: () => ipcRenderer.invoke("dev:list-files"),
  devReadFile: (file) => ipcRenderer.invoke("dev:read-file", file),
  devWriteFile: (payload) => ipcRenderer.invoke("dev:write-file", payload),
  devCommitFiles: (payload) => ipcRenderer.invoke("dev:commit-files", payload),
  onDevValidateProgress: on("dev:validate-progress"),

  // Friday Hub workbench — inspect, preview, edit and adopt a staged import.
  hubFiles: (scanId) => ipcRenderer.invoke("hub:files", scanId),
  hubRead: (scanId, file) => ipcRenderer.invoke("hub:read", scanId, file),
  hubWrite: (scanId, file, content) => ipcRenderer.invoke("hub:write", scanId, file, content),
  hubAnalyze: (scanId) => ipcRenderer.invoke("hub:analyze", scanId),
  hubExtract: (scanId, groups) => ipcRenderer.invoke("hub:extract", scanId, groups),
  hubWorkbench: (scanId, name) => ipcRenderer.invoke("hub:workbench", scanId, name),

  // Builds — FRIDAY identity uses scripts\build-windows.cmd; other apps use
  // the local factory (zip / this-project electron-builder). Never git-push.
  startBuild: (kind, options) => ipcRenderer.invoke("build:start", kind, options),
  cancelBuild: (id) => ipcRenderer.invoke("build:cancel", id),
  activeBuilds: () => ipcRenderer.invoke("build:active"),
  buildArtifacts: () => ipcRenderer.invoke("build:artifacts"),
  revealArtifact: (file) => ipcRenderer.invoke("build:reveal", file),
  buildRoot: () => ipcRenderer.invoke("build:root"),
  pickBuildRoot: () => ipcRenderer.invoke("build:pick-root"),
  factoryInspect: (dir) => ipcRenderer.invoke("factory:inspect", dir),
  factoryPickSource: () => ipcRenderer.invoke("factory:pick-source"),
  factoryKeep: (file) => ipcRenderer.invoke("factory:keep", file),
  factorySaveAs: (file) => ipcRenderer.invoke("factory:save-as", file),
  factoryInstallExe: (file) => ipcRenderer.invoke("factory:install-exe", file),
  factoryListKept: () => ipcRenderer.invoke("factory:list-kept"),
  onBuildProgress: on("build:progress"),

  // Self-maintenance — architecture index, impact verdicts, sandbox-verified
  // apply, and rollback. Every call reflects real files and real processes.
  // Environment / dependency registry (shared with browser mode).
  envRegistry: () => ipcRenderer.invoke("env:registry"),
  envRefresh: () => ipcRenderer.invoke("env:refresh"),
  envRepair: (id) => ipcRenderer.invoke("env:repair", id || null),
  envReadiness: () => ipcRenderer.invoke("env:readiness"),
  onEnvRepaired: on("env:repaired"),

  selfState: () => ipcRenderer.invoke("self:state"),
  selfIndex: (rebuild) => ipcRenderer.invoke("self:index", Boolean(rebuild)),
  selfScan: () => ipcRenderer.invoke("self:scan"),
  selfApply: (id, mode) => ipcRenderer.invoke("self:apply", { id, mode }),
  selfRollback: (backup) => ipcRenderer.invoke("self:rollback", backup),
  selfVerify: (areas) => ipcRenderer.invoke("self:verify", { areas }),

  selfHealth: () => ipcRenderer.invoke("self:health"),
  finetuneState: () => ipcRenderer.invoke("finetune:state"),
  finetuneProbe: () => ipcRenderer.invoke("finetune:probe"),
  finetuneStart: (job) => ipcRenderer.invoke("finetune:start", job),
  finetuneStartEmbed: (job) => ipcRenderer.invoke("finetune:startEmbed", job),
  finetuneCancel: () => ipcRenderer.invoke("finetune:cancel"),
  finetuneAdapters: () => ipcRenderer.invoke("finetune:adapters"),
  finetuneActivate: (id) => ipcRenderer.invoke("finetune:activate", id),
  finetuneRemove: (id) => ipcRenderer.invoke("finetune:remove", id),
  onFinetuneRun: on("finetune:run"),
  onFinetuneActive: on("finetune:active"),
  onFinetuneDue: on("finetune:due"),
  // Read-only reads of FRIDAY's own project source (no write counterpart).
  selfReadSource: (relative) => ipcRenderer.invoke("self:read-source", relative),
  selfListSource: (relative) => ipcRenderer.invoke("self:list-source", relative),
  pullReminders: () => ipcRenderer.invoke("reminders:pull"),
  settleReminder: (id, change) => ipcRenderer.invoke("reminders:settle", String(id || ""), change),
  selfSearchSource: (query, options) => ipcRenderer.invoke("self:search-source", query, options),
  onSelfIndex: on("self:index"),
  onSelfImpact: on("self:impact"),
  onSelfProgress: on("self:progress"),
  onSelfRecord: on("self:record"),
  onHotReload: on("workspace:hot-reload"),

  // Capability discovery — manifest-driven agents/skills/tools/modules/
  // plugins/workflows/models, shipped and user-installed.
  // With `{ since }` the answer is "same" or the cards that changed; the full items come from capabilityDetail.
  listCapabilities: (ask) => ipcRenderer.invoke("capabilities:list", ask),
  capabilityDetail: (ids) =>
    ipcRenderer.invoke("capabilities:detail", Array.isArray(ids) ? ids : []),
  setCapabilityEnabled: (id, enabled) =>
    ipcRenderer.invoke("capabilities:set-enabled", id, enabled),
  // Many switches in one write: [{ id, enabled, explicit? }] → { ok, applied, refused }.
  setCapabilitiesEnabled: (changes) =>
    ipcRenderer.invoke("capabilities:set-enabled-many", Array.isArray(changes) ? changes : []),
  reloadCapabilities: () => ipcRenderer.invoke("capabilities:reload"),
  resetBuiltinCapability: (id) => ipcRenderer.invoke("capabilities:reset-builtin", id),
  installCapability: (pack) => ipcRenderer.invoke("capabilities:install", pack),
  // `data` is "keep" or "remove" for what it saved for the owner; `undo` of the answer brings the item back.
  uninstallCapability: (id, options) =>
    ipcRenderer.invoke("capabilities:uninstall", id, options || {}),
  undoUninstallCapability: (undo) => ipcRenderer.invoke("capabilities:undo-uninstall", undo || {}),
  installCapabilityFromUrl: (url, tree) =>
    ipcRenderer.invoke("capabilities:install-url", url, tree),
  installCapabilityFromFile: (tree) => ipcRenderer.invoke("capabilities:install-file", tree),
  installCapabilityFromGithub: (tree, url) =>
    ipcRenderer.invoke("capabilities:install-github", tree, url),
  installSkillZip: () => ipcRenderer.invoke("capabilities:install-skill-zip"),
  installSkillFolder: () => ipcRenderer.invoke("capabilities:install-skill-folder"),
  installSkillGit: (url) => ipcRenderer.invoke("capabilities:install-skill-git", url),
  installToolZip: () => ipcRenderer.invoke("capabilities:install-tool-zip"),
  installToolFolder: () => ipcRenderer.invoke("capabilities:install-tool-folder"),
  installToolGit: (url) => ipcRenderer.invoke("capabilities:install-tool-git", url),
  installAgentZip: () => ipcRenderer.invoke("capabilities:install-agent-zip"),
  installAgentFolder: () => ipcRenderer.invoke("capabilities:install-agent-folder"),
  installAgentGit: (url) => ipcRenderer.invoke("capabilities:install-agent-git", url),
  installModuleZip: () => ipcRenderer.invoke("capabilities:install-module-zip"),
  installModuleFolder: () => ipcRenderer.invoke("capabilities:install-module-folder"),
  installModuleGit: (url) => ipcRenderer.invoke("capabilities:install-module-git", url),
  installPluginZip: () => ipcRenderer.invoke("capabilities:install-plugin-zip"),
  installPluginFolder: () => ipcRenderer.invoke("capabilities:install-plugin-folder"),
  installPluginGit: (url) => ipcRenderer.invoke("capabilities:install-plugin-git", url),
  installWorkflowZip: () => ipcRenderer.invoke("capabilities:install-workflow-zip"),
  installWorkflowFolder: () => ipcRenderer.invoke("capabilities:install-workflow-folder"),
  installWorkflowGit: (url) => ipcRenderer.invoke("capabilities:install-workflow-git", url),
  // Test-before-enable: re-run the real sandbox smoke test for one pack.
  verifyCapability: (id) => ipcRenderer.invoke("capabilities:verify", id),
  onCapabilitiesChanged: on("capabilities:changed"),
  onCapabilityVerifying: on("capabilities:verifying"),
  onCapabilityVerified: on("capabilities:verified"),
  // The prompt library, and packs (sets of capabilities behind one switch). A file dialog may be part of a pack request.
  listPrompts: () => ipcRenderer.invoke("prompts:list"),
  runPrompt: (op, input) => ipcRenderer.invoke("prompts:run", String(op || ""), input || {}),
  onPromptsChanged: on("prompts:changed"),
  listPacks: () => ipcRenderer.invoke("packs:list"),
  runPack: (op, input) => ipcRenderer.invoke("packs:run", String(op || ""), input || {}),
  onPacksChanged: on("packs:changed"),

  // External service connectors — credentials never cross this boundary.
  listConnectors: () => ipcRenderer.invoke("connectors:list"),
  connectConnector: (id, values) => ipcRenderer.invoke("connectors:connect", id, values),
  disconnectConnector: (id) => ipcRenderer.invoke("connectors:disconnect", id),
  verifyConnector: (id) => ipcRenderer.invoke("connectors:verify", id),
  callConnector: (id, action, params, by) =>
    ipcRenderer.invoke("connectors:call", id, action, params, by),
  setConnectorUnattended: (id, value) => ipcRenderer.invoke("connectors:unattended", id, value),
  channels: (payload) => ipcRenderer.invoke("connectors:channels", payload || {}),
  onChannelEvent: on("connectors:channel-event"),
  startOAuthConnector: (id, values) => ipcRenderer.invoke("connectors:oauth-start", id, values),
  sendConnectorPhoneCode: (id, values) => ipcRenderer.invoke("connectors:phone-send", id, values),
  confirmConnectorPhoneCode: (id, values) =>
    ipcRenderer.invoke("connectors:phone-confirm", id, values),
  onConnectorsChanged: on("connectors:changed"),
  listMcpServers: () => ipcRenderer.invoke("connectors:mcp-servers"),
  pendingMcpTools: () => ipcRenderer.invoke("connectors:mcp-pending"),
  approveMcpTool: (id, tool, seen) => ipcRenderer.invoke("connectors:mcp-approve", id, tool, seen),
  refreshMcpCatalog: (id) => ipcRenderer.invoke("connectors:mcp-refresh", id),
  saveMcpServer: (server, secrets) => ipcRenderer.invoke("connectors:mcp-save", server, secrets),
  removeMcpServer: (id) => ipcRenderer.invoke("connectors:mcp-remove", id),
  mcpServerTools: (id) => ipcRenderer.invoke("connectors:mcp-tools", id),
  setMcpTools: (id, names, on) => ipcRenderer.invoke("connectors:mcp-tools-set", id, names, on),
  mcpServerExtras: (id) => ipcRenderer.invoke("connectors:mcp-extras", id),
  readMcpExtra: (id, wanted) => ipcRenderer.invoke("connectors:mcp-extra-read", id, wanted),
  mcpToolExposure: (options) => ipcRenderer.invoke("connectors:mcp-exposure", options),
  mcpDesk: (payload) => ipcRenderer.invoke("mcp:desk", payload || {}),

  // Setup & Doctor — real diagnostics and guarded repairs.
  runDiagnostics: (options) => ipcRenderer.invoke("doctor:run", options || {}),
  reportCspViolation: (entry) => ipcRenderer.invoke("doctor:csp-report", entry || {}),
  cspReport: () => ipcRenderer.invoke("doctor:csp"),
  applyDiagnosticFix: (id) => ipcRenderer.invoke("doctor:fix", id),
  rollbackDiagnosticFix: (entries) => ipcRenderer.invoke("doctor:rollback", entries),
  exportDiagnostics: (report) => ipcRenderer.invoke("doctor:export", report),
  onDiagnosticFixProgress: on("doctor:fix-progress"),

  // Install Manager — real detection and background install jobs.
  detectTools: (force) => ipcRenderer.invoke("tools:detect", Boolean(force)),
  toolServices: () => ipcRenderer.invoke("tools:services"),
  toolServiceAction: (id, op) => ipcRenderer.invoke("tools:service", id, op),
  setToolServiceIdle: (minutes) => ipcRenderer.invoke("tools:service-idle", minutes),
  onToolServicesChanged: on("tools:services-changed"),
  latestToolVersions: (force) => ipcRenderer.invoke("tools:latest", Boolean(force)),
  // The root index (inventory.json): every item setup and the app installed, with setup's record of each.
  inventoryRead: (force) => ipcRenderer.invoke("inventory:read", Boolean(force)),
  // The Install Manager catalogue: fit, installed and latest version, update status per row.
  installerCatalog: () => ipcRenderer.invoke("installer:catalog"),
  refreshInstallerCatalog: () => ipcRenderer.invoke("installer:refresh"),
  // Main says the catalogue's inputs changed (a forced scan, a forced newest read, an update): ask installerCatalog again.
  onInstallerCatalogChanged: on("installer:catalog-changed"),
  updateInstallerRow: (request) => ipcRenderer.invoke("installer:update", request),
  // "Use local builds": copy verified models a build on this PC already made into the FRIDAY folder.
  adoptLocalBuilds: () => ipcRenderer.invoke("installer:adopt-local"),
  runToolJob: (job) => ipcRenderer.invoke("tools:run", job),
  cancelToolJob: (job) => ipcRenderer.invoke("tools:cancel", job),
  // "Open folder": main opens the folder its own last scan found for the row, inside a known home only.
  toolsReveal: (pkg) => ipcRenderer.invoke("tools:reveal", String(pkg || "")),
  listToolExtensions: () => ipcRenderer.invoke("tools:extensions"),
  addToolExtension: (entry) => ipcRenderer.invoke("tools:extension-add", entry),
  removeToolExtension: (id) => ipcRenderer.invoke("tools:extension-remove", id),
  activeToolJobs: () => ipcRenderer.invoke("tools:active-jobs"),
  onToolProgress: on("tools:progress"),

  // FRIDAY's own browser.
  webSearch: (query, limit) => ipcRenderer.invoke("browser:search", query, limit || 8),
  webOpen: (url, options) => ipcRenderer.invoke("browser:open", url, options || {}),
  webDownload: (url, name) => ipcRenderer.invoke("browser:download", url, name || null),
  webScreenshot: (url) => ipcRenderer.invoke("browser:screenshot", url),
  webHistory: (limit) => ipcRenderer.invoke("browser:history", limit || 40),
  webInteract: (payload) => ipcRenderer.invoke("browser:interact", payload || {}),
  extractDocument: (payload) => ipcRenderer.invoke("documents:extract", payload || {}),
  libraryList: () => ipcRenderer.invoke("library:list"),
  libraryIngest: (payload) => ipcRenderer.invoke("library:ingest", payload || {}),
  libraryGet: (id) => ipcRenderer.invoke("library:get", id),
  libraryDelete: (id) => ipcRenderer.invoke("library:delete", id),
  libraryReveal: (id) => ipcRenderer.invoke("library:reveal", id),
  libraryZip: (ids) => ipcRenderer.invoke("library:zip", ids || []),
  libraryScan: () => ipcRenderer.invoke("library:scan"),
  libraryWrite: (payload) => ipcRenderer.invoke("library:write", payload || {}),
  libraryPin: (payload) => ipcRenderer.invoke("library:pin", payload || {}),
  libraryPatch: (payload) => ipcRenderer.invoke("library:patch", payload || {}),
  collectionsList: () => ipcRenderer.invoke("collections:list"),
  collectionsChange: (op, input) => ipcRenderer.invoke("collections:change", op, input || {}),
  collectionsRefresh: (options) => ipcRenderer.invoke("collections:refresh", options || {}),
  collectionsSearch: (question, options) =>
    ipcRenderer.invoke("collections:search", question, options || {}),
  collectionsSuggest: (options) => ipcRenderer.invoke("collections:suggest", options || {}),
  collectionsPick: (what) => ipcRenderer.invoke("collections:pick", what),
  collectionsOpen: (ref) => ipcRenderer.invoke("collections:open", ref),
  collectionsSaveFile: (ids) => ipcRenderer.invoke("collections:save-file", ids || []),
  collectionsLoadFile: () => ipcRenderer.invoke("collections:load-file"),
  collectionsExport: () => ipcRenderer.invoke("collections:export"),
  collectionsImport: (data) => ipcRenderer.invoke("collections:import", data),
  projectPickFolder: () => ipcRenderer.invoke("projects:pick-folder"),
  projectList: () => ipcRenderer.invoke("projects:list"),
  projectSave: (payload) => ipcRenderer.invoke("projects:save", payload || {}),
  projectGet: (id) => ipcRenderer.invoke("projects:get", id),
  projectSetActive: (id) => ipcRenderer.invoke("projects:set-active", id ?? null),
  projectDuplicate: (id) => ipcRenderer.invoke("projects:duplicate", id),
  projectArchive: (payload) => ipcRenderer.invoke("projects:archive", payload || {}),
  projectDelete: (id) => ipcRenderer.invoke("projects:delete", id),
  projectReveal: (id) => ipcRenderer.invoke("projects:reveal", id),
  projectWriteFile: (payload) => ipcRenderer.invoke("projects:write-file", payload || {}),
  projectListFiles: (id) => ipcRenderer.invoke("projects:list-files", id),
  projectReadFile: (payload) => ipcRenderer.invoke("projects:read-file", payload || {}),

  // Screen awareness — only ever works when the owner enabled it.
  screenVisionState: () => ipcRenderer.invoke("screen:state"),
  setScreenVision: (patch) => ipcRenderer.invoke("screen:set-state", patch || {}),
  screenSources: () => ipcRenderer.invoke("screen:sources"),
  captureScreen: (options) => ipcRenderer.invoke("screen:capture", options || {}),
  diagramOcr: (dataUrl) => ipcRenderer.invoke("diagram:ocr", dataUrl || ""),
  cameraState: () => ipcRenderer.invoke("camera:state"),
  setCamera: (patch) => ipcRenderer.invoke("camera:set-state", patch || {}),
  captureCamera: (options) => ipcRenderer.invoke("camera:capture", options || {}),
  ingestCamera: (payload) => ipcRenderer.invoke("camera:ingest", payload || {}),
  clipCamera: (options) => ipcRenderer.invoke("camera:clip", options || {}),

  // FRIDAY Browser — real Chromium tabs sharing one persistent session.
  browserSettings: () => ipcRenderer.invoke("browser:settings-get"),
  setBrowserSettings: (patch) => ipcRenderer.invoke("browser:settings-set", patch || {}),
  browserVisits: (limit) => ipcRenderer.invoke("browser:visits", limit || 200),
  addBrowserVisit: (entry) => ipcRenderer.invoke("browser:visit-add", entry || {}),
  clearBrowserVisits: () => ipcRenderer.invoke("browser:visits-clear"),
  browserBookmarks: () => ipcRenderer.invoke("browser:bookmarks"),
  addBrowserBookmark: (entry) => ipcRenderer.invoke("browser:bookmark-add", entry || {}),
  removeBrowserBookmark: (url) => ipcRenderer.invoke("browser:bookmark-remove", url),
  browserTabs: () => ipcRenderer.invoke("browser:tabs-get"),
  saveBrowserTabs: (state) => ipcRenderer.invoke("browser:tabs-set", state || {}),
  publishBrowserState: (state) => ipcRenderer.invoke("browser:live-publish", state || {}),
  liveBrowserState: () => ipcRenderer.invoke("browser:live-get"),
  browserCommand: (payload) => ipcRenderer.invoke("browser:live-command", payload || {}),
  browserCommandResult: (id, result) => ipcRenderer.invoke("browser:command-result", id, result),
  browserDownloads: () => ipcRenderer.invoke("browser:downloads"),
  clearBrowserDownloads: () => ipcRenderer.invoke("browser:downloads-clear"),
  clearBrowserData: (kinds) => ipcRenderer.invoke("browser:clear-data", kinds || null),
  browserCookieCount: () => ipcRenderer.invoke("browser:cookie-count"),
  clearOriginCookies: (url) => ipcRenderer.invoke("browser:clear-origin-cookies", url),
  browserActiveGuest: (id) => ipcRenderer.invoke("browser:active-guest", id),
  revealDownload: (file) => ipcRenderer.invoke("browser:reveal-download", file),
  openExternalUrl: (url) => ipcRenderer.invoke("browser:open-external", url),
  onBrowserCommand: on("browser:command"),
  onBrowserDownload: on("browser:download"),
  onBrowserPopup: on("browser:popup"),
  onBrowserLiveState: on("browser:live-state"),
  onBrowserContextMenu: on("browser:context-menu"),
  onBrowserGuestGone: on("browser:guest-gone"),

  // FRIDAY's own skills.
  listSkills: () => ipcRenderer.invoke("skills:list"),
  readSkill: (id) => ipcRenderer.invoke("skills:read", id),
  writeSkill: (skill, options) => ipcRenderer.invoke("skills:write", skill, options || {}),
  removeSkill: (id) => ipcRenderer.invoke("skills:remove", id),
  rollbackSkill: (id) => ipcRenderer.invoke("skills:rollback", id),
  setSkillEnabled: (id, enabled) => ipcRenderer.invoke("skills:set-enabled", id, enabled),
  verifySkill: (candidate) => ipcRenderer.invoke("skills:verify", candidate),
  invokeSkill: (id, input, options) =>
    ipcRenderer.invoke("skills:invoke", id, input || {}, options || {}),

  listToolPacks: () => ipcRenderer.invoke("toolpacks:list"),
  // An action's example, with the sample files it names put in the FRIDAY folder: { ok, input, copied } or an error.
  prepareToolExample: (example) => ipcRenderer.invoke("toolpacks:example", example || {}),
  // A toolkit's calls to the owner's tasks and books: the main window takes each once and answers it.
  takeDeskRequests: () => ipcRenderer.invoke("desk:take"),
  answerDeskRequest: (id, answer) => ipcRenderer.invoke("desk:answer", id, answer),
  onDeskRequest: on("desk:request"),
  // Saving over a tool that is there needs `replace`; without it the answer says the id is taken.
  writeToolPack: (pack, options) => ipcRenderer.invoke("toolpacks:write", pack, options || {}),
  verifyToolPack: (candidate) => ipcRenderer.invoke("toolpacks:verify", candidate),
  // Runs one item of any kind by its id (`id#action` for one action). Each kind keeps its own gated channel.
  invokeToolPack: (id, input, options) => {
    const [item, action] = String(id || "").split("#");
    const given = input || {};
    const how = options || {};
    if (item.startsWith("skills/")) return ipcRenderer.invoke("skills:invoke", item, given, how);
    if (item.startsWith("agents/")) return ipcRenderer.invoke("agents:run", item, given, how);
    if (item.startsWith("modules/"))
      return ipcRenderer.invoke(
        "modules:invoke",
        item,
        action ? { action, args: given } : given,
        how,
      );
    return ipcRenderer.invoke("toolpacks:invoke", id, given, how);
  },
  // A tool the owner added: its files, its versions, a copy, a zip, an update from where it came from.
  readToolPack: (id) => ipcRenderer.invoke("toolpacks:read", String(id || "")),
  toolPackVersions: (id) => ipcRenderer.invoke("toolpacks:versions", String(id || "")),
  restoreToolPack: (id, stamp) =>
    ipcRenderer.invoke("toolpacks:restore", String(id || ""), String(stamp || "")),
  exportToolPack: (id) => ipcRenderer.invoke("toolpacks:export", String(id || "")),
  duplicateToolPack: (id, name) =>
    ipcRenderer.invoke("toolpacks:duplicate", String(id || ""), name ? String(name) : ""),
  checkToolUpdate: (id) => ipcRenderer.invoke("toolpacks:check-update", String(id || "")),
  updateToolPackFromSource: (id) =>
    ipcRenderer.invoke("toolpacks:update-from-source", String(id || "")),
  // Dropped files and folders (paths from pathForFile): a zip, a manifest or a folder each, of the kind of that page.
  importToolPaths: (paths, tree) =>
    ipcRenderer.invoke(
      "toolpacks:import-paths",
      Array.isArray(paths) ? paths.map(String) : [],
      String(tree || "tools"),
    ),
  // A working sample of a kind ("skills", …); "js" and "python" mean a tool in that language.
  saveToolTemplate: (kind, language) =>
    ipcRenderer.invoke("toolpacks:template", String(kind || "js"), String(language || "")),
  openToolFolder: (id) => ipcRenderer.invoke("toolpacks:open-folder", String(id || "")),
  resetToolReliability: (id) => ipcRenderer.invoke("toolpacks:reliability-reset", String(id || "")),
  // The owner read the odd text an imported tool carries and lets FRIDAY's model use the tool.
  clearToolWarnings: (id) => ipcRenderer.invoke("toolpacks:warnings-clear", String(id || "")),
  // A tool's own settings, and the keys it declared: a key goes in and is never read back.
  toolPackSettings: (id) => ipcRenderer.invoke("toolpacks:pack-settings", String(id || "")),
  setToolPackSettings: (id, patch) =>
    ipcRenderer.invoke("toolpacks:pack-settings-set", String(id || ""), patch || {}),
  grantToolSecret: (id, secretId, value) =>
    ipcRenderer.invoke("toolpacks:secret-grant", String(id || ""), String(secretId || ""), value),
  toolRuns: (id, limit) => ipcRenderer.invoke("toolpacks:runs", id, limit),
  // What each toolkit still needs on this PC, how the catalogue is used, and the run journal's "Clear history".
  toolHealth: (force) => ipcRenderer.invoke("toolpacks:health", force === true),
  onToolHealthChanged: on("toolpacks:health-changed"),
  toolUsage: () => ipcRenderer.invoke("toolpacks:usage"),
  clearToolRuns: () => ipcRenderer.invoke("toolpacks:runs-clear"),
  onToolRunsChanged: on("toolpacks:runs-changed"),
  // "Running now": the jobs a toolkit keeps going (timers, recordings, downloads, keep-awake), each with Stop.
  toolJobs: () => ipcRenderer.invoke("toolpacks:jobs"),
  stopToolJob: (id) => ipcRenderer.invoke("toolpacks:jobs-stop", String(id || "")),
  onToolJobsChanged: on("toolpacks:jobs-changed"),
  // A toolkit's notice (a timer that rang, a download that finished) for the page's notification queue.
  onToolNotice: on("toolpacks:notice"),
  // A toolkit's spoken line (a timer that rang): Auto mode says it, Chat and Manual never do.
  onToolSpeak: on("toolpacks:speak"),
  // Export and import of the tool settings, through main's save and open dialogs (the file's shape checked both ways).
  exportToolSettings: (file) => ipcRenderer.invoke("toolpacks:settings-export", file || {}),
  importToolSettings: () => ipcRenderer.invoke("toolpacks:settings-import"),
  // Toolkit settings: home city, units, language, time zone, and the HTTP client's local addresses switch.
  toolkitSettings: () => ipcRenderer.invoke("toolpacks:toolkit-settings"),
  setToolkitSettings: (patch) => ipcRenderer.invoke("toolpacks:toolkit-settings-set", patch || {}),
  // A toolkit asked for a program it needs: the page queues that Install Manager row, which waits for the owner's OK.
  onInstallerEnqueueRequest: on("installer:enqueue-request"),

  // Workflows a Windows task started FRIDAY for (--run-workflow): taken once, then run through the normal gate.
  takeLaunchWorkflows: () => ipcRenderer.invoke("workflows:launch-take"),
  onLaunchWorkflow: on("workflows:launch"),
  checkWorkflow: (pack) => ipcRenderer.invoke("workflows:check", pack),
  workflowFromN8n: (source) => ipcRenderer.invoke("workflows:from-n8n", source),
  approveWorkflowPlan: (plan) => ipcRenderer.invoke("workflows:approve-plan", plan),
  saveWorkflowRun: (run) => ipcRenderer.invoke("workflows:run-save", run),
  workflowRuns: (id, limit, onlyOpen) => ipcRenderer.invoke("workflows:runs", id, limit, onlyOpen),
  workflowRunRecord: (runId) => ipcRenderer.invoke("workflows:run-read", runId),

  listAgents: () => ipcRenderer.invoke("agents:list"),
  planAgent: (id, input, options) =>
    ipcRenderer.invoke("agents:plan", id, input || {}, options || {}),
  runAgent: (id, input, options) =>
    ipcRenderer.invoke("agents:run", id, input || {}, options || {}),
  recordAgentRun: (row) => ipcRenderer.invoke("agents:record", row || {}),
  undoAgentRun: (undoId) => ipcRenderer.invoke("agents:undo", undoId),

  listModulePacks: () => ipcRenderer.invoke("modules:list"),
  invokeModulePack: (id, input, options) =>
    ipcRenderer.invoke("modules:invoke", id, input || {}, options || {}),
  moduleReport: (id) => ipcRenderer.invoke("modules:report", id),
  pickModulePlace: (kind) => ipcRenderer.invoke("modules:pick", kind || "file"),
  changeModuleData: (id, change) => ipcRenderer.invoke("modules:data", id, change || {}),

  // Sandbox + identity.
  runSandbox: (options) => ipcRenderer.invoke("sandbox:run", options || {}),
  writeIdentity: (prompt) => ipcRenderer.invoke("identity:write", prompt),

  // Sandbox Lab — isolated dev/test runtime under <workspace>/sandbox.
  sandboxSummary: () => ipcRenderer.invoke("sandbox-lab:summary"),
  sandboxDetectRuntime: () => ipcRenderer.invoke("sandbox-lab:detect"),
  sandboxInstallRuntime: (id) => ipcRenderer.invoke("sandbox-lab:install-runtime", id),
  sandboxCreateProject: (options) => ipcRenderer.invoke("sandbox-lab:create", options || {}),
  sandboxRemoveProject: (id, keepFiles) => ipcRenderer.invoke("sandbox-lab:remove", id, keepFiles),
  sandboxListFiles: (id) => ipcRenderer.invoke("sandbox-lab:files", id),
  sandboxPlanChecks: (id) => ipcRenderer.invoke("sandbox-lab:plan-checks", id),
  sandboxReadFile: (id, file) => ipcRenderer.invoke("sandbox-lab:read", id, file),
  sandboxWriteFile: (id, file, content) =>
    ipcRenderer.invoke("sandbox-lab:write", id, file, content),
  sandboxDeleteFile: (id, file) => ipcRenderer.invoke("sandbox-lab:delete", id, file),
  sandboxImportFolder: (id) => ipcRenderer.invoke("sandbox-lab:import-folder", id),
  sandboxExec: (options) => ipcRenderer.invoke("sandbox-lab:exec", options || {}),

  // Real workspace terminal (child process in the FRIDAY workspace root).
  terminalExec: (options) => ipcRenderer.invoke("terminal:exec", options || {}),
  terminalCancel: (runId) => ipcRenderer.invoke("terminal:cancel", runId),
  terminalWrite: (runId, data) => ipcRenderer.invoke("terminal:write", runId, data),
  terminalRuns: () => ipcRenderer.invoke("terminal:runs"),
  terminalShells: () => ipcRenderer.invoke("terminal:shells"),
  terminalCd: (cwd, target) => ipcRenderer.invoke("terminal:cd", cwd, target),
  terminalRoot: () => ipcRenderer.invoke("terminal:cwd"),
  onTerminalOutput: on("terminal:output"),

  sandboxCancel: (runId) => ipcRenderer.invoke("sandbox-lab:cancel", runId),
  sandboxEngines: () => ipcRenderer.invoke("sandbox-lab:engines"),
  sandboxInstallEngine: (id) => ipcRenderer.invoke("sandbox-lab:install-engine", id),
  sandboxSetEngine: (id, engine) => ipcRenderer.invoke("sandbox-lab:set-engine", id, engine),
  sandboxStartEngine: (id) => ipcRenderer.invoke("sandbox-lab:start-engine", id),
  sandboxLaunchEngine: (id, dir) => ipcRenderer.invoke("sandbox-lab:launch-engine", id, dir),
  sandboxLog: (id) => ipcRenderer.invoke("sandbox-lab:log", id),
  sandboxDiff: (id) => ipcRenderer.invoke("sandbox-lab:diff", id),
  sandboxApply: (options) => ipcRenderer.invoke("sandbox-lab:apply", options || {}),
  sandboxRollback: (applyId) => ipcRenderer.invoke("sandbox-lab:rollback", applyId),
  sandboxReveal: (target) => ipcRenderer.invoke("sandbox-lab:reveal", target),
  sandboxConfig: (patch) => ipcRenderer.invoke("sandbox-lab:config", patch),
  onSandboxOutput: on("sandbox-lab:output"),
  onSandboxRuntime: on("sandbox-lab:runtime"),
  onSandboxApplyProgress: on("sandbox-lab:apply-progress"),

  // Custom title strip controls. The window keeps the native Windows frame
  // behaviour (snap, resize, system menu) with the caption hidden.
  minimizeWindow: () => ipcRenderer.send("window:minimize"),
  closeWindow: () => ipcRenderer.send("window:close"),
  toggleMaximizeWindow: () => ipcRenderer.send("window:toggle-maximize"),
  openWindowSystemMenu: () => ipcRenderer.send("window:system-menu"),
  getWindowState: () => ipcRenderer.invoke("window:state"),
  onWindowState: on("window:state"),
  // The interface painted its first frame: the boot window may be replaced by this one (one-shot, no answer).
  uiFirstFrame: () => ipcRenderer.send("ui:first-frame"),

  // Windows integration.
  getStartWithWindows: () => ipcRenderer.invoke("startup:get"),
  setStartWithWindows: (enabled) => ipcRenderer.invoke("startup:set", enabled),
  encryptionStatus: () => ipcRenderer.invoke("security:encryption"),
  openDevTools: () => ipcRenderer.invoke("window:open-devtools"),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke("window:set-always-on-top", enabled),
  reportBusy: (busy) => ipcRenderer.send("window:busy", busy),

  onKernelLog: on("kernel:log"),
  onTelemetryLog: watched("telemetry:log-batch"),
  onTelemetryIpc: watched("telemetry:ipc-batch"),
  onTelemetryCleared: on("telemetry:cleared"),
  onKernelExit: on("kernel:exit"),
  onKernelRecover: on("kernel:recover"),
  onKernelStarting: on("kernel:starting"),
  onWorkspaceChange: on("workspace:changed"),
  onSenseEvent: on("senses:event"),
  onWorkspaceScan: on("workspace:scanned"),
  onWorkspaceMigrate: on("workspace:migrate"),
  onProvidersDetected: on("providers:detected"),
  onModelRegistryChanged: on("models:registry-changed"),
  onModelHealthChanged: on("models:health-changed"),
  onModelUsageChanged: on("models:usage-changed"),
  onModelBudgetChanged: on("models:budget-changed"),
  onModelPolicy: on("models:policy"),
  onModelVoiceRoute: on("models:voice-route"),
  onNetworkStatus: on("system:network"),

  // ---- 2D desktop companion (transparent overlay window) ----------------
  characterGet: () => ipcRenderer.invoke("character:get"),
  characterSet: (patch) => ipcRenderer.invoke("character:set", patch || {}),
  characterStart: () => ipcRenderer.invoke("character:start"),
  characterStop: () => ipcRenderer.invoke("character:stop"),
  characterRestart: () => ipcRenderer.invoke("character:restart"),
  characterResetPosition: () => ipcRenderer.invoke("character:reset-position"),
  characterModel: () => ipcRenderer.invoke("character:model"),
  characterTexture: () => ipcRenderer.invoke("character:texture"),
  characterHealth: () => ipcRenderer.invoke("character:health"),
  characterInstall: () => ipcRenderer.invoke("character:install"),
  characterRepair: () => ipcRenderer.invoke("character:repair"),
  characterUpdate: () => ipcRenderer.invoke("character:update"),
  characterRemove: () => ipcRenderer.invoke("character:remove"),
  characterProbe: (probe) => ipcRenderer.invoke("character:probe", probe || {}),
  characterPublish: (state) => ipcRenderer.invoke("character:publish", state || {}),
  characterAsk: (payload) => ipcRenderer.invoke("character:ask", payload || {}),
  characterCommand: (payload) => ipcRenderer.invoke("character:command", payload || {}),
  characterDrag: (delta) => ipcRenderer.invoke("character:drag", delta || {}),
  characterInteractive: (on) => ipcRenderer.invoke("character:interactive", on),
  characterShowApp: () => ipcRenderer.invoke("character:show-app"),
  onCharacterState: on("character:state"),
  onCharacterSettings: on("character:settings"),
  onCharacterGaze: on("character:gaze"),
  onCharacterContext: on("character:context"),
  onCharacterAsk: on("character:ask"),
  onCharacterCommand: on("character:command"),

  onModelPullProgress: on("models:pull-progress"),
  onModelPullDone: on("models:pull-done"),
});

// The heartbeat also carries the page's last frame sample (`droppedPct|tier|atMs`, set by the page's own governor on the
// root element): the main process holds heavy work while the page drops frames. A page with no sample sends nothing.
setInterval(() => {
  let frames = null;
  try {
    frames = globalThis.document?.documentElement?.dataset?.fridayFrames ?? null;
  } catch {
    /* no document yet */
  }
  ipcRenderer.invoke("watchdog:beat", frames).catch(() => {});
}, 5000);
