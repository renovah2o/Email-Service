import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");
const workerFile = path.join(root, "src", "index.js");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf"
};

async function walk(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(fullPath));
    else if (entry.isFile()) files.push(fullPath);
  }
  return files;
}

const assets = {};
for (const file of await walk(publicDir)) {
  const relative = path.relative(publicDir, file).split(path.sep).join("/");
  const extension = path.extname(file).toLowerCase();
  const key = relative === "index.html" ? "/" : "/" + relative;
  const body = await fs.readFile(file, "utf8");
  const cache = key === "/"
    ? "no-store"
    : ["/app.js", "/styles.css"].includes(key)
      ? "no-cache"
      : "public, max-age=86400";
  assets[key] = {
    body,
    contentType: mimeTypes[extension] || "application/octet-stream",
    cache
  };
}

const source = await fs.readFile(workerFile, "utf8");
const startToken = "const INLINE_ASSETS = ";
const endToken = ";\nconst EMAIL_SIGNATURE_IMAGES = ";
const start = source.indexOf(startToken);
const end = source.indexOf(endToken, start);
if (start < 0 || end < 0) {
  throw new Error("No se encontró el bloque INLINE_ASSETS con el delimitador esperado.");
}

const rebuilt = source.slice(0, start) +
  startToken + JSON.stringify(assets) +
  source.slice(end);
await fs.writeFile(workerFile, rebuilt, "utf8");
console.log("INLINE_ASSETS rebuilt from public/:", Object.keys(assets).join(", "));
