/**
 * The runtimes the project runner starts (Maven, Gradle, Composer, dotnet-script) install unattended: the newest
 * official archive, its versioned address and the digest the vendor publishes read from the vendor's own source at run
 * time (nothing is pinned), a launcher for the PHP archive, and `dotnet tool install` for the C# script runner.
 * Nothing here downloads: a fetch stand-in answers every source.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const toolchain = require_("../../electron/toolchain.cjs") as {
  toolById: (id: string) => Record<string, any> | null;
  installerCommand?: (file: string, tool: unknown, root: string) => [string, string[]];
  commandFor?: (tool: unknown, action: string) => Promise<[string, string[]] | null>;
};
const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-runtime-"));
  temp.push(dir);
  return dir;
};

const H = (c: string) => c.repeat(64);
/** What the three vendors answer: Gradle's version feed and `.sha256`, Maven's page and `.sha512`, Composer's GitHub release. */
const vendorAnswers: Record<string, unknown> = {
  "https://services.gradle.org/versions/current": { version: "9.9.9" },
  "https://services.gradle.org/distributions/gradle-9.9.9-bin.zip.sha256": H("a"),
  "https://maven.apache.org/download.cgi": "Apache Maven 3.9.99 is the latest release",
  "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.99/apache-maven-3.9.99-bin.zip.sha512":
    "b".repeat(128),
  "https://api.github.com/repos/composer/composer/releases?per_page=30": [
    {
      tag_name: "2.9.9",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "composer.phar",
          state: "uploaded",
          size: 3_000_000,
          digest: `sha256:${H("c")}`,
          browser_download_url:
            "https://github.com/composer/composer/releases/download/2.9.9/composer.phar",
        },
      ],
    },
  ],
};
const vendorFetch = async (url: string) => {
  const body = vendorAnswers[url];
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: body !== undefined,
    status: body === undefined ? 404 : 200,
    url,
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text || "null"),
  };
};
const withPin = (id: string) => {
  const tool = toolchain.toolById(id)!;
  return (toolchain as any).withResolvedPin(tool, {
    root: folder(),
    fetchImpl: vendorFetch,
  }) as Promise<{
    tool: Record<string, any>;
    resolved: Record<string, any>;
  }>;
};

describe("official archives resolved at run time", () => {
  it.each([
    ["Gradle", "services.gradle.org", "9.9.9", "gradle-*/bin/gradle.bat"],
    ["Maven", "repo.maven.apache.org", "3.9.99", "apache-maven-*/bin/mvn.cmd"],
    ["Composer", "github.com", "2.9.9", "composer.bat"],
  ])(
    "%s has no pin in the row and gets its versioned https address, vendor digest and program from its source",
    async (id, host, version, bin) => {
      const row = toolchain.toolById(id)!;
      for (const key of ["installerUrl", "sha256", "needBytes", "installerMirrors"])
        expect(row, `${id} ${key}`).not.toHaveProperty(key);
      expect(row["pinRow"] ?? row["pinSource"]?.id).toBe(id);
      expect(row["archiveBin"]).toBe(bin);
      expect(row["required"]).toBeFalsy();
      const road = await withPin(id);
      expect(road.resolved["version"]).toBe(version);
      const url = new URL(road.tool["installerUrl"]);
      expect(url.protocol).toBe("https:");
      expect(url.hostname).toBe(host);
      expect(url.pathname).toContain(version);
      expect(road.tool["archiveBin"]).toBe(bin);
    },
  );

  it("Gradle and Composer carry the SHA-256 their vendor published; Composer also its size", async () => {
    expect((await withPin("Gradle")).tool["sha256"]).toBe(H("a"));
    const composer = (await withPin("Composer")).tool;
    expect(composer["sha256"]).toBe(H("c"));
    expect(composer["needBytes"]).toBe(3_000_000);
  });

  it("Maven keeps the digest its vendor publishes (SHA-512 from Maven Central), never an unchecked download", async () => {
    const road = await withPin("Maven");
    expect(road.resolved["digestSource"]).not.toBe("none");
    expect(road.resolved["sha256"] || road.resolved["integrity"]).toBeTruthy();
    // archive mirrors serve the same release
    expect(road.tool["installerMirrors"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("archive.apache.org/dist/maven/maven-3/3.9.99/"),
      ]),
    );
  });
});

describe("Composer", () => {
  it("keeps composer.phar beside a launcher that runs it with PHP", () => {
    const root = folder();
    const file = path.join(root, "composer.phar");
    writeFileSync(file, "phar bytes");
    const tool = toolchain.toolById("Composer")!;
    const install = (toolchain as any).installerCommand as (
      f: string,
      t: unknown,
      r: string,
    ) => unknown;
    expect(typeof install).toBe("function");
    const command = install(file, tool, root) as [string, string[]];
    expect(command[1]).toEqual(["-e", "process.exit(0)"]);
    const dest = path.join(root, "runtime", "Composer");
    expect(readFileSync(path.join(dest, "composer.phar"), "utf8")).toBe("phar bytes");
    const bat = readFileSync(path.join(dest, "composer.bat"), "utf8");
    expect(bat).toBe('@echo off\r\nphp "%~dp0composer.phar" %*\r\n');
    expect(existsSync(path.join(dest, "composer.bat"))).toBe(true);
  });
});

describe("dotnet-script", () => {
  it("installs, updates and uninstalls through `dotnet tool`", async () => {
    const tool = toolchain.toolById("dotnet-script")!;
    const command = (toolchain as any).commandFor as (
      t: unknown,
      a: string,
    ) => Promise<[string, string[]]>;
    expect(await command(tool, "install")).toEqual([
      "dotnet",
      ["tool", "install", "--global", "dotnet-script"],
    ]);
    expect(await command(tool, "update")).toEqual([
      "dotnet",
      ["tool", "update", "--global", "dotnet-script"],
    ]);
    expect(await command(tool, "uninstall")).toEqual([
      "dotnet",
      ["tool", "uninstall", "--global", "dotnet-script"],
    ]);
  });

  it("is queued after the .NET SDK and the C# runner is told where to look", () => {
    const catalog = readFileSync(
      path.resolve(__dirname, "../../src/lib/friday/catalog.ts"),
      "utf8",
    );
    expect(catalog).toContain('"dotnet-script": [".NET SDK"]');
    expect(catalog).toContain('Composer: ["PHP"]');
    const manifest = JSON.parse(
      readFileSync(path.resolve(__dirname, "../../config/agent-toolkit.json"), "utf8"),
    );
    const order = manifest.prefetch.map((row: { id: string }) => row.id);
    expect(order.indexOf(".NET SDK")).toBeLessThan(order.indexOf("dotnet-script"));
    expect(order.indexOf("PHP")).toBeLessThan(order.indexOf("Composer"));
    expect(order.indexOf("OpenJDK (Temurin)")).toBeLessThan(order.indexOf("Maven"));
    expect(order.indexOf("OpenJDK (Temurin)")).toBeLessThan(order.indexOf("Gradle"));
  });
});
