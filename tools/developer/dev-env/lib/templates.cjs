// FRIDAY · tools/developer/dev-env · lib/templates
//
// Small projects that run and pass their own test the moment they are written, with nothing to download first.
// `NAME` is the project's name, `PKG` the same as a Python package.
"use strict";

const GITIGNORE = {
  node: "node_modules/\ndist/\ncoverage/\n*.log\n.env\n",
  python: "__pycache__/\n*.py[cod]\n.venv/\nbuild/\ndist/\n*.egg-info/\n.env\n",
  web: "node_modules/\ndist/\n.env\n",
};

const TEMPLATES = {
  node: {
    about: "A Node.js program with a test",
    run: ["npm start", "npm test"],
    files: {
      "package.json": `{
  "name": "NAME",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node src/index.js",
    "dev": "node --watch src/index.js",
    "test": "node --test"
  }
}
`,
      "src/greet.js": `export function greet(name = "world") {
  return \`Hello, \${name}!\`;
}
`,
      "src/index.js": `import { greet } from "./greet.js";

console.log(greet(process.argv[2]));
`,
      "test/greet.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { greet } from "../src/greet.js";

test("greets by name", () => {
  assert.equal(greet("Asha"), "Hello, Asha!");
});
`,
      ".env.example": "# Copy this file to .env and fill it in. Never commit .env.\nPORT=3000\n",
      ".gitignore": GITIGNORE.node,
    },
  },
  api: {
    about: "A small web API on Node.js, no packages needed",
    run: ["npm start", "npm test"],
    files: {
      "package.json": `{
  "name": "NAME",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node src/index.js",
    "dev": "node --watch src/index.js",
    "test": "node --test"
  }
}
`,
      "src/app.js": `import { createServer } from "node:http";

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export function createApp() {
  return createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    if (req.method === "GET" && pathname === "/health") return send(res, 200, { ok: true });
    if (req.method === "GET" && pathname === "/") return send(res, 200, { name: "NAME" });
    return send(res, 404, { error: "Not found" });
  });
}
`,
      "src/index.js": `import { createApp } from "./app.js";

const port = Number(process.env.PORT) || 3000;
createApp().listen(port, "127.0.0.1", () => {
  console.log(\`NAME is at http://127.0.0.1:\${port}\`);
});
`,
      "test/app.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.js";

test("answers /health and refuses an unknown page", async () => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = \`http://127.0.0.1:\${server.address().port}\`;
  try {
    assert.deepEqual(await (await fetch(\`\${base}/health\`)).json(), { ok: true });
    assert.equal((await fetch(\`\${base}/nothing\`)).status, 404);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
`,
      ".env.example": "# Copy this file to .env and fill it in. Never commit .env.\nPORT=3000\n",
      ".gitignore": GITIGNORE.node,
    },
  },
  python: {
    about: "A Python program with a test",
    run: ["python -m PKG", "python -m unittest"],
    files: {
      "pyproject.toml": `[project]
name = "NAME"
version = "0.1.0"
requires-python = ">=3.10"

[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"

[tool.setuptools]
packages = ["PKG"]
`,
      "PKG/__init__.py": `"""NAME."""


def greet(name: str = "world") -> str:
    return f"Hello, {name}!"
`,
      "PKG/__main__.py": `import sys

from PKG import greet

if __name__ == "__main__":
    print(greet(*sys.argv[1:2]))
`,
      "tests/__init__.py": "",
      "tests/test_greet.py": `import unittest

from PKG import greet


class GreetTest(unittest.TestCase):
    def test_greets_by_name(self):
        self.assertEqual(greet("Asha"), "Hello, Asha!")


if __name__ == "__main__":
    unittest.main()
`,
      ".env.example": "# Copy this file to .env and fill it in. Never commit .env.\n",
      ".gitignore": GITIGNORE.python,
    },
  },
  web: {
    about: "A web page with its own style and script",
    run: ["open index.html in a browser"],
    files: {
      "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>NAME</title>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <main>
      <h1>NAME</h1>
      <p>Pressed <output id="count">0</output> times.</p>
      <button id="press" type="button">Press</button>
    </main>
    <script src="app.js"></script>
  </body>
</html>
`,
      "style.css": `:root {
  color-scheme: light dark;
  font-family: system-ui, sans-serif;
}

body {
  margin: 0;
}

main {
  max-width: 40rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}

button {
  font: inherit;
  padding: 0.5rem 1rem;
}
`,
      "app.js": `const count = document.getElementById("count");

document.getElementById("press").addEventListener("click", () => {
  count.value = Number(count.value) + 1;
});
`,
      ".gitignore": GITIGNORE.web,
    },
  },
};

const readme = (name, template) =>
  `# ${name}\n\n${template.about}.\n\n## Run\n\n${template.run.map((line) => (line.startsWith("open ") ? `- ${line[0].toUpperCase()}${line.slice(1)}.` : `    ${line}`)).join("\n")}\n`;

/** Python's own words, its module names a test run needs, and the folders of the template itself: no package name. */
const TAKEN = new Set(
  (
    "and as assert async await break class continue def del elif else except finally for from global if import in is " +
    "lambda nonlocal not or pass raise return try while with yield " +
    "abc argparse ast asyncio build calendar code codecs collections concurrent contextlib copy csv dataclasses datetime " +
    "decimal difflib dist email enum fnmatch functools glob heapq html http inspect io json keyword linecache locale " +
    "logging math numbers operator os pathlib platform pprint queue random re select selectors shutil signal site socket " +
    "ssl stat string struct subprocess sys tempfile test tests textwrap threading time token tokenize traceback types " +
    "typing unittest urllib warnings weakref xml"
  ).split(" "),
);

/** `{ files: { path: text }, run }` of a new project. */
function build(kind, name) {
  const template = TEMPLATES[kind];
  const plain = name
    .replace(/[^a-z0-9]+/gi, "_")
    .toLowerCase()
    .replace(/^(\d)/, "_$1");
  const pkg = TAKEN.has(plain) ? `${plain}_app` : plain;
  const fill = (text) => text.replaceAll("PKG", pkg).replaceAll("NAME", name.toLowerCase());
  const files = Object.fromEntries(
    Object.entries(template.files).map(([file, text]) => [fill(file), fill(text)]),
  );
  files["README.md"] = readme(name, { ...template, run: template.run.map(fill) });
  return { files, run: template.run.map(fill) };
}

module.exports = { TEMPLATES, build };
