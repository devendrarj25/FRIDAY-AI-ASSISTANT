/**
 * The lines that say "keep this" and mean his to-do list ("sabzi lana hai yaad rakhna", "do cheezein likh lo …"). Apart
 * from task-commands.ts because the everyday lines of a talk ask it with every turn, the rest of the list's words only
 * when a line is about tasks. Pure.
 */

/** "Sabzi lana hai yaad rakhna": his order to keep it, with or without a day. */
const KEEP =
  /^(.+?)(?:\s+(?:hai|है))?[\s,]+(?:(?:ye|isko|ise|यह|इसे)\s+)?(?:yaad\s+rakhna|याद\s+रखना)$/iu;
const IS_THING = /(?:\s\p{L}*n[aie]|(?:ना|नी|ने))$/iu;
/** "Do cheezein likh lo atta aur chawal". */
const NOTE_THINGS =
  /^(?:(?:ye|yeh|kuch|do|teen|char|paanch|\d+)\s+)+(?:cheez\w*|chiz\w*|saamaan|saman|kaam|items?|things)\s+(?:likh\s+(?:lo|do)|note\s+kar\s+(?:lo|do)|add\s+kar(?:o|\s*do))\s*[:,-]?\s+(.+)$/iu;

/** What "… yaad rakhna" asks to keep when that is something to do, else undefined: a fact goes into her memory. */
export const thingToKeep = (line: string): string | undefined => {
  const kept = KEEP.exec(line)?.[1];
  return kept && IS_THING.test(kept) ? kept : undefined;
};

/** The things of "do cheezein likh lo …", as he said them. */
export const thingsToNote = (line: string): string | undefined => NOTE_THINGS.exec(line)?.[1];

/** Does this line go on his to-do list, and not into the notes of a talk? */
export const keepsTask = (line: string): boolean =>
  NOTE_THINGS.test(line) || thingToKeep(line) !== undefined;
