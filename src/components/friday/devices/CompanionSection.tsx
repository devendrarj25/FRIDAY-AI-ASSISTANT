/** FRIDAY on the owner's phone: the address to open, a one-time code, the paired phones and the way from outside. */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Copy, Loader2, MessageCircle, Power, QrCode, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { copyText } from "@/lib/friday/clipboard";
import { CONNECTORS_ADDRESS } from "@/lib/friday/connectors-sections";
import { desktopApi, type CompanionRemoteState } from "@/lib/friday/desktop";
import { devices as store, type DevicesState } from "@/lib/friday/devices";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import type { Guard } from "./use-guard";

/** Same off-LAN sentences the phone companion already shows in renderNet(). */
export function offLanStatusLine(remote: CompanionRemoteState | null): string {
  if (!remote) return "Off-LAN: desktop has not published a Tailscale probe yet.";
  const bits = [remote.detail || ""];
  if (remote.url) bits.push("Tailscale URL: " + remote.url);
  else if (remote.enabled) bits.push("Off-LAN is on, but Tailscale is not ready — no URL.");
  else bits.push("Off-LAN is off (LAN pairing only).");
  return bits.filter(Boolean).join(" ");
}

const copy = async (text: string) => {
  if (await copyText(text)) toast.success("Address copied.");
  else toast.error("It could not be copied.");
};

type Bridge = { setCompanionEnabled?: (on: boolean) => Promise<{ enabled: boolean }> };

export function CompanionSection({
  state,
  guard,
  remote,
  onRemote,
  now,
}: {
  state: DevicesState;
  guard: Guard;
  /** Undefined: this desktop has no way from outside. Null: it did not answer. */
  remote: CompanionRemoteState | null | undefined;
  onRemote: (next: CompanionRemoteState) => void;
  now: number;
}) {
  const { busy, guard: run } = guard;
  const [turnedOn, setTurnedOn] = useState(false);
  const { companion, pairing } = state;
  const phones = companion?.phones ?? [];
  const code = pairing && (!pairing.expiresAt || pairing.expiresAt > now) ? pairing.code : null;
  const setCompanion = (desktopApi() as unknown as Bridge | null)?.setCompanionEnabled;

  const revoke = async (phone: { id: string; name: string }) => {
    const yes = await askConfirm({
      title: `Unpair ${phone.name}?`,
      lines: ["This phone is cut off at once. A new code pairs it again."],
      confirmLabel: "Revoke",
      destructive: true,
    });
    if (yes)
      await run(`revoke:${phone.id}`, `${phone.name} is unpaired.`, () => store.revoke(phone.id));
  };

  return (
    <div className="space-y-4">
      <HudPanel
        title="Phone companion"
        hint="local network only"
        icon={Smartphone}
        actions={
          <Button size="sm" variant="ghost" className={SMALL_BUTTON} asChild>
            <Link {...CONNECTORS_ADDRESS.link({ section: "channels" })}>
              <MessageCircle className="size-3" /> Or talk by Telegram
            </Link>
          </Button>
        }
      >
        <p className="mb-3 text-xs text-muted-foreground">
          Open the address below on a phone that is on the same WiFi, enter the one-time code, and
          that phone can chat with FRIDAY and hear her reply. Nothing leaves your network — there is
          no internet relay.
        </p>
        {companion?.url ? (
          <p className="mb-3 flex flex-wrap items-center gap-2">
            <span className="break-all font-mono text-sm">{companion.url}</span>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => void copy(companion.url!)}
            >
              <Copy className="size-3" /> Copy address
            </Button>
          </p>
        ) : (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-warning">
            <span>
              {turnedOn
                ? "Companion access is on. Restart FRIDAY to open the address."
                : companion
                  ? "Companion access is off."
                  : "Companion status is unavailable until the local service is running."}
            </span>
            {companion && !turnedOn && setCompanion ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy !== null}
                onClick={() =>
                  void run("companion", "Companion access is on. Restart FRIDAY now.", () =>
                    setCompanion(true).then(() => setTurnedOn(true)),
                  )
                }
              >
                {busy === "companion" ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Power className="size-3" />
                )}
                Turn it on
              </Button>
            ) : null}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null || !companion?.url}
            title={companion?.url ? undefined : "Companion access has to be on first"}
            onClick={() => void run("pair", "", () => store.pair())}
          >
            {busy === "pair" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <QrCode className="size-4" />
            )}
            New pairing code
          </Button>
          {code ? (
            <>
              <span className="font-mono text-lg tracking-[0.3em]">{code}</span>
              <span className="text-xs text-muted-foreground">Enter it on the phone.</span>
            </>
          ) : null}
        </div>
        {remote !== undefined ? (
          <div className="mt-3">
            <ToggleRow
              label="Also reach FRIDAY off this network (private device network)"
              hint={offLanStatusLine(remote)}
              on={Boolean(remote?.enabled)}
              disabled={busy !== null}
              onToggle={() =>
                void run(
                  "remote",
                  remote?.enabled ? "Only this network now." : "Reachable through your Tailscale.",
                  async () => {
                    const api = desktopApi();
                    if (!api?.setCompanionRemote)
                      throw new Error(
                        "Off-LAN access is only available in the FRIDAY desktop app.",
                      );
                    const next = await api.setCompanionRemote(!remote?.enabled);
                    if (!next) throw new Error("FRIDAY did not return an off-LAN probe.");
                    onRemote(next);
                  },
                )
              }
            />
          </div>
        ) : null}
      </HudPanel>
      <HudPanel title="Paired phones" hint={`${phones.length} paired`} icon={Smartphone}>
        {phones.length ? (
          <ul className="divide-y divide-border/60">
            {phones.map((phone) => (
              <li key={phone.id} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm">{phone.name}</p>
                  <p className="text-meta text-muted-foreground">
                    paired {new Date(phone.pairedAt).toLocaleString()}
                  </p>
                </div>
                {phone.lastSeen ? (
                  <StatusPill
                    label={`seen ${relativeTime(phone.lastSeen, now)}`}
                    tone={now - phone.lastSeen < 300_000 ? "accent" : "muted"}
                  />
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Revoke ${phone.name}`}
                  disabled={busy !== null}
                  onClick={() => void revoke(phone)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Smartphone}
            title="No phone paired yet."
            hint="Make a code here and enter it at the address above."
          />
        )}
      </HudPanel>
    </div>
  );
}
