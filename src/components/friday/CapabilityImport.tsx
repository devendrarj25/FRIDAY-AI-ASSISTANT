/**
 * FRIDAY · shared "add from file / add from GitHub / install the starter set" actions.
 *
 * The Plugins page has always been able to import a pack from a manifest file;
 * this is that exact flow (marketplace.installFromFile → capabilities:install-file)
 * lifted into one component so Skills, Tools, Modules, Workflows and Agents use
 * it too instead of each growing its own importer.
 *
 * "From GitHub" is a second SOURCE for the same pipeline: the manifests are
 * fetched through the GitHub connector's read-only actions and handed to the
 * identical install/validation path the file import uses.
 *
 * The accepted manifest format (JSON only), the per-tree schema, real examples
 * and what happens after an import are documented in
 * `docs/FRIDAY_IMPORT_FORMAT.md`.
 *
 * A zip, a folder, a dropped file and a git address are the page's own buttons
 * (capability/AddPanel.tsx, use-import.ts), the same for every kind.
 */
import { useState } from "react";
import { FileUp, Loader2, Sparkles } from "lucide-react";
import { Github } from "@/components/friday/icons/github";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { reportVerification } from "@/components/friday/capability-verification";
import type { CapabilityTree } from "@/lib/friday/capability-trees";
import {
  installFromFile,
  installFromGithub,
  installStarterSet,
  marketplaceSupported,
  missingStarterPacks,
  type CapabilityVerification,
} from "@/lib/friday/marketplace";

export interface CapabilityImportProps {
  tree: CapabilityTree;
  /** Ids already on disk (`tree/segment/slug`). */
  installedIds: string[];
  onChanged: () => unknown;
  label?: string;
}

export function CapabilityImport({
  tree,
  installedIds,
  onChanged,
  label = "Add from file",
}: CapabilityImportProps) {
  const [busy, setBusy] = useState<"file" | "starter" | "github" | null>(null);
  const [repoOpen, setRepoOpen] = useState(false);
  const [repoUrl, setRepoUrl] = useState("");
  const supported = marketplaceSupported();
  const missing = supported ? missingStarterPacks(tree, installedIds) : [];

  const fromFile = async () => {
    setBusy("file");
    const result = await installFromFile(tree);
    setBusy(null);
    if (result?.ok) {
      await onChanged();
      reportVerification(
        (result as { verification?: CapabilityVerification[] }).verification,
        `Imported into ${tree}.`,
        onChanged,
      );
    } else if (result?.error && result.error !== "cancelled") {
      toast.error(result.error);
    }
  };

  const fromGithub = async () => {
    if (!repoUrl.trim()) return;
    setBusy("github");
    const result = await installFromGithub(tree, repoUrl.trim());
    setBusy(null);
    if (result?.ok) {
      setRepoUrl("");
      setRepoOpen(false);
      await onChanged();
      reportVerification(
        (result as { verification?: CapabilityVerification[] }).verification,
        `Imported into ${tree} from GitHub.`,
        onChanged,
      );
    } else if (result?.error) {
      toast.error(result.error);
    }
  };

  const starters = async () => {
    setBusy("starter");
    const result = await installStarterSet(tree, installedIds);
    setBusy(null);
    await onChanged();
    if (result.installed.length)
      reportVerification(
        result.verification,
        `Installed ${result.installed.length} default ${tree}.`,
        onChanged,
      );
    if (result.failed.length) toast.error(`Could not install: ${result.failed.join(", ")}`);
  };

  return (
    <>
      {missing.length > 0 && (
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={starters}>
          {busy === "starter" ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Sparkles className="size-4" />
          )}
          Install defaults ({missing.length})
        </Button>
      )}
      {repoOpen && (
        <Input
          value={repoUrl}
          onChange={(event) => setRepoUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void fromGithub();
          }}
          placeholder="https://github.com/owner/repo"
          aria-label="GitHub repository"
          className="h-8 w-56 font-mono text-xs"
          disabled={busy !== null}
        />
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={!supported || busy !== null}
        onClick={() => (repoOpen ? void fromGithub() : setRepoOpen(true))}
      >
        {busy === "github" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Github className="size-4" />
        )}
        {repoOpen ? "Import repo" : "From GitHub"}
      </Button>
      <Button size="sm" disabled={!supported || busy !== null} onClick={fromFile}>
        {busy === "file" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <FileUp className="size-4" />
        )}
        {label}
      </Button>
    </>
  );
}
