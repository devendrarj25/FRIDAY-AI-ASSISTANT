/**
 * Repository and token: which repository FRIDAY follows, the read-only token for a private one (encrypted with
 * Electron safeStorage, never shown again), and what the repository answered. A public repository needs nothing.
 * FRIDAY never reads a gh login or GITHUB_TOKEN from the environment: this saved token is the only credential.
 */
import { PlugZap, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { connectionLabel } from "@/lib/friday/github-updates";
import { PROJECT_IDENTITY } from "@/lib/friday/brain/project-identity";
import { ACCESS_TEXT, installedSourceRef, isOfficialRepo, when } from "./shared";
import { useUpdates } from "./UpdatesContext";

export function RepositoryTab() {
  const c = useUpdates();
  const { desktop, config, connection, session, access } = c;
  // Reading GitHub and saving the encrypted settings wait only for this page's own job, never for a folder update.
  const locked = c.locked;
  const text = ACCESS_TEXT[access];
  return (
    <div className="space-y-4">
      <HudPanel
        title="Update source — GitHub repository"
        hint="FRIDAY only reads from this repository: releases, installers and the source zip. She never pushes or commits here. Pushing and releasing use the separate connection on Friday Hub."
        actions={
          <StatusPill
            label={desktop ? connectionLabel(session.state) : "desktop only"}
            tone={desktop ? c.sessionTone : "muted"}
          />
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-xs text-muted-foreground">
            Repository URL
            <Input
              value={config.repo}
              placeholder="https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT"
              onChange={(e) => c.edit({ repo: e.target.value })}
              onBlur={() => c.patch({ repo: c.shadow.current.repo })}
            />
            <button
              type="button"
              className="text-note text-accent underline-offset-2 hover:underline"
              disabled={locked || isOfficialRepo(config.repo, PROJECT_IDENTITY.repository)}
              onClick={() => c.patch({ repo: PROJECT_IDENTITY.repository })}
            >
              Use the official FRIDAY repository
            </button>
          </label>
          <label className="space-y-1 text-xs text-muted-foreground">
            Branch
            <Input
              value={config.branch}
              placeholder="main"
              onChange={(e) => c.edit({ branch: e.target.value })}
              onBlur={() => c.patch({ branch: c.shadow.current.branch })}
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={!desktop || locked} onClick={() => c.testConnection()}>
            <PlugZap className="size-4" /> Test connection
          </Button>
          <StatusPill label={text.title} tone={text.tone} />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {text.hint}
          {access === "rate-limited" && c.rateLimitedUntil
            ? ` GitHub's API limit comes back at ${when(c.rateLimitedUntil)}.`
            : ""}
          {connection && "testedAt" in connection && connection.testedAt
            ? ` Tested ${when(connection.testedAt)}.`
            : ""}
        </p>

      </HudPanel>

      <HudPanel
        title="Read-only access token"
        hint="Only for a private repository, or to raise GitHub's request limit. A public repository needs no token. FRIDAY never reads your gh login or a GITHUB_TOKEN from the environment: this token is the only credential, and it is sent only to api.github.com."
        actions={
          <StatusPill
            label={config.hasUpdateToken ? "stored, encrypted" : "none"}
            tone={config.hasUpdateToken ? "primary" : "muted"}
          />
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-xs text-muted-foreground">
            Read-only access token{" "}
            {config.hasUpdateToken
              ? "(stored, encrypted — never shown again)"
              : config.updateTokenShared
                ? "(using the Friday Hub token — add a read-only one)"
                : "(private repos or GitHub rate limits; Contents: Read-only)"}
            {config.hasUpdateToken && !c.changingToken ? (
              <p className="rounded-surface border border-border/60 bg-background/40 px-3 py-2 text-xs text-foreground">
                A token is stored on this PC (Electron safeStorage). It cannot be read back.
              </p>
            ) : c.showTokenField ? (
              <Input
                type="password"
                autoComplete="off"
                value={c.token}
                placeholder="github_pat_… (Contents: Read-only)"
                onChange={(e) => c.setToken(e.target.value)}
              />
            ) : (
              <p className="rounded-surface border border-border/60 bg-background/40 px-3 py-2 text-xs">
                No token needed for a public repository. Add one only for a private repository or when
                GitHub's request limit is in the way.
              </p>
            )}
          </label>
          <div className="flex flex-wrap items-end gap-2">
            {c.showTokenField ? (
              <Button
                variant="outline"
                disabled={!c.token || locked}
                onClick={() =>
                  c.run("token", async () => {
                    await c.patch({ updateToken: c.token });
                    c.setToken("");
                    c.setChangingToken(false);
                    toast.success("Token encrypted into this workspace's credential store.");
                  })
                }
              >
                Save token
              </Button>
            ) : config.hasUpdateToken ? (
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => {
                  c.setChangingToken(true);
                  c.setToken("");
                }}
              >
                Change token
              </Button>
            ) : (
              <Button variant="outline" disabled={locked} onClick={() => c.setChangingToken(true)}>
                Add token
              </Button>
            )}
            {config.hasUpdateToken ? (
              <Button variant="outline" disabled={!desktop || locked} onClick={() => c.testToken()}>
                <KeyRound className="size-4" /> Test token
              </Button>
            ) : null}
            {config.hasUpdateToken ? (
              <Button
                variant="ghost"
                disabled={locked}
                onClick={() =>
                  c.run("token-clear", async () => {
                    await c.patch({ updateToken: null });
                    c.setChangingToken(false);
                    c.setToken("");
                  })
                }
              >
                Clear
              </Button>
            ) : null}
            {c.changingToken ? (
              <Button
                variant="ghost"
                disabled={locked}
                onClick={() => {
                  c.setChangingToken(false);
                  c.setToken("");
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
        {c.tokenTest ? (
          <p role="status" className="mt-3 text-xs text-muted-foreground">
            {c.tokenTest.message || c.tokenTest.error || "The token was judged by GitHub."}
            {c.tokenTest.tokenExpiresAt
              ? ` Expires ${when(typeof c.tokenTest.tokenExpiresAt === "number" ? c.tokenTest.tokenExpiresAt : Date.parse(c.tokenTest.tokenExpiresAt))}.`
              : ""}
            {typeof c.tokenTest.rate?.remaining === "number"
              ? ` ${c.tokenTest.rate.remaining} API requests left.`
              : ""}
          </p>
        ) : null}
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
          <li>On GitHub create a fine-grained token for this repository only.</li>
          <li>Give it one permission: Contents, Read-only. Nothing that can write.</li>
          <li>Paste it here and press Save token, then Test connection.</li>
        </ol>
        <p className="mt-2 text-note text-muted-foreground">
          Friday Hub write token: {config.hasToken ? "saved (used only on Friday Hub)" : "none"}.
        </p>

      {connection ? (
          <div className="mt-3 rounded-surface border border-border/60 p-3 text-xs">
            {connection.ok ? (
              <div className="space-y-1">
                <p className="text-foreground">
                  {connection.repo} · {connection.private ? "private" : "public"} · default branch{" "}
                  {connection.defaultBranch}
                </p>
                <div className="flex flex-wrap gap-2">
                  <StatusPill
                    label={connection.authenticated ? "token: stored" : "token: none"}
                    tone={connection.authenticated ? "primary" : "muted"}
                  />
                  {connection.authenticated ? (
                    <StatusPill
                      label={
                        connection.tokenScope === "write-capable"
                          ? "token can also write"
                          : "token is read-only"
                      }
                      tone={connection.tokenScope === "write-capable" ? "warning" : "primary"}
                    />
                  ) : null}
                  <StatusPill
                    label={connection.private ? "visibility: private" : "visibility: public"}
                    tone={connection.private ? "warning" : "primary"}
                  />
                </div>
                <p className="text-muted-foreground">
                  Newest official release:{" "}
                  {connection.latestOfficial
                    ? `${connection.latestOfficial.tag} (${connection.latestOfficial.files} files)`
                    : "none published"}
                  {" · "}Newest test build:{" "}
                  {connection.latestTest
                    ? `${connection.latestTest.tag} (${connection.latestTest.files} files)`
                    : "none published"}
                </p>
                {connection.warning ? (
                  <p className="text-muted-foreground">{connection.warning}</p>
                ) : null}
              </div>
            ) : (
              <p className="text-muted-foreground">{connection.error || "Connection failed."}</p>
            )}
          </div>
        ) : null}
        <div className="mt-3 space-y-1 text-xs text-muted-foreground">
          {desktop && session.message ? (
            <p>
              Session: {connectionLabel(session.state)} — {session.message}
            </p>
          ) : null}
          <p>Installed ref: {installedSourceRef({ config, check: c.check, rootStatus: c.root.status }) || "unknown"}</p>
        </div>
      </HudPanel>
    </div>
  );
}
