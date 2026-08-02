What Nushell is liked for, and how much of it is here
=====================================================

*Audited 2026-08-01 against the build in `dist/`, by running each feature rather than
assuming. Re-run `npm test` and the probes in this file after any version bump.*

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

| Feature                                         | Blocker                                                                   | Could it be unblocked?                                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| External commands (`^grep`, `complete`, `exec`) | No processes in a browser.                                                | No. Fundamental.                                                                                                                                        |
| Plugins (`polars`, `nu_plugin_formats`, …)      | Plugins *are* subprocesses.                                               | No, not without a wholly different plugin transport.                                                                                                    |
| `http get` / `post`                             | No sockets.                                                               | **Yes, partly** — see [http-over-fetch.md](http-over-fetch.md). Bounded by CORS forever.                                                                |
| `par-each`                                      | No threads; rayon cannot build a pool.                                    | Only with real wasm threads — see [threads.md](threads.md). `each` does the same work in order.                                                         |
| `job spawn`                                     | Registered but needs threads, so it fails at runtime.                     | Same as `par-each` — see [threads.md](threads.md). It fails clearly ("Failed to spawn thread for job / Unsupported"), so leaving it registered is fine. |
| `explore` (the TUI data browser)                | crossterm, and a terminal to draw in.                                     | Not as-is. A browser equivalent would be a *reimplementation*, which is exactly what this project avoids.                                               |
| `input`, `input list`, `term size`, `clear`     | Same — a terminal.                                                        | A host-provided prompt could back `input`; the rest are meaningless here.                                                                               |
| `watch`                                         | notify-debouncer-full does not build for wasm.                            | Possible against the virtual filesystem, but it would need a fresh implementation.                                                                      |
| `sys`, `ps`, `which`, `whoami`, `uname`         | There is no system to report on.                                          | No, and the honest answer is that there is nothing to report.                                                                                           |
| SQLite (`stor`, `open x.db`, `query db`)        | The `sqlite` feature is off; rusqlite needs SQLite's C compiled for wasm. | **Plausible** — clang can target wasip1, and `rusqlite`'s bundled feature is a `cc` build. Untested. This would be a genuinely interesting addition.    |
| `sleep`                                         | In the `os` bundle, not the filesystem split.                             | Probably trivial — `std::thread::sleep` on wasip1. Not obviously worth it.                                                                              |
| `$nu`                                           | `create_nu_constant` calls `std::process::id()`, which traps.             | Not without upstream changes. Consequence: bare `use std` fails; `use std/assert` works.                                                                |
| History, completions, keybindings               | reedline, and a REPL.                                                     | No. The page is not a REPL.                                                                                                                             |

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
3. **Improve the `run-external` message for typos.** `strlength` currently reports
   "External commands are not available in the browser"; the local `nu` says
   "Command `strlength` not found. Did you mean `length`?", which is far more useful
   and is the common case. A did-you-mean against the registered commands would fix
   the common case without pretending externals exist.
4. **SQLite**, if the C build cooperates. `open data.db | query db "select …"` would
   be a striking demo, and it is the one blocked item that might not be blocked.
5. **`http get`**, if the demos are worth the cost. See the other document.
