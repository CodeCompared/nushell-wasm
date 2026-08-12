// Nushell's error reports, compared against the local `nu`.
//
// These are worth their own file because they are worth their own guarantee. The
// report — the message, the underlined span, the "did you mean", the help line — is
// one of the things people switch to Nushell for, and this build used to throw all
// of it away and hand back the Rust `Debug` form of a struct instead. Now it renders
// through `nu_protocol::format_cli_error`, the same call the binary makes, and these
// tests say the result is not merely similar.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
    loadNushell,
    localNushellVersion,
    removeDirectory,
    runLocalNushell,
    stripAnsi,
    writeSeedFiles,
} from "./support.js";

const available = localNushellVersion() !== null;

/// The escape character, spelled out: a literal one in source is invisible.
const ESCAPE = String.fromCharCode(27);

/// Errors whose whole report has to match, character for character.
///
/// Anything naming an absolute path is excluded on purpose: the browser is in
/// /home/user and the local `nu` is in a temporary directory, so those two can never
/// agree on the text and agreeing on it would prove nothing.
const IDENTICAL = [
    "[1 2 3",
    "1 + 'two'",
    'error make {msg: "custom failure"}',
    "[1 2 3] | get 99",
    "def f [x: int] { $x }; f 'not an int'",
    "$env.NOT_SET",
    "[[name score]; [ada 91]] | where scor > 50",
    "{a: 1} | get b",
    "let x = 1; $x = 2",
    "[1 2] | first 1 2 3",
    // A mistyped command name. These reach the stub `run-external`, which used to
    // answer every one of them with a paragraph about subprocesses; they now go
    // through Nushell's own search and come back with its own words. The three are
    // the three branches of that search: a fuzzy match, a command that lives in a
    // module, and a name that matches another command's search terms.
    "strlength",
    "sqrt 4",
    "'1' | fromjson",
];

describe("error reports", () => {
    for (const snippet of IDENTICAL) {
        it(snippet, { skip: available ? false : "nu is not installed" }, async () => {
            const nushell = await loadNushell();
            const directory = writeSeedFiles();

            try {
                const browser = nushell.runCode(snippet);
                const local = runLocalNushell(snippet, directory);

                assert.equal(local.ok, false, "the local nu was supposed to fail here");
                assert.equal(browser.ok, false, "the browser build was supposed to fail here");
                assert.equal(browser.error.trimEnd(), local.error.trimEnd());
            } finally {
                removeDirectory(directory);
            }
        });
    }

    it("reports a lazy stream's failure as a failure, not as output", async () => {
        const nushell = await loadNushell();

        // `where` on a column that is not there builds its stream without complaint;
        // the error only happens when the table renderer pulls on it. Folding that
        // into the rendered text would report a failed run as a successful one whose
        // output happens to look like an error.
        const result = nushell.runCode("[[name score]; [ada 91]] | where scor > 50");

        assert.equal(result.ok, false);
        assert.match(result.error, /did you mean 'score'\?/);
        assert.equal(result.output, "");
    });

    it("keeps whatever was printed before the failure", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode('print "first"; print "second"; error make {msg: "stop"}');

        assert.equal(result.ok, false);
        assert.equal(result.output, "first\nsecond\n");
    });

    it("names the file the browser is actually in", async () => {
        const nushell = await loadNushell();
        const result = nushell.runCode("open no-such-file.txt");

        assert.equal(result.ok, false);
        assert.match(result.error, /nu::shell::io::file_not_found/);
        assert.match(result.error, /'\/home\/user\/no-such-file\.txt' does not exist/);
    });
});

describe("colored output", () => {
    it("adds escapes and changes nothing else", async () => {
        const plain = await loadNushell();
        const colored = await loadNushell(undefined, { color: true });

        // The demo page runs the engine with color on. This is what says the parity
        // the rest of the suite proves for the uncolored form still describes the
        // page: coloring adds escapes to the same text, it does not reflow it.
        for (const snippet of [
            "ls | where type == file | select name size",
            "[[a b]; [1 2] [3 4]]",
            "{a: 1} | to yaml",
            "open servers.csv | where cpu > 3",
        ]) {
            assert.equal(
                stripAnsi(colored.runCode(snippet).output),
                plain.runCode(snippet).output,
                snippet,
            );
        }
    });

    it("colors the table gridlines and leaves the values alone", async () => {
        const colored = await loadNushell(undefined, { color: true });
        const output = colored.runCode("[[a]; [1]]").output;

        // Bright black is what Nushell asks for for separators — the gray gridlines.
        assert.ok(output.includes(ESCAPE + "[90m"), "the gridlines are not colored");
        assert.ok(output.includes(ESCAPE + "[0m"), "nothing resets the color");
    });

    it("is off unless the host asks for it", async () => {
        const plain = await loadNushell();

        assert.ok(!plain.runCode("[[a]; [1]]").output.includes(ESCAPE));
    });
});
