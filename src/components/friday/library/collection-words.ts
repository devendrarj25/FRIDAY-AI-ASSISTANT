/** Words the collection parts share. */
import type { CollectionSource, CollectionTarget } from "@/lib/friday/collections";

export const givenTo = (to: CollectionTarget): string =>
  to.kind === "chat" ? "Chat" : `${to.name || to.id} (${to.kind})`;
export const kindWord = (source: CollectionSource): string =>
  ({ library: "Library file", file: "file", folder: "folder", web: "web page" })[source.kind];
