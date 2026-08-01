// A static file server for the demo page, because ES modules and
// `WebAssembly.compileStreaming` both need a real origin — opening
// demo/index.html from the filesystem will not work.
//
//     npm run demo   →   http://localhost:8787/demo/

import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const projectDirectory = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.PORT ?? 8787);

const CONTENT_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
};

createServer((request, response) => {
    const requested = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    // `normalize` collapses any `..`, and the leading separator is stripped so the
    // join cannot climb out of the project directory.
    const relative = normalize(requested).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
    let path = join(projectDirectory, relative);

    try {
        if (statSync(path).isDirectory()) {
            path = join(path, "index.html");
        }
        statSync(path);
    } catch {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end(`not found: ${requested}\n`);
        return;
    }

    response.writeHead(200, {
        "content-type": CONTENT_TYPES[extname(path)] ?? "application/octet-stream",
        "cache-control": "no-cache",
    });
    createReadStream(path).pipe(response);
}).listen(port, () => {
    console.log(`the demo is at http://localhost:${port}/demo/`);
});
