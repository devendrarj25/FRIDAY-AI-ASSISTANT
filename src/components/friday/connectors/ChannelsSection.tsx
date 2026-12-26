/**
 * Talking with FRIDAY from a messenger: which channel is on, who is paired and what each may do, and what waits for the
 * owner's yes before it leaves the PC.
 */
import { useState } from "react";
import { toast } from "sonner";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  MessageCircle,
  QrCode,
  Send,
  ShieldCheck,
  UserMinus,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  EmptyState,
  HudPanel,
  LoadingState,
  SegmentedControl,
  StatusPill,
  ToggleRow,
} from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import type { Tone } from "@/components/friday/tones";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  cancelPairing,
  channelStateWords,
  pairPhone,
  releaseWaiting,
  removeChannelPerson,
  setChannel,
  setChannelPerson,
  testChannel,
  type ChannelPairing,
  type ChannelPerson,
  type ChannelRow,
  type ChannelState,
  type ChannelsAnswer,
  type ChannelsStatus,
} from "@/lib/friday/channels";
import { copyText } from "@/lib/friday/clipboard";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";

const TONE: Record<ChannelState, Tone> = {
  off: "muted",
  stopped: "warning",
  connecting: "primary",
  live: "accent",
  waiting: "warning",
  error: "destructive",
};

export function ChannelsSection({
  data,
  error,
  now,
  refresh,
  onService,
}: {
  data: ChannelsStatus | null;
  error: string | null;
  now: number;
  refresh: () => Promise<void>;
  /** Opens the service a channel stands on. */
  onService: (id: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, work: () => Promise<ChannelsAnswer>, done: string) => {
    setBusy(key);
    const answer = await work();
    if (!answer.ok) toast.error(answer.error || "It did not work.");
    else if (done) toast.success(done);
    await refresh();
    setBusy(null);
    return answer.ok;
  };

  if (error)
    return (
      <ErrorState
        title="The channels could not be read"
        error={error}
        onRetry={() => void refresh()}
      />
    );
  if (!data) return <LoadingState label="Reading the channels…" rows={3} />;

  return (
    <div className="space-y-4">
      {data.waiting.length ? (
        <HudPanel title="Waits for your yes" icon={ShieldCheck} hint="before it leaves this PC">
          <ul className="space-y-2">
            {data.waiting.map((row) => (
              <li
                key={row.code}
                className="space-y-2 rounded-ctl border border-warning/40 bg-warning/5 p-2 text-xs"
              >
                <p className="text-foreground">
                  {row.kind === "order"
                    ? `${row.name} asks FRIDAY to do this on the PC:`
                    : `The answer for ${row.name} holds private details:`}
                </p>
                <p
                  tabIndex={0}
                  role="group"
                  aria-label={row.kind === "order" ? "The order" : "The answer"}
                  className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground"
                >
                  {row.text}
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className={SMALL_BUTTON}
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        row.code,
                        () => releaseWaiting(row.code, true),
                        row.kind === "order" ? "FRIDAY starts it." : "Sent.",
                      )
                    }
                  >
                    <Check className="size-3" />
                    {row.kind === "order" ? "Yes, do it" : "Send it"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        `${row.code}-no`,
                        () => releaseWaiting(row.code, false),
                        row.kind === "order" ? "Left as it is." : "It stays here.",
                      )
                    }
                  >
                    <X className="size-3" /> No
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </HudPanel>
      ) : null}

      {data.channels.map((row) => (
        <ChannelCard
          key={row.id}
          row={row}
          pairing={data.pairing?.channel === row.id ? data.pairing : null}
          halted={data.halted}
          busy={busy}
          now={now}
          run={run}
          onService={() => onService(row.id)}
        />
      ))}

      <HudPanel title="How it stays yours" icon={ShieldCheck}>
        <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          <li>FRIDAY opens the connection from here. No port is open and nothing reaches in.</li>
          <li>Only people you paired are read. Anyone else gets no answer and nothing is kept.</li>
          <li>A message is answered, not obeyed. An order needs your switch and your yes.</li>
          <li>An answer with private details waits for your yes before it is sent.</li>
          <li>
            Stop everything ends every channel at once. Writing stop on your phone does it too.
          </li>
          {data.impossible.map((row) => (
            <li key={row.id}>
              {row.name} cannot be a channel. {row.reason}
            </li>
          ))}
        </ul>
      </HudPanel>
    </div>
  );
}

type Run = (key: string, work: () => Promise<ChannelsAnswer>, done: string) => Promise<boolean>;

function ChannelCard({
  row,
  pairing,
  halted,
  busy,
  now,
  run,
  onService,
}: {
  row: ChannelRow;
  pairing: ChannelPairing | null;
  halted: boolean;
  busy: string | null;
  now: number;
  run: Run;
  onService: () => void;
}) {
  const [how, setHow] = useState(false);
  const [role, setRole] = useState<"me" | "guest">("me");
  const [name, setName] = useState("");
  const working = busy !== null;
  const why = halted
    ? "Stop everything is on. Resume FRIDAY first."
    : !row.connected
      ? `Connect ${row.name} under Services first.`
      : row.missing.length
        ? `${row.name} still needs its app-level token under Services.`
        : "";
  const ready = row.connected && !row.missing.length;

  return (
    <HudPanel
      title={row.name}
      icon={MessageCircle}
      hint={row.connected && row.account ? `your bot ${row.account}` : ""}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill label={channelStateWords(row)} tone={TONE[row.state]} />
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            aria-expanded={how}
            onClick={() => setHow((open) => !open)}
          >
            {how ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            How to set it up
          </Button>
          {ready ? null : (
            <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={onService}>
              Set up {row.name}
            </Button>
          )}
        </div>
      }
    >
      {how ? (
        <ol className="mb-2 list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
          {row.how.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
      <ToggleRow
        label={`Talk with FRIDAY on ${row.name}`}
        hint={
          row.detail ||
          (row.on
            ? row.ignored
              ? `${row.ignored} message${row.ignored === 1 ? "" : "s"} from people who are not paired ${row.ignored === 1 ? "was" : "were"} not read.`
              : "FRIDAY looks for messages of paired people."
            : why || "Off. Nothing is read or sent.")
        }
        on={row.on}
        disabled={working || (!row.on && Boolean(why))}
        onToggle={() =>
          void run(
            `${row.id}:on`,
            () => setChannel(row.id, !row.on),
            row.on ? `${row.name} is off.` : `${row.name} is on. Pair your phone next.`,
          )
        }
      />
      {row.on && ready && !halted ? (
        <div className="mt-3 space-y-2">
          {pairing ? (
            <div className="flex flex-wrap items-center gap-3 rounded-ctl border border-primary/40 p-2 text-xs">
              <span className="font-mono text-lg tracking-[0.3em] text-foreground">
                {pairing.code}
              </span>
              <span className="min-w-0 flex-1 basis-60 text-muted-foreground">
                {pairing.role === "me"
                  ? `Send this code to your bot in ${row.name}.`
                  : `Give this code to ${pairing.name || "your guest"}, to send to the bot in ${row.name}.`}{" "}
                It works once, for {Math.max(1, Math.ceil((pairing.expiresAt - now) / 60_000))} min.
              </span>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() =>
                  void copyText(pairing.code).then((ok) =>
                    ok ? toast.success("Code copied.") : toast.error("It could not be copied."),
                  )
                }
              >
                <Copy className="size-3" /> Copy code
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={working}
                onClick={() =>
                  void run(`${row.id}:cancel`, cancelPairing, "The code no longer works.")
                }
              >
                Cancel
              </Button>
            </div>
          ) : (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(`${row.id}:pair`, () => pairPhone(row.id, role, name), "").then(
                  (ok) => ok && setName(""),
                );
              }}
            >
              <SegmentedControl
                label={`Whose ${row.name}`}
                value={role}
                options={[
                  { id: "me", label: "My phone" },
                  { id: "guest", label: "Someone else" },
                ]}
                onChange={setRole}
              />
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={role === "me" ? "Name (optional)" : "Their name"}
                aria-label="Name of the person"
                className="h-8 w-44"
              />
              <Button
                size="sm"
                type="submit"
                variant="outline"
                disabled={working || (role === "guest" && !name.trim())}
                title={role === "guest" && !name.trim() ? "Give a name first" : undefined}
              >
                {busy === `${row.id}:pair` ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <QrCode className="size-4" />
                )}
                New pairing code
              </Button>
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={
                  working || row.state !== "live" || !row.people.some((p) => p.role === "me")
                }
                title={
                  row.people.some((p) => p.role === "me")
                    ? "Sends one line to your phone"
                    : "Pair your own phone first"
                }
                onClick={() =>
                  void run(`${row.id}:test`, () => testChannel(row.id), "Sent. Look at your phone.")
                }
              >
                <Send className="size-4" /> Send a test
              </Button>
              <p className="w-full text-xs text-muted-foreground">
                {role === "me"
                  ? "Your phone may hear about approvals and reminders and answer them."
                  : "A guest only asks questions. FRIDAY tells nothing of yours and does nothing on the PC."}
              </p>
            </form>
          )}
        </div>
      ) : null}
      {row.people.length ? (
        <ul aria-label={`People on ${row.name}`} className="mt-3 divide-y divide-border/60">
          {row.people.map((person) => (
            <PersonRow
              key={person.id}
              channel={row}
              person={person}
              busy={working}
              now={now}
              run={run}
            />
          ))}
        </ul>
      ) : row.on ? (
        <EmptyState
          className="mt-3 py-4"
          icon={MessageCircle}
          title="Nobody is paired yet"
          hint="Make a pairing code and send it to the bot from your phone."
        />
      ) : null}
    </HudPanel>
  );
}

function PersonRow({
  channel,
  person,
  busy,
  now,
  run,
}: {
  channel: ChannelRow;
  person: ChannelPerson;
  busy: boolean;
  now: number;
  run: Run;
}) {
  const [open, setOpen] = useState(false);
  const set = (key: "paused" | "approvals" | "reminders" | "orders", done: string) =>
    void run(
      `${person.id}:${key}`,
      () => setChannelPerson(channel.id, person.id, { [key]: !person[key] }),
      done,
    );
  const remove = async () => {
    const yes = await askConfirm({
      title: `Remove ${person.name}?`,
      lines: [
        `FRIDAY no longer reads what ${person.name} writes on ${channel.name}.`,
        "A new code pairs the phone again.",
      ],
      confirmLabel: "Remove",
      destructive: true,
    });
    if (yes)
      await run(
        `${person.id}:remove`,
        () => removeChannelPerson(channel.id, person.id),
        `${person.name} is removed.`,
      );
  };
  return (
    <li className="py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words text-sm text-foreground">{person.name}</span>
        <StatusPill label={person.role === "me" ? "you" : "guest"} tone="muted" />
        {person.paused ? <StatusPill label="paused" tone="warning" /> : null}
        <span className="text-muted-foreground">
          {person.lastAt ? `last wrote ${relativeTime(person.lastAt, now)}` : "has not written yet"}
        </span>
        <span className="ml-auto flex gap-1">
          {person.role === "me" ? (
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              aria-expanded={open}
              aria-label={`What ${person.name} may do`}
              onClick={() => setOpen((was) => !was)}
            >
              {open ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
              What it may do
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy}
            aria-label={`${person.paused ? "Read" : "Pause"} ${person.name}`}
            onClick={() =>
              set(
                "paused",
                person.paused ? `${person.name} is read again.` : `${person.name} is paused.`,
              )
            }
          >
            {person.paused ? "Read again" : "Pause"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy}
            aria-label={`Remove ${person.name}`}
            onClick={() => void remove()}
          >
            <UserMinus className="size-3" /> Remove
          </Button>
        </span>
      </div>
      {open && person.role === "me" ? (
        <div className="mt-1 pl-3">
          <ToggleRow
            label="Approvals on this phone"
            hint="You are asked there too, and answer with a short code. Risky ones only on the PC."
            on={person.approvals}
            disabled={busy}
            onToggle={() => set("approvals", "Saved.")}
          />
          <ToggleRow
            label="Reminders on this phone"
            hint="The title is sent. A private one only says that something is due."
            on={person.reminders}
            disabled={busy}
            onToggle={() => set("reminders", "Saved.")}
          />
          <ToggleRow
            label="Orders from this phone"
            hint="“do …” starts something on the PC after a yes to its exact words. Whoever holds the phone can write it."
            on={person.orders}
            disabled={busy}
            onToggle={() => set("orders", "Saved.")}
          />
        </div>
      ) : null}
    </li>
  );
}
