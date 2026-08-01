// The examples the demo page shows, in the order it shows them.
//
// The filesystem group leads because it is what this build gained: on the previous
// `wasm32-unknown-unknown` build none of those commands were registered at all.

export const SEED_FILES = {
    "readme.md": "# nushell-wasm\n\nA real Nushell, in a browser tab.\n",
    "servers.csv":
        "name,cpu,memory,region\n" +
        "alpha,4,16,us-east\n" +
        "beta,8,64,eu-west\n" +
        "gamma,2,8,us-west\n" +
        "delta,16,128,eu-west\n",
    "settings.json":
        '{"theme":"dark","fontSize":14,"plugins":["nu-plugin-formats","nu-plugin-query"]}',
    logs: {
        "monday.log": "start\nok\nok\nfailed: timeout\nok\n",
        "tuesday.log": "start\nok\nok\nok\n",
    },
};

export const PLAYGROUND = `ls | where type == file | select name size`;

export const GROUPS = [
    {
        title: "The filesystem",
        blurb:
            "These are Nushell's own commands, not shims. They work because the module " +
            "targets WASI, where Rust's std::fs has an implementation — the host below " +
            "answers every read and write.",
        examples: [
            { label: "List the directory", source: "ls" },
            { label: "Only the files, sorted by size", source: "ls | where type == file | sort-by size --reverse | select name size" },
            { label: "Open a CSV as a table", source: "open servers.csv" },
            { label: "Query it", source: "open servers.csv | where memory > 16 | select name region" },
            { label: "Open JSON and reach into it", source: "open settings.json | get plugins" },
            { label: "Write a file, then read it back", source: `open servers.csv\n| where region == "eu-west"\n| to json\n| save europe.json\n\nopen europe.json` },
            { label: "Make a directory and move a file into it", source: "mkdir archive\ncp readme.md archive/readme.md\nls archive" },
            { label: "Walk into a subdirectory", source: "cd logs\nls | get name" },
            { label: "Glob for files", source: "glob **/*.log | each { path basename }" },
            { label: "Count failures across the logs", source: `glob **/*.log\n| each { |file| open $file | lines | where $it =~ "failed" | length }\n| math sum` },
        ],
    },
    {
        title: "Structured data",
        blurb:
            "Nushell's whole point: everything is a table, and the pipeline carries " +
            "typed values rather than text.",
        examples: [
            { label: "A table literal", source: "[[name, role]; [ada, engineer] [grace, admiral] [alan, theorist]]" },
            { label: "Filter and sort", source: "[[name, score]; [ada, 91] [grace, 99] [alan, 87]]\n| where score > 88\n| sort-by score --reverse" },
            { label: "Group and count", source: "open servers.csv | group-by region | transpose region servers | update servers { length }" },
            { label: "Reduce", source: "[1 2 3 4 5] | reduce { |item, total| $total + $item }" },
            { label: "Records", source: "{name: nushell, version: 0.114.1, wasm: true} | transpose key value" },
            { label: "Count the distinct", source: "open servers.csv | get region | uniq --count" },
        ],
    },
    {
        title: "Format conversion",
        blurb: "Every from/to converter is compiled in.",
        examples: [
            { label: "CSV to YAML", source: "open servers.csv | to yaml" },
            { label: "JSON to a table", source: `'[{"id":1,"tag":"a"},{"id":2,"tag":"b"}]' | from json` },
            { label: "Table to TOML", source: "{server: {host: localhost, port: 8080}} | to toml" },
            { label: "Round-trip through nuon", source: "[[a b]; [1 2]] | to nuon | from nuon" },
        ],
    },
    {
        title: "The language",
        blurb: "Closures, typed signatures, modules, pattern matching, error handling.",
        examples: [
            { label: "A custom command", source: `def greet [name: string, --loud] {\n    let greeting = $"hello ($name)"\n    if $loud { $greeting | str upcase } else { $greeting }\n}\n\ngreet nushell --loud` },
            { label: "Closures", source: "let double = { |n| $n * 2 }\n1..5 | each $double" },
            { label: "Pattern matching", source: `def describe [value] {\n    match $value {\n        0 => "zero",\n        $n if $n < 0 => "negative",\n        _ => "positive",\n    }\n}\n\n[-3 0 7] | each { describe $in }` },
            { label: "Modules", source: `module math_extra {\n    export def cube [n: int] { $n ** 3 }\n}\n\nuse math_extra\n1..4 | each { math_extra cube $in }` },
            { label: "Errors are values", source: `try {\n    error make {msg: "something went wrong"}\n} catch { |failure|\n    $"caught: ($failure.msg)"\n}` },
            { label: "The standard library", source: `use std/assert\n\nassert equal (1 + 1) 2\nassert greater 10 3\n"both assertions held"` },
        ],
    },
    {
        title: "Strings, math, dates",
        blurb: "The everyday commands.",
        examples: [
            { label: "String handling", source: `"  Nushell in the browser  "\n| str trim\n| split words\n| each { str capitalize }\n| str join " "` },
            { label: "Regular expressions", source: `["2026-07-31" "not a date" "2024-01-01"]\n| where $it =~ '^\\d{4}-\\d{2}-\\d{2}$'` },
            { label: "Math", source: "[12 7 3 42 19] | math avg\n[12 7 3 42 19] | math max" },
            { label: "Dates", source: `"2026-07-31" | into datetime | format date "%A, %B %-d, %Y"` },
            { label: "Filesizes are a type", source: "ls | where type == file | get size | math sum | into string" },
        ],
    },
];
