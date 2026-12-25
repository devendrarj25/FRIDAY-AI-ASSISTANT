// FRIDAY · tools/media/radio · lib/stream
//
// Opens a radio stream and hands over its sound, chunk by chunk. FRIDAY makes the connection herself, so every address
// (the station's, each redirect, each playlist entry) passes the same guard as any toolkit request: never this PC or
// the local network. The player only ever gets sound through a pipe and never opens an address. Reads plain streams
// (MP3, AAC, Ogg) with the ICY song titles taken out, .pls and .m3u lists, and live HLS (.m3u8) as All India Radio uses.

const MAX_REDIRECTS = 5;
const MAX_LIST = 1024 * 1024;
const MAX_SEGMENT = 20 * 1024 * 1024;
const CONNECT_MS = 15000;
/** The longest wait before a live playlist is asked for again, whatever the station writes in it. */
const MAX_TARGET_S = 30;
/** A station that sends nothing for this long is lost. */
const IDLE_MS = 20000;

class StreamError extends Error {}

/** Splits an ICY stream: every `every` bytes of sound a length byte and that many × 16 bytes of text follow. */
function icySplitter(every, onTitle) {
  let sound = every;
  let need = 0;
  let text = [];
  return (chunk) => {
    const out = [];
    let at = 0;
    while (at < chunk.length) {
      if (need > 0) {
        const take = Math.min(need, chunk.length - at);
        text.push(chunk.subarray(at, at + take));
        need -= take;
        at += take;
        if (need === 0) {
          const title = titleOf(Buffer.concat(text));
          if (title !== null) onTitle(title);
          text = [];
          sound = every;
        }
      } else if (sound === 0) {
        need = chunk[at] * 16;
        at += 1;
        if (need === 0) sound = every;
      } else {
        const take = Math.min(sound, chunk.length - at);
        out.push(chunk.subarray(at, at + take));
        sound -= take;
        at += take;
      }
    }
    return out.length === 1 ? out[0] : Buffer.concat(out);
  };
}

/** "StreamTitle='Artist - Song';" → the title, "" when the station clears it, null when the block has none. */
function titleOf(block) {
  let text = block.toString("utf8");
  if (text.includes("\ufffd")) text = block.toString("latin1");
  const m = /StreamTitle='([\s\S]*?)';/.exec(text.replace(/\0+$/, ""));
  if (!m) return null;
  return m[1]
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .trim()
    .slice(0, 200);
}

/** The first web address of a .pls or .m3u list, or "". */
function firstOfList(text, base) {
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/^\s*File\d+\s*=\s*/i, "").trim();
    if (!line || line.startsWith("#") || line.startsWith("[")) continue;
    if (/^(title|length|numberofentries|version)\d*\s*=/i.test(line)) continue;
    try {
      const url = new URL(line, base);
      if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    } catch {
      /* not an address */
    }
  }
  return "";
}

const attributes = (text) =>
  Object.fromEntries(
    [...String(text).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map((m) => [
      m[1],
      m[2].replace(/^"|"$/g, ""),
    ]),
  );

/** An HLS playlist: `{ variants }` for a master list, else `{ sequence, target, ended, init, encrypted, segments }`. */
function parseHls(text, base) {
  const lines = String(text).split(/\r?\n/);
  const variants = [];
  const segments = [];
  let sequence = 0;
  let target = 6;
  let ended = false;
  let encrypted = false;
  let init = "";
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const info = attributes(line.slice(18));
      const next = lines.slice(i + 1).findIndex((l) => l.trim() && !l.trim().startsWith("#"));
      if (next >= 0) {
        variants.push({
          url: new URL(lines[i + 1 + next].trim(), base).href,
          bandwidth: Number(info.BANDWIDTH) || 0,
          video: /avc|hvc|hev|vp0?9|av01/i.test(info.CODECS || "") || Boolean(info.RESOLUTION),
        });
        i += 1 + next;
      }
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const info = attributes(line.slice(13));
      if (info.TYPE === "AUDIO" && info.URI)
        variants.push({ url: new URL(info.URI, base).href, bandwidth: 0, video: false });
    } else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) sequence = Number(line.slice(22)) || 0;
    else if (line.startsWith("#EXT-X-TARGETDURATION:"))
      target = Math.min(MAX_TARGET_S, Math.max(1, Number(line.slice(22)) || 6));
    else if (line.startsWith("#EXT-X-KEY:"))
      encrypted = !/^NONE$/i.test(attributes(line.slice(11)).METHOD || "NONE");
    else if (line.startsWith("#EXT-X-MAP:")) {
      const { URI } = attributes(line.slice(11));
      if (URI) init = new URL(URI, base).href;
    } else if (line === "#EXT-X-ENDLIST") ended = true;
    else if (!line.startsWith("#")) segments.push(new URL(line, base).href);
  }
  return { variants, sequence, target, ended, encrypted, init, segments };
}

/** The stream to listen to in a master list: sound only when offered, the smallest that is still clear. */
function pickVariant(variants) {
  const sound = variants.filter((v) => !v.video);
  const list = (sound.length ? sound : variants).sort((a, b) => a.bandwidth - b.bandwidth);
  return list.find((v) => v.bandwidth === 0 || v.bandwidth >= 48000) || list[list.length - 1];
}

const wait = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * `deps`: `checkUrl(url)` (null when allowed, else why not), `fetch(url, init)`, `userAgent`, `connectMs`, `idleMs`.
 * `open(url, { signal, onTitle })` answers `{ codec, name, chunks }`; `chunks` is an async generator of Buffers that
 * ends when the station ends, and throws a StreamError with a plain reason.
 */
function createStream({
  checkUrl,
  fetch,
  userAgent = "FRIDAY-desktop",
  connectMs = CONNECT_MS,
  idleMs = IDLE_MS,
}) {
  /** One GET with the address checked at every hop. */
  async function request(url, signal, headers = {}) {
    let current = String(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (signal.aborted) throw new StreamError("Stopped.");
      const refused = await checkUrl(current);
      if (refused) throw new StreamError(refused);
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, connectMs);
      let res;
      try {
        res = await fetch(current, {
          method: "GET",
          redirect: "manual",
          headers: { "user-agent": userAgent, accept: "*/*", ...headers },
          signal: controller.signal,
        });
      } catch (error) {
        signal.removeEventListener("abort", stop);
        if (error && error.code === "LOCAL_ONLY")
          throw new StreamError("Privacy mode keeps this PC offline, so the radio cannot play.");
        throw new StreamError(
          signal.aborted ? "Stopped." : `${new URL(current).hostname} did not answer.`,
        );
      } finally {
        clearTimeout(timer);
      }
      const drop = () => {
        controller.abort();
        signal.removeEventListener("abort", stop);
      };
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location"), current).toString();
        drop();
        continue;
      }
      if (res.status < 200 || res.status >= 300 || !res.body) {
        drop();
        throw new StreamError(`The station answered ${res.status}.`);
      }
      return { res, url: current, drop };
    }
    throw new StreamError("The station sends the player in circles.");
  }

  async function* bodyOf({ res, drop }) {
    const reader = res.body.getReader();
    try {
      for (;;) {
        let silent = false;
        const timer = setTimeout(() => {
          silent = true;
          drop();
        }, idleMs);
        let done;
        let value;
        try {
          ({ done, value } = await reader.read());
        } catch (error) {
          if (silent) throw new StreamError("The station went silent.");
          throw error;
        } finally {
          clearTimeout(timer);
        }
        if (done) return;
        if (value && value.length) yield Buffer.from(value.buffer, value.byteOffset, value.length);
      }
    } finally {
      drop();
    }
  }

  async function wholeBody(answer, limit) {
    const parts = [];
    let size = 0;
    for await (const chunk of bodyOf(answer)) {
      size += chunk.length;
      if (size > limit) throw new StreamError("The station sent more than a player can use.");
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  async function* hls(url, first, signal) {
    let list = first;
    let address = url;
    for (let depth = 0; list.variants.length; depth += 1) {
      if (depth > 2) throw new StreamError("The station's playlist could not be read.");
      const got = await request(pickVariant(list.variants).url, signal);
      address = got.url;
      list = parseHls((await wholeBody(got, MAX_LIST)).toString("utf8"), address);
    }
    if (list.encrypted)
      throw new StreamError("This station is encrypted, so it cannot be played here.");
    let next = Math.max(list.sequence, list.sequence + list.segments.length - 3);
    let init = "";
    let quiet = 0;
    while (!signal.aborted) {
      const from = Math.max(next, list.sequence);
      const fresh = list.segments.slice(from - list.sequence);
      if (list.init && list.init !== init) {
        init = list.init;
        yield await wholeBody(await request(init, signal), MAX_SEGMENT);
      }
      for (const [i, segment] of fresh.entries()) {
        if (signal.aborted) return;
        yield await wholeBody(await request(segment, signal), MAX_SEGMENT);
        next = from + i + 1;
      }
      if (list.ended) return;
      quiet = fresh.length ? 0 : quiet + 1;
      if (quiet > 12) throw new StreamError("The station stopped sending.");
      await wait(Math.max(500, (list.target * 1000) / 2), signal);
      if (signal.aborted) return;
      const got = await request(address, signal);
      list = parseHls((await wholeBody(got, MAX_LIST)).toString("utf8"), address);
      // A station that restarted counts from the beginning again.
      if (list.sequence + list.segments.length < next) next = list.sequence;
    }
  }

  async function open(url, { signal, onTitle = () => {} }) {
    let current = url;
    for (let depth = 0; depth < 4; depth += 1) {
      const got = await request(current, signal, { "icy-metadata": "1" });
      const header = (name) => String(got.res.headers.get(name) || "");
      const type = header("content-type").split(";")[0].trim().toLowerCase();
      const looksList =
        /scpls|mpegurl/.test(type) || /\.(m3u8?|pls)$/i.test(new URL(got.url).pathname);
      if (looksList) {
        const text = (await wholeBody(got, MAX_LIST)).toString("utf8");
        if (/#EXT-X-/.test(text))
          return { codec: "HLS", name: "", chunks: hls(got.url, parseHls(text, got.url), signal) };
        current = firstOfList(text, got.url);
        if (!current) throw new StreamError("The station's playlist is empty.");
        continue;
      }
      if (/^(text|application\/json|image)\b/.test(type)) {
        got.drop();
        throw new StreamError("The address is a web page, not a radio stream.");
      }
      const every = Number(header("icy-metaint")) || 0;
      const split = every > 0 ? icySplitter(every, onTitle) : (chunk) => chunk;
      const chunks = (async function* sound() {
        for await (const chunk of bodyOf(got)) {
          const part = split(chunk);
          if (part.length) yield part;
        }
      })();
      return {
        codec: type.replace(/^audio\//, ""),
        name: header("icy-name").slice(0, 120),
        chunks,
      };
    }
    throw new StreamError("The station's playlists only point at each other.");
  }

  return { open };
}

module.exports = {
  createStream,
  StreamError,
  icySplitter,
  titleOf,
  firstOfList,
  parseHls,
  pickVariant,
};
