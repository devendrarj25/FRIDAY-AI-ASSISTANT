/**
 * Which Flow view a page opens. Its own small module so the app shell can name the feature of the current page
 * without loading the Flow chart (and through it the brain and the voice engine) on the first screen.
 */

export const FLOW_PAGE_FEATURES: Record<string, string> = {
  "/": "master",
  "/memory": "memory",
  "/library": "memory",
  "/system": "status",
  "/browser": "browser",
  "/devices": "devices",
  "/skills": "skills",
  "/tools": "tools",
  "/agents": "agents",
  "/modules": "modules",
  "/plugins": "plugins",
  "/connectors": "connectors",
  "/workflows": "workflows",
  "/automations": "workflows",
  "/workflow-visual": "workflows",
  "/n8n": "n8n",
  "/brain": "brain",
  "/logs": "logs",
  "/status": "status",
  "/tasks": "tasks",
  "/models": "models",
  "/install-manager": "install",
  "/doctor": "doctor",
  "/settings": "settings",
  "/self-management": "governance",
  "/character": "voice",
  "/hub": "hub",
  "/import": "import",
  "/projects": "projects",
  "/workspace": "workspace",
  "/sandbox": "sandbox",
  "/terminal": "terminal",
};

export function featureForPath(pathname: string): string {
  return FLOW_PAGE_FEATURES[pathname] || "master";
}
