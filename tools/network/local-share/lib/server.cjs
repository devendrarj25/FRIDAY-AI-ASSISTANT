// FRIDAY · tools/network/local-share · lib/server
//
// One short-lived web server for one share. It listens on a single home-network address and a free port, answers only
// under a random 128-bit path, only to devices of the home network and only when asked by its own address (so a web
// page elsewhere cannot reach it through a made-up name). It serves the files it was given and nothing else; a wrong
// path says nothing about what is there, and twenty wrong paths end the share.
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const crypto = require("node:crypto");
const pages = require("./pages.cjs");

const MAX_WRONG = 20;
const LINGER_MS = 3_000;

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** A plain file name for Windows from whatever the phone sent. */
function safeName(raw) {
  let name = "";
  try {
    name = decodeURIComponent(String(raw || ""));
  } catch {
    name = "";
  }
  name = name
    .normalize("NFC")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();
  const ext = path.extname(name).slice(0, 20);
  name = name.slice(0, name.length - path.extname(name).length).slice(0, 140) + ext;
  // The cuts may leave a space at the end, or half of a character.
  name = name.toWellFormed().replace(/[. ]+$/, "");
  if (/^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])(?:\..*)?$/i.test(name)) name = `_${name}`;
  return name || "file";
}

/** `Content-Disposition` for any name: a plain fallback and the exact name (RFC 6266). */
const disposition = (name) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\%]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/**
 * Opens a share. `mode` is send (`files: [{ path, name, size, mtimeMs }]`) or receive (`place(name)` gives the free
 * path for an upload, `maxBytes`, `maxFiles`). Answers `{ url, state, close(reason) }`; `onEnd(reason)` is called once.
 */
async function openShare({
  address,
  mode,
  files = [],
  place,
  maxBytes,
  maxFiles,
  allowPeer,
  onEnd,
  onChange,
  afterSave,
}) {
  const token = crypto.randomBytes(16).toString("base64url");
  const base = `/${token}`;
  const state = { mode, files, received: [], wrong: 0, active: 0, ended: null };
  const partials = new Set();
  let linger = null;
  let host = "";

  const changed = () => {
    if (onChange) onChange(state);
  };
  const server = http.createServer({
    headersTimeout: 15_000,
    requestTimeout: 0,
    keepAliveTimeout: 5_000,
    maxHeaderSize: 16_384,
  });
  server.maxConnections = 12;

  function close(reason) {
    if (state.ended) return;
    state.ended = reason;
    clearTimeout(linger);
    server.close();
    server.closeAllConnections();
    for (const file of partials) fs.rm(file, { force: true, maxRetries: 3 }, () => {});
    if (onEnd) onEnd(reason);
  }
  /** Ends a little later, so the last answer still reaches the phone; a transfer that is running is waited for. */
  const closeSoon = (reason) => {
    clearTimeout(linger);
    linger = setTimeout(() => (state.active ? closeSoon(reason) : close(reason)), LINGER_MS);
    if (linger.unref) linger.unref();
  };

  const reply = (res, status, type, body, extra = {}) => {
    res.writeHead(status, {
      "content-type": type,
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": pages.CSP,
      ...extra,
    });
    res.end(res.req.method === "HEAD" ? undefined : body);
  };
  const html = (res, body, status = 200) => reply(res, status, "text/html; charset=utf-8", body);
  const json = (res, status, body) =>
    reply(
      res,
      status,
      "application/json; charset=utf-8",
      JSON.stringify(body),
      status >= 400 ? { connection: "close" } : {},
    );

  async function sendFile(req, res, file) {
    // One download each. A phone's browser may ask twice in the same moment, so a second request just after counts.
    if (file.doneAt && Date.now() - file.doneAt > LINGER_MS)
      return html(res, pages.donePage(), 410);
    // The very file that was named: the same size and date as when the owner approved it.
    let handle;
    try {
      handle = await fs.promises.open(file.path, "r");
      const now = await handle.stat();
      if (!now.isFile() || now.size !== file.size || now.mtimeMs !== file.mtimeMs)
        throw new Error("changed");
    } catch {
      if (handle) await handle.close();
      file.error = "It changed or went away after it was shared, so it was not sent.";
      changed();
      return html(res, pages.donePage(), 410);
    }
    const headOnly = req.method === "HEAD";
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": file.size,
      "content-disposition": disposition(file.name),
      "accept-ranges": "none",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    if (headOnly || !file.size) await handle.close();
    if (headOnly) return res.end();
    state.active += 1;
    let sent = 0;
    let stream = null;
    res.once("close", () => {
      if (stream) stream.destroy();
      state.active -= 1;
      if (res.writableFinished && sent === file.size) {
        file.doneAt = file.doneAt || Date.now();
        if (files.every((row) => row.doneAt)) closeSoon("finished");
      }
      changed();
    });
    if (!file.size) return res.end();
    stream = handle.createReadStream({ start: 0, end: file.size - 1 });
    stream.on("data", (part) => {
      sent += part.length;
    });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
    return undefined;
  }

  async function takeFile(req, res) {
    const refuse = (status, error) => {
      req.resume();
      json(res, status, { ok: false, error });
    };
    const declared = Number(req.headers["content-length"]);
    if (!/^\d+$/.test(String(req.headers["content-length"] || "")))
      return refuse(411, "the size is missing");
    if (declared > maxBytes) return refuse(413, `larger than ${pages.size(maxBytes)}`);
    if (state.received.length + state.active >= maxFiles)
      return refuse(409, `this link takes ${maxFiles} files`);
    const target = place(safeName(req.headers["x-file-name"]), declared);
    if (!target.ok) return refuse(409, target.error);
    state.active += 1;
    const part = path.join(
      path.dirname(target.path),
      `~${crypto.randomBytes(6).toString("hex")}.part`,
    );
    partials.add(part);
    let got = 0;
    let handle = null;
    try {
      handle = await fs.promises.open(part, "wx");
      for await (const piece of req) {
        got += piece.length;
        if (got > declared) throw new Error("more data than announced");
        await handle.writeFile(piece);
      }
      if (got !== declared || state.ended) throw new Error("the transfer was cut off");
      await handle.sync();
      await handle.close();
      handle = null;
      const final = place(path.basename(target.path), 0);
      if (!final.ok) throw new Error(final.error);
      // link + unlink gives the name only when it is still free; a drive without hard links gets a rename.
      try {
        fs.linkSync(part, final.path);
        fs.rmSync(part);
      } catch (error) {
        if (error.code === "EEXIST" || fs.existsSync(final.path))
          throw new Error("that name was taken meanwhile", { cause: error });
        fs.renameSync(part, final.path);
      }
      if (afterSave) afterSave(final.path);
      state.received.push({ path: final.path, name: path.basename(final.path), size: got });
      json(res, 200, { ok: true });
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      fs.rmSync(part, { force: true, maxRetries: 3 });
      if (!res.headersSent && !res.destroyed)
        json(res, 400, { ok: false, error: String(error.message || error).slice(0, 120) });
    } finally {
      partials.delete(part);
      state.active -= 1;
      changed();
      if (state.received.length >= maxFiles) closeSoon("finished");
    }
    return undefined;
  }

  server.on("request", (req, res) => {
    const peer = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    if (!allowPeer(peer) || String(req.headers.host || "").toLowerCase() !== host)
      return req.socket.destroy();
    const [, given, item, ...rest] = String(req.url || "")
      .split("?")[0]
      .split("/");
    if (!same(given || "", token)) {
      state.wrong += 1;
      if (state.wrong >= MAX_WRONG) close("too many wrong addresses");
      else reply(res, 404, "text/plain; charset=utf-8", "Not found", { connection: "close" });
      return undefined;
    }
    const reading = req.method === "GET" || req.method === "HEAD";
    const run = async () => {
      if (rest.length) return reply(res, 404, "text/plain; charset=utf-8", "Not found");
      if (!item && reading)
        return html(
          res,
          mode === "send" ? pages.sendPage(files, base) : pages.receivePage(maxBytes),
        );
      if (mode === "send" && reading && /^\d{1,3}$/.test(item) && files[Number(item)])
        return sendFile(req, res, files[Number(item)]);
      if (mode === "receive" && item === "upload" && req.method === "POST")
        return takeFile(req, res);
      return reply(res, 404, "text/plain; charset=utf-8", "Not found", { connection: "close" });
    };
    run().catch(() => res.destroy());
    return undefined;
  });
  server.on("clientError", (_error, socket) => socket.destroy());

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    // One address, never 0.0.0.0; `exclusive` so no other process can share the port.
    server.listen({ host: address, port: 0, exclusive: true }, resolve);
  });
  server.on("error", () => close("the server failed"));
  const { port } = server.address();
  host = `${address}:${port}`;
  return { url: `http://${host}${base}`, port, state, close };
}

module.exports = { openShare, safeName, disposition, LINGER_MS, MAX_WRONG };
