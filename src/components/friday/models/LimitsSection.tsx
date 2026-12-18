import { CatalogueStatus } from "./blocks/CatalogueStatus";
import { BillingPanel } from "./BillingPanel";
import { CostPolicy } from "./CostPolicy";
import { FreeTierDecisions } from "./FreeTierDecisions";
import { PrivacyFirewall } from "./PrivacyFirewall";
import { SectionBody } from "./SectionBody";
import { UsageSpend } from "./UsageSpend";

/** Limits: the privacy firewall and billing safety (Daily), then free proof, decisions, cost policy and usage (Manage). */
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
