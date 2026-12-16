/**
 * Draft-first publishing and the credential the workflows keep away from the repository's own code.
 *
 * scripts/ci-publish-release.sh (FRIDAY Release and FRIDAY Test Build) creates the release as a draft, checks every
 * uploaded asset's SHA-256 against the built file, and only then publishes it; a mismatch deletes the draft.
 * scripts/ci-git.sh gives one git network command the workflow token on its command line only. Both run here
 * against a stand-in `gh` and `git` on PATH, so no network and no GitHub account is needed.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const root = path.resolve(__dirname, "..", "..");
const PUBLISH = path.join(root, "scripts", "ci-publish-release.sh");
const GIT = path.join(root, "scripts", "ci-git.sh");
const tools = ["bash", "jq", "sha256sum", "awk", "base64"].every((c) => hasCommand(c));
const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A fake `gh` that answers the calls the script makes and logs every call. */
function fakeGh(
  dir: string,
  assets: { name: string; digest: string; id: number }[],
  drafts: number[],
) {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(dir, "assets.json"), JSON.stringify(assets));
  fs.writeFileSync(path.join(dir, "drafts"), drafts.map((id) => `${id}\n`).join(""));
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls"
case "$*" in
  "api -X POST repos/owner/repo/releases "*)
    echo 777 >> "${dir}/drafts"
    [ -f "${dir}/create-fails" ] && exit 1
    [ -f "${dir}/create-bad-id" ] && { echo "not json"; exit 0; }
    echo 777; exit 0 ;;
  "api repos/owner/repo/releases/"*"/assets?per_page=100 --jq .[] | select(.name =="*)
    name=$(echo "$*" | awk -F'"' '{print $2}')
    if [ -f "${dir}/partial-$name" ]; then echo 9001; fi; exit 0 ;;
  "api --method POST"*)
    url="\${@: -1}"; name="\${url##*name=}"
    echo "$url" >> "${dir}/upload-urls"
    budget="${dir}/upload-fails-$name"
    if [ -f "$budget" ] && [ "$(cat "$budget")" -gt 0 ]; then echo $(( $(cat "$budget") - 1 )) > "$budget"; touch "${dir}/partial-$name"; exit 1; fi
    rm -f "${dir}/partial-$name"; exit 0 ;;
  "api repos/owner/repo/releases/"*" --jq .html_url") echo "https://github.com/owner/repo/releases/tag/untagged-777"; exit 0 ;;
  "api repos/owner/repo/releases/tags/"*) [ -f "${dir}/no-release" ] || echo 777; exit 0 ;;
  "api repos/owner/repo/releases/"*" --jq .draft") if [ -f "${dir}/public" ]; then echo false; else echo true; fi; exit 0 ;;
  "api repos/owner/repo/releases?per_page=100 --jq"*)
    if [ -f "${dir}/list-lag" ] && [ "$(cat "${dir}/list-lag")" -gt 0 ]; then echo $(( $(cat "${dir}/list-lag") - 1 )) > "${dir}/list-lag"; exit 0; fi
    grep -v '^$' "${dir}/drafts" || true; exit 0 ;;
  "api repos/owner/repo/releases/777/assets?per_page=100 --jq"*)
    if [ -f "${dir}/assets-lag" ] && [ "$(cat "${dir}/assets-lag")" -gt 0 ]; then echo $(( $(cat "${dir}/assets-lag") - 1 )) > "${dir}/assets-lag"; exit 0; fi
    jq -r '.[] | [.name, .digest, (.id | tostring)] | @tsv' "${dir}/assets.json"; exit 0 ;;
  "api -H Accept: application/octet-stream repos/owner/repo/releases/assets/"*) cat "${dir}/served"; exit 0 ;;
  "api -X DELETE repos/owner/repo/releases/"*)
    last="\${@: -1}"; id="\${last##*/}"; grep -vx "$id" "${dir}/drafts" > "${dir}/drafts.next" || true; mv "${dir}/drafts.next" "${dir}/drafts"; exit 0 ;;
  "api -X PATCH"*) [ -f "${dir}/patch-fails" ] && exit 1; exit 0 ;;
esac
echo "unexpected gh $*" >&2; exit 9
`,
    { mode: 0o755 },
  );
  return bin;
}

function setup(drafts: number[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-publish-"));
  temp.push(dir);
  const setupExe = path.join(dir, "FRIDAY-Setup-1.2.3.4.exe");
  const manifest = path.join(dir, "friday-update.json");
  fs.writeFileSync(setupExe, "installer bytes");
  fs.writeFileSync(manifest, '{"version":"1.2.3.4"}');
  fs.writeFileSync(path.join(dir, "notes.md"), "notes");
  const sha = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  return { dir, setupExe, manifest, sha, drafts };
}

function run(
  dir: string,
  bin: string,
  files: string[],
  extra: string[] = [],
  env: Record<string, string> = {},
): { status: number | null; out: string; calls: string } {
  const r = spawnSync(
    "bash",
    [
      PUBLISH,
      "--tag",
      "v1.2.3.4",
      "--target",
      "abc123",
      "--title",
      "FRIDAY v1.2.3.4",
      "--notes-file",
      path.join(dir, "notes.md"),
      ...extra,
      ...files,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env["PATH"]}`,
        GITHUB_REPOSITORY: "owner/repo",
        GH_TOKEN: "t",
        FRIDAY_UPLOAD_BACKOFF: "0 0",
        FRIDAY_LIST_BACKOFF: "0 0 0",
        FRIDAY_VERIFY_BACKOFF: "0 0 0",
        ...env,
      },
    },
  );
  const calls = fs.existsSync(path.join(dir, "calls"))
    ? fs.readFileSync(path.join(dir, "calls"), "utf8")
    : "";
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
}

describe.skipIf(!tools)("draft-first release publishing", () => {
  it("creates a draft, verifies every asset against the built file, then publishes it as latest", () => {
    const s = setup();
    const bin = fakeGh(
      s.dir,
      [
        { name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${s.sha(s.setupExe)}`, id: 1 },
        { name: "friday-update.json", digest: `sha256:${s.sha(s.manifest)}`, id: 2 },
      ],
      [],
    );
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toContain(
      "api -X POST repos/owner/repo/releases --jq .id -f tag_name=v1.2.3.4 -f target_commitish=abc123 -f name=FRIDAY v1.2.3.4 -F body=@",
    );
    expect(r.calls).toContain("-F draft=true -F prerelease=false");
    expect(r.calls).not.toContain("prerelease=true");
    expect(r.calls).toContain(
      "api -X PATCH repos/owner/repo/releases/777 -F draft=false -f make_latest=true",
    );
    expect(r.calls).not.toContain("-X DELETE");
    // The draft is published only after every asset was checked.
    expect(r.calls.indexOf("releases/777/assets")).toBeLessThan(r.calls.indexOf("-X PATCH"));
    expect(r.out).toContain("verified FRIDAY-Setup-1.2.3.4.exe");
  });

  it("hashes a file whose path holds a backslash correctly (a Windows path in Git Bash)", () => {
    // PR Validation on windows-latest: sha256sum printed "\\<hash>" for such a path and every asset looked changed.
    const s = setup();
    const folder = path.join(s.dir, "release\\x64");
    // On Linux this is one folder whose name holds a backslash; on Windows it is the nested path release\\x64.
    fs.mkdirSync(folder, { recursive: true });
    const odd = path.join(folder, "FRIDAY-Setup-1.2.3.4.exe");
    fs.writeFileSync(odd, "installer bytes");
    const bin = fakeGh(
      s.dir,
      [{ name: path.basename(odd), digest: `sha256:${s.sha(odd)}`, id: 1 }],
      [],
    );
    const r = run(s.dir, bin, [odd]);
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toContain("-F draft=false -f make_latest=true");
  });

  it("deletes the draft and publishes nothing when an uploaded asset is not the built file", () => {
    const s = setup();
    const bin = fakeGh(
      s.dir,
      [
        { name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${"0".repeat(64)}`, id: 1 },
        { name: "friday-update.json", digest: `sha256:${s.sha(s.manifest)}`, id: 2 },
      ],
      [],
    );
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("is not the built file");
    expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
    expect(r.calls).not.toContain("-X PATCH");
  });

  it("deletes the draft when an asset is missing from it", () => {
    const s = setup();
    const bin = fakeGh(
      s.dir,
      [{ name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${s.sha(s.setupExe)}`, id: 1 }],
      [],
    );
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("friday-update.json was not uploaded");
    expect(r.calls).not.toContain("-X PATCH");
  });

  it("reads an asset back when the API gives no digest, removes a draft a cancelled run left, and keeps a prerelease off latest", () => {
    const s = setup([555]);
    fs.writeFileSync(path.join(s.dir, "served"), fs.readFileSync(s.setupExe));
    const bin = fakeGh(s.dir, [{ name: "FRIDAY-Setup-1.2.3.4.exe", digest: "", id: 41 }], [555]);
    const r = run(s.dir, bin, [s.setupExe], ["--prerelease"]);
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/555");
    expect(r.calls).toContain(
      "-f tag_name=v1.2.3.4 -f target_commitish=abc123 -f name=FRIDAY v1.2.3.4",
    );
    expect(r.calls).toContain("-F draft=true -F prerelease=true");
    expect(r.calls).toContain("repos/owner/repo/releases/assets/41");
    expect(r.calls).toContain("-F draft=false -f make_latest=false");
  });

  it("deletes the half-filled draft when an upload fails part way through gh release create", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "create-fails"), "");
    const bin = fakeGh(s.dir, [], []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("could not be created or an asset upload failed");
    // the draft gh left behind is found by its tag, checked to still be a draft, then deleted
    expect(r.calls).toContain("api repos/owner/repo/releases/777 --jq .draft");
    expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
    expect(r.calls).not.toContain("-X PATCH");
    expect(fs.readFileSync(path.join(s.dir, "drafts"), "utf8").trim()).toBe("");
  });

  const twoAssets = (s: ReturnType<typeof setup>) => [
    { name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${s.sha(s.setupExe)}`, id: 1 },
    { name: "friday-update.json", digest: `sha256:${s.sha(s.manifest)}`, id: 2 },
  ];

  it("never deletes a release that became public although the publish answer was lost", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "patch-fails"), "");
    fs.writeFileSync(path.join(s.dir, "public"), "");
    const bin = fakeGh(s.dir, twoAssets(s), []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("the verified draft could not be published");
    expect(r.out).toContain("is not a draft (or could not be read): it is left exactly as it is");
    expect(r.calls).toContain("api repos/owner/repo/releases/777 --jq .draft");
    expect(r.calls).not.toContain("-X DELETE");
  });

  it("deletes the draft when the publish failed and the release is still a draft", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "patch-fails"), "");
    const bin = fakeGh(s.dir, twoAssets(s), []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
  });

  it("names every asset that is wrong, not only the first", () => {
    const s = setup();
    const bin = fakeGh(
      s.dir,
      [{ name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${"0".repeat(64)}`, id: 1 }],
      [],
    );
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("FRIDAY-Setup-1.2.3.4.exe on the release");
    expect(r.out).toContain("friday-update.json was not uploaded");
  });

  it("takes the release id from the create answer, so a list that does not show the new draft yet changes nothing", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "list-lag"), "99");
    const bin = fakeGh(s.dir, twoAssets(s), []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("was not found after it was created");
    expect(r.calls).toContain("-X PATCH repos/owner/repo/releases/777 -F draft=false");
    const urls = fs.readFileSync(path.join(s.dir, "upload-urls"), "utf8").trim().split("\n");
    for (const url of urls) expect(url).toContain("/releases/777/assets?name=");
  });

  it("finds a draft a failed create left behind even when the list shows it only on a later read", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "create-fails"), "");
    fs.writeFileSync(path.join(s.dir, "list-lag"), "2");
    const bin = fakeGh(s.dir, [], []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
    expect(fs.readFileSync(path.join(s.dir, "drafts"), "utf8").trim()).toBe("");
  });

  it("stops and cleans up when the create answer carries no release id", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "create-bad-id"), "");
    const bin = fakeGh(s.dir, [], []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("could not be created");
    expect(r.calls).not.toContain("--method POST");
    expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
  });

  it("looks at the asset list again while an uploaded asset is not listed yet, and publishes once it is", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "assets-lag"), "2");
    const bin = fakeGh(s.dir, twoAssets(s), []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status, r.out).toBe(0);
    const listings = r.calls.split("\n").filter((l) => l.includes("--jq .[] | [.name"));
    expect(listings).toHaveLength(3);
    expect(r.calls).toContain("-X PATCH repos/owner/repo/releases/777 -F draft=false");
  });

  it("gives up after the bounded waits when an asset never shows up, and deletes the draft", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, "assets-lag"), "99");
    const bin = fakeGh(s.dir, twoAssets(s), []);
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("was not uploaded");
    expect(r.calls.split("\n").filter((l) => l.includes("--jq .[] | [.name"))).toHaveLength(4);
    expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
    expect(r.calls).not.toContain("-X PATCH");
  });

  it("does not wait for a digest that differs: a wrong file is reported at once", () => {
    const s = setup();
    const bin = fakeGh(
      s.dir,
      [
        { name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${"0".repeat(64)}`, id: 1 },
        { name: "friday-update.json", digest: `sha256:${s.sha(s.manifest)}`, id: 2 },
      ],
      [],
    );
    const r = run(s.dir, bin, [s.setupExe, s.manifest]);
    expect(r.status).toBe(1);
    expect(r.calls.split("\n").filter((l) => l.includes("--jq .[] | [.name"))).toHaveLength(1);
  });

  describe("upload retry and keep-draft", () => {
    const uploads = (calls: string, name: string) =>
      calls
        .split("\n")
        .filter((l) => l.startsWith("api --method POST") && l.endsWith(`?name=${name}`)).length;

    it("creates the draft empty, then uploads every asset on its own, to the draft's id, before any check", () => {
      const s = setup();
      const bin = fakeGh(s.dir, twoAssets(s), []);
      const r = run(s.dir, bin, [s.setupExe, s.manifest]);
      expect(r.status, r.out).toBe(0);
      const create =
        r.calls.split("\n").find((l) => l.startsWith("api -X POST repos/owner/repo/releases ")) ??
        "";
      expect(create).toContain("-F draft=true");
      expect(create).not.toContain(s.setupExe);
      expect(create).not.toContain(s.manifest);
      for (const [file, name] of [
        [s.setupExe, "FRIDAY-Setup-1.2.3.4.exe"],
        [s.manifest, "friday-update.json"],
      ])
        expect(r.calls).toContain(
          `api --method POST -H Content-Type: application/octet-stream --input ${file} https://uploads.github.com/repos/owner/repo/releases/777/assets?name=${name}`,
        );
      expect(r.calls).not.toContain("release upload");
      expect(r.calls.indexOf("--method POST")).toBeLessThan(r.calls.indexOf("--jq .[] | [.name"));
    });

    it("retries a failed upload and still publishes the verified release", () => {
      const s = setup();
      fs.writeFileSync(path.join(s.dir, "upload-fails-FRIDAY-Setup-1.2.3.4.exe"), "1");
      const bin = fakeGh(s.dir, twoAssets(s), []);
      const r = run(s.dir, bin, [s.setupExe, s.manifest]);
      expect(r.status, r.out).toBe(0);
      expect(uploads(r.calls, "FRIDAY-Setup-1.2.3.4.exe")).toBe(2);
      expect(uploads(r.calls, "friday-update.json")).toBe(1);
      expect(r.calls).toContain("-X PATCH repos/owner/repo/releases/777 -F draft=false");
      // The half-uploaded asset the stopped try left is removed before the next try; the draft itself never is.
      expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/assets/9001");
      expect(r.calls).not.toContain("-X DELETE repos/owner/repo/releases/777");
    });

    it("sends every asset to the new draft's id when older drafts share the tag", () => {
      const s = setup([555, 556]);
      const bin = fakeGh(s.dir, twoAssets(s), [555, 556]);
      const r = run(s.dir, bin, [s.setupExe, s.manifest]);
      expect(r.status, r.out).toBe(0);
      expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/555");
      expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/556");
      const urls = fs.readFileSync(path.join(s.dir, "upload-urls"), "utf8").trim().split("\n");
      expect(urls).toHaveLength(2);
      for (const url of urls) expect(url).toContain("/releases/777/assets?name=");
      expect(r.calls).not.toMatch(/releases\/55[56]\/assets/);
      expect(r.calls).toContain("-X PATCH repos/owner/repo/releases/777");
    });

    it("tries an upload three times, then deletes the draft and publishes nothing", () => {
      const s = setup();
      fs.writeFileSync(path.join(s.dir, "upload-fails-friday-update.json"), "9");
      const bin = fakeGh(s.dir, twoAssets(s), []);
      const r = run(s.dir, bin, [s.setupExe, s.manifest]);
      expect(r.status).toBe(1);
      expect(uploads(r.calls, "friday-update.json")).toBe(3);
      expect(r.out).toContain("friday-update.json could not be uploaded after 3 tries");
      expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
      expect(r.calls).not.toContain("-X PATCH");
    });

    it("waits 5 seconds, then 15 seconds, between the three tries", () => {
      const s = setup();
      fs.writeFileSync(path.join(s.dir, "upload-fails-FRIDAY-Setup-1.2.3.4.exe"), "2");
      const bin = fakeGh(s.dir, twoAssets(s), []);
      fs.writeFileSync(
        path.join(bin, "sleep"),
        `#!/usr/bin/env bash\necho "$1" >> "${s.dir}/slept"\n`,
        {
          mode: 0o755,
        },
      );
      const r = run(s.dir, bin, [s.setupExe, s.manifest], [], { FRIDAY_UPLOAD_BACKOFF: "" });
      expect(r.status, r.out).toBe(0);
      expect(fs.readFileSync(path.join(s.dir, "slept"), "utf8").trim().split("\n")).toEqual([
        "5",
        "15",
      ]);
    });

    it("--keep-draft verifies every asset, never publishes or deletes, and prints the draft link", () => {
      const s = setup();
      const bin = fakeGh(s.dir, twoAssets(s), []);
      const out = path.join(s.dir, "github-output");
      const r = run(s.dir, bin, [s.setupExe, s.manifest], ["--prerelease", "--keep-draft"], {
        GITHUB_OUTPUT: out,
      });
      expect(r.status, r.out).toBe(0);
      expect(r.calls).toContain("-F draft=true -F prerelease=true");
      expect(r.calls).toContain("api repos/owner/repo/releases/777 --jq .draft");
      expect(r.calls).not.toContain("-X PATCH");
      expect(r.calls).not.toContain("-X DELETE");
      expect(r.out).toContain("kept as a draft");
      expect(r.out).toContain("https://github.com/owner/repo/releases/tag/untagged-777");
      expect(fs.readFileSync(out, "utf8")).toContain(
        "draft_url=https://github.com/owner/repo/releases/tag/untagged-777",
      );
      expect(r.out).toContain("verified FRIDAY-Setup-1.2.3.4.exe");
    });

    it("--keep-draft stops when the release is no longer a draft, and leaves a public release alone", () => {
      const s = setup();
      const bin = fakeGh(s.dir, twoAssets(s), []);
      fs.writeFileSync(path.join(s.dir, "public"), "");
      const r = run(s.dir, bin, [s.setupExe, s.manifest], ["--prerelease", "--keep-draft"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("is not a draft after the upload");
      expect(r.calls).not.toContain("-X DELETE");
      expect(r.calls).not.toContain("-X PATCH");
    });

    it("--keep-draft still deletes the draft when an asset is not the built file", () => {
      const s = setup();
      const bin = fakeGh(
        s.dir,
        [
          { name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${"0".repeat(64)}`, id: 1 },
          { name: "friday-update.json", digest: `sha256:${s.sha(s.manifest)}`, id: 2 },
        ],
        [],
      );
      const r = run(s.dir, bin, [s.setupExe, s.manifest], ["--keep-draft"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("is not the built file");
      expect(r.calls).toContain("api -X DELETE repos/owner/repo/releases/777");
      expect(r.calls).not.toContain("-X PATCH");
    });
  });

  describe("--verify (the rebuild of a published release, after its assets were replaced)", () => {
    const verify = (s: ReturnType<typeof setup>, bin: string) =>
      spawnSync("bash", [PUBLISH, "--verify", "--tag", "v1.2.3.4", s.setupExe, s.manifest], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env["PATH"]}`,
          GITHUB_REPOSITORY: "owner/repo",
          GH_TOKEN: "t",
          FRIDAY_VERIFY_BACKOFF: "0 0 0",
        },
      });
    const callsOf = (s: ReturnType<typeof setup>) =>
      fs.existsSync(path.join(s.dir, "calls"))
        ? fs.readFileSync(path.join(s.dir, "calls"), "utf8")
        : "";

    it("checks every asset of the published release against the built file and changes nothing", () => {
      const s = setup();
      const bin = fakeGh(s.dir, twoAssets(s), []);
      const r = verify(s, bin);
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      const calls = callsOf(s);
      expect(calls).toContain("api repos/owner/repo/releases/tags/v1.2.3.4");
      expect(calls).toContain("releases/777/assets");
      for (const write of ["release create", "release upload", "-X DELETE", "-X PATCH"])
        expect(calls, write).not.toContain(write);
      expect(r.stdout).toContain("verified the published v1.2.3.4 (2 assets are the built files)");
    });

    it("fails loudly with every asset that disagrees, and never deletes the published release", () => {
      const s = setup();
      const bin = fakeGh(
        s.dir,
        [{ name: "FRIDAY-Setup-1.2.3.4.exe", digest: `sha256:${"0".repeat(64)}`, id: 1 }],
        [],
      );
      const r = verify(s, bin);
      const out = `${r.stdout}${r.stderr}`;
      expect(r.status).toBe(1);
      expect(out).toContain("::error::FRIDAY-Setup-1.2.3.4.exe on the release");
      expect(out).toContain("::error::friday-update.json was not uploaded");
      expect(out).toContain("does not carry the rebuilt files listed above");
      expect(callsOf(s)).not.toContain("-X DELETE");
    });

    it("refuses when there is no published release of that tag", () => {
      const s = setup();
      fs.writeFileSync(path.join(s.dir, "no-release"), "");
      const bin = fakeGh(s.dir, twoAssets(s), []);
      const r = verify(s, bin);
      expect(r.status).toBe(1);
      expect(`${r.stdout}${r.stderr}`).toContain("there is no published release v1.2.3.4");
    });

    it("the rebuild path of FRIDAY Release runs that check after its upload, and fails on it", () => {
      const release = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
      const step = release.slice(release.indexOf("- name: Create GitHub Release"));
      const rebuild = step.slice(0, step.indexOf("          else\n"));
      const upload = rebuild.indexOf("gh release upload '${{ steps.plan.outputs.tag }}' --clobber");
      const check = rebuild.indexOf("bash scripts/ci-publish-release.sh --verify --tag");
      expect(upload).toBeGreaterThan(0);
      expect(check).toBeGreaterThan(upload);
      expect(rebuild).toContain('[ "$verified" = true ] || exit 1');
      expect(rebuild).toContain("immutable releases forbid it");
    });
  });

  it("refuses to start without its arguments or with a missing asset", () => {
    const s = setup();
    const bin = fakeGh(s.dir, [], []);
    expect(run(s.dir, bin, []).status).toBe(1);
    const missing = run(s.dir, bin, [path.join(s.dir, "nope.exe")]);
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("does not exist");
    expect(missing.calls).toBe("");
  });
});

describe.skipIf(!tools)("one git network command with the token, nothing left behind", () => {
  function fakeGit() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-git-"));
    temp.push(dir);
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "git"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${dir}/args"\n`,
      { mode: 0o755 },
    );
    return { dir, bin };
  }

  it("passes the token as a one-command header and runs plain git without one", () => {
    const g = fakeGit();
    const env = {
      ...process.env,
      PATH: `${g.bin}:${process.env["PATH"]}`,
      GITHUB_SERVER_URL: "https://github.com",
    };
    execFileSync("bash", [GIT, "push", "origin", "HEAD:refs/heads/x"], {
      env: { ...env, GH_TOKEN: "secret" },
    });
    const args = fs.readFileSync(path.join(g.dir, "args"), "utf8").trim().split("\n");
    const header = Buffer.from("x-access-token:secret").toString("base64");
    expect(args).toEqual([
      "-c",
      `http.https://github.com/.extraheader=AUTHORIZATION: basic ${header}`,
      "push",
      "origin",
      "HEAD:refs/heads/x",
    ]);
    const plain = Object.fromEntries(
      Object.entries(env).filter(([key]) => key !== "GH_TOKEN" && key !== "GITHUB_TOKEN"),
    );
    execFileSync("bash", [GIT, "fetch", "origin", "main"], { env: plain });
    expect(fs.readFileSync(path.join(g.dir, "args"), "utf8").trim().split("\n")).toEqual([
      "fetch",
      "origin",
      "main",
    ]);
  });
});

describe("the workflows keep the write credential away from the code they build", () => {
  const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
  const jobText = (file: string, job: string) => {
    const src = read(file);
    const at = src.indexOf(`\n  ${job}:\n`);
    const next = src.slice(at + 1).search(/\n {2}[a-z-]+:\n/);
    return src.slice(at, next < 0 ? undefined : at + 1 + next);
  };
  const DROP = "name: Remove the checkout credential before";

  it.each([
    [".github/workflows/release.yml", "prepare", /\n\s+run: npm ci\n/],
    [".github/workflows/release.yml", "publish", /\n\s+run: npm ci\n/],
    [".github/workflows/test-build.yml", "test-build", /name: Node toolchain/],
    [".github/workflows/pr-validation.yml", "static", /\n\s+npm ci && exit 0\n/],
    [".github/workflows/pr-validation.yml", "docs-only", /\n\s+npm ci && exit 0\n/],
  ])(
    "%s %s removes the credential before its code runs and authenticates later git calls itself",
    (file, job, code) => {
      const text = jobText(file, job);
      const drop = text.indexOf(DROP);
      expect(drop, `${file} ${job}`).toBeGreaterThan(-1);
      expect(text.search(code), `${file} ${job}`).toBeGreaterThan(drop);
      const after = text
        .slice(drop)
        .split("\n")
        .filter((line) => !line.trim().startsWith("#"))
        .join("\n");
      expect(after, `${file} ${job}`).not.toMatch(/(^|[^\w/.-])git (fetch|push|ls-remote|pull)\b/);
    },
  );

  it("publishes an official release and a TEST prerelease only through the draft-first script", () => {
    for (const file of [".github/workflows/release.yml", ".github/workflows/test-build.yml"]) {
      const code = read(file)
        .split("\n")
        .filter((line) => !line.trim().startsWith("#"))
        .join("\n");
      expect(code, file).toContain("bash scripts/ci-publish-release.sh");
      expect(code, file).not.toContain("gh release create");
    }
    expect(read(".github/workflows/test-build.yml")).toMatch(
      /ci-publish-release\.sh[\s\S]{0,200}--prerelease/,
    );
  });

  it("does not mistake a draft left by a cancelled run for a published release", () => {
    const release = read(".github/workflows/release.yml");
    expect(release).not.toMatch(/gh release view "\$tag" >\/dev\/null/);
    expect(
      release.match(
        /gh release view "\$tag" --json isDraft --jq '\.isDraft' 2>\/dev\/null\)" = "false"/g,
      ),
    ).toHaveLength(3);
    // A rebuild under immutable releases says what to do instead of failing silently.
    expect(release).toContain("immutable releases forbid it");
  });

  it("never packs the CI helpers into the EXE", () => {
    const builder = read("electron-builder.yml");
    for (const helper of ["ci-delete-branch.sh", "ci-publish-release.sh", "ci-git.sh"]) {
      expect(builder).toContain(`- "!${helper}"`);
    }
  });
});

describe("the official release is whole or not published", () => {
  it("requires latest.yml, the block map, the checksum list and the changelog before and after the upload", () => {
    const release = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
    expect(release).toContain('"release/latest.yml" \\\n            "release/FRIDAY-Setup-');
    expect(release).toMatch(
      /\.exe\.blockmap" \\\n\s+"release\/SHA256SUMS\.txt" \\\n\s+"CHANGELOG\.md"; do/,
    );
    expect(release).toMatch(
      /for required in latest\.yml "FRIDAY-Setup-.*\.exe\.blockmap" SHA256SUMS\.txt CHANGELOG\.md; do/,
    );
  });
});
