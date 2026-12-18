import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { HudPanel } from "@/components/friday/ui";
import { cn } from "@/lib/utils";

const EmbeddedContext = createContext(false);

/**
 * Inside a Manage accordion the accordion header already names the block, so the
 * panels it holds drop their own title bar and keep their hint and actions.
 */
export function EmbeddedPanels({ children }: { children: ReactNode }) {
  return <EmbeddedContext.Provider value={true}>{children}</EmbeddedContext.Provider>;
}

/** A HudPanel that sits flat inside a Manage accordion and is a normal panel anywhere else. */
export function ModelPanel({
  keepTitle = false,
  ...props
}: ComponentProps<typeof HudPanel> & {
  /** Several panels share one accordion, so each one keeps its own title. */
  keepTitle?: boolean;
}) {
  const embedded = useContext(EmbeddedContext);
  if (!embedded || keepTitle) return <HudPanel {...props} />;
  const { hint, actions, children, className, bodyClassName } = props;
  return (
    <div className={cn("space-y-3", className, bodyClassName)}>
      {hint || actions ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {hint ? <span className="text-meta text-muted-foreground">{hint}</span> : null}
          {actions}
        </div>
      ) : null}
      {children}
    </div>
  );
}
