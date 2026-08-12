// The demo page. Loads the engine once, then wires every example to it.

import { createNushellWorker } from "../runtime/nushell.js";
import { renderAnsi } from "./ansi.js";
import { GROUPS, PLAYGROUND, SEED_FILES } from "./examples.js";

const status = document.getElementById("status");
const fileTree = document.getElementById("file-tree");

/// The modifier this machine's keyboard actually has.
///
/// Apple hardware means Command; Windows, Linux and the BSDs mean Control. The
/// shortcut itself accepts either — only the label changes, because showing someone
/// a key their keyboard does not have is worse than showing nothing.
///
/// `userAgentData` reports "macOS"; the older `platform` reports "MacIntel" — and so
/// does an iPad since iPadOS 13, unless the browser is in mobile mode, in which case
/// it says "iPad". Every Apple platform is matched: any keyboard paired with one of
/// them has a Command key and no Control-Enter convention.
const RUN_MODIFIER = /mac|iphone|ipad|ipod/i.test(
    navigator.userAgentData?.platform ?? navigator.platform ?? "",
)
    ? "⌘"
    : "Ctrl";

let nushell;

/// Two digits, so the section and example numbers stay in one column.
function number(value) {
    return String(value).padStart(2, "0");
}

/// Builds one runnable example: a numbered heading, the source, and a terminal.
function buildExample(container, { label, source }, ordinal) {
    const example = document.createElement("article");
    example.className = "example";

    if (label) {
        const head = document.createElement("div");
        head.className = "example-head";

        const index = document.createElement("span");
        index.className = "example-number";
        index.setAttribute("aria-hidden", "true");
        index.textContent = number(ordinal);

        const heading = document.createElement("h3");
        heading.textContent = label;

        head.append(index, heading);
        example.append(head);
    }

    const editor = document.createElement("div");
    editor.className = "editor";

    const field = document.createElement("textarea");
    field.className = "source";
    field.value = source;
    field.spellcheck = false;
    field.rows = source.split("\n").length;
    field.setAttribute("aria-label", label ? `Source for: ${label}` : "Nushell source");

    const controls = document.createElement("div");
    controls.className = "controls";

    const run = document.createElement("button");
    run.textContent = "Run";
    run.disabled = true;

    const hint = document.createElement("span");
    hint.className = "hint";
    hint.textContent = `editable · ${RUN_MODIFIER} + Enter`;

    const output = document.createElement("pre");
    output.className = "output";
    output.hidden = true;
    output.tabIndex = 0;

    controls.append(run, hint);
    editor.append(field, controls);
    example.append(editor, output);
    container.append(example);

    // The engine answers from a worker now, so this waits — and the page stays
    // responsive while it does. The button says so and refuses a second run rather
    // than queuing one behind the first.
    const evaluate = async () => {
        if (run.disabled) {
            return;
        }

        run.disabled = true;
        run.textContent = "Running";

        try {
            const result = await nushell.runCode(field.value);
            const text = result.ok
                ? result.output || "(no output)"
                : `${result.output}${result.error}`;

            output.hidden = false;
            // `renderAnsi` escapes everything it does not turn into a span, so this is
            // not a way for snippet output to inject markup into the page.
            output.innerHTML = renderAnsi(text);
            output.classList.toggle("failed", !result.ok);
            await refreshFileTree();
        } finally {
            run.textContent = "Run";
            run.disabled = false;
        }
    };

    run.addEventListener("click", evaluate);
    field.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            evaluate();
        }
    });

    // Keep the box the size of its contents while it is being edited.
    field.addEventListener("input", () => {
        field.rows = Math.max(2, field.value.split("\n").length);
    });

    return run;
}

/// Adds one entry to the spine, and hands back the link.
function addSpineEntry(spine, identifier, ordinal, title) {
    const entry = document.createElement("li");
    const link = document.createElement("a");
    link.href = `#${identifier}`;

    const index = document.createElement("span");
    index.className = "spine-number";
    index.setAttribute("aria-hidden", "true");
    index.textContent = ordinal;

    const name = document.createElement("span");
    name.textContent = title;

    link.append(index, name);
    entry.append(link);
    spine.append(entry);
    return link;
}

/// Builds one titled section of examples, and its entry in the spine.
function buildSection(group, index, spine) {
    const identifier = `section-${index}`;
    const ordinal = number(index);

    const section = document.createElement("section");
    section.className = "section";
    section.id = identifier;

    const head = document.createElement("div");
    head.className = "section-head";

    const heading = document.createElement("h2");
    const headingNumber = document.createElement("span");
    headingNumber.className = "section-number";
    headingNumber.setAttribute("aria-hidden", "true");
    headingNumber.textContent = ordinal;
    const headingText = document.createElement("span");
    headingText.textContent = group.title;
    heading.append(headingNumber, headingText);

    const blurb = document.createElement("p");
    blurb.textContent = group.blurb;

    head.append(heading, blurb);

    // Everything else on this page runs with the network unplugged. Saying so where
    // a section does not means a reader who is offline, or behind a proxy, or on a
    // host that will not let a page read it, sees the failure for what it is.
    if (group.needsNetwork) {
        const notice = document.createElement("p");
        notice.className = "needs-network";
        notice.textContent =
            "These examples need a live connection, and will fail against any host " +
            "that does not allow a page to read it.";
        head.append(notice);
    }

    section.append(head);

    addSpineEntry(spine, identifier, ordinal, group.title);
    return section;
}

/// Marks the section the reader is in, so the spine says where they are.
function followScroll() {
    const links = new Map(
        [...document.querySelectorAll(".spine a")].map((link) => [
            link.getAttribute("href").slice(1),
            link,
        ]),
    );

    const observer = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                if (entry.isIntersecting) {
                    for (const link of links.values()) {
                        link.removeAttribute("aria-current");
                    }
                    links.get(entry.target.id)?.setAttribute("aria-current", "true");
                }
            }
        },
        // A band across the top: the section whose heading has just passed under the
        // top of the window is the one being read.
        { rootMargin: "0px 0px -70% 0px" },
    );

    for (const identifier of links.keys()) {
        const section = document.getElementById(identifier);
        if (section !== null) {
            observer.observe(section);
        }
    }
}

async function refreshFileTree() {
    const lines = [];

    const walk = async (path, indent) => {
        const names = (await nushell.listDirectory(path)) ?? [];
        for (const name of names.sort()) {
            const child = `${path}/${name}`;
            const isDirectory = (await nushell.listDirectory(child)) !== null;
            lines.push(`${indent}${name}${isDirectory ? "/" : ""}`);
            if (isDirectory) {
                await walk(child, `${indent}    `);
            }
        }
    };

    await walk(nushell.home, "");
    fileTree.textContent = lines.join("\n") || "(empty)";
}

/// Where a deliberate theme choice is remembered. Read by the inline script in
/// index.html, which runs before the first paint.
const THEME_KEY = "nushell-wasm-theme";

/// Auto, then light, then dark, then back to auto.
///
/// Three states rather than two on purpose. A plain light/dark switch has no way back
/// to "whatever this machine says", so a reader who touches it once is stuck with a
/// fixed answer forever — including when their machine turns dark at sunset. Auto is
/// the starting state and it stays reachable.
const THEMES = ["auto", "light", "dark"];

/// Applies a choice and remembers it. "auto" removes both the attribute and the
/// stored value, so the `prefers-color-scheme` rules in the stylesheet take over.
function installThemeToggle() {
    const button = document.getElementById("theme-toggle");
    const state = document.getElementById("theme-state");

    const show = () => {
        const choice = document.documentElement.dataset.theme ?? "auto";
        state.textContent = choice[0].toUpperCase() + choice.slice(1);
        button.setAttribute(
            "aria-label",
            `Color theme: ${state.textContent.toLowerCase()}. Activate to change it.`,
        );
        return choice;
    };

    let choice = show();

    button.addEventListener("click", () => {
        choice = THEMES[(THEMES.indexOf(choice) + 1) % THEMES.length];

        if (choice === "auto") {
            delete document.documentElement.dataset.theme;
        } else {
            document.documentElement.dataset.theme = choice;
        }

        try {
            if (choice === "auto") {
                localStorage.removeItem(THEME_KEY);
            } else {
                localStorage.setItem(THEME_KEY, choice);
            }
        } catch {
            // Storage can be blocked outright. The choice still applies to this page;
            // it just will not survive a reload.
        }

        show();
    });
}

/// Throws the filesystem away and starts over with the seed files.
///
/// Nothing resets on its own: the whole point of one shared filesystem is that a file
/// saved by one example is there for the next one, and quietly undoing that between
/// runs would make the examples lie about what they do. But a person who has deleted
/// `servers.csv` should not have to reload the page.
async function reset() {
    await nushell.reset(SEED_FILES);
    await refreshFileTree();
}

async function main() {
    // Before anything that can be slow. The engine takes twenty seconds to start, and
    // a reader who lands on the wrong theme should not have to wait for it to finish
    // before they can fix that.
    installThemeToggle();

    const buttons = [];
    const spine = document.getElementById("spine-list");

    addSpineEntry(spine, "playground-section", "00", "Playground");
    buttons.push(
        buildExample(document.getElementById("playground"), { source: PLAYGROUND }, 0),
    );

    const examples = document.getElementById("examples");
    let ordinal = 0;

    for (const [index, group] of GROUPS.entries()) {
        const section = buildSection(group, index + 1, spine);
        for (const example of group.examples) {
            ordinal += 1;
            buttons.push(buildExample(section, example, ordinal));
        }
        examples.append(section);
    }

    addSpineEntry(spine, "limits", "99", "Limits");
    followScroll();

    const started = performance.now();
    // Compiled once and kept: resetting the filesystem re-instantiates the module, and
    // compiling thirteen megabytes again for that would be absurd.
    const module = await WebAssembly.compileStreaming(
        fetch(new URL("../dist/nushell.wasm", import.meta.url)),
    );
    nushell = await createNushellWorker({
        wasm: module,
        files: SEED_FILES,
        // The page can render escapes, so it asks for what a terminal would get.
        color: true,
    });

    // The first snippet is the expensive one: the engine parses the whole Nushell
    // standard library before it can run anything, and then caches it. Timing after
    // these two says what the first Run button will actually feel like.
    const commands = (await nushell.runCode("scope commands | length")).output.trim();
    const filesystem = (
        await nushell.runCode("scope commands | where category == filesystem | length")
    ).output.trim();
    const seconds = ((performance.now() - started) / 1000).toFixed(1);

    status.textContent =
        `Ready in ${seconds}s · ${commands} commands, ${filesystem} of them filesystem`;
    status.classList.add("ready");

    for (const button of buttons) {
        button.disabled = false;
    }

    const resetButton = document.getElementById("reset");
    resetButton.disabled = false;
    resetButton.addEventListener("click", async () => {
        resetButton.disabled = true;
        await reset();
        resetButton.disabled = false;
    });

    await refreshFileTree();
}

main().catch((failure) => {
    status.textContent = `The engine could not start: ${failure.message}`;
    status.classList.add("failed");
    console.error(failure);
});
