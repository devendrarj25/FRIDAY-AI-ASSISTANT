import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { capAmount, capText, spentLines, type BudgetRead } from "@/lib/friday/models-limits";
import { budgetStore } from "./use-budget";

/**
 * The one place the owner's spending cap is set: dollars a day and a month, empty for none. The amounts beside it are
 * what the main process counted from real answers; this page only shows them.
 */
export function SpendingCap({ budget, desktop }: { budget: BudgetRead | null; desktop: boolean }) {
  // What he is typing; null shows the stored cap, so a new spend never touches a field he is in.
  const [typedDay, setDay] = useState<string | null>(null);
  const [typedMonth, setMonth] = useState<string | null>(null);
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const storedDay = capText(budget?.perDayUsd);
  const storedMonth = capText(budget?.perMonthUsd);
  const day = typedDay ?? storedDay;
  const month = typedMonth ?? storedMonth;
  const dayCap = capAmount(day);
  const monthCap = capAmount(month);
  const wrong = dayCap === undefined || monthCap === undefined;
  const changed = day.trim() !== storedDay || month.trim() !== storedMonth;

  const save = async () => {
    if (wrong) return;
    setSaving(true);
    try {
      const kept = await budgetStore.setCaps({ perDayUsd: dayCap, perMonthUsd: monthCap });
      setDay(null);
      setMonth(null);
      setNote({
        error: false,
        text: kept.configured
          ? "The cap is saved. A paid call that would pass it is refused."
          : "No cap is set.",
      });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      setNote({ error: true, text: `The cap was not saved: ${why}` });
    } finally {
      setSaving(false);
    }
  };

  const lines = spentLines(budget);
  return (
    <form
      className="hud-tile space-y-2 rounded-surface px-3 py-2.5"
      data-spending-cap=""
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-sm font-medium">Spending cap</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-meta text-muted-foreground">
          <span className="block">Per day, in dollars</span>
          <Input
            className="w-32"
            inputMode="decimal"
            placeholder="No cap"
            value={day}
            disabled={!desktop}
            aria-invalid={dayCap === undefined}
            onChange={(event) => setDay(event.target.value)}
          />
        </label>
        <label className="space-y-1 text-meta text-muted-foreground">
          <span className="block">Per month, in dollars</span>
          <Input
            className="w-32"
            inputMode="decimal"
            placeholder="No cap"
            value={month}
            disabled={!desktop}
            aria-invalid={monthCap === undefined}
            onChange={(event) => setMonth(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!desktop || wrong || !changed || saving}
        >
          Save cap
        </Button>
      </div>
      {wrong ? (
        <p role="alert" className="text-meta text-destructive">
          Write an amount in dollars, such as 2 or 0.50, or leave it empty for no cap.
        </p>
      ) : note ? (
        <p
          role={note.error ? "alert" : "status"}
          className={note.error ? "text-meta text-destructive" : "text-meta text-muted-foreground"}
        >
          {note.text}
        </p>
      ) : null}
      {lines.map((line) => (
        <p key={line} className="text-meta text-muted-foreground" data-spent-line="">
          {line}
        </p>
      ))}
      <p className="text-note text-muted-foreground">
        Counted from the tokens the provider reports, at its published full price, so your bill can
        be lower. While a cap is set, a model, picture or paid voice without a price FRIDAY can read
        is refused, not counted as free. Paid voice is counted by requests in Settings &gt; Voice.
      </p>
    </form>
  );
}
