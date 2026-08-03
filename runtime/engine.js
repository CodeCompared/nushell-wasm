// The host side of the WebAssembly build: it mounts a filesystem, instantiates the
// module and turns `runCode(source)` into one call across the boundary.
//
// The module is a WASI reactor, not a wasm-bindgen module. That is deliberate: WASI
// is what gives Rust's `std::fs` an implementation, and `std::fs` is what makes
// Nushell's own `ls`, `open`, `save` and `cd` work instead of being compiled out.
// Everything those commands do arrives here as a preview 1 host call, and the
// in-memory filesystem below answers it.
//
// Everything here is synchronous, and the filesystem lives in this thread's own
// JavaScript heap. Two hosts use it: the calling thread directly, and `worker.js` on
// the other side of a `postMessage`. See `nushell.js` for which to pick.

import {
    ConsoleStdout,
    Directory,
    File,
    OpenFile,
    PreopenDirectory,
    wasi as preview1,
    WASI,
} from "./vendor/browser_wasi_shim/index.js";

const HOME_DIRECTORY = "/home/user";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

installFileTimes();

/// Teaches the shim's in-memory filesystem to keep modification times.
///
/// Without this every file is stamped with the Unix epoch, so `ls` reports each one
/// as modified "56 years ago" and `sort-by modified` does nothing. Two things are in
/// the way, and both are fixed here rather than in `runtime/vendor/`, which is
/// generated:
///
///   * browser_wasi_shim 0.4.2 writes a `filestat`'s three timestamps at byte offsets
///     38, 46 and 52. WASI preview 1 puts them at 40, 48 and 56 — the shim's fields
///     overlap each other and the tail of `size`. The mistake is invisible while
///     every timestamp is zero, and corrupting the moment one is not.
///   * `Inode.stat()` reports zeros, and nothing tracks writes.
///
/// Files that were never written to report the time the engine was created, which is
/// both truthful (that is when the seed files appeared) and stable.
function installFileTimes() {
    const startedAt = currentTime();

    preview1.Filestat.prototype.write_bytes = function (view, pointer) {
        view.setBigUint64(pointer, this.dev, true);
        view.setBigUint64(pointer + 8, this.ino, true);
        view.setUint8(pointer + 16, this.filetype);
        view.setBigUint64(pointer + 24, this.nlink, true);
        view.setBigUint64(pointer + 32, this.size, true);
        view.setBigUint64(pointer + 40, this.atim, true);
        view.setBigUint64(pointer + 48, this.mtim, true);
        view.setBigUint64(pointer + 56, this.ctim, true);
    };

    for (const inode of [File, Directory]) {
        const stat = inode.prototype.stat;
        inode.prototype.stat = function () {
            const filestat = stat.call(this);
            const modified = this.modified ?? startedAt;
            filestat.atim = modified;
            filestat.mtim = modified;
            filestat.ctim = modified;
            return filestat;
        };
    }

    // Both writing paths, so that a file saved by a snippet is newer than the seed
    // files it sits next to.
    for (const method of ["fd_write", "fd_pwrite"]) {
        const write = OpenFile.prototype[method];
        OpenFile.prototype[method] = function (...parameters) {
            const result = write.apply(this, parameters);
            this.file.modified = currentTime();
            return result;
        };
    }
}

/// WASI timestamps are nanoseconds since the Unix epoch.
function currentTime() {
    return BigInt(Date.now()) * 1000000n;
}

/// Turns a plain object into the shim's directory tree.
///
/// Keys are names; a string or Uint8Array value is a file, a nested object is a
/// directory. `{ "notes.md": "hello", src: { "main.nu": "…" } }`
function buildDirectory(entries) {
    const contents = new Map();

    for (const [name, value] of Object.entries(entries)) {
        if (value === null || typeof value === "object" && !(value instanceof Uint8Array)) {
            contents.set(name, buildDirectory(value ?? {}));
        } else {
            const bytes = typeof value === "string" ? encoder.encode(value) : value;
            contents.set(name, new File(bytes));
        }
    }

    return new Directory(contents);
}

/// Walks a slash-separated path from the filesystem root.
function resolve(root, path) {
    const components = path.split("/").filter((component) => component.length > 0);
    let entry = root;

    for (const component of components) {
        if (!(entry instanceof Directory)) {
            return null;
        }
        entry = entry.contents.get(component);
        if (entry === undefined) {
            return null;
        }
    }

    return entry;
}

/// Reads the module's length-prefixed reply and hands the memory back.
///
/// The views are built after every call into the module, never before: evaluating a
/// snippet can grow the WebAssembly memory, and growing it detaches any existing
/// `ArrayBuffer` view.
function readResult(exports, resultPointer) {
    const length = new DataView(exports.memory.buffer).getUint32(resultPointer, true);
    const bytes = new Uint8Array(exports.memory.buffer, resultPointer + 4, length);
    const document = decoder.decode(bytes);
    exports.nushell_release(resultPointer, 4 + length);
    return JSON.parse(document);
}

/// Loads the engine.
///
/// `wasm` is a URL, a `Response`, an `ArrayBuffer` or a `WebAssembly.Module`.
/// `files` seeds the filesystem under the home directory, `environment` becomes
/// `$env`, and `onDiagnostic` receives anything the module writes to stdout or
/// stderr — in practice only Rust panic messages, which would otherwise vanish.
///
/// `color` turns on the ANSI escapes a terminal would get: gray table gridlines,
/// colored headers, errors drawn with rules and underlines. It is off by default
/// because the reference this build is measured against is `nu … | cat`, where nu
/// turns coloring off itself. Turn it on only if you are going to render escapes —
/// `renderAnsi` in the demo page does.
export async function createEngine({
    wasm,
    files = {},
    environment = {},
    color = false,
    onDiagnostic = (text) => console.error("[nushell-wasm]", text),
} = {}) {
    const home = buildDirectory(files);
    const root = new Directory(new Map([["home", new Directory(new Map([["user", home]]))]]));

    const variables = {
        HOME: HOME_DIRECTORY,
        PWD: HOME_DIRECTORY,
        ...environment,
    };

    const wasi = new WASI(
        ["nu"],
        Object.entries(variables).map(([name, value]) => `${name}=${value}`),
        [
            new OpenFile(new File([])),
            ConsoleStdout.lineBuffered(onDiagnostic),
            ConsoleStdout.lineBuffered(onDiagnostic),
            new PreopenDirectory("/", root.contents),
        ],
        // The shim traces every host call to the console unless it is told not to,
        // and a single `ls` makes several per entry.
        { debug: false },
    );

    const module = await compile(wasm);
    const instance = await WebAssembly.instantiate(module, {
        wasi_snapshot_preview1: wasi.wasiImport,
    });
    wasi.initialize(instance);

    const exports = instance.exports;
    // Before the first run: setting it later throws away the cached engine and pays
    // for the standard library to be parsed again.
    exports.nushell_set_ansi_coloring(color ? 1 : 0);

    return {
        /// Evaluates a snippet, returning `{ ok, output, error? }`.
        ///
        /// Every call starts from a pristine engine — a `def` or a `let` from an
        /// earlier snippet is not in scope for a later one — but the filesystem is
        /// shared, so a snippet can `save` a file that the next one `open`s.
        runCode(source) {
            const bytes = encoder.encode(source);
            const pointer = exports.nushell_allocate(bytes.length);
            new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
            return readResult(exports, exports.nushell_run(pointer, bytes.length));
        },

        /// The home directory every snippet starts in.
        home: HOME_DIRECTORY,

        /// Reads a file back out of the virtual filesystem, as text.
        readFile(path) {
            const entry = resolve(root, path.startsWith("/") ? path : `${HOME_DIRECTORY}/${path}`);
            return entry instanceof File ? decoder.decode(entry.data) : null;
        },

        /// Lists a directory of the virtual filesystem, as names.
        listDirectory(path = HOME_DIRECTORY) {
            const entry = resolve(root, path.startsWith("/") ? path : `${HOME_DIRECTORY}/${path}`);
            return entry instanceof Directory ? [...entry.contents.keys()] : null;
        },
    };
}

async function compile(source) {
    // A caller that passes `fetch(url)` hands us a promise, and a promise is not a
    // Response — without this it would fall through to fetching "[object Promise]".
    const wasm = await source;

    if (wasm instanceof WebAssembly.Module) {
        return wasm;
    }
    if (wasm instanceof ArrayBuffer || ArrayBuffer.isView(wasm)) {
        return WebAssembly.compile(wasm);
    }
    if (typeof Response !== "undefined" && wasm instanceof Response) {
        return WebAssembly.compileStreaming(wasm);
    }
    return WebAssembly.compileStreaming(fetch(wasm));
}
