// Static server for the generated iPad web bundle. Used only by the browser tests.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

// `SIGMA_NOTE_WEB` serves another build, such as the one before a change, to the same tests.
const root = resolve(process.env.SIGMA_NOTE_WEB ?? resolve(import.meta.dirname, "../../Web"));
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };
createServer(async (request, response) => {
  const path = resolve(root, "." + decodeURIComponent(new URL(request.url, "http://localhost").pathname));
  const file = path === root ? resolve(root, "index.html") : path;
  if (!file.startsWith(root + sep)) { response.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body);
  } catch { response.writeHead(404).end(); }
}).listen(Number(process.argv[2] ?? 4188), "127.0.0.1");
