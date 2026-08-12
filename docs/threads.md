Threads — par-each, job spawn, and what it would take
=====================================================

*Investigated 2026-08-01 by building for `wasm32-wasip1-threads` and reading the host
requirements off the module, rather than reasoning about them.*

Where it stands
---------------

Both thread-dependent commands are registered and both fail honestly:

```
> job spawn { 1 + 1 }
Error: nu::shell::io::unsupported
  x I/O error
  `->   x Failed to spawn thread for job

> [1 2] | par-each { $in }
Error: nu::shell::error
  x Error creating thread pool
   :  `-- Not supported (os error 58)
```

The crate **compiles for `wasm32-wasip1-threads`** — that part is free, no patch
needed. The module it produces asks the host for exactly two new things:

```
IMPORT MODULES:    env, wasi_snapshot_preview1, wasi
NON-WASI IMPORTS:  env.memory (memory), wasi.thread-spawn (function)
EXPORTS:           …, function wasi_thread_start
```

So the contract is clear and small: the host supplies a **shared** `WebAssembly.Memory`
and a `thread-spawn` function; to start a thread it creates a worker, instantiates the
same module against the same memory, and calls the module's `wasi_thread_start`.

Three obstacles, in increasing order of seriousness
---------------------------------------------------

### 1. `SharedArrayBuffer` needs cross-origin isolation

A shared memory needs `SharedArrayBuffer`, which needs `Cross-Origin-Opener-Policy:
same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. GitHub Pages cannot set
headers, so the demo would need the `coi-serviceworker` trick — a service worker that
re-serves every response with those headers added. It works, and it is a hack, and it
means the page does not work on the first load before the worker installs.

### 2. The engine would have to move into a worker — **done, 2026-08-02**

The main thread is not allowed to call `Atomics.wait`. Rayon joins block. So the engine
cannot live on the main thread, which makes `runCode` asynchronous — a change to the
public JavaScript API, and therefore to how CodeCompared calls it.

That is not a bad change on its own; a 13 MB module doing work on the main thread is
already why a slow snippet freezes the tab. But it is a change.

It has since been made, for its own sake and because
[the `http get` route](http-over-fetch.md) needs the same thing.
`createNushellWorker` in `runtime/nushell.js` runs the engine in a worker with every
method returning a promise, and the demo page uses it. So this obstacle is no longer
in the way of either feature.

### 3. The filesystem is not in the shared memory — and this is the real one

The virtual filesystem lives in the **JavaScript heap** of whichever thread owns the
WASI shim: `PreopenDirectory`, `File`, `Directory` are ordinary JS objects. Only wasm's
linear memory is shared with a worker. So a spawned thread instantiating the shim gets
its *own, separate, empty* filesystem, and anything it writes is invisible to everyone
else.

Making that work means every WASI call from a spawned thread has to be marshalled back
to one owning thread and answered synchronously — a request/response ring in a
`SharedArrayBuffer` with `Atomics.wait` on the caller's side. That is a substantial
piece of machinery, it is the part `@bjorn3/browser_wasi_shim` deliberately does not
have, and it is where this stops being an afternoon's work.

Nushell's own example for the command runs straight into it:

```nu
job spawn { sleep 5sec; rm evidence.pdf }
```

A narrower version that would work
----------------------------------

If spawned threads were given a *stub* WASI that errors on any filesystem call, and
only the main thread kept the real one, then threads that do pure computation would
work — which is most of what `par-each` is for:

```nu
1..1000 | par-each { |n| $n ** 2 } | math sum
```

That is a real feature and a real demo. It would not make `job spawn`'s own documented
example work, and any snippet that touched a file from a worker would fail in a way
that has no counterpart in a terminal — which is precisely the kind of divergence this
project exists to prevent. It would have to be documented loudly.

Verdict
-------

`par-each` is the prize here, not `job spawn`. A page that runs one snippet at a time
and shows its output has little use for a background job, and the browser is not going
to make a four-element `par-each` faster than `each` regardless — the demo value is
"it works", not "it is quicker".

Against that: cross-origin isolation and a synchronous syscall proxy between workers
— the async public API is no longer on the list, having been done.

The hope recorded here, that `http get` would need the same machinery and the two
could be built together, did not survive contact with the work. `http get` shipped on
2026-08-12 needing **neither** cross-origin isolation nor a syscall proxy: synchronous
`XMLHttpRequest` blocks inside a worker without a `SharedArrayBuffer`, so there was
nothing to share. Threads still want both. Nothing has been built toward them.

So this is worth doing only if wasm threads are wanted for their own sake.
