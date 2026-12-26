import { CatalogPanel } from "./blocks/CatalogPanel";
import { FreeModels } from "./blocks/FreeModels";
import { ProviderGroup } from "./blocks/ProviderGroup";
import { ProvidersToolbar } from "./blocks/ProvidersToolbar";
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

/** Cloud: connect a provider and every key you gave, the free models, the models you allow, and the catalogue. */
export function CloudSection() {
  return (
    <SectionBody
      section="cloud"
      blocks={{
        free: <FreeModels />,
        connect: <ConnectProvider />,
        allowlist: <CloudAllowlist />,
        browse: <CatalogPanel scope="cloud" />,
        providers: <ProviderGroup group="cloud" toolbar={<ProvidersToolbar />} />,
      }}
    />
  );
}
