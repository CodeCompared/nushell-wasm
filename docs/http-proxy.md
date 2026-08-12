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
2. **An unrestricted proxy is an open relay** — but "unrestricted" is doing all the
   work in that sentence, and the restrictions available are stronger than they first
   appear. See the next section, which walks through them honestly rather than
   waving at the risk.

**Build the hook either way**: it is small, it is inert by default, and it is what
makes every position below available without deciding between them now.

---

How much of the risk the obvious defenses actually remove
---------------------------------------------------------

An earlier draft of this document called a demo-page proxy "close to an open relay".
That was overstated, and worth correcting properly, because the two most obvious
defenses are more effective than that phrasing suggests.

### Checking `Origin` stops other people's *pages*

Browsers attach an `Origin` header to cross-origin requests and **a page cannot
change it** — it is one of the headers `runtime/http.js` lists as owned by the
browser, for exactly this reason. So a proxy that refuses anything without
`Origin: https://codecompared.to` cannot be used by some other website's JavaScript.
That removes the entire class of "someone embeds your proxy in their page".

What it does not stop is a script. `curl -H 'Origin: https://codecompared.to'` sets it
freely, because curl is not a browser and nothing obliges it to tell the truth. So
`Origin` is a strong lock against browsers and no lock at all against a determined
person with a terminal.

That is still worth having. Nearly all incidental abuse is drive-by: scanners find an
open URL and use it. They do not usually guess which `Origin` a proxy wants.

### Allowing only GET removes most of the rest

Restricting to `GET` — no POST, PUT, DELETE, no request bodies forwarded — takes away
the ability to *write* anything through the proxy. What remains is fetching, which is
a much smaller problem than fetching-and-submitting.

### So what is the real residual risk?

Four things, in the order they are likely to actually happen:

1. **Bandwidth and cost.** Someone discovers the proxy and pulls large files through
   it. Bounded by a response size cap and a per-address rate limit; on Cloudflare the
   free tier's request ceiling is itself a backstop.
2. **Laundering.** Someone uses the proxy to hide where their requests come from while
   scraping or probing a third party. The complaint arrives at *your* domain, and the
   consequence is reputational — your address gets blocked, or your host asks
   questions. Rate limits shrink this but do not remove it.
3. **Reaching things that are not public.** A proxy that resolves and fetches whatever
   it is given can be pointed at addresses only it can reach. On a self-hosted proxy
   that means your internal network; on Cloudflare Workers there is no internal
   network to reach, which genuinely lowers this risk rather than merely mitigating
   it. Blocking private address ranges after resolution closes what remains.
4. **Serving unpleasant content from your domain.** Anything fetched appears to come
   from your origin. A `Content-Disposition: attachment` and a strict
   `Content-Security-Policy` on the response stop it being *executed* as your site.

None of that is theoretical, and none of it is unmanageable. The honest summary is:
**with `Origin` checking, GET only, private ranges blocked, and size and rate caps, a
demo-page proxy is a normal thing to operate, not a reckless one.** The remaining
question is whether you want to operate anything at all — which is a real question,
because a server is a commitment that does not end.

### And the easy case is genuinely easy

For a fixed set of URLs — CodeCompared's cheatsheet rows — none of the above applies.
The proxy allowlists five hosts, refuses everything else, and there is no residual
risk to weigh. If that is the goal, it is a small piece of work with no ongoing
judgment attached.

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

Harder, because the demo page is a box strangers type arbitrary URLs into, so there is
no allowlist to write. The protection comes from the layers above instead: require the
page's own `Origin`, allow only GET, block private address ranges after resolving,
cap size and rate, strip credentials, re-check every redirect hop.

This is a real thing people run — every public CORS proxy is this — and Cloudflare's
rate limiting supplies a good part of it without code. What should be decided
deliberately is that the page would then be sending every URL a reader types to a
server, and the page should say so, because that is a fact readers would want and
cannot discover for themselves.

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

**Allowlist the destinations, if the set is known.** Not a blocklist — an allowlist of
exact hosts. Where it is possible it is the single control that settles the question
outright. Where it is not, as on the demo page, the rest of this list is what stands
in for it.

**Require the `Origin` header you expect.** A browser sets it and a page cannot forge
it, so this shuts out every other website's JavaScript. It does not shut out `curl`,
which can send whatever it likes — but scanners looking for open proxies do not
generally guess the right one.

**Allow only GET.** No bodies forwarded, nothing written through the proxy. Most of
what makes an open proxy dangerous needs a verb this removes.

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
something, and every other option needs it first. **Built 2026-08-12** —
`createNushell` and `createNushellWorker` both take `httpProxy`, and
`tests/http.test.js` proves a request routes through it and that nothing changes when
it is absent.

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

