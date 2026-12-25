// FRIDAY · tools/media/media-studio · Media Studio
//
// Screen sources and state, probe and transcribe audio or video; convert, cut frames, capture the screen or camera and make images (each asks).
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Media Studio";

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input, ctx) =>
    lib(name).run({ ...input, ...fixed }, ctx);

/**
 * A kernel-backed action has no body here: the desktop runs it through the kernel's tool.exec, after the gate
 * (and, above safe, with the owner's one-time token), so the kernel's argument policy and backups apply.
 */
const kernel = (tool) => () => ({
  ok: false,
  needsKernel: true,
  kernelTool: tool,
  error: "This action runs in the FRIDAY kernel. Use it from the FRIDAY desktop app.",
});

const ACTIONS = {
  sources: pass("screen-sources"),
  state: pass("screen-state"),
  probe: kernel("media.probe"),
  transcribe: kernel("media.transcribe"),
  convert: kernel("media.convert"),
  frames: kernel("media.frames"),
  transcode: pass("ffmpeg-transcode"),
  screen_capture: pass("screen-capture"),
  camera_capture: pass("camera-capture"),
  camera_clip: pass("camera-clip"),
  // `text` is what the image shows; older callers named it `prompt` (the desktop also adds the chat turn as `prompt`).
  image_generate: ({ text, ...input }) =>
    lib("comfyui-generate").run({ ...input, prompt: text ?? input.prompt }),
};

/** run({ action, ...params }) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
