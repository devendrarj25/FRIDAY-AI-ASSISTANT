/** Ready-made rules by what they are for. None is stored or on before the owner takes it. */
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Plus, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, StatusPill } from "@/components/friday/ui";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { identity } from "@/lib/friday/brain/identity";
import { READY_RULES, takenAs, takeReady, type ReadyRule } from "@/lib/friday/brain/rule-book";
import { scopeLabel } from "@/lib/friday/brain/rule-scope";
import { meaningWords } from "@/lib/friday/brain/tool-phrases";
import { useIdentity } from "./use-rules";

const GROUPS = [...new Set(READY_RULES.map((rule) => rule.group))];

const finds = (rule: ReadyRule, query: string) => {
  const hay = `${rule.name} ${rule.text} ${rule.group} ${scopeLabel(rule.scope)}`;
  if (hay.toLowerCase().includes(query)) return true;
  const held = new Set(meaningWords(hay));
  const words = meaningWords(query);
  return words.length > 0 && words.every((word) => held.has(word));
};

export function ReadyRules({ onOpen }: { onOpen: (id: string) => void }) {
  const { rules } = useIdentity();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const wanted = query.trim().toLowerCase();
  const shown = READY_RULES.filter(
    (rule) => (group === "all" || rule.group === group) && (!wanted || finds(rule, wanted)),
  );
  const open = shown.filter((rule) => !takenAs(rule, rules));

  const take = (picked: readonly ReadyRule[]) => {
    const made = picked.flatMap((ready) => {
      const saved = takeReady(ready);
      return saved.ok && !saved.known ? [saved.rule] : [];
    });
    if (!made.length) {
      toast.info("Those rules are in your book already.");
      return;
    }
    toast.success(
      made.length === 1 ? `“${picked[0]!.name}” is on` : `${made.length} rules are on`,
      {
        action: {
          label: "Undo",
          onClick: () => made.forEach((rule) => identity.removeRule(rule.id)),
        },
      },
    );
  };

  return (
    <div>
      <CapabilityToolbar
        search={{
          value: query,
          onChange: setQuery,
          label: "Search ready-made rules",
          placeholder: "Search by what a rule is for, in any language…",
        }}
        searchRef={searchRef}
        status={{
          value: group,
          onChange: setGroup,
          tabs: [
            { key: "all", label: `All (${READY_RULES.length})` },
            ...GROUPS.map((key) => ({
              key,
              label: `${key} (${READY_RULES.filter((rule) => rule.group === key).length})`,
            })),
          ],
        }}
        filtered={wanted !== "" || group !== "all"}
        onClear={() => {
          setQuery("");
          setGroup("all");
        }}
      />
      {shown.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
            <p className="text-xs text-muted-foreground">
              Taking one makes it your own rule: change it, place it or switch it off any time.
            </p>
            {group !== "all" ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={!open.length}
                title={open.length ? undefined : "You have them all"}
                onClick={() => take(open)}
              >
                <Plus className="size-3" /> Take these {open.length}
              </Button>
            ) : null}
          </div>
          <DataTable
            pinLast
            step={16}
            columns={["Rule", "Applies to", "Do"]}
            rowKey={(index) => shown[index]!.id}
            rows={shown.map((ready) => {
              const mine = takenAs(ready, rules);
              return [
                <span
                  key="r"
                  className="flex min-w-[16rem] max-w-[42rem] flex-col gap-0.5 whitespace-normal"
                >
                  <span className="font-medium text-foreground">{ready.name}</span>
                  <span className="text-note text-muted-foreground">{ready.text}</span>
                </span>,
                <span key="p" className="text-xs text-muted-foreground">
                  {scopeLabel(ready.scope)}
                  {ready.when ? ", when it fits" : ""}
                </span>,
                mine ? (
                  <span key="d" className="flex items-center gap-1">
                    <StatusPill
                      label={mine.enabled ? "on" : "off"}
                      tone={mine.enabled ? "accent" : "muted"}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      aria-label={`Open ${ready.name}`}
                      onClick={() => onOpen(mine.id)}
                    >
                      <Check className="size-3" /> Open
                    </Button>
                  </span>
                ) : (
                  <Button
                    key="d"
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Take ${ready.name}`}
                    onClick={() => take([ready])}
                  >
                    <Plus className="size-3" /> Take
                  </Button>
                ),
              ];
            })}
          />
        </>
      ) : (
        <EmptyState
          icon={SearchX}
          title="No ready-made rule fits"
          hint="Try another word, or write your own."
        />
      )}
    </div>
  );
}
