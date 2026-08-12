http get in the browser
=======================

*Investigated 2026-08-01. The central assumption was tested rather than assumed on
2026-08-02 — see "Proven". **Built 2026-08-12** — see "What it turned out to be" at
the bottom, which is the part to read if you only want to know how it works now.
Everything above that is the reasoning that led there, kept because it records why
each decision went the way it did.*

The short version
-----------------

It is **possible**, the plumbing is better than "no sockets" suggests, and it is a
project on the scale of the filesystem work — with one limitation that never goes
away no matter how well it is done: **CORS**. `http get https://api.example.com/thing`
will fail in a browser unless that server sends `Access-Control-Allow-Origin`, and
most do not. So unlike the filesystem, which is *fully* faithful, this would be a
feature that works in a terminal and works in the browser only sometimes.

That matters more here than it would in another project, because the whole premise is
that a local run predicts the browser.

The three problems, and their answers
-------------------------------------

### 1. ureq needs a transport. It has a place to put one.

`nu-command` uses **ureq 3.0.1** and already supplies its own transport chain —
`src/network/http/interruptible_tcp.rs` implements
`ureq::unversioned::transport::{Connector, Transport}` so that `ctrl-c` can interrupt
a request. That is the extension point: a wasm `Connector` would sit at the top of
the chain, take the request bytes ureq hands it, pass them to the host, and replay
the response bytes back.

It has to sit **above** the TLS connector, not below it: `fetch` does its own TLS, so
rustls must not also try. That means the connector is not really a socket — it is an
HTTP-message-in, HTTP-message-out bridge, and it has to serialize the response
(status line, headers, body) back into the wire format ureq expects to parse.

### 2. ureq is synchronous. `fetch` is not.

`runCode` is one synchronous call across the boundary, so the transport's `read` has
to block. Three ways, in order of preference:

* **Synchronous `XMLHttpRequest` inside a Web Worker.** Sync XHR genuinely blocks, is
  *not* deprecated in workers (only on the main thread), needs no
  `SharedArrayBuffer`, and therefore needs no cross-origin isolation — which matters,
  because GitHub Pages cannot set COOP/COEP headers. The engine would move into a
  worker, which the demo page arguably wants anyway so a slow snippet stops freezing
  the tab.
* **`SharedArrayBuffer` + `Atomics.wait`,** with `fetch` on the main thread. The
  textbook answer, but it needs cross-origin isolation, which needs headers, which
  needs either a host that sets them or the `coi-serviceworker` trick.
* **Asyncify** (the binaryen pass). Works anywhere, costs code size on a module that
  is already 13 MB, and slows everything down — not just the HTTP paths.

The first is clearly the one to try.

### 3. `nu-command`'s `network` feature is another bundle.

Same shape of problem as `os` was. `network` pulls in:

| dependency             | for wasm                       |
| ---------------------- | ------------------------------ |
| `ureq`                 | fine, with a custom transport  |
| `dns-lookup`           | no — libc `getaddrinfo`        |
| `update-informer`      | no, and pointless in a browser |
| `multipart-rs`, `uuid` | probably fine                  |

So it needs the same treatment `patches/` already gives `os`: split out the part that
is just "speak HTTP", drop `dns-lookup` (the host resolves names — the connector never
sees a hostname to resolve), and neutralize `src/network/http/resolver.rs`.

What it would cost
------------------

* A second, deeper `nu-command` patch — the `os` split changed feature gating and one
  threading assumption; this one replaces a transport.
* A **custom import module**. The wasm is currently a clean WASI reactor importing
  only `wasi_snapshot_preview1`; HTTP means a `nushell` import namespace that every
  host has to supply, including the Node test harness.
* Moving the engine into a Web Worker, which changes `runtime/nushell.js` from a
  synchronous `runCode` to an asynchronous one, and therefore changes CodeCompared's
  integration too.
* Test-suite design: parity against local `nu` only works for endpoints that send
  permissive CORS headers. `httpbin.org` and `api.github.com` do; most do not. Tests
  would also be the first in the suite to depend on the network.

What it would buy
-----------------

Worth being concrete, because this is the interesting part. With `http get` working
against CORS-friendly endpoints, the demo page could show the thing Nushell is
genuinely best at — treating a remote API as a table:

```nu
# The one that sells it: JSON from a real API, queried like a spreadsheet.
http get https://api.github.com/repos/nushell/nushell/releases
| select tag_name published_at
| first 10
| upsert published_at { into datetime }
| sort-by published_at --reverse
```

```nu
# Joining two sources — the local filesystem and a remote one — in one pipeline.
open servers.csv
| join (http get https://api.example.com/regions) region
| where latency < 50ms
```

```nu
# Content negotiation: `http get` parses by content type, the same way `open`
# parses by extension. A CSV endpoint arrives as a table, not as a string.
http get https://example.com/data.csv | describe
```

```nu
# Error handling that reads like the rest of the language.
try {
    http get https://httpbin.org/status/503
} catch { |failure|
    $"the service said: ($failure.msg)"
}
```

Those are good demos. Whether they are worth a transport rewrite plus a worker
rewrite plus a permanent "works for some URLs" asterisk is the call to make.

A cheaper thing that gets some of the way
-----------------------------------------

If the goal is only the *demos*, note that the seeded filesystem can hold a captured
API response, and `open releases.json | select tag_name published_at | …` shows the
same pipeline with none of the machinery. It does not show `http get`, but it does
show what people actually want to see, which is Nushell treating JSON as a table.

Verdict
-------

Worth doing if `http get` demos are a goal in themselves. Not worth doing to close a
capability gap, because it does not close it — it narrows it to "CORS-friendly hosts
only", and every honest description of the build would still have to say so.


Proven, 2026-08-02
------------------

Everything above was reasoning about code. Two of the three problems have now been
*run*, and both came out better than the argument suggested.

**ureq 3.3.0 compiles for `wasm32-wasip1` on its own** — `default-features = false`
with `charset`, `gzip` and `json` — and needs no patch to do it.

**A transport that never opens a socket drives a complete exchange.** A crate
compiled to wasm and run under WASI in Node performed
`GET http://api.example.com/things?limit=2` against a `Connector` whose transport
holds the request bytes and hands back canned response bytes, and ureq parsed the
result correctly:

```
status=200 OK content-type=application/json body=[{"id":1,"tag":"a"},{"id":2,"tag":"b"}]
```

The whole transport is three methods, and the shape is the answer to "how would the
host call fit in":

```rust
impl Transport for HostTransport {
    fn buffers(&mut self) -> &mut dyn Buffers { &mut self.buffers }

    /// ureq has written `amount` bytes of the request. Keep them.
    fn transmit_output(&mut self, amount: usize, _: NextTimeout) -> Result<(), Error> {
        self.request.extend_from_slice(&self.buffers.output()[..amount]);
        Ok(())
    }

    /// The first read is the whole exchange: hand the request to the host, get the
    /// response bytes, then serve them into ureq's input buffer a bufferful at a time.
    fn await_input(&mut self, _: NextTimeout) -> Result<bool, Error> {
        if self.response.is_none() {
            self.response = Some(host_round_trip(&self.request));   // ← the host call
        }
        …
    }
}
```

Two details that cost time and would cost it again:

* `await_input` returns `Result<bool, Error>` — `true` while bytes were added. The
  older signature in the notes was wrong.
* ureq insists on a resolver even when nothing resolves. A placeholder `Resolver`
  handing back one `0.0.0.0:0` is enough, but it has to `push` onto the
  `ResolvedSocketAddrs`; building one with `from_fn` and calling `truncate(1)` panics
  inside ureq-proto with `assertion failed: len <= self.len`, because `from_fn` leaves
  the length at zero.

So the response has to be *serialized back into wire format* — status line, headers,
blank line, body — which is what the host call returns. That is a few lines, not a
protocol implementation, and it is what keeps ureq's redirect handling, header
parsing and decompression in play rather than reimplemented.

What is left
------------

1. **The `nu-command` patch.** Split an `http` feature out of `network` that keeps
   `ureq`, `url` and `multipart-rs` and drops `dns-lookup` (the host resolves names —
   the connector never sees a hostname) and `update-informer` (pointless in a
   browser). Then have `client.rs` build its agent from the wasm connector on wasm and
   the interruptible TCP one everywhere else.
2. **The host import.** The module is currently a clean WASI reactor importing only
   `wasi_snapshot_preview1`. This adds a `nushell` import namespace that every host
   has to supply — the browser, and the Node test harness.
3. **Blocking, per host.** In a browser worker, synchronous `XMLHttpRequest`. In Node,
   `Atomics.wait` on a `SharedArrayBuffer` with a helper worker doing the fetch —
   Node allows `Atomics.wait` on its main thread, so the in-thread engine can do this
   too. Both are genuinely blocking, which is what the transport needs.
4. **Tests**, which would be the first in the suite to touch the network.

Step 3's prerequisite is done: [the engine moved into a worker](../runtime/nushell.js)
on 2026-08-02, so there is somewhere for a blocking call to block.


What it turned out to be, 2026-08-12
------------------------------------

All four steps, done. `http get`, `post`, `head`, `put`, `patch`, `delete` and
`options` all run in the browser. Five pieces:

**The feature split.** `patches/nu-command-0.114.1-browser.patch` grows a third
section. `http` holds `ureq`, `multipart-rs` and `uuid`; `network` now means `http`
plus `dns-lookup`, `update-informer`, and the `port` and `version check` commands,
which are networking but are not speaking HTTP. `tls` follows `http` but only off
wasm — a browser negotiates its own.

One surprise, and it is worth knowing about: **ureq's `socks-proxy` feature does not
build for wasm.** The `socks` crate calls `readv`/`writev` on a `UdpSocket`, which
wasm32 does not have. It is asked for through a `[target.'cfg(not(target_arch =
"wasm32"))']` dependency entry instead of a feature list, which keeps a native build
byte-identical while leaving it out here. The same trick would work for anything else
that turns out to be native-only.

**The transport**, `network/http/wasm_transport.rs`, is about 120 lines and does
exactly what the prototype above did: keep what ureq writes, hand it over on the
first read, replay the answer. Two details that were not obvious from the prototype:

* **`is_tls()` must return true for an `https` URI.** `run.rs` checks
  `details.needs_tls() && !connection.is_tls()` and fails with `Error::TlsRequired`
  otherwise, so every https request would have failed. It is not a fib — the host
  really does negotiate the TLS.
* **`is_open()` must return false once the answer has been served.** ureq pools
  transports, and a pooled one here would replay the same response to the next
  request.

**The thing none of the reasoning above predicted** is that the transport was not the
last obstacle. With all of it in place, every command still failed:

```
Error: nu::shell::io::unsupported
  x I/O error
  `->   x Could not spawn HTTP requester
```

`client.rs` makes the request on a **spawned thread** and polls a channel every
100 ms, so that ctrl-c can interrupt a request blocked in a socket read. It is
exactly the shape of the `ls` rayon problem the filesystem patch already had to
solve, in a place nothing in this document thought to look, and the message names a
resource limit rather than the missing platform feature it actually is. On wasm the
request is made on the calling thread. Nothing is lost: there is no ctrl-c in a
browser tab, and the host performs the whole exchange in one call that could not be
interrupted partway regardless.

The lesson worth carrying forward: **grep the feature's own code for `thread::` and
`std::process::` before assuming a feature is only blocked by the obvious thing.**
Two of the three features this project has added turned out to have a threading
assumption buried behind the interesting problem.

**The import**, two functions in a `nushell` namespace. The answer comes back in two
steps — `http_round_trip` performs the exchange and returns how many bytes are
waiting, `http_take_answer` copies them in — because the module cannot size a buffer
for something it has not seen. The request carries its origin separately, since the
request line only has the path and there is no scheme anywhere in the wire format.

**The blocking**, `runtime/http.js`, exactly as planned: synchronous
`XMLHttpRequest` in a browser worker, and under Node a helper thread with
`Atomics.wait` on a shared word. The Node side does not need a chunked ring buffer
after all — `receiveMessageOnPort` drains a queued message synchronously, so the
helper posts the answer, then notifies, and the waiting thread picks it up without an
event loop ever running. On a browser's main thread neither mechanism is permitted,
so the commands report that they need `createNushellWorker` rather than failing
obscurely.

**Tests**, in `tests/http.test.js`. A server starts in the harness and both engines
fetch from it, so the ordinary run is offline and deterministic; one test reaches
api.github.com and skips itself when it cannot. The demo page's own network examples
are held to the same byte-for-byte standard as every other example.

### What is different from a terminal, and permanently

* **CORS**, as predicted, and it is the whole of the cost. A browser will not let a
  page read a cross-origin response unless the server allows it.
* **`--insecure` and `--unix-socket` are refused**, rather than accepted and ignored.
* **Redirects** are followed by Nushell under Node and by the browser under XHR,
  which does not expose the hops, so `--full`'s redirect history is shorter in a tab.
* **Request headers a browser reserves** — `user-agent` among them — cannot be set,
  so a server that echoes them sees the browser's, not `nushell`'s.
* **The Node suite never exercises the XHR path.** Node permits `Atomics.wait`
  everywhere, so both of its hosts take the helper-thread route. Only loading the
  page in a real browser covers the other one.
