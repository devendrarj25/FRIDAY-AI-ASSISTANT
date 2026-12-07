import { useCharacterLink } from "@/lib/friday/character/link";

/** Links the brain and the voice to the character overlay window. Mounted lazily by the shell (AppShell.tsx). */
export default function CharacterLinkHost() {
  useCharacterLink();
  return null;
}
