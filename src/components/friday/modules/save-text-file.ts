/** Gives the owner a text as a file, through the app's own download. */
export function saveTextFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The download has the address by then; freeing it at once would cancel it in some builds.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
