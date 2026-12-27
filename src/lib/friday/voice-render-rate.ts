/**
 * How smoothly the voice screen draws, measured only while the owner has the voice debug flag on: commits a second,
 * display frames a second and long tasks. The graphic counts here and Voice diagnostics reads it (voice-doctor.ts); it
 * is a module of its own because the graphic is on the first screen and the voice diagnostics are not.
 */
const VOICE_DEBUG_KEY = "friday.voice.debug";
let frameCount = 0;
let frameWindow = 0;
let frameRate = 0;
let displayFrames = 0;
let displayWindow = 0;
let displayFps = 0;
let longTasks = 0;
let longObserver: { disconnect: () => void } | null = null;

/** True only when the owner set friday.voice.debug to 1. No transcript is stored. */
export function voiceDebugOn(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(VOICE_DEBUG_KEY) === "1";
  } catch {
    return false;
  }
}

/** Counts voice-screen commits. The rate is reported only while the debug flag is on. */
export function noteVoiceFrame(now = Date.now()): number {
  if (!frameWindow) frameWindow = now;
  frameCount += 1;
  const elapsed = now - frameWindow;
  if (elapsed >= 1000) {
    frameRate = Math.round((frameCount * 1000) / elapsed);
    frameCount = 0;
    frameWindow = now;
  }
  return frameRate;
}

export function voiceRenderRate(): number {
  return frameRate;
}

/** Display frames, counted only while the voice debug flag is on. */
export function noteDisplayFrame(now = Date.now()): number {
  if (!voiceDebugOn()) return 0;
  armLongTasks();
  if (!displayWindow) displayWindow = now;
  displayFrames += 1;
  const elapsed = now - displayWindow;
  if (elapsed >= 1000) {
    displayFps = Math.round((displayFrames * 1000) / elapsed);
    displayFrames = 0;
    displayWindow = now;
  }
  return displayFps;
}

export function voiceDisplayFps(): number {
  return displayFps;
}

export function voiceLongTasks(): number {
  return longTasks;
}

function armLongTasks(): void {
  if (longObserver || typeof PerformanceObserver === "undefined") return;
  try {
    const observer = new PerformanceObserver((list) => {
      longTasks += list.getEntries().length;
    });
    observer.observe({ type: "longtask", buffered: true });
    longObserver = observer;
  } catch {
    longObserver = { disconnect() {} };
  }
}

export function resetVoiceRenderRate(): void {
  frameCount = 0;
  frameWindow = 0;
  frameRate = 0;
  displayFrames = 0;
  displayWindow = 0;
  displayFps = 0;
  longTasks = 0;
  longObserver?.disconnect();
  longObserver = null;
}
