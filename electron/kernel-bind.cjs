/**
 * The one kernel port. Readiness, the desktop, and the health probe all use it.
 *
 * A normal launch stays on 8765 unless that port belongs to something else.
 * Readiness always receives a free port. A busy FRIDAY is left alone.
 */
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

const DEFAULT_KERNEL_PORT = 8765;
// The portable EXE has its own default, so it can run beside an installed FRIDAY (which keeps 8765).
const PORTABLE_KERNEL_PORT = 8766;

function initialPort(env = process.env) {
  const raw = String((env && env.FRIDAY_KERNEL_PORT) || "").trim();
  const port = Number(raw);
  if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  return String((env && env.PORTABLE_EXECUTABLE_FILE) || "").trim()
    ? PORTABLE_KERNEL_PORT
    : DEFAULT_KERNEL_PORT;
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function redact(text) {
  return String(text || "")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bghp_[A-Za-z0-9_]+\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, "[redacted]")
    .replace(/api[_-]?key\s*[:=]\s*\S+/gi, "api_key=[redacted]");
}

function classifyKernelExit({ code, text } = {}) {
  const lines = redact(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-40);
  const body = lines.join("\n").toLowerCase();
  let kind = "crash";
  if (/eaddrinuse|address already in use|port is in use|10048/.test(body)) kind = "port in use";
  else if (/database is locked|sqlite_busy|database locked/.test(body)) kind = "database locked";
  else if (/modulenotfounderror|importerror|no module named/.test(body))
    kind = "python import error";
  else if (/eacces|eperm|permission denied|access is denied/.test(body)) kind = "permission";
  else if (code === 0) kind = "exit";
  const detail = lines.slice(-3).join(" ").slice(0, 240) || `exit ${code ?? "none"}`;
  return { class: kind, detail, lines };
}

/**
 * The kernel's own stdout and stderr, kept under <FRIDAY folder>/logs so a kernel that never listens can be read back
 * (the readiness run prints no kernel text on the app's console, and a hosted runner has no other view of it). One
 * file per kernel start: each spawn writes a header line and starts the file again; the file is capped.
 */
const KERNEL_OUTPUT_FILE = "kernel-output.log";
const KERNEL_OUTPUT_MAX_BYTES = 256 * 1024;

function kernelOutputFile(root) {
  return root ? path.join(String(root), "logs", KERNEL_OUTPUT_FILE) : "";
}

/** Starts the log of one kernel start with a header (interpreter, entry, pid, port). Never throws. */
function startKernelOutput(root, header, io = fs) {
  const file = kernelOutputFile(root);
  if (!file) return "";
  try {
    io.mkdirSync(path.dirname(file), { recursive: true });
    io.writeFileSync(file, `${redact(String(header || ""))}\n`);
  } catch {
    return "";
  }
  return file;
}

/** Adds kernel text (or a launcher note) to the log; past the cap the oldest half is dropped. Never throws. */
function appendKernelOutput(root, text, io = fs) {
  const file = kernelOutputFile(root);
  if (!file || !text) return;
  try {
    io.appendFileSync(file, redact(String(text)));
    if (io.statSync(file).size > KERNEL_OUTPUT_MAX_BYTES) {
      const kept = io.readFileSync(file, "utf8").slice(-Math.floor(KERNEL_OUTPUT_MAX_BYTES / 2));
      io.writeFileSync(file, kept);
    }
  } catch {
    /* a log that cannot be written never stops the kernel */
  }
}

/** The last `count` non-empty lines of the kernel log; "" lines dropped, [] when there is none. Never throws. */
function tailKernelOutput(root, count = 60, io = fs) {
  const file = kernelOutputFile(root);
  if (!file) return [];
  try {
    return io
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "")
      .slice(-count);
  } catch {
    return [];
  }
}

function probeFriday(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const request = http.get(
      { host: "127.0.0.1", port, path: "/health", timeout: timeoutMs },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve(/"ok"\s*:\s*true|friday/i.test(text));
        });
      },
    );
    request.on("error", () => resolve(false));
    request.on("timeout", () => {
      request.destroy();
      resolve(false);
    });
  });
}

module.exports = {
  DEFAULT_KERNEL_PORT,
  PORTABLE_KERNEL_PORT,
  initialPort,
  pickFreePort,
  classifyKernelExit,
  KERNEL_OUTPUT_FILE,
  KERNEL_OUTPUT_MAX_BYTES,
  kernelOutputFile,
  startKernelOutput,
  appendKernelOutput,
  tailKernelOutput,
  probeFriday,
  redact,
};
