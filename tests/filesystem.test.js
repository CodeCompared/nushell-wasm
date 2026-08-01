// The filesystem is the reason this build targets WASI, so these tests state the
// bar it had to clear. Before the move to `wasm32-wasip1` every one of them failed:
// `nu-command` cannot enable its `os` feature without `std::fs`, so `ls`, `open`,
// `save` and `cd` were not registered at all, and the names fell through to external
// dispatch — which reported "external commands are not available", a message about
// subprocesses that had nothing to do with the actual cause.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { loadNushell } from "./support.js";

/// Runs a snippet and fails with Nushell's own error text if it did not succeed.
function run(nushell, source) {
    const result = nushell.runCode(source);
    assert.ok(result.ok, `${source} failed: ${result.error}`);
    return result.output.trimEnd();
}

describe("the filesystem commands are registered", () => {
    it("registers far more than the one filesystem command the old build had", async () => {
        const nushell = await loadNushell();
        const count = Number(
            run(nushell, "scope commands | where category == filesystem | length"),
        );

        assert.ok(count > 10, `only ${count} filesystem commands are registered`);
    });

    it("registers ls, open, save and cd by name", async () => {
        const nushell = await loadNushell();

        for (const command of ["ls", "open", "save", "cd", "mkdir", "rm", "cp", "mv", "glob"]) {
            const found = run(nushell, `scope commands | where name == "${command}" | length`);
            assert.equal(found, "1", `${command} is not registered`);
        }
    });

    it("has a working $env.PWD, which used to be missing entirely", async () => {
        const nushell = await loadNushell();

        assert.equal(run(nushell, "$env.PWD"), nushell.home);
        assert.equal(run(nushell, "pwd"), nushell.home);
    });
});

describe("the filesystem itself", () => {
    it("reads the files the host seeded", async () => {
        const nushell = await loadNushell({ "hello.txt": "from the host\n" });

        assert.equal(run(nushell, "open hello.txt --raw"), "from the host");
    });

    it("hands files a snippet saved back to the host", async () => {
        const nushell = await loadNushell({});
        run(nushell, '"written by nushell" | save note.txt');

        assert.equal(nushell.readFile("note.txt"), "written by nushell");
        assert.deepEqual(nushell.listDirectory(), ["note.txt"]);
    });

    it("keeps the filesystem across runs even though the engine is rebuilt", async () => {
        const nushell = await loadNushell({});

        // Each run starts from a pristine engine, so this `def` is deliberately gone
        // by the next call — but the file it wrote is not.
        run(nushell, 'def note [] { "persisted" }; note | save note.txt');
        assert.equal(nushell.runCode("note").ok, false, "definitions must not leak between runs");
        assert.equal(run(nushell, "open note.txt --raw"), "persisted");
    });

    it("walks nested directories", async () => {
        const nushell = await loadNushell({
            project: { src: { "main.nu": "print 1\n" }, "readme.md": "# project\n" },
        });

        assert.equal(run(nushell, "ls project | get name | sort | str join ' '"), "project/readme.md project/src");
        assert.equal(run(nushell, "open project/src/main.nu --raw"), "print 1");
        assert.equal(run(nushell, "cd project/src; pwd"), "/home/user/project/src");
    });

    it("reports modification times the host can explain", async () => {
        const nushell = await loadNushell({ "seeded.txt": "one\n" });
        run(nushell, '"two" | save later.txt');

        // The shim reports the Unix epoch for everything unless the runtime fills the
        // timestamps in, which made every file "56 years ago" and `sort-by modified`
        // a no-op.
        const newest = run(nushell, "ls | sort-by modified | get name | last");
        assert.equal(newest, "later.txt");

        const year = run(nushell, "ls | get modified | first | format date '%Y'");
        assert.equal(year, String(new Date().getFullYear()));
    });
});

describe("what a browser still cannot do", () => {
    it("explains that external commands need a process", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode("^echo hello");

        assert.equal(result.ok, false);
        assert.match(result.error, /External commands are not available/);
    });

    it("still loads the standard library, so `use std/assert` resolves", async () => {
        const nushell = await loadNushell();

        assert.equal(run(nushell, 'use std/assert; assert equal 2 2; "ok"'), "ok");
    });
});
