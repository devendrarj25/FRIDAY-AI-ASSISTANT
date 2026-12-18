import { useCallback, useRef, useState } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { modelRegistry } from "@/lib/friday/model-registry";
import {
  FREE_TEST_MAX,
  freeTestRefusal,
  freeTestTargets,
  runFreeTest,
  testSummary,
  type TestResult,
} from "@/lib/friday/models-cloud";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { useModelsPage } from "../use-models-page";

export type FreeTest = {
  phase: "idle" | "running" | "done" | "refused" | "error";
  /** One sentence: the progress while running, the result or the refusal after. */
  text: string;
  done: number;
  total: number;
  results: TestResult[];
  /** The test cannot run now, and why. Empty when it can. */
  blocked: string;
  run: () => Promise<void>;
  stop: () => void;
};

/**
 * "Test my free models": one tiny probe per model that has official free proof and can answer now, one after another.
 * The privacy rule is read first (the Private target keeps every request on this PC), the billing rule is the router's
 * own (only free-proof rows are targets, and the main process plans the route under the owner's policy before any
 * call), and no paid model is ever a target. Progress and every result stay on screen.
 */
export function useFreeTest(): FreeTest {
  const { state } = useModelsPage();
  const registry = useModelRegistry();
  const [phase, setPhase] = useState<FreeTest["phase"]>("idle");
  const [text, setText] = useState("");
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [results, setResults] = useState<TestResult[]>([]);
  const stopping = useRef(false);

  const targets = freeTestTargets(registry.models);
  const blocked = freeTestRefusal({
    desktop: state.bridge === "desktop",
    qualityTarget: registry.qualityTarget,
    routeMode: registry.routeMode,
    targets: targets.length,
  });

  const run = useCallback(async () => {
    const live = modelRegistry.getSnapshot();
    const list = freeTestTargets(live.models);
    const refusal = freeTestRefusal({
      desktop: state.bridge === "desktop",
      qualityTarget: live.qualityTarget,
      routeMode: live.routeMode,
      targets: list.length,
    });
    if (refusal) {
      setPhase("refused");
      setText(refusal);
      setResults([]);
      return;
    }
    stopping.current = false;
    setPhase("running");
    setResults([]);
    setDone(0);
    setTotal(Math.min(list.length, FREE_TEST_MAX));
    try {
      const finished = await runFreeTest(list, desktopApi(), {
        onStep: (n, all, label) => {
          setDone(n);
          setTotal(all);
          if (label) setText(`Testing ${label} (${n + 1} of ${all})...`);
        },
        shouldStop: () => stopping.current,
      });
      setResults(finished.results);
      setText(testSummary(finished));
      setPhase("done");
      void modelRegistry.refresh(true);
    } catch (error) {
      setText(`The test failed: ${error instanceof Error ? error.message : String(error)}`);
      setPhase("error");
    }
  }, [state.bridge]);

  const stop = useCallback(() => {
    stopping.current = true;
  }, []);

  return { phase, text, done, total, results, blocked, run, stop };
}
