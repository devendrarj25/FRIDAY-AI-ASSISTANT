/**
 * The settings and keys an item the owner added asks for (its manifest declares them). A setting is checked by main
 * before it is stored; a key goes straight to the encrypted store for this tool and the one host it names, and is never
 * read back: the page only knows whether one is stored.
 */
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Save, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { EmptyState, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi, safeCall, type ToolPackSettings } from "@/lib/friday/desktop";
import { SELECT_CLASS } from "../tools/tool-args";
import { aWord, useWords } from "./words";

type Loaded = Extract<ToolPackSettings, { ok: true }>;

export function PackSettingsFields({ id: packId, name }: { id: string; name: string }) {
  const words = useWords();
  const [stored, setStored] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await safeCall(
      `toolpacks:pack-settings:${packId}`,
      () => desktopApi()?.toolPackSettings?.(packId),
      { fallback: null },
    );
    if (result?.ok) {
      setStored(result);
      setError(null);
    } else setError(result?.error || "The settings could not be read.");
  }, [packId]);
  useEffect(() => deferEffect(() => void load()), [load]);

  const save = async (key: string, value: string | number | boolean) => {
    setSaving(key);
    try {
      const result = await safeCall(
        `toolpacks:pack-settings-set:${packId}`,
        () => desktopApi()?.setToolPackSettings?.(packId, { [key]: value }),
        { fallback: null },
      );
      if (!result?.ok) {
        toast.error(result?.error || "The setting could not be saved. Nothing was changed.");
        return;
      }
      setStored(result);
      setTyped(({ [key]: _saved, ...rest }) => rest);
      toast.success(`${name}: setting saved.`);
    } finally {
      setSaving(null);
    }
  };

  const saveKey = async (id: string, value: string) => {
    setSaving(id);
    try {
      const result = await safeCall(
        `toolpacks:secret-grant:${packId}:${id}`,
        () => desktopApi()?.grantToolSecret?.(packId, id, value),
        { fallback: null },
      );
      if (!result?.ok) {
        toast.error(result?.error || "The key could not be stored. Nothing was changed.");
        return;
      }
      setKeys(({ [id]: _saved, ...rest }) => rest);
      toast.success(value ? `${name}: key stored.` : `${name}: key removed.`);
      await load();
    } finally {
      setSaving(null);
    }
  };

  if (error)
    return (
      <ErrorState
        title="The settings could not be read"
        error={error}
        onRetry={() => void load()}
      />
    );
  if (!stored) return <LoadingState label="Reading the settings…" rows={2} />;
  if (!stored.fields.length && !stored.secrets.length)
    return (
      <EmptyState
        icon={SlidersHorizontal}
        title={`This ${words.one} asks for no settings`}
        hint={`${aWord(words.one).replace(/^a/, "A")} lists its settings and keys in its manifest; they show here when it has some.`}
      />
    );
  return (
    <div className="space-y-4" role="group" aria-label={`Settings of ${name}`}>
      {stored.fields.map((field) => {
        const id = `tool-setting-${field.key}`;
        const value = stored.values[field.key];
        const text = typed[field.key] ?? (value === undefined ? "" : String(value));
        return (
          <div key={field.key} className="space-y-1">
            {field.type === "boolean" ? (
              <label htmlFor={id} className="flex items-center gap-2 text-foreground">
                <Checkbox
                  id={id}
                  checked={value === true}
                  disabled={saving !== null}
                  onCheckedChange={(next) => void save(field.key, next === true)}
                />
                {field.label}
              </label>
            ) : (
              <>
                <label htmlFor={id} className="block text-foreground">
                  {field.label}
                </label>
                {field.type === "choice" ? (
                  <select
                    id={id}
                    value={text}
                    disabled={saving !== null}
                    onChange={(event) => void save(field.key, event.target.value)}
                    className={SELECT_CLASS}
                  >
                    {field.options?.includes(text) ? null : <option value={text}>Pick one</option>}
                    {(field.options ?? []).map((choice) => (
                      <option key={choice} value={choice}>
                        {choice}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="flex flex-wrap items-center gap-2">
                    <Input
                      id={id}
                      value={text}
                      maxLength={field.maxLength}
                      inputMode={field.type === "number" ? "decimal" : undefined}
                      onChange={(event) =>
                        setTyped((current) => ({ ...current, [field.key]: event.target.value }))
                      }
                      className="h-8 w-64 text-xs"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8"
                      disabled={
                        saving !== null ||
                        typed[field.key] === undefined ||
                        (field.type === "number" &&
                          (!text.trim() || !Number.isFinite(Number(text))))
                      }
                      title={typed[field.key] === undefined ? "Nothing was changed yet" : undefined}
                      onClick={() => save(field.key, field.type === "number" ? Number(text) : text)}
                    >
                      <Save className="size-3.5" />
                      Save
                    </Button>
                  </span>
                )}
              </>
            )}
            {field.help ? <p className="text-note text-muted-foreground">{field.help}</p> : null}
          </div>
        );
      })}
      {stored.secrets.map((secret) => {
        const id = `tool-key-${secret.id}`;
        const value = keys[secret.id] ?? "";
        return (
          <div key={secret.id} className="space-y-1">
            <label htmlFor={id} className="flex flex-wrap items-center gap-2 text-foreground">
              <KeyRound className="size-3.5 text-primary" aria-hidden="true" />
              {secret.label}
              <StatusPill
                label={secret.granted ? "stored" : "not set"}
                tone={secret.granted ? "accent" : "muted"}
              />
            </label>
            <span className="flex flex-wrap items-center gap-2">
              <Input
                id={id}
                type="password"
                autoComplete="off"
                value={value}
                placeholder={secret.granted ? "Type a new key to replace it" : "Paste the key"}
                onChange={(event) =>
                  setKeys((current) => ({ ...current, [secret.id]: event.target.value }))
                }
                className="h-8 w-64 text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={saving !== null || !value.trim()}
                title={value.trim() ? undefined : "Paste the key first"}
                onClick={() => saveKey(secret.id, value.trim())}
              >
                <Save className="size-3.5" />
                Store key
              </Button>
              {secret.granted ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8"
                  disabled={saving !== null}
                  onClick={() => saveKey(secret.id, "")}
                >
                  <Trash2 className="size-3.5" />
                  Remove key
                </Button>
              ) : null}
            </span>
            <p className="text-note text-muted-foreground">
              Sent only to {secret.host}, by FRIDAY herself. The code of the {words.one} never sees
              it.
            </p>
          </div>
        );
      })}
    </div>
  );
}
