// The host side of `http get`, `http post` and the rest.
//
// Inside the module, Nushell's HTTP commands are the real ones, driving the real
// ureq. What ureq normally ends in — a TCP socket with TLS on top — does not exist
// in a browser, so `vendor/nu-command`'s wasm transport collects the request ureq
// writes, hands the finished thing over the boundary in one piece, and replays what
// comes back as though it had arrived over the wire. This file is the other side of
// that: request bytes in, response bytes out.
//
// # Why this is harder than calling fetch
//
// `runCode` is one synchronous call into WebAssembly, and ureq is a synchronous
// library, so the exchange has to *block*. `fetch` does not block, and awaiting it
// is not available to a caller that is already inside a wasm frame. Each host
// therefore needs something that genuinely stops the thread:
//
//   * A browser Web Worker has synchronous `XMLHttpRequest`. It is deprecated on a
//     page's main thread and forbidden to set `responseType` there, but in a worker
//     it is neither, and it needs no `SharedArrayBuffer` and therefore no
//     cross-origin isolation — which matters, because GitHub Pages cannot send the
//     headers that would grant it.
//   * Node has `Atomics.wait`, which it permits on the main thread as well as in a
//     worker. A helper thread does the fetch and posts the answer back; this side
//     waits on a shared word and then drains the message port synchronously.
//   * A browser's main thread has neither. Loading still works and everything else
//     runs; only these commands report that they need the worker host.
//
// # The limit that does not go away
//
// A browser will not let a page read a cross-origin response unless the server says
// it may, so these commands work against hosts that send `Access-Control-Allow-Origin`
// and fail against those that do not. The failure carries no status code and no
// detail, because a browser deliberately withholds both.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/// How long to wait for the helper thread before giving up, in milliseconds.
///
/// This is a backstop against a helper that never starts, not a request timeout —
/// Nushell's own `--max-time` is the request timeout, and it is enforced inside the
/// module. A round trip that legitimately takes longer than this is possible, and
/// would be reported as a failure, which is why it is generous.
const HELPER_TIMEOUT = 120_000;

/// Headers a browser refuses to let a caller set, and quietly enough that they are
/// worth filtering here rather than letting each one throw.
///
/// ureq sets several of these itself — `host`, `content-length`, `accept-encoding`
/// for its gzip support — and the browser sets its own correct versions anyway.
const HEADERS_THE_BROWSER_OWNS = new Set([
    "accept-charset",
    "accept-encoding",
    "access-control-request-headers",
    "access-control-request-method",
    "connection",
    "content-length",
    "cookie",
    "cookie2",
    "date",
    "dnt",
    "expect",
    "host",
    "keep-alive",
    "origin",
    "referer",
    "set-cookie",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "user-agent",
    "via",
]);

/// Response headers that would describe a body other than the one being handed back.
///
/// `fetch` and `XMLHttpRequest` have already undone any compression and any chunking
/// by the time we see the bytes, so passing these through would tell ureq to decode
/// something that is already decoded.
const HEADERS_THAT_NO_LONGER_DESCRIBE_THE_BODY = new Set([
    "connection",
    "content-encoding",
    "content-length",
    "transfer-encoding",
]);

/// Where to actually send a request for `address`.
///
/// With no proxy configured this is the address itself, and everything behaves as
/// though this function were not here. With one, the request goes to the proxy
/// instead, carrying the real address as a parameter — see docs/http-proxy.md for what
/// a proxy is and why one would be wanted.
///
/// `httpProxy` is a prefix, so it ends with whatever separator it needs:
///
///     "https://proxy.example.com/fetch?url="
///     "https://proxy.example.com/for/"
///
/// This is the entire hook. It commits nothing: this project ships no proxy and this
/// option is unset unless a host sets it.
export function route(httpProxy, address) {
    return httpProxy ? httpProxy + encodeURIComponent(address) : address;
}

/// Builds whatever blocking round trip this environment can manage.
///
/// The result has one method, `roundTrip(origin, request)`, taking the scheme and
/// authority as a string and the request in HTTP wire format as bytes, and returning
/// `{ failed, answer }` — a response in wire format, or the reason there is none.
///
/// `httpProxy`, if given, is a prefix every request is sent through. See `route`.
export async function createHttpTransport({ httpProxy } = {}) {
    if (typeof process !== "undefined" && process.versions?.node !== undefined) {
        const threads = await import("node:worker_threads");
        return helperThreadTransport(threads, httpProxy);
    }

    const inAWorker =
        typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope;
    if (inAWorker && typeof XMLHttpRequest === "function") {
        return synchronousRequestTransport(httpProxy);
    }

    return {
        roundTrip: () =>
            refusal(
                "HTTP requests need the worker host: a browser forbids both synchronous " +
                    "XMLHttpRequest and Atomics.wait on a page's main thread, and one of " +
                    "the two is what lets a request block. Use createNushellWorker.",
            ),
    };
}

/// A browser worker, where `XMLHttpRequest` can be told to be synchronous.
function synchronousRequestTransport(httpProxy) {
    return {
        roundTrip(origin, request) {
            const { method, target, headers, body, chunked } = parseRequest(request);
            if (chunked) {
                return refusal(CHUNKED_REQUEST);
            }

            const call = new XMLHttpRequest();

            try {
                call.open(method, route(httpProxy, origin + target), false);
                call.responseType = "arraybuffer";
                for (const [name, value] of headers) {
                    if (HEADERS_THE_BROWSER_OWNS.has(name.toLowerCase())) {
                        continue;
                    }
                    try {
                        call.setRequestHeader(name, value);
                    } catch {
                        // The browser reserves more names than the list above; losing
                        // one is better than losing the request.
                    }
                }
                call.send(body.length > 0 ? body : null);
            } catch (failure) {
                return refusal(describeBrowserFailure(failure, origin));
            }

            if (call.status === 0) {
                return refusal(describeBrowserFailure(undefined, origin));
            }

            return {
                failed: false,
                answer: serializeResponse(
                    call.status,
                    call.statusText,
                    parseHeaderBlock(call.getAllResponseHeaders()),
                    new Uint8Array(call.response ?? new ArrayBuffer(0)),
                    method,
                ),
            };
        },
    };
}

/// Node, where the fetch happens on another thread and this one waits on a word.
///
/// The helper is started on the first request rather than with the engine, so a
/// session that never makes one never pays for a thread.
function helperThreadTransport({ Worker, MessageChannel, receiveMessageOnPort }, httpProxy) {
    let helper;
    let channel;
    let signal;
    let helperFailed;

    const start = () => {
        signal = new Int32Array(new SharedArrayBuffer(4));
        channel = new MessageChannel();
        helper = new Worker(new URL("./fetch-worker.js", import.meta.url), {
            workerData: { signal, port: channel.port2 },
            transferList: [channel.port2],
        });
        // A helper that dies — failing to load, say — would otherwise show up as a
        // two-minute wait and a timeout that says nothing about the cause. This
        // cannot rescue the request that is already waiting, because delivering it
        // needs an event loop that is blocked, but it does explain every one after.
        helper.on("error", (failure) => {
            helperFailed = failure;
            Atomics.store(signal, 0, 1);
            Atomics.notify(signal, 0);
        });
        // A helper waiting for work should not be a reason the process stays alive.
        helper.unref();
    };

    return {
        roundTrip(origin, request) {
            if (helper === undefined) {
                start();
            }
            if (helperFailed !== undefined) {
                return refusal(`the HTTP helper thread failed: ${helperFailed.message}`);
            }

            Atomics.store(signal, 0, 0);
            // `request` is a view straight into WebAssembly memory, which the helper
            // must not be handed: a later call can grow that memory and detach it.
            channel.port1.postMessage({ origin, httpProxy, request: request.slice() });

            if (Atomics.wait(signal, 0, 0, HELPER_TIMEOUT) === "timed-out") {
                return refusal(
                    `no answer from the HTTP helper thread after ${HELPER_TIMEOUT / 1000} seconds`,
                );
            }

            const delivered = receiveMessageOnPort(channel.port1);
            if (delivered === undefined) {
                return refusal("the HTTP helper thread woke this one without an answer");
            }

            const { failure, status, statusText, headers, body, method } = delivered.message;
            if (failure !== undefined) {
                return refusal(failure);
            }

            return {
                failed: false,
                answer: serializeResponse(status, statusText, headers, body, method),
            };
        },
    };
}

/// Turns a reason into the shape `roundTrip` returns, so the module can report it.
function refusal(reason) {
    return { failed: true, answer: encoder.encode(reason) };
}

/// What to say about a browser request that produced no response at all.
///
/// This is where CORS lands. The browser will not say whether the server was absent,
/// refused the origin, or answered with a 500 and no permission to read it, so the
/// honest thing is to name the possibilities rather than assert one of them.
function describeBrowserFailure(failure, origin) {
    const detail = failure?.message ? `: ${failure.message}` : "";
    return (
        `the browser would not complete a request to ${origin}${detail}. ` +
        `This is usually because ${origin} does not send an Access-Control-Allow-Origin ` +
        "header, which a browser requires before a page may read a response from another " +
        "site. It can also mean the host is unreachable. A browser does not say which."
    );
}

/// What to say about a request whose body arrives in chunked framing.
///
/// A `fetch` takes a body, not a wire format, so forwarding the framing bytes as
/// though they were the body would corrupt it silently. Nushell sends a
/// `content-length` for every body it knows the size of, which is all of them today,
/// so this is a guard against a future that has not arrived rather than a known
/// failure — and it is here so that if that future does arrive it announces itself.
export const CHUNKED_REQUEST =
    "this request has a chunked body, which the browser host cannot forward without " +
    "decoding the framing first. Please report this: it means Nushell sent a body " +
    "whose length it did not know in advance, which it is not expected to do.";

/// Splits a request in wire format into the parts a fetch needs.
export function parseRequest(request) {
    const separator = findHeaderEnd(request);
    const head = decoder.decode(request.subarray(0, separator));
    const body = request.subarray(separator + 4);

    const [requestLine, ...headerLines] = head.split("\r\n");
    const [method, target] = requestLine.split(" ");

    const headers = [];
    let chunked = false;
    for (const line of headerLines) {
        const colon = line.indexOf(":");
        if (colon <= 0) {
            continue;
        }
        const name = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === "transfer-encoding" && value.toLowerCase().includes("chunked")) {
            chunked = true;
        }
        headers.push([name, value]);
    }

    return { method, target: target ?? "/", headers, body, chunked };
}

/// The offset of the blank line that ends the headers.
function findHeaderEnd(request) {
    for (let index = 0; index + 3 < request.length; index += 1) {
        if (
            request[index] === 13 &&
            request[index + 1] === 10 &&
            request[index + 2] === 13 &&
            request[index + 3] === 10
        ) {
            return index;
        }
    }
    return request.length;
}

/// `getAllResponseHeaders()` returns one string; ureq wants them one at a time.
function parseHeaderBlock(block) {
    const headers = [];
    for (const line of (block ?? "").split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon > 0) {
            headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
        }
    }
    return headers;
}

/// Puts a response back into the wire format ureq is expecting to parse.
///
/// Everything above the transport — status handling, redirects, `--full`,
/// content-type sniffing — then runs on it exactly as it would on bytes from a
/// socket, which is the point: none of that is reimplemented here.
function serializeResponse(status, statusText, headers, body, method) {
    const lines = [`HTTP/1.1 ${status} ${statusText || reasonPhrase(status)}`];

    // A HEAD response describes a body it does not carry, so its `content-length` is
    // the one piece of information the command exists to report and must survive.
    // Everywhere else the length is recomputed, because the body here has already had
    // its compression and its chunking undone.
    const describesAnAbsentBody = method === "HEAD";

    for (const [name, value] of headers) {
        const lower = name.toLowerCase();
        if (describesAnAbsentBody && lower === "content-length") {
            lines.push(`${name}: ${value}`);
            continue;
        }
        if (!HEADERS_THAT_NO_LONGER_DESCRIBE_THE_BODY.has(lower)) {
            lines.push(`${name}: ${value}`);
        }
    }
    if (!describesAnAbsentBody) {
        lines.push(`content-length: ${body.length}`);
    }

    const head = encoder.encode(`${lines.join("\r\n")}\r\n\r\n`);
    const answer = new Uint8Array(head.length + body.length);
    answer.set(head, 0);
    answer.set(body, head.length);
    return answer;
}

/// A status line needs some reason phrase; `fetch` does not always supply one.
function reasonPhrase(status) {
    return status >= 200 && status < 300 ? "OK" : "Status";
}
