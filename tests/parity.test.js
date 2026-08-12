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
    // SQLite's own C, compiled for wasm alongside the Rust. The database files live
    // on the same virtual filesystem as everything else, so these compare byte for
    // byte against a real sqlite3 on disk under the local `nu`.
    sqlite: [
        "open servers.csv | into sqlite s.db --table-name servers; open s.db | query db 'select name from servers order by name'",
        "open servers.csv | into sqlite s.db --table-name servers; open s.db | query db 'select count(*) as n from servers'",
        "open servers.csv | into sqlite s.db --table-name servers; open s.db | query db 'select region, sum(cpu) as cpus from servers group by region order by region'",
        "open servers.csv | into sqlite s.db --table-name servers; open s.db | query db 'select name from servers where region = :region' --params {region: eu-west}",
        "open servers.csv | into sqlite s.db --table-name servers; open s.db | schema | get tables.servers.columns | select name type",
        "open servers.csv | into sqlite s.db --table-name servers; ls | where name == s.db | get size",
        "[[a b]; [1 2]] | into sqlite s.db; open s.db | query db 'select a + b as total from main'",
        // The in-memory store. Every one of these failed with "no such table" until
        // one connection to it was held open for the module's lifetime.
        "stor create --table-name t --columns {a: int}; stor open | query db 'select name from sqlite_master'",
        "stor create --table-name t --columns {a: int}; stor insert --table-name t --data-record {a: 1}; stor open | query db 'select a from t'",
        "stor create --table-name t --columns {a: int}; stor insert --table-name t --data-record {a: 1}; stor insert --table-name t --data-record {a: 2}; stor open | query db 'select sum(a) as total from t'",
        "stor create --table-name t --columns {a: int}; stor reset; stor open | query db 'select count(*) as n from sqlite_master'",
        "stor create --table-name t --columns {name: str, age: int}; stor insert --table-name t --data-record {name: ada, age: 36}; stor open | query db 'select * from t'",
    ],
    filesystem: [
        "ls | get name | sort",
        "ls | where type == file | select name size",
        "ls | where type == dir | get name",
        // The size of a directory, which this build reported as `0 B` until
        // 2026-08-12 because an in-memory filesystem has no blocks to count. The host
        // now reports what the reader's own platform would, so these are held to the
        // same byte-for-byte standard as everything else. The last two matter most:
        // one directory whose entry count changes under the test, and one that is
        // empty, which is the boundary the formula is anchored at.
        "ls | where type == dir | get size",
        "ls logs | length",
        "mkdir counted; touch counted/a counted/b counted/c; ls | where name == counted | get size.0",
        "mkdir hollow; ls | where name == hollow | get size.0",
        // `ls` reports the size the platform keeps on the directory itself, which is
        // why Windows shows 0 there and is not wrong to. Nushell's answer to wanting
        // the contents added up is `--du`, and it agrees byte for byte here.
        "ls --du | where type == dir | get size",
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
