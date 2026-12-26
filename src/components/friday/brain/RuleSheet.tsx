/** One rule open over the list: change it, test it, and see where it came from. Also the form of a new rule. */
import { useState } from "react";
import { toast } from "sonner";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Copy,
  FlaskConical,
  Info,
  Pencil,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill, ToggleRow } from "@/components/friday/ui";
import { DetailsSheet, Trouble } from "@/components/friday/capability/DetailsSheet";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { identity, type IdentityRule } from "@/lib/friday/brain/identity";
import {
  createRule,
  moveRule,
  orderedRules,
  READY_RULES,
  ruleProblem,
} from "@/lib/friday/brain/rule-book";
import { scopeLabel } from "@/lib/friday/brain/rule-scope";
import { copyText } from "@/lib/friday/clipboard";
import { formatOwnerDate } from "@/lib/friday/settings-runtime";
import { removeRule } from "./remove-rule";
import { RuleForm } from "./RuleForm";
import { RuleTest } from "./RuleTest";
import { draftOf, readDraft, SOURCE_PILL, STATE_PILL, stateOfRule } from "./rule-view";
import { useOpenProjects } from "./use-rules";

const MOVES = [
  { to: "first", label: "To the top", icon: ArrowUpToLine },
  { to: "up", label: "Up", icon: ArrowUp },
  { to: "down", label: "Down", icon: ArrowDown },
  { to: "last", label: "To the end", icon: ArrowDownToLine },
] as const;

export function RuleSheet({
  rule,
  replaces,
  onClose,
  onCopy,
}: {
  /** Absent: a new rule. */
  rule?: IdentityRule | undefined;
  /** The built-in rule a new one starts from; it is switched off when the new one is saved. */
  replaces?: IdentityRule | undefined;
  onClose: () => void;
  onCopy: (rule: IdentityRule) => void;
}) {
  const projects = useOpenProjects();
  const [tab, setTab] = useState("rule");
  const [first] = useState(() => draftOf(rule ?? replaces));
  const [draft, setDraft] = useState(first);
  const [why, setWhy] = useState("");
  const locked = rule?.source === "seed";
  const changed = JSON.stringify(draft) !== JSON.stringify(first);
  const order = orderedRules();
  const number = rule ? order.findIndex((row) => row.id === rule.id) + 1 : 0;

  const close = async () => {
    if (
      changed &&
      !locked &&
      draft.text.trim() &&
      !(await askConfirm({
        title: "Leave without saving?",
        lines: ["What you changed in this rule is not saved yet."],
        confirmLabel: "Leave",
        cancelLabel: "Go on",
      }))
    )
      return;
    onClose();
  };

  const save = () => {
    const read = readDraft(draft, projects.all);
    const problem = read.ok ? ruleProblem(read.rule.text) : read.why;
    if (problem || !read.ok) {
      setWhy(problem);
      return;
    }
    if (rule) {
      identity.updateRule(rule.id, read.rule);
      toast.success("Rule saved", {
        action: { label: "Undo", onClick: () => identity.putBack(rule) },
      });
      onClose();
      return;
    }
    const saved = createRule(read.rule);
    if (!saved.ok) {
      setWhy(saved.why);
      return;
    }
    if (saved.known) {
      if (saved.rule.source === "seed") {
        setWhy("These are the words of a built-in rule, which is on. Change something first.");
        return;
      }
      toast.info("This rule is in your book already. It is on.");
    } else {
      if (replaces) identity.updateRule(replaces.id, { enabled: false });
      toast.success(
        replaces ? "Your rule is on and the built-in one is off." : "Rule added. It is on.",
        {
          action: {
            label: "Undo",
            onClick: () => {
              identity.removeRule(saved.rule.id);
              if (replaces) identity.putBack(replaces);
            },
          },
        },
      );
    }
    onClose();
  };

  const tabs = rule
    ? [
        { key: "rule", label: "Rule", icon: Pencil },
        { key: "test", label: "Test", icon: FlaskConical },
        { key: "about", label: "About", icon: Info },
      ]
    : [{ key: "rule", label: "Rule", icon: Pencil }];

  return (
    <DetailsSheet
      title={rule ? `Rule ${number}` : "New rule"}
      badges={
        rule ? (
          <>
            <StatusPill {...STATE_PILL[stateOfRule(rule)]} />
            <StatusPill {...SOURCE_PILL[rule.source]} />
          </>
        ) : null
      }
      summary={
        rule
          ? rule.text
          : "FRIDAY reads it with every answer it holds for, in chat and in Auto mode, whichever model answers."
      }
      header={
        rule ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {!rule.approved ? (
              <Button
                size="sm"
                className={SMALL_BUTTON}
                onClick={() => {
                  identity.approveRule(rule.id);
                  toast.success("Approved. The rule holds from now on.");
                }}
              >
                <ShieldCheck className="size-3.5" /> Approve
              </Button>
            ) : null}
            {MOVES.map((move) => {
              const still =
                move.to === "first" || move.to === "up" ? number === 1 : number === order.length;
              return (
                <Button
                  key={move.to}
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={still}
                  title={still ? "It stands there already" : undefined}
                  onClick={() => moveRule(rule.id, move.to)}
                >
                  <move.icon className="size-3.5" /> {move.label}
                </Button>
              );
            })}
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={async () =>
                (await copyText(rule.text))
                  ? toast.success("Copied")
                  : toast.error("Copying was blocked")
              }
            >
              <Copy className="size-3.5" /> Copy
            </Button>
            {locked ? null : (
              <Button
                size="sm"
                variant="outline"
                className={`${SMALL_BUTTON} text-destructive`}
                onClick={async () => {
                  if (await removeRule(rule)) onClose();
                }}
              >
                <Trash2 className="size-3.5" /> Remove
              </Button>
            )}
          </div>
        ) : null
      }
      tabs={tabs}
      value={tab}
      onTab={setTab}
      onClose={() => void close()}
      idPrefix="rule-sheet"
    >
      {tab === "test" && rule ? (
        <RuleTest only={rule.id} />
      ) : tab === "about" && rule ? (
        <dl className="space-y-2 text-sm">
          {[
            [
              "From",
              rule.source === "seed"
                ? "Built in. It is part of who FRIDAY is, so its words stay as they are."
                : rule.source === "self"
                  ? "FRIDAY proposed it after you corrected her. It holds only after your yes."
                  : rule.from
                    ? `The ready-made rule “${READY_RULES.find((ready) => ready.id === rule.from)?.name ?? rule.from}”.`
                    : "You wrote it.",
            ],
            [
              "Place in the order",
              `${number} of ${order.length}. Where two rules disagree the higher one wins.`,
            ],
            [
              "Applies to",
              `${scopeLabel(rule.scope)}${rule.when === "relevant" ? ", when it fits" : ", always"}`,
            ],
            ["Written", rule.createdAt ? formatOwnerDate(rule.createdAt) : "With FRIDAY"],
            ["Changed", rule.updatedAt ? formatOwnerDate(rule.updatedAt) : "Never"],
          ].map(([name, value]) => (
            <div key={name} className="grid grid-cols-[9rem_minmax(0,1fr)] gap-3">
              <dt className="label-xs text-muted-foreground">{name}</dt>
              <dd className="break-words text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="space-y-3">
          {rule ? (
            <ToggleRow
              label="On"
              hint={
                rule.approved
                  ? "Off keeps it in the book and out of every answer."
                  : "Approve it first: FRIDAY proposed this rule."
              }
              on={rule.enabled && rule.approved}
              disabled={!rule.approved}
              onToggle={() => identity.updateRule(rule.id, { enabled: !rule.enabled })}
            />
          ) : null}
          {locked && rule ? (
            <>
              <p className="text-xs text-muted-foreground">
                A built-in rule can be switched off and moved. To say it differently, switch it off
                and write your own.
              </p>
              <Button size="sm" variant="outline" onClick={() => onCopy(rule)}>
                <Copy className="size-4" /> Make my own copy
              </Button>
            </>
          ) : (
            <>
              <RuleForm
                draft={draft}
                onChange={(next) => {
                  setDraft(next);
                  setWhy("");
                }}
                projects={projects.all}
              />
              {why ? <Trouble>{why}</Trouble> : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={!draft.text.trim() || (rule ? !changed : false)}
                  onClick={save}
                >
                  {rule ? "Save" : "Add rule"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void close()}>
                  Cancel
                </Button>
              </div>
              <p className="text-note text-muted-foreground">
                A rule tells FRIDAY how to work. It gives no permission: what asks for your yes
                still asks.
              </p>
            </>
          )}
        </div>
      )}
    </DetailsSheet>
  );
}
