/** Everything that brings something in: files, a folder, an address, the clipboard, or a well known repository. */
import { useRef, useState } from "react";
import { ClipboardPaste, FolderUp, Link2, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilterTabs, HudPanel } from "@/components/friday/ui";
import type { ImportItem } from "@/lib/friday/import-engine";
import { cn } from "@/lib/utils";
import { TARGETS, type ImportDesk } from "./use-import-desk";

const OPEN_SOURCE = [
  { name: "ollama/ollama", note: "Local model runtime" },
  { name: "n8n-io/n8n", note: "Automation engine" },
  { name: "chroma-core/chroma", note: "Vector memory" },
  { name: "electron/electron", note: "Desktop shell" },
  { name: "ggml-org/llama.cpp", note: "GGUF inference" },
  { name: "open-webui/open-webui", note: "Chat UI reference" },
];

export function NewImport({ desk, onIn }: { desk: ImportDesk; onIn: (item: ImportItem) => void }) {
  const [address, setAddress] = useState("");
  const [token, setToken] = useState("");
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const reading = desk.busy || desk.busyWith("take") || desk.busyWith("address");
  const take = (list: FileList | File[] | null, source: "upload" | "folder") => {
    if (list?.length)
      void desk.takeFiles(Array.from(list), source).then((item) => item && onIn(item));
  };
  // The native picker keeps a large tree out of the browser's own file reading.
  const pick = async (kind: "zip" | "folder") => {
    const answer = await desk.pick(kind);
    if (answer === "none") (kind === "zip" ? fileRef : dirRef).current?.click();
    else if (answer !== "cancelled") onIn(answer);
  };
  const fetchIt = async (from: string) => {
    if (!from.trim() || reading) return;
    const item = await desk.fromAddress(from, token);
    if (!item) return;
    setAddress("");
    setToken("");
    onIn(item);
  };
  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        take(event.dataTransfer.files, "upload");
      }}
    >
      <HudPanel
        title="New import"
        hint={over ? "drop it here" : "files, folder, address or clipboard"}
        {...(over ? { className: "border-primary/60" } : {})}
      >
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <Button variant="outline" disabled={reading} onClick={() => pick("zip")}>
              <Upload className="size-4" /> Upload files or .zip
            </Button>
            <Button variant="outline" disabled={reading} onClick={() => pick("folder")}>
              <FolderUp className="size-4" /> Upload whole folder
            </Button>
            <Button variant="outline" disabled={reading} onClick={() => desk.paste()}>
              <ClipboardPaste className="size-4" /> Paste clipboard
            </Button>
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            aria-label="Pick files"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              take(files, "upload");
            }}
          />
          <input
            ref={dirRef}
            type="file"
            multiple
            hidden
            aria-label="Pick a folder"
            // webkitdirectory is typed by @types/react; the legacy directory attribute is not
            webkitdirectory=""
            {...{ directory: "" }}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              take(files, "folder");
            }}
          />

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void fetchIt(address);
            }}
          >
            <p className="label-xs text-muted-foreground">GitHub, zip, or file URL</p>
            <div className="mt-2 flex gap-2">
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                aria-label="GitHub, zip, or file URL"
                placeholder="https://github.com/owner/repo · owner/repo · https://…/file.zip"
                className="border-primary/25 bg-surface font-mono text-xs"
              />
              <Button
                type="submit"
                disabled={reading || !address.trim()}
                title={!address.trim() ? "Paste a GitHub address first" : undefined}
              >
                {reading ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Link2 className="size-4" />
                )}
                Import
              </Button>
            </div>
            <Input
              value={token}
              onChange={(e) => setToken(e.target.value)}
              type="password"
              autoComplete="off"
              aria-label="GitHub token"
              placeholder="Optional GitHub token — needed for private repos"
              className="mt-2 border-primary/25 bg-surface font-mono text-xs"
            />
          </form>

          <div>
            <p className="label-xs mb-2 text-muted-foreground">Import target</p>
            <FilterTabs
              wrap
              label="Import target"
              value={desk.target}
              onChange={desk.setTarget}
              tabs={TARGETS.map((key) => ({ key, label: key }))}
            />
            <p className="mt-1.5 text-xs text-muted-foreground">
              {desk.target === "Workspace"
                ? "FRIDAY works out what each file is and puts it where it belongs."
                : `Install takes only the ${desk.target} part of what you bring in.`}
            </p>
          </div>

          <div>
            <p className="label-xs text-muted-foreground">Popular open source</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {OPEN_SOURCE.map((repo) => (
                <button
                  key={repo.name}
                  type="button"
                  disabled={reading}
                  onClick={() => void fetchIt(repo.name)}
                  title={repo.note}
                  className={cn(
                    "friday-btn rounded-ctl border border-primary/25 bg-surface px-2 py-1 text-meta text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary",
                    reading && "opacity-50",
                  )}
                >
                  {repo.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </HudPanel>
    </div>
  );
}
