// The demo page. Loads the engine once, then wires every example to it.

import { createNushell } from "../runtime/nushell.js";
import { renderAnsi } from "./ansi.js";
import { GROUPS, PLAYGROUND, SEED_FILES } from "./examples.js";

const status = document.getElementById("status");
const fileTree = document.getElementById("file-tree");

/// The modifier this machine's keyboard actually has.
///
/// Apple hardware means Command; Windows, Linux and the BSDs mean Control. The
/// shortcut itself accepts either — only the label changes, because showing
/// someone a key their keyboard does not have is worse than showing nothing.
///
/// `userAgentData` reports "macOS"; the older `platform` reports "MacIntel" —
/// and so does an iPad since iPadOS 13, unless the browser is in mobile mode, in
/// which case it says "iPad". Every Apple platform is matched: any keyboard
/// paired with one of them has a Command key and no Control-Enter convention.
const RUN_MODIFIER = /mac|iphone|ipad|ipod/i.test(
    navigator.userAgentData?.platform ?? navigator.platform ?? "",
)
    ? "⌘"
    : "Ctrl";

let nushell;

/// Builds one runnable example: source, a Run button, and somewhere for output.
function buildExample(container, { label, source }) {
    const example = document.createElement("div");
    example.className = "example";

    if (label) {
        const heading = document.createElement("h3");
        heading.textContent = label;
        example.append(heading);
    }

    const editor = document.createElement("textarea");
    editor.className = "source";
    editor.value = source;
    editor.spellcheck = false;
    editor.rows = source.split("\n").length;

    const controls = document.createElement("div");
    controls.className = "controls";

    const run = document.createElement("button");
    run.textContent = "Run";
    run.disabled = true;

    const hint = document.createElement("span");
    hint.className = "hint";
    hint.textContent = `editable — ${RUN_MODIFIER} + Enter`;

    const output = document.createElement("pre");
    output.className = "output";
    output.hidden = true;

    controls.append(run, hint);
    example.append(editor, controls, output);
    container.append(example);

    const evaluate = () => {
        const result = nushell.runCode(editor.value);
        const text = result.ok
            ? result.output || "(no output)"
            : `${result.output}${result.error}`;

        output.hidden = false;
        // `renderAnsi` escapes everything it does not turn into a span, so this is
        // not a way for snippet output to inject markup into the page.
        output.innerHTML = renderAnsi(text);
        output.classList.toggle("failed", !result.ok);
        refreshFileTree();
    };

    run.addEventListener("click", evaluate);
    editor.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            evaluate();
        }
    });

    // Keep the box the size of its contents while it is being edited.
    editor.addEventListener("input", () => {
        editor.rows = Math.max(2, editor.value.split("\n").length);
    });

    return run;
}

function refreshFileTree() {
    const lines = [];

    const walk = (path, indent) => {
        const names = nushell.listDirectory(path) ?? [];
        for (const name of names.sort()) {
            const child = `${path}/${name}`;
            const isDirectory = nushell.listDirectory(child) !== null;
            lines.push(`${indent}${name}${isDirectory ? "/" : ""}`);
            if (isDirectory) {
                walk(child, `${indent}    `);
            }
        }
    };

    walk(nushell.home, "");
    fileTree.textContent = lines.join("\n") || "(empty)";
}

/// Throws the filesystem away and starts over with the seed files.
///
/// Nothing resets on its own: the whole point of one shared filesystem is that a
/// file saved by one example is there for the next one, and quietly undoing that
/// between runs would make the examples lie about what they do. But a person who has
/// deleted `servers.csv` should not have to reload the page.
async function reset(module) {
    nushell = await createNushell({ wasm: module, files: SEED_FILES, color: true });
    refreshFileTree();
}

async function main() {
    const buttons = [];

    buttons.push(buildExample(document.getElementById("playground"), { source: PLAYGROUND }));

    const examples = document.getElementById("examples");
    for (const group of GROUPS) {
        const section = document.createElement("section");
        section.className = "panel";

        const heading = document.createElement("h2");
        heading.textContent = group.title;

        const blurb = document.createElement("p");
        blurb.textContent = group.blurb;

        section.append(heading, blurb);
        for (const example of group.examples) {
            buttons.push(buildExample(section, example));
        }
        examples.append(section);
    }

    const started = performance.now();
    // Compiled once and kept: resetting the filesystem re-instantiates the module,
    // and compiling thirteen megabytes again for that would be absurd.
    const module = await WebAssembly.compileStreaming(
        fetch(new URL("../dist/nushell.wasm", import.meta.url)),
    );
    nushell = await createNushell({
        wasm: module,
        files: SEED_FILES,
        // The page can render escapes, so it asks for what a terminal would get.
        color: true,
    });

    // The first snippet is the expensive one: the engine parses the whole Nushell
    // standard library before it can run anything, and then caches it. Timing after
    // these two says what the first Run button will actually feel like.
    const commands = nushell.runCode("scope commands | length").output.trim();
    const filesystem = nushell
        .runCode("scope commands | where category == filesystem | length")
        .output.trim();
    const seconds = ((performance.now() - started) / 1000).toFixed(1);

    status.textContent =
        `Ready in ${seconds}s — ${commands} commands, ${filesystem} of them filesystem commands.`;
    status.classList.add("ready");

    for (const button of buttons) {
        button.disabled = false;
    }

    const resetButton = document.getElementById("reset");
    resetButton.disabled = false;
    resetButton.addEventListener("click", async () => {
        resetButton.disabled = true;
        await reset(module);
        resetButton.disabled = false;
    });

    refreshFileTree();
}

main().catch((failure) => {
    status.textContent = `The engine could not start: ${failure.message}`;
    status.classList.add("failed");
    console.error(failure);
});
