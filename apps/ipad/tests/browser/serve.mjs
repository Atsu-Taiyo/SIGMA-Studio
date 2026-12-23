// Static server for the generated iPad web bundle. Used only by the browser tests.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { web as root } from "./own-build.mjs";

// A test which does not wait for what it needs falls on the slow page every time, and not only now and then in CI.
const late = process.argv[3] === "slow" && fileURLToPath(new URL("./late.js", import.meta.url));
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };
createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  if (pathname === "/__build") { response.end(root); return; }
  const path = resolve(root, "." + decodeURIComponent(pathname));
  const file = path === root ? resolve(root, "index.html") : path;
  if (!file.startsWith(root + sep)) { response.writeHead(403).end(); return; }
  try {
    let body = await readFile(late && pathname === "/late.js" ? late : file);
    if (late && pathname === "/") body = String(body).replace("<title>", '<script src="late.js"></script><title>');
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body);
  } catch { response.writeHead(404).end(); }
}).listen(Number(process.argv[2]), "127.0.0.1");
