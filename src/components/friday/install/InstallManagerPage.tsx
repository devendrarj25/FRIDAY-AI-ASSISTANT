/** The Install Manager: numbers that open what they count, what waits for the owner, one tab per job, and Ask FRIDAY. */
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpCircle,
  Copy,
  Download,
  HardDrive,
  LayoutGrid,
  ListOrdered,
  PackageSearch,
  Power,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Wrench,
} from "lucide-react";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { OwnToolsPanel } from "@/components/friday/OwnToolsPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { EmptyState, MetricBar, SegmentedControl, Toolbar } from "@/components/friday/ui";
import { usePageAsk } from "@/components/friday/use-page-ask";
import { Button } from "@/components/ui/button";
import { formatInstallerExtra } from "@/lib/friday/installer-awareness";
import { installer } from "@/lib/friday/installer-engine";
import { INSTALL_TABS, INSTALL_VIEWS, jobOf, jobsWaitText } from "@/lib/friday/installer-sections";
import { ConfirmDialog } from "./ConfirmDialog";
import { MaintenanceSection } from "./MaintenanceSection";
import { ForThisPc } from "./ForThisPc";
import { PackageDetails } from "./PackageDetails";
import { PackageList } from "./PackageList";
import { InstallQueue } from "./InstallQueue";
import { ServicesPanel } from "./ServicesPanel";
import { useInstallPage, type InstallPage } from "./use-install-page";

const ICONS = {
  overview: Sparkles,
  installed: HardDrive,
  updates: ArrowUpCircle,
  catalog: LayoutGrid,
  queue: ListOrdered,
  services: Power,
  maintenance: Wrench,
};

/** What needs the owner, worst last in reach: his OK first, then what failed, then what is missing. */
function settleItems(page: InstallPage): SettleItem[] {
  const { state, counts, waitingJobs, reviewJob, setSection } = page;
  const newest = state.jobs.filter((job) => jobOf(state.jobs, job.pkg)?.id === job.id);
  return [
    ...waitingJobs.map((job) => ({
      id: `ok:${job.id}`,
      text: `${job.pkg}: ${job.action} waits for your OK`,
      detail: job.reason ?? "FRIDAY waits for your OK before she changes this PC.",
      tone: "approval" as const,
      action: { label: "Review", run: () => reviewJob(job) },
    })),
    ...(state.scanError && !state.scanning
      ? [
          {
            id: "scan",
            text: "The scan failed, so the versions below may be old",
            detail: state.scanError,
            tone: "destructive" as const,
            action: { label: "Retry", run: () => void installer.refreshFromSystem(true) },
          },
        ]
      : []),
    ...newest
      .filter((job) => job.phase === "Failed")
      .map((job) => ({
        id: `failed:${job.id}`,
        text: `${job.pkg}: ${job.action} failed`,
        detail: job.error ?? job.detail,
        tone: "destructive" as const,
        action: { label: "Retry", run: () => installer.retry(job.id) },
        why: () => setSection("queue"),
      })),
    ...newest
      .filter((job) => job.phase === "Manual")
      .map((job) => ({
        id: `manual:${job.id}`,
        text: `${job.pkg} needs a step by hand`,
        detail: job.reason ?? job.detail,
        tone: "warning" as const,
        action: { label: "Look", run: () => setSection("queue") },
      })),
    ...(counts.required
      ? [
          {
            id: "required",
            text: `${counts.required} required ${counts.required === 1 ? "package is" : "packages are"} missing`,
            detail: page.requiredMissing.map((entry) => entry.pkg).join(", "),
            tone: "warning" as const,
            action: { label: "Install Required", run: page.onInstallRequired },
            why: () => page.setStatus("blocking"),
          },
        ]
      : []),
    ...(state.latestFailed && !state.scanError && !state.scanning
      ? [
          {
            id: "latest",
            text: "The newest versions could not be read just now",
            detail: '"Latest" may be old. The next scan tries again.',
            tone: "warning" as const,
            action: { label: "Try now", run: () => void installer.refreshFromSystem(true) },
          },
        ]
      : []),
    ...(counts.stuck
      ? [
          {
            id: "stuck",
            text: `${counts.stuck} ${counts.stuck === 1 ? "update" : "updates"} ran and still read the old version`,
            tone: "warning" as const,
            action: { label: "Look", run: () => setSection("updates") },
          },
        ]
      : []),
  ];
}

export function InstallManagerPage() {
  const navigate = useNavigate();
  const { ask, place: askPlace, asked } = usePageAsk("install-manager", formatInstallerExtra);
  const page = useInstallPage(ask);
  const { state, section, setSection, view, setView, counts, desktop, read, opened, link } = page;
  const { activeJobs, waitingJobs, services, servicesRunning } = page;
  const views = INSTALL_VIEWS[section];

  return (
    <AppShell
      title="Install Manager"
      subtitle="Runtimes, GPU stacks, libraries and developer tools from official sources"
      live={{ at: state.lastScanAt, everyMs: 300_000, verb: "scanned" }}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="outline" onClick={page.scanAll} disabled={state.scanning}>
            <PackageSearch className={state.scanning ? "size-4 animate-pulse" : "size-4"} />
            {state.scanning ? `Scanning ${Math.round(state.scanProgress)}%` : "Scan All"}
          </Button>
          <Button
            size="sm"
            onClick={page.onUpdateAll}
            disabled={counts.updatable === 0}
            title={
              counts.updatable === 0
                ? "Nothing to update"
                : "Update every listed package that has an update, from its official source"
            }
          >
            <Download className="size-4" />
            Update all
            {counts.updatable > 0 ? (
              <span className="rounded-ctl bg-primary-foreground/20 px-1.5 text-meta-sm">
                {counts.updatable}
              </span>
            ) : null}
          </Button>
          <Toolbar
            actions={[
              {
                id: "verify",
                label: "Verify All",
                icon: ShieldCheck,
                disabled: state.verifying,
                onSelect: page.verifyAll,
              },
              { id: "copy", label: "Copy", icon: Copy, onSelect: () => page.copySession() },
              {
                id: "doctor",
                label: "Doctor →",
                icon: Stethoscope,
                onSelect: () => void navigate({ to: "/doctor" }),
              },
            ]}
          />
        </div>
      }
    >
      <div className="space-y-3">
        {!state.online && (
          <div
            role="status"
            className="rounded-surface border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive"
          >
            Network offline — downloads are halted. Jobs resume automatically when the connection
            returns.
          </div>
        )}
        <SummaryTiles
          label="Install Manager at a glance"
          tiles={[
            {
              key: "catalog",
              label: "Catalog",
              value: counts.all,
              state: "tools listed",
              tone: "primary",
              on: section === "catalog" && view === "all" && page.status === "all",
              does: "Open the catalog",
              onPress: () => page.setStatus("all"),
            },
            {
              key: "installed",
              label: "Installed",
              value: read ? counts.installed : null,
              state: "detected",
              tone: "accent",
              on: section === "installed",
              does: "Show what is installed",
              onPress: () => setSection("installed"),
            },
            {
              key: "updates",
              label: "Updates",
              value: read ? counts.updates : null,
              state: counts.stuck ? `${counts.stuck} still old after updating` : "pending",
              tone: "warning",
              on: section === "updates",
              does: "Show the updates",
              onPress: () => setSection("updates"),
            },
            {
              key: "missing",
              label: "Not installed",
              value: read ? counts.missing : null,
              state: counts.unknown ? `${counts.unknown} not scanned` : "available",
              tone: "muted",
              on: section === "catalog" && page.status === "missing",
              does: "Show what can be installed",
              onPress: () => page.setStatus("missing"),
            },
            {
              key: "required",
              label: "Required missing",
              value: read ? counts.required : null,
              state: counts.required ? "blocking" : "all present",
              tone: counts.required ? "magenta" : "muted",
              on: section === "catalog" && page.status === "blocking",
              does: "Show the required packages that are missing",
              onPress: () => page.setStatus("blocking"),
            },
            {
              key: "jobs",
              label: "Active jobs",
              value: activeJobs.length,
              state: waitingJobs.length
                ? `${jobsWaitText(waitingJobs.length)} for your OK`
                : "in the queue",
              tone: "primary",
              on: section === "queue",
              does: "Open the queue",
              onPress: () => setSection("queue"),
            },
            {
              key: "services",
              label: "Services running",
              value: desktop && state.servicesAt === null ? null : servicesRunning,
              state: desktop ? `of ${services.length}` : "desktop app only",
              tone: "accent",
              on: section === "services",
              does: "Open the services",
              onPress: () => setSection("services"),
            },
          ]}
        />
        {state.scanning && (
          <MetricBar
            label="Detection scan"
            value={Math.round(state.scanProgress)}
            detail="probing PATH, registry, pip and npm manifests"
            tone="accent"
          />
        )}
        <SettleStrip items={settleItems(page)} />

        <SectionPageTabs
          address={INSTALL_TABS}
          label="Install Manager sections"
          value={section}
          onChange={setSection}
          icons={ICONS}
          badges={{
            overview: counts.required
              ? {
                  warning: `${counts.required} required ${counts.required === 1 ? "package" : "packages"} missing`,
                }
              : {},
            installed: read ? { count: counts.installed } : {},
            updates: {
              ...(read ? { count: counts.updates } : {}),
              ...(counts.stuck
                ? { warning: `${counts.stuck} update(s) ran and still read the old version` }
                : {}),
            },
            catalog: { count: counts.all },
            queue: {
              count: activeJobs.length,
              ...(waitingJobs.length
                ? { warning: `${jobsWaitText(waitingJobs.length)} for your OK` }
                : {}),
            },
            services: { count: servicesRunning },
          }}
        />

        <SectionPanel address={INSTALL_TABS} value={section} className="space-y-3">
          {views ? (
            <SegmentedControl
              label="What to show"
              value={view}
              options={views.map(({ key, label }) => ({ id: key, label }))}
              onChange={setView}
              className="flex flex-wrap"
            />
          ) : null}
          {link.item && !opened && read ? (
            <EmptyState
              title={`${link.item} is not in this list`}
              hint={
                installer.modelEntries().some((entry) => entry.pkg === link.item)
                  ? "It is a model, an engine or a model provider: those are installed and started on the Models page."
                  : "No package of that name is listed. Look for it in the Catalog, or add it under Your own tools."
              }
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" variant="outline" onClick={page.closeItem}>
                    Show the list
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => navigate({ to: "/models" })}>
                    Open Models
                  </Button>
                </div>
              }
            />
          ) : null}
          {section === "overview" ? <ForThisPc page={page} /> : null}
          {section === "installed" || section === "updates" ? (
            <PackageList key={section} page={page} section={section} />
          ) : null}
          {section === "catalog" && view === "all" ? (
            <PackageList key={section} page={page} section={section} />
          ) : null}
          {section === "catalog" && view === "own" ? (
            <OwnToolsPanel title="Your own tools" />
          ) : null}
          {section === "queue" ? <InstallQueue page={page} /> : null}
          {section === "services" ? <ServicesPanel /> : null}
          {section === "maintenance" ? <MaintenanceSection page={page} /> : null}
        </SectionPanel>

        <div ref={askPlace}>
          <AskFridayPanel
            key={asked}
            open={asked > 0}
            page="install-manager"
            about="She sees this live catalog: status, official source, path, queue and log. Say scan install manager, install python, install required, or installer status; those commands call the same engine."
            placeholder="Scan install manager · install python · installer status"
            extra={formatInstallerExtra}
            shape={(text) =>
              /install|scan|update|verify|catalog|package|toolchain/i.test(text)
                ? text
                : `${text} in the install manager`
            }
          />
        </div>
      </div>
      {opened ? (
        <PackageDetails
          entry={opened}
          onClose={page.closeItem}
          onRun={page.run}
          onAsk={page.askAbout}
          onCopy={page.copyValue}
          onReview={page.reviewJob}
          confirm={page.setPending}
        />
      ) : null}
      <ConfirmDialog pending={page.pending} onClose={() => page.setPending(null)} />
    </AppShell>
  );
}
