/** The programs and runtimes FRIDAY needs on this PC, from the last Doctor look: what is wrong first. */
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Loader2, RefreshCw, Stethoscope, Terminal } from "lucide-react";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { ErrorState } from "@/components/friday/PageStates";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import {
  DataTable,
  EmptyState,
  HudPanel,
  LoadingState,
  StatusPill,
  toneForStatus,
} from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import {
  doctor,
  isHealthy,
  isProblemCheck,
  isWarning,
  type DoctorCheck,
} from "@/lib/friday/doctor-engine";
import { DOCTOR_ADDRESS } from "@/lib/friday/doctor-sections";
import { checkedText } from "@/lib/friday/status-presentation";
import { useDoctor } from "@/lib/friday/use-doctor";

const needs = (check: DoctorCheck) => isProblemCheck(check) || isWarning(check.status);
/** An add-on that is not installed is no fault: it stands under its own chip. */
const absent = (check: DoctorCheck) => Boolean(check.optional) && !isHealthy(check.status);

const TABS = [
  { key: "all", label: "All", keep: () => true },
  { key: "problems", label: "Needs attention", keep: needs },
  { key: "ready", label: "Ready", keep: (check: DoctorCheck) => isHealthy(check.status) },
  { key: "optional", label: "Optional, not installed", keep: absent },
] as const;

/** The words the shared table of colours has no colour for. */
const tone = (check: DoctorCheck) =>
  absent(check)
    ? "muted"
    : isProblemCheck(check)
      ? "destructive"
      : isWarning(check.status)
        ? "warning"
        : toneForStatus(check.status);

const rank = (check: DoctorCheck) =>
  isProblemCheck(check) ? 0 : isWarning(check.status) ? 1 : absent(check) ? 3 : 2;

export function RuntimesSection() {
  const navigate = useNavigate();
  const { checks, scanning, desktop, lastScanAt, log } = useDoctor();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [group, setGroup] = useState("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = useMemo(() => [...new Set(checks.map((check) => check.group))], [checks]);
  const kept = checks.filter(
    (check) =>
      (group === "all" || check.group === group) &&
      words.every((word) =>
        `${check.label} ${check.group} ${check.detail} ${check.status}`
          .toLowerCase()
          .includes(word),
      ),
  );
  const rows = kept
    .filter(TABS.find((tab) => tab.key === status)!.keep)
    .sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  const ready = checks.filter((check) => check.status === "Ready").length;
  const failure = log.find((line) => line.level === "error")?.line;
  const openDoctor = (item?: string) =>
    void navigate(DOCTOR_ADDRESS.link({ section: "checks", item }) as never);
  const scan = () => void doctor.scan({ deep: false });

  return (
    <HudPanel
      title="Runtimes & Environment"
      icon={Terminal}
      className="overflow-visible"
      hint={
        checks.length
          ? `${ready}/${checks.length} ready · looked at ${checkedText(lastScanAt)}`
          : desktop
            ? "not looked at yet"
            : "desktop app only"
      }
      actions={
        <>
          <Button size="sm" variant="outline" disabled={scanning || !desktop} onClick={scan}>
            {scanning ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {scanning ? "Looking…" : "Look again"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => openDoctor()}>
            <Stethoscope className="size-3.5" /> Open Setup & Doctor
          </Button>
        </>
      }
    >
      {checks.length ? (
        <>
          <CapabilityToolbar
            search={{
              value: query,
              onChange: setQuery,
              label: "Search the runtimes",
              placeholder: "Search Python, CUDA, Git, a driver…",
            }}
            searchRef={searchRef}
            selects={[
              {
                label: "Group",
                value: group,
                onChange: setGroup,
                options: [
                  { key: "all", label: "All groups" },
                  ...groups.map((name) => ({ key: name, label: name })),
                ],
              },
            ]}
            status={{
              value: status,
              onChange: setStatus,
              tabs: TABS.map((tab) => ({
                key: tab.key,
                label: `${tab.label} (${kept.filter(tab.keep).length})`,
              })),
            }}
            filtered={status !== "all" || group !== "all" || query.trim() !== ""}
            onClear={() => {
              setQuery("");
              setStatus("all");
              setGroup("all");
            }}
          />
          {rows.length ? (
            <DataTable
              pinLast
              step={25}
              rowKey={(index) => rows[index]?.id ?? index}
              columns={["Check", "Group", "Status", "Details", "Do"]}
              rows={rows.map((check) => [
                <span key="l" className="block max-w-[16rem] truncate" title={check.label}>
                  {check.label}
                </span>,
                <span key="g" className="text-note text-muted-foreground">
                  {check.group}
                </span>,
                <StatusPill key="s" label={check.status} tone={tone(check)} />,
                <span
                  key="d"
                  className="block max-w-[30rem] truncate text-muted-foreground"
                  title={[check.detail, check.fix].filter(Boolean).join("\n")}
                >
                  {(!isHealthy(check.status) && check.cause) || check.detail || "—"}
                </span>,
                needs(check) || absent(check) ? (
                  <Button
                    key="o"
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Settle ${check.label} in Setup & Doctor`}
                    onClick={() => openDoctor(check.id)}
                  >
                    Settle <ArrowRight className="size-3.5" />
                  </Button>
                ) : (
                  <span key="o" className="text-note text-muted-foreground">
                    nothing to do
                  </span>
                ),
              ])}
            />
          ) : (
            <EmptyState
              icon={Terminal}
              title="No check matches"
              hint="Clear the filters to see all."
            />
          )}
        </>
      ) : !desktop ? (
        <EmptyState icon={Terminal} title="Environment checks run in the FRIDAY desktop app." />
      ) : scanning || !lastScanAt ? (
        failure && !scanning ? (
          <ErrorState title="This PC could not be checked" error={failure} onRetry={scan} />
        ) : (
          <LoadingState label="Looking at this PC…" rows={4} />
        )
      ) : (
        <EmptyState
          icon={Terminal}
          title="The last look found no checks"
          hint="Press Look again to read this PC once more."
        />
      )}
    </HudPanel>
  );
}
