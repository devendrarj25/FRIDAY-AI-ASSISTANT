/** The repository the Hub works on, in the page's header: one choice for every section, and a real test of the link. */
import { Loader2, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SELECT_CLASS } from "../tools/tool-args";
import { repoName, type HubRepo } from "./use-hub-repo";

export function RepoSwitch({ repo }: { repo: HubRepo }) {
  const { list, selected, busy } = repo;
  if (!list || !selected) return null;
  return (
    <>
      <select
        aria-label="Repository to work on"
        value={selected.id}
        disabled={busy !== ""}
        title={selected.repo || "not configured"}
        onChange={(event) => void repo.select(event.target.value)}
        className={`${SELECT_CLASS} max-w-56`}
      >
        {list.map((row) => (
          <option key={row.id} value={row.id}>
            {repoName(row)}
          </option>
        ))}
      </select>
      <Button
        size="sm"
        variant="outline"
        disabled={busy !== ""}
        onClick={() => repo.test(selected)}
      >
        {busy.startsWith("test:") || busy === "select" ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <Unplug className="size-3.5" />
        )}
        Test connection
      </Button>
    </>
  );
}
