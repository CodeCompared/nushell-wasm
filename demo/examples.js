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
            // `--force` is not decoration: `save` refuses to clobber an existing
            // file, exactly as it does in a terminal, so without it this example
            // errors the second time anyone presses Run.
            { label: "Write a file, then read it back", source: `open servers.csv\n| where region == "eu-west"\n| to json\n| save --force europe.json\n\nopen europe.json` },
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
            { label: "Join two tables on a key", source: `open servers.csv\n| select name region\n| join ([[region, owner]; [us-east, ada] [eu-west, grace] [us-west, alan]]) region` },
            // The argument for structured data made in one example: text that only
            // looks like a table becomes one, and then it can be queried.
            { label: "Aligned text becomes a table", source: `"NAME        READY   STATUS    RESTARTS\nweb-7d4d    1/1     Running   0\ncache-2b1   1/1     Running   3\nworker-9f   0/1     Pending   0"\n| detect columns\n| where STATUS == Running\n| get NAME` },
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
            // `--pretty` pads the cells so the columns line up. Without it `to md`
            // emits the minimum a Markdown parser accepts, which renders the same and
            // is unreadable in the source — which is the form anyone looking at this
            // example is actually going to copy.
            { label: "Markdown out", source: "open servers.csv | select name region | to md --pretty" },
            { label: "XML in", source: `'<config><server host="localhost"><port>8080</port></server></config>'\n| from xml\n| get content` },
            { label: "HTML out", source: "open servers.csv | select name region | to html --partial --no-color" },
        ],
    },
    {
        title: "SQLite",
        blurb:
            "A real SQLite — its own C, compiled to WebAssembly next to the Rust — " +
            "reading and writing database files on the same virtual filesystem as " +
            "everything above. Each example rebuilds what it needs, so any of them can " +
            "be run on its own, in any order, twice.",
        examples: [
            { label: "A table becomes a database file", source: `rm --force servers.db\nopen servers.csv | into sqlite servers.db --table-name servers\n\nls | where name == servers.db | select name size` },
            { label: "Ask it in SQL", source: `rm --force servers.db\nopen servers.csv | into sqlite servers.db --table-name servers\n\nopen servers.db\n| query db "select name, cpu from servers where cpu > 3 order by cpu desc"` },
            { label: "Aggregate", source: `rm --force metrics.db\n[[page, seconds]; [/index, 12] [/docs, 47] [/index, 30]]\n| into sqlite metrics.db --table-name visits\n\nopen metrics.db\n| query db "select page, count(*) as visits, sum(seconds) as total from visits group by page order by total desc"` },
            // Parameters rather than string interpolation — the same reason as anywhere
            // else, and `query db` takes them as an ordinary record.
            { label: "Parameters, not string building", source: `rm --force servers.db\nopen servers.csv | into sqlite servers.db --table-name servers\n\nopen servers.db\n| query db "select name, cpu from servers where region = :region" --params {region: eu-west}` },
            { label: "The schema is data too", source: `rm --force servers.db\nopen servers.csv | into sqlite servers.db --table-name servers\n\nopen servers.db | schema | get tables.servers.columns | select name type` },
            // `stor` keeps its tables in memory rather than in a file. It needs one
            // connection held open for the module's lifetime — see SCRATCH_DATABASE in
            // src/lib.rs — without which every command saw an empty database.
            { label: "A scratch table, with no file at all", source: `stor reset\nstor create --table-name visits --columns {page: str, seconds: int}\nstor insert --table-name visits --data-record {page: /index, seconds: 12}\nstor insert --table-name visits --data-record {page: /docs, seconds: 47}\n\nstor open | query db "select page, seconds from visits order by seconds desc"` },
        ],
    },
    {
        title: "The network",
        blurb:
            "Nushell's own http commands, driving the same ureq a terminal drives. " +
            "What is missing in a browser is the socket underneath it, so the page " +
            "hands the finished request to the browser and replays the answer back. " +
            "These need a live connection, and they only reach hosts that allow a page " +
            "to read them — api.github.com does; most do not. A proxy would lift that, " +
            "and this page chooses not to run one.",
        needsNetwork: true,
        examples: [
            // The one that sells it: a remote API treated as a spreadsheet.
            {
                label: "A remote API is a table",
                source: `http get https://api.github.com/repos/nushell/nushell/releases\n| select tag_name published_at\n| first 5`,
            },
            {
                label: "So the rest of the language applies to it",
                source: `http get https://api.github.com/repos/nushell/nushell/releases\n| select tag_name published_at\n| upsert published_at { into datetime | format date "%B %-d, %Y" }\n| first 5`,
            },
            // `http get` parses by content type the same way `open` parses by
            // extension, which is why nothing above had to say "from json".
            {
                label: "Nothing above said `from json`",
                source: `http get https://api.github.com/repos/nushell/nushell\n| select full_name language stargazers_count\n| transpose field value`,
            },
            {
                label: "The whole response, when you want it",
                source: `http get --full https://api.github.com/repos/nushell/nushell | get status`,
            },
            {
                label: "A failure is a value like any other",
                source: `try {\n    http get https://api.github.com/repos/nushell/does-not-exist\n} catch { |failure|\n    $"the API said: ($failure.msg)"\n}`,
            },
        ],
    },
    {
        title: "The language",
        blurb: "Closures, typed signatures, modules, pattern matching, error handling.",
        examples: [
            { label: "A custom command", source: `def greet [name: string, --loud] {\n    let greeting = $"hello ($name)"\n    if $loud { $greeting | str uppercase } else { $greeting }\n}\n\ngreet nushell --loud` },
            { label: "Closures", source: "let double = { |n| $n * 2 }\n1..5 | each $double" },
            { label: "Pattern matching", source: `def describe [value] {\n    match $value {\n        0 => "zero",\n        $n if $n < 0 => "negative",\n        _ => "positive",\n    }\n}\n\n[-3 0 7] | each { describe $in }` },
            { label: "Modules", source: `module math_extra {\n    export def cube [n: int] { $n ** 3 }\n}\n\nuse math_extra\n1..4 | each { math_extra cube $in }` },
            { label: "Errors are values", source: `try {\n    error make {msg: "something went wrong"}\n} catch { |failure|\n    $"caught: ($failure.msg)"\n}` },
            { label: "The standard library", source: `use std/assert\n\nassert equal (1 + 1) 2\nassert greater 10 3\n"both assertions held"` },
            { label: "Variables are immutable unless you say otherwise", source: `mut total = 0\nfor number in 1..5 {\n    $total += $number\n}\n$total` },
            { label: "Custom commands document themselves", source: `# Greet someone by name.\ndef greet [\n    name: string      # who to greet\n    --loud            # shout it\n] {\n    $"hello ($name)"\n}\n\nhelp greet` },
            {
                label: "When something goes wrong",
                // Deliberately broken. Nushell's error reports — the underlined span,
                // the help line — are one of the reasons people switch, and the only
                // way to show one is to cause one.
                expectFailure: true,
                source: `[[name, score]; [ada, 91]] | where scor > 50`,
            },
        ],
    },
    {
        title: "Types and units",
        blurb:
            "Values carry their type through the pipeline, and sizes and durations " +
            "are types rather than numbers that happen to be next to a unit.",
        examples: [
            { label: "Everything has a type", source: `[1 "two" 3.5 true 2026-07-31 1MB 90sec [1 2] {a: 1}]\n| each { describe }` },
            { label: "Filesizes do arithmetic", source: "10MB + 512KB\n1GB / 8\n(4MB > 4000KB)" },
            { label: "So do durations", source: `2hr + 30min\n1day / 3\n(90sec | into duration)` },
            { label: "Conversions are explicit", source: `"42" | into int\n1699_000_000 | into datetime | format date "%Y-%m-%d"\n0x[68 69] | decode utf-8` },
            { label: "Ranges and generators", source: "1..10 | where ($it mod 3) == 0\nseq char a e\n(generate {|n| if $n <= 20 { {out: $n, next: ($n * 2)} }} 1)" },
            { label: "The shell's own settings are data", source: `$env.config.table.mode = "light"\n$env.config.table.index_mode = "never"\n\n[[server, region]; [alpha, us-east] [beta, eu-west]]` },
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
            { label: "Parse text into structure", source: `["user=ada id=7 role=admin" "user=grace id=12 role=owner"]\n| parse "user={user} id={id} role={role}"\n| into int id` },
            { label: "Cell paths reach in and back out", source: `let config = {server: {host: localhost, ports: [80 443]}}\n$config.server.ports.1\n$config | upsert server.host "example.com" | to json` },
            { label: "URLs come apart and go back together", source: `"https://www.nushell.sh/book/pipelines.html?lang=en#tables" | url parse\n\n{scheme: https, host: example.com, path: /search, params: {q: nushell}} | url join` },
            { label: "Hashes and encodings", source: `"nushell" | hash sha256\n"nushell" | encode base64\n"bnVzaGVsbA==" | decode base64 | decode utf-8` },
            { label: "Numbers and units, printed for people", source: `1234567 | into string --group-digits\n(3661 * 1sec) | format duration min\n1234567b | format filesize MB` },
            { label: "Sequences", source: `seq 1 5\nseq char a e` },
        ],
    },
    {
        title: "The shell, inspecting itself",
        blurb:
            "Nushell's scope, its command list, its overlays, and even its colors are " +
            "ordinary values. You query the shell with the shell.",
        examples: [
            // Overlays are the reason people stop reaching for `source activate` and
            // subshells: a module's environment goes on and comes back off in place.
            {
                label: "An overlay brings an environment with it",
                source: `module database {\n    export-env { $env.DATABASE_URL = "postgres://localhost/dev" }\n    export def status [] { $"using ($env.DATABASE_URL)" }\n}\n\noverlay use database\nstatus`,
            },
            {
                label: "And it comes back off again",
                source: `module database {\n    export-env { $env.DATABASE_URL = "postgres://localhost/dev" }\n}\n\noverlay use database\noverlay hide database\n\n$env.DATABASE_URL? | describe`,
            },
            { label: "Read a command's source back", source: `def "greet person" [name: string] {\n    $"hello ($name)"\n}\n\nview source "greet person"` },
            { label: "The command list is a table", source: `help commands\n| where name =~ '^str '\n| select name category\n| first 5` },
            // The page renders escapes, so this prints as six colored blocks rather
            // than as the escapes themselves.
            { label: "The colors are values", source: `[red green yellow blue magenta cyan]\n| each { |color| $"(ansi $color)████(ansi reset) ($color)" }\n| str join (char newline)` },
            { label: "What is in the pipeline", source: `[[a b]; [1 2]] | describe --detailed | get type\n[1 2 3] | metadata | columns` },
        ],
    },
];
