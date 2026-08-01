// The hand-written boundary between JavaScript and the module: one string in, one
// length-prefixed string out, and memory that has to be handed back.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { loadNushell } from "./support.js";

describe("the WebAssembly boundary", () => {
    it("round-trips text that is not ASCII", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode('"café ☕ — 日本語" | str length');

        assert.equal(result.ok, true);
        // `str length` counts bytes, so this also says the UTF-8 crossed the
        // boundary without being mangled into replacement characters.
        assert.equal(result.output.trimEnd(), "23");
    });

    it("returns non-ASCII output intact", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode('"→ ✓ ñ" | str reverse');

        assert.equal(result.output.trimEnd(), "ñ ✓ →");
    });

    it("survives output larger than a single memory page", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode("1..20000 | each { |n| $n } | to json");

        assert.equal(result.ok, true);
        assert.ok(result.output.length > 100000, `output was only ${result.output.length} bytes`);
    });

    it("reports a parse error without throwing", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode("[1 2 3");

        assert.equal(result.ok, false);
        assert.ok(result.error.length > 0);
        assert.equal(result.output, "");
    });

    it("reports a runtime error and keeps whatever was printed first", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode('print "before"; error make {msg: "stop"}');

        assert.equal(result.ok, false);
        assert.equal(result.output, "before\n");
        assert.match(result.error, /stop/);
    });

    it("stays usable over many runs", async () => {
        const nushell = await loadNushell();

        // Every run allocates an input buffer and a result buffer; if either leaked
        // or were released twice, a few hundred runs would show it.
        for (let index = 0; index < 300; index += 1) {
            const result = nushell.runCode(`${index} + 1`);
            assert.equal(result.output.trimEnd(), String(index + 1));
        }
    });

    it("takes the environment the host passes it", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode("$env | columns | sort | str join ' '");

        // `config` is the shell's own settings, which nu keeps in `$env` alongside
        // everything the process was started with.
        assert.equal(result.output.trimEnd(), "HOME PWD config");
    });

    it("exposes the shell's settings as data, and acts on changes to them", async () => {
        const nushell = await loadNushell();

        assert.equal(nushell.runCode("$env.config.table.mode").output.trimEnd(), "rounded");

        // Assigning to `$env.config` has to reach the real `Config`, not just the
        // record: this is a table drawn without its index column.
        const rendered = nushell.runCode(
            "$env.config.table.index_mode = 'never'\n[[a b]; [1 2]]",
        );
        assert.equal(rendered.ok, true, rendered.error);
        assert.ok(!rendered.output.includes("#"), "the index column is still there");
    });
});
