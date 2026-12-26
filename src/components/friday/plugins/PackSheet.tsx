/**
 * One pack opened over the list: Inside (every thing in it, its switch now and what it asks), Prompts (the ones that go
 * with it) and, for the owner's own, Edit. With no pack it is the form for a new one.
 */
import { useState, useSyncExternalStore } from "react";
import { Link } from "@tanstack/react-router";
import { Copy, FileUp, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { TIER_TONE } from "@/components/friday/tools/tool-model";
import { EmptyState, StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { CAPABILITY_TREES, CAPABILITY_WORDS } from "@/lib/friday/brain/capability-words";
import type { Pack, PackItem } from "@/lib/friday/capability-packs";
import { capabilityLink } from "@/lib/friday/page-addresses";
import { promptStore } from "@/lib/friday/prompt-library";
import { PackForm } from "./PackForm";
import { packState, type PacksLive } from "./use-packs";

export type PackTab = "inside" | "prompts" | "edit";

function Inside({
  pack,
  allow,
}: {
  pack: Pack;
  allow: (id: string, allowed: boolean) => Promise<unknown>;
}) {
  const [asking, setAsking] = useState("");
  // What the switch will do comes first, in the order of the kinds.
  const inOrder = CAPABILITY_TREES.flatMap((tree) =>
    pack.items.filter((item) => item.tree === tree),
  );
  const waits = (item: PackItem) => item.on && item.needsGrant === true;
  const groups = [
    {
      title: pack.on ? "Off now" : "Turns on with the pack",
      rows: inOrder.filter((item) => !item.on && !item.missing),
    },
    { title: "Silent until you allow it", rows: inOrder.filter(waits) },
    {
      title: pack.on ? "On" : "On already",
      rows: inOrder.filter((item) => item.on && !waits(item)),
    },
    { title: "Not installed here", rows: inOrder.filter((item) => item.missing) },
  ];
  const line = (item: PackItem) => (
    <li key={item.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          {item.missing ? (
            item.name
          ) : (
            <Link
              {...(capabilityLink(item.id) as { to: "/plugins" })}
              className="rounded-ctl hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {item.name}
            </Link>
          )}
          <span className="text-note text-muted-foreground">{CAPABILITY_WORDS[item.tree].one}</span>
          {item.risk && item.risk !== "safe" ? (
            <StatusPill label={item.risk} tone={TIER_TONE[item.risk]} />
          ) : null}
        </p>
        <p className="break-words text-note text-muted-foreground">
          {item.missing
            ? "Not installed here, so the pack leaves it out."
            : [item.summary?.replace(/[.…\s]*$/, "."), item.asks ? `It ${item.asks}.` : ""]
                .filter(Boolean)
                .join(" ")}
          {item.needs?.length ? ` Needs ${item.needs.join(", ")}.` : ""}
        </p>
      </div>
      <span className="flex items-center gap-1.5">
        {item.needsGrant && item.on ? (
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={Boolean(asking)}
            aria-label={`Allow ${item.name}`}
            onClick={() => {
              setAsking(item.id);
              void allow(item.id, true).finally(() => setAsking(""));
            }}
          >
            {asking === item.id ? <Loader2 className="size-3 animate-spin" /> : null}
            Allow…
          </Button>
        ) : null}
        <StatusPill
          label={item.missing ? "missing" : item.on ? "on" : "off"}
          tone={item.missing ? "warning" : item.on ? "accent" : "muted"}
        />
      </span>
    </li>
  );
  return (
    <div className="space-y-4">
      {groups.map(({ title, rows }) =>
        rows.length ? (
          <section key={title} aria-label={title}>
            <h4 className="label-xs text-primary/70">
              {title} ({rows.length})
            </h4>
            <ul className="divide-y divide-border/60">{rows.map(line)}</ul>
          </section>
        ) : null,
      )}
    </div>
  );
}

function PackPrompts({ pack }: { pack: Pack }) {
  const { library } = useSyncExternalStore(promptStore.subscribe, promptStore.get, promptStore.get);
  const rows = (library?.prompts ?? []).filter(
    (prompt) =>
      !prompt.hidden &&
      prompt.kind === "prompt" &&
      (pack.prompts.includes(prompt.category) || pack.prompts.includes(prompt.id)),
  );
  if (!rows.length)
    return (
      <EmptyState
        title="No prompts go with this pack"
        hint={
          pack.origin === "mine"
            ? "Choose groups of prompts under Edit."
            : "Its things work without any."
        }
      />
    );
  return (
    <ul className="divide-y divide-border/60">
      {rows.map((prompt) => (
        <li key={prompt.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
              {prompt.name}
              {prompt.keyword ? (
                <span className="font-mono text-note text-primary">/{prompt.keyword}</span>
              ) : null}
            </p>
            <p className="break-words text-note text-muted-foreground">{prompt.about}</p>
          </div>
          <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
            <Link to="/skills" search={{ section: "prompts", prompt: prompt.id } as never}>
              Use
            </Link>
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function PackSheet({
  pack,
  tab,
  onTab,
  live,
  allow,
  onOpen,
  onClose,
}: {
  pack: Pack | null;
  tab: PackTab;
  onTab: (tab: PackTab) => void;
  live: PacksLive;
  /** Main shows what the plugin wants and takes the owner's yes. */
  allow: (id: string, allowed: boolean) => Promise<unknown>;
  onOpen: (id: string, tab?: PackTab) => void;
  onClose: () => void;
}) {
  const [unsaved, setUnsaved] = useState(false);
  const leave = async (go: () => void) => {
    if (
      unsaved &&
      !(await askConfirm({
        title: "Leave without saving?",
        lines: ["What you changed in this pack is not saved yet."],
        confirmLabel: "Leave",
        destructive: true,
      }))
    )
      return;
    setUnsaved(false);
    go();
  };
  const own = pack?.origin === "mine";
  const busy = pack ? live.working(pack.id) : false;
  const tabs = pack
    ? [
        { key: "inside", label: "Inside", count: pack.items.length },
        { key: "prompts", label: "Prompts" },
        ...(own ? [{ key: "edit", label: "Edit" }] : []),
      ]
    : [{ key: "edit", label: "What goes in" }];
  const off = pack?.items.filter((item) => !item.on && !item.missing).length ?? 0;

  return (
    <DetailsSheet
      title={pack?.name ?? "New pack"}
      summary={
        pack
          ? pack.about || "Your own pack."
          : "Choose what belongs together. One switch turns it on and off."
      }
      badges={
        pack ? (
          <>
            <StatusPill {...packState(pack)} />
            {own ? <StatusPill label="yours" tone="accent" /> : null}
          </>
        ) : null
      }
      header={
        pack ? (
          <>
            <p className="text-note text-muted-foreground">
              {pack.on
                ? "On. Turning it off puts every switch back to how it stood before."
                : off
                  ? `Turning it on turns on ${off} ${off === 1 ? "thing" : "things"}. What is on already stays.`
                  : "Everything in it is on already."}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                className={SMALL_BUTTON}
                disabled={busy || !pack.total}
                onClick={() => void (pack.on ? live.turnOff(pack) : live.turnOn(pack))}
              >
                {busy ? <Loader2 className="size-3 animate-spin" /> : null}
                {pack.on ? "Turn off" : "Turn on"}
              </Button>
              {pack.on && off ? (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={busy}
                  onClick={() => void live.turnOn(pack)}
                >
                  Turn on the other {off}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy}
                title="A copy of your own, to change"
                onClick={() =>
                  void live.copy(pack).then((id) => {
                    if (id) onOpen(id, "edit");
                  })
                }
              >
                <Copy className="size-3.5" />
                Copy
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy}
                title="One file with the pack, your own things in it and their prompts"
                onClick={() => void live.exportFile(pack)}
              >
                <FileUp className="size-3.5" />
                Export
              </Button>
              {own ? (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={busy || pack.on}
                  title={
                    pack.on ? "Turn it off first, so your switches go back" : "Only the pack goes"
                  }
                  onClick={() =>
                    void live.remove(pack).then((gone) => {
                      if (gone) onClose();
                    })
                  }
                >
                  <Trash2 className="size-3.5" />
                  Delete
                </Button>
              ) : null}
            </div>
          </>
        ) : null
      }
      tabs={tabs}
      value={pack ? (tab === "edit" && !own ? "inside" : tab) : "edit"}
      onTab={(next) => void leave(() => onTab(next as PackTab))}
      onClose={() => void leave(onClose)}
      idPrefix="pack"
    >
      {pack && (tab === "inside" || (tab === "edit" && !own)) ? (
        <Inside pack={pack} allow={allow} />
      ) : pack && tab === "prompts" ? (
        <PackPrompts pack={pack} />
      ) : (
        <PackForm
          pack={pack}
          live={live}
          onChanged={setUnsaved}
          onSaved={(id) => {
            setUnsaved(false);
            onOpen(id, "inside");
          }}
        />
      )}
    </DetailsSheet>
  );
}
