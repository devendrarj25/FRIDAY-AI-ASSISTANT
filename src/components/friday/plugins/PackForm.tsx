/** What goes into a pack: a name, and things ticked from everything that is installed, of every kind. */
import { useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { ErrorState } from "@/components/friday/PageStates";
import { FilterTabs, LoadingState } from "@/components/friday/ui";
import { CAPABILITY_TREES, CAPABILITY_WORDS, treeOf } from "@/lib/friday/brain/capability-words";
import { plain } from "@/lib/friday/brain/section-words";
import type { Pack } from "@/lib/friday/capability-packs";
import { listCapabilities, type CapabilityItem } from "@/lib/friday/capability-trees";
import { deferEffect } from "@/lib/friday/defer-effect";
import { promptStore } from "@/lib/friday/prompt-library";
import type { PacksLive } from "./use-packs";

const STEP = 30;

export function PackForm({
  pack,
  live,
  onChanged,
  onSaved,
}: {
  pack: Pack | null;
  live: PacksLive;
  onChanged: (unsaved: boolean) => void;
  onSaved: (id: string) => void;
}) {
  const [items, setItems] = useState<CapabilityItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState(pack?.name ?? "");
  const [about, setAbout] = useState(pack?.about ?? "");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(pack?.items.map((item) => item.id) ?? []),
  );
  const [groups, setGroups] = useState<readonly string[]>(pack?.prompts ?? []);
  const [query, setQuery] = useState("");
  const wanted = useDeferredValue(query);
  const [kind, setKind] = useState<string>(pack ? "ticked" : "all");
  const [most, setMost] = useState(STEP);
  const [problem, setProblem] = useState("");
  const { library } = useSyncExternalStore(promptStore.subscribe, promptStore.get, promptStore.get);

  const read = async () => {
    setFailed(false);
    const index = await listCapabilities().catch(() => null);
    if (!index) return setFailed(true);
    setItems(
      index.items.filter(
        (item) =>
          !(item as { hidden?: boolean }).hidden &&
          CAPABILITY_TREES.includes(treeOf(item.id)) &&
          item.tree === treeOf(item.id),
      ),
    );
  };
  useEffect(() => deferEffect(() => void read()), []);

  const shown = useMemo(() => {
    const words = plain(wanted).split(" ").filter(Boolean);
    return (items ?? [])
      .filter((item) =>
        kind === "all" ? true : kind === "ticked" ? ticked.has(item.id) : item.tree === kind,
      )
      .filter((item) => {
        if (!words.length) return true;
        const hay = plain(`${item.name} ${item.summary ?? ""} ${item.category ?? ""}`);
        return words.every((word) => hay.includes(word));
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [items, wanted, kind, ticked]);

  const touch = () => {
    setProblem("");
    onChanged(true);
  };
  const tick = (id: string, on: boolean) => {
    setTicked((now) => {
      const next = new Set(now);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    touch();
  };
  const save = async () => {
    const done = await live.save({
      ...(pack ? { id: pack.id } : {}),
      name,
      about,
      prompts: [...groups],
      items: [...ticked],
    });
    if (!done.ok) {
      setProblem(done.error || "The pack was not saved.");
      return;
    }
    toast.success(
      pack ? `Saved ${done.name}.` : `Made ${done.name}. It is off until you turn it on.`,
    );
    onSaved(done.id ?? "");
  };
  const saving = live.working("save");
  const count = (tree: string) => (items ?? []).filter((item) => item.tree === tree).length;

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="label-xs text-muted-foreground">Name</span>
          <Input
            value={name}
            maxLength={60}
            className="h-8 text-xs"
            onChange={(event) => {
              setName(event.target.value);
              touch();
            }}
          />
        </label>
        <label className="block space-y-1">
          <span className="label-xs text-muted-foreground">What it is for</span>
          <Input
            value={about}
            maxLength={200}
            className="h-8 text-xs"
            onChange={(event) => {
              setAbout(event.target.value);
              touch();
            }}
          />
        </label>
      </div>
      {library ? (
        <fieldset className="space-y-1.5">
          <legend className="label-xs text-muted-foreground">Prompts that go with it</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {library.categories.map((one) => (
              <label key={one.key} className="flex items-center gap-1.5 text-note text-foreground">
                <Checkbox
                  checked={groups.includes(one.key)}
                  onCheckedChange={(on) => {
                    setGroups((now) =>
                      on === true ? [...now, one.key] : now.filter((key) => key !== one.key),
                    );
                    touch();
                  }}
                />
                {one.label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-y border-primary/15 py-2">
        <Button size="sm" type="submit" disabled={saving || !name.trim() || !ticked.size}>
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Save
        </Button>
        <span className="text-note text-muted-foreground">
          {ticked.size
            ? `${ticked.size} ${ticked.size === 1 ? "thing" : "things"} in it`
            : "Tick at least one thing below."}
        </span>
        {problem ? (
          <span role="alert" className="break-words text-xs text-destructive">
            {problem}
          </span>
        ) : null}
      </div>
      {failed ? (
        <ErrorState title="What is installed could not be read" onRetry={() => void read()} />
      ) : !items ? (
        <LoadingState label="Reading what is installed…" rows={4} />
      ) : (
        <>
          <Input
            value={query}
            aria-label="Search what is installed"
            placeholder="Search every kind by name or by what it does…"
            className="h-8 text-xs"
            onChange={(event) => {
              setQuery(event.target.value);
              setMost(STEP);
            }}
          />
          <FilterTabs
            label="Kind"
            value={kind}
            wrap
            onChange={(next) => {
              setKind(next);
              setMost(STEP);
            }}
            tabs={[
              { key: "ticked", label: `In it (${ticked.size})` },
              { key: "all", label: `All (${items.length})` },
              ...CAPABILITY_TREES.map((tree) => {
                const { many } = CAPABILITY_WORDS[tree];
                return {
                  key: tree,
                  label: `${many[0]!.toUpperCase()}${many.slice(1)} (${count(tree)})`,
                };
              }),
            ]}
          />
          <ul className="divide-y divide-border/60">
            {shown.slice(0, most).map((item) => (
              <li key={item.id}>
                <label className="flex cursor-pointer items-start gap-2.5 py-2">
                  <Checkbox
                    className="mt-0.5"
                    checked={ticked.has(item.id)}
                    aria-label={`${item.name}, ${CAPABILITY_WORDS[treeOf(item.id)].one}`}
                    onCheckedChange={(on) => tick(item.id, on === true)}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm text-foreground">
                      {item.name}
                      <span className="ml-2 text-note text-muted-foreground">
                        {CAPABILITY_WORDS[treeOf(item.id)].one}
                      </span>
                    </span>
                    <span className="line-clamp-1 text-note text-muted-foreground">
                      {item.summary}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {shown.length > most ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => setMost((now) => now + STEP)}
            >
              Show {Math.min(STEP, shown.length - most)} more of {shown.length - most}
            </Button>
          ) : null}
          {!shown.length ? (
            <p className="text-note text-muted-foreground">
              {kind === "ticked"
                ? "Nothing is ticked yet. Look under All."
                : "Nothing fits these words."}
            </p>
          ) : null}
        </>
      )}
    </form>
  );
}
