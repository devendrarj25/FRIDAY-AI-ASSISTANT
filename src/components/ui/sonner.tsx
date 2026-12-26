import { useSyncExternalStore } from "react";
import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const readMode = (): "light" | "dark" =>
  typeof document !== "undefined" && document.documentElement.classList.contains("theme-daylight")
    ? "light"
    : "dark";

const subscribeMode = (onChange: () => void) => {
  const watcher = new MutationObserver(onChange);
  watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => watcher.disconnect();
};

/** The library's own light or dark defaults follow the app's colour mode (the `theme-daylight` class on the page). */
const useColorMode = () => useSyncExternalStore(subscribeMode, readMode, () => "dark" as const);

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useColorMode();
  return (
    <Sonner
      theme={theme}
      className="toaster group"
      // Corner popups must always go away on their own, and must always be
      // dismissable by hand. Anything that still needs attention afterwards
      // lives in the notification centre (see lib/friday/toast-bridge.ts).
      duration={6000}
      closeButton
      visibleToasts={2}
      style={
        {
          // Inline so they beat the library's own light/dark colour sets.
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          // An open dialog switches the pointer off for the page behind it; Undo and Retry in a notice must still work.
          toast:
            "group toast pointer-events-auto group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          title: "group-[.toast]:text-foreground group-[.toast]:font-semibold",
          // The second line is the reason, so it reads like body text; its colour is set in src/styles.css (:root-prefixed).
          description: "group-[.toast]:text-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
