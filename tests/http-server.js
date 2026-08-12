// The server `tests/http.test.js` fetches from, running in its own thread.
//
// It has to be its own thread, and the reason is worth stating because it is not
// obvious and it deadlocks silently otherwise. The test thread does two things that
// stop its event loop dead:
//
//   * `runLocalNushell` uses `execFileSync`, which blocks until `nu` exits — and `nu`
//     is waiting for this server to answer.
//   * the WebAssembly engine's HTTP round trip blocks in `Atomics.wait` while a helper
//     thread does the fetch — and that fetch is also waiting for this server.
//
// A server sharing that event loop can never answer either of them. Both sides wait
// forever, and what it looks like from outside is a test run that simply never ends.
//
// Nothing here varies with the request — no clock, no counter, no echo of a header —
// because the two engines send slightly different requests (a browser will not let a
// caller set `user-agent`, for one), and a reply that depended on that would be
// comparing the hosts rather than comparing Nushell.

import { createServer } from "node:http";
import { parentPort } from "node:worker_threads";

const server = createServer((request, response) => {
    const path = request.url;

    if (path === "/releases.json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
            JSON.stringify([
                { tag_name: "0.114.1", published_at: "2026-01-14T00:00:00Z", draft: false },
                { tag_name: "0.114.0", published_at: "2026-01-07T00:00:00Z", draft: false },
                { tag_name: "0.113.0", published_at: "2025-12-03T00:00:00Z", draft: true },
            ]),
        );
        return;
    }

    if (path === "/regions.csv") {
        response.writeHead(200, { "content-type": "text/csv" });
        response.end("region,latency\nus-east,12\neu-west,88\nus-west,31\n");
        return;
    }

    if (path === "/greeting") {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("hello from the server");
        return;
    }

    if (path === "/unavailable") {
        response.writeHead(503, { "content-type": "text/plain" });
        response.end("the service is down");
        return;
    }

    if (path === "/echo" && request.method === "POST") {
        const chunks = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
                JSON.stringify({
                    received: Buffer.concat(chunks).toString("utf8"),
                    type: request.headers["content-type"] ?? null,
                }),
            );
        });
        return;
    }

    // Stands in for a CORS proxy. It does not forward anything — it reports the
    // address it was handed, which is what a test of the routing needs to see. A real
    // proxy would fetch that address and return the result; see docs/http-proxy.md.
    if (path.startsWith("/proxy?url=")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
            JSON.stringify({ proxied: decodeURIComponent(path.slice("/proxy?url=".length)) }),
        );
        return;
    }

    response.writeHead(404, { "content-type": "text/plain" });
    response.end("no such thing");
});

server.listen(0, "127.0.0.1", () => {
    parentPort.postMessage({ port: server.address().port });
});
