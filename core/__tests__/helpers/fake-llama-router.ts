/**
 * A llama-server in router mode, as electron/llama-service.cjs meets it: the answers and log lines were read from the
 * real program (build 13636) on 2026-12-27. No process and no network.
 */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";

type Status = { value: string; failed?: boolean; exit_code?: number };

export function fakeRouter() {
  const status = new Map<string, Status>();
  const calls: { path: string; body: Record<string, unknown> | null }[] = [];
  /** What the process of a model writes before it ends: naming one makes its load fail. */
  const broken = new Map<string, string[]>();
  let child: (EventEmitter & { pid: number; stdout: EventEmitter; stderr: EventEmitter }) | null =
    null;
  let args: string[] = [];
  let env: Record<string, string> = {};
  let port = 40_000;
  const router = {
    status,
    calls,
    broken,
    offload: "" as string,
    /** The model that is in the middle of an answer. */
    answering: "" as string,
    /** A load that stands at "loading" until `finish()`, as with a big file. */
    slow: false,
    finish: () => {
      for (const [name, s] of status)
        if (s.value === "loading") status.set(name, { value: "loaded" });
    },
    spawned: 0,
    asked: (path: string) => calls.filter((call) => call.path.startsWith(path)),
    args: () => args,
    env: () => env,
    preset: () => readFileSync(args[args.indexOf("--models-preset") + 1]!, "utf8"),
    sections: () =>
      [...router.preset().matchAll(/^\[([^\]]+)\]$/gm)].map((m) => m[1]!).filter((n) => n !== "*"),
    loaded: () => [...status].filter(([, s]) => s.value === "loaded").map(([name]) => name),
    die: (code: number | null = 1) => {
      const gone = child;
      child = null;
      status.clear();
      gone?.emit("exit", code);
    },
    spawn: (_bin: string, given: string[], options: { env: Record<string, string> }) => {
      args = given;
      env = options.env;
      router.spawned += 1;
      child = Object.assign(new EventEmitter(), {
        pid: 4000 + router.spawned,
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
      });
      return child;
    },
    fetch: async (url: string, init: RequestInit = {}) => {
      if (!child) throw new TypeError("fetch failed");
      const { pathname, search } = new URL(url);
      const body = init.body ? JSON.parse(String(init.body)) : null;
      const key = new Headers(init.headers).get("authorization");
      const say = (value: unknown, code = 200) =>
        new Response(JSON.stringify(value), { status: code });
      if (pathname === "/health") return say({ status: "ok" });
      if (key !== `Bearer ${env["LLAMA_API_KEY"]}`)
        return say({ error: { message: "Invalid API Key" } }, 401);
      calls.push({ path: pathname + search, body });
      if (pathname === "/models" && init.method !== "POST") {
        // Like the real one, a reload stops a model whose section is gone.
        for (const name of status.keys())
          if (!router.sections().includes(name)) status.delete(name);
        const data = router
          .sections()
          .map((id) => ({ id, status: status.get(id) ?? { value: "unloaded" } }));
        return say({ data });
      }
      if (pathname === "/slots") {
        const name = new URL(url).searchParams.get("model");
        return say([{ id: 0, is_processing: name === router.answering }]);
      }
      if (pathname === "/models/load" && router.answering && router.answering !== body.model)
        return say({ error: { message: "model limit reached, try again later" } }, 500);
      if (pathname === "/models/load") {
        port += 1;
        const name = String(body.model);
        child.stderr.emit(
          "data",
          `0.01 I srv  load: spawning server instance with name=${name} on port ${port}\n`,
        );
        const lines = broken.get(name);
        for (const line of lines ?? (router.offload ? [router.offload] : []))
          child.stderr.emit("data", `[${port}] ${line}\n`);
        status.set(
          name,
          lines
            ? { value: "unloaded", failed: true, exit_code: 1 }
            : { value: router.slow ? "loading" : "loaded" },
        );
        return say({ success: true });
      }
      if (pathname === "/models/unload") {
        status.set(String(body.model), { value: "unloaded" });
        return say({ success: true });
      }
      if (pathname === "/v1/chat/completions")
        return say({
          choices: [{ message: { content: "ready" } }],
          timings: {
            prompt_ms: 40,
            predicted_n: 64,
            predicted_per_second: 20,
            prompt_per_second: 300,
          },
        });
      return say({ error: "not found" }, 404);
    },
  };
  return router;
}
