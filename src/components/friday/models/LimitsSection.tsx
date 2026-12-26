import { CatalogueStatus } from "./blocks/CatalogueStatus";
import { BillingPanel } from "./BillingPanel";
import { CostPolicy } from "./CostPolicy";
import { FreeTierDecisions } from "./FreeTierDecisions";
import { PrivacyFirewall } from "./PrivacyFirewall";
import { SectionBody } from "./SectionBody";
import { UsageSpend } from "./UsageSpend";

/** Limits: the privacy firewall, paid access and cost, the proof that a model is free, and usage. */
export function LimitsSection() {
  return (
    <SectionBody
      section="limits"
      blocks={{
        privacy: <PrivacyFirewall />,
        billing: <BillingPanel />,
        proof: <CatalogueStatus />,
        decisions: <FreeTierDecisions />,
        cost: <CostPolicy />,
        usage: <UsageSpend />,
      }}
    />
  );
}
