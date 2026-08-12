// Shared fixtures for the test suite.
//
// The point of the whole project is that a snippet behaves the same in the browser
// as it does under the local `nu`, so most tests run both and compare. That only
// works if both sides start from the same filesystem, which is what `SEED_FILES`
// and `writeSeedFiles` are for.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createNushell } from "../runtime/nushell.js";

const projectDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");

/// The shipped artifact if there is one, otherwise whatever cargo last built.
///
/// Testing `dist/nushell.wasm` means testing what the demo page and CodeCompared
/// actually load, `wasm-opt` pass included.
function findWasm() {
    const shipped = join(projectDirectory, "dist/nushell.wasm");
    if (existsSync(shipped)) {
        return shipped;
    }

    const built = join(projectDirectory, "target/wasm32-wasip1/release/nushell_wasm.wasm");
    if (existsSync(built)) {
        return built;
    }

    throw new Error("no WebAssembly module found; run scripts/build.sh first");
}

export const WASM_PATH = findWasm();

/// The directory both engines see: a couple of files, a couple of formats, one
/// nested directory. Small enough to write out for every test, varied enough that
/// `ls`, `open` and `glob` all have something to say.
export const SEED_FILES = {
    "readme.md": "# nushell-wasm\n\nA real Nushell, in a browser tab.\n",
    "servers.csv": "name,cpu,region\nalpha,4,us-east\nbeta,8,eu-west\ngamma,2,us-west\n",
    "settings.json": '{"theme":"dark","fontSize":14,"plugins":["nu-plugin-formats"]}',
    logs: {
        "monday.log": "ok\nok\nfailed\n",
        "tuesday.log": "ok\nok\nok\n",
    },
};

/// Writes `SEED_FILES` into a fresh temporary directory for the local `nu` to run in.
export function writeSeedFiles(files = SEED_FILES) {
    const directory = mkdtempSync(join(tmpdir(), "nushell-wasm-"));
    write(directory, files);
    return directory;
}

function write(directory, files) {
    for (const [name, value] of Object.entries(files)) {
        const path = join(directory, name);
        if (typeof value === "string") {
            writeFileSync(path, value);
        } else {
            mkdirSync(path, { recursive: true });
            write(path, value);
        }
    }
}

export function removeDirectory(directory) {
    rmSync(directory, { recursive: true, force: true });
}

/// Runs a snippet under the locally installed `nu`, in `directory`.
///
/// `--no-config-file` matters: the browser has no config either, and a stray
/// `config.nu` on the developer's machine would make the comparison meaningless.
export function runLocalNushell(source, directory) {
    try {
        return {
            ok: true,
            output: execFileSync("nu", ["--no-config-file", "--no-history", "-c", source], {
                cwd: directory,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"],
                env: { ...process.env, NO_COLOR: "1", TERM: "dumb" },
            }),
        };
    } catch (error) {
        return { ok: false, output: error.stdout ?? "", error: error.stderr ?? String(error) };
    }
}

export function localNushellVersion() {
    try {
        return execFileSync("nu", ["--version"], { encoding: "utf8" }).trim();
    } catch {
        return null;
    }
}

let cachedModule;

/// Loads the WebAssembly engine with a fresh filesystem.
///
/// The compiled module is cached across calls — compiling twenty megabytes of
/// WebAssembly for every test would dominate the run — but each engine gets its own
/// instance and therefore its own filesystem and its own memory.
export async function loadNushell(files = SEED_FILES, { color = false, httpProxy } = {}) {
    if (cachedModule === undefined) {
        cachedModule = await WebAssembly.compile(await readFile(WASM_PATH));
    }

    return createNushell({
        wasm: cachedModule,
        files,
        color,
        httpProxy,
        onDiagnostic(text) {
            throw new Error(`the WebAssembly module wrote to stderr: ${text}`);
        },
    });
}

/// Removes ANSI escapes, for comparing colored output against uncolored.
export function stripAnsi(text) {
    // eslint-disable-next-line no-control-regex
    return text.replace(/\u001b\[[0-9;:]*[a-zA-Z]/g, "");
}
