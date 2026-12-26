import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { identity, type IdentityRule } from "@/lib/friday/brain/identity";

/** Removes one rule, with the way back in the notice. Asks first: a rule may be long. */
export async function removeRule(rule: IdentityRule): Promise<boolean> {
  const yes = await askConfirm({
    title: "Remove this rule?",
    lines: [rule.text],
    confirmLabel: "Remove",
    destructive: true,
  });
  if (!yes) return false;
  identity.removeRule(rule.id);
  toast.success("Rule removed", {
    action: { label: "Undo", onClick: () => identity.putBack(rule) },
  });
  return true;
}
