import { useState, type ReactNode } from "react";
import {
  BadgeCheck,
  CircleHelp,
  Cloud,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Plug,
  RefreshCw,
  X,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import type { CloudCard } from "@/lib/friday/models-cloud";
import { ModelChipPill } from "../ModelChipPill";

/**
 * One connected cloud provider. Connected (the key was accepted and the provider listed its models) and Verified (a live
 * probe confirmed a model answers) are two chips and never one. The key is write-only: the card says whether one is
 * stored, never what it is. A stored key is never permission to spend: the line says what can answer today.
 */
export function KeyCard({
  card,
  onTest,
  onDisconnect,
  onReplace,
  children,
}: {
  card: CloudCard;
  onTest: () => void;
  onDisconnect: () => void;
  onReplace: () => void;
  /** What else the provider list says and offers about it (its page, its models, free-tier marks). */
  children?: ReactNode;
}) {
  const [confirm, setConfirm] = useState(false);
  const checking = card.state === "checking";
  const failed = card.state === "not-accepted";
  return (
    <li
      data-cloud-card={card.id}
      data-card-state={card.state}
      aria-label={card.name}
      className="hud-tile flex min-w-0 flex-col gap-2 rounded-surface p-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Cloud className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <h3 className="min-w-0 truncate text-sm font-semibold" title={card.name}>
          {card.name}
        </h3>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {checking ? (
          <StatusPill label="Checking" tone="warning" icon={RefreshCw} />
        ) : failed ? (
          <StatusPill label="Not accepted" tone="destructive" icon={X} />
        ) : (
          <StatusPill label="Connected" tone="accent" icon={Plug} />
        )}
        {card.connected ? (
          card.verified ? (
            <StatusPill label="Verified" tone="accent" icon={BadgeCheck} />
          ) : (
            <StatusPill label="Not verified yet" tone="muted" icon={CircleHelp} />
          )
        ) : null}
        <StatusPill label="Key stored" tone="muted" icon={KeyRound} />
      </div>

      {card.connected ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-card-counts="">
          <span>
            <strong>{card.found}</strong> {card.found === 1 ? "model" : "models"} found -{" "}
            <strong>{card.usable}</strong> usable now
          </span>
          {card.cost ? <ModelChipPill chip={card.cost} /> : null}
        </p>
      ) : null}
      <p
        className={failed ? "text-meta text-destructive" : "text-meta text-muted-foreground"}
        role={failed ? "alert" : undefined}
        data-card-line=""
      >
        {card.line}
      </p>
      {card.connected && card.latencyMs ? (
        <p className="text-meta-sm text-muted-foreground">Last check: {card.latencyMs} ms.</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="outline"
          disabled={checking || card.unsupported}
          aria-label={`Test ${card.name}`}
          onClick={onTest}
        >
          <FlaskConical className="size-4" />
          Test
        </Button>
        <Button
          size="sm"
          variant={failed ? "outline" : "ghost"}
          aria-label={`Replace the key for ${card.name}`}
          onClick={onReplace}
        >
          <KeyRound className="size-4" />
          Replace key
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Disconnect ${card.name}`}
          onClick={() => setConfirm(true)}
        >
          <X className="size-4 text-destructive" />
          Disconnect
        </Button>
        {card.docs ? (
          <a
            href={card.docs}
            target="_blank"
            rel="noreferrer"
            aria-label={`${card.name} docs`}
            className="ml-auto inline-flex items-center gap-1 rounded-ctl px-1.5 py-1 text-meta text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            Docs
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        ) : null}
      </div>

      {children}

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {card.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The stored key is removed from this PC. Its models stop answering until you connect it
              again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={onDisconnect}>Disconnect</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
