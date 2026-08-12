Getting past CORS, and what it costs to do it safely
====================================================

*Written 2026-08-12, after `http get` landed. Nothing here is built. `http get` works
today against hosts that allow a page to read them, and fails against the rest; this
is the record of what could be done about that and what each answer would cost.*

The short version
-----------------

A proxy would work. It is not difficult to build and it would make `http get` reach
any site on the internet. The reasons to be careful are not technical:

1. The demo page's masthead says **"Nothing is sent anywhere."** A proxy makes that
   false for every `http get`.
2. It does not close the gap so much as move it. Requests would arrive at the target
   from the proxy, not from the reader, which changes what the target sees and what
   it sends back.
3. **An unrestricted proxy is an open relay**, and running one attached to a public
   demo page is asking for it to be used for something else.

So the recommendation is: **build the hook, do not run the proxy.** Make it something
a host opts into and configures, keep the demo page direct and truthful, and let a
consumer with a known set of URLs — CodeCompared is exactly that — point it at a
proxy that only allows those.

---

What CORS actually blocks
-------------------------

Worth being precise, because it decides which designs can work at all.

A browser will issue the request either way. What it refuses is to let the *page* read
the response, unless the response carries `Access-Control-Allow-Origin` naming this
origin or `*`. For anything beyond a simple GET it goes further and sends a preflight
`OPTIONS` first, and refuses to send the real request at all if that is not answered.

Two consequences:

* The failure carries **no status code and no body**. `runtime/http.js` says so rather
  than guessing, because a browser deliberately will not distinguish "the host is
  down" from "the host answered 500 and would not let you read it".
* No amount of care inside the page changes it. The header comes from the target, and
  the target does not know or care that this page exists.

---

The options
-----------

### 0. Do nothing

`http get` works against `api.github.com`, `httpbin.org`, most public JSON APIs that
were built to be called from browsers, and anything the reader controls. It fails
elsewhere, and the page says so where it shows it.

This is the status quo and it is a defensible permanent answer. Everything below is
about whether reaching further is worth what it costs.

### 1. A host-supplied proxy hook — the recommendation

The runtime already builds the URL it fetches. Adding one option:

```js
createNushellWorker({
    wasm,
    httpProxy: "https://proxy.example.com/fetch?url=",
})
```

turns `http get https://example.com/data.json` into a request to the proxy with the
target URL as a parameter. About ten lines in `runtime/http.js`, and it changes
nothing when the option is absent.

What makes this the right shape is what it does *not* decide. This project ships no
proxy and makes no promise about one. The demo page does not set the option, so its
masthead stays true. A consumer that wants the capability supplies its own endpoint
and owns the safety question — and a consumer like CodeCompared, whose cheatsheet
rows use a small fixed set of URLs, can answer that question with a five-entry
allowlist.

### 2. A proxy this project runs, on Cloudflare Workers

Technically a page of code: read the target URL, refuse anything not allowed, forward
the request, copy the response back with `Access-Control-Allow-Origin`.

Everything hard about it is in "refuse anything not allowed" — see the next section.
The verdict is that this is only reasonable with an allowlist, and an allowlist is
only maintainable when the set of URLs is known in advance, which for a page that
invites strangers to type arbitrary snippets it is not.

### 3. A CORS proxy someone else runs

`corsproxy.io`, `allorigins.win` and the like. Do not. Every request a reader makes,
including anything they typed, would go to a third party with no relationship to this
project and no stated retention policy. The page promises the opposite of that.

---

If a proxy is run anyway, here is how not to get burned
-------------------------------------------------------

Assume it will be found. A URL that fetches arbitrary URLs is discovered by scanners
within days of being linked from a public page.

**Allowlist the destinations.** Not a blocklist — an allowlist of exact hosts. This
is the single control that turns an open relay into a feature. Everything below is a
second line of defense for when the allowlist is wider than it should be.

**Refuse private address space, after resolving.** Block `localhost`, `127.0.0.0/8`,
`10/8`, `172.16/12`, `192.168/16`, `169.254/16` (cloud metadata lives at
`169.254.169.254`), `::1` and unique local addresses. Resolve the name first and check
the address, or a hostname that resolves to `127.0.0.1` walks straight past a check
made on the string.

**Refuse redirects, or re-check every hop.** A permitted host that answers `302
http://169.254.169.254/` defeats a check made only on the first URL.

**Allow only `http` and `https`.** Not `file:`, not `gopher:`, not `data:`.

**Do not forward credentials.** Strip `Cookie` and `Authorization` on the way out and
`Set-Cookie` on the way back. A proxy that forwards them lets any page on the internet
make authenticated requests as whoever last used it.

**Cap everything.** Response size, timeout, redirects, and requests per address per
minute. Cloudflare's rate limiting does the last one without code.

**Log nothing you would not want to be asked about.** The proxy sees every URL a
reader types. The most defensible position is to log counts and error rates and never
the URLs themselves, and to say so.

**Say it on the page.** If the demo page ever routes through a proxy, the masthead
has to stop claiming nothing is sent anywhere, and the network section has to name
where requests go. That is not a legal formality — it is the same standard the rest of
this project holds itself to about what is real and what is simulated.

---

What a proxy still would not fix
--------------------------------

Worth writing down, because "add a proxy" sounds like it closes the gap and it does
not:

* **The reader's own network is unreachable.** `http get http://localhost:3000` or
  anything on a LAN cannot work through a public proxy, and those are exactly the
  URLs a developer is most likely to try.
* **The target sees the proxy.** Rate limits, geolocation, IP allowlists and abuse
  heuristics all key on the proxy's address, shared by every reader.
* **Authentication does not survive.** Anything using cookies or a bearer token the
  reader holds cannot be forwarded without the proxy holding credentials, which it
  must not.
* **It is a server.** The whole claim of this build is that a real Nushell runs with
  nothing behind it. A proxy is a thing to operate, pay for, and keep from being
  abused, forever.

---

Verdict
-------

Build **option 1**, the host-supplied hook, whenever there is a consumer that wants
it. It is small, it is honest, and it puts the safety decision with the party that
has the information to make it.

Do not run a public proxy for the demo page. The page is better served by working
honestly against the hosts that permit it and saying plainly why the others fail —
which is what it does now.
