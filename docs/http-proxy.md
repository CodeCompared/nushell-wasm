Getting past CORS, and what it costs to do it safely
====================================================

*Written 2026-08-12, after `http get` landed. Nothing here is built. `http get` works
today against hosts that allow a page to read them, and fails against the rest; this
is the record of what could be done about that and what each answer would cost.*

First, what a proxy is here
---------------------------

Plain version, because the rest of this document is useless without it.

A browser refuses to let this page read a response from `example.com` unless
`example.com` sends a header saying it may. `example.com` will not, and cannot be
made to.

**A server, though, has no such restriction.** Servers talk to each other freely; CORS
is a rule browsers impose on pages, not a rule of the internet. So instead of asking
the browser to fetch `example.com` — which it will do but not let us read — we ask it
to fetch *our own server*, handing over the address we actually want:

```
     page                    the proxy                  example.com
      |                          |                           |
      |-- GET /?url=example.com -->                          |
      |                          |--- GET example.com ------->|
      |                          |<-- the response -----------|
      |<-- the response, plus    |                           |
      |    Access-Control-       |                           |
      |    Allow-Origin: *       |                           |
```

The browser is satisfied, because the response it is being asked to read comes from a
server that has explicitly permitted it. That intermediary is **the proxy**. It is a
real server somebody has to run.

### The proxy and the hook are two different things

This distinction runs through the whole document, so it is worth being blunt:

|               | what it is                                                                              | who builds it | who runs it                                         |
| ------------- | --------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------- |
| **the hook**  | ten lines in `runtime/http.js` that send the request to a proxy instead of straight out | this project  | nobody — it is code                                 |
| **the proxy** | a deployed server that forwards requests and adds the header                            | anybody       | somebody, forever, and it costs money and attention |

The hook is inert until it is pointed at something. Building it commits this project
to nothing; running a proxy is an ongoing obligation.

### And a warning about the word "worker"

Three unrelated things in this project are called workers. They are not related and
confusing them makes this document unreadable:

* **Web Worker** — a background thread inside the browser tab. This is where the
  Nushell engine runs, and what `createNushellWorker` creates. It is not a server and
  has nothing to do with Cloudflare.
* **Node worker thread** — the same idea in Node, used by `runtime/fetch-worker.js`
  and the test server.
* **Cloudflare Worker** — a program that runs on Cloudflare's servers. This is one
  candidate for *hosting the proxy*, alongside a small Node service, Deno Deploy, or
  nginx with three lines of configuration.

When this document says a proxy could be "a Cloudflare Worker", it means the third
one. `createNushellWorker({ httpProxy })` is the first one, being told where the third
one lives.

---

The short version
-----------------

A proxy would work, it is not difficult, and it would let `http get` reach any site.
Two things are true about it that are worth deciding on deliberately:

1. **It does not close the gap so much as move it.** Requests reach the target from
   the proxy rather than from the reader, so anything keyed on the caller's address,
   cookies or credentials behaves differently — and `http get http://localhost:3000`
   becomes impossible rather than merely blocked.
2. **An unrestricted proxy is an open relay.** This is the real cost, and it is
   operational rather than philosophical: a public URL that fetches arbitrary URLs
   gets found by scanners and used for things you did not intend.

The second one has a wrinkle specific to a demo page. An allowlist of permitted
destinations is what makes a proxy safe — but a page that invites strangers to type
any URL they like cannot have one, or the feature does not work. So the two useful
positions are quite far apart:

* **A proxy for a known set of URLs** (CodeCompared's cheatsheet rows, say) is easy
  and safe, because the allowlist writes itself.
* **A proxy for the demo page** means running something closer to an open relay, with
  rate limits and private-address blocking instead of an allowlist. That is a real
  thing people operate successfully — it is a choice about appetite, not a technical
  barrier.

**Build the hook either way**: it is small, it is inert by default, and it is what
makes both positions available without deciding between them now.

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

### 1. The hook, with no proxy behind it yet

The runtime already builds the URL it fetches. Adding one option:

```js
createNushellWorker({
    wasm,
    httpProxy: "https://proxy.example.com/fetch?url=",
})
```

Concretely, this is the whole change in `runtime/http.js`. Today it builds:

```js
const address = origin + target;          // https://example.com/data.json
```

With the option set it builds:

```js
const address = httpProxy
    ? httpProxy + encodeURIComponent(origin + target)
    : origin + target;
```

That is it. Ten lines with the plumbing to carry the option through the worker, and
byte-identical behavior when the option is absent.

What makes this worth building on its own is that it decides nothing. It is the piece
that has to exist before *any* of the positions below are available, and it costs
nothing to leave unpointed.

### 2. A proxy for a known, fixed set of URLs

The easy and safe case. CodeCompared is exactly this: its cheatsheet rows use a
handful of URLs that are decided when the page is written, so the proxy can refuse
everything else outright. An allowlist of five hosts is not a security posture that
needs maintaining — it is a constant.

If the goal is "the `http get` rows on the comparison pages work", this is the whole
answer and it is a small piece of work.

### 3. A proxy for the demo page

Harder, because the demo page is a box that strangers type arbitrary URLs into. There
is no allowlist to write, so the protection has to come from limits rather than from
a list: block private address ranges, cap size and rate, strip credentials, refuse
redirects to anywhere newly disallowed. The next section is that checklist.

This is a real thing people run — every public CORS proxy is this — and Cloudflare's
own rate limiting does a good part of it without code. It is a question of appetite
for operating something, not a technical barrier. What should be decided deliberately
is that the page would then be sending every URL a reader types to a server, and the
page should say so plainly, because that is a fact readers would want.

### 4. A CORS proxy someone else runs

`corsproxy.io`, `allorigins.win` and the like. The objection here is not squeamish:
every request a reader makes, including whatever they typed, goes to a third party
with no relationship to this project, no stated retention policy, and no reason to
still be there next year. If a proxy is worth having it is worth controlling.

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

**Say it on the page.** Not because the current wording has to be defended — it is a
sentence and it can be rewritten — but because "where does what I type go" is a fact a
reader would want and cannot discover for themselves.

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
* **It is a server.** Something to deploy, pay for, monitor and keep from being
  abused, for as long as the page exists. That is the honest cost, and it is an
  ongoing one rather than a one-off.

---

Verdict
-------

**Build the hook.** It is ten lines, it changes nothing until it is pointed at
something, and every other option needs it first. There is no reason to defer it.

**Then it is two separate decisions, not one:**

*For CodeCompared's `http get` rows* — worth doing, and easy. The set of URLs is
fixed, so the proxy allowlists them and there is no open-relay problem to solve. This
is the case where a proxy is straightforwardly a good idea.

*For the demo page* — a genuine judgment call, and it belongs to whoever will operate
the thing. The capability is real and readers would use it. The cost is a server that
fetches arbitrary URLs for strangers, which needs the whole checklist above and then
needs watching. If the appetite is there it is perfectly buildable; if it is not, the
page works honestly against the many hosts that do permit it and says why the others
fail.

What should not decide it is the current wording of the page. That is editable.

