// Reads the manifests of a repository (their text, nothing is started) and says how to install, start and test it.
// {"files":{"package.json":"{...}","pnpm-lock.yaml":"","README.md":"...",".env.example":"..."}}
import { pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.files) {
  // A manifest pasted under the request is told by its own shape.
  const text = pasted(given.prompt);
  const name = /^\s*\{[\s\S]*"(?:scripts|dependencies|name)"/.test(text)
    ? "package.json"
    : /^\s*\[(?:project|tool\.poetry|build-system)\]/m.test(text)
      ? "pyproject.toml"
      : /^module\s+\S+/m.test(text)
        ? "go.mod"
        : /^\s*\[package\]/m.test(text)
          ? "Cargo.toml"
          : "";
  if (name) given.files = { [name]: text };
}
const files = given.files && typeof given.files === "object" ? given.files : {};
const names = Object.keys(files);
if (!names.length)
  stop("I need the text of the manifests, like package.json, pyproject.toml or go.mod.");
const base = (name) => name.replace(/\\/g, "/").split("/").pop();
const find = (re) => names.find((name) => re.test(base(name)));
const textOf = (name) => String(files[name] ?? "");
const parts = [];
const warnings = [];
const needs = [];
const add = (language, steps) => parts.push({ language, ...steps });

for (const name of names.filter((one) => base(one) === "package.json")) {
  let pack;
  try {
    pack = JSON.parse(textOf(name));
  } catch {
    warnings.push(`${name} is no valid JSON.`);
    continue;
  }
  const manager =
    /^(npm|pnpm|yarn|bun)@/.exec(pack.packageManager || "")?.[1] ||
    (find(/^pnpm-lock/) && "pnpm") ||
    (find(/^yarn\.lock$/) && "yarn") ||
    (find(/^bun\.lockb?$/) && "bun") ||
    "npm";
  const scripts = pack.scripts || {};
  const run = (wanted) => {
    const hit = wanted.find((one) => scripts[one]);
    if (!hit) return null;
    return hit === "test" || hit === "start" ? `${manager} ${hit}` : `${manager} run ${hit}`;
  };
  const locked = find(/^(?:package-lock|npm-shrinkwrap)\.json$/);
  add(
    pack.devDependencies?.typescript || pack.dependencies?.typescript ? "TypeScript" : "JavaScript",
    {
      file: name,
      install: manager === "npm" ? (locked ? "npm ci" : "npm install") : `${manager} install`,
      start: run(["dev", "start", "serve"]) || (pack.main ? `node ${pack.main}` : null),
      test: /no test specified/.test(scripts.test || "") ? null : run(["test", "test:unit"]),
      build: run(["build"]),
      check: run(["lint", "check", "typecheck"]),
    },
  );
  if (pack.engines?.node) needs.push(`Node.js ${pack.engines.node}`);
  for (const hook of ["preinstall", "install", "postinstall", "prepare"])
    if (scripts[hook])
      warnings.push(
        `${name} runs “${scripts[hook]}” by itself at ${hook}: read it before you install.`,
      );
}
const python = find(/^pyproject\.toml$/);
const requirements = find(/^requirements(?:[-\w]*)\.txt$/);
if (python || requirements) {
  const text = python ? textOf(python) : "";
  const tool = find(/^uv\.lock$/)
    ? "uv"
    : /\[tool\.poetry\]/.test(text) || find(/^poetry\.lock$/)
      ? "poetry"
      : "pip";
  const version =
    /requires-python\s*=\s*["']([^"']+)/.exec(text)?.[1] ||
    /^python\s*=\s*["']([^"']+)/m.exec(text)?.[1];
  if (version) needs.push(`Python ${version}`);
  const script = /\[project\.scripts\]\s*\n\s*([\w-]+)\s*=/.exec(text)?.[1];
  const entry = find(/^(?:manage|main|app)\.py$/);
  const prefix = tool === "pip" ? "" : `${tool} run `;
  const start = script
    ? `${prefix}${script}`
    : entry
      ? `${prefix}python ${entry}${base(entry) === "manage.py" ? " runserver" : ""}`
      : null;
  add("Python", {
    file: python || requirements,
    install: {
      uv: "uv sync",
      poetry: "poetry install",
      pip: `python -m venv .venv, turn it on, then pip install ${requirements ? `-r ${requirements}` : "-e ."}`,
    }[tool],
    start,
    test:
      /pytest/.test(text + (requirements ? textOf(requirements) : "")) ||
      names.some((name) => /(?:^|\/)tests?\//.test(name))
        ? `${prefix}pytest`
        : null,
    build: null,
    check: /\[tool\.ruff/.test(text) ? `${prefix}ruff check` : null,
  });
}
const go = find(/^go\.mod$/);
if (go) {
  const version = /^go\s+(\S+)/m.exec(textOf(go))?.[1];
  if (version) needs.push(`Go ${version}`);
  add("Go", {
    file: go,
    install: "go mod download",
    start: "go run .",
    test: "go test ./...",
    build: "go build ./...",
    check: "go vet ./...",
  });
}
const cargo = find(/^Cargo\.toml$/);
if (cargo)
  add("Rust", {
    file: cargo,
    install: null,
    start: "cargo run",
    test: "cargo test",
    build: "cargo build",
    check: "cargo clippy",
  });
const maven = find(/^pom\.xml$/);
const gradle = find(/^build\.gradle(?:\.kts)?$/);
if (maven)
  add("Java (Maven)", {
    file: maven,
    install: null,
    start: /spring-boot/.test(textOf(maven)) ? "mvn spring-boot:run" : null,
    test: "mvn test",
    build: "mvn package",
    check: null,
  });
if (gradle)
  add("Java or Kotlin (Gradle)", {
    file: gradle,
    install: null,
    start: "gradlew run",
    test: "gradlew test",
    build: "gradlew build",
    check: null,
  });
const dotnet = find(/\.csproj$|\.sln$/);
if (dotnet)
  add(".NET", {
    file: dotnet,
    install: "dotnet restore",
    start: "dotnet run",
    test: "dotnet test",
    build: "dotnet build",
    check: null,
  });
const compose = find(/^(?:docker-)?compose\.ya?ml$/);
if (compose) {
  const services = [...textOf(compose).matchAll(/^ {2}([\w-]+):\s*$/gm)].map((match) => match[1]);
  needs.push(
    `a container engine for ${compose}${services.length ? ` (${services.join(", ")})` : ""}`,
  );
}
const env = find(/^\.env\.(?:example|sample|template)$/);
const keys = env
  ? [...textOf(env).matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((match) => match[1])
  : [];
if (keys.length) needs.push(`a .env made from ${env} with ${keys.join(", ")}`);
if (!parts.length) stop(`None of these is a manifest I know: ${names.join(", ")}.`);
const readme = find(/^readme/i);
const said = readme
  ? [
      ...textOf(readme).matchAll(
        /^\s*\$?\s*((?:npm|pnpm|yarn|bun|npx|pip|uv|poetry|python|go|cargo|make|docker|dotnet|mvn|gradlew?|\.\/gradlew)\s[^\n`]{1,120})/gm,
      ),
    ]
      .map((match) => match[1].trim())
      .slice(0, 12)
  : [];
if (!readme) warnings.push("No README was given.");
say({
  parts,
  needs,
  environment: keys,
  readmeSays: said,
  warnings,
  answer: `${parts
    .map(
      (part) =>
        `${part.language} (${part.file}): ${["install", "start", "test", "build"]
          .filter((key) => part[key])
          .map((key) => `${key} with “${part[key]}”`)
          .join(", ")}${part.test ? "" : "; no tests are set up"}`,
    )
    .join(
      ". ",
    )}.${needs.length ? ` It needs ${needs.join("; ")}.` : ""}${warnings.length ? ` Note: ${warnings.join(" ")}` : ""}`,
});
