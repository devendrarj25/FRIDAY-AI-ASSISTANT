/** Connectors & MCP: the services FRIDAY uses, MCP servers in both directions, channels to talk with her, and what ran. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { toast } from "sonner";
import { Boxes, History, Link2, Loader2, MessageCircle, RefreshCw, Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { EmptyState } from "@/components/friday/ui";
import { useChannels } from "@/lib/friday/channels";
import {
  isMcpService,
  useConnectors,
  useMcpServers,
  verifyConnector,
  type Connector,
} from "@/lib/friday/connectors";
import { CONNECTORS_ADDRESS, type ConnectorsSection } from "@/lib/friday/connectors-sections";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { SettleStrip, type SettleItem } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { ConnectorActivity } from "./ConnectorActivity";
import { ChannelsSection } from "./ChannelsSection";
import { needsAttention, type ServiceStatus } from "./connector-model";
import { FridayServerSection } from "./FridayServerSection";
import { McpServerDetails } from "./McpServerDetails";
import { McpServersSection } from "./McpServersSection";
import { ServiceApprovals, useServiceApprovals } from "./ServiceApprovals";
import { ServiceDetails } from "./ServiceDetails";
import { ServicesSection } from "./ServicesSection";
import { useConnectorRuns } from "./use-connector-runs";
import { useMcpDesk } from "./use-mcp-desk";

const ICONS = {
  services: Link2,
  servers: Boxes,
  friday: Server,
  channels: MessageCircle,
  activity: History,
};

const CHANNEL_SERVICES = new Set(["telegram", "slack", "discord"]);

/** The page's address: its section, the open item and the filter; Back returns to the one before. */
function useAddress() {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const at = CONNECTORS_ADDRESS.parse(raw);
  const go = useCallback(
    (to: Parameters<typeof CONNECTORS_ADDRESS.link>[0], replace = false) =>
      void navigate({
        to: CONNECTORS_ADDRESS.path,
        search: CONNECTORS_ADDRESS.link(to).search as never,
        resetScroll: false,
        replace,
      }),
    [navigate],
  );
  return {
    section: at.section ?? CONNECTORS_ADDRESS.defaultSection,
    item: at.item ?? "",
    status: (at.status ?? "all") as ServiceStatus,
    go,
  };
}

export function ConnectorsPage() {
  const { section, item, status, go } = useAddress();
  const { connectors, loading, supported, refresh: readServices } = useConnectors();
  const mcp = useMcpServers();
  const channels = useChannels();
  const desk = useMcpDesk(supported);
  const log = useConnectorRuns(supported);
  const approvals = useServiceApprovals();
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const [reading, setReading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((at) => setNow((was) => (at - was >= 30_000 ? at : was))), []);

  const services = useMemo(() => connectors.filter((row) => !isMcpService(row)), [connectors]);
  const connected = services.filter((row) => row.connected).length;
  const failing = services.filter(needsAttention);
  const on = channels.data?.channels.filter((row) => row.on) ?? [];
  const deskApprovals = desk.status?.approvals ?? [];
  const waiting =
    approvals.length +
    deskApprovals.length +
    (mcp.data?.total ?? 0) +
    (channels.data?.waiting.length ?? 0);
  const nameOf = (id: string) =>
    connectors.find((row) => row.id === id)?.name ?? id.replace(/^mcp:/, "");

  const reload = async () => {
    setReading(true);
    await Promise.all([
      readServices(),
      mcp.refresh(),
      channels.refresh(),
      desk.refresh(),
      log.refresh(),
    ]);
    setReading(false);
  };
  const check = async (row: Connector): Promise<void> => {
    setChecking((was) => new Set(was).add(row.id));
    const result = await verifyConnector(row.id);
    setChecking((was) => new Set([...was].filter((id) => id !== row.id)));
    if (result?.ok) toast.success(`${row.name} still connected.`);
    else toast.error(result?.error || "Verification failed.");
    await readServices();
  };
  const open = (to: ConnectorsSection) => go({ section: to });
  const openService = (id: string) => go({ section: "services", item: id, status });
  const openServer = (id: string) => go({ section: "servers", item: id });

  const settle: SettleItem[] = [
    ...(deskApprovals.length
      ? [
          {
            id: "desk",
            text: `${deskApprovals.length} call${deskApprovals.length === 1 ? "" : "s"} of a paired program wait for your yes`,
            tone: "approval" as const,
            action: { label: "Review", run: () => open("friday") },
          },
        ]
      : []),
    ...(channels.data?.waiting.length
      ? [
          {
            id: "channel-waiting",
            text: `${channels.data.waiting.length} on a channel wait for your yes`,
            tone: "approval" as const,
            action: { label: "Review", run: () => open("channels") },
          },
        ]
      : []),
    ...(mcp.data?.total
      ? [
          {
            id: "mcp-waiting",
            text: `${mcp.data.total} MCP tool${mcp.data.total === 1 ? "" : "s"} changed or need a look`,
            tone: "approval" as const,
            action: { label: "Review", run: () => open("servers") },
          },
        ]
      : []),
    ...on
      .filter((row) => row.state === "error")
      .map((row): SettleItem => ({
        id: `channel:${row.id}`,
        text: `${row.name} channel: ${row.detail}`,
        tone: "destructive" as const,
        action: { label: "Open", run: () => open("channels") },
      })),
    ...failing.map((row): SettleItem => ({
      id: row.id,
      text: `${row.name}: ${row.connected ? "the last call failed" : "not connected"}`,
      detail: row.lastError,
      tone: row.connected ? ("warning" as const) : ("destructive" as const),
      // One that has no keys yet has nothing to check: its form is what helps.
      action: row.configured
        ? { label: "Re-check", busy: checking.has(row.id), run: () => void check(row) }
        : { label: "Set up", run: () => openService(row.id) },
      ...(row.configured ? { why: () => openService(row.id) } : {}),
    })),
  ];

  const service = section === "services" ? services.find((row) => row.id === item) : undefined;
  const server =
    section === "servers" ? mcp.data?.servers.find((row) => row.id === item) : undefined;
  const failingOn = on.some((row) => row.state === "error");

  return (
    <AppShell
      title="Connectors & MCP"
      subtitle="The services and tools outside FRIDAY that she may use, and who may use her"
      importStrip={false}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={!supported || reading}
          onClick={() => reload()}
        >
          {reading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          Refresh
        </Button>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Connectors at a glance"
          tiles={[
            {
              key: "connected",
              label: "Connected",
              value: loading || !supported ? null : connected,
              state: `of ${services.length} services`,
              tone: connected ? "accent" : "muted",
              on: section === "services" && status === "connected",
              does: "Show the connected services",
              onPress: () => go({ section: "services", status: "connected" }),
            },
            {
              key: "attention",
              label: "Needs attention",
              value: loading || !supported ? null : failing.length,
              state: failing.length ? "last call failed" : "all fine",
              tone: failing.length ? "warning" : "muted",
              on: section === "services" && status === "attention",
              does: "Show the services that failed",
              onPress: () => go({ section: "services", status: "attention" }),
            },
            {
              key: "servers",
              label: "MCP servers",
              value: mcp.data ? mcp.data.servers.length : null,
              state: `${mcp.data?.servers.filter((row) => row.running).length ?? 0} running`,
              tone: "primary",
              on: section === "servers",
              does: "Open MCP servers",
              onPress: () => open("servers"),
            },
            {
              key: "friday",
              label: "FRIDAY for others",
              value: desk.status ? (desk.status.enabled ? "On" : "Off") : null,
              state: `${desk.status?.clients?.length ?? 0} paired`,
              tone: desk.status?.enabled ? "accent" : "muted",
              on: section === "friday",
              does: "Open FRIDAY as MCP server",
              onPress: () => open("friday"),
            },
            {
              key: "channels",
              label: "Channels",
              value: channels.data ? on.length : null,
              state: on.length ? on.map((row) => row.name).join(", ") : "none on",
              tone: failingOn ? "destructive" : on.length ? "accent" : "muted",
              on: section === "channels",
              does: "Open Channels",
              onPress: () => open("channels"),
            },
            {
              key: "waiting",
              label: "Waiting for you",
              value: supported ? waiting : null,
              state: waiting ? "listed below" : "nothing",
              tone: waiting ? "warning" : "muted",
            },
          ]}
        />
        <SettleStrip items={settle} />
        {service || server ? null : <ServiceApprovals items={approvals} />}
        <SectionPageTabs
          address={CONNECTORS_ADDRESS}
          label="Connectors and MCP sections"
          value={section}
          onChange={open}
          icons={ICONS}
          badges={{
            services: {
              ...(loading || !supported ? {} : { count: services.length }),
              ...(failing.length
                ? {
                    warning: `${failing.length} ${failing.length === 1 ? "needs" : "need"} attention`,
                  }
                : {}),
            },
            servers: {
              ...(mcp.data ? { count: mcp.data.servers.length } : {}),
              ...(mcp.data?.total ? { warning: `${mcp.data.total} tools wait for you` } : {}),
            },
            friday: deskApprovals.length
              ? { warning: `${deskApprovals.length} calls wait for you` }
              : {},
            channels: {
              ...(on.length ? { count: on.length } : {}),
              ...(failingOn || channels.data?.waiting.length
                ? { warning: failingOn ? "A channel needs you" : "Something waits for you" }
                : {}),
            },
          }}
        />
        <SectionPanel address={CONNECTORS_ADDRESS} value={section}>
          {!supported ? (
            <EmptyState
              icon={Link2}
              title="Only in the desktop app"
              hint="Connectors keep real keys in FRIDAY's encrypted store, so they are only available inside the desktop app."
            />
          ) : section === "services" ? (
            <ServicesSection
              services={services}
              loading={loading}
              now={now}
              status={status}
              checking={checking}
              onStatus={(next) => go({ section: "services", status: next }, true)}
              onOpen={openService}
              onCheck={(row) => void check(row)}
            />
          ) : section === "servers" ? (
            <McpServersSection onOpen={openServer} onConnector={() => openService("mcp")} />
          ) : section === "friday" ? (
            <FridayServerSection desk={desk} />
          ) : section === "channels" ? (
            <ChannelsSection
              data={channels.data}
              error={channels.error}
              now={now}
              refresh={channels.refresh}
              onService={openService}
            />
          ) : (
            <ConnectorActivity
              runs={log.runs}
              error={log.error}
              now={now}
              nameOf={nameOf}
              onRetry={() => void log.refresh()}
            />
          )}
        </SectionPanel>
        {supported ? (
          <AskFridayPanel
            page="connectors"
            about="She sees which services, MCP servers and channels you have and how they are doing."
            placeholder="Is my calendar connected?"
            extra={() => pageFacts(services, connectors.filter(isMcpService), on)}
            shape={(text) =>
              /connector|service|mcp|channel/i.test(text) ? text : `${text} (Connectors page)`
            }
          />
        ) : null}
      </div>
      {service ? (
        <ServiceDetails
          key={service.id}
          service={service}
          runs={log.runs}
          now={now}
          checking={checking.has(service.id)}
          channel={CHANNEL_SERVICES.has(service.id) ? () => open("channels") : undefined}
          onCheck={() => void check(service)}
          onClose={() => go({ section: "services", status })}
          refresh={() => void readServices()}
        />
      ) : null}
      {server ? (
        <McpServerDetails
          key={server.id}
          server={server}
          service={connectors.find(
            (row) => row.id === (server.source === "connector" ? "mcp" : `mcp:${server.id}`),
          )}
          runs={log.runs}
          now={now}
          onClose={() => open("servers")}
          onWaiting={() => open("servers")}
          refresh={() => {
            void mcp.refresh();
            void readServices();
          }}
        />
      ) : null}
    </AppShell>
  );
}

/** What the page knows, for a question about it: names and states, never a key. */
function pageFacts(
  services: readonly Connector[],
  servers: readonly Connector[],
  channels: readonly { name: string; state: string }[],
): string {
  const live = services.filter((row) => row.connected);
  return [
    `Connected services: ${live.map((row) => row.name).join(", ") || "none"}.`,
    `Services with a problem: ${
      services
        .filter(needsAttention)
        .map((row) => `${row.name} (${row.lastError})`)
        .join(", ") || "none"
    }.`,
    `MCP servers: ${servers.map((row) => `${row.name}, ${row.actions.length} tools`).join("; ") || "none"}.`,
    `Channels on: ${channels.map((row) => `${row.name} (${row.state})`).join(", ") || "none"}.`,
  ].join("\n");
}
