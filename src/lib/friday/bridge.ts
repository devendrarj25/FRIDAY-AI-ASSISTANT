/**
 * Bridge client for the packaged desktop app.
 *
 * In the browser preview `window.friday` is absent, so the UI falls back to the
 * mock data in src/lib/friday/mock.ts. In Electron this connects to the local
 * Python kernel over WebSocket using the per-launch token.
 */

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export type BridgeEvent = { type: string; data: unknown };

/** A toolkit action a model asked for that changes something. The kernel ran nothing; the owner decides. */
export type ToolProposal = {
  /** "<toolkit id>#<action>" */
  id: string;
  wire: string;
  name: string;
  action: string;
  summary: string;
  risk: "write";
  args: Record<string, unknown>;
  /** The action's own question, with the arguments in it. */
  prompt: string;
};

declare global {
  interface Window {
    friday?: {
      isDesktop: true;
      getBridgeConfig: () => Promise<{ url: string; token: string }>;
      reportCspViolation?: (entry: {
        directive?: string;
        blocked?: string;
        source?: string;
      }) => Promise<unknown>;
      cspReport?: () => Promise<{ mode: string; policy: string; violations: unknown[] }>;
      onKernelLog: (cb: (p: { level: string; text: string }) => void) => () => void;
      onKernelExit: (cb: (p: { code: number }) => void) => () => void;
      pickFolder?: () => Promise<string | null>;
      getWorkspaceRoot?: () => Promise<string | null>;
      setWorkspaceRoot?: (path: string) => Promise<string>;
      // Custom title-strip window controls (native caption is hidden while the
      // OS keeps owning snap, resize and the system menu).
      minimizeWindow?: () => void;
      closeWindow?: () => void;
      toggleMaximizeWindow?: () => void;
      openWindowSystemMenu?: () => void;
      /** The window's visibility from the main process: minimise, hide, restore, show, cover, sleep, lock. */
      onVisibility?: (
        cb: (
          payload:
            boolean | { active?: boolean; visible?: boolean; reason?: string; window?: string },
        ) => void,
      ) => () => void;
      getWindowState?: () => Promise<{
        maximized: boolean;
        minimized: boolean;
        focused: boolean;
        fullScreen: boolean;
      }>;
      onWindowState?: (
        cb: (state: {
          maximized: boolean;
          minimized: boolean;
          focused: boolean;
          fullScreen: boolean;
        }) => void,
      ) => () => void;

      // Durable JSON state (chat history, memory, brain, models, tasks).
      getState?: (namespace: string) => Promise<unknown>;
      setState?: (namespace: string, value: unknown) => Promise<boolean>;

      detectHardware?: () => Promise<unknown>;
      networkStatus?: (force?: boolean) => Promise<{
        online: boolean;
        at: number;
        checkedAt: number;
        detail: string;
      }>;
      onNetworkStatus?: (
        cb: (state: { online: boolean; at: number; checkedAt: number; detail: string }) => void,
      ) => () => void;
      /** FRIDAY's own installed skills — listed and run straight from the brain. */
      listSkills?: () => Promise<{ skills?: unknown[] } | unknown[]>;
      invokeSkill?: (
        id: string,
        input?: Record<string, unknown>,
        options?: { allowDisabled?: boolean; trigger?: string; test?: boolean },
      ) => Promise<Record<string, unknown>>;
      sendChat?: (request: {
        requestId: string;
        sessionId: string;
        prompt: string;
        modelIds?: string[];
        /** Real routing task (coding, research, vision, …), never "chat". */
        task?: string;
        /** auto | local-only | cloud-only | hybrid | manual | multi */
        routeMode?: string;
        routingSurface?: "voice" | "chat";
        /** The voice lane of this turn: a quick spoken line or the real answer. Anything else is ignored. */
        lane?: "quick" | "full";
        /** How hard a steerable model should think (`none`: a spoken turn, thinking off); models without a control ignore it. */
        reasoningEffort?: "none" | "low" | "medium" | "high";
        /** Upper bound on the reply length (tokens). Voice sends a short one; chat sends none. */
        maxTokens?: number;
        /**
         * Text the model did not write but that goes into the prompt (attachment text, recalled memory, screen
         * text). The main process screens it for the cloud gate like the typed line; it is never an instruction.
         */
        ownerText?: string;
        /** The renderer already judged this turn SENSITIVE (the attachment, memory or typed line): keep it off a cloud model. */
        turnSensitive?: boolean;
        /** The turn's run id, so a local trace can follow it into the kernel. */
        runId?: string;
        /** A speculative text-only draft: no stored line, no phone mirror, no tool. Only `true` counts. */
        draft?: boolean;
        /** The words are a guest's: the kernel adds nothing of the owner's (his memory, his rule book). */
        guest?: boolean;
        system?: string;
        /** This surface shows a change the model asks for as a button; without it the kernel proposes none. */
        toolProposals?: boolean;
        /** The toolkit actions closest to the request ("<toolkit id>#<action>", at most 8). */
        toolHints?: string[];
        /** Recent turns of the one shared thread, so the model answers inside the conversation. */
        history?: { role: "user" | "friday"; text: string; sensitive?: boolean }[];
      }) => string;
      abortChat?: (requestId: string) => void;
      /** Deliberate multi-model collaboration — 2-3 real concurrent calls. */
      parallelChat?: (request: {
        requestId?: string;
        sessionId?: string;
        prompt: string;
        modelIds?: string[];
        task?: string;
        system?: string;
        history?: { role: "user" | "friday"; text: string; sensitive?: boolean }[];
        /** The same owner-brought text a single turn sends, so every leg's cloud gate screens the same words. */
        ownerText?: string;
        routeMode?: string;
        count?: number;
        reason?: string;
        qualityTarget?: string;
        strategy?: string;
      }) => Promise<{
        ok: boolean;
        error?: string;
        reason?: string | null;
        results: {
          modelId: string;
          label: string;
          access: string;
          type?: string | null;
          ok: boolean;
          text: string;
          ms: number;
          error?: string | null;
        }[];
      }>;

      onChatDelta?: (
        cb: (event: {
          requestId: string;
          modelId?: string;
          text: string;
          replace?: boolean;
        }) => void,
      ) => () => void;
      onChatTool?: (
        cb: (event: { requestId: string; modelId?: string; name: string }) => void,
      ) => () => void;
      /** The local model of this turn is not in memory yet and is being loaded. */
      onChatModelLoading?: (
        cb: (event: { requestId: string; model: string; etaMs?: number | null }) => void,
      ) => () => void;
      /** A change the model asked for. Nothing ran: the owner's press starts it, through main's own gate. */
      onChatToolProposal?: (
        cb: (event: { requestId: string; modelId?: string; proposal: ToolProposal }) => void,
      ) => () => void;
      onChatDone?: (
        cb: (event: {
          requestId: string;
          cancelled?: boolean;
          modelId?: string;
          answeredBy?: {
            line: string;
            display?: string;
            badge?: string;
            auto?: boolean;
            modelId?: string;
            providerName?: string;
            chain?: { display: string; reason: string }[];
            parts?: string[];
          };
          /** How the turn was answered (shape, legs, one plain line); absent on an older main process. */
          route?: {
            strategy: string;
            lane?: string | null;
            legs: Array<{ modelId: string; role: string; outcome: string; ttftMs: number | null }>;
            reason: string;
          };
        }) => void,
      ) => () => void;

      onChatError?: (cb: (event: { requestId: string; error: string }) => void) => () => void;

      // One shared conversation across devices (desktop + paired phone).
      setActiveSession?: (sessionId: string) => Promise<{ sessionId: string | null }>;
      onSessionMessage?: (
        cb: (event: {
          sessionId: string;
          role: "user" | "assistant";
          text: string;
          origin?: string;
          modelId?: string | null;
        }) => void,
      ) => () => void;
      onSessionDelta?: (
        cb: (event: { sessionId?: string; modelId?: string; delta?: string }) => void,
      ) => () => void;
      onCompanionCognize?: (
        cb: (event: { sessionId?: string; prompt?: string }) => void,
      ) => () => void;
      companionCognizeAck?: (sessionId: string) => Promise<{ ok?: boolean }>;
      companionCognizeDone?: (payload: {
        sessionId: string;
        text?: string;
        error?: string;
      }) => Promise<{ ok?: boolean }>;

      // Dynamic model registry + billing policy (main process is authoritative).
      modelRegistry?: (
        force?: boolean,
      ) => Promise<{ at: number; policy: string; models: unknown[] }>;
      modelUsagePolicy?: () => Promise<{ policy: string }>;
      setModelUsagePolicy?: (policy: string) => Promise<{ policy: string }>;
      modelHealthState?: () => Promise<
        { modelId: string; status: string; cooldownUntil: number; coolingDown: boolean }[]
      >;
      onModelRegistryChanged?: (cb: (p: { at: number; provider?: string }) => void) => () => void;
      onModelHealthChanged?: (
        cb: (p: { modelId: string; status: string; cooldownUntil: number }) => void,
      ) => () => void;
      onModelPolicy?: (cb: (p: { policy: string }) => void) => () => void;
    };
  }
}

export const isDesktop = () => typeof window !== "undefined" && Boolean(window.friday?.isDesktop);

export class KernelBridge {
  private socket: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(e: BridgeEvent) => void>();

  async connect(): Promise<void> {
    if (!window.friday) throw new Error("bridge unavailable outside the desktop app");
    const { url, token } = await window.friday.getBridgeConfig();

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.onopen = () => socket.send(JSON.stringify({ token }));
      socket.onerror = () => reject(new Error("kernel bridge connection failed"));
      socket.onmessage = (event) => {
        const msg = JSON.parse(event.data as string);
        if (msg.type === "ready") {
          this.socket = socket;
          resolve();
          return;
        }
        if (typeof msg.id === "number") {
          const pending = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (!pending) return;
          if (msg.type === "error") pending.reject(new Error(msg.error));
          else pending.resolve(msg.data);
          return;
        }
        this.listeners.forEach((fn) => fn(msg as BridgeEvent));
      };
      socket.onclose = () => {
        this.socket = null;
        this.pending.forEach((p) => p.reject(new Error("bridge closed")));
        this.pending.clear();
      };
    });
  }

  on(listener: (e: BridgeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Send one request. There is no timeout unless the caller asks for one (`timeoutMs`): a long call such as a
   * model pull must not be cut short, while a recall on a spoken turn must not hang the turn. A late answer to
   * a call that already timed out is ignored.
   */
  call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    if (!this.socket) return Promise.reject(new Error("bridge not connected"));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const limit = options.timeoutMs;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        timer = null;
      };
      this.pending.set(id, {
        resolve: (value) => {
          done();
          resolve(value as T);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      if (limit !== undefined && Number.isFinite(limit) && limit > 0) {
        timer = setTimeout(() => {
          timer = null;
          if (!this.pending.delete(id)) return;
          reject(new Error(`${method} timed out after ${limit} ms`));
        }, limit);
      }
      this.socket!.send(JSON.stringify({ id, method, params }));
    });
  }
}
