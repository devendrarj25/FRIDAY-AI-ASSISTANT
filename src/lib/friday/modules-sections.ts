/**
 * The Modules page's sections and its address: `/modules?section=&item=&status=` as on every capability page. The page
 * opens on its apps; a status opens Manage, where the switches are. An item in the apps section
 * (`?section=apps&item=modules/<segment>/<slug>`) opens that app itself, full width; anywhere else it opens Details.
 */
import { sectionLink } from "./section-link";

// The kit draws the list of switches in the default section, which is why Manage is named first here.
const BASE = sectionLink({
  path: "/modules",
  tree: "modules",
  sections: [
    { key: "manage", label: "Manage" },
    { key: "apps", label: "Modules" },
    { key: "create", label: "Add & create" },
    { key: "activity", label: "Activity" },
  ],
  details: [
    { key: "overview", label: "Overview" },
    { key: "test", label: "Check" },
    { key: "data", label: "Saved data" },
    { key: "runs", label: "Runs" },
    { key: "code", label: "Code" },
    { key: "versions", label: "Versions" },
    { key: "settings", label: "Settings" },
    { key: "about", label: "About" },
  ],
});

export type ModulesLink = ReturnType<typeof BASE.parse> & { app?: string | undefined };

/** Reads an address. Pure. */
export function parseModulesSearch(raw: Record<string, unknown>): ModulesLink {
  const { item, ...link } = BASE.parse({ ...raw, item: raw["app"] ?? raw["item"] });
  const app = item && (raw["app"] !== undefined || link.section === "apps");
  return app
    ? { section: "apps", item: undefined, action: undefined, status: undefined, app: item }
    : { ...link, item, app: undefined };
}

const [MANAGE, APPS, ...REST] = BASE.sections;

export const MODULES_ADDRESS = {
  ...BASE,
  /** The order of the tabs. */
  sections: [APPS!, MANAGE!, ...REST],
  parse: parseModulesSearch,
  link: (to: Parameters<typeof BASE.link>[0]) => ({
    to: BASE.path,
    search: parseModulesSearch({ ...to }),
  }),
};

/** The address that opens one module as an app, for a notice that keeps a route as text. Pure. */
export const moduleAppRoute = (id: string): string =>
  `/modules?section=apps&item=${encodeURIComponent(id)}`;
