/** The FRIDAY Browser: tabs, one toolbar, the page, and one side panel that the address can open. */
import { useEffect, useState } from "react";
import { Globe, RotateCw } from "lucide-react";
import { AppShell } from "@/components/friday/AppShell";
import { EmptyState } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { BROWSER_ADDRESS } from "@/lib/friday/browser-sections";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { usePageSection } from "@/lib/friday/use-page-section";
import { LiveGuest } from "./browser-guest";
import { BrowserSidePanel } from "./BrowserSidePanel";
import { BrowserTabs } from "./BrowserTabs";
import { BrowserToolbar } from "./BrowserToolbar";
import { FindBar } from "./FindBar";
import { PageMenu } from "./PageMenu";
import { useBrowser } from "./use-browser";

/** The common reasons in words; any other keeps Chromium's own name, so it can be looked up. */
const REASONS: [RegExp, string][] = [
  [/INTERNET_DISCONNECTED|NETWORK_CHANGED/, "This PC is offline."],
  [/NAME_NOT_RESOLVED/, "There is no site with this address."],
  [
    /CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_CLOSED/,
    "The site did not take the connection.",
  ],
  [/TIMED_OUT/, "The site took too long to answer."],
  [/CERT_/, "The site's certificate is not trusted, so it was not opened."],
  [/PROXY|TUNNEL/, "The proxy under Browser settings does not answer."],
];
const plainReason = (error: string) => {
  const words = REASONS.find(([test]) => test.test(error))?.[1];
  return words ? `${words} (${error})` : error;
};

export function BrowserPage() {
  const { browser, stageRef } = useBrowser();
  const [panel, setPanel] = usePageSection(BROWSER_ADDRESS);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((at) => setNow((was) => (at - was >= 30_000 ? at : was))), []);
  const { active, desktop, status } = browser;

  return (
    <AppShell
      title="FRIDAY Browser"
      subtitle="One Chromium session — used by you and by FRIDAY"
      fill
      actions={
        <span className="text-meta-sm text-muted-foreground">
          {desktop ? "live session" : "desktop only"} · {browser.cookies} cookies
        </span>
      }
    >
      <div className="flex h-full min-h-0 flex-col gap-2">
        <BrowserTabs browser={browser} />
        <BrowserToolbar browser={browser} panel={panel} onPanel={setPanel} />
        {browser.findOpen ? <FindBar browser={browser} /> : null}
        <div className="flex min-h-0 flex-1 gap-2">
          <div
            ref={stageRef}
            className="relative min-h-0 flex-1 overflow-hidden rounded-surface border border-primary/20 bg-background"
          >
            {!desktop ? (
              <div className="grid h-full place-items-center p-6">
                <EmptyState
                  icon={Globe}
                  title="Only in the desktop app"
                  hint="FRIDAY Browser runs inside the FRIDAY Windows app. Open the installed FRIDAY to browse."
                />
              </div>
            ) : (
              <>
                {browser.tabs
                  .filter((tab) => browser.liveIds.includes(tab.id))
                  .map((tab) => (
                    // Electron <webview> blanks out permanently when it is ever display:none, and collapses to 0px
                    // inside a flex parent unless the box is stated explicitly. Keep live guests laid out at full size
                    // and switch with visibility only. Inactive tabs beyond LIVE_TAB_CAP are not mounted, so they
                    // cannot freeze Chromium.
                    <LiveGuest
                      key={`${tab.id}-${browser.viewNonce[tab.id] || 0}`}
                      tab={tab}
                      active={tab.id === browser.activeId}
                      blockPopups={browser.settings.blockPopups}
                      onAttach={browser.attach}
                    />
                  ))}
                {active?.error && !active.loading ? (
                  <div className="absolute inset-0 z-10 grid place-items-center bg-background p-6">
                    <EmptyState
                      icon={Globe}
                      title="This page did not open"
                      hint={`${active.url} — ${plainReason(active.error)}`}
                      action={
                        <Button size="sm" variant="outline" onClick={browser.reload}>
                          <RotateCw className="size-4" /> Try again
                        </Button>
                      }
                    />
                  </div>
                ) : null}
                <PageMenu stage={stageRef} browser={browser} onAsked={() => setPanel("ask")} />
              </>
            )}
          </div>
          {panel !== "page" ? (
            <div className="min-h-0 w-[320px] shrink-0 overflow-y-auto">
              <BrowserSidePanel key={panel} browser={browser} panel={panel} now={now} />
            </div>
          ) : null}
        </div>
        <p role="status" className="h-4 shrink-0 truncate text-meta-sm text-muted-foreground">
          {status || active?.url || ""}
        </p>
      </div>
    </AppShell>
  );
}
