/** The older address of the visual builder: it is the Builder section of the Workflows page. */
import { createFileRoute, redirect } from "@tanstack/react-router";
import { WORKFLOWS_ADDRESS } from "@/lib/friday/workflows-sections";

export const Route = createFileRoute("/workflow-visual")({
  beforeLoad: () => {
    throw redirect({ ...WORKFLOWS_ADDRESS.link({ section: "builder" }), replace: true } as never);
  },
});
