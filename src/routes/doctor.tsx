import { createFileRoute } from "@tanstack/react-router";
import { DoctorPage } from "@/components/friday/doctor/DoctorPage";
import { DOCTOR_ADDRESS } from "@/lib/friday/doctor-sections";

export const Route = createFileRoute("/doctor")({
  head: () => ({
    meta: [
      { title: "Setup & Doctor — FRIDAY Console" },
      {
        name: "description",
        content:
          "Step-by-step FRIDAY installation guide plus a live doctor that finds real setup problems, explains the cause and applies safe, reversible repairs.",
      },
      { property: "og:title", content: "Setup & Doctor — FRIDAY Console" },
      {
        property: "og:description",
        content: "Install guide, real self-diagnosis and guarded auto-repair for FRIDAY.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  validateSearch: DOCTOR_ADDRESS.parse,
  component: DoctorPage,
});
