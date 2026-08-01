// Turns the ANSI escapes Nushell writes into HTML the page can style.
//
// The engine is asked for color because that is what a terminal gets, and it is
// Nushell's own theme rather than an approximation of it: gridlines in dark gray,
// headers in bold green, errors with their rules and underlines. Rendering it here
// keeps `runCode`'s output exactly what a terminal would receive, which is what the
// parity tests compare.
//
// Only SGR (`ESC [ … m`) is handled. Nushell emits nothing else into a pipe, and
// silently dropping anything that is not SGR is better than printing it.

// The escape character is spelled out rather than written literally: a raw
// escape byte in source is invisible in every editor and diff. Sequences that are
// not SGR are matched too, so `renderAnsi` can drop them instead of printing them.
const ESCAPE_PATTERN = /\u001b\[([0-9;:]*)([a-zA-Z])/g;

/// The 16 terminal colors, as CSS custom properties the stylesheet defines.
const COLORS = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
];

function escapeHtml(text) {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

/// The CSS for one SGR state, or "" when it is the terminal default.
function styleFor({ foreground, background, bold, dim, italic, underline }) {
    const declarations = [];

    if (foreground !== null) {
        declarations.push(`color: ${foreground}`);
    }
    if (background !== null) {
        declarations.push(`background: ${background}`);
    }
    if (bold) {
        declarations.push("font-weight: 600");
    }
    if (dim) {
        declarations.push("opacity: 0.7");
    }
    if (italic) {
        declarations.push("font-style: italic");
    }
    if (underline) {
        declarations.push("text-decoration: underline");
    }

    return declarations.join("; ");
}

function initialState() {
    return {
        foreground: null,
        background: null,
        bold: false,
        dim: false,
        italic: false,
        underline: false,
    };
}

/// Applies one escape sequence's parameters to the running state.
function apply(state, parameters) {
    // A bare `ESC[m` means `ESC[0m`.
    const codes = parameters === "" ? [0] : parameters.split(";").map(Number);

    for (let index = 0; index < codes.length; index += 1) {
        const code = codes[index];

        if (code === 0) {
            Object.assign(state, initialState());
        } else if (code === 1) {
            state.bold = true;
        } else if (code === 2) {
            state.dim = true;
        } else if (code === 3) {
            state.italic = true;
        } else if (code === 4) {
            state.underline = true;
        } else if (code === 22) {
            state.bold = false;
            state.dim = false;
        } else if (code === 23) {
            state.italic = false;
        } else if (code === 24) {
            state.underline = false;
        } else if (code >= 30 && code <= 37) {
            state.foreground = named(COLORS[code - 30]);
        } else if (code === 39) {
            state.foreground = null;
        } else if (code >= 40 && code <= 47) {
            state.background = named(COLORS[code - 40]);
        } else if (code === 49) {
            state.background = null;
        } else if (code >= 90 && code <= 97) {
            state.foreground = named(`bright-${COLORS[code - 90]}`);
        } else if (code >= 100 && code <= 107) {
            state.background = named(`bright-${COLORS[code - 100]}`);
        } else if (code === 38 || code === 48) {
            // 256-color and true-color forms; Nushell's default theme uses neither,
            // but a snippet calling `ansi` directly can. Skip their parameters so
            // they are not mistaken for separate codes.
            const target = code === 38 ? "foreground" : "background";
            if (codes[index + 1] === 5) {
                state[target] = paletteColor(codes[index + 2]);
                index += 2;
            } else if (codes[index + 1] === 2) {
                const [red, green, blue] = codes.slice(index + 2, index + 5);
                state[target] = `rgb(${red} ${green} ${blue})`;
                index += 4;
            }
        }
    }
}

/// One of the 16 terminal colors, as the custom property the stylesheet defines.
function named(color) {
    return `var(--ansi-${color})`;
}

/// The xterm 256-color palette, as far as it maps onto the named 16.
function paletteColor(index) {
    if (index < 8) {
        return named(COLORS[index]);
    }
    if (index < 16) {
        return named(`bright-${COLORS[index - 8]}`);
    }
    if (index >= 232) {
        // The grayscale ramp: 232 is near black, 255 near white.
        const level = Math.round(((index - 232) / 23) * 255);
        return `rgb(${level} ${level} ${level})`;
    }
    // The 6×6×6 cube.
    const offset = index - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    const red = steps[Math.floor(offset / 36) % 6];
    const green = steps[Math.floor(offset / 6) % 6];
    const blue = steps[offset % 6];
    return `rgb(${red} ${green} ${blue})`;
}

/// Renders text containing SGR escapes as HTML. The result is escaped; the only
/// markup in it is the spans this adds.
export function renderAnsi(text) {
    const state = initialState();
    let html = "";
    let position = 0;

    ESCAPE_PATTERN.lastIndex = 0;
    let match = ESCAPE_PATTERN.exec(text);

    while (match !== null) {
        html += span(text.slice(position, match.index), state);
        // Anything that is not SGR - cursor moves, line clears - is dropped: there
        // is no cursor here, and printing the sequence is worse than losing it.
        if (match[2] === "m") {
            apply(state, match[1]);
        }
        position = match.index + match[0].length;
        match = ESCAPE_PATTERN.exec(text);
    }

    html += span(text.slice(position), state);
    return html;
}

function span(text, state) {
    if (text === "") {
        return "";
    }

    const style = styleFor(state);
    const escaped = escapeHtml(text);
    return style === "" ? escaped : `<span style="${style}">${escaped}</span>`;
}
