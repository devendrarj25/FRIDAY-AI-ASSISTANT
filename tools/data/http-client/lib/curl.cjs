// FRIDAY · tools/data/http-client · lib/curl
//
// Reads a curl command (as copied from a browser's "Copy as cURL", bash or cmd style) into a request object.
// Nothing runs. Credentials in it (Authorization, cookies, API-key headers, -u user:password) are never carried
// over: they are replaced by a note to use a saved secret header instead.

const SECRET_HEADER =
  /^(authorization|proxy-authorization|cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|private-token)$/i;

/** Shell-style words: single and double quotes, backslash escapes, line continuations (\ and ^). */
function words(command) {
  const text = String(command ?? "").replace(/\\\r?\n|\^\r?\n|`\r?\n/g, " ");
  const out = [];
  let word = "";
  let inWord = false;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
      continue;
    }
    if (quote === '"') {
      if (c === "\\" && /["\\$`]/.test(text[i + 1] || "")) word += text[++i];
      else if (c === '"') quote = null;
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
      continue;
    }
    if (c === "$" && text[i + 1] === "'") {
      // Bash ANSI-C quoting: $'...\n...'
      let j = i + 2;
      while (j < text.length && text[j] !== "'") {
        if (text[j] === "\\" && j + 1 < text.length) {
          const e = text[j + 1];
          word += { n: "\n", t: "\t", r: "\r", "'": "'", "\\": "\\" }[e] ?? e;
          j += 2;
        } else word += text[j++];
      }
      i = j;
      inWord = true;
      continue;
    }
    if (c === "\\" && i + 1 < text.length) {
      word += text[++i];
      inWord = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (inWord) out.push(word);
      word = "";
      inWord = false;
      continue;
    }
    word += c;
    inWord = true;
  }
  if (quote) throw new Error("The curl command has an unclosed quote.");
  if (inWord) out.push(word);
  return out;
}

const WITH_VALUE = new Set([
  "-X",
  "--request",
  "-H",
  "--header",
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-ascii",
  "--data-urlencode",
  "--json",
  "-u",
  "--user",
  "--url",
  "-A",
  "--user-agent",
  "-e",
  "--referer",
  "-b",
  "--cookie",
  "-o",
  "--output",
  "-m",
  "--max-time",
  "--connect-timeout",
  "-x",
  "--proxy",
  "-F",
  "--form",
]);

function parseCurl(command) {
  const list = words(command);
  if (!list.length || !/^curl(\.exe)?$/i.test(list[0].split(/[\\/]/).pop()))
    throw new Error('Paste a command that starts with "curl".');
  const request = { method: null, url: null, headers: {}, query: {} };
  const warnings = [];
  const data = [];
  let json = false;
  let get = false;
  for (let i = 1; i < list.length; i++) {
    let flag = list[i];
    let value = null;
    const eq = /^(--[a-z-]+)=(.*)$/s.exec(flag);
    if (eq) {
      flag = eq[1];
      value = eq[2];
    } else if (/^-[A-Za-z]./.test(flag) && WITH_VALUE.has(flag.slice(0, 2))) {
      value = flag.slice(2);
      flag = flag.slice(0, 2);
    } else if (WITH_VALUE.has(flag)) {
      value = list[++i] ?? "";
    }
    switch (flag) {
      case "-X":
      case "--request":
        request.method = String(value).toUpperCase();
        break;
      case "-H":
      case "--header": {
        const at = String(value).indexOf(":");
        if (at <= 0) break;
        const name = value.slice(0, at).trim();
        const headerValue = value.slice(at + 1).trim();
        if (SECRET_HEADER.test(name)) {
          warnings.push(
            `The ${name} header holds a credential and was left out. Save the value in the Secrets Vault and use secretHeader { name: "${name}", secretId }.`,
          );
          break;
        }
        request.headers[name] = headerValue;
        break;
      }
      case "-d":
      case "--data":
      case "--data-raw":
      case "--data-binary":
      case "--data-ascii":
      case "--data-urlencode":
        if (String(value).startsWith("@") && flag !== "--data-raw") {
          warnings.push(
            `Data from the file ${value.slice(1)} was not read; put the body in the request instead.`,
          );
          break;
        }
        data.push(String(value));
        break;
      case "--json":
        json = true;
        data.push(String(value));
        break;
      case "-G":
      case "--get":
        get = true;
        break;
      case "-I":
      case "--head":
        request.method = "HEAD";
        break;
      case "-u":
      case "--user":
        warnings.push(
          "The -u user:password credential was left out. Save it as a secret and use secretHeader (Authorization: Basic ...).",
        );
        break;
      case "-b":
      case "--cookie":
        warnings.push("Cookies were left out: they are credentials.");
        break;
      case "-A":
      case "--user-agent":
        request.headers["User-Agent"] = String(value);
        break;
      case "-e":
      case "--referer":
        request.headers.Referer = String(value);
        break;
      case "--url":
        request.url = String(value);
        break;
      case "-F":
      case "--form":
        warnings.push(
          "Multipart form fields (-F) are not supported; send JSON or a text body instead.",
        );
        break;
      case "-k":
      case "--insecure":
        warnings.push("--insecure was ignored: FRIDAY always checks TLS certificates.");
        break;
      case "-x":
      case "--proxy":
        warnings.push("The proxy option was ignored.");
        break;
      default:
        if (!flag.startsWith("-") && !request.url) request.url = flag;
    }
  }
  if (!request.url) throw new Error("The curl command has no URL.");
  if (!/^https?:\/\//i.test(request.url)) request.url = `http://${request.url}`;
  const url = new URL(request.url);
  const body = data.join("&");
  if (get && body) {
    for (const [k, v] of new URLSearchParams(body)) request.query[k] = v;
  } else if (body) {
    const type = Object.entries(request.headers).find(([k]) => k.toLowerCase() === "content-type");
    if (json || (type && /json/i.test(type[1]))) {
      try {
        request.json = JSON.parse(body);
      } catch {
        request.body = body;
      }
      if (json && !type) request.headers["Content-Type"] = "application/json";
    } else {
      request.body = body;
      if (!type) request.headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
  }
  request.method = request.method || (body && !get ? "POST" : "GET");
  for (const [k, v] of url.searchParams) request.query[k] = v;
  url.search = "";
  request.url = url.toString();
  if (!Object.keys(request.query).length) delete request.query;
  return { request, warnings };
}

module.exports = { parseCurl, words, SECRET_HEADER };
