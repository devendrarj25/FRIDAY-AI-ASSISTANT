/** Every repository of the Hub, and the three ways to a new one: add it, create it on GitHub, or fill an empty one. */
import { useState } from "react";
import { FileArchive, FolderUp, Loader2, Plus, Trash2, Unplug } from "lucide-react";
import { Github } from "@/components/friday/icons/github";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { DataTable, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { repoName, type HubRepo } from "./use-hub-repo";

export function RepositoriesSection({ repo }: { repo: HubRepo }) {
  const { list, selected, busy, error } = repo;
  const [address, setAddress] = useState("");
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [isPrivate, setPrivate] = useState(true);
  const linked = selected?.role === "linked";
  const visibility = (row: { visibility?: string; private: boolean }) =>
    row.visibility && row.visibility !== "unknown"
      ? row.visibility
      : row.private
        ? "private"
        : "not known yet";
  return (
    <>
      <HudPanel title="Connected repositories" hint={list ? `${list.length}` : "reading"}>
        {error ? (
          <ErrorState
            title="The repositories could not be read"
            error={error}
            onRetry={() => void repo.read()}
          />
        ) : !list ? (
          <LoadingState label="Reading the repositories…" />
        ) : (
          <DataTable
            pinLast
            columns={["Repository", "Visibility", "Token", "Do"]}
            rowKey={(index) => list[index]?.id ?? index}
            rows={list.map((row) => [
              <div key="n" className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-xs text-foreground">
                  {repoName(row)}
                  {row.id === selected?.id ? <StatusPill label="in use" tone="primary" /> : null}
                </p>
                <p className="text-meta text-muted-foreground">{row.repo || "not configured"}</p>
              </div>,
              <span key="v" className="text-xs text-muted-foreground">
                {visibility(row)}
              </span>,
              <StatusPill
                key="t"
                label={row.hasToken ? "stored" : "none"}
                tone={row.hasToken ? "accent" : "muted"}
              />,
              <div key="d" className="flex flex-wrap justify-end gap-1">
                {row.id !== selected?.id ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7"
                    disabled={busy !== ""}
                    aria-label={`Work on ${repoName(row)}`}
                    onClick={() => repo.select(row.id)}
                  >
                    Use
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7"
                  disabled={busy !== ""}
                  aria-label={`Test ${repoName(row)}`}
                  onClick={() => repo.test(row)}
                >
                  {busy === `test:${row.id}` ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Unplug className="size-3.5" />
                  )}
                  Test
                </Button>
                {row.role !== "self" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7"
                    disabled={busy !== ""}
                    aria-label={`Remove ${repoName(row)} from Hub`}
                    title="Remove from Hub"
                    onClick={() => repo.remove(row)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                ) : null}
              </div>,
            ])}
          />
        )}
      </HudPanel>

      <div className="grid gap-4 lg:grid-cols-2">
        <HudPanel title="Add a repository" icon={Plus}>
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void repo.add(address, token).then((added) => {
                // A key never stays in a field; the address stays when it was refused, to be corrected.
                setToken("");
                if (added) setAddress("");
              });
            }}
          >
            <Input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              aria-label="Repository address"
              placeholder="owner/name or https://github.com/owner/name"
              className="h-8 text-xs"
            />
            <div className="flex gap-2">
              <Input
                value={token}
                onChange={(event) => setToken(event.target.value)}
                aria-label="Access token"
                placeholder="token (optional, private repos)"
                type="password"
                autoComplete="off"
                className="h-8 min-w-0 flex-1 text-xs"
              />
              <Button
                size="sm"
                type="submit"
                disabled={busy !== "" || !address.trim()}
                title={!address.trim() ? "Paste a GitHub address first" : undefined}
              >
                {busy === "add" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Plus className="size-3.5" />
                )}
                Add repository
              </Button>
            </div>
            <p className="text-meta text-muted-foreground">
              A token is stored encrypted on this PC and never shown again. FRIDAY&apos;s own
              repository uses the token of Settings, Updates; adding it here only selects it.
            </p>
          </form>
        </HudPanel>

        <HudPanel title="New on GitHub" icon={FolderUp}>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-label="Name of the new repository"
                placeholder="new-repo-name"
                className="h-8 min-w-[9rem] flex-1 text-xs"
              />
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch checked={isPrivate} onCheckedChange={setPrivate} aria-label="private" />
                private
              </label>
              <Button
                size="sm"
                disabled={busy !== "" || !name.trim()}
                title={!name.trim() ? "Give it a name first" : undefined}
                onClick={() => repo.create(name, isPrivate).then((made) => made && setName(""))}
              >
                {busy === "create" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Github className="size-3.5" />
                )}
                Create GitHub repository
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== "" || !linked}
                title={linked ? undefined : "Pick a repository other than FRIDAY's own first"}
                onClick={() => repo.packagePush("zip")}
              >
                {busy === "zip" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <FileArchive className="size-3.5" />
                )}
                Package zip and push
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== "" || !linked}
                title={linked ? undefined : "Pick a repository other than FRIDAY's own first"}
                onClick={() => repo.packagePush("folder")}
              >
                {busy === "folder" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <FolderUp className="size-3.5" />
                )}
                Package folder and push
              </Button>
            </div>
            <p className="text-meta text-muted-foreground">
              A zip or a folder becomes the first commit of the repository in use. It must be an
              empty one, and never FRIDAY&apos;s own source.
            </p>
          </div>
        </HudPanel>
      </div>
    </>
  );
}
