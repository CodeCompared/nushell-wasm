nushell-wasm — Project Context
==============================

What This Is
------------

Nushell 0.114.1's own engine crates compiled to WebAssembly, so a real Nushell evaluates
snippets in a browser tab with no server.

**Seeded 2026-07-31** from `~/Projects/RubyCompared/tools/nushell-wasm/` (`target/` excluded
— it was 1.1 GB). That crate is ~426 lines of Rust across three files and already works; it
is what CodeCompared.To ships today. This directory exists to take it further, and is not
yet a git repo — `git init` when you start.

**Two goals:**

1. **Give it a filesystem** (the whole reason this was split out). See below.
2. **A standalone demo page** like <https://brandonzylstra.github.io/zsh-wasm/>, useful to
   people who have never heard of CodeCompared.

---

🚨 The Governing Principle — REAL FIX over WORKAROUND
----------------------------------------------------

> "I don't think the priority should be given to JS-based solutions. It's better to have
> as much as is possible (or at least practical) in the WASM build. I only used JS
> solutions for zsh-wasm because there were some things that were either impossible or
> impractical to do in the WASM build, and JS was a workaround. We need to prefer a REAL
> FIX over a WORKAROUND!"

For this project that mostly settles itself: the filesystem problem **cannot** be worked
around in JS. There is no shimming `ls` in Nushell script over a filesystem that does not
exist. The fix is a build change.

---

The Core Problem
----------------

The crate targets **`wasm32-unknown-unknown`**, where Rust's `std::fs` has no
implementation. `nu-command` therefore cannot enable its **`os` feature**, and every
filesystem command is compiled out. Verified in the browser 2026-07-31:

```
scope commands | where name == "ls"    → 0      (not registered at all)
scope commands | where name == "save"  → 0
pwd                                    → error: $env.PWD does not exist
scope commands | where category == "filesystem" | length  → 1
```

🚨 **The error message lies about the cause.** Because `ls` is not registered, the name
falls through to **external** dispatch and hits `src/run_external_command.rs`, which
reports:

> "External commands are not available in the browser — this Nushell runs as WebAssembly
> and cannot start a process"

That reads like a policy decision about subprocesses. It is not. It is a *missing command*,
and the real blocker is the absent filesystem. This message misled a previous session into
recording "no filesystem" as a permanent property rather than a target choice.

Note `src/run_external_command.rs` is a deliberate stub and must stay: without *some*
`run-external` decl, `nu_engine::compile` fails with `RunExternalNotFound` on any external
call — which broke `use std/assert`, because std's own `@example` attributes parse as
external calls.

---

The Decision To Make First
--------------------------

Retarget to get a filesystem. Two candidates — **evaluate, do not assume**:

### `wasm32-wasip1` (WASI) — probably the better fit

- Rust's best-supported filesystem-capable wasm target; `std::fs` works.
- In-browser needs a JS WASI shim: `@bjorn3/browser_wasi_shim` (small, pure JS) or
  `@wasmer/wasi`. Both can back a virtual FS and, with work, persist to IndexedDB.
- Cleaner Rust story; more likely `nu-command`'s `os` feature just builds.
- ⚠️ Check whether `wasm-bindgen` (currently used for the JS boundary) plays well with a
  WASI target, or whether the JS interface must be reworked.

### `wasm32-unknown-emscripten`

- Gives **MEMFS** for free, plus **IDBFS** for persistence — exactly what zsh-wasm uses for
  its "Persistent Storage" demo, mounted at `/home/user`.
- ⚠️ A Tier 2 Rust target that sees less use; some crates in Nushell's dependency tree may
  not build.
- Would match the sibling projects (zsh-wasm and bash-wasm are both Emscripten).

**Recommendation:** spike WASI first — a day's work to find out whether `nu-command` builds
with `os` enabled. If it fights, fall back to Emscripten, where the filesystem behavior is
already proven in the two sibling projects.

**Success criterion:** `ls`, `open`, `save` and `cd` register as commands and operate on a
virtual filesystem, and `scope commands | where category == "filesystem" | length` is well
above 1.

---

What Already Works — Do Not Regress It
--------------------------------------

The current build is genuinely good and its whole structured-data core is sound. Verified:

- Lists, records, tables, and the table renderer (output matches `nu -c '…' | cat`).
- `where`, `select`, `sort-by`, `group-by`, `reduce`, `each`, `uniq --count`.
- Closures, custom commands with typed signatures and flags, modules, `match`, `try`/`catch`.
- Every `from`/`to` format converter — `from json`, `from csv`, `to yaml`, …
- **`$env` works** even with no process environment: it starts empty, but reading with `?`,
  `default`, and assigning `$env.NAME = …` all behave normally in-process. Only variables
  the browser cannot have (like `$HOME`) are missing.
- `nu-std` is included deliberately, so `use std/assert` works. Without it the browser
  diverges from local `nu`, which is precisely what this build exists to prevent.

Known genuine gaps beyond the filesystem: `par-each` fails with "Error creating thread pool
— operation not supported" (no threads), and `http get`/`post` have no sockets.

---

Building
--------

```sh
wasm-pack build --release --no-pack --target web
```

🚨 **Homebrew's `rust` will NOT work** — it ships no `wasm32-unknown-unknown` std, and
`/opt/homebrew/bin` precedes `~/.cargo/bin` on PATH, so even invoking rustup's `cargo` by
absolute path picks up Homebrew's `rustc` and fails with `can't find crate for 'core'` —
which looks like a missing target rather than the PATH problem it is. Put `~/.cargo/bin`
first. Requires `rustup` and `wasm-pack`.

A cold build takes roughly fifteen minutes. CodeCompared drives it via
`scripts/build-nushell-wasm.mjs` (`npm run nushell:build`), which skips when nothing changed.

🚨 **Disk was at 98% (25 GiB free) on 2026-07-31**, and `target/` alone reached 1.1 GB.
Check `df -h` before building and clean up after.

---

Verifying — Diff Against Local nu
---------------------------------

The browser build and the local `nu` are pinned to the **same** 0.114.1 deliberately: that
is what makes a local run predictive. But it is only predictive for features that exist in
both.

- **Diff browser output against local `nu --no-config-file` per example, by hash.** Do not
  verify by clicking Run and eyeballing.
- Do not batch-click in a backgrounded tab — `setTimeout` gets clamped to ~1s, which looks
  exactly like a hung runtime.
- Watch for deprecations: `str upcase`/`str downcase` were deprecated in 0.114 and warn on
  every run; use `str uppercase`/`str lowercase`.

---

How CodeCompared Consumes This
------------------------------

- Built artifact is gzipped into `public/nushell/` and loaded by
  `components/NushellRunner.astro`, which fetches the runner module from the shared apex
  `codecompared.to` in production so every anchor shares one cached copy of a
  multi-megabyte payload.
- Pages: `/ruby/nushell` (88 concepts) and `/bash/nushell` (62 concepts).
- **9 rows are currently disabled for reasons this project would fix**: on `/ruby/nushell`,
  `ls`, `open`, `^echo` and `par-each`; on `/bash/nushell`, the `externals` section. Giving
  the build a filesystem re-enables most of them.
- If the crate moves here permanently, CodeCompared's `tools/nushell-wasm/` should become a
  fetch/vendor step like `scripts/fetch-zsh-runtime.mjs`, which records upstream size and
  sha256 so drift is visible in the diff.

---

Owner Preferences
-----------------

- **No abbreviated names.** `arr`, `cfg`, `buf`, `lang`, `str` are unacceptable. Spell it out.
- **Commit each logical unit** once its tests pass, without asking. Message title starts
  with one or two emoji symbolizing the change.
- **Never rewrite git history** (no amend/rebase/reset/force) — the owner handles that.
- **Never `git push`** — the owner pushes.
- **Never commit scratch files or `target/`.** `.gitignore` them before the first commit; a
  blanket `git add -A` has already swept agent scratch files into a commit once.
- **American English** throughout.
- Answer questions directly before proposing action.
