import {
  Archive,
  BadgeCheck,
  Ban,
  CircleArrowUp,
  CircleCheck,
  CircleHelp,
  Cloud,
  Coins,
  Download,
  Gauge,
  HardDrive,
  KeyRound,
  Lock,
  PlugZap,
  Radio,
  RefreshCw,
  ShieldAlert,
  Timer,
  type LucideIcon,
} from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import type { ChipIcon, ModelChip } from "@/lib/friday/model-chips";

/** The icon each chip name maps to. The chip is understood without it: the label always carries the meaning. */
export const CHIP_ICONS: Record<ChipIcon, LucideIcon> = {
  "hard-drive": HardDrive,
  cloud: Cloud,
  "badge-check": BadgeCheck,
  coins: Coins,
  "circle-help": CircleHelp,
  gauge: Gauge,
  "check-circle": CircleCheck,
  "key-round": KeyRound,
  download: Download,
  timer: Timer,
  "shield-alert": ShieldAlert,
  "refresh-cw": RefreshCw,
  lock: Lock,
  "plug-zap": PlugZap,
  archive: Archive,
  "arrow-up-circle": CircleArrowUp,
  radio: Radio,
  ban: Ban,
};

/** One chip of the Models vocabulary (place, cost, fit, state): icon + words, with the reason as its tooltip. */
export function ModelChipPill({ chip }: { chip: ModelChip }) {
  return (
    <span
      className="model-chip"
      title={chip.reason || undefined}
      data-chip-kind={chip.kind}
      data-chip={chip.label}
    >
      <StatusPill label={chip.text} tone={chip.tone} icon={CHIP_ICONS[chip.icon]} />
    </span>
  );
}
