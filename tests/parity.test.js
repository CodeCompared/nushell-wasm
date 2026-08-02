// The test that matters most: every snippet here has to produce byte-identical
// output in the browser build and under the locally installed `nu`.
//
// Both are Nushell 0.114.1 on purpose. A snippet that works locally but not in a
// browser tab is exactly the failure this project exists to prevent, and eyeballing
// the two outputs will not catch a stray trailing newline.

import { strict as assert } from "node:assert";
import { describe, it, before, after } from "node:test";

import {
    loadNushell,
    localNushellVersion,
    removeDirectory,
    runLocalNushell,
    writeSeedFiles,
} from "./support.js";

const EXPECTED_VERSION = "0.114.1";

/// Snippets grouped by what they exercise. The filesystem group is new — before the
/// move to WASI none of those commands were even registered.
const SNIPPETS = {
    "structured data": [
        "[1 2 3] | math sum",
        "[[name age]; [alice 30] [bob 25]] | where age > 26",
        "{a: 1, b: 2} | to json",
        '"name,score\\nada,10\\ngrace,12" | from csv | to yaml',
        "1..5 | each { |number| $number * $number }",
        "[3 1 2] | sort",
        '["a" "b" "a"] | uniq --count',
        "[[a b]; [1 2] [3 4]] | select a",
        "[1 2 3 4] | reduce { |item, total| $total + $item }",
        // `str upcase` and `str downcase` were deprecated in 0.114 and warn on every
        // run; the spelled-out names are the ones to use.
        '"Nushell" | str uppercase | str reverse',
    ],
    language: [
        'def greet [name: string] { $"hello ($name)" }; greet world',
        'try { error make {msg: "boom"} } catch { |failure| $failure.msg }',
        'match 3 { 1 => "one", 3 => "three", _ => "other" }',
        "let numbers = [1 2 3]; $numbers | length",
        'module colors { export def red [] { "#ff0000" } }; use colors; colors red',
        "use std/assert; assert equal (1 + 1) 2; \"asserted\"",
        "$env.config.table.index_mode = 'never'; [[a b]; [1 2]]",
        "$env.config.table.mode = 'light'; [[a b]; [1 2]]",
        "mut total = 0; for n in 1..5 { $total += $n }; $total",
        "'user=ada id=7' | parse 'user={user} id={id}'",
        "[1MB 2sec 3.5 true] | each { describe }",
        "10MB + 512KB",
        "2hr + 30min | into string",
        "{server: {ports: [80 443]}} | upsert server.ports.1 8443 | to json",
    ],
    // Everything the demo page now shows off in "The shell, inspecting itself", plus
    // the neighbors of each one. `scope commands | length` is deliberately absent:
    // the two engines register different numbers of commands, which is the whole
    // point of the project rather than a bug, so only per-command questions can be
    // compared.
    introspection: [
        "module database { export-env { $env.TOKEN = 'abc' } }; overlay use database; $env.TOKEN",
        "module database { export-env { $env.TOKEN = 'abc' } }; overlay use database; overlay hide database; $env.TOKEN? | describe",
        "module colors { export def red [] { '#f00' } }; overlay use colors; overlay list",
        "def double [n: int] { $n * 2 }; view source double",
        'scope commands | where name == "ls" | select name category',
        "help commands | where name =~ '^str ' | get name | first 5",
        "[[a b]; [1 2]] | describe --detailed | get type",
        "[1 2 3] | metadata | columns",
        "$'(ansi red)stop(ansi reset)'",
        "ansi --list | where name == red | get code",
    ],
    "text and formats": [
        '"NAME   AGE\nada    36\ngrace  45" | detect columns',
        '"NAME   AGE\nada    36\ngrace  45" | detect columns | get NAME',
        "'<a><b>1</b></a>' | from xml | get content",
        "[[a b]; [1 2]] | to html --partial --no-color",
        '"https://example.com/a/b?q=1#top" | url parse',
        "{scheme: https, host: example.com, path: /x} | url join",
        '"nushell" | hash sha256',
        '"nushell" | encode base64 | decode base64 | decode utf-8',
        "1234567 | into string --group-digits",
        "(3661 * 1sec) | format duration min",
        "1234567b | format filesize MB",
        '"file{1,2}.txt" | str expand',
        "seq 1 5",
        "seq char a e",
        "[[id x]; [1 a]] | join ([[id y]; [1 b]]) id",
        "[1 2 3 4] | chunks 2",
        "[1 2 3] | zip [a b c]",
        "{a: {b: 1}} | flatten",
        "[[name]; [ada]] | enumerate",
    ],
    filesystem: [
        "ls | get name | sort",
        "ls | where type == file | select name size",
        "ls | where type == dir | get name",
        "open readme.md",
        "open readme.md --raw",
        "open servers.csv | where cpu > 3 | get name",
        "open settings.json | get theme",
        "open logs/monday.log | lines | length",
        "cd logs; ls | get name",
        "mkdir output; ls | where type == dir | get name",
        '"a note" | save note.txt; open note.txt --raw',
        '"more" | save --append readme.md; open readme.md --raw',
        "cp readme.md copy.md; open copy.md --raw",
        "mv readme.md renamed.md; ls | get name | sort",
        "rm servers.csv; ls | get name | sort",
        "touch fresh.txt; ls | where name == fresh.txt | get type",
        "glob **/*.log | each { path basename } | sort",
        "ls **/*.log | get name | sort",
        "open servers.csv | to json | save servers.json; open servers.json | length",
        "ls | where type == file | get size | math sum",
    ],
};

describe("parity with the local nu", () => {
    const version = localNushellVersion();
    const available = version !== null;

    before(function () {
        if (!available) {
            return;
        }
        assert.ok(
            version.includes(EXPECTED_VERSION),
            `the local nu is ${version}, but this build is pinned to ${EXPECTED_VERSION}; ` +
                "comparing against a different version proves nothing",
        );
    });

    for (const [group, snippets] of Object.entries(SNIPPETS)) {
        describe(group, () => {
            for (const snippet of snippets) {
                it(snippet, { skip: available ? false : "nu is not installed" }, async () => {
                    const nushell = await loadNushell();
                    const directory = writeSeedFiles();

                    try {
                        const browser = nushell.runCode(snippet);
                        const local = runLocalNushell(snippet, directory);

                        assert.ok(
                            local.ok,
                            `the local nu could not run this snippet: ${local.error}`,
                        );
                        assert.ok(
                            browser.ok,
                            `the WebAssembly build could not run this snippet: ${browser.error}`,
                        );
                        assert.equal(browser.output, local.output);
                    } finally {
                        removeDirectory(directory);
                    }
                });
            }
        });
    }
});
