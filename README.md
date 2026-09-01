nushell-wasm
============

[Nushell](https://www.nushell.sh) 0.115.1 — the real engine crates, not a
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

### Vendoring the build

`dist/nushell.wasm` and `runtime/` are **one artifact in two places**. The module
imports a `nushell` namespace that only this runtime supplies, so a mismatched pair
does not merely misbehave — it fails to instantiate, with
`Import #0 module="nushell": module is not an object or function`.

Every build therefore writes `dist/VENDORED.json` naming the commit both halves came
from, whether the tree was clean at the time, and a digest of each:

```json
{
  "commit": "e62a4fdff3038cd5b713ebb62fca3dc0ded44489",
  "tree": "clean",
  "wasm":    { "bytes": 14481382, "sha256": "2f67fc9a…" },
  "runtime": { "files": 15,       "sha256": "3bec847c…" }
}
```

Copy it alongside the two halves. To check a vendored copy still matches:

```sh
find runtime -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256
```

`"tree": "dirty"` means the build came from a working tree with uncommitted changes,
so the commit names where it started rather than what it is. The build says so when
it happens.

### If you instantiate the module yourself

The module is not a pure WASI reactor. Besides `wasi_snapshot_preview1` it imports a
**`nushell`** namespace holding `http_round_trip` and `http_take_answer`, which is how
the HTTP commands reach the host. A host that supplies only the WASI imports will fail
at instantiation with a `LinkError` naming one of those two — so vendor
`runtime/http.js` along with `runtime/engine.js`, and it is handled for you.

For a host that wants everything except HTTP, two stubs are enough, and the commands
then report the reason rather than the module failing to load:

```js
let reason = new TextEncoder().encode("this host does not support HTTP requests");

const imports = {
    nushell: {
        // 1 means "what follows is why there is no response", not a response.
        http_round_trip(_origin, _originLength, _request, _requestLength, failed) {
            new DataView(memory.buffer).setUint32(failed, 1, true);
            return reason.length;
        },
        http_take_answer(destination, length) {
            new Uint8Array(memory.buffer, destination, length).set(reason);
        },
    },
};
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

  The same patch splits an `http` feature out of `network`, which likewise bundles
  the HTTP commands with a name resolver that wants libc and an update checker with
  no business in a browser. It also replaces the tail of ureq's connector chain — the
  SOCKS hop, the TCP socket, the TLS on top — with a transport that hands the finished
  request to the host and replays the answer back. Everything above the transport is
  Nushell's own: redirects, gzip, header parsing, content-type sniffing.

* **A host, in `runtime/engine.js`.** WASI means every file operation arrives in
  JavaScript as a preview 1 call, which an in-memory filesystem answers. The host
  also supplies `$env` (including `PWD`, which the old build did not have at all) and
  keeps modification times. `runtime/http.js` is the other half: a round trip that
  genuinely blocks, which is synchronous `XMLHttpRequest` in a browser worker and
  `Atomics.wait` against a helper thread under Node.

There is no wasm-bindgen: a WASI module is instantiated by the WASI host, so the
boundary is three exported functions and a length-prefixed buffer, plus one imported
`nushell` namespace holding the two functions the HTTP transport calls.

Verifying
---------

The browser build and the local `nu` are pinned to the same 0.115.1 on purpose, and
the test suite exploits that: 149 of the 197 tests run a snippet in both and compare
byte for byte, filesystem and all. Every example on the demo page is one of them.

```sh
npm test
```

What a browser still cannot do
------------------------------

* **External commands** — no process to start.
* **Threads** — `par-each` cannot build a thread pool.
* **Cross-origin HTTP** — `http get` works, but a browser will not let a page read a
  response from another site unless that site sends `Access-Control-Allow-Origin`.
  `api.github.com` does; most do not. This is the one place where running a snippet
  locally does not predict the browser, and nothing on this side can change it. On a
  page's main thread the commands do not work at all — use `createNushellWorker`.
* **Your own files** — the virtual filesystem lasts for the lifetime of the page.
  Nothing on your machine is readable, and nothing you write survives a reload. Both
  could change; see [docs/filesystem-backends.md](docs/filesystem-backends.md).
* **`$nu`** — populating it reaches for `std::process::id()`, which traps. The
  visible consequence is that bare `use std` fails while `use std/assert` works.

License
-------

The crate is MIT or Apache-2.0, matching Nushell's own MIT license and the
Apache-2.0/MIT of the Rust ecosystem it builds on. `runtime/vendor/` and `vendor/`
hold third-party code under their own licenses.
