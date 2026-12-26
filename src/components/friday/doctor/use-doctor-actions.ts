/** Everything a press on the Setup & Doctor page starts, each with its result said out loud. */
import { useState } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { copyText } from "@/lib/friday/clipboard";
import {
  doctor,
  isHealthy,
  isProblemCheck,
  isWarning,
  type DoctorCheck,
  type RollbackPoint,
} from "@/lib/friday/doctor-engine";

const SAFE_LINES = [
  "Only repairs that can be taken back or repeated run.",
  "A repair that changes a file keeps a copy first; it is listed under Repairs.",
];
const many = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const words = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "it did not answer";

export type DoctorWork = "quick" | "deep" | "auto" | "fix" | "verify" | null;

export function useDoctorActions() {
  const [work, setWork] = useState<DoctorWork>(null);

  /** One job at a time; whatever goes wrong is said, never swallowed. */
  const during = async (kind: DoctorWork, job: () => Promise<void>) => {
    setWork(kind);
    try {
      await job();
    } catch (failure) {
      toast.error(`That did not finish: ${words(failure)}`);
    } finally {
      setWork(null);
    }
  };

  const scan = (deep: boolean) =>
    during(deep ? "deep" : "quick", async () => {
      await doctor.scan({ deep });
      const { checks, scanError } = doctor.getSnapshot();
      if (scanError) return void toast.error(`The scan did not finish: ${scanError}`);
      const bad = checks.filter((check) => isProblemCheck(check)).length;
      const warn = checks.filter((check) => isWarning(check.status)).length;
      const said = `${many(checks.length, "check")} done: ${many(bad, "problem")}, ${many(warn, "warning")}.`;
      if (bad) toast.warning(said);
      else toast.success(said);
    });

  const repair = (check: DoctorCheck) =>
    during("fix", async () => {
      if (await doctor.fix(check.id)) toast.success(`${check.label} is repaired.`);
      else
        toast.error(`${check.label} could not be repaired.`, {
          description: "What you can do is in its details.",
        });
    });

  const fixAll = async () => {
    const waiting = doctor
      .getSnapshot()
      .checks.filter((check) => check.fixable && !isHealthy(check.status));
    const yes = await askConfirm({
      title: `Run ${many(waiting.length, "safe repair")}?`,
      lines: [waiting.map((check) => check.label).join(", "), ...SAFE_LINES],
      confirmLabel: "Fix all safe issues",
    });
    if (!yes) return;
    await during("fix", async () => {
      const fixed = await doctor.fixAllSafe();
      const said = `${fixed} of ${many(waiting.length, "safe repair")} worked.`;
      if (fixed === waiting.length) toast.success(said);
      else toast.warning(said, { description: "What is left is under Needs you." });
    });
  };

  const fixSelected = (ids: readonly string[]) =>
    during("fix", async () => {
      const fixed = await doctor.fixSelected([...ids]);
      const said = `${fixed} of ${many(ids.length, "selected repair")} worked.`;
      if (fixed === ids.length) toast.success(said);
      else toast.warning(said, { description: "What is left is under Needs you." });
    });

  const autoDiagnose = async () => {
    const yes = await askConfirm({
      title: "Scan deeply and repair what is safe?",
      lines: ["A deep scan runs first and takes a minute or two.", ...SAFE_LINES],
      confirmLabel: "Auto Diagnose",
    });
    if (!yes) return;
    await during("auto", async () => {
      const fixed = await doctor.autoDiagnose();
      const { scanError } = doctor.getSnapshot();
      if (scanError) toast.error(`The deep scan did not finish: ${scanError}`);
      else if (fixed) toast.success(`${many(fixed, "issue")} repaired.`);
      else toast.info("The deep scan is done. No safe repair was needed or worked.");
    });
  };

  const verify = () =>
    during("verify", async () => {
      const answer = await doctor.verifyPacks();
      if (answer.ok) toast.success(answer.message);
      else toast.warning(answer.message);
    });

  const rollback = async (point: RollbackPoint, label: string) => {
    const yes = await askConfirm({
      title: `Put back what the repair of ${label} changed?`,
      lines: [
        ...point.entries.slice(0, 6).map((entry) => entry.file),
        "The files go back to how they were before that repair.",
      ],
      confirmLabel: "Roll back",
      destructive: true,
    });
    if (!yes) return;
    await during("fix", async () => {
      if (await doctor.rollback(point.id)) toast.success("The files are back as they were.");
      else toast.error("The files could not be put back. The repair log says why.");
    });
  };

  const copy = async (text: string, what: string) => {
    if (await copyText(text)) toast.success(`${what} copied.`);
    else toast.error("Copying was blocked. Click in the window and try again.");
  };

  const exportReport = async () => {
    try {
      const file = await doctor.exportReport();
      toast.success("The report is saved.", file ? { description: file } : {});
    } catch (failure) {
      toast.error(`The report was not saved: ${words(failure)}`);
    }
  };

  return {
    work,
    scan,
    repair,
    fixAll,
    fixSelected,
    autoDiagnose,
    verify,
    rollback,
    copy,
    exportReport,
  };
}
export type DoctorActions = ReturnType<typeof useDoctorActions>;
