// The engine in a Web Worker, held to producing exactly what the engine on the
// calling thread produces.
//
// The demo page runs the worker host and the parity suite runs the in-thread one, so
// without this the page could drift away from what 149 tests are checking and nothing
// would notice. Same module, same seed, same bytes — or these fail.
//
// Node's `worker_threads` is not a browser's `Worker`, but the code under test is the
// part that differs between them: the message plumbing, the engine living somewhere
// else, and the filesystem being reachable only through it.

import { strict as assert } from "node:assert";
import { describe, it, after } from "node:test";
import { readFile } from "node:fs/promises";

import { createNushell, createNushellWorker } from "../runtime/nushell.js";
import { SEED_FILES, WASM_PATH } from "./support.js";

const SNIPPETS = [
    "ls | get name | sort",
    "open servers.csv | where cpu > 3 | get name",
    "[[a b]; [1 2] [3 4]] | to json",
    '"written in a worker" | save note.txt; open note.txt --raw',
    "1..5 | each { |n| $n * $n } | math sum",
    "use std/assert; assert equal (1 + 1) 2; \"asserted\"",
    "open servers.csv | into sqlite s.db --table-name servers; open s.db | query db 'select count(*) as n from servers'",
    // The error path crosses the boundary as well as the happy one.
    "[[name]; [ada]] | where nme == ada",
];

describe("the engine in a worker", () => {
    let compiled;
    let worker;

    // Compiled once and handed to every worker: `WebAssembly.Module` survives
    // `postMessage`, and compiling fourteen megabytes per test would dominate the run.
    const module = async () => (compiled ??= WebAssembly.compile(await readFile(WASM_PATH)));

    const load = async () => {
        worker ??= await createNushellWorker({ wasm: await module(), files: SEED_FILES });
        return worker;
    };

    after(async () => {
        await worker?.terminate();
    });

    it("starts in the same home directory", async () => {
        const engine = await createNushell({ wasm: await module(), files: SEED_FILES });
        assert.equal((await load()).home, engine.home);
    });

    for (const snippet of SNIPPETS) {
        it(`agrees with the in-thread engine: ${snippet}`, async () => {
            // A fresh in-thread engine per snippet, because the worker's filesystem
            // carries writes forward and this one has to see the same starting point.
            const engine = await createNushell({ wasm: await module(), files: SEED_FILES });
            const inThread = engine.runCode(snippet);

            const fresh = await createNushellWorker({ wasm: await module(), files: SEED_FILES });
            try {
                const inWorker = await fresh.runCode(snippet);
                assert.deepEqual(inWorker, inThread);
            } finally {
                await fresh.terminate();
            }
        });
    }

    it("reads its filesystem back through the boundary", async () => {
        const engine = await load();
        await engine.runCode('"from the worker" | save --force scratch.txt');

        assert.equal(await engine.readFile("scratch.txt"), "from the worker");
        assert.ok((await engine.listDirectory()).includes("scratch.txt"));
        assert.equal(await engine.readFile("absent.txt"), null);
        assert.equal(await engine.listDirectory("/nowhere"), null);
    });

    it("throws the filesystem away on reset", async () => {
        const engine = await load();
        await engine.runCode('"temporary" | save --force temporary.txt');
        assert.ok((await engine.listDirectory()).includes("temporary.txt"));

        await engine.reset();
        assert.equal(await engine.readFile("temporary.txt"), null);
        assert.ok((await engine.listDirectory()).includes("servers.csv"));
    });

    it("keeps the engine's settings across a reset", async () => {
        // `reset` used to rebuild the engine from the wasm and the files alone, so a
        // worker created with coloring on quietly lost it the first time anyone
        // pressed Reset — and the demo page, which runs with coloring on and has a
        // Reset button, was where that showed. Nothing caught it because every other
        // test either resets or checks color, never both.
        const engine = await createNushellWorker({
            wasm: await module(),
            files: SEED_FILES,
            color: true,
        });

        try {
            const before = await engine.runCode("[[a]; [1]]");
            await engine.reset();
            const after = await engine.runCode("[[a]; [1]]");

            assert.ok(before.output.includes("["), "coloring was off to begin with");
            assert.equal(after.output, before.output);
        } finally {
            await engine.terminate();
        }
    });

    it("keeps the filesystem between snippets", async () => {
        const engine = await load();
        await engine.reset();
        await engine.runCode('"carried over" | save carried.txt');
        const result = await engine.runCode("open carried.txt --raw");
        assert.equal(result.output, "carried over");
    });

    it("rejects everything in flight when terminated", async () => {
        const engine = await createNushellWorker({ wasm: await module(), files: SEED_FILES });
        // The assertion is attached before the rejection happens, so the rejection is
        // never momentarily unhandled.
        const pending = assert.rejects(engine.runCode("1 + 1"), /terminated/);
        await engine.terminate();
        await pending;
    });
});
