/**
 * electron/net-fetch.cjs on Node's own stack trusts the root certificates of the operating system as well as Node's
 * bundled ones (a corporate or antivirus root CA that Windows trusts), as Chromium does for the rest of the app. The
 * TLS module is injected: no network, no real certificate store.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const netFetch = require_("../../electron/net-fetch.cjs");

describe("trustOptions", () => {
  it("joins Node's default roots and the system roots, once each", () => {
    const tls = {
      getCACertificates: (kind: string) =>
        kind === "system"
          ? ["SYS-ROOT", "SHARED"]
          : kind === "default"
            ? ["NODE-ROOT", "SHARED"]
            : [],
    };
    expect(netFetch.trustOptions(tls)).toEqual({ ca: ["NODE-ROOT", "SHARED", "SYS-ROOT"] });
  });

  it("adds nothing on a runtime without the system store, or when reading it fails", () => {
    expect(netFetch.trustOptions({})).toEqual({});
    const broken = {
      getCACertificates: (kind: string) => {
        if (kind === "system") throw new Error("store unavailable");
        return ["NODE-ROOT"];
      },
    };
    expect(netFetch.trustOptions(broken)).toEqual({});
  });

  it("adds nothing when the system store holds no root Node lacks", () => {
    const tls = { getCACertificates: () => ["NODE-ROOT"] };
    expect(netFetch.trustOptions(tls)).toEqual({});
  });
});
