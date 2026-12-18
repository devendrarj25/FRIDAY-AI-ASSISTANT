import { InstallerFitPanel } from "@/components/friday/InstallerFitPanel";
import { Benchmarks } from "./blocks/Benchmarks";
import { CatalogPanel } from "./blocks/CatalogPanel";
import { GetStarted } from "./blocks/GetStarted";
import { InstalledModels } from "./local/InstalledModels";
import { LiveRuntime } from "./blocks/LiveRuntime";
import { ProviderGroup } from "./blocks/ProviderGroup";
import { SystemSupport } from "./blocks/SystemSupport";
import { ComfyPanel } from "./ComfyPanel";
import { ImportPanel } from "./ImportPanel";
import { LocalRunners } from "./LocalRunners";
import { SectionBody } from "./SectionBody";
import { useModelsPage } from "./use-models-page";

function AddYourOwnModel() {
  const { state } = useModelsPage();
  return <ImportPanel state={state} />;
}

/** Local: what is installed and loaded (Daily), then getting models and running engines (Manage). */
export function LocalSection() {
  return (
    <div className="space-y-4">
      <GetStarted />
      <SectionBody
        section="local"
        blocks={{
          installed: <InstalledModels />,
          runtime: <LiveRuntime />,
          get: (
            <div className="space-y-4">
              <CatalogPanel scope="local" />
              <InstallerFitPanel scope="models" />
            </div>
          ),
          system: <SystemSupport />,
          engines: (
            <div className="space-y-4">
              <LocalRunners comfy={false} />
              <ProviderGroup group="local" />
            </div>
          ),
          import: <AddYourOwnModel />,
          comfy: <ComfyPanel />,
          bench: <Benchmarks />,
        }}
      />
    </div>
  );
}
