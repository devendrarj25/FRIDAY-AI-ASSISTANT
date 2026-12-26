/** The two free texts of Settings that stand in the rule book beside the rules. Settings owns them; these read and write it. */
import { identity } from "@/lib/friday/brain/identity";
import { preferences } from "@/lib/friday/preferences";

export type NoteKey = "instructions" | "personality";

type Note = {
  title: string;
  summary: string;
  placeholder: string;
  read: () => string;
  write: (text: string) => void;
};

export const NOTES: Record<NoteKey, Note> = {
  instructions: {
    title: "Custom instructions",
    summary:
      "The text of Settings, AI Settings. FRIDAY reads it with every answer, after the rules.",
    placeholder: "Anything she should always do or never do, one point per line.",
    read: () => identity.getSnapshot().profile.customInstructions,
    write: (text) => identity.updateProfile({ customInstructions: text }),
  },
  personality: {
    title: "Personality notes",
    summary: "The text of Settings, AI Settings, on how FRIDAY talks. Read with every answer.",
    placeholder: "How she should sound to you.",
    read: () => preferences.getSnapshot().fields["personality"] ?? "",
    write: (text) => preferences.setField("personality", text),
  },
};
export const NOTE_KEYS = Object.keys(NOTES) as NoteKey[];
export const isNoteKey = (value: string | undefined): value is NoteKey =>
  value === "instructions" || value === "personality";
