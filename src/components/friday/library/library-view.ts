/** What the Files list of the Library shows: its filters, its order, the numbers of its tiles. Pure. */
import type { LibraryRecord, LibraryType } from "@/lib/friday/library-engine";
import type { LibraryStatus } from "@/lib/friday/library-sections";

export const LIBRARY_TYPES: readonly { key: LibraryType | "all"; label: string }[] = [
  { key: "all", label: "All types" },
  { key: "doc", label: "Documents" },
  { key: "sheet", label: "Sheets" },
  { key: "image", label: "Images" },
  { key: "audio", label: "Audio" },
  { key: "video", label: "Video" },
  { key: "zip", label: "Archives" },
  { key: "other", label: "Other" },
];
export const LIBRARY_SORTS = [
  { key: "newest", label: "Newest" },
  { key: "name", label: "Name" },
  { key: "size", label: "Size" },
] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number]["key"];
export type LibraryFilters = {
  text: string;
  type: LibraryType | "all";
  status: LibraryStatus;
  sort: LibrarySort;
};
export const NO_FILTERS: LibraryFilters = { text: "", type: "all", status: "all", sort: "newest" };

/** Its words should have been read and were not. A picture, a sound or a film has none to read. */
export const needsAttention = (item: LibraryRecord): boolean =>
  Boolean(item.error) && !["image", "audio", "video"].includes(item.type);
export const isTaught = (item: LibraryRecord): boolean => item.memoryIds.length > 0;

const HAS: Record<LibraryStatus, (item: LibraryRecord) => boolean> = {
  all: () => true,
  auto: (item) => item.pinnedForAuto,
  taught: isTaught,
  attention: needsAttention,
};
export const statusCount = (items: readonly LibraryRecord[], status: LibraryStatus): number =>
  items.filter(HAS[status]).length;

export function shownFiles(
  items: readonly LibraryRecord[],
  { text, type, status, sort }: LibraryFilters,
): LibraryRecord[] {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items
    .filter((item) => {
      if (type !== "all" && item.type !== type) return false;
      if (!HAS[status](item)) return false;
      const own = `${item.name} ${item.source} ${item.origin} ${item.id}`.toLowerCase();
      return words.every((word) => own.includes(word));
    })
    .sort((a, b) =>
      sort === "name"
        ? a.name.localeCompare(b.name)
        : sort === "size"
          ? b.size - a.size
          : b.updatedAt - a.updatedAt,
    );
}

/** Where a file came from, in words. */
export const originLabel = (item: LibraryRecord): string =>
  ({ uploaded: "added by you", generated: "made by FRIDAY", modified: "changed copy" })[
    item.origin
  ];
export const typeLabel = (type: LibraryType): string =>
  ({
    doc: "document",
    sheet: "sheet",
    image: "image",
    audio: "audio",
    video: "video",
    zip: "archive",
    other: "other",
  })[type];
