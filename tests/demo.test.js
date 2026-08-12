// Every example on the demo page, diffed against the local `nu`.
//
// The page is the first thing anyone sees, so an example that quietly behaves
// differently in the browser than it does in a terminal is the worst possible
// advertisement. Clicking Run and reading the output does not catch that; this does.

import { strict as assert } from "node:assert";
import { describe, it, before } from "node:test";

import { GROUPS, PLAYGROUND, SEED_FILES } from "../demo/examples.js";
import {
    loadNushell,
    localNushellVersion,
    removeDirectory,
    runLocalNushell,
    writeSeedFiles,
} from "./support.js";

const available = localNushellVersion() !== null;

/// Examples whose output cannot match, with the reason.
///
/// Empty, and worth keeping so that the next divergence has somewhere to be written
/// down with its reason rather than being quietly excluded.
///
/// `ls` used to be here. A directory's size comes from the host filesystem, and an
/// in-memory one has no blocks to count, so this build reported `0 B` and the two
/// engines could not agree. That was read as "no number would match every machine",
/// which is true and was the wrong conclusion: picking nothing matches *nowhere*.
/// The host now reports what the reader's own platform would — see `directorySize`
/// in runtime/engine.js — and `ls` is held to the same standard as everything else.
const DIVERGES = new Map();

const EXAMPLES = [
    { group: "playground", label: "the playground snippet", source: PLAYGROUND },
    ...GROUPS.flatMap((group) =>
        group.examples.map((example) => ({
            group: group.title,
            needsNetwork: group.needsNetwork === true,
            ...example,
        })),
    ),
];

/// Whether the host the network examples use will answer.
///
/// Those examples are still held to byte-for-byte agreement — both engines fetch the
/// same URL seconds apart, so a changing API is not really a risk — but a suite that
/// fails on a train is no use to anyone, so they skip when there is nothing to reach.
///
/// Anything other than a 2xx counts as unreachable, which deliberately includes the
/// 403 that api.github.com returns once an unauthenticated address has used its sixty
/// requests in an hour. One run of this suite spends about a dozen of them, so a few
/// runs back to back will hit it, and skipping is the right answer when it happens.
let networkAvailable = false;

describe("the demo page examples", () => {
    before(async () => {
        try {
            const response = await fetch("https://api.github.com/repos/nushell/nushell", {
                signal: AbortSignal.timeout(10_000),
            });
            networkAvailable = response.ok;
        } catch {
            networkAvailable = false;
        }
    });

    for (const { group, label, source, expectFailure, needsNetwork } of EXAMPLES) {
        it(`${group}: ${label}`, { skip: available ? false : "nu is not installed" }, async (context) => {
            if (needsNetwork && !networkAvailable) {
                context.skip("api.github.com is not reachable");
                return;
            }
            const nushell = await loadNushell(SEED_FILES);
            const directory = writeSeedFiles(SEED_FILES);

            try {
                const browser = nushell.runCode(source);
                const local = runLocalNushell(source, directory);

                if (expectFailure) {
                    // The example exists to show an error report, so the report is
                    // what has to match — that is the thing being demonstrated.
                    assert.equal(local.ok, false, "this example was supposed to fail");
                    assert.equal(browser.ok, false, "this example was supposed to fail");
                    assert.equal(browser.error.trimEnd(), local.error.trimEnd());
                    return;
                }

                assert.ok(local.ok, `the local nu could not run this example: ${local.error}`);
                assert.ok(
                    browser.ok,
                    `the demo page would show an error for this example: ${browser.error}`,
                );

                if (DIVERGES.has(source)) {
                    assert.ok(browser.output.length > 0, "the example produced no output");
                } else {
                    assert.equal(browser.output, local.output);
                }
            } finally {
                removeDirectory(directory);
            }
        });
    }

    it("seeds a filesystem the examples can actually use", async () => {
        const nushell = await loadNushell(SEED_FILES);

        // Several examples read these by name; a typo in the seed would only show up
        // as a puzzling error on the page.
        for (const path of ["readme.md", "servers.csv", "settings.json", "logs/monday.log"]) {
            assert.ok(nushell.readFile(path) !== null, `${path} is missing from the demo seed`);
        }
    });
});
