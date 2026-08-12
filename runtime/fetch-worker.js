// The thread that does the fetching, under Node.
//
// `http.js` explains why this exists: the engine's caller is blocked inside a
// synchronous WebAssembly call and cannot await anything, so the awaiting happens
// here. This side does the ordinary asynchronous `fetch`, posts the answer back
// through a message port, and then stores a 1 in a shared word and notifies it. The
// engine's thread is sitting in `Atomics.wait` on that word; when it wakes, the
// answer is already queued on the port and `receiveMessageOnPort` takes it without
// yielding to an event loop that is not running.
//
// The order matters. Posting the message before the notify is what makes the message
// certain to be there when the other thread looks.

import { workerData } from "node:worker_threads";

import { CHUNKED_REQUEST, parseRequest, route } from "./http.js";

/// Headers Node's fetch computes for itself, and rejects the request for supplying.
const HEADERS_FETCH_OWNS = new Set(["host", "connection", "content-length", "transfer-encoding"]);

const { signal, port } = workerData;

port.on("message", async ({ origin, httpProxy, request }) => {
    let answer;

    try {
        answer = await perform(origin, httpProxy, new Uint8Array(request));
    } catch (failure) {
        answer = { failure: `${failure?.message ?? failure} (requesting ${origin})` };
    }

    port.postMessage(answer);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
});

async function perform(origin, httpProxy, request) {
    const { method, target, headers, body, chunked } = parseRequest(request);
    if (chunked) {
        return { failure: CHUNKED_REQUEST };
    }

    const response = await fetch(route(httpProxy, origin + target), {
        method,
        headers: headers.filter(([name]) => !HEADERS_FETCH_OWNS.has(name.toLowerCase())),
        body: body.length > 0 ? body : undefined,
        // Nushell decides for itself whether to follow a redirect, and says so by how
        // many it is willing to accept. Following one here would take that decision
        // away and hide the hop from `--full`'s redirect history.
        redirect: "manual",
    });

    return {
        method,
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
        body: new Uint8Array(await response.arrayBuffer()),
    };
}
