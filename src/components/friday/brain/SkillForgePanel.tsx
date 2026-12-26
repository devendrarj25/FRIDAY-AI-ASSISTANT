/** Teach FRIDAY a skill in one sentence, kept here or also pushed to a repository. The skills themselves are on Skills. */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { HudPanel } from "@/components/friday/ui";
import { forgeSkill, skillsAvailable, type ForgeRun } from "@/lib/friday/brain/skill-forge";
import { SKILLS_ADDRESS } from "@/lib/friday/skills-sections";

const REPO = /^[\w.-]+\/[\w.-]+$/;

export function SkillForgePanel() {
  const [goal, setGoal] = useState("");
  const [run, setRun] = useState<ForgeRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [publish, setPublish] = useState(false);
  const [repo, setRepo] = useState("");
  const available = skillsAvailable();
  const repoWrong = publish && !REPO.test(repo.trim());

  const forge = async () => {
    if (!goal.trim() || busy || repoWrong) return;
    setBusy(true);
    try {
      const result = await forgeSkill(goal.trim(), {
        onProgress: setRun,
        publishTo: publish ? repo.trim() : "",
      });
      setRun(result);
      if (result.stage === "done") setGoal("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <HudPanel
      title="Skill forge"
      hint={available ? "written, tested, then installed" : "desktop app only"}
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link {...(SKILLS_ADDRESS.link({}) as object)} to="/skills">
            Open Skills
          </Link>
        </Button>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void forge();
        }}
      >
        <div className="flex gap-2">
          <Input
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="Teach FRIDAY a new skill — describe what it should do…"
            aria-label="What the skill should do"
            className="h-8 font-mono text-xs"
            disabled={!available || busy}
          />
          <Button
            size="sm"
            type="submit"
            className="h-8"
            disabled={!available || busy || !goal.trim() || repoWrong}
            title={
              !available
                ? "Forging needs the FRIDAY desktop app"
                : busy
                  ? "A skill is being written"
                  : !goal.trim()
                    ? "Say what the skill should do first"
                    : repoWrong
                      ? "Write the repository as owner/repo"
                      : undefined
            }
          >
            <Sparkles className="size-3.5" /> {busy ? "Forging…" : "Forge"}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-meta-sm text-muted-foreground">
          <label className="flex items-center gap-1.5">
            <Checkbox
              checked={publish}
              disabled={!available || busy}
              onCheckedChange={(next) => setPublish(next === true)}
            />
            Also push to GitHub
          </label>
          {publish ? (
            <>
              <Input
                value={repo}
                onChange={(event) => setRepo(event.target.value)}
                placeholder="owner/repo"
                aria-label="Repository"
                className="h-7 w-48 text-meta-sm"
                disabled={busy}
              />
              {repoWrong ? <span>Write it as owner/repo.</span> : null}
            </>
          ) : (
            <span>Keep in FRIDAY only.</span>
          )}
        </div>
      </form>
      {run ? (
        <pre className="mt-3 max-h-40 overflow-auto rounded-ctl bg-background p-2 text-data-sm leading-relaxed">
          {run.log.map((line, index) => (
            <div
              key={`${line.at}-${index}`}
              className={line.ok ? "text-accent" : "text-destructive"}
            >
              {line.text}
            </div>
          ))}
          {run.error ? <div className="text-destructive">{run.error}</div> : null}
        </pre>
      ) : null}
    </HudPanel>
  );
}
