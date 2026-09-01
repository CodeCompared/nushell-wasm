What Nushell is liked for, and how much of it is here
=====================================================

*Audited 2026-08-01 against the build in `dist/`, by running each feature rather than
assuming. Re-run `npm test` and the probes in this file after any version bump.*

*Re-checked 2026-08-31 on the move to Nushell 0.115.1. Nothing in either table moved:
`npm test` is 229/229 including parity with the local `nu`, `$nu` is still absent (it
answers "Variable not found" rather than taking the engine down, and bare `use std`
still fails while `use std/assert` still works), and `http get` behaves exactly as it
did — which for a browser on the calling thread still means unavailable, for the
reason in `docs/http-over-fetch.md` rather than anything 0.115 changed.*

The question this answers: someone is considering switching to Nushell, and lands on
the demo page. Which of the reasons they might switch can they actually see?

The headline draws
------------------

| Draw                                                               | State                 | Where                          |
| ------------------------------------------------------------------ | --------------------- | ------------------------------ |
| Structured data — everything is a typed table, not text            | **works, demoed**     | "Structured data"              |
| `open` understands formats by extension                            | **works, demoed**     | "The filesystem"               |
| The from/to converter family                                       | **works, demoed**     | "Format conversion"            |
| Filesystem commands over structured `ls`                           | **works, demoed**     | "The filesystem"               |
| Error messages with spans, "did you mean", and help                | **works, demoed**     | "When something goes wrong"    |
| Types are real: `describe`, and sizes/durations as types           | **works, demoed**     | "Types and units"              |
| Unit arithmetic — `10MB + 512KB`, `2hr + 30min`                    | **works, demoed**     | "Types and units"              |
| Custom commands with typed signatures, flags, and generated `help` | **works, demoed**     | "The language"                 |
| Closures, `match`, modules, `try`/`catch`                          | **works, demoed**     | "The language"                 |
| Immutability by default, explicit `mut`                            | **works, demoed**     | "The language"                 |
| Cell paths — `$config.server.ports.1`, `upsert`                    | **works, demoed**     | "Strings, math, dates"         |
| `parse` — text into structure without regex gymnastics             | **works, demoed**     | "Strings, math, dates"         |
| The shell's own config is data (`$env.config`)                     | **works, demoed**     | "Types and units"              |
| The standard library (`use std/assert`, `std/iter`)                | **works, demoed**     | "The language"                 |
| Overlays — an environment activated in place, no subshell          | **works, demoed**     | "The shell, inspecting itself" |
| The shell queries itself: `scope`, `help commands`, `view source`  | **works, demoed**     | "The shell, inspecting itself" |
| SQL over a real database file, in the same pipeline                | **works, demoed**     | "SQLite"                       |
| Cross-platform: the same commands everywhere                       | **works**, implicitly | the page *is* the proof        |

Works, but not demoed
---------------------

Each of these is registered and behaves; adding an example is the only work.

*Most of this table was emptied on 2026-08-02 — see "Things worth doing next" below.*

| Feature                             | Note                                                                                                                                                                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `from ssv`, `from tsv`, `to xml`, … | Six converters have examples now; there are roughly thirty. The rest are the same idea again.                                                                                                                                                                            |
| `ast`, `inspect`, `debug profile`   | The rest of the introspection family. `inspect` writes its table to **stderr**, and `ast` and `debug profile` both print spans and timings that differ run to run — none of the three can be held to a byte-for-byte parity test, which is why they stayed off the page. |
| `hash md5`                          | `hash sha256` is demoed; md5 is the same command with a worse hash.                                                                                                                                                                                                      |
| `job spawn`                         | *Registered*, but see below — it needs threads at runtime.                                                                                                                                                                                                               |

Blocked, and by what
--------------------

| Feature                                         | Blocker                                                       | Could it be unblocked?                                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| External commands (`^grep`, `complete`, `exec`) | No processes in a browser.                                    | No. Fundamental.                                                                                                                                        |
| Plugins (`polars`, `nu_plugin_formats`, …)      | Plugins *are* subprocesses.                                   | No, not without a wholly different plugin transport.                                                                                                    |
| ~~`http get` / `post`~~                         | ~~No sockets.~~                                               | **Done, 2026-08-12** — see [http-over-fetch.md](http-over-fetch.md). Bounded by CORS forever, which is the one divergence this project cannot close.    |
| `par-each`                                      | No threads; rayon cannot build a pool.                        | Only with real wasm threads — see [threads.md](threads.md). `each` does the same work in order.                                                         |
| `job spawn`                                     | Registered but needs threads, so it fails at runtime.         | Same as `par-each` — see [threads.md](threads.md). It fails clearly ("Failed to spawn thread for job / Unsupported"), so leaving it registered is fine. |
| `explore` (the TUI data browser)                | crossterm, and a terminal to draw in.                         | Not as-is. A browser equivalent would be a *reimplementation*, which is exactly what this project avoids.                                               |
| `input`, `input list`, `term size`, `clear`     | Same — a terminal.                                            | A host-provided prompt could back `input`; the rest are meaningless here.                                                                               |
| `watch`                                         | notify-debouncer-full does not build for wasm.                | Possible against the virtual filesystem, but it would need a fresh implementation.                                                                      |
| `sys`, `ps`, `which`, `whoami`, `uname`         | There is no system to report on.                              | No, and the honest answer is that there is nothing to report.                                                                                           |
| ~~SQLite~~                                      | ~~The `sqlite` feature is off.~~                              | **Done, 2026-08-02.** It was not blocked at all — see below.                                                                                            |
| `sleep`                                         | In the `os` bundle, not the filesystem split.                 | Probably trivial — `std::thread::sleep` on wasip1. Not obviously worth it.                                                                              |
| `$nu`                                           | `create_nu_constant` calls `std::process::id()`, which traps. | Not without upstream changes. Consequence: bare `use std` fails; `use std/assert` works.                                                                |
| History, completions, keybindings               | reedline, and a REPL.                                         | No. The page is not a REPL.                                                                                                                             |

Things worth doing next, in order
---------------------------------

1. ~~**Add examples for what already works.**~~ **Done, 2026-08-02.** Thirteen new
   examples: a whole section for overlays and introspection (`overlay use` /
   `overlay hide`, `view source`, `help commands`, `ansi`, `describe --detailed`),
   plus `join` and `detect columns` under structured data, `from xml` and `to html`
   under conversion, and URLs, hashes, unit formatting and `seq` under strings. Every
   one is diffed against the local `nu`; the suite went from 123 tests to 166.
2. ~~Unregister `job spawn`.~~ **Withdrawn.** That recommendation was written
   against the old `Debug`-form errors, where it surfaced as a bare "I/O error".
   With real error rendering it now says "Failed to spawn thread for job /
   Unsupported", pointing at the command — which is honest and clear, and better
   than the command being mysteriously absent.
3. ~~**Improve the `run-external` message for typos.**~~ **Done, 2026-08-12.**
   `strlength` now reports "Command `strlength` not found. Did you mean `length`?" —
   byte for byte what a terminal reports, and three of these are in
   `tests/errors.test.js` proving it. The suggestion is Nushell's own: the patch
   lifts `command_not_found` out of the `os`-gated module it shares with the
   subprocess launcher, and splits off the branch that gives up, so the stub can
   tell "I know what you meant" from "this really was a call to another program"
   and answer each differently. See the second half of the patch header.
4. ~~**SQLite**, if the C build cooperates.~~ **Done, 2026-08-02.** See below.
5. ~~**`http get`**, if the demos are worth the cost.~~ **Done, 2026-08-12.** The
   demos were judged worth it. What it cost, and the CORS asterisk that never goes
   away, are written up at the end of [http-over-fetch.md](http-over-fetch.md). The
   demo page has a "The network" section, marked as needing a live connection.

6. ~~**Directory sizes.**~~ **Done, 2026-08-12.** This was written up above as a
   permanent divergence on the grounds that "no number would match every host". That
   reasoning does not survive contact with a measurement: APFS is not the constant
   128 the note claimed but exactly `64 + 32 × entries`, ext4 reports its block, and
   Windows reports 0. The host now reports whichever its platform would, and `ls`
   matches a terminal byte for byte. **The build now has no divergence that is its own
   fault** — CORS is the browser's.

With those, the ordered list is empty. What is left is a set of questions with their
own write-ups, none of them started:

- [threads](threads.md) — `par-each` and `job spawn`. Needs cross-origin isolation and
  a synchronous syscall proxy between workers.
- [filesystem backends](filesystem-backends.md) — keeping the filesystem across
  reloads, or pointing it at the reader's own directory. OPFS is the piece that makes
  either possible, because it is the only browser storage with a synchronous handle.
- [the CORS proxy question](http-proxy.md) — how far `http get` could reach, and what
  running the thing that would let it costs.

SQLite, and what it actually took
---------------------------------

*Written 2026-08-02, after doing it.*

`open data.db | query db "select …"`, `into sqlite`, `schema` and `stor` all work in
the browser now. The database file lives on the same virtual filesystem as everything
else, and `ls` reports its size to the byte, matching a real `sqlite3` file on disk.

Three things had to be true, and the surprise is how little resistance the first two
put up.

**1. SQLite's C compiles for wasm unchanged.** `rusqlite`'s `bundled` feature is a
`cc` build of the amalgamation, and it cross-compiles to `wasm32-wasip1` with no
patches and no flags of our own — `libsqlite3-sys` already has a wasm branch in its
build script that turns off threading and asks for the emulated `mman`, `getpid`,
`signal` and process-clock shims wasi-libc provides. What it needs is a C compiler
that can emit WebAssembly and a WASI sysroot to compile against, neither of which
Apple's `/usr/bin/clang` has. On macOS that is `brew install llvm wasi-libc`;
`scripts/build.sh` finds them, proves the pair works with a one-line probe compile,
and prints what to install when it cannot. **This is the one real cost:** the build
now needs a C toolchain it did not need before, on developer machines and in CI.

**2. `nu-command`'s `sqlite` feature is independent of `os`.** Unlike the filesystem
commands, it needed no patch at all — `sqlite = ["rusqlite"]` and nothing else.

**3. `stor` needed one connection held open.** This is the interesting one.
`stor create`, `stor insert` and `stor open` each open
`file:memdb1?mode=memory&cache=shared`, do their work, and close it. SQLite keeps a
named in-memory database alive only while at least one connection to it is open, so
in a fresh WebAssembly instance `stor create t` followed by `stor insert t` reported
**"no such table: t"** — every command was talking to its own empty database.

It is worth being precise about why the terminal does not have this problem, because
the obvious guesses are all wrong. It is not the threading flag: the same three-step
sequence fails on macOS with `SQLITE_THREADSAFE` at 1 *or* 0. It is not the SQLite
version, the URI, or the open flags — a Rust program using exactly `nu-command`'s
call fails natively too. What a long-running `nu` has and a fresh module does not is
simply *a connection that never closes*, and one is enough: add a single held-open
connection to that same URI and the sequence starts working, natively and on wasm
alike.

So `src/lib.rs` opens one at startup and keeps it in `SCRATCH_DATABASE` for the
lifetime of the module. It runs no queries and owns no data. It is not a
reimplementation of `stor` and not a shim in front of it — it supplies the one
condition the terminal supplies by existing.
