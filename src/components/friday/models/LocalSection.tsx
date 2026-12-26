import { lazy, Suspense } from "react";
import { InstallerFitPanel } from "@/components/friday/InstallerFitPanel";
import { Benchmarks } from "./blocks/Benchmarks";
import { CatalogPanel } from "./blocks/CatalogPanel";
import { GetStarted } from "./blocks/GetStarted";
import { CorePanel } from "./local/CorePanel";
import { InstalledModels } from "./local/InstalledModels";
import { LiveRuntime } from "./blocks/LiveRuntime";
import { ProviderGroup } from "./blocks/ProviderGroup";
import { SystemSupport } from "./blocks/SystemSupport";
import { LlmEnginePanel } from "@/components/friday/LlmEnginePanel";
import { ComfyPanel } from "./ComfyPanel";
import { ImportPanel } from "./ImportPanel";
import { LocalRunners } from "./LocalRunners";
import { SectionBody } from "./SectionBody";
import { useModelsPage } from "./use-models-page";
import { navLabel } from "@/lib/friday/navigation";

const ImportBar = lazy(() =>
  import("@/components/friday/ImportBar").then((m) => ({ default: m.ImportBar })),
);

function AddYourOwnModel() {
  const { state } = useModelsPage();
  return (
    <div className="space-y-3">
      <ImportPanel state={state} />
      <Suspense fallback={null}>
        <ImportBar target={navLabel("/models")} />
      </Suspense>
    </div>
  );
}

/** Local: what is installed and loaded, getting models, the engines that run them, your own files and this PC. */
export function LocalSection() {
  return (
    <SectionBody
      section="local"
      blocks={{
        installed: (
          <div className="space-y-3">
            <GetStarted />
            <InstalledModels />
          </div>
        ),
        runtime: <LiveRuntime />,
        get: <CatalogPanel scope="local" />,
        fit: <InstallerFitPanel scope="modelEngines" />,
        system: <SystemSupport />,
        engines: (
          <div className="space-y-3">
            <LocalRunners />
            <CorePanel />
            <LlmEnginePanel />
          </div>
        ),
        servers: <ProviderGroup group="local" />,
        import: <AddYourOwnModel />,
        comfy: <ComfyPanel />,
        bench: <Benchmarks />,
      }}
    />
  );
}
