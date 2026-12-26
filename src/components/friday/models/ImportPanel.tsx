import { useState } from "react";
import { toast } from "sonner";
import { FolderOpen, Plus, Upload } from "lucide-react";
import { HudPanel } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { desktopApi, type ModelImportItem } from "@/lib/friday/desktop";
import type { useModels } from "@/lib/friday/use-models";
import { ImportCard } from "./local/ImportCard";
import { ImportedRow } from "./local/ImportedRow";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";

/**
 * Local > Add your own: choose or drop files, see what they are and which program runs them, then add them. The kinds
 * and runners come from config/model-runners.json through the main process.
 */
export function ImportPanel({ state }: { state: ReturnType<typeof useModels> }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [picking, setPicking] = useState(false);
  const [over, setOver] = useState(false);
  const desktop = state.bridge === "desktop" && Boolean(desktopApi()?.importModel);

  const openVoice = useOpenVoiceSettings();
  const [found, setFound] = useState<ModelImportItem[]>([]);
  const [looking, setLooking] = useState(false);
  const [refused, setRefused] = useState("");

  /** Looks at what was picked and shows it; nothing is copied before he adds it. */
  const look = async (paths: string[]) => {
    const clean = paths.map((p) => p.trim()).filter(Boolean);
    const inspect = desktopApi()?.inspectModelImport;
    if (!clean.length || !inspect) return;
    setLooking(true);
    setRefused("");
    try {
      const seen = await inspect(clean);
      if (!seen.items?.length) setRefused(seen.error || "Nothing could be read there");
      const fresh = new Set((seen.items ?? []).map((item) => item.path));
      setFound((now) => [
        ...(seen.items ?? []),
        ...now.filter((item) => !fresh.has(item.path) && !clean.includes(item.path)),
      ]);
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
    } finally {
      setLooking(false);
    }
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
      if (picked?.ok) await look(picked.paths);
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
    void look(paths);
  };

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
            FRIDAY looks at the file first and says what it is, whether it fits this PC and which
            program runs it. After it is added and has answered a test it is ready to use.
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
                  void look([path]);
                  setPath("");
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
                void look([path]);
                setPath("");
              }}
            >
              <Plus className="size-4" />
              Import model
            </Button>
          </div>
        </div>

        {looking ? (
          <p role="status" className="text-meta text-muted-foreground">
            Looking at the file…
          </p>
        ) : null}
        {refused ? (
          <p role="alert" className="text-meta text-destructive">
            {refused}
          </p>
        ) : null}
        {found.length ? (
          <section aria-label="What you picked" className="space-y-2">
            <p className="label-xs text-primary/80">What it is</p>
            <ul className="space-y-2">
              {found.map((item) => (
                <ImportCard
                  key={item.path}
                  item={item}
                  name={found.length === 1 ? name.trim() : ""}
                  system={state.system}
                  onDone={() => {
                    setFound((now) => now.filter((one) => one !== item));
                    if (found.length === 1) setName("");
                  }}
                  onLook={(folder) => {
                    setFound((now) => now.filter((one) => one !== item));
                    void look([folder]);
                  }}
                  onVoice={openVoice}
                />
              ))}
            </ul>
          </section>
        ) : null}

        <div className="border-t border-border pt-3">
          <p className="label-xs mb-2 text-muted-foreground">Imported ({state.imported.length})</p>
          {state.imported.length === 0 ? (
            <p className="text-note text-muted-foreground">Nothing imported yet.</p>
          ) : (
            <ul className="space-y-2">
              {state.imported.map((row) => (
                <ImportedRow key={row.id} row={row} own={state.ownSpecs} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </HudPanel>
  );
}
