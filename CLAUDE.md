nushell-wasm — Project Context
==============================

What This Is
------------

Nushell 0.114.1's own engine crates compiled to WebAssembly, so a real Nushell evaluates
snippets in a browser tab with no server — **with a working filesystem**.

Seeded 2026-07-31 from `~/Projects/RubyCompared/tools/nushell-wasm/`, which is what
CodeCompared.To shipped at the time.

Both founding goals are done:

1. **A filesystem** — `ls`, `open`, `save`, `cd`, `mkdir`, `cp`, `mv`, `rm`, `touch`,
   `glob`, `du` and `mktemp` all run. 13 filesystem commands, where the seed had 1.
2. **A standalone demo page** — `demo/`, published by `.github/workflows/demo.yml`.

---

🚨 The Governing Principle — REAL FIX over WORKAROUND
----------------------------------------------------

> "I don't think the priority should be given to JS-based solutions. It's better to have
> as much as is possible (or at least practical) in the WASM build. I only used JS
> solutions for zsh-wasm because there were some things that were either impossible or
> impractical to do in the WASM build, and JS was a workaround. We need to prefer a REAL
> FIX over a WORKAROUND!"

Honored: nothing is shimmed in Nushell script or reimplemented in JavaScript. `ls` is
`nu_command::Ls`. The JavaScript that exists is a *host*, not a substitute — under WASI
the filesystem is necessarily on the other side of the boundary, exactly as MEMFS would
be under Emscripten.

---

How The Filesystem Was Won
--------------------------

The old build targeted `wasm32-unknown-unknown`, where `std::fs` has no implementation,
so `nu-command` could not enable its **`os` feature** and every filesystem command was
compiled out. It now targets **`wasm32-wasip1`**, where `std::fs` works.

🚨 **The old error message lied about the cause** — worth remembering, because it cost a
previous session the right diagnosis. Because `ls` was not registered, the name fell
through to *external* dispatch and `src/run_external_command.rs` reported "External
commands are not available in the browser — this Nushell runs as WebAssembly and cannot
start a process." That reads like a policy decision about subprocesses. It was a missing
command.

`src/run_external_command.rs` is still a deliberate stub and must stay: without *some*
`run-external` decl, `nu_engine::compile` fails with `RunExternalNotFound` on any
external call — which broke `use std/assert`, because std's own `@example` attributes
parse as external calls.

That stub no longer answers every unresolved name with the subprocess paragraph. It
first asks Nushell the same question a terminal asks, so **`strlength` now prints
"Command `strlength` not found. Did you mean `length`?", byte for byte what a terminal
prints**, and `sqrt 4` points at `math sqrt`. Only a name the search has nothing to say
about is treated as a call out to a program. The search is Nushell's own — the patch
lifts `command_not_found` out of the `os`-gated module it shares with the subprocess
launcher — so there is nothing here reimplementing it.

One case is told apart deliberately: if the name is *already* a command in this shell,
only the caret that forces external dispatch could have sent it here, so `^echo hello`
gets the subprocess explanation rather than Nushell's own confusing answer for that
case ("Command `echo` not found. Did you mean `echo`?"). `^grep` and a mistyped `grep`
remain indistinguishable — the caret leaves no trace in the call, which `ast` confirms —
and there the suggestion wins.

### Retargeting alone was not enough

`nu-command`'s `os` feature is one lump. Measured, not assumed — `cargo check --target
wasm32-wasip1` over every dependency it pulls in:

| fails to build for wasm                                                          | builds fine                                                               |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| crossterm, os_pipe, `open`, notify-debouncer-full, fd-lock (reedline), uu_whoami | uu_cp, uu_mkdir, uu_mktemp, uu_mv, uu_touch, uucore, filetime, which, nix |

So the filesystem commands were never the problem; they were bundled with a terminal and
a subprocess launcher that are. `patches/nu-command-0.114.1-browser.patch`
splits a `filesystem` feature back out of `os`, and `scripts/vendor-nu-command.sh`
rebuilds `vendor/nu-command` from the crates.io source plus that patch.
`[patch.crates-io]` in `Cargo.toml` points at it. **`vendor/` is generated and
gitignored — edit the patch, never the tree**, then `scripts/vendor-nu-command.sh
--regenerate`.

🚨 **The crates.io tarball for nu-command uses CRLF for its Rust sources.** Editing with
anything that normalizes line endings rewrites every line and turns a 650-line patch into
a 5,700-line one that then fails to apply. `.gitattributes` marks `patches/*.patch` as
`-text` for the same reason.

The one substantive change in the patch is **`ls`**, which builds a rayon pool and hands
its directory walk to `rayon::spawn` while the calling thread blocks on a channel. With
no threads the pool cannot be built and the spawned work would never run, so on wasm the
walk happens on the calling thread. Output order is unaffected: without `--threads`,
`read_dir` already sorts.

### The JS boundary changed

wasm-bindgen is gone. A WASI module is instantiated by the WASI host, so the boundary is
now `src/boundary.rs` — `nushell_allocate`, `nushell_run`, `nushell_release`, and a
length-prefixed buffer. `runtime/engine.js` is the host: it mounts an in-memory
filesystem over `@bjorn3/browser_wasi_shim` (vendored into `runtime/vendor/`), passes
`$env` in — including `PWD`, which used to not exist at all — and keeps modification
times, which the shim otherwise reports as the Unix epoch for every file.

**Two hosts run that engine**, both exported from `runtime/nushell.js`.
`createNushell` runs it on the calling thread and `runCode` returns its answer;
`createNushellWorker` runs it in a Web Worker and every method returns a promise.
The demo page uses the worker, so a slow snippet no longer freezes the tab — and
because `Atomics.wait` and synchronous `XMLHttpRequest` are both forbidden on a
browser's main thread, the worker is the only place `par-each` or `http get` could
ever work. `tests/worker.test.js` holds the two hosts to identical output.

---

Layout
------

```
src/            the crate: boundary.rs, print_command.rs, run_external_command.rs
patches/        the nu-command feature split (read its header first)
scripts/        build.sh, vendor-nu-command.sh, vendor-wasi-shim.sh, serve.mjs
runtime/        engine.js (the WASI host), worker.js, nushell.js (the entry), vendored shim
demo/           the standalone page
tests/          support.js plus five test files
vendor/, dist/  generated, gitignored
```

---

Building and Testing
--------------------

```sh
npm install
npm run build     # ~8 min cold, seconds warm; produces dist/nushell.wasm
npm test
npm run demo      # http://localhost:8787/demo/
```

🚨 **Homebrew's `rust` will NOT work** — it ships no wasm std, and `/opt/homebrew/bin`
precedes `~/.cargo/bin` on PATH, so even invoking rustup's `cargo` by absolute path picks
up Homebrew's `rustc` and fails with `can't find crate for 'core'` — which looks like a
missing target rather than the PATH problem it is. `scripts/build.sh` puts `~/.cargo/bin`
first for you.

🚨 **A C compiler that can emit wasm is now required** — `brew install llvm wasi-libc`.
SQLite is C, and it is compiled to WebAssembly beside the Rust. Apple's `/usr/bin/clang`
cannot name `wasm32` as a target at all, and the WASI headers live nowhere on a stock
Mac. `scripts/build.sh` looks in the usual places (override with `WASM_CC` and
`WASI_SYSROOT`), proves the pair works with a one-line probe compile, and prints what to
install rather than failing eighty crates deep. CI takes the sysroot from the pinned
[wasi-sdk release](https://github.com/WebAssembly/wasi-sdk/releases); Ubuntu's own
`wasi-libc` package will not do, because it installs `/usr/include/wasm32-wasi` instead
of a sysroot and clang will not find that under `--target=wasm32-wasip1`.

🚨 **Disk was at 98% (25 GiB free) on 2026-07-31.** `target/` reaches about 2.2 GB. Check
`df -h` before a cold build.

`wasm-opt -Os` (binaryen, optional) takes the module from 21 MB to 13 MB — 4.5 MB
gzipped.

---

Verifying — Diff Against Local nu
---------------------------------

The browser build and the local `nu` are pinned to the **same** 0.114.1 deliberately:
that is what makes a local run predictive. The suite exploits it — **149 of 197 tests run a
snippet in both engines and compare byte for byte**, filesystem and SQLite included, seeded
from the same files. `tests/demo.test.js` does it for every example on the demo page, so the page
cannot drift into showing something a terminal would not print.

- **Never verify by clicking Run and eyeballing.** Add the snippet to `tests/parity.test.js`.
- Do not batch-click in a backgrounded tab — `setTimeout` gets clamped to ~1s, which looks
  exactly like a hung runtime.
- Watch for deprecations: `str upcase`/`str downcase` were deprecated in 0.114 and warn on
  every run; use `str uppercase`/`str lowercase`.

One divergence is known and deliberate, and it is recorded in the tests:

- **Directory sizes.** `ls` reports a directory as `0 B`; an in-memory filesystem has no
  blocks to count, and no number would match every host anyway (APFS 128, ext4 4096).

---

What Works — Do Not Regress It
------------------------------

- The filesystem, as above.
- Lists, records, tables, and the table renderer.
- `where`, `select`, `sort-by`, `group-by`, `reduce`, `each`, `uniq --count`.
- Closures, custom commands with typed signatures and flags, modules, `match`, `try`/`catch`.
- Every `from`/`to` format converter.
- **`$env`** — now populated from the host's environment, exactly as the real `nu` takes
  it from its process. `runtime/engine.js` decides what is in there.
- `nu-std` is included deliberately, so `use std/assert` works.
- **SQLite** — `open data.db`, `query db`, `into sqlite`, `schema`, and the `stor`
  family. SQLite's own C is compiled to wasm beside the Rust; see
  [docs/feature-coverage.md](docs/feature-coverage.md) for the three things that had to
  be true, including the held-open connection `stor` needs and why the terminal never
  needs one.
- **Line-ending fidelity.** Real nu copies a byte stream through untouched but appends a
  newline to any other value — so `{a: 1} | to yaml` ends with two newlines and a table
  with one. `render_pipeline` returns a `Rendering` carrying that distinction. Guessing
  from the text (append only if not already present) gets `to yaml` wrong.

Genuine remaining gaps: `par-each` ("Error creating thread pool" — no threads),
`http get`/`post` (no sockets), external commands (no processes), and `$nu` (populating it
reaches `std::process::id()`, which traps; so bare `use std` fails while `use std/assert`
works).

---

How CodeCompared Consumes This
------------------------------

🚨 **This has not been updated yet, and the boundary is not backward compatible.**
CodeCompared's `components/NushellRunner.astro` loads a wasm-bindgen module and calls
`init()` then `runCode()`. This build has no wasm-bindgen glue. To adopt it:

1. Vendor `dist/nushell.wasm`, all of `runtime/` and `runtime/vendor/` into
   `public/nushell/` — a fetch/vendor step like `scripts/fetch-zsh-runtime.mjs`,
   recording upstream size and sha256 so drift is visible in the diff.
2. Replace the loader with `createNushell({ wasm, files })`; `runCode` returns the same
   `{ ok, output, error }` shape it always did.
3. Seed `files` with whatever the `ls`/`open` rows expect.

- Pages: `/ruby/nushell` (88 concepts) and `/bash/nushell` (62 concepts).
- **9 rows were disabled for reasons this project has now fixed**: on `/ruby/nushell`,
  `ls`, `open` and `^echo`; on `/bash/nushell`, the `externals` section. `ls` and `open`
  can be re-enabled. `^echo` and the externals section cannot — there is still no process
  to start — and neither can `par-each`.

---

Owner Preferences
-----------------

- **No abbreviated names.** `arr`, `cfg`, `buf`, `lang`, `str` are unacceptable. Spell it out.
- **Commit each logical unit** once its tests pass, without asking. Message title starts
  with one or two emoji symbolizing the change.
- **Never rewrite git history** (no amend/rebase/reset/force) — the owner handles that.
- **Never `git push`** — the owner pushes.
- **Never commit scratch files, `target/`, `vendor/` or `dist/`.**
- **American English** throughout.
- Answer questions directly before proposing action.
