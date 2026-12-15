import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import "@/lib/friday/fonts";
import "@/styles.css";
import { sendFirstFrame } from "@/lib/friday/desktop";
import { onVisibleFrame } from "@/lib/friday/frame-clock";
import { isUiVisible } from "@/lib/friday/visibility-store";

// Start listening to the window's visibility before anything animates, so no loop begins on a hidden window.
isUiVisible();

window.addEventListener("securitypolicyviolation", (event) => {
  void window.friday?.reportCspViolation?.({
    directive: event.effectiveDirective,
    blocked: event.blockedURI,
    source: event.sourceFile,
  });
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The static splash (index.html) is already in the document. A frame to produce it and one more to present it later,
// the main process learns that the interface is on screen and may replace its own boot window. The shared frame
// clock does not tick while the window is hidden, so the signal never claims a frame nobody could see.
let frames = 0;
const stopFrames = onVisibleFrame(() => {
  frames += 1;
  if (frames < 2) return;
  stopFrames();
  sendFirstFrame();
});

// The static splash (index.html) hands over to the boot screen. If the interface never gets that far the splash
// must not hide a failure screen for ever, so it leaves after a while either way.
window.setTimeout(() => document.getElementById("friday-splash")?.remove(), 15000);
