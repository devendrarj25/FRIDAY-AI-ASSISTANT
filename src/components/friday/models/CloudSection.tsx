import { CatalogPanel } from "./blocks/CatalogPanel";
import { FreeModels } from "./blocks/FreeModels";
import { ProviderGroup } from "./blocks/ProviderGroup";
import { ProvidersToolbar } from "./blocks/ProvidersToolbar";
import { CloudKeys } from "./CloudKeys";
import { CloudModelsSummary } from "./CloudModelsSummary";
import { CloudSelection } from "./CloudSelection";
import { ConnectPanel } from "./ConnectPanel";
import { SectionBody } from "./SectionBody";
import { useModelsPage } from "./use-models-page";

function ConnectProvider() {
  const { state } = useModelsPage();
  return <ConnectPanel state={state} />;
}

function CloudAllowlist() {
  const { registry } = useModelsPage();
  return <CloudSelection models={registry.models} />;
}

/** Cloud: your keys, the free models and the models you allow (Daily), then connecting and browsing (Manage). */
export function CloudSection() {
  return (
    <SectionBody
      section="cloud"
      blocks={{
        keys: <CloudKeys />,
        free: <FreeModels />,
        allowed: <CloudModelsSummary />,
        connect: <ConnectProvider />,
        allowlist: <CloudAllowlist />,
        browse: <CatalogPanel scope="cloud" />,
        providers: (
          <div className="space-y-4">
            <ProvidersToolbar />
            <ProviderGroup group="cloud" />
          </div>
        ),
      }}
    />
  );
}
