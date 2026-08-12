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
import { createHttpTransport } from "./http.js";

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
            if (this instanceof Directory) {
                filestat.size = BigInt(directorySize(this.contents.size));
            }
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

/// How many bytes a directory holding `entries` children would report.
///
/// `ls` shows a size for every row, directories included, and that number comes from
/// the host filesystem rather than from anything inside it. An in-memory filesystem
/// has none, so this build used to report `0 B` — which matched no real machine and
/// was the project's only divergence that was nobody's fault but ours.
///
/// A number can be chosen, and on two of the three platforms it can be chosen
/// exactly, because the sizes are not arbitrary:
///
///   * **APFS** grows the directory by a fixed amount per entry. Measured on macOS
///     26 against directories of 1, 2, 3, 5, 10, 20, 50 and 200 entries, every one
///     satisfies `64 + 32 × entries` — so this is not an estimate, it is the formula.
///   * **ext4** allocates a block and reports the block, which is 4096 until the
///     directory outgrows it. Sizes above that step by 4096 rather than smoothly, so
///     this is right for anything a page is going to hold and approximate beyond.
///   * **NTFS** stores a directory's contents in an index attribute rather than in
///     the file itself, so the size field the API reports for a directory is zero.
///     Windows therefore says `0` — which is what this build already said,
///     everywhere, by accident.
///
/// 🚨 The Windows value is the one thing here that is reasoned rather than measured,
/// because there was no Windows machine to measure on. Everything else in this file
/// comes from running the comparison. If you have one, check `ls` against a directory
/// with a few files in it before trusting this line.
///
/// Reporting `0` on Windows is not this build giving up — it is what a terminal there
/// shows, and `ls.rs` is explicit about why: without `--du` the column is `md.len()`,
/// "the directory metadata size", straight from the platform. Nushell's own answer to
/// wanting a real number is **`ls --du`**, which walks the tree and adds the contents
/// up. That works here and agrees with a terminal exactly — 150 B against 128 B for
/// the same directory on this machine — on every platform, Windows included.
///
/// Hidden entries count. A directory holding two visible and two hidden children
/// reports 192 on APFS, which is `64 + 32 × 4`, not `64 + 32 × 2`.
function directorySize(entries) {
    switch (hostPlatform()) {
        case "macos":
            return 64 + 32 * entries;
        case "windows":
            return 0;
        default:
            return 4096;
    }
}

/// Which convention to follow, from whatever this environment will admit to.
///
/// A browser is asked through `navigator`; Node answers from `process`. Neither is
/// authoritative about the *filesystem* — a Mac can mount ext4 and a Linux box can
/// read an APFS image — so this is a well-founded guess rather than a fact, and it
/// is right for the overwhelming majority of readers, which is the most a page can
/// do from inside a sandbox.
function hostPlatform() {
    const claimed =
        globalThis.navigator?.userAgentData?.platform ??
        globalThis.navigator?.platform ??
        globalThis.process?.platform ??
        "";

    const name = String(claimed).toLowerCase();
    if (name.includes("mac") || name === "darwin") {
        return "macos";
    }
    if (name.includes("win")) {
        return "windows";
    }
    return "linux";
}

/// WASI timestamps are nanoseconds since the Unix epoch.
function currentTime() {
    return BigInt(Date.now()) * 1000000n;
}

/// Turns a plain object into the shim's directory tree.
///
/// Keys are names; a string or Uint8Array value is a file, a nested object is a
/// directory. `{ "notes.md": "hello", src: { "main.nu": "…" } }`
///
/// Every node is stamped with `seededAt`, which is the moment this engine was built.
/// That has to be passed in rather than read here, because the seed files did not
/// exist before the engine did, and `ls` should say `now` about them whether the page
/// has been open for a second or for an hour. Stamping them when this *module* was
/// first imported — which is what used to happen — meant a long-lived page, or a
/// second engine made later in a test run, reported files as minutes old that a
/// terminal would call new.
function buildDirectory(entries, seededAt) {
    const contents = new Map();

    for (const [name, value] of Object.entries(entries)) {
        let node;
        if (value === null || typeof value === "object" && !(value instanceof Uint8Array)) {
            node = buildDirectory(value ?? {}, seededAt);
        } else {
            const bytes = typeof value === "string" ? encoder.encode(value) : value;
            node = new File(bytes);
        }
        node.modified = seededAt;
        contents.set(name, node);
    }

    const directory = new Directory(contents);
    directory.modified = seededAt;
    return directory;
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

/// Wraps a transport in the two functions the module imports.
///
/// The answer is fetched in two steps because the module cannot size a buffer for
/// something it has not seen: `http_round_trip` performs the exchange and reports how
/// many bytes are waiting, `http_take_answer` copies them in. Between the two calls
/// the bytes live here.
///
/// Every view of WebAssembly memory is built at the moment it is used. Nothing here
/// can grow the memory mid-call, but a view cached across calls would be detached by
/// a later snippet that does, and the bug that produces is a confusing one.
function buildHttpImport(transport) {
    let memoryOf = () => {
        throw new Error("the Nushell module asked for HTTP before it finished loading");
    };
    let answer = new Uint8Array(0);

    return {
        useMemory(lookup) {
            memoryOf = lookup;
        },

        imports: {
            http_round_trip(
                originPointer,
                originLength,
                requestPointer,
                requestLength,
                failedPointer,
            ) {
                const memory = memoryOf().buffer;
                const origin = decoder.decode(
                    new Uint8Array(memory, originPointer, originLength),
                );
                const request = new Uint8Array(memory, requestPointer, requestLength);

                // A throw here would cross back into WebAssembly and trap the whole
                // module, losing both the reason and everything the snippet had
                // printed. Nushell has a perfectly good way to report a failed
                // request, so anything unexpected is reported that way instead.
                let outcome;
                try {
                    outcome = transport.roundTrip(origin, request);
                } catch (failure) {
                    outcome = {
                        failed: true,
                        answer: encoder.encode(
                            `the host could not perform the request: ${failure?.message ?? failure}`,
                        ),
                    };
                }
                answer = outcome.answer;

                new DataView(memoryOf().buffer).setUint32(
                    failedPointer,
                    outcome.failed ? 1 : 0,
                    true,
                );
                return answer.length;
            },

            http_take_answer(destination, length) {
                new Uint8Array(memoryOf().buffer, destination, length).set(
                    answer.subarray(0, length),
                );
                answer = new Uint8Array(0);
            },
        },
    };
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
    httpProxy = undefined,
    onDiagnostic = (text) => console.error("[nushell-wasm]", text),
} = {}) {
    const seededAt = currentTime();
    const home = buildDirectory(files, seededAt);
    const user = new Directory(new Map([["user", home]]));
    const root = new Directory(new Map([["home", user]]));
    user.modified = seededAt;
    root.modified = seededAt;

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
    const http = buildHttpImport(await createHttpTransport({ httpProxy }));
    const instance = await WebAssembly.instantiate(module, {
        wasi_snapshot_preview1: wasi.wasiImport,
        // The one import namespace that is not WASI. `http get` and its siblings are
        // Nushell's real commands driving the real ureq, but ureq's socket does not
        // exist here, so the exchange itself crosses back out to the host. Every host
        // that loads this module has to supply these two functions; see http.js.
        nushell: http.imports,
    });
    wasi.initialize(instance);

    const exports = instance.exports;
    http.useMemory(() => exports.memory);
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
