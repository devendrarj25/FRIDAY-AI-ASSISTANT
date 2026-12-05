/**
 * @electron/get only uses a proxy when ELECTRON_GET_USE_PROXY is set (https://github.com/electron/get, Proxies).
 * The flag is set exactly when a proxy variable is present. Nothing runs or downloads.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const ensure = require_(path.join(root, "scripts/ensure-electron.cjs"));

describe("ELECTRON_GET_USE_PROXY", () => {
  it.each(["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"])(
    "is set when %s is present",
    (name) => {
      expect(
        ensure.withProxyFlag({ [name]: "http://proxy.local:8080" }).ELECTRON_GET_USE_PROXY,
      ).toBe("true");
    },
  );

  it("stays unset without a proxy and keeps an explicit value", () => {
    expect(ensure.withProxyFlag({}).ELECTRON_GET_USE_PROXY).toBeUndefined();
    expect(
      ensure.withProxyFlag({ HTTPS_PROXY: "http://p:1", ELECTRON_GET_USE_PROXY: "1" })
        .ELECTRON_GET_USE_PROXY,
    ).toBe("1");
  });

  it("reaches the child environment of the installer", () => {
    const saved = process.env["HTTPS_PROXY"];
    const savedFlag = process.env["ELECTRON_GET_USE_PROXY"];
    delete process.env["ELECTRON_GET_USE_PROXY"];
    process.env["HTTPS_PROXY"] = "http://proxy.local:8080";
    try {
      expect(ensure.downloadEnv().ELECTRON_GET_USE_PROXY).toBe("true");
    } finally {
      if (savedFlag !== undefined) process.env["ELECTRON_GET_USE_PROXY"] = savedFlag;
      if (saved === undefined) delete process.env["HTTPS_PROXY"];
      else process.env["HTTPS_PROXY"] = saved;
    }
  });
});
