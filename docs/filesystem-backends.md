Three filesystems, and which one a page should get
==================================================

*Written 2026-08-12, after `http get` landed. Nothing here is built. This is the
record of what each option would take, so the decision does not have to be
re-derived — the same service `threads.md` and `http-over-fetch.md` were written to
do.*

First, what these actually are
------------------------------

Three different things get called "a filesystem in the browser" and they are not
variations on each other. The differences are what the whole choice turns on.

**The in-memory tree — what this build has today.** A JavaScript object holding names
and byte arrays. It is invented at startup from the `files` argument, it exists only
in the tab's memory, and closing or reloading the page destroys it. Nothing on the
reader's computer is involved at any point.

**OPFS — the Origin Private File System.** A real, durable filesystem that the browser
gives to a *site*. Files written to it survive reload, survive closing the tab, and
survive restarting the browser. What it is *not* is the reader's disk:

* It is **private to the origin**. `nushell-wasm.example` gets its own, and no other
  site can see it. Equally, this page cannot see anything the reader already has.
* It is **invisible to the reader**. It does not appear in Finder or Explorer. There
  is no path they can `cd` to from a terminal. It exists only through the browser.
* It is **large but not unlimited** — the browser's storage quota for that origin,
  usually a share of free disk, typically gigabytes.
* It **can be wiped**: by the reader clearing site data, or by the browser reclaiming
  space, unless the page has asked for and been granted persistent storage.

So OPFS is a third category, not one of the other two: **durable, and still a
sandbox.** "Persistent" in this document always means OPFS, and never means the
reader's own files.

**The File System Access API — the reader's actual disk.** `showDirectoryPicker()`
opens the operating system's folder chooser. Whatever the reader picks, the page can
then read and write for real: their `~/projects/thing`, visible in Finder, editable by
their editor, backed up by their backups. This is the only one of the three that
touches their machine, and it only ever reaches the folder they deliberately chose.

|                    | survives reload | reader's own files | visible in Finder | works in      |
| ------------------ | --------------- | ------------------ | ----------------- | ------------- |
| in-memory (today)  | no              | no                 | no                | everywhere    |
| OPFS               | yes             | no                 | no                | everywhere    |
| File System Access | yes             | **yes**            | **yes**           | Chromium only |

---

The short version
-----------------

Today there is exactly one filesystem: a tree of JavaScript objects in the worker's
heap, seeded at startup and gone on reload. It is the right default and should stay
the default. But two other backends are possible, they are wanted for different
reasons, and the honest shape of the feature is **a choice the host makes**, not a
replacement:

| backend        | lives                              | reaches the reader's files | works in      |
| -------------- | ---------------------------------- | -------------------------- | ------------- |
| **ephemeral**  | the page's lifetime                | no                         | everywhere    |
| **persistent** | until the origin's data is cleared | no                         | everywhere    |
| **real**       | wherever the reader says           | yes                        | Chromium only |

The API should say so plainly:

```js
createNushellWorker({ wasm, files, filesystem: "ephemeral" })   // today's behavior
createNushellWorker({ wasm, files, filesystem: "persistent" })
createNushellWorker({ wasm, filesystem: await pickDirectory() })
```

`ephemeral` stays the default, because it is the only one that cannot surprise
anybody, and because every example on the demo page is written assuming the seed
files are exactly the seed files.

---

Why this is harder than it looks: WASI is synchronous
-----------------------------------------------------

This is the whole difficulty and it is the same one `http get` had, so it is worth
stating once, up front.

Nushell calls `std::fs::read`. That becomes a WASI `path_open` and `fd_read`, which
arrive in JavaScript as ordinary function calls that must **return a value, now**.
There is no await. The engine is in the middle of one uninterruptible call into
WebAssembly, and the event loop that would resolve a promise is not running.

An in-memory object tree answers that trivially. Every persistent store the browser
offers is asynchronous — except one, and finding it is the whole game:

* **IndexedDB** — asynchronous. Cannot answer a WASI call directly.
* **localStorage** — synchronous, but 5 MB, strings only, and blocking the main
  thread. Not a filesystem.
* **Cache API** — asynchronous.
* **OPFS with `createSyncAccessHandle()`** — **synchronous**, and only in a worker.
  This is the one that fits, and the engine already lives in a worker.

So OPFS is not merely one option among several. It is the only browser storage that
can back a WASI filesystem without a redesign.

---

1. Ephemeral — what exists today
--------------------------------

`runtime/engine.js` builds `Directory` and `File` objects from the `files` argument
and hands them to `@bjorn3/browser_wasi_shim`. Every read and write is a `Map`
lookup. It is fast, it is simple, and reload is a guaranteed clean slate.

Keep it as the default. The demo page in particular *wants* it: each example is
written to work from the seed, and "Reset" exists because a shared filesystem is the
point. If last week's `rm servers.csv` survived a reload, half the page would break
for that reader and nobody could tell them why.

2. Persistent — the same filesystem, kept
-----------------------------------------

Two ways, and they are not equally good.

### The cheap one: snapshot to IndexedDB

The tree is plain data. Serialize it on `pagehide`, restore it on load, keep using
the in-memory backend in between. Perhaps forty lines, works in every browser, no
change to how any WASI call is answered.

What it costs: the whole tree is written on every snapshot, so it scales badly past a
few megabytes; and a tab that is killed loses whatever happened since the last write.
For a demo page holding a handful of small files, neither matters much.

### The proper one: OPFS as the backend

Replace the shim's `File` with one that reads and writes through a
`FileSystemSyncAccessHandle`. Writes land immediately and survive anything, sizes are
bounded by the origin's storage quota rather than by memory, and there is no snapshot
step to lose.

What it costs: a real implementation of the shim's file interface against a different
substrate, including `truncate`, `seek` and partial reads — which is exactly the work
`@bjorn3/browser_wasi_shim` does for the in-memory case and would now have to be done
twice. Call it a day's work, not an afternoon's.

Both need a decision the reader can see and undo. "Everything you type here is
remembered" is a promise, and a page whose masthead says *nothing is sent anywhere*
should be equally clear about what stays.

3. Real — the reader's own directory
------------------------------------

`showDirectoryPicker()` returns a handle to a directory the reader chose, after a
click, with read and write. `FileSystemDirectoryHandle` then walks children,
`getFileHandle()` opens them, and — the part that makes it possible at all —
`createSyncAccessHandle()` gives a **synchronous** read/write handle inside a worker.

That would make `open servers.csv` in a browser tab read the reader's actual
`servers.csv`, and `save` write it back to their disk. It is the most striking thing
this project could do.

Three obstacles, in increasing order of seriousness:

### It is Chromium only

Chrome and Edge have the directory picker. Firefox and Safari have OPFS but no
picker, and have both declined to ship it. So this is a capability that exists for
roughly two thirds of readers and not the rest — the kind of per-browser divergence
this project otherwise refuses. It has to be offered, never assumed, and the page has
to say which it is using.

### `createSyncAccessHandle` on picked directories needs checking

It was originally specified for OPFS only, and Chrome later extended it. **Verify this
against the shipping browser before promising anything**; if it turns out to be
OPFS-only after all, the whole idea collapses back to asynchronous handles and there
is no way to answer a WASI call with one.

### Permission is per-directory and expires

The handle is revoked when the tab closes unless it is stored in IndexedDB and
re-authorized, and re-authorization needs another gesture. So "reopen my project"
is its own small piece of interface, not a free consequence.

### And one that is not an obstacle but a hazard

A snippet that runs `rm -rf .` against a real directory deletes the reader's real
files. Today that is impossible and nobody has to think about it. With this it is one
mistyped example away, on a page whose entire purpose is inviting strangers to run
shell commands they have not read. Whatever this becomes, it should not be reachable
by pressing Run on a page — it should take a deliberate act, against a directory the
reader picked for the purpose, with the consequences stated.

---

Verdict
-------

**Persistent, via OPFS, is worth doing** and is the natural next filesystem feature.
It is bounded, it works everywhere, and it makes the browser build materially more
useful for anything longer than one snippet.

**Real files are worth investigating and probably worth building as an explicit,
labelled, Chromium-only mode** — but not as a default, not on a demo page, and not
before someone has checked the synchronous-handle question against a real browser.

**Ephemeral stays the default in every case.**

Do the two together if either is done: they share the sync-handle machinery, and the
half of the work that is "teach the shim to read and write through something that is
not a `Map`" is the same either way.
