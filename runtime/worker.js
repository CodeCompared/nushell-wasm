// The worker side. It owns the engine — and therefore the WebAssembly instance, the
// virtual filesystem, and every blocking call — and answers requests one at a time.
//
// One engine per worker, replaced by `reset`. The compiled module is kept, so
// re-seeding the filesystem re-instantiates rather than recompiling.

import { createEngine } from "./engine.js";

let engine;
let compiled;

/// A browser worker posts through `self`; a Node worker through `parentPort`.
const port = await connect();

port.listen(async (message) => {
    const { id } = message;

    try {
        port.send({ id, result: await handle(message) });
    } catch (failure) {
        port.send({ id, error: failure?.stack ?? String(failure) });
    }
});

/// Kept from the `create` request so that `reset` builds the same engine again.
let settings = {};

async function handle({ type, wasm, files, environment, color, httpProxy, source, path }) {
    switch (type) {
        case "create":
            // Compiling here rather than in `createEngine` means the module survives
            // a `reset`, which is the whole reason the demo page's Reset button is
            // instant instead of a fourteen-megabyte recompile.
            compiled = wasm instanceof WebAssembly.Module ? wasm : await compile(wasm);
            settings = { environment, color, httpProxy };
            engine = await createEngine({
                wasm: compiled,
                files,
                ...settings,
                onDiagnostic: (text) => port.send({ type: "diagnostic", text }),
            });
            return engine.home;

        case "reset":
            engine = await createEngine({
                wasm: compiled,
                files,
                ...settings,
                onDiagnostic: (text) => port.send({ type: "diagnostic", text }),
            });
            return engine.home;

        case "run":
            return engine.runCode(source);

        case "readFile":
            return engine.readFile(path);

        case "listDirectory":
            return path === undefined ? engine.listDirectory() : engine.listDirectory(path);

        default:
            throw new Error(`the Nushell worker was sent an unknown request: ${type}`);
    }
}

/// `reset` reuses the module it was given, so a URL only ever has to be fetched once.
async function compile(source) {
    const wasm = await source;

    if (wasm instanceof ArrayBuffer || ArrayBuffer.isView(wasm)) {
        return WebAssembly.compile(wasm);
    }
    if (typeof Response !== "undefined" && wasm instanceof Response) {
        return WebAssembly.compileStreaming(wasm);
    }
    return WebAssembly.compileStreaming(fetch(wasm));
}

async function connect() {
    if (typeof self !== "undefined" && typeof self.postMessage === "function") {
        return {
            send: (message) => self.postMessage(message),
            listen: (handler) => {
                self.onmessage = (event) => handler(event.data);
            },
        };
    }

    const { parentPort } = await import("node:worker_threads");
    return {
        send: (message) => parentPort.postMessage(message),
        listen: (handler) => parentPort.on("message", handler),
    };
}
