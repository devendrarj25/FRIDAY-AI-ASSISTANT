import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { preferences } from "@/lib/friday/preferences";
import { askConfirm } from "@/lib/friday/ask-owner";
import { usePreferences } from "@/lib/friday/use-preferences";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { Input } from "@/components/ui/input";
import { EditField, SelectField } from "@/components/friday/settings/fields";
import { landingDestinations, resolveLandingPath } from "@/lib/friday/navigation";
import { githubConfig, githubSetConfig } from "@/lib/friday/github-updates";
import { desktopApi } from "@/lib/friday/desktop";
import { DATE_FORMATS, LANGUAGES, TIME_FORMATS, TIMEZONES } from "@/lib/friday/settings-runtime";

type StartupBridge = {
  getStartWithWindows?: () => Promise<boolean>;
  setStartWithWindows?: (enabled: boolean) => Promise<boolean>;
};

/**
 * General settings: how FRIDAY starts and closes, language and time, imports and builds.
 */
export function GeneralSettings() {
  const navigate = useNavigate();
  const prefs = usePreferences();
  const isOn = (k: string) => prefs.toggles[k] === true;
  const flip = (k: string) => preferences.setToggle(k, !isOn(k));
  const field = (k: string) => prefs.fields[k] ?? "";
  const setField = (k: string) => (value: string) => preferences.setField(k, value);
  const [githubTokenDraft, setGithubTokenDraft] = useState("");
  const [hasToken, setHasToken] = useState(false);
  const [savingToken, setSavingToken] = useState(false);
  // The portable EXE is a program you run, not an installation: it never starts at sign-in and never stays in the tray
  // or the background after its window is closed. Those switches show off and say why; the saved preferences, which
  // an installed FRIDAY in the same folder reads, are not touched.
  const [portable, setPortable] = useState(false);
  const [portableHome, setPortableHome] = useState("");
  const installedOnly = "Setup install only";

  useEffect(() => {
    const api = desktopApi() as StartupBridge | null;
    const read = () => {
      void api
        ?.getStartWithWindows?.()
        .then((on) => {
          if (typeof on === "boolean") preferences.setToggle("startup", on);
        })
        .catch(() => undefined);
    };
    // Only an installed FRIDAY mirrors the Windows sign-in entry into the saved preference.
    const info = desktopApi()?.paths?.();
    if (info) {
      void info
        .then((value) => {
          if (value?.portable) {
            setPortable(true);
            setPortableHome(value.portableHome ?? "");
          } else read();
        })
        .catch(read);
    } else read();
    void githubConfig()
      .then((cfg) => setHasToken(Boolean(cfg.hasToken)))
      .catch(() => undefined);
  }, []);

  /** An empty token removes the saved one. */
  const saveGithubToken = async (token: string) => {
    setSavingToken(true);
    try {
      const result = await githubSetConfig({ token });
      if (!result.ok) {
        toast.error(result.error || "Could not save GitHub token");
        return;
      }
      setGithubTokenDraft("");
      setHasToken(Boolean(token));
      toast.success(token ? "GitHub token saved to the credential store" : "GitHub token removed");
    } catch (error) {
      toast.error(`Could not save GitHub token: ${String((error as Error)?.message ?? error)}`);
    } finally {
      setSavingToken(false);
    }
  };
  const removeGithubToken = async () => {
    const yes = await askConfirm({
      title: "Remove the GitHub token?",
      lines: ["Friday Hub can no longer push or open pull requests until you save another one."],
      confirmLabel: "Remove",
      destructive: true,
    });
    if (yes) await saveGithubToken("");
  };

  const flipStartup = () => {
    if (portable) {
      toast.info(
        "The portable FRIDAY runs only while it is open. Install with Setup to start at sign-in.",
      );
      return;
    }
    const next = !isOn("startup");
    preferences.setToggle("startup", next);
    const api = desktopApi() as StartupBridge | null;
    if (!api?.setStartWithWindows) {
      toast.info("Start with Windows is applied by the FRIDAY desktop app");
      return;
    }
    void api
      .setStartWithWindows(next)
      .then((on) => {
        if (typeof on !== "boolean") return;
        preferences.setToggle("startup", on);
        if (on !== next)
          toast.error("Windows did not change it. Look at Windows Settings, Apps, Startup.");
      })
      .catch((error: unknown) => {
        preferences.setToggle("startup", !next);
        toast.error(`Start-up was not changed: ${String((error as Error)?.message ?? error)}`);
      });
  };

  const timezoneValue = (() => {
    const raw = field("timezone");
    const match = TIMEZONES.find((zone) => raw.includes(zone.value) || raw === zone.label);
    return match?.value ?? "Asia/Kolkata";
  })();

  return (
    <>
      <HudPanel title="General Settings">
        {portable ? (
          <p className="mb-2 text-note text-muted-foreground">
            This is the portable FRIDAY. It keeps its own settings and data
            {portableHome ? ` in ${portableHome}` : ""}, so an installed FRIDAY on this PC is not
            touched, and it runs only while its window is open.
          </p>
        ) : null}
        <ToggleRow
          label="Start Friday on system startup"
          {...(portable ? { hint: installedOnly } : {})}
          on={!portable && isOn("startup")}
          onToggle={flipStartup}
        />
        <ToggleRow
          label="Launch minimized to the tray"
          {...(portable ? { hint: installedOnly } : {})}
          on={!portable && isOn("launchMinimized")}
          onToggle={() => (portable ? flipStartup() : flip("launchMinimized"))}
        />
        <p className="mb-2 text-note text-muted-foreground">
          Needs Minimize to system tray. The tray icon still opens FRIDAY.
        </p>
        <ToggleRow
          label="Minimize to system tray"
          {...(portable ? { hint: installedOnly } : {})}
          on={!portable && isOn("tray")}
          onToggle={() => (portable ? flipStartup() : flip("tray"))}
        />
        <ToggleRow
          label="Run background services"
          on={isOn("background")}
          onToggle={() => flip("background")}
        />
        <ToggleRow
          label="Confirm before closing while tasks run"
          on={isOn("confirmExit")}
          onToggle={() => flip("confirmExit")}
        />
        <ToggleRow
          label="Write extra diagnostic breadcrumbs locally"
          on={isOn("telemetry")}
          onToggle={() => flip("telemetry")}
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Language"
            value={field("language") || "English"}
            options={LANGUAGES.map((item) => ({ value: item.value, label: item.label }))}
            onChange={setField("language")}
          />
          <SelectField
            label="Timezone"
            value={timezoneValue}
            options={TIMEZONES.map((item) => ({ value: item.value, label: item.label }))}
            onChange={(value) => {
              const zone = TIMEZONES.find((item) => item.value === value);
              preferences.setField("timezone", zone?.label ?? value);
            }}
          />
          <SelectField
            label="Date Format"
            value={
              DATE_FORMATS.includes(field("dateFormat") as (typeof DATE_FORMATS)[number])
                ? field("dateFormat")
                : "DD-MM-YYYY"
            }
            options={DATE_FORMATS.map((name) => ({ value: name, label: name }))}
            onChange={setField("dateFormat")}
          />
          <SelectField
            label="Time Format"
            value={
              TIME_FORMATS.includes(field("timeFormat") as (typeof TIME_FORMATS)[number])
                ? field("timeFormat")
                : "12 Hour"
            }
            options={TIME_FORMATS.map((name) => ({ value: name, label: name }))}
            onChange={setField("timeFormat")}
          />
          <SelectField
            label="Default landing page"
            value={resolveLandingPath(field("landingPage"))}
            options={landingDestinations().map((item) => ({ value: item.to, label: item.label }))}
            onChange={setField("landingPage")}
          />
        </div>
        <SettingLinks
          lead="In their own place:"
          items={[
            {
              label: "Desktop notifications and sounds",
              section: "notifications",
              setting: "Desktop notifications (Windows toasts)",
            },
            {
              label: "Automatic updates and the update channel",
              section: "updates",
              tab: "check",
              setting: "Update channel",
            },
            { label: "Brain and chat engine", section: "brain" },
          ]}
        />
      </HudPanel>

      <HudPanel title="Imports, GitHub & Builds">
        <ToggleRow
          label="Auto-scan imported folders and index them"
          on={isOn("autoIndex")}
          onToggle={() => flip("autoIndex")}
        />
        <ToggleRow
          label="Watch workspace files and rescan on change"
          on={isOn("repoWatch")}
          onToggle={() => flip("repoWatch")}
        />
        <ToggleRow
          label="Rebuild EXE + ZIP after a successful self-update"
          on={isOn("autoBuild")}
          onToggle={() => flip("autoBuild")}
        />
        <p className="mt-2 text-note text-muted-foreground">
          Rebuilds stay on Friday Hub → Build &amp; Release. This switch records the owner
          preference; FRIDAY does not run NSIS by herself.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Default import target"
            value={field("importTarget") || "Workspace"}
            options={["Workspace", "Skills", "Tools", "Agents"].map((name) => ({
              value: name,
              label: name,
            }))}
            onChange={setField("importTarget")}
          />
          <EditField
            label="Build output"
            value={field("buildOutput")}
            onChange={setField("buildOutput")}
          />
          <SelectField
            label="Archive format"
            value={field("archiveFormat") || "ZIP (all files)"}
            options={["ZIP (all files)", "TAR.GZ"].map((name) => ({ value: name, label: name }))}
            onChange={setField("archiveFormat")}
          />
        </div>
        <form
          className="mt-3 grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            if (githubTokenDraft.trim()) void saveGithubToken(githubTokenDraft.trim());
          }}
        >
          <label className="block">
            <span className="label-xs text-muted-foreground">GitHub token</span>
            <Input
              type="password"
              autoComplete="off"
              value={githubTokenDraft}
              placeholder={hasToken ? "Saved. Paste a new one to replace it" : "github_pat_…"}
              onChange={(event) => setGithubTokenDraft(event.target.value)}
              className="hud-tile mt-1 h-auto rounded-ctl border-primary/25 px-2.5 py-1.5 font-mono text-xs text-foreground"
            />
          </label>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              type="submit"
              disabled={!githubTokenDraft.trim() || savingToken}
              title={!githubTokenDraft.trim() ? "Paste a token first" : undefined}
            >
              Save token
            </Button>
            {hasToken ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={savingToken}
                onClick={() => removeGithubToken()}
              >
                Remove token
              </Button>
            ) : null}
          </div>
        </form>
        <p className="mt-1 text-note text-muted-foreground">
          The write token of Friday Hub, for commits, branches and pull requests. It is kept
          encrypted on this PC and never shown again. Updates have a read-only token of their own.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => navigate({ to: "/workspace" })}>
            <FolderOpen className="size-4" /> Manage folders →
          </Button>
        </div>
        <SettingLinks
          lead="Also:"
          items={[
            { label: "Check for updates", section: "updates", tab: "check" },
            { label: "Update repository and its token", section: "updates", tab: "repository" },
          ]}
        />
      </HudPanel>
    </>
  );
}
