import { useState } from "react";
import { Pencil, RadioTower } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { providerById, type ProviderId } from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { useModels } from "@/lib/friday/use-models";
import { SELECT_CLASS } from "../chat/chat-bits";
import { ProviderUse } from "../ProviderUse";

/**
 * The part of an engine tile that comes from its server: the address (another port, or any server of the same kind that
 * runs on this PC), how fast it answered, a health check, and which of its models answer. An engine that is only a program (no server FRIDAY talks to) draws nothing.
 */
export function EngineFacts({ engineId }: { engineId: string }) {
  const state = useModels();
  const registry = useModelRegistry();
  const provider = providerById.get(engineId as ProviderId);
  const ps = state.providerState[engineId];
  const [address, setAddress] = useState<string | null>(null);
  const [note, setNote] = useState("");
  if (!provider || provider.kind !== "local" || !ps) return null;
  const save = async (next: string) => {
    const done = await engine.setLocalAddress(provider.id, next);
    setNote(done.ok ? "Saved. Checking it now." : `Not saved: ${done.error}.`);
    if (done.ok) setAddress(null);
  };
  return (
    <div data-engine-facts={engineId} className="mt-2 space-y-1 border-t border-border/60 pt-2">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-meta-sm text-muted-foreground" title={ps.endpoint}>
          {ps.endpoint}
          {ps.online && ps.latencyMs != null ? ` · ${ps.latencyMs} ms` : ""}
          {ps.online ? ` · ${ps.models} ${ps.models === 1 ? "model" : "models"}` : ""}
        </p>
        {engineId === "ollama" ? null : (
          <Button
            size="sm"
            variant="ghost"
            title="Change its address"
            aria-label={`Change the address of ${provider.name}`}
            aria-expanded={address !== null}
            onClick={() => {
              setNote("");
              setAddress((now) => (now === null ? ps.endpoint : null));
            }}
          >
            <Pencil className="size-3.5" />
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => engine.testProvider(provider.id)}
          title="Health check"
          aria-label={`Health check ${provider.name}`}
          disabled={Boolean(ps.checking)}
        >
          <RadioTower className="size-3.5" />
        </Button>
      </div>
      {address !== null ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save(address);
          }}
        >
          <Input
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            aria-label={`Address of ${provider.name}`}
            placeholder={provider.endpoint}
            className="h-8 min-w-0 flex-1 font-mono text-xs"
          />
          <Button size="sm" type="button" variant="outline" onClick={() => void save(address)}>
            Save
          </Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => void save("")}>
            Default address
          </Button>
        </form>
      ) : null}
      {note ? (
        <p role="status" className="text-meta-sm text-muted-foreground">
          {note}
        </p>
      ) : null}
      {ps.online ? (
        <ProviderUse
          providerId={provider.id}
          name={provider.name}
          checking={Boolean(ps.checking)}
          connected
          found={ps.models}
          models={registry.models}
          cloud={false}
        />
      ) : null}
    </div>
  );
}

/** The model an engine is started with, when more than one on this PC would do. */
export function ModelToRun({
  engineName,
  choices,
  value,
  onChange,
}: {
  engineName: string;
  choices: readonly { path: string; name: string }[];
  value: string;
  onChange: (path: string) => void;
}) {
  return (
    <label className="mt-2 flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
      <span>Model to run</span>
      <select
        aria-label={`Model to run in ${engineName}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${SELECT_CLASS} min-w-0 max-w-full flex-1`}
      >
        <option value="">Choose a model</option>
        {choices.map((one) => (
          <option key={one.path} value={one.path}>
            {one.name}
          </option>
        ))}
      </select>
    </label>
  );
}
