/** The Builder with its canvas and step catalogue is large: it is fetched when its section opens. */
import { Suspense, lazy, type ComponentProps } from "react";
import { LoadingState } from "@/components/friday/ui";

const BuilderPanel = lazy(() =>
  import("./BuilderPanel").then((m) => ({ default: m.BuilderPanel })),
);

export function BuilderLazy(props: ComponentProps<typeof BuilderPanel>) {
  return (
    <Suspense fallback={<LoadingState label="Opening the Builder…" rows={4} />}>
      <BuilderPanel {...props} />
    </Suspense>
  );
}
