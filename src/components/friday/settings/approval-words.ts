import type { ApprovalLevel } from "@/lib/friday/self/autonomy";

/** The approval levels in the owner's words; Strict asks every time. */
export const APPROVAL_WORDS: Record<ApprovalLevel, string> = {
  strict: "Strict",
  balanced: "Balanced",
  trusted: "Trusted",
  full: "Full autonomy",
};

/** What the level means, in two or three words. */
export const APPROVAL_STATE: Record<ApprovalLevel, string> = {
  strict: "asks always",
  balanced: "asks if risky",
  trusted: "asks rarely",
  full: "never asks",
};
