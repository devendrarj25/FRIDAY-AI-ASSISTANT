/**
 * What one capability page is: its kind, its words, its address, and the parts only that kind has. Everything else (the
 * tiles, the strip, the tabs, the toolbar, the list, Details, adding, creating, the run log, the dialogs) is the kit's.
 */
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { SectionBadge } from "@/components/friday/SectionPageTabs";
import type { AddWords } from "./AddPanel";
import type { CapabilityView } from "./capability-model";
import type { EditRequest } from "./CodePanel";
import type { FilterChoice } from "./CapabilityToolbar";
import type { SettleItem } from "./SettleStrip";
import type { SummaryTile } from "./SummaryTiles";
import type { CapabilityPageState, PageSetup } from "./use-capability-page";

export { wordsOf, type CapabilityWords } from "./words";

/** The page as its own parts see it, with what `useExtra` of the page returned. */
export type Page<X> = CapabilityPageState & { extra: X };

export interface CapabilityColumn<X> {
  title: string;
  cell: (row: CapabilityView, page: Page<X>) => ReactNode;
}

export interface DetailTab<X> {
  key: string;
  render: (row: CapabilityView, page: Page<X>) => ReactNode;
  /** False leaves the tab out for this item. */
  show?: (row: CapabilityView, page: Page<X>) => boolean;
  count?: (row: CapabilityView) => number;
}

export interface OwnSelect<X = unknown> {
  key: string;
  label: string;
  /** The first one means "any" and has the key "all". */
  options: (rows: readonly CapabilityView[], page: Page<X>) => FilterChoice[];
  match: (row: CapabilityView, value: string, page: Page<X>) => boolean;
}

export interface OwnSection<X> {
  icon: LucideIcon;
  render: (page: Page<X>) => ReactNode;
  badge?: (page: Page<X>) => SectionBadge;
}

export interface CapabilityConfig<X = undefined> extends PageSetup {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  /** The heading of the list. */
  listTitle: string;
  searchPlaceholder: string;
  /** What the browser preview says, where nothing is installed. */
  desktopHint: string;
  /** Words of the Add & create section. */
  add: AddWords;
  /** Sentences under the create box. */
  examples?: readonly string[];
  /** The owner picks a category and a risk before FRIDAY writes one. */
  pickOnCreate?: boolean;
  /** "Turn on all safe" beside the ticked actions. */
  allSafe?: boolean;

  /** A hook of the page: what it returns is `page.extra` in every part below. */
  useExtra?: (page: CapabilityPageState) => X;
  /** What a line of the run log calls the action it ran, where its own name is a technical one ("on-app-start"). */
  actionWords?: (action: string, page: Page<X>) => string;
  /** Buttons before Refresh. */
  header?: (page: Page<X>) => ReactNode;
  /** Changes or adds tiles; at most seven are drawn in one row. */
  tiles?: (tiles: SummaryTile[], page: Page<X>) => SummaryTile[];
  /** More that waits for the owner, after what the kit found. */
  settle?: (page: Page<X>) => SettleItem[];
  selects?: readonly OwnSelect<X>[];
  /** Under the rows of the list. */
  listEnd?: (page: Page<X>) => ReactNode;
  /** The kind's own Test box: with an item in Details, with null under "Create and test", where it has its own picker. */
  test?: (page: Page<X>, row: CapabilityView | null) => ReactNode;
  /** Columns between the name and State. */
  columns?: readonly CapabilityColumn<X>[];
  /** More buttons in a row, after Test. */
  rowActions?: (row: CapabilityView, page: Page<X>) => ReactNode;
  details?: {
    /** The first tab: what the item does. The default says what it may do, what it needs and how to ask for it. */
    overview?: (row: CapabilityView, page: Page<X>) => ReactNode;
    /** "What it may do" in About, where the kind knows more than its list row says; undefined takes the row's. */
    mayDo?: (row: CapabilityView, page: Page<X>) => readonly string[] | undefined;
    /** The Settings tab of a shipped item (an added one has the fields of its manifest). Undefined hides the tab. */
    settings?: (row: CapabilityView, page: Page<X>) => ReactNode;
    /** More buttons in the header of Details. */
    actions?: (row: CapabilityView, page: Page<X>) => ReactNode;
    /** Tabs of this kind alone; their keys and labels are in the address. */
    tabs?: readonly DetailTab<X>[];
  };
  /** The sections of this kind alone, by their key in the address. */
  sections?: Readonly<Record<string, OwnSection<X>>>;
  /** "Write your own": the kind's form, in the Add & create section. */
  write?: (page: Page<X>) => ReactNode;
  /** The same form with an installed item in it ("Edit actions" in Code). */
  edit?: (request: EditRequest, page: Page<X>, close: () => void) => ReactNode;
}
