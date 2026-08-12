// The public entry point. Two hosts, one engine.
//
//   createNushell        the engine on the calling thread. `runCode` is a plain
//                        synchronous call and returns its answer.
//   createNushellWorker  the engine in a Web Worker. Every method returns a promise.
//
// They evaluate identically — same module, same filesystem code, same seed — and
// `tests/worker.test.js` holds them to that. What differs is where the work happens.
//
// A snippet is evaluated by one uninterruptible call into WebAssembly. On the calling
// thread that means the caller is frozen until it finishes: in a browser tab, a slow
// snippet stops the page from scrolling or repainting. In a worker it does not, which
// is why the demo page uses the worker.
//
// The worker is also the only place two things can ever work. `Atomics.wait` — how a
// wasm thread blocks — is forbidden on a browser's main thread, and so is
// synchronous `XMLHttpRequest`, which is the one way a synchronous call inside
// WebAssembly can wait for an HTTP response.
//
// `http get` needs the second, and is built: in a browser it works in the worker host
// and reports what it needs on the main thread. Under Node both hosts manage it,
// because Node permits `Atomics.wait` everywhere. See runtime/http.js.
//
// `par-each` needs the first and is not built; see docs/threads.md.

export { createEngine as createNushell } from "./engine.js";

/// Loads the engine into a Web Worker.
///
/// Takes what `createNushell` takes. The returned object has the same shape, except
/// that `runCode`, `readFile`, `listDirectory` and `reset` all return promises, and
/// `terminate` shuts the worker down.
///
/// `wasm` is passed to the worker as it arrives. A `WebAssembly.Module` is the one
/// worth passing: it is structured-cloneable, so compiling once on the calling thread
/// and handing the module over costs nothing, and re-seeding the filesystem later
/// does not recompile fourteen megabytes.
export async function createNushellWorker({
    wasm,
    files = {},
    environment = {},
    color = false,
    httpProxy = undefined,
    onDiagnostic = (text) => console.error("[nushell-wasm]", text),
} = {}) {
    const worker = await startWorker(new URL("./worker.js", import.meta.url));

    // Every request carries a number and is answered with the same one, so several
    // can be in flight without their replies being confused for one another.
    const pending = new Map();
    let nextRequest = 0;

    worker.listen((message) => {
        if (message.type === "diagnostic") {
            onDiagnostic(message.text);
            return;
        }

        const settle = pending.get(message.id);
        if (settle === undefined) {
            return;
        }
        pending.delete(message.id);

        if (message.error === undefined) {
            settle.resolve(message.result);
        } else {
            settle.reject(new Error(message.error));
        }
    });

    const ask = (type, payload) =>
        new Promise((resolve, reject) => {
            const id = (nextRequest += 1);
            pending.set(id, { resolve, reject });
            worker.send({ id, type, ...payload });
        });

    const home = await ask("create", { wasm, files, environment, color, httpProxy });

    return {
        home,

        /// Evaluates a snippet, resolving to `{ ok, output, error? }`.
        runCode: (source) => ask("run", { source }),

        /// Reads a file back out of the virtual filesystem, as text.
        readFile: (path) => ask("readFile", { path }),

        /// Lists a directory of the virtual filesystem, as names.
        listDirectory: (path) => ask("listDirectory", { path }),

        /// Throws the filesystem away and starts again from `files`.
        ///
        /// The worker keeps the compiled module, so this re-instantiates rather than
        /// recompiling.
        reset: (seed = files) => ask("reset", { files: seed }),

        /// Stops the worker. Anything still in flight rejects.
        terminate() {
            for (const [, settle] of pending) {
                settle.reject(new Error("the Nushell worker was terminated"));
            }
            pending.clear();
            return worker.terminate();
        },
    };
}

/// Starts a module worker, in a browser or in Node.
///
/// The two have the same idea and different spellings: a browser has a global
/// `Worker` whose messages arrive as events with a `.data`, while Node's lives in
/// `node:worker_threads` and hands the message over directly. This returns one small
/// interface over whichever is here, so nothing above has to ask which it is.
async function startWorker(url) {
    if (typeof Worker !== "undefined") {
        const worker = new Worker(url, { type: "module" });
        return {
            send: (message) => worker.postMessage(message),
            listen: (handler) => {
                worker.onmessage = (event) => handler(event.data);
            },
            terminate: () => worker.terminate(),
        };
    }

    const { Worker: NodeWorker } = await import("node:worker_threads");
    const worker = new NodeWorker(url);
    // Node keeps the process alive for a running worker; a test that forgets to
    // terminate one should not hang the suite.
    worker.unref();
    return {
        send: (message) => worker.postMessage(message),
        listen: (handler) => worker.on("message", handler),
        terminate: () => worker.terminate(),
    };
}
