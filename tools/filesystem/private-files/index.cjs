// FRIDAY · tools/filesystem/private-files · Private Files
//
// Locks a file or a whole folder with a password (scrypt and AES-256-GCM, Node's own cryptography), opens it again,
// and makes two-step sign-in codes. The locked copy is read back and compared before anything is said about it; the
// original stays unless the owner asks to bin it and types the password twice. There is no way back from a lost
// password, and every lock says so. Passwords are used and forgotten, never stored, logged or sent. Two-step keys
// live only in the encrypted secrets vault; the code itself is shown to the owner alone.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const V = require("./lib/vault-format.cjs");
const F = require("./lib/folder-pack.cjs");
const totp = require("./lib/totp.cjs");
const { startJob, jobsOf } = require("../../system/windows-repair/lib/long-job.cjs");

const TITLE = "Private Files";
const TOOLKIT_ID = "tools/filesystem/private-files";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const EXT = ".friday";
const MIN_PASSWORD = 8;
const NO_WAY_BACK =
  "Keep the password safe: nobody, FRIDAY included, can open this file without it.";

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const nowOf = (ctx) => (ctx && ctx.deps && ctx.deps.now ? ctx.deps.now() : Date.now());
const rootOf = (input, ctx) => String((ctx && ctx.root) || input.root || "");
const scoped = (input, ctx) => ({ ...ctx, root: rootOf(input, ctx) || undefined });

/** The Windows Recycle Bin (Electron), or null outside the app. */
function trashOf(ctx) {
  if (ctx && ctx.deps && "trash" in ctx.deps) return ctx.deps.trash;
  try {
    const { shell } = require("electron");
    return shell && typeof shell.trashItem === "function" ? (file) => shell.trashItem(file) : null;
  } catch {
    return null;
  }
}

function pathOf(input, ctx, given) {
  const checked = runtime(ctx).resolveRead(scoped(input, ctx), given);
  if (!checked.ok) return checked;
  try {
    return { ok: true, path: checked.path, stat: fs.statSync(checked.path) };
  } catch {
    return { ok: false, error: `“${given}” does not exist.` };
  }
}

function passwordProblem(input, { fresh }) {
  const password = String(input.password || "");
  if (!password) return "Type the password.";
  if (!fresh) return null;
  if ([...password].length < MIN_PASSWORD)
    return `Use at least ${MIN_PASSWORD} characters; a short sentence is easy to remember and hard to guess.`;
  if (new Set(password).size < 4)
    return "That password repeats the same few characters. Pick another.";
  if (input.binOriginal === true && input.passwordAgain !== input.password)
    return "To bin the original, type the same password a second time (passwordAgain), so a typing mistake cannot lock you out.";
  return null;
}

/** Refuses early when the drive cannot hold the copy. */
function roomFor(dir, bytes) {
  try {
    const at = fs.statfsSync(dir);
    const free = Number(at.bavail) * Number(at.bsize);
    if (free < bytes + 16 * 1024 * 1024)
      return `The drive has ${(free / 1e9).toFixed(1)} GB free, which is not enough for the copy.`;
  } catch {
    /* a drive that does not say its free space is tried */
  }
  return null;
}

/** Gives finished work its name; a virus scan may hold the new file or folder for a moment, which is waited out. */
const giveName = (part, target) =>
  require(path.join(ELECTRON, "safe-write.cjs")).renameWithRetryAsync(part, target);

const hiddenPart = (target) =>
  path.join(path.dirname(target), `~${crypto.randomBytes(6).toString("hex")}.part`);

/** Work as a toolkit job, so Stop and Stop everything end it. `work(tick)`: `tick(bytes)` counts and may throw. */
async function asJob(ctx, label, total, work) {
  const jobs = jobsOf(ctx);
  let stopped = false;
  const id = startJob(jobs, ["work", "media"], {
    toolkitId: TOOLKIT_ID,
    label,
    meta: { percent: 0 },
    stop: () => {
      stopped = true;
    },
  });
  let done = 0;
  let percent = 0;
  const tick = (bytes = 0) => {
    if (stopped) throw new Error("Stopped. Nothing was changed.");
    done += bytes;
    const now = total ? Math.min(99, Math.floor((done / total) * 100)) : 0;
    if (now >= percent + 5) {
      percent = now;
      jobs.update(id, { percent });
    }
  };
  try {
    return await work(tick);
  } finally {
    jobs.end(id);
  }
}

async function* counted(source, tick, hash) {
  for await (const part of source) {
    tick(part.length);
    if (hash) hash.update(part);
    yield part;
  }
}

/** Writes a stream into a new file and flushes it to the disk. */
async function save(source, file) {
  const handle = await fs.promises.open(file, "wx");
  try {
    for await (const part of source) await handle.writeFile(part);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const sameFile = (before, file) => {
  const now = fs.statSync(file);
  return now.size === before.size && now.mtimeMs === before.mtimeMs;
};

const markOf = (file) => {
  try {
    return /ZoneId\s*=\s*[34]/i.test(fs.readFileSync(`${file}:Zone.Identifier`, "latin1"));
  } catch {
    return false;
  }
};
/** Windows' download mark, put back on what comes out of a locked file that was itself downloaded. */
function putMark(file) {
  if (process.platform !== "win32") return;
  try {
    fs.writeFileSync(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  } catch {
    /* a drive without streams keeps no mark */
  }
}

/** Locks one file or folder: write aside, read back and compare, then give it its name. */
async function lockIt(input, ctx, kind) {
  const bad = passwordProblem(input, { fresh: true });
  if (bad) return { ok: false, error: bad };
  const source = pathOf(input, ctx, input.path);
  if (!source.ok) return source;
  if (kind === "file" ? !source.stat.isFile() : !source.stat.isDirectory())
    return {
      ok: false,
      error:
        kind === "file"
          ? "That is a folder. encrypt_folder locks a folder."
          : "That is a file. encrypt_file locks a file.",
    };
  if (kind === "file" && source.path.toLowerCase().endsWith(EXT))
    return { ok: false, error: "That file is already locked." };
  const target = runtime(ctx).outputPath(scoped(input, ctx), source.path, {
    out: input.out || `${source.path}${EXT}`,
    overwrite: input.overwrite === true,
  });
  if (!target.ok) return target;
  if (path.extname(target.path).toLowerCase() !== EXT)
    return { ok: false, error: `The locked file's name ends in ${EXT}.` };
  if (kind === "folder" && `${target.path}${path.sep}`.startsWith(`${source.path}${path.sep}`))
    return { ok: false, error: "The locked file cannot be written inside the folder it locks." };
  if (input.binOriginal === true && !trashOf(ctx))
    return {
      ok: false,
      error:
        "Moving the original to the Recycle Bin works in the FRIDAY desktop app only. Nothing was changed.",
    };
  if (input.binOriginal === true) {
    // Taking the original away is a change of its folder, which a read-only folder does not allow.
    const owned = runtime(ctx).resolveWrite(scoped(input, ctx), source.path);
    if (!owned.ok)
      return {
        ok: false,
        error: `The original cannot be moved to the Recycle Bin: ${owned.error} Nothing was changed; lock it without binOriginal.`,
      };
  }
  if (input.probe) return { ok: true, probe: true, would: `lock ${kind}`, out: target.path };

  const packed =
    kind === "folder"
      ? F.list(source.path, { refuse: runtime(ctx).isSensitivePath || (() => false) })
      : null;
  if (packed && !packed.entries.length)
    return { ok: false, error: "That folder is empty.", skipped: packed.skipped };
  const bytes = packed ? packed.bytes : source.stat.size;
  const full = roomFor(path.dirname(target.path), bytes);
  if (full) return { ok: false, error: full };
  const name = path.basename(source.path);
  const part = hiddenPart(target.path);
  const label = `Locking ${name}`;
  try {
    await asJob(ctx, label, bytes * 2, async (tick) => {
      const hash = crypto.createHash("sha256");
      const content = packed ? F.pack(packed.entries) : fs.createReadStream(source.path);
      const meta = {
        name,
        size: bytes,
        mtime: source.stat.mtimeMs,
        ...(packed ? { files: packed.entries.filter((entry) => !entry.dir).length } : {}),
        ...(kind === "file" && markOf(source.path) ? { downloaded: true } : {}),
      };
      await save(
        V.lock({ password: input.password, kind, meta, source: counted(content, tick, hash) }),
        part,
      );
      // The proof: the locked copy is opened with the password and must give back every byte.
      const check = crypto.createHash("sha256");
      const opened = await V.unlock({
        password: input.password,
        source: fs.createReadStream(part),
      });
      for await (const piece of opened.content) {
        tick(piece.length);
        check.update(piece);
      }
      if (!hash.digest().equals(check.digest()))
        throw new Error("The locked copy did not match the original, so it was removed.");
      if (kind === "file" && !sameFile(source.stat, source.path))
        throw new Error(
          "The file changed while it was being locked. Close the program that uses it and try again.",
        );
    });
    if (input.overwrite !== true && fs.existsSync(target.path))
      throw new Error("A file with that name appeared meanwhile. Nothing was replaced.");
    await giveName(part, target.path);
  } catch (error) {
    fs.rmSync(part, { force: true });
    return {
      ok: false,
      ...(error.halted ? { halted: true } : {}),
      error: String(error.message || error),
    };
  }
  const skipped = packed ? packed.skipped : [];
  let original = "kept where it is, still readable";
  let warning = null;
  if (input.binOriginal === true) {
    const listed = (entries) =>
      entries.map((entry) => `${entry.rel}|${entry.size}|${entry.dir || entry.mtime}`).join("\n");
    if (skipped.length)
      warning = `The original was not moved: ${skipped.length} item${skipped.length === 1 ? " is" : "s are"} not in the locked file.`;
    else if (
      packed
        ? listed(F.list(source.path, { refuse: () => false }).entries) !== listed(packed.entries)
        : !sameFile(source.stat, source.path)
    )
      warning = "The original was not moved: it changed while it was being locked.";
    else {
      try {
        await trashOf(ctx)(source.path);
        original = "in the Recycle Bin, readable there until you empty it";
      } catch (error) {
        warning = `The original could not be moved to the Recycle Bin: ${error.message || error}`;
      }
    }
  }
  return {
    ok: true,
    out: target.path,
    bytes: fs.statSync(target.path).size,
    checked: true,
    ...(packed ? { files: packed.entries.filter((entry) => !entry.dir).length, skipped } : {}),
    original,
    ...(warning ? { warning } : {}),
    meaning: `${name} is locked, and the locked copy was opened once to check it.`,
    remember: NO_WAY_BACK,
  };
}

async function unlockIt(input, ctx) {
  const bad = passwordProblem(input, { fresh: false });
  if (bad) return { ok: false, error: bad };
  const source = pathOf(input, ctx, input.path);
  if (!source.ok) return source;
  if (!source.stat.isFile()) return { ok: false, error: "Give one locked file." };
  const rt = runtime(ctx);
  const dir = rt.resolveWrite(scoped(input, ctx), input.to || path.dirname(source.path));
  if (!dir.ok) return dir;
  if (input.probe) return { ok: true, probe: true, would: "open the locked file", to: dir.path };
  const full = roomFor(
    fs.existsSync(dir.path) ? dir.path : path.dirname(dir.path),
    source.stat.size,
  );
  if (full) return { ok: false, error: full };
  let part = null;
  try {
    return await asJob(
      ctx,
      `Opening ${path.basename(source.path)}`,
      source.stat.size,
      async (tick) => {
        const opened = await V.unlock({
          password: input.password,
          source: counted(fs.createReadStream(source.path), tick),
        });
        const { info, meta } = opened;
        let target = null;
        try {
          F.placeOf(dir.path, meta.name);
          target = rt.resolveWrite(scoped(input, ctx), path.join(dir.path, meta.name));
        } catch {
          /* the name inside is not one this PC allows: the locked file's own name is used */
        }
        if (!target)
          target = rt.resolveWrite(
            scoped(input, ctx),
            path.join(dir.path, `${path.basename(source.path, EXT)}-opened`),
          );
        const taken =
          target.ok &&
          fs.existsSync(target.path) &&
          !(info.kind === "file" && input.overwrite === true);
        if (!target.ok || taken) {
          await opened.close();
          return target.ok
            ? {
                ok: false,
                exists: true,
                path: target.path,
                error: `${path.basename(target.path)} is already there. Choose another folder with “to”${info.kind === "file" ? ", or say overwrite" : ""}.`,
              }
            : target;
        }
        fs.mkdirSync(dir.path, { recursive: true });
        part = hiddenPart(target.path);
        const downloaded = meta.downloaded === true || markOf(source.path);
        let counts = null;
        if (info.kind === "folder") {
          fs.mkdirSync(part);
          counts = await F.unpack(opened.content, part);
          if (downloaded)
            for (const entry of F.list(part, { refuse: () => false }).entries)
              if (!entry.dir) putMark(entry.full);
        } else {
          await save(opened.content, part);
          if (Number.isFinite(meta.mtime))
            fs.utimesSync(part, meta.mtime / 1000, meta.mtime / 1000);
          if (downloaded) putMark(part);
        }
        if (fs.existsSync(target.path) && !(info.kind === "file" && input.overwrite === true))
          throw new Error("A file with that name appeared meanwhile. Nothing was replaced.");
        await giveName(part, target.path);
        return {
          ok: true,
          out: target.path,
          kind: info.kind,
          ...(counts || { bytes: fs.statSync(target.path).size }),
          meaning: `${path.basename(target.path)} is open again. The locked file stays where it is.`,
        };
      },
    );
  } catch (error) {
    if (part) fs.rmSync(part, { recursive: true, force: true, maxRetries: 3 });
    return {
      ok: false,
      ...(error.halted ? { halted: true } : {}),
      error: String(error.message || error),
    };
  }
}

/* ------------------------------------------------------------------- codes */

const PREFIX = "otp.";
const slugOf = (name) =>
  String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
const vault = () => require(path.join(ELECTRON, "credentials.cjs"));
const NO_FOLDER = Object.freeze({
  ok: false,
  error: "Choose the FRIDAY folder first; the codes' keys are kept in its encrypted vault.",
});

const ACTIONS = {
  encrypt_file: (input, ctx) => lockIt(input, ctx, "file"),
  encrypt_folder: (input, ctx) => lockIt(input, ctx, "folder"),
  decrypt_file: unlockIt,
  check_encrypted: async (input, ctx) => {
    const source = pathOf(input, ctx, input.path);
    if (!source.ok) return source;
    if (!source.stat.isFile()) return { ok: false, error: "Give one file." };
    const handle = await fs.promises.open(source.path, "r");
    let info;
    try {
      const head = Buffer.alloc(V.HEADER);
      const { bytesRead } = await handle.read(head, 0, V.HEADER, 0);
      info = V.readHeader(head.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
    if (!info)
      return {
        ok: true,
        path: source.path,
        locked: false,
        meaning: "FRIDAY did not lock this file; it opens without a FRIDAY password.",
      };
    return {
      ok: true,
      path: source.path,
      locked: true,
      holds: info.kind,
      lockedAt: new Date(info.madeAt).toISOString(),
      bytes: source.stat.size,
      method: `AES-256-GCM, key by scrypt (2^${info.cost.log2N})`,
      meaning: `A ${info.kind} locked by FRIDAY. Its name and content show only after the password; decrypt_file opens it.`,
    };
  },
  otp_add: async (input, ctx) => {
    const root = rootOf(input, ctx);
    if (!root) return NO_FOLDER;
    const slug = slugOf(input.name);
    if (!slug) return { ok: false, error: "Give the account a name, such as github." };
    const { record, error } = totp.read(input.secret);
    if (error) return { ok: false, error };
    await vault().prime(root);
    if (
      vault()
        .listSecretIds(root)
        .includes(PREFIX + slug) &&
      input.replace !== true
    )
      return {
        ok: false,
        exists: true,
        error: `A code named “${slug}” is already saved. Say replace to overwrite it.`,
      };
    if (input.probe) return { ok: true, probe: true, would: "save a two-step key", name: slug };
    const saved = await vault().setSecret(root, PREFIX + slug, JSON.stringify(record));
    if (!saved.ok) return { ok: false, error: saved.error };
    return {
      ok: true,
      name: slug,
      ...(record.issuer ? { issuer: record.issuer } : {}),
      encrypted: Boolean(saved.encrypted),
      meaning: `The two-step key for ${slug} is in the vault. Keep the site's recovery codes too: this PC now holds one of your two steps.`,
    };
  },
  otp_list: async (input, ctx) => {
    const root = rootOf(input, ctx);
    if (!root) return NO_FOLDER;
    const list = vault()
      .listSecretIds(root)
      .filter((id) => id.startsWith(PREFIX))
      .map((id) => id.slice(PREFIX.length))
      .sort();
    return {
      ok: true,
      count: list.length,
      names: list,
      meaning: list.length
        ? "Remove one with the Secrets Vault: delete otp.<name>."
        : "No two-step key is saved yet. otp_add saves one.",
    };
  },
  otp_code: async (input, ctx) => {
    const root = rootOf(input, ctx);
    if (!root) return NO_FOLDER;
    const slug = slugOf(input.name);
    await vault().prime(root);
    const raw = vault().getSecret(root, PREFIX + slug);
    if (!raw)
      return {
        ok: false,
        error: vault()
          .listSecretIds(root)
          .includes(PREFIX + slug)
          ? "Windows could not open that key on this account."
          : `No two-step key is saved as “${slug}”.`,
      };
    return {
      ok: true,
      sensitive: true,
      name: slug,
      ...totp.code(JSON.parse(raw), nowOf(ctx)),
      note: "If the site refuses it, check that this PC's clock is right.",
    };
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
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
