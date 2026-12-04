/**
 * electron/hf-hub-download.cjs gives the Hugging Face client a 60 s read timeout, and an attempt through a mirror
 * turns Xet off and never carries the Hugging Face token (the token goes to huggingface.co and hf.co only).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const hub = require_("../../electron/hf-hub-download.cjs");

describe("the Hugging Face client environment", () => {
  const token = ["hf", "test", "value"].join("_");

  it("sets a 60 s download timeout unless the owner set one", () => {
    expect(hub.clientEnv({}).HF_HUB_DOWNLOAD_TIMEOUT).toBe("60");
    expect(hub.clientEnv({ HF_HUB_DOWNLOAD_TIMEOUT: "120" }).HF_HUB_DOWNLOAD_TIMEOUT).toBe("120");
  });

  it("keeps Xet and the token on Hugging Face's own endpoint", () => {
    const own = hub.clientEnv({ HF_TOKEN: token, HF_ENDPOINT: "https://huggingface.co" });
    expect(own.HF_TOKEN).toBe(token);
    expect(own.HF_HUB_DISABLE_XET).toBeUndefined();
    expect(hub.clientEnv({ HF_TOKEN: token }).HF_TOKEN).toBe(token);
  });

  it("turns Xet off and drops every token variable on a mirror attempt", () => {
    const env = { HF_TOKEN: token, HUGGING_FACE_HUB_TOKEN: token, HUGGINGFACE_HUB_TOKEN: token };
    const viaMirror = hub.clientEnv(env, "https://hf-mirror.com/");
    expect(viaMirror.HF_ENDPOINT).toBe("https://hf-mirror.com");
    expect(viaMirror.HF_HUB_DISABLE_XET).toBe("1");
    for (const name of Object.keys(env)) expect(viaMirror[name]).toBeUndefined();
    const ownerEndpoint = hub.clientEnv({ ...env, HF_ENDPOINT: "https://hf-mirror.com" });
    expect(ownerEndpoint.HF_HUB_DISABLE_XET).toBe("1");
    expect(ownerEndpoint.HF_TOKEN).toBeUndefined();
    expect(env.HF_TOKEN).toBe(token);
  });

  it("on a mirror also blocks the implicit token and points the token file at a path that does not exist", () => {
    const home = path.join(os.tmpdir(), "friday-hf-home-test");
    const viaMirror = hub.clientEnv({ HF_HOME: home }, "https://hf-mirror.com");
    expect(viaMirror.HF_HUB_DISABLE_IMPLICIT_TOKEN).toBe("1");
    expect(typeof viaMirror.HF_TOKEN_PATH).toBe("string");
    expect(fs.existsSync(viaMirror.HF_TOKEN_PATH)).toBe(false);
    const viaOwnerEndpoint = hub.clientEnv({ HF_HOME: home, HF_ENDPOINT: "https://hf-mirror.com" });
    expect(viaOwnerEndpoint.HF_HUB_DISABLE_IMPLICIT_TOKEN).toBe("1");
    expect(fs.existsSync(viaOwnerEndpoint.HF_TOKEN_PATH)).toBe(false);
    // an owner-set token file path does not survive a mirror attempt either
    const owned = hub.clientEnv(
      { HF_TOKEN_PATH: path.join(home, "token") },
      "https://hf-mirror.com",
    );
    expect(owned.HF_TOKEN_PATH).not.toBe(path.join(home, "token"));
  });

  it("leaves the implicit token and the token file alone on huggingface.co", () => {
    const own = hub.clientEnv({ HF_HOME: "/x" }, "https://huggingface.co");
    expect(own.HF_HUB_DISABLE_IMPLICIT_TOKEN).toBeUndefined();
    expect(own.HF_TOKEN_PATH).toBeUndefined();
    const plain = hub.clientEnv({ HF_HOME: "/x" });
    expect(plain.HF_HUB_DISABLE_IMPLICIT_TOKEN).toBeUndefined();
    expect(plain.HF_TOKEN_PATH).toBeUndefined();
  });

  it("is the environment download() hands the client", () => {
    const source = require_("node:fs").readFileSync(
      require_.resolve("../../electron/hf-hub-download.cjs"),
      "utf8",
    ) as string;
    expect(source).toContain("...clientEnv(env, mirror),");
  });
});
