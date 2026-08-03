nushell-wasm
============

[Nushell](https://www.nushell.sh) 0.114.1 — the real engine crates, not a
reimplementation — compiled to WebAssembly, so a browser tab evaluates Nushell with
no server. **With a working filesystem:** `ls`, `open`, `save`, `cd`, `mkdir`, `cp`,
`mv`, `rm`, `touch`, `glob`, `du` and `mktemp` all run against a virtual filesystem
the host provides.

[**Try it →**](https://brandonzylstra.github.io/nushell-wasm/)

```nu
open servers.csv
| where region == "eu-west"
| to json
| save europe.json

open europe.json
```

Using it
--------

```sh
npm install
npm run build     # about 8 minutes cold; produces dist/nushell.wasm
npm test
npm run demo      # http://localhost:8787/demo/
```

The build needs [rustup](https://rustup.rs) (Homebrew's `rust` ships no wasm
targets), and a C compiler that can emit WebAssembly plus a WASI sysroot, because
SQLite is C and is compiled to WebAssembly alongside the Rust. On macOS that is
`brew install llvm wasi-libc`; elsewhere, clang and a sysroot from the
[wasi-sdk releases](https://github.com/WebAssembly/wasi-sdk/releases). The build
script finds them, or says exactly what is missing. Optionally
[binaryen](https://github.com/WebAssembly/binaryen) supplies `wasm-opt`, which takes
the module from 21 MB to 14 MB — 5 MB gzipped.

```js
import { createNushell } from "./runtime/nushell.js";

const nushell = await createNushell({
    wasm: new URL("./dist/nushell.wasm", import.meta.url),
    files: { "notes.md": "# hello\n", logs: { "monday.log": "ok\n" } },
});

nushell.runCode("ls | where type == file | get name");
// → { ok: true, output: "╭───┬───────────╮\n│ 0 │ notes.md  │\n╰───┴───────────╯\n" }

nushell.runCode('"written by nushell" | save note.txt');
nushell.readFile("note.txt"); // → "written by nushell"
```

Each `runCode` starts from a pristine engine — a `def` or a `let` from an earlier
call is deliberately out of scope for a later one, so a snippet that is silently
incomplete cannot appear to work here while failing under `nu -c`. The filesystem is
shared, so one snippet can `save` what the next one `open`s.

Evaluating a snippet is one uninterruptible call into WebAssembly, so on the calling
thread a slow one freezes the page. `createNushellWorker` takes the same arguments and
runs the engine in a Web Worker instead; every method returns a promise, and the
answers are identical. That is what the demo page uses.

```js
import { createNushellWorker } from "./runtime/nushell.js";

const nushell = await createNushellWorker({ wasm, files });
await nushell.runCode("ls | length");
await nushell.reset();      // back to the seed files, without recompiling
await nushell.terminate();
```

How it works
------------

The module targets **`wasm32-wasip1`**, not `wasm32-unknown-unknown`. That is the
whole trick. Rust's `std::fs` has no implementation on `wasm32-unknown-unknown`, so
`nu-command` cannot enable its `os` feature there and every filesystem command is
compiled out — which is why the previous build reported "external commands are not
available in the browser" for `ls`: the command was not registered, so the name fell
through to external dispatch, and the error described a subprocess problem that was
never the cause.

Two pieces make it work:

* **A patched `nu-command`.** Its filesystem commands are bundled into an `os`
  feature that also drags in crossterm, reedline, os_pipe, notify-debouncer-full and
  the `open` crate — none of which compile for WebAssembly, while everything the
  filesystem commands actually need does. `patches/` splits a `filesystem` feature
  back out of that bundle; `scripts/vendor-nu-command.sh` rebuilds
  `vendor/nu-command` from the crates.io source plus that patch. The one substantive
  change is `ls`, which hands its directory walk to `rayon::spawn` and then blocks on
  a channel — which never completes without threads — so on wasm it walks on the
  calling thread instead.

* **A host, in `runtime/nushell.js`.** WASI means every file operation arrives in
  JavaScript as a preview 1 call, which an in-memory filesystem answers. The host
  also supplies `$env` (including `PWD`, which the old build did not have at all) and
  keeps modification times.

There is no wasm-bindgen: a WASI module is instantiated by the WASI host, so the
boundary is three exported functions and a length-prefixed buffer.

Verifying
---------

The browser build and the local `nu` are pinned to the same 0.114.1 on purpose, and
the test suite exploits that: 149 of the 184 tests run a snippet in both and compare
byte for byte, filesystem and all. Every example on the demo page is one of them.

```sh
npm test
```

What a browser still cannot do
------------------------------

* **External commands** — no process to start.
* **Networking** — `http get` needs sockets.
* **Threads** — `par-each` cannot build a thread pool.
* **Directory sizes** — `ls` reports `0 B` for a directory; an in-memory filesystem
  has no blocks to count. Every other column matches a terminal.
* **`$nu`** — populating it reaches for `std::process::id()`, which traps. The
  visible consequence is that bare `use std` fails while `use std/assert` works.

License
-------

The crate is MIT or Apache-2.0, matching Nushell's own MIT license and the
Apache-2.0/MIT of the Rust ecosystem it builds on. `runtime/vendor/` and `vendor/`
hold third-party code under their own licenses.
