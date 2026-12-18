/**
 * The Models page shell pieces: the accordion header reads "{title}, {summary}, expanded|collapsed", a
 * closed accordion mounts nothing, a panel inside an accordion drops its own title, and the one tab row
 * carries the five tabs with their count badges and warning dot.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ManageGroup } from "../../src/components/friday/models/ManageGroup";
import { ModelPanel } from "../../src/components/friday/models/ModelPanel";
import { ModelsTabs } from "../../src/components/friday/models/ModelsTabs";

const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);

describe("Manage accordion", () => {
  const props = { id: "get", title: "Get models", summary: "165 known", onOpenChange: () => {} };

  it("names itself, its summary and its state, and mounts nothing while closed", () => {
    const closed = html(
      createElement(ManageGroup, { ...props, open: false, children: "BODY-TEXT" }),
    );
    expect(closed).toContain('aria-label="Get models, 165 known, collapsed"');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('id="models-block-get"');
    expect(closed).not.toContain("BODY-TEXT");
    const open = html(createElement(ManageGroup, { ...props, open: true, children: "BODY-TEXT" }));
    expect(open).toContain('aria-label="Get models, 165 known, expanded"');
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain("BODY-TEXT");
    expect(open).toContain('role="region"');
  });

  it("drops the title of a panel it holds, and keeps it when the panel asks to", () => {
    const inside = html(
      createElement(ManageGroup, {
        ...props,
        open: true,
        children: [
          createElement(ModelPanel, {
            key: "a",
            title: "Master catalog",
            hint: "3 of 9",
            children: "rows",
          }),
          createElement(ModelPanel, {
            key: "b",
            title: "Local providers",
            keepTitle: true,
            children: "tiles",
          }),
        ],
      }),
    );
    expect(inside).not.toContain("Master catalog");
    expect(inside).toContain("3 of 9");
    expect(inside).toContain("Local providers");
    const alone = html(createElement(ModelPanel, { title: "Master catalog", children: "rows" }));
    expect(alone).toContain("Master catalog");
  });
});

describe("Models tab row", () => {
  it("shows Chat, Voice, Local, Cloud and Limits once, with counts and a warning dot", () => {
    const out = html(
      createElement(ModelsTabs, {
        value: "local",
        onChange: () => {},
        badges: {
          local: { count: 8 },
          cloud: { count: 2 },
          limits: { warning: "Paid access is on" },
        },
      }),
    );
    expect(out.match(/role="tab"/g)).toHaveLength(5);
    for (const label of ["Chat", "Voice", "Local", "Cloud", "Limits"]) expect(out).toContain(label);
    expect(out).toContain(">8<");
    expect(out).toContain(">2<");
    expect(out).toContain("Paid access is on");
    expect(out).toMatch(/aria-selected="true"[^>]*data-tab-key="local"/);
  });
});
