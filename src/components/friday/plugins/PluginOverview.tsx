/** What one plugin does: its note, when it works, what you can ask it, what it may do, and what it still waits for. */
import { FlaskConical, MessageSquare } from "lucide-react";
import { type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { LoadingState, StatusPill, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { RunStateBadge } from "@/components/friday/CapabilityRunControls";
import type { Page } from "@/components/friday/capability/capability-config";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { TIER_TONE, relativeTime } from "@/components/friday/tools/tool-model";
import type { PluginAction } from "@/lib/friday/desktop";
import { senseSwitch } from "@/lib/friday/senses";
import { NoteCard } from "./NoteCard";
import { eventWords, missingSenses, timeWords } from "./plugin-model";
import type { PluginsLive } from "./use-plugins-live";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="label-xs text-primary">{title}</h3>
      {children}
    </section>
  );
}

export function PluginOverview({ row, page }: { row: CapabilityView; page: Page<PluginsLive> }) {
  const live = page.extra;
  const { facts, toggles } = live;
  const plugin = live.plugins?.get(row.id);
  const note = live.notes?.find((one) => one.id === row.id);
  if (!plugin)
    return live.error ? (
      <ErrorState
        title="This plugin could not be read"
        error={live.error}
        onRetry={() => void live.load()}
      />
    ) : (
      <LoadingState label="Reading the plugin…" rows={3} />
    );

  const senses = missingSenses(plugin, facts, toggles);
  const doors: Omit<PluginAction, "kind" | "enabled">[] = [
    ...(plugin.toolInfo ?? []),
    ...(plugin.commandInfo ?? []),
  ];
  const phrases = [...new Set([...row.phrases, ...doors.flatMap((door) => door.phrases)])].slice(
    0,
    8,
  );
  const wants = plugin.needsGrant || plugin.granted;

  return (
    <div className="space-y-4 text-meta">
      {row.description && row.description !== row.summary ? (
        <p className="whitespace-pre-wrap break-words text-foreground">{row.description}</p>
      ) : null}

      {plugin.needsGrant && plugin.enabled ? (
        <p role="status" className="flex flex-wrap items-center gap-2 text-warning">
          It is on but silent, because you have not allowed what it asks for.
          <Button
            size="sm"
            className={SMALL_BUTTON}
            disabled={live.working(`grant:${row.id}`)}
            onClick={() => live.allow(row.id, true)}
          >
            Allow…
          </Button>
        </p>
      ) : null}
      {plugin.hookProblems?.length ? (
        <ul role="alert" className="list-disc space-y-0.5 pl-4 text-destructive">
          {plugin.hookProblems.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {plugin.error ? (
        <p role="alert" className="whitespace-pre-wrap break-words text-destructive">
          {plugin.paused ? "Its events rest for half an hour after failures: " : "Last failure: "}
          {plugin.error}
        </p>
      ) : null}

      {note ? (
        <Part title="What it says now">
          <NoteCard
            note={note}
            now={page.now}
            busy={live.working(`card:${note.id}`)}
            answer={live.answers[note.id]}
            onPress={(action) => void live.press(note, action)}
          />
        </Part>
      ) : null}

      <Part title="When it works">
        {plugin.hooks.length || plugin.schedule?.length ? (
          <ul className="list-disc space-y-0.5 pl-4 text-foreground">
            {plugin.hooks
              .filter((hook) => hook !== "on-schedule" || !plugin.schedule?.length)
              .map((hook) => (
                <li key={hook} title={hook}>
                  {eventWords(facts, hook)}
                </li>
              ))}
            {(plugin.schedule ?? []).map((entry, i) => (
              <li key={`${String(entry["id"] ?? "")}-${i}`}>By the clock, {timeWords(entry)}</li>
            ))}
          </ul>
        ) : (
          <p className="text-foreground">Only when you or FRIDAY ask it something.</p>
        )}
        {senses.map((sense) => (
          <ToggleRow
            key={sense}
            label={`${senseSwitch(sense)?.label ?? sense} switch`}
            hint={`It hears nothing of this while the switch is off. ${senseSwitch(sense)?.hint ?? ""}`}
            on={false}
            onToggle={() => live.setSense(sense, true)}
          />
        ))}
        <p className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
          <RunStateBadge id={row.id} />
          {plugin.lastRun
            ? `Last event ${relativeTime(plugin.lastRun.at, page.now)}: ${eventWords(facts, plugin.lastRun.hook)}${plugin.lastRun.ok ? "" : " (it failed)"}`
            : "No event reached it since FRIDAY started."}
        </p>
      </Part>

      {doors.length ? (
        <Part title="What you can ask it">
          <ul className="divide-y divide-border/60">
            {doors.map((door) => (
              <li key={door.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-foreground">
                    {door.label}
                    <StatusPill label={door.risk} tone={TIER_TONE[door.risk]} />
                  </span>
                  <span className="block break-words text-note text-muted-foreground">
                    {door.summary}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Test ${door.label}`}
                  onClick={() => page.openItem(row.id, "test", door.name)}
                >
                  <FlaskConical className="size-3" />
                  Test
                </Button>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}

      {phrases.length ? (
        <Part title="You can say">
          <ul className="flex flex-wrap gap-1.5">
            {phrases.map((phrase) => (
              <li key={phrase}>
                <button
                  type="button"
                  title="Put it in the chat box"
                  className="friday-btn inline-flex items-center gap-1.5 rounded-ctl border border-primary/25 px-2 py-0.5 text-left text-note text-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => page.askWords(phrase)}
                >
                  <MessageSquare className="size-3 shrink-0 text-primary" aria-hidden="true" />
                  {phrase}
                </button>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}

      <Part title="What it may do">
        {plugin.permissionInfo?.length ? (
          <ul className="space-y-1">
            {plugin.permissionInfo.map((entry) => (
              <li key={entry.name} className="flex flex-wrap items-center gap-2 text-foreground">
                <StatusPill label={entry.risk} tone={TIER_TONE[entry.risk]} />
                {entry.label}: it {entry.meaning}.
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-foreground">It only keeps its own notes. It asks for nothing else.</p>
        )}
        {plugin.uses?.length ? (
          <p className="break-words text-note text-muted-foreground">
            It may ask FRIDAY for: {plugin.uses.join(", ")}
          </p>
        ) : null}
        {wants ? (
          <p className="flex flex-wrap items-center gap-2">
            <StatusPill
              label={plugin.granted ? "you allowed this" : "waits for your yes"}
              tone={plugin.granted ? "accent" : "warning"}
            />
            <Button
              size="sm"
              variant={plugin.granted ? "ghost" : "default"}
              className={SMALL_BUTTON}
              disabled={live.working(`grant:${row.id}`)}
              onClick={() => live.allow(row.id, !plugin.granted)}
            >
              {plugin.granted ? "Take it back" : "Allow…"}
            </Button>
          </p>
        ) : null}
      </Part>
    </div>
  );
}
