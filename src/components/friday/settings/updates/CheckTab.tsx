/**
 * Check: ask GitHub now, see which road answered (API or the github.com pages) and the rate-limit state, choose the
 * channel, read the answer, and set the automatic checks.
 */
import { FlaskConical, PlugZap, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { brain as brainStore } from "@/lib/friday/brain-engine";
import { useBrain } from "@/lib/friday/use-brain";
import { CheckResults } from "./CheckResults";
import { foundBy, rateLimitActive, relativeTime, when, type Tone } from "./shared";
import { useUpdates } from "./UpdatesContext";

const clock = (ms?: number) =>
  ms ? new Date(ms).toLocaleTimeString(undefined, { timeStyle: "short" }) : "";

type Way = { name: string; state: string; tone: Tone; note: string };

/** One row per way FRIDAY reads GitHub, from what the last check really reported (nothing invented). */
function ways(c: ReturnType<typeof useUpdates>): Way[] {
  const check = c.check;
  const limited = Boolean(check?.rateLimitedUntil && check.rateLimitedUntil > (check.at ?? 0));
  const web = Boolean(check?.viaWeb || check?.source === "github-web");
  const tried = Boolean(check);
  return [
    {
      name: "GitHub API (releases, tags, commits)",
      state: !tried ? "not tried yet" : limited ? "limit used up" : web ? "no answer" : "answered",
      tone: !tried ? "muted" : web || limited ? "warning" : "primary",
      note: limited
        ? `The request limit comes back at ${clock(check?.rateLimitedUntil)}.`
        : web
          ? "The API refused or did not answer, so the next way was used at once."
          : tried
            ? "The first and preferred way."
            : "Press Check for updates.",
    },
    {
      name: "github.com pages (feed, release page, file list)",
      state: !tried ? "standby" : web ? "answered" : "not needed",
      tone: web ? "primary" : "muted",
      note: "No token and no limit of the API apply. FRIDAY switches to it the moment the API fails.",
    },
    {
      name: "Update token",
      state: c.config.hasUpdateToken ? (check?.tokenIgnored ? "set aside" : "saved") : "none",
      tone: c.config.hasUpdateToken ? (check?.tokenIgnored ? "accent" : "primary") : "muted",
      note: check?.tokenIgnored
        ? "This public repository was read without it because the token was stale or limited."
        : c.config.hasUpdateToken
          ? "Sent only to api.github.com."
          : "Not needed for a public repository.",
    },
  ];
}

export function CheckTab() {
  const c = useUpdates();
  const brainState = useBrain();
  const { desktop, config, check, connection } = c;
  const rate = connection?.rateLimit ?? check?.rate;
  return (
    <div className="space-y-4">
      <HudPanel
        title="Check for updates"
        hint="FRIDAY reads GitHub first through the API and falls back at once to the github.com pages if it is limited or refuses. She only reads; nothing is changed by a check."
        actions={
          <StatusPill
            label={c.busy === "check" ? "checking" : `found by: ${foundBy(check)}`}
            tone={check?.viaWeb ? "accent" : "muted"}
          />
        }
      >
        <div className="flex flex-wrap gap-2">
          {/* Reading GitHub waits only for this page's own job, never for a folder update. */}
          <Button variant="outline" disabled={!desktop || c.locked} onClick={() => c.testConnection()}>
            <PlugZap className="size-4" /> Test connection
          </Button>
          <Button variant="outline" disabled={!desktop || c.locked} onClick={() => c.checkNow()}>
            <RefreshCw className={c.busy === "check" ? "size-4 animate-spin" : "size-4"} /> Check for
            updates
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Last check: {config.lastCheck ? `${relativeTime(config.lastCheck)} (${when(config.lastCheck)})` : "never"}
        </p>
        <ul className="mt-3 space-y-2" aria-label="Ways FRIDAY reads GitHub">
          {ways(c).map((way) => (
            <li
              key={way.name}
              className="flex flex-wrap items-start justify-between gap-2 rounded-surface border border-border/60 p-3 text-xs"
            >
              <div className="min-w-0">
                <p className="text-sm text-foreground">{way.name}</p>
                <p className="mt-0.5 text-muted-foreground">{way.note}</p>
              </div>
              <StatusPill label={way.state} tone={way.tone} />
            </li>
          ))}
        </ul>
        <div className="mt-3 rounded-surface border border-border/60 bg-background/40 p-3 text-xs">
          <p className="text-note uppercase tracking-wide text-accent">GitHub request limit</p>
          {c.rateLimitedUntil && rateLimitActive(c.rateLimitedUntil) ? (
            <p className="mt-1 text-foreground">
              The API limit is used up until {clock(c.rateLimitedUntil)}. The web road answers
              instead, so checks and downloads keep working.
            </p>
          ) : rate && typeof rate.remaining === "number" ? (
            <p className="mt-1 text-foreground">
              {rate.remaining}
              {rate.limit ? ` of ${rate.limit}` : ""} API requests left
              {rate.resetAt ? `, resets at ${clock(rate.resetAt)}` : ""}.
            </p>
          ) : (
            <p className="mt-1 text-muted-foreground">
              Not read yet. Test connection or Check for updates reads it.
            </p>
          )}
        </div>
      </HudPanel>

      <HudPanel
        title="Update channel"
        hint="Stable installs official GitHub Releases only. Test shows test builds instead — they are never installed automatically, never downgrade FRIDAY and never become official releases."
        actions={
          <StatusPill
            label={config.updateChannel === "test" ? "TEST" : "STABLE"}
            tone={config.updateChannel === "test" ? "warning" : "primary"}
          />
        }
      >
        <div className="flex flex-wrap gap-2">
          <Button
            variant={config.updateChannel === "test" ? "outline" : "default"}
            aria-pressed={config.updateChannel !== "test"}
            disabled={c.locked}
            onClick={() =>
              c.run("channel-stable", async () => {
                if (c.shadow.current.updateChannel === "stable") return;
                if (!(await c.patch({ updateChannel: "stable" }))) return;
                // Leaving TEST hides every test build again.
                c.setCheck(null);
                c.setUnified([]);
                c.setBundles([]);
                void c.loadUnified();
                void c.loadBundles("stable");
                toast.success("Stable channel — official GitHub Releases only.");
              })
            }
          >
            <ShieldCheck className="size-4" /> Stable
          </Button>
          <Button
            variant={config.updateChannel === "test" ? "default" : "outline"}
            aria-pressed={config.updateChannel === "test"}
            disabled={c.locked}
            onClick={() =>
              c.run("channel-test", async () => {
                if (c.shadow.current.updateChannel === "test") return;
                if (!(await c.patch({ updateChannel: "test" }))) return;
                c.setCheck(null);
                c.setUnified([]);
                c.setBundles([]);
                void c.loadUnified();
                void c.loadBundles("test");
                toast.warning("Test channel — test builds only. Nothing installs on its own.");
              })
            }
          >
            <FlaskConical className="size-4" /> Include test builds
          </Button>
        </div>
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          <p>
            Installed test build:{" "}
            {config.testAppliedRef ? config.testAppliedRef.slice(0, 16) : "none"}
          </p>
          {config.updateChannel === "test" ? (
            <p className="text-warning">
              TEST channel active — official releases are hidden and publishing a release is blocked
              until you switch back to Stable.
            </p>
          ) : null}
        </div>
      </HudPanel>

      <CheckResults />

      <HudPanel
        title="Automatic updates"
        hint="FRIDAY checks in the background and asks before touching anything, unless you let her apply updates on her own."
      >
        <ToggleRow
          label="Check this repository automatically"
          hint={`Every ${config.intervalHours} hour(s)`}
          on={config.autoCheck}
          onToggle={() => c.flip("autoCheck")}
        />
        <ToggleRow
          label="Download new versions in the background"
          hint="Only fetches and checks the installer so Install is instant. Nothing is installed until you press Install. TEST builds are never fetched on their own."
          on={config.autoDownload}
          onToggle={() => c.flip("autoDownload")}
        />
        <ToggleRow
          label="Let FRIDAY apply updates herself"
          hint="Applies to a source checkout only; an installed FRIDAY always asks before it installs. Still backs up and can roll back."
          on={config.autoApply}
          onToggle={() => c.flip("autoApply")}
        />
        <ToggleRow
          label="Check for model/app updates on start"
          hint="Also looks for newer models, plugins, modules, agents and providers when FRIDAY starts."
          on={brainState.settings.checkUpdatesOnStart}
          onToggle={() => brainStore.toggleSetting("checkUpdatesOnStart")}
        />
        <label className="mt-2 block space-y-1 text-xs text-muted-foreground">
          Check interval (hours)
          <Input
            type="number"
            min={1}
            max={168}
            value={config.intervalHours}
            onChange={(e) => c.edit({ intervalHours: Number(e.target.value) || 6 })}
            onBlur={() => c.patch({ intervalHours: c.shadow.current.intervalHours })}
          />
        </label>
      </HudPanel>
    </div>
  );
}
