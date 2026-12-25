/** "Create and test": FRIDAY writes a new tool from a sentence, with every step shown live, and the Test box. */
import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel } from "@/components/friday/ui";
import { forgeTool } from "@/lib/friday/brain/tool-forge";
import { SELECT_CLASS } from "./tool-args";
import { ToolForgeProgress } from "./ToolForgeProgress";
import { ToolTestPanel } from "./ToolTestPanel";
import type { Tier, ToolkitView } from "./tool-model";
import { useForging } from "./use-forging";
import type { ToolTest } from "./use-tool-test";

export function CreateToolPanel({
  supported,
  categories,
  toolkits,
  test,
  testBox,
  onOpen,
  refresh,
}: {
  supported: boolean;
  categories: string[];
  toolkits: ToolkitView[];
  test: ToolTest;
  /** False while a tool is open: the one Test box is in its Details. */
  testBox: boolean;
  onOpen: (id: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const [forgeGoal, setForgeGoal] = useState("");
  const [category, setCategory] = useState("custom");
  const [risk, setRisk] = useState<Tier>("safe");
  const forging = useForging();

  const onForge = async () => {
    const goal = forgeGoal.trim();
    if (!goal || forging || !supported) return;
    try {
      const run = await forgeTool({ goal, category, risk });
      if (run.stage !== "done") {
        toast.error(run.error || "The tool could not be created.");
        return;
      }
      setForgeGoal((now) => (now.trim() === goal ? "" : now));
      await refresh();
      const id = run.toolId;
      toast.success(run.summary || "The tool is installed.", {
        ...(id ? { action: { label: "Open", onClick: () => onOpen(id) } } : {}),
      });
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "The tool could not be created.");
    }
  };

  return (
    <HudPanel title="Create and test" hint="sandbox then owner approval — tools only">
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={forgeGoal}
              onChange={(event) => setForgeGoal(event.target.value)}
              placeholder="Describe a new tool FRIDAY should write…"
              aria-label="What the new tool should do"
              className="h-8 min-w-[16rem] flex-1 text-xs"
              disabled={forging}
              onKeyDown={(event) => {
                if (event.key === "Enter") void onForge();
              }}
            />
            <select
              aria-label="Category of the new tool"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              disabled={forging}
              className={SELECT_CLASS}
            >
              {[...new Set(["custom", ...categories])].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              aria-label="Risk of the new tool"
              title="FRIDAY may raise this after reading the code"
              value={risk}
              onChange={(event) => setRisk(event.target.value as Tier)}
              disabled={forging}
              className={SELECT_CLASS}
            >
              <option value="safe">Safe</option>
              <option value="write">Write</option>
              <option value="exec">Exec</option>
            </select>
            <Button
              size="sm"
              className="h-8"
              disabled={!supported || forging || !forgeGoal.trim()}
              onClick={() => onForge()}
            >
              {forging ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              Create tool
            </Button>
          </div>
          <p className="text-note text-muted-foreground">
            FRIDAY may raise the risk after reading the code. Only safe actions turn on after the
            sandbox test; the rest wait for you.
          </p>
          <ToolForgeProgress />
        </div>
        {testBox ? (
          <div className="border-t border-primary/15 pt-3">
            <ToolTestPanel test={test} supported={supported} toolkits={toolkits} />
          </div>
        ) : null}
      </div>
    </HudPanel>
  );
}
