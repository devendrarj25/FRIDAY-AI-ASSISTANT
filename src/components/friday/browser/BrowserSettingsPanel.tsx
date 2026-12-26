/** The browser's own settings: where it starts, how it reaches the web, what a site may ask for, and cleaning up. */
import { useState } from "react";
import { toast } from "sonner";
import { Settings2 } from "lucide-react";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  SEARCH_ENGINES,
  clearBrowsingData,
  clearOriginCookies,
  cookieCount,
  type BrowserSettings,
} from "@/lib/friday/live-browser";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { Browser } from "./use-browser";

const SELECT =
  "h-7 w-full rounded-ctl border border-primary/20 bg-surface px-2 text-meta focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const PERMISSION: Record<string, string> = {
  media: "Camera and microphone",
  camera: "Camera",
  microphone: "Microphone",
  geolocation: "Location",
  notifications: "Notifications",
  clipboard: "Clipboard",
  "clipboard-read": "Read the clipboard",
  fullscreen: "Fullscreen",
  midi: "MIDI devices",
  pointerLock: "Hide the mouse pointer",
  popups: "Pop-ups",
};
const permissionName = (key: string) =>
  PERMISSION[key] ??
  key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/^./, (letter) => letter.toUpperCase());

export function BrowserSettingsPanel({ browser }: { browser: Browser }) {
  const { settings, setSettings, active } = browser;
  const [busy, setBusy] = useState(false);
  const save = (change: Partial<BrowserSettings>) => void browser.updateSettings(change);

  const clean = async (work: () => Promise<{ ok?: boolean; error?: string }>, done: string) => {
    setBusy(true);
    try {
      const answer = await work();
      if (answer.ok === false) toast.error(answer.error || "It could not be cleared.");
      else toast.success(done);
      browser.setCookies(await cookieCount());
    } catch (error) {
      toast.error((error as Error)?.message || "It could not be cleared.");
    }
    setBusy(false);
  };
  const clearAll = async () => {
    const yes = await askConfirm({
      title: "Clear cookies and cache?",
      lines: ["You are signed out of every site here, and FRIDAY's own web tools with you."],
      confirmLabel: "Clear",
      destructive: true,
    });
    if (yes) await clean(() => clearBrowsingData(), "Cookies and cache are cleared.");
  };
  const site = (() => {
    try {
      const url = new URL(active?.url ?? "");
      return /^https?:$/.test(url.protocol) ? url.hostname : "";
    } catch {
      return "";
    }
  })();

  return (
    <HudPanel title="Browser settings" icon={Settings2}>
      <div className="space-y-3 text-xs">
        <label className="block space-y-1">
          <span className="text-muted-foreground">Homepage</span>
          <Input
            value={settings.homepage}
            className="h-7 text-meta"
            onChange={(event) => setSettings({ ...settings, homepage: event.target.value })}
            onBlur={(event) => save({ homepage: event.target.value })}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-muted-foreground">Search engine</span>
          <select
            value={settings.searchEngine}
            onChange={(event) => save({ searchEngine: event.target.value })}
            className={SELECT}
          >
            {SEARCH_ENGINES.map((engine) => (
              <option key={engine.id} value={engine.id}>
                {engine.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-muted-foreground">
          A stored Brave key or a loopback SearXNG answers first. Brave plans use credits and are
          not a free tier. Keyless HTML scraping is last and may be blocked.
        </p>
        <label className="block space-y-1">
          <span className="text-muted-foreground">Network / VPN proxy</span>
          <select
            value={settings.proxyMode}
            onChange={(event) =>
              save({ proxyMode: event.target.value as BrowserSettings["proxyMode"] })
            }
            className={SELECT}
          >
            <option value="direct">This PC (Windows VPN still applies)</option>
            <option value="system">System proxy</option>
            <option value="fixed">SOCKS5 / HTTP proxy</option>
          </select>
        </label>
        {settings.proxyMode === "fixed" ? (
          <label className="block space-y-1">
            <span className="text-muted-foreground">Proxy rules</span>
            <Input
              value={settings.proxyRules}
              placeholder="socks5://127.0.0.1:1080"
              className="h-7 text-meta"
              onChange={(event) => setSettings({ ...settings, proxyRules: event.target.value })}
              onBlur={(event) => save({ proxyRules: event.target.value })}
            />
          </label>
        ) : null}
        <p className="text-note text-muted-foreground">
          FRIDAY does not ship a VPN tunnel. Use this PC&apos;s VPN, or point the proxy at yours.
          This is real Chromium — sites can still show CAPTCHAs. Login and purchase wait for your
          approval.
        </p>
        <div>
          <ToggleRow
            label="Block popups"
            on={settings.blockPopups}
            onToggle={() => save({ blockPopups: !settings.blockPopups })}
          />
          <ToggleRow
            label="Send Do Not Track"
            on={settings.doNotTrack}
            onToggle={() => save({ doNotTrack: !settings.doNotTrack })}
          />
          <ToggleRow
            label="Clear session on exit"
            on={settings.clearOnExit}
            onToggle={() => save({ clearOnExit: !settings.clearOnExit })}
          />
        </div>
        <div className="space-y-1">
          <p className="text-muted-foreground">Site permissions</p>
          {Object.entries(settings.permissions).map(([key, value]) => (
            <label key={key} className="flex items-center justify-between gap-2">
              <span className="text-meta">{permissionName(key)}</span>
              <select
                value={value}
                onChange={(event) =>
                  save({
                    permissions: {
                      ...settings.permissions,
                      [key]: event.target.value as "allow" | "ask" | "block",
                    },
                  })
                }
                className="h-6 rounded-ctl border border-primary/20 bg-surface px-1 text-meta-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="allow">Allow</option>
                <option value="ask">Ask</option>
                <option value="block">Block</option>
              </select>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy || !browser.desktop}
            onClick={() => void clearAll()}
          >
            Clear cookies & cache
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy || !site || !browser.desktop}
            title={site ? `Forgets the sign-in at ${site}` : "Open a site first"}
            onClick={() =>
              void clean(async () => {
                const answer = await clearOriginCookies(active!.url);
                browser.reload();
                return answer;
              }, `Signed out of ${site}.`)
            }
          >
            Sign out this site
          </Button>
        </div>
      </div>
    </HudPanel>
  );
}
