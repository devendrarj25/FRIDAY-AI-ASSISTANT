import { useState } from "react";
import { toast } from "sonner";
import { FolderOpen, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { askConfirm } from "@/lib/friday/ask-owner";
import { desktopApi } from "@/lib/friday/desktop";
import { formatGb, models as engine } from "@/lib/friday/models-engine";
import type { useModels } from "@/lib/friday/use-models";

export function ImportPanel({ state }: { state: ReturnType<typeof useModels> }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [picking, setPicking] = useState(false);
  const [over, setOver] = useState(false);
  const desktop = state.bridge === "desktop" && Boolean(desktopApi()?.importModel);

  const addAll = (paths: string[], displayName?: string) => {
    const clean = paths.map((p) => p.trim()).filter(Boolean);
    if (!clean.length) return;
    clean.forEach(
      (file) =>
        void engine.importModel({
          path: file,
          ...(clean.length === 1 && displayName ? { name: displayName } : {}),
        }),
    );
    toast(`${clean.length} model${clean.length > 1 ? "s" : ""} importing…`);
  };

  const pick = async (mode: "file" | "folder") => {
    const api = desktopApi();
    if (!api?.pickModelFiles) {
      toast("Choosing files needs the desktop app — paste the path below.");
      return;
    }
    setPicking(true);
    try {
      const picked = await api.pickModelFiles(mode);
      if (picked?.ok) addAll(picked.paths, name.trim());
      if (picked?.ok) setName("");
    } finally {
      setPicking(false);
    }
  };

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    const api = desktopApi();
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => api?.pathForFile?.(file) || "")
      .filter(Boolean);
    if (!paths.length) {
      toast.error("Could not read the dropped file — use Choose model files instead.");
      return;
    }
    addAll(paths, name.trim());
    setName("");
  };

  const remove = async (m: (typeof state.imported)[number]) => {
    const yes = await askConfirm({
      title: `Take ${m.name} off your models?`,
      lines: ["FRIDAY stops listing it. The file stays where it is on this PC."],
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!yes) return;
    engine.removeImport(m.id);
    toast(`${m.name} is off your models`);
  };

  const tone = (m: (typeof state.imported)[number]) =>
    m.state === "ready"
      ? "accent"
      : m.state === "importing"
        ? "primary"
        : m.state === "failed" || m.state === "not-responding"
          ? "destructive"
          : "muted";

  return (
    <HudPanel title="Add your own model" hint="GGUF · Safetensors · ONNX · PyTorch">
      <div className="space-y-3">
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          className={`rounded-surface border border-dashed p-4 text-center ${
            over ? "border-primary bg-primary/5" : "border-border/70"
          }`}
        >
          <p className="text-sm">Drop model files here, or choose them</p>
          <p className="mt-1 text-note text-muted-foreground">
            A GGUF is stored in your FRIDAY folder, registered with the local engine and tested; it
            then shows up in the model list ready to use.
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <Button size="sm" disabled={picking || !desktop} onClick={() => pick("file")}>
              <Upload className="size-4" />
              Choose model files
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={picking || !desktop}
              onClick={() => pick("folder")}
            >
              <FolderOpen className="size-4" />
              Choose a model folder
            </Button>
          </div>
          {!desktop ? (
            <p className="mt-2 text-note text-muted-foreground">
              Importing needs the desktop app; this preview cannot read files.
            </p>
          ) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
          <div>
            <p className="label-xs mb-1 text-muted-foreground">Display name (optional)</p>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My fine-tune 7B"
              className="h-9 text-xs"
            />
          </div>
          <div>
            <p className="label-xs mb-1 text-muted-foreground">Or paste a file or folder path</p>
            <Input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && path.trim()) {
                  addAll([path], name.trim());
                  setPath("");
                  setName("");
                }
              }}
              placeholder="C:\Models\my-model.gguf"
              className="h-9 font-mono text-xs"
            />
          </div>
          <div className="flex items-end">
            <Button
              size="sm"
              disabled={!path.trim() || !desktop}
              title={
                !desktop
                  ? "Importing needs the desktop app"
                  : path.trim()
                    ? "Check this file and add it to your models"
                    : "Paste a file or folder path first"
              }
              onClick={() => {
                addAll([path], name.trim());
                setPath("");
                setName("");
              }}
            >
              <Plus className="size-4" />
              Import model
            </Button>
          </div>
        </div>

        <div className="border-t border-border pt-3">
          <p className="label-xs mb-2 text-muted-foreground">Imported ({state.imported.length})</p>
          {state.imported.length === 0 ? (
            <p className="text-note text-muted-foreground">Nothing imported yet.</p>
          ) : (
            <ul className="space-y-2">
              {state.imported.map((m) => (
                <li key={m.id} className="rounded-surface border border-border/60 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm">{m.name}</p>
                        <StatusPill label={m.state ?? "stored"} tone={tone(m)} />
                      </div>
                      <p className="truncate text-meta-sm text-muted-foreground">
                        {m.format} · {m.sizeGb ? formatGb(m.sizeGb) : "size unknown"} · {m.path}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {m.state && m.state !== "ready" && m.state !== "importing" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Try ${m.name} again`}
                          title="Try again"
                          onClick={() => engine.importModel({ path: m.path, name: m.name })}
                        >
                          <RefreshCw className="size-3.5" />
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="Remove imported model"
                        title="Remove imported model"
                        onClick={() => remove(m)}
                      >
                        <Trash2 className="size-3.5 text-destructive" />
                      </Button>
                    </div>
                  </div>
                  {m.state === "importing" ? (
                    <div className="mt-1.5">
                      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${m.progress ?? 0}%` }}
                        />
                      </div>
                      <p className="mt-1 truncate text-meta-sm text-muted-foreground">{m.status}</p>
                    </div>
                  ) : m.note ? (
                    <p className="mt-1 text-note text-muted-foreground">{m.note}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </HudPanel>
  );
}
