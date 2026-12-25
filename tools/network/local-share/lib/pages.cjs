// FRIDAY · tools/network/local-share · lib/pages
//
// The two small pages the phone sees. No outside address, no tracking, no script on the download page; the upload
// page's one script is allowed by its hash. File names are escaped.
"use strict";

const crypto = require("node:crypto");

const escape = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

/** 1536 -> "1.5 KB". */
function size(bytes) {
  const units = ["bytes", "KB", "MB", "GB"];
  let n = Number(bytes) || 0;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${i && n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

const STYLE = `:root{color-scheme:light dark;font-family:system-ui,sans-serif}body{margin:0;padding:1.5rem;max-width:32rem;margin-inline:auto;line-height:1.5}h1{font-size:1.25rem}a.file,label.file,button{display:block;width:100%;box-sizing:border-box;padding:1rem;margin:.75rem 0;border:1px solid;border-radius:.75rem;color:inherit;background:none;font:inherit;text-align:left;text-decoration:none;overflow-wrap:anywhere}small{opacity:.75}progress{width:100%}`;

const page = (title, body, script = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>${STYLE}</style></head><body><h1>${title}</h1>${body}${script ? `<script>${script}</script>` : ""}</body></html>`;

const sendPage = (files, base) =>
  page(
    files.length === 1 ? "A file from your PC" : `${files.length} files from your PC`,
    files
      .map((file, i) =>
        file.doneAt
          ? `<p class="file">${escape(file.name)}<br><small>already downloaded</small></p>`
          : `<a class="file" href="${base}/${i}" download>${escape(file.name)}<br><small>${size(file.size)} · tap to download</small></a>`,
      )
      .join("") +
      "<p><small>Each file can be downloaded once. The link ends by itself.</small></p>",
  );

const UPLOAD_SCRIPT = `
const pick = document.getElementById("pick"), out = document.getElementById("out"), max = Number(document.body.querySelector("main").dataset.max);
function line(text){const p=document.createElement("p");p.textContent=text;out.append(p);return p}
function sendOne(file){return new Promise((done)=>{
  const p=line(file.name+": sending"),bar=document.createElement("progress");bar.max=1;bar.value=0;p.after(bar);
  const end=(text)=>{bar.remove();p.textContent=file.name+": "+text;done()};
  if(file.size>max)return end("too large");
  const x=new XMLHttpRequest();x.open("POST",location.pathname+"/upload");
  x.setRequestHeader("content-type","application/octet-stream");x.setRequestHeader("x-file-name",encodeURIComponent(file.name));
  x.upload.onprogress=(e)=>{if(e.lengthComputable)bar.value=e.loaded/e.total};
  x.onload=()=>{let a={};try{a=JSON.parse(x.responseText)}catch{}end(a.ok?"arrived":a.error||"was not taken")};
  x.onerror=()=>end("the connection ended");x.send(file)})}
pick.addEventListener("change",async()=>{pick.disabled=true;for(const file of [...pick.files])await sendOne(file);pick.value="";pick.disabled=false});
`;

const receivePage = (maxBytes) =>
  page(
    "Send files to your PC",
    `<main data-max="${Number(maxBytes)}"><label class="file" for="pick">Choose files<br><small>up to ${size(maxBytes)} each</small></label><input id="pick" type="file" multiple><div id="out" aria-live="polite"></div></main>`,
    UPLOAD_SCRIPT,
  );

const donePage = () => page("Done", "<p>This link has ended. Ask FRIDAY for a new one.</p>");

/** Nothing loads from anywhere; the upload page may run its own script and answer to its own address only. */
const CSP = `default-src 'none'; style-src 'sha256-${crypto.createHash("sha256").update(STYLE).digest("base64")}'; script-src 'sha256-${crypto.createHash("sha256").update(UPLOAD_SCRIPT).digest("base64")}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

module.exports = { sendPage, receivePage, donePage, size, CSP };
