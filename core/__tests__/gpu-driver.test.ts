/**
 * electron/gpu-driver.cjs is pure: parsing of WMI driver versions, the floors from config/gpu-driver-floors.json,
 * the one-notice decision, the installer exit-code map and the resume-marker shape. No GPU, no WMI, no clock.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type R = any;
type Fn = (...a: any[]) => any;
const g = require_("../../electron/gpu-driver.cjs") as {
  [
    k in
      | "parseDriverVersion"
      | "vendorOf"
      | "loadFloors"
      | "nvidiaFloor"
      | "cudaForDriver"
      | "detectOem"
      | "decideDriver"
      | "mapInstallerExit"
      | "makeResumeMarker"
      | "isResumeMarker"
  ]: Fn;
};
const floorsFile = require_("../../config/gpu-driver-floors.json") as R;

const nv = (driverVersion: string, extra: R = {}) => ({
  name: "NVIDIA GeForce RTX 4060",
  pnpDeviceId: "PCI\\VEN_10DE&DEV_2882",
  driverProvider: "NVIDIA",
  integrated: false,
  driverVersion,
  ...extra,
});

describe("parseDriverVersion", () => {
  it.each([
    ["32.0.15.8097", "580.97"],
    ["31.0.15.2802", "528.02"],
    ["32.0.15.7602", "576.02"],
    ["31.0.15.5767", "557.67"],
    ["32.0.15.6570", "565.70"],
  ])("NVIDIA %s -> %s", (raw, out) => {
    const p = g.parseDriverVersion(raw, "nvidia");
    expect(p.ok).toBe(true);
    expect(p.version).toBe(out);
  });
  it("Intel and AMD keep the dotted form", () => {
    expect(g.parseDriverVersion("31.0.101.5445", "intel")).toMatchObject({
      version: "31.0.101.5445",
      short: "101.5445",
      ok: true,
    });
    expect(g.parseDriverVersion("31.0.21025.1000", "amd")).toMatchObject({
      version: "31.0.21025.1000",
      ok: true,
    });
  });
  it("reads garbage as not ok", () => {
    for (const raw of ["", "abc", "32", "32.x.1.2", undefined, null])
      expect(g.parseDriverVersion(raw, "nvidia").ok).toBe(false);
  });
});

describe("floors", () => {
  it("come from the config file with a source and a date", () => {
    expect(floorsFile.sourceUrl).toMatch(/^https:\/\/docs\.nvidia\.com\//);
    expect(floorsFile.checkedAt).toBe("2026-12-06");
    const f = g.nvidiaFloor();
    expect(f).toMatchObject({
      floor: "570.65",
      cuda: "12.8",
      target: "580",
      targetCuda: "13.0",
      unusableBelow: "527.41",
    });
  });
  it("maps a driver to its CUDA through cuda-tags", () => {
    expect(g.cudaForDriver("580.97")).toBe("13.0");
    expect(g.cudaForDriver("576.02")).toBe("12.9");
    expect(g.cudaForDriver("570.65")).toBe("12.8");
    expect(g.cudaForDriver("551.61")).toBe("12.4");
    expect(g.cudaForDriver("520.00")).toBe("");
  });
  it("holds no floor number in the module source", async () => {
    const src = (await import("node:fs")).readFileSync(
      new URL("../../electron/gpu-driver.cjs", import.meta.url),
      "utf8",
    );
    expect(src).not.toMatch(/570\.65|576\.02|527\.41/);
  });
});

describe("decideDriver", () => {
  it("NVIDIA with no driver is missing", () => {
    const r = g.decideDriver({ adapters: [nv("", { driverProvider: "Microsoft" })] });
    expect(r).toMatchObject({ state: "missing", action: "notice-vendor-page", vendor: "nvidia" });
    expect(r.line).toContain("https://www.nvidia.com/");
  });
  it("520 is too old for any CUDA", () => {
    const r = g.decideDriver({ adapters: [nv("31.0.15.2000")] });
    expect(r).toMatchObject({
      state: "too-old",
      action: "notice-vendor-page",
      current: "520.00",
      floor: "570.65",
      target: "580",
    });
    expect(r.reason).toContain("527.41");
  });
  it("551 covers 12.4 but sits below the 12.8 floor", () => {
    const r = g.decideDriver({ adapters: [nv("31.0.15.5161")] });
    expect(r).toMatchObject({ state: "too-old", cuda: "12.4", current: "551.61" });
  });
  it.each([
    ["32.0.15.7065", "570.65", "12.8"],
    ["32.0.15.7602", "576.02", "12.9"],
    ["32.0.15.8097", "580.97", "13.0"],
  ])("%s is ok", (raw, cur, cuda) => {
    const r = g.decideDriver({ adapters: [nv(raw)] });
    expect(r).toMatchObject({ state: "ok", action: "none", current: cur, cuda, line: "" });
  });
  it("a newer driver than the target is never touched", () => {
    expect(g.decideDriver({ adapters: [nv("32.0.16.0001")] }).action).toBe("none");
  });
  it("AMD and Intel Arc need only a present graphics driver", () => {
    const amd = g.decideDriver({
      adapters: [
        {
          name: "AMD Radeon RX 7800 XT",
          pnpDeviceId: "PCI\\VEN_1002&DEV_747E",
          driverVersion: "31.0.21025.1000",
          driverProvider: "Advanced Micro Devices, Inc.",
        },
      ],
    });
    expect(amd).toMatchObject({ state: "ok", vendor: "amd", action: "none", floor: "" });
    const arc = g.decideDriver({
      adapters: [
        {
          name: "Intel(R) Arc(TM) A770 Graphics",
          pnpDeviceId: "PCI\\VEN_8086&DEV_56A0",
          driverVersion: "31.0.101.5445",
          driverProvider: "Intel Corporation",
        },
      ],
    });
    expect(arc).toMatchObject({ state: "ok", vendor: "intel", current: "31.0.101.5445" });
  });
  it("an iGPU only is ok", () => {
    const r = g.decideDriver({
      adapters: [
        {
          name: "Intel(R) UHD Graphics",
          pnpDeviceId: "PCI\\VEN_8086&DEV_9A49",
          integrated: true,
          driverVersion: "31.0.101.2127",
          driverProvider: "Intel Corporation",
        },
      ],
    });
    expect(r).toMatchObject({ state: "ok", action: "none", vendor: "intel" });
  });
  it("no GPU runs on the CPU", () => {
    expect(g.decideDriver({ adapters: [] })).toMatchObject({
      state: "ok",
      action: "none",
      adapter: "",
    });
    expect(
      g.decideDriver({
        adapters: [{ name: "Microsoft Basic Display Adapter", driverVersion: "10.0.22621.1" }],
      }).state,
    ).toBe("ok");
    expect(g.decideDriver({}).state).toBe("ok");
  });
  it("hybrid laptop: judges each adapter, picks the dGPU, and protects the OEM driver", () => {
    const igpu = {
      name: "Intel(R) Iris(R) Xe Graphics",
      pnpDeviceId: "PCI\\VEN_8086&DEV_46A6",
      integrated: true,
      driverVersion: "31.0.101.4502",
      driverProvider: "Intel Corporation",
    };
    const r = g.decideDriver({
      adapters: [igpu, nv("31.0.15.2000", { driverProvider: "Dell Inc." })],
      oem: { manufacturer: "Dell Inc.", model: "XPS 15 9520", isLaptop: true },
      admin: false,
      online: false,
    });
    expect(r).toMatchObject({
      state: "too-old",
      vendor: "nvidia",
      oemProtected: true,
      action: "notice-vendor-page",
    });
    expect(r.adapters).toHaveLength(2);
    expect(r.adapters.find((a: R) => a.vendor === "intel").state).toBe("ok");
    expect(r.line).toContain("PC maker");
    expect(r.reason).toMatch(/administrator/);
    expect(r.reason).toMatch(/offline/);
  });
  it("a desktop with a motherboard brand and a vendor driver is not OEM-protected", () => {
    const r = g.decideDriver({
      adapters: [nv("31.0.15.2000")],
      oem: { manufacturer: "ASUSTeK COMPUTER INC.", model: "PRIME B650" },
    });
    expect(r.oemProtected).toBe(false);
  });
  it("an unparseable version is unknown and raises no notice", () => {
    const r = g.decideDriver({ adapters: [nv("garbage")] });
    expect(r).toMatchObject({ state: "unknown", action: "none" });
  });
  it("uses an injected floors table", () => {
    const floors = JSON.parse(JSON.stringify(floorsFile));
    floors.nvidia.requiredCuda = "13.0";
    expect(g.decideDriver({ adapters: [nv("32.0.15.7065")], floors }).state).toBe("too-old");
  });
});

describe("installer exit codes and resume marker", () => {
  it("maps Windows exit codes", () => {
    expect(g.mapInstallerExit(0)).toEqual({ outcome: "ok", ok: true, rebootRequired: false });
    expect(g.mapInstallerExit(1).rebootRequired).toBe(true);
    expect(g.mapInstallerExit(3010).outcome).toBe("reboot-required");
    expect(g.mapInstallerExit(1638)).toMatchObject({ outcome: "newer-present", ok: true });
    expect(g.mapInstallerExit(1603)).toMatchObject({ outcome: "failed", ok: false });
  });
  it("builds a plain marker without reading a clock", () => {
    const m = g.makeResumeMarker({
      vendor: "nvidia",
      from: "520.00",
      target: "580",
      exitCode: 3010,
      at: "2026-01-01T00:00:00Z",
    });
    expect(g.isResumeMarker(m)).toBe(true);
    expect(m).toMatchObject({ step: "driver", exitCode: 3010, at: "2026-01-01T00:00:00Z" });
    expect(g.makeResumeMarker({}).at).toBeNull();
    expect(g.isResumeMarker({})).toBe(false);
  });

  it("a desktop that lists an iGPU beside the card is not OEM-protected when the PC says it is no laptop", () => {
    const igpu = {
      name: "Intel(R) UHD Graphics 730",
      pnpDeviceId: "PCI\\VEN_8086&DEV_4692",
      integrated: true,
      driverVersion: "31.0.101.4502",
    };
    const desktop = (isLaptop?: boolean) =>
      g.decideDriver({
        adapters: [igpu, nv("31.0.15.5161")],
        hybrid: true,
        oem: {
          manufacturer: "Dell Inc.",
          model: "XPS 8960",
          ...(isLaptop === undefined ? {} : { isLaptop }),
        },
      });
    const stated = desktop(false);
    expect(stated.oemProtected).toBe(false);
    expect(stated.line).not.toContain("PC maker");
    expect(stated.line).toContain("newest driver at");
    // a PC that said nothing about a battery: the listed iGPU stands in for the laptop
    expect(desktop().oemProtected).toBe(true);
    expect(desktop(true).oemProtected).toBe(true);
    expect(
      g.detectOem({ oem: { manufacturer: "Dell Inc.", chassis: "desktop" }, hybrid: true })
        .oemProtected,
    ).toBe(false);
  });
  it("a brand is a whole word of the maker text, never a piece of another word", () => {
    const laptop = (manufacturer: string, model = "") =>
      g.detectOem({ oem: { manufacturer, model, isLaptop: true } });
    expect(laptop("Acme Algo Systems", "Spacer 5")).toMatchObject({
      oemProtected: false,
      brand: "",
    });
    expect(laptop("Shell Hpc Corp").oemProtected).toBe(false); // "hp" inside "Shell Hpc"
    expect(laptop("Magnum Slg Ltd").oemProtected).toBe(false);
    expect(laptop("HP", "Pavilion").brand).toBe("hp");
    expect(laptop("Hewlett-Packard").oemProtected).toBe(true);
    expect(laptop("ASUSTeK COMPUTER INC.").brand).toBe("asus");
    expect(laptop("Micro-Star International").oemProtected).toBe(true);
    expect(laptop("Acer", "Nitro 5").brand).toBe("acer");
  });
  it("an NVIDIA version is read only in the two forms Windows prints, never guessed", () => {
    expect(g.parseDriverVersion("32.0.15.8097", "nvidia")).toMatchObject({
      ok: true,
      version: "580.97",
    });
    expect(g.parseDriverVersion("580.97", "nvidia")).toMatchObject({ ok: true, version: "580.97" });
    for (const odd of ["535.104.05", "32.0.15.10030", "32.0.15.97", "5.97"])
      expect(g.parseDriverVersion(odd, "nvidia"), odd).toMatchObject({ ok: false, version: "" });
    // Intel and AMD keep the dotted form
    expect(g.parseDriverVersion("31.0.101.4502", "intel")).toMatchObject({
      ok: true,
      short: "101.4502",
    });
  });
});
