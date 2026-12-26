/** Looking back: notes of a meeting, the review of a day or a week, and what FRIDAY herself did. */
import { useMemo, useState } from "react";
import { BookmarkPlus, ClipboardCheck, Copy, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { MeetingNotesPanel } from "@/components/friday/MeetingNotesPanel";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, FilterTabs, HudPanel } from "@/components/friday/ui";
import { localDayWindow, receiptsFromWork, summarizeDay } from "@/lib/friday/assistant-conduct";
import { copyText } from "@/lib/friday/clipboard";
import { personalDesk, type DeskTask } from "@/lib/friday/personal-desk";
import type { TaskRecord } from "@/lib/friday/self/task-ledger";
import {
  REVIEW_RANGES,
  dayStart,
  reviewOf,
  reviewText,
  whenText,
  type ReviewRange,
} from "@/lib/friday/task-view";

type View = "review" | "friday" | "meetings";
const VIEWS: { key: View; label: string }[] = [
  { key: "review", label: "Day & week review" },
  { key: "friday", label: "What FRIDAY did" },
  { key: "meetings", label: "Meeting notes" },
];

function Rows({
  title,
  rows,
  empty,
  when,
  now,
  onOpen,
}: {
  title: string;
  rows: readonly DeskTask[];
  empty: string;
  when: (task: DeskTask) => number | null;
  now: number;
  onOpen: (task: DeskTask) => void;
}) {
  const [all, setAll] = useState(false);
  return (
    <section aria-label={title} className="min-w-0">
      <h3 className="label-xs text-primary/70">
        {title} ({rows.length})
      </h3>
      {rows.length ? (
        <ul className="mt-1 space-y-1">
          {(all ? rows : rows.slice(0, 8)).map((task) => {
            const at = when(task);
            return (
              <li key={task.id}>
                <button
                  type="button"
                  className="w-full rounded-ctl text-left text-sm hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => onOpen(task)}
                >
                  <span className="break-words">{task.title}</span>
                  {at === null ? null : (
                    <span className="block text-meta-sm text-muted-foreground">
                      {whenText(at, now)}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">{empty}</p>
      )}
      {rows.length > 8 ? (
        <Button
          size="sm"
          variant="ghost"
          className={SMALL_BUTTON}
          onClick={() => setAll((open) => !open)}
        >
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      ) : null}
    </section>
  );
}

function Review({
  tasks,
  now,
  onOpen,
}: {
  tasks: readonly DeskTask[];
  now: number;
  onOpen: (task: DeskTask) => void;
}) {
  const [range, setRange] = useState<ReviewRange>("day");
  const review = useMemo(() => reviewOf(tasks, range, now), [tasks, range, now]);
  const day = (at: number) =>
    new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const label = REVIEW_RANGES.find((one) => one.key === range)!.label;
  const span =
    review.days.length > 1 || review.to - review.from > 90_000_000
      ? `${day(review.from)} to ${day(dayStart(review.to, -1))}`
      : day(review.from);
  const text = () => reviewText(review, `${label}, ${span}`, now);
  const most = Math.max(1, ...review.days.map((one) => one.done));
  return (
    <HudPanel
      title="Day and week review"
      icon={ClipboardCheck}
      hint={span}
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={async () =>
              (await copyText(text()))
                ? toast.success("Copied the review.")
                : toast.error("Could not copy.")
            }
          >
            <Copy className="size-3.5" /> Copy
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => {
              personalDesk.addNote(`Review: ${label}, ${span}`, text());
              toast.success("Kept as a note in FRIDAY's memory.");
            }}
          >
            <BookmarkPlus className="size-3.5" /> Keep as a note
          </Button>
        </>
      }
    >
      <div className="mb-3">
        <FilterTabs
          label="Which days"
          value={range}
          onChange={(key) => setRange(key as ReviewRange)}
          tabs={REVIEW_RANGES}
        />
      </div>
      <p className="mb-3 text-sm">
        {review.done.length} finished
        {review.late ? ` (${review.late} after the due time)` : ""} · {review.added} added ·{" "}
        {review.slipped.length} overdue
      </p>
      {review.days.length > 1 ? (
        <div className="mb-4 grid gap-1" role="img" aria-label="Finished to-dos per day">
          {review.days.map((one) => (
            <div
              key={one.start}
              className="grid grid-cols-[7rem_minmax(0,1fr)_2rem] items-center gap-2 text-meta text-muted-foreground"
            >
              <span>{day(one.start)}</span>
              <span className="h-2 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full bg-primary"
                  style={{ width: `${(one.done / most) * 100}%` }}
                />
              </span>
              <span className="text-right font-mono">{one.done}</span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="grid gap-4 md:grid-cols-3">
        <Rows
          title="Finished"
          rows={review.done}
          empty="Nothing was finished."
          when={(task) => task.doneAt}
          now={now}
          onOpen={onOpen}
        />
        <Rows
          title="Overdue"
          rows={review.slipped}
          empty="Nothing slipped."
          when={(task) => task.dueAt}
          now={now}
          onOpen={onOpen}
        />
        <Rows
          title="Coming in 7 days"
          rows={review.coming}
          empty="Nothing is due in the next seven days."
          when={(task) => task.dueAt}
          now={now}
          onOpen={onOpen}
        />
      </div>
    </HudPanel>
  );
}

function FridaysDay({ tasks, now }: { tasks: readonly TaskRecord[]; now: number }) {
  const [back, setBack] = useState("0");
  const { dayKey, start, end } = localDayWindow(dayStart(now, -Number(back)));
  const day = summarizeDay({
    dayKey,
    orders: [],
    receipts: receiptsFromWork({ tasks: [...tasks], start, end }),
  });
  const parts = [
    { title: "Done", rows: day.done },
    { title: "Waiting", rows: day.waiting },
    { title: "Not finished", rows: day.undone },
  ];
  return (
    <HudPanel
      title="What FRIDAY did"
      icon={Sparkles}
      hint={dayKey}
      actions={
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          onClick={async () =>
            (await copyText(day.digest)) ? toast.success("Copied.") : toast.error("Could not copy.")
          }
        >
          <Copy className="size-3.5" /> Copy
        </Button>
      }
    >
      <div className="mb-3">
        <FilterTabs
          label="Which day"
          value={back}
          onChange={setBack}
          tabs={[0, 1, 2, 3, 4, 5, 6].map((days) => ({
            key: String(days),
            label:
              days === 0
                ? "Today"
                : days === 1
                  ? "Yesterday"
                  : new Date(dayStart(now, -days)).toLocaleDateString("en-GB", {
                      weekday: "long",
                    }),
          }))}
        />
      </div>
      {parts.some((part) => part.rows.length) ? (
        <div className="grid gap-4 md:grid-cols-3">
          {parts.map((part) => (
            <section key={part.title} aria-label={part.title} className="min-w-0">
              <h3 className="label-xs text-primary/70">
                {part.title} ({part.rows.length})
              </h3>
              <ul className="mt-1 max-h-80 space-y-1 overflow-auto text-sm">
                {part.rows.length ? (
                  part.rows.map((row, index) => (
                    <li key={index} className="break-words">
                      {row}
                    </li>
                  ))
                ) : (
                  <li className="text-muted-foreground">Nothing.</li>
                )}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={Sparkles}
          title="FRIDAY has no record of work on this day."
          hint="Only what really ran is shown. The last runs are kept, so an older day can be empty."
        />
      )}
    </HudPanel>
  );
}

export function ReportsSection({
  tasks,
  work,
  now,
  onOpen,
}: {
  tasks: readonly DeskTask[];
  /** The runs FRIDAY kept in her ledger. */
  work: readonly TaskRecord[];
  now: number;
  onOpen: (task: DeskTask) => void;
}) {
  const [view, setView] = useState<View>("review");
  return (
    <>
      <FilterTabs
        label="Reports"
        value={view}
        onChange={(key) => setView(key as View)}
        tabs={VIEWS}
      />
      {view === "review" ? <Review tasks={tasks} now={now} onOpen={onOpen} /> : null}
      {view === "friday" ? <FridaysDay tasks={work} now={now} /> : null}
      {view === "meetings" ? <MeetingNotesPanel /> : null}
    </>
  );
}
