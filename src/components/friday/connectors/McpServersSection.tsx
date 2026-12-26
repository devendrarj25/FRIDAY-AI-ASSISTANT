/** The outside MCP servers FRIDAY uses: the list with what waits for the owner, ready ones to add, and a search. */
import { useState } from "react";
import { Library, ListTree, PlusCircle, Search } from "lucide-react";
import { SegmentedControl } from "@/components/friday/ui";
import { McpServersPanel } from "@/components/friday/McpServersPanel";
import { AddServerForm, FindServers, ReadyServers } from "./AddServer";

const VIEWS = [
  { id: "list", label: "My servers", icon: ListTree },
  { id: "ready", label: "Ready to add", icon: Library },
  { id: "own", label: "Add your own", icon: PlusCircle },
  { id: "find", label: "Find", icon: Search },
] as const;
type View = (typeof VIEWS)[number]["id"];

export function McpServersSection({
  onOpen,
  onConnector,
}: {
  onOpen: (id: string) => void;
  /** Opens the MCP server connector under Services. */
  onConnector: () => void;
}) {
  const [view, setView] = useState<View>("list");
  const [found, setFound] = useState<{ name: string; url: string } | null>(null);
  const added = (id: string) => {
    setView("list");
    onOpen(id);
  };
  return (
    <div className="space-y-3">
      <SegmentedControl label="MCP servers" value={view} options={VIEWS} onChange={setView} />
      {view === "list" ? (
        <McpServersPanel onOpen={onOpen} onAdd={() => setView("ready")} onConnector={onConnector} />
      ) : view === "ready" ? (
        <ReadyServers onAdded={added} />
      ) : view === "own" ? (
        <AddServerForm key={found?.url ?? "own"} start={found} onAdded={added} />
      ) : (
        <FindServers
          onUse={(server) => {
            setFound(server);
            setView("own");
          }}
        />
      )}
    </div>
  );
}
