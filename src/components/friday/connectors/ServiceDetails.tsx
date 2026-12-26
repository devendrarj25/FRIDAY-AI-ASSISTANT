/** One service opened over the page: connect it, use what it can do, who may use it without the owner, its last calls. */
import { useState } from "react";
import { toast } from "sonner";
import { ExternalLink, History, Loader2, Plug, RefreshCw, Trash2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState, StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  confirmConnectorPhoneCode,
  connectConnector,
  disconnectConnector,
  runConnectorAction,
  sendConnectorPhoneCode,
  startOAuthConnector,
  type Connector,
  type ConnectorAction,
} from "@/lib/friday/connectors";
import { DetailsSheet } from "../capability/DetailsSheet";
import { SMALL_BUTTON } from "../tools/tool-button";
import { categoryLabel, inputLabel } from "./connector-model";
import { RunRows } from "./RunRows";
import { OwnApprovals } from "./ServiceApprovals";
import { ServiceStatePill } from "./ServiceStatePill";
import { UnattendedPanel } from "./UnattendedPanel";
import { serviceOfRun, type ConnectorRun } from "./use-connector-runs";

export type ServiceTab = "connect" | "actions" | "alone" | "runs";

export function ServiceDetails({
  service,
  runs,
  now,
  checking,
  channel,
  onCheck,
  onClose,
  refresh,
}: {
  service: Connector;
  runs: ConnectorRun[] | null;
  now: number;
  checking: boolean;
  /** Opens the Channels section, for a service that can carry a talk with FRIDAY. */
  channel?: (() => void) | undefined;
  onCheck: () => void;
  onClose: () => void;
  refresh: () => void;
}) {
  const [tab, setTab] = useState<ServiceTab>(service.connected ? "actions" : "connect");
  const [busy, setBusy] = useState<string | null>(null);
  const own = (runs ?? []).filter((run) => serviceOfRun(run) === service.id);

  const remove = async () => {
    const yes = await askConfirm({
      title: `Disconnect ${service.name}?`,
      lines: [
        "FRIDAY forgets the keys she keeps for it. Nothing is deleted at the service itself.",
        ...(channel ? ["The people paired with this channel are forgotten too."] : []),
      ],
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!yes) return;
    setBusy("remove");
    const result = await disconnectConnector(service.id);
    setBusy(null);
    if (result?.ok) {
      toast.success(`${service.name} disconnected.`);
      setTab("connect");
      refresh();
    } else toast.error(result?.error || "Could not disconnect.");
  };

  return (
    <DetailsSheet
      title={service.name}
      badges={<ServiceStatePill service={service} />}
      summary={service.description}
      idPrefix="service"
      backTo={`[data-service="${service.id}"]`}
      value={tab}
      onTab={(key) => setTab(key as ServiceTab)}
      onClose={onClose}
      tabs={[
        { key: "connect", label: "Connection" },
        { key: "actions", label: "Actions", count: service.actions.length },
        { key: "alone", label: "Without you" },
        { key: "runs", label: "Last calls", ...(runs ? { count: own.length } : {}) },
      ]}
      header={
        <div className="space-y-2">
          <OwnApprovals id={service.id} />
          <p className="text-xs text-muted-foreground">
            {categoryLabel(service.category)}
            {service.connected && service.account ? ` · Signed in as ${service.account}` : ""}
            {service.lastVerifiedAt
              ? ` · checked ${new Date(service.lastVerifiedAt).toLocaleString()}`
              : ""}
          </p>
          {service.lastError ? (
            <p role="alert" className="break-words text-xs text-destructive">
              {service.lastError}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {service.connected || service.configured ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy !== null || checking}
                onClick={onCheck}
              >
                {checking ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                Re-check
              </Button>
            ) : null}
            {channel ? (
              <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={channel}>
                <ExternalLink className="size-3" /> Talk with FRIDAY here
              </Button>
            ) : null}
            {service.connected || service.configured || service.lastError ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy !== null}
                onClick={() => void remove()}
              >
                {busy === "remove" ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Trash2 className="size-3" />
                )}
                Disconnect
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      {tab === "connect" ? (
        <ConnectForm
          // Keys that were saved or forgotten since leave an empty form, never old typed ones.
          key={`${service.connected}:${service.stored?.join()}:${service.fields.map((f) => f.value).join()}`}
          service={service}
          busy={busy}
          setBusy={setBusy}
          onConnected={() => {
            setTab("actions");
            refresh();
          }}
          refresh={refresh}
        />
      ) : tab === "actions" ? (
        <ActionsList service={service} busy={busy} setBusy={setBusy} refresh={refresh} />
      ) : tab === "alone" ? (
        <UnattendedPanel service={service} onSaved={refresh} />
      ) : own.length ? (
        <RunRows runs={own} now={now} />
      ) : (
        <EmptyState
          icon={History}
          title="Nothing was called yet"
          hint="Calls from chat, workflows and this page show here, without what was sent."
        />
      )}
    </DetailsSheet>
  );
}

type Working = { busy: string | null; setBusy: (what: string | null) => void };

function ConnectForm({
  service,
  busy,
  setBusy,
  onConnected,
  refresh,
}: Working & { service: Connector; onConnected: () => void; refresh: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(service.fields.map((field) => [field.id, field.value])),
  );
  const [smsCode, setSmsCode] = useState("");
  const auth = service.authType || "apiKey";
  const kept = new Set(service.stored ?? []);

  const run = async (
    what: string,
    work: () => Promise<{ ok: boolean; error?: string; account?: string } | null>,
    failed: string,
  ) => {
    setBusy(what);
    const result = await work();
    setBusy(null);
    if (result?.ok) {
      toast.success(`${service.name} verified${result.account ? ` — ${result.account}` : ""}`);
      onConnected();
    } else {
      toast.error(result?.error || failed);
      refresh();
    }
  };
  const sendCode = async () => {
    setBusy("phone-send");
    const result = await sendConnectorPhoneCode(service.id, values);
    setBusy(null);
    if (result?.ok) toast.success("SMS sent. Enter the code from your phone.");
    else toast.error(result?.error || "Could not send the SMS code.");
    refresh();
  };
  const icon = (what: string, Icon: typeof Plug) =>
    busy === what ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" />;

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (auth === "phone") void sendCode();
        else
          void run("connect", () => connectConnector(service.id, values), "Verification failed.");
      }}
    >
      <p className="text-xs text-muted-foreground">{service.help}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {service.fields.map((field) => (
          <div key={field.id} className="space-y-1">
            <Label className="text-xs text-muted-foreground" htmlFor={`${service.id}.${field.id}`}>
              {field.label}
              {field.optional && !/optional/i.test(field.label) ? " (optional)" : ""}
            </Label>
            <Input
              id={`${service.id}.${field.id}`}
              type={field.secret ? "password" : "text"}
              autoComplete="off"
              placeholder={field.secret && kept.has(field.id) ? "•••••• (stored)" : ""}
              value={values[field.id] ?? ""}
              onChange={(event) => setValues((was) => ({ ...was, [field.id]: event.target.value }))}
            />
          </div>
        ))}
        {auth === "phone" ? (
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground" htmlFor={`${service.id}.sms-code`}>
              SMS code
            </Label>
            <Input
              id={`${service.id}.sms-code`}
              autoComplete="one-time-code"
              placeholder="code from the SMS"
              value={smsCode}
              onChange={(event) => setSmsCode(event.target.value)}
            />
          </div>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        Keys are kept in Windows&apos; own encrypted store on this PC. “Connected” is said only
        after the service itself accepted them.
      </p>
      <div className="flex flex-wrap gap-2">
        {auth === "oauth" ? (
          <Button
            size="sm"
            type="button"
            disabled={busy !== null}
            onClick={() => {
              toast.message(`Waiting for ${service.name} login in the browser…`);
              void run(
                "oauth",
                () => startOAuthConnector(service.id, values),
                "OAuth login failed.",
              );
            }}
          >
            {icon("oauth", Plug)}
            Connect with {service.name}
          </Button>
        ) : null}
        {auth === "phone" ? (
          <>
            <Button size="sm" type="submit" disabled={busy !== null}>
              {icon("phone-send", Plug)}
              Send SMS code
            </Button>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy !== null || !smsCode.trim()}
              title={smsCode.trim() ? undefined : "Type the code from the SMS first"}
              onClick={() =>
                void run(
                  "phone-confirm",
                  () => confirmConnectorPhoneCode(service.id, { ...values, code: smsCode }),
                  "That code was not approved.",
                )
              }
            >
              {icon("phone-confirm", Zap)}
              Confirm code
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            type="submit"
            variant={auth === "oauth" ? "outline" : "default"}
            disabled={busy !== null}
          >
            {icon("connect", Plug)}
            {service.connected ? "Re-save & verify" : "Connect & verify"}
          </Button>
        )}
      </div>
    </form>
  );
}

function ActionsList({
  service,
  busy,
  setBusy,
  refresh,
}: Working & { service: Connector; refresh: () => void }) {
  const [params, setParams] = useState<Record<string, string>>({});
  const [output, setOutput] = useState<{ id: string; lines: string[]; failed: boolean } | null>(
    null,
  );
  const run = async (action: ConnectorAction) => {
    setBusy(action.id);
    setOutput(null);
    const result = await runConnectorAction(
      service,
      action,
      Object.fromEntries(
        action.inputs.map((input) => [input, params[`${action.id}.${input}`] ?? ""]),
      ),
    );
    setBusy(null);
    if (result.ok) {
      setOutput({
        id: action.id,
        lines: result.lines?.length ? result.lines : ["(nothing returned)"],
        failed: false,
      });
      toast.success(`${action.label} — ${result.ms ?? 0} ms`);
    } else {
      const why = result.error || "The call failed.";
      setOutput({ id: action.id, lines: [why], failed: true });
      toast.error(why);
    }
    refresh();
  };

  return (
    <div className="space-y-3">
      {service.connected ? null : (
        <p className="text-xs text-warning">
          Connect {service.name} first. This is what FRIDAY can do with it then.
        </p>
      )}
      <ul className="space-y-2">
        {service.actions.map((action) => (
          <li
            key={action.id}
            className="space-y-2 rounded-surface border border-border/60 p-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-words text-sm text-foreground">
                {action.label}
              </span>
              <StatusPill
                label={action.risk === "safe" ? "reads" : "asks first"}
                tone={action.risk === "safe" ? "muted" : "warning"}
              />
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy !== null || !service.connected}
                title={service.connected ? undefined : `Connect ${service.name} first`}
                aria-label={`Run ${action.label}`}
                onClick={() => void run(action)}
              >
                {busy === action.id ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Zap className="size-3" />
                )}
                Run
              </Button>
            </div>
            {busy === action.id && action.risk !== "safe" ? (
              <p role="status" className="text-warning">
                It runs after your yes above.
              </p>
            ) : null}
            {action.inputs.length && service.connected ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {action.inputs.map((input) => (
                  <Input
                    key={input}
                    aria-label={`${action.label}: ${inputLabel(input)}`}
                    placeholder={inputLabel(input)}
                    className="h-8"
                    value={params[`${action.id}.${input}`] ?? ""}
                    onChange={(event) =>
                      setParams((was) => ({
                        ...was,
                        [`${action.id}.${input}`]: event.target.value,
                      }))
                    }
                  />
                ))}
              </div>
            ) : null}
            {output?.id === action.id ? (
              <ul
                aria-label={`Answer of ${action.label}`}
                className={`max-h-48 space-y-1 overflow-auto rounded-ctl border border-border/60 p-2 font-mono text-xs ${output.failed ? "text-destructive" : "text-muted-foreground"}`}
              >
                {output.lines.map((line, index) => (
                  <li key={`${line}-${index}`} className="break-words">
                    {line}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
