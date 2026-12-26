/**
 * Ready MCP servers the owner can add from the Connectors page. Each is started by its maker's own package, read at start
 * from npm or PyPI in its newest version (no pin, nothing bundled), or is a public address of its maker. Nothing is added
 * or started until he says so, an address outside this PC needs his own yes in a question that names it, and every tool
 * that changes something still asks him.
 *
 * On 2026-12-26 every npm and PyPI name answered in its registry and both addresses answered `initialize`. The packages
 * themselves were not run then.
 */
export type McpPreset = {
  id: string;
  name: string;
  /** What it lets FRIDAY do, in one line. */
  what: string;
  group: "Files & notes" | "Web & docs" | "Work & code" | "Data & charts" | "Learning & testing";
  /** Started on this PC… */
  command?: string;
  args?: string[];
  /** …or a public address of its maker: what FRIDAY asks it leaves this PC. */
  url?: string;
  /** The program that starts it: Node.js brings npx, uv brings uvx. */
  needs?: "Node.js" | "uv";
  /** One value the owner gives before it can start. `folder` becomes the last argument, `secret` an environment key. */
  asks?: { label: string; kind: "folder" | "secret"; env?: string; hint: string };
  source: string;
};

const npx = (name: string, ...args: string[]) => ({
  command: "npx",
  args: ["-y", name, ...args],
  needs: "Node.js" as const,
});
const uvx = (name: string, ...args: string[]) => ({
  command: "uvx",
  args: [name, ...args],
  needs: "uv" as const,
});

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: "folder",
    name: "One folder",
    what: "Read, search and change files in the one folder you name, and nowhere else.",
    group: "Files & notes",
    ...npx("@modelcontextprotocol/server-filesystem"),
    asks: { label: "Folder", kind: "folder", hint: "D:\\Projects" },
    source: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "markitdown",
    name: "Documents to text",
    what: "Turn PDF, Word, Excel, PowerPoint and web pages into clean text.",
    group: "Files & notes",
    ...uvx("markitdown-mcp"),
    source: "https://github.com/microsoft/markitdown",
  },
  {
    id: "graph-notes",
    name: "Notes as a graph",
    what: "Keep people, projects and how they belong together in a small graph of its own.",
    group: "Files & notes",
    ...npx("@modelcontextprotocol/server-memory"),
    source: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "notion",
    name: "Notion workspace",
    what: "Search, read and write pages and databases of your Notion.",
    group: "Files & notes",
    ...npx("@notionhq/notion-mcp-server"),
    asks: {
      label: "Notion integration token",
      kind: "secret",
      env: "NOTION_TOKEN",
      hint: "from notion.so/profile/integrations",
    },
    source: "https://github.com/makenotion/notion-mcp-server",
  },
  {
    id: "fetch",
    name: "Read a web page",
    what: "Fetch a page and give it back as readable text.",
    group: "Web & docs",
    ...uvx("mcp-server-fetch"),
    source: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "web-browser",
    name: "Work in a browser",
    what: "Open pages, click and fill forms in a separate browser window.",
    group: "Web & docs",
    ...npx("@playwright/mcp"),
    source: "https://github.com/microsoft/playwright-mcp",
  },
  {
    id: "library-docs",
    name: "Library documentation",
    what: "Look up the current documentation of programming libraries.",
    group: "Web & docs",
    ...npx("@upstash/context7-mcp"),
    source: "https://github.com/upstash/context7",
  },
  {
    id: "ms-learn",
    name: "Microsoft Learn",
    what: "Search the official Windows, Office, .NET and Azure documentation.",
    group: "Web & docs",
    url: "https://learn.microsoft.com/api/mcp",
    source: "https://learn.microsoft.com/training/support/mcp",
  },
  {
    id: "wikipedia",
    name: "Wikipedia",
    what: "Search articles, read summaries and sections, in Hindi too.",
    group: "Web & docs",
    ...uvx("wikipedia-mcp"),
    source: "https://github.com/rudra-ravi/wikipedia-mcp",
  },
  {
    id: "git",
    name: "Git repository",
    what: "Read the history, compare and commit in the repository you name.",
    group: "Work & code",
    ...uvx("mcp-server-git", "--repository"),
    asks: { label: "Repository folder", kind: "folder", hint: "D:\\Projects\\my-app" },
    source: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "repo-docs",
    name: "Explain a repository",
    what: "Ask about any public GitHub repository and read its generated guide.",
    group: "Work & code",
    url: "https://mcp.deepwiki.com/mcp",
    source: "https://mcp.deepwiki.com",
  },
  {
    id: "supabase",
    name: "Supabase project",
    what: "Look at tables, queries and logs of your Supabase projects. It only reads.",
    group: "Work & code",
    ...npx("@supabase/mcp-server-supabase", "--read-only"),
    asks: {
      label: "Supabase access token",
      kind: "secret",
      env: "SUPABASE_ACCESS_TOKEN",
      hint: "from supabase.com/dashboard/account/tokens",
    },
    source: "https://github.com/supabase/mcp",
  },
  {
    id: "excel",
    name: "Excel files",
    what: "Create and change workbooks, formulas, charts and tables without opening Excel.",
    group: "Data & charts",
    ...uvx("excel-mcp-server", "stdio"),
    source: "https://github.com/haris-musa/excel-mcp-server",
  },
  {
    id: "charts",
    name: "Charts",
    what: "Draw bar, line, pie, map and flow charts. Your numbers go to its maker's chart service.",
    group: "Data & charts",
    ...npx("@antv/mcp-server-chart"),
    source: "https://github.com/antvis/mcp-server-chart",
  },
  {
    id: "time",
    name: "Time zones",
    what: "The time anywhere, and what a meeting time is somewhere else.",
    group: "Data & charts",
    ...uvx("mcp-server-time"),
    source: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "papers",
    name: "Research papers",
    what: "Search arXiv, and read and compare papers.",
    group: "Learning & testing",
    ...uvx("arxiv-mcp-server"),
    source: "https://github.com/blazickjp/arxiv-mcp-server",
  },
  {
    id: "steps",
    name: "Step by step thinking",
    what: "A scratch pad for long problems: steps, corrections and branches.",
    group: "Learning & testing",
    ...npx("@modelcontextprotocol/server-sequential-thinking"),
    source: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "everything",
    name: "Practice server",
    what: "A harmless server with sample tools, prompts and resources, to see how MCP works.",
    group: "Learning & testing",
    ...npx("@modelcontextprotocol/server-everything"),
    source: "https://github.com/modelcontextprotocol/servers",
  },
];

/** What a server form or a ready server says, before it is saved. */
export type McpServerDraft = {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  envNames?: string[];
  secrets?: Record<string, string>;
  startupTimeoutMs?: number;
};

/** A ready server with the one value it asks for. */
export function presetDraft(preset: McpPreset, answer: string): McpServerDraft {
  const value = answer.trim();
  const env = preset.asks?.kind === "secret" ? preset.asks.env : undefined;
  return {
    id: preset.id,
    name: preset.name,
    ...(preset.url ? { url: preset.url } : {}),
    ...(preset.command
      ? {
          command: preset.command,
          args: [...(preset.args ?? []), ...(preset.asks?.kind === "folder" ? [value] : [])],
        }
      : {}),
    ...(env ? { envNames: [env], secrets: { [env]: value } } : {}),
    // npx and uvx download the server the first time.
    startupTimeoutMs: 120_000,
  };
}

/** An address outside this PC: it is saved only after the owner's yes to a question that names it. */
export function isOutsideAddress(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return !(host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host));
  } catch {
    return false;
  }
}

/** A plain id from a name ("My Files!" -> "my-files"). */
export const serverIdFrom = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
