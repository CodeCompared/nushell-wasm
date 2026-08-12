// `http get` and friends, in the browser build and under the local `nu`.
//
// These are the first tests in the suite that involve a network, and they are built
// so that the ordinary run does not depend on anyone else's: a small server starts
// here, both engines fetch from it, and the two outputs are compared byte for byte
// exactly as everywhere else. Only the last test in the file reaches the real
// internet, and it skips itself when it cannot.
//
// What these can and cannot prove. Under Node the blocking round trip is
// `Atomics.wait` against a helper thread, which is what `runtime/http.js` uses for
// both the in-thread host and the worker host. A browser worker instead uses
// synchronous `XMLHttpRequest`, and no test here exercises that path — nothing in
// Node has an `XMLHttpRequest` to exercise. Loading the demo page in a real browser
// is what covers it.

import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { describe, it, before, after } from "node:test";
import { Worker } from "node:worker_threads";

import { createNushellWorker } from "../runtime/nushell.js";
import {
    loadNushell,
    localNushellVersion,
    removeDirectory,
    runLocalNushell,
    WASM_PATH,
    writeSeedFiles,
} from "./support.js";

const available = localNushellVersion() !== null;

describe("http, against a local server", () => {
    let server;
    let origin;

    before(async () => {
        // The server runs in its own thread. `tests/http-server.js` explains why: this
        // thread spends most of the run stopped dead, in `execFileSync` waiting for
        // `nu` or in `Atomics.wait` waiting for a fetch, and both of those are waiting
        // on the server. Sharing an event loop with it deadlocks the whole run.
        server = new Worker(new URL("./http-server.js", import.meta.url));
        const port = await new Promise((resolve, reject) => {
            server.once("message", (message) => resolve(message.port));
            server.once("error", reject);
        });
        origin = `http://127.0.0.1:${port}`;
    });

    after(() => server?.terminate());

    /// Snippets that must produce identical output in both engines.
    ///
    /// Written as functions of the origin because the port is chosen at run time.
    const IDENTICAL = [
        (at) => `http get ${at}/greeting`,
        // The one that sells it: JSON from a server, queried like a spreadsheet.
        (at) => `http get ${at}/releases.json | where not draft | select tag_name published_at`,
        (at) => `http get ${at}/releases.json | describe`,
        // Content negotiation. `http get` parses by content type the same way `open`
        // parses by extension, so a CSV endpoint arrives as a table, not a string.
        (at) => `http get ${at}/regions.csv | where latency < 50 | get region`,
        (at) => `http get ${at}/regions.csv | describe`,
        // Joining a local file and a remote one in a single pipeline.
        (at) =>
            `open servers.csv | join (http get ${at}/regions.csv) region | select name region latency`,
        (at) => `http get --full ${at}/greeting | get status`,
        (at) => `http post --content-type application/json ${at}/echo {tag: "x"} | get received`,
        (at) => `http get --allow-errors ${at}/unavailable`,
        (at) => `http get --full --allow-errors ${at}/unavailable | get status`,
        // A verb with no body of its own. Only `content-type` is compared: the header
        // list also carries `date` and `keep-alive`, which cannot agree between two
        // requests a second apart, and `connection`, which the browser owns.
        (at) => `http head ${at}/greeting | where name == content-type | get value.0`,
    ];

    for (const build of IDENTICAL) {
        it(build("<origin>"), { skip: available ? false : "nu is not installed" }, async () => {
            const snippet = build(origin);
            const nushell = await loadNushell();
            const directory = writeSeedFiles();

            try {
                const browser = nushell.runCode(snippet);
                const local = runLocalNushell(snippet, directory);

                assert.ok(local.ok, `the local nu could not run this snippet: ${local.error}`);
                assert.ok(
                    browser.ok,
                    `the WebAssembly build could not run this snippet: ${browser.error}`,
                );
                assert.equal(browser.output, local.output);
            } finally {
                removeDirectory(directory);
            }
        });
    }

    it("reports a server error the way a terminal does", async () => {
        const snippet = `http get ${origin}/unavailable`;
        const nushell = await loadNushell();
        const directory = writeSeedFiles();

        try {
            const browser = nushell.runCode(snippet);
            const local = runLocalNushell(snippet, directory);

            assert.equal(browser.ok, false);
            assert.equal(local.ok, false);
            assert.equal(browser.error.trimEnd(), local.error.trimEnd());
        } finally {
            removeDirectory(directory);
        }
    });

    it("says what went wrong when there is nothing listening", async () => {
        const nushell = await loadNushell();
        // Port 1 is reserved and nothing will be on it.
        const result = nushell.runCode("http get http://127.0.0.1:1/nothing");

        assert.equal(result.ok, false);
        // The host's own words reach the user rather than being flattened into
        // "there was an error establishing a connection".
        assert.match(result.error, /127\.0\.0\.1:1/);
    });

    it("sends every request through a proxy when the host names one", async () => {
        // The whole of the proxy hook. A browser cannot read a response from a site
        // that does not permit it, but it can read one from a server that does — so a
        // host may route requests through such a server. This project ships no proxy
        // and this option is unset unless somebody sets it; see docs/http-proxy.md.
        const engine = await loadNushell(undefined, { httpProxy: `${origin}/proxy?url=` });

        // A site that does not exist, so a result can only mean the request was
        // rerouted rather than attempted directly.
        const result = engine.runCode(
            "http get https://nowhere.invalid/data.json | get proxied",
        );

        assert.equal(result.ok, true, result.error);
        assert.equal(result.output.trim(), "https://nowhere.invalid/data.json");
    });

    it("goes straight out when no proxy is named", async () => {
        const engine = await loadNushell();
        const result = engine.runCode(`http get ${origin}/greeting`);

        assert.equal(result.ok, true, result.error);
        assert.equal(result.output.trim(), "hello from the server");
    });

    it("refuses --insecure and --unix-socket rather than ignoring them", async () => {
        const nushell = await loadNushell();

        for (const [flag, snippet] of [
            ["--insecure", `http get --insecure ${origin}/greeting`],
            ["--unix-socket", `http get --unix-socket /tmp/x ${origin}/greeting`],
        ]) {
            const result = nushell.runCode(snippet);
            assert.equal(result.ok, false, `${flag} was accepted`);
            assert.match(result.error, new RegExp(`${flag} is not available`));
        }
    });

    it("runs the same in the worker host as on the calling thread", async () => {
        // Under Node both hosts take the same route — a helper thread and
        // `Atomics.wait` — because Node permits that on its main thread. So this says
        // the plumbing survives being nested one worker deep, not that the browser's
        // synchronous-XMLHttpRequest path works; nothing in Node can say that.
        const snippet = `http get ${origin}/releases.json | get tag_name | str join ","`;
        const worker = await createNushellWorker({
            wasm: await WebAssembly.compile(await readFile(WASM_PATH)),
        });

        try {
            const inWorker = await worker.runCode(snippet);
            const inThread = (await loadNushell()).runCode(snippet);

            assert.equal(inWorker.ok, true, inWorker.error);
            assert.equal(inWorker.output, inThread.output);
        } finally {
            await worker.terminate();
        }
    });
});

describe("http, against the real internet", () => {
    // The rest of this file proves the plumbing. This proves that the plumbing is
    // connected to something: a real host, over TLS, that a browser is actually
    // allowed to read because it sends `Access-Control-Allow-Origin: *`. It is the
    // only test here that can fail for a reason that is nobody's fault, so it skips
    // itself when the network is not there — which includes the 403 api.github.com
    // starts returning once an unauthenticated address has spent its sixty requests
    // for the hour.
    let reachable = false;

    before(async () => {
        try {
            const response = await fetch("https://api.github.com/repos/nushell/nushell", {
                signal: AbortSignal.timeout(10_000),
            });
            reachable = response.ok;
        } catch {
            reachable = false;
        }
    });

    it("fetches a real API over TLS", async (context) => {
        if (!reachable) {
            context.skip("api.github.com is not reachable");
            return;
        }

        const nushell = await loadNushell();
        const result = nushell.runCode(
            "http get https://api.github.com/repos/nushell/nushell | get name",
        );

        assert.equal(result.ok, true, result.error);
        assert.equal(result.output.trim(), "nushell");
    });
});
