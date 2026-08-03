//! A Nushell engine compiled to WebAssembly for codecompared.to.
//!
//! The goal is narrow on purpose: `runCode(source)` should produce the same text a
//! user would see from `nu --no-config-file -c '<source>' | cat` in a terminal, so
//! that a green local test run (which shells out to the real `nu`) actually predicts
//! what the browser will show.
//!
//! The target is `wasm32-wasip1`, not `wasm32-unknown-unknown`, and that choice is
//! the whole reason `ls`, `open`, `save` and `cd` exist here: `std::fs` has a real
//! implementation on WASI, so Nushell's own filesystem commands work against
//! whatever the host mounts. In the browser that host is `runtime/nushell.js`, which
//! serves an in-memory filesystem over the WASI preview 1 calls.

mod boundary;
mod print_command;
mod run_external_command;

use std::sync::Mutex;

use nu_protocol::{
    ast::Block,
    debugger::WithoutDebug,
    engine::{EngineState, Stack, StateWorkingSet},
    IntoValue, PipelineData, Span, Value,
};

/// Everything `print` (and the final pipeline value) has written during the current
/// `runCode` call. WebAssembly is single threaded here, so the mutex is a formality
/// that lets the buffer live in a `static`.
static OUTPUT: Mutex<String> = Mutex::new(String::new());

/// A pre-parsed `table` block, used to render values the way the CLI does.
///
/// It is parsed while `Engine::new` still holds `&mut EngineState`, because the
/// `print` command only ever gets `&EngineState` and so cannot merge a parse delta of
/// its own. It is replaced whenever a new engine is built.
static TABLE_BLOCK: Mutex<Option<std::sync::Arc<Block>>> = Mutex::new(None);

/// The pristine engine every run is cloned from. Built once (see `build_base_state`).
static BASE_STATE: Mutex<Option<EngineState>> = Mutex::new(None);

/// One open connection to the scratch database `stor` uses, held for as long as the
/// module is loaded and never touched again.
///
/// `stor create`, `stor insert` and `stor open` each open
/// `file:memdb1?mode=memory&cache=shared`, do their work, and close it again. SQLite
/// keeps a named in-memory database alive only while at least one connection to it
/// is open — the moment the last one closes, the tables are gone. Under a terminal
/// `nu` that never happens, because the process is long-lived and something is always
/// holding the database open; a fresh WebAssembly instance has no such connection, so
/// `stor create t` followed by `stor insert t` reported "no such table: t".
///
/// So this opens one and keeps it. It runs no queries and owns no data: it exists to
/// be the connection that never closes, which is the only thing the terminal has that
/// this did not.
static SCRATCH_DATABASE: Mutex<Option<rusqlite::Connection>> = Mutex::new(None);

/// Whether output carries ANSI escapes, as it does in a terminal.
///
/// Off by default, because the reference this build is measured against is
/// `nu --no-config-file -c '…' | cat`, and nu turns coloring off when stdout is not a
/// terminal. A host that can render escapes — the demo page does — turns it on with
/// `nushell_set_ansi_coloring` and gets what a terminal would show: gray table
/// gridlines, colored headers, and errors drawn with rules and underlines.
static ANSI_COLORING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn set_ansi_coloring(enabled: bool) {
    use std::sync::atomic::Ordering;

    if ANSI_COLORING.swap(enabled, Ordering::Relaxed) != enabled {
        // The setting lives on the base state's config, so the template has to be
        // built again. In practice the host sets this once before the first run and
        // there is nothing to discard.
        *BASE_STATE.lock().expect("base state poisoned") = None;
    }
}

fn ansi_coloring() -> nu_protocol::UseAnsiColoring {
    if ANSI_COLORING.load(std::sync::atomic::Ordering::Relaxed) {
        nu_protocol::UseAnsiColoring::True
    } else {
        nu_protocol::UseAnsiColoring::False
    }
}

pub(crate) fn push_output(text: &str) {
    let mut output = OUTPUT.lock().expect("output buffer poisoned");
    output.push_str(text);
}

pub(crate) fn push_line_ending() {
    OUTPUT.lock().expect("output buffer poisoned").push('\n');
}

/// Rendered output, plus whether the CLI would follow it with a line ending.
///
/// The distinction is not cosmetic. `PipelineData::print_table` copies a byte stream
/// through untouched, but writes any other value with a newline appended
/// unconditionally — so `[[a b]; [1 2]]` (a byte stream from `table`) ends with
/// exactly one newline, while `{a: 1} | to yaml` (a string that already ends with
/// one) ends with two. Guessing from the text instead, and appending only when the
/// text does not already end in a newline, gets the second case wrong.
pub(crate) struct Rendering {
    pub text: String,
    pub needs_line_ending: bool,
}

/// Renders a pipeline through Nushell's own `table` command, which is what turns a
/// list of records into the box-drawing table and passes plain scalars straight
/// through.
///
/// The error case is not decoration. A pipeline like `where scor > 50` is lazy: the
/// stream is built without complaint and the "did you mean 'score'?" only happens
/// when something pulls on it, which is here. Folding that into the rendered text
/// would report a failed run as a successful one whose output happens to be an error
/// message — `nu` exits 1 for it.
pub(crate) fn render_pipeline(
    engine_state: &EngineState,
    stack: &mut Stack,
    input: PipelineData,
) -> Result<Rendering, nu_protocol::ShellError> {
    let block = {
        let guard = TABLE_BLOCK.lock().expect("table block poisoned");
        match guard.as_ref() {
            Some(block) => block.clone(),
            None => {
                return Ok(Rendering {
                    text: String::new(),
                    needs_line_ending: false,
                })
            }
        }
    };

    let mut stack = stack.clone();
    // `eval_block` returns a PipelineExecutionData wrapper; `.body` is the pipeline
    // itself (the other field carries external-process exit statuses, which this
    // build has no `os` feature for anyway).
    let rendered = nu_engine::eval_block::<WithoutDebug>(engine_state, &mut stack, &block, input);

    let data = rendered?;
    let needs_line_ending = !matches!(data.body, PipelineData::ByteStream(..));

    let text = match data.body.into_value(Span::unknown())? {
        Value::String { val, .. } => val,
        Value::Nothing { .. } => String::new(),
        other => other.to_expanded_string("\n", &engine_state.config),
    };

    Ok(Rendering {
        text,
        needs_line_ending,
    })
}

/// The process environment, with `PWD` guaranteed to name an absolute directory.
///
/// `PWD` is special: `EngineState::cwd` refuses anything relative, and every
/// filesystem command resolves its arguments against it. The host normally passes
/// one; the fallbacks are here so a host that forgets still gets a working shell
/// rather than an error on `ls`.
fn initial_environment_variables() -> Vec<(String, String)> {
    let mut variables: Vec<(String, String)> = std::env::vars().collect();

    let has_absolute_pwd = variables
        .iter()
        .any(|(name, value)| name == "PWD" && std::path::Path::new(value).is_absolute());

    if !has_absolute_pwd {
        variables.retain(|(name, _)| name != "PWD");
        let working_directory = std::env::current_dir()
            .ok()
            .filter(|path| path.is_absolute())
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_else(|| "/".to_string());
        variables.push(("PWD".to_string(), working_directory));
    }

    variables
}

struct Engine {
    engine_state: EngineState,
    stack: Stack,
}

impl Engine {
    /// Builds the shared template: every command context, the `print` override, the
    /// standard library, and the pre-parsed `table` block. Called once.
    fn build_base_state() -> EngineState {
        let mut engine_state = nu_cmd_lang::create_default_context();
        engine_state = nu_command::add_shell_command_context(engine_state);
        engine_state = nu_cmd_extra::add_extra_command_context(engine_state);

        // Nushell decides this by looking at stdout; there is no stdout to look at, so
        // the host says. This one setting drives the table's gridline and header
        // colors and whether miette draws errors with rules and underlines.
        let mut config = (*engine_state.config).clone();
        config.use_ansi_coloring = ansi_coloring();

        if config.use_ansi_coloring == nu_protocol::UseAnsiColoring::True {
            // Nushell's own `default_config.nu` says `separator: default`, which draws
            // the gridlines in the same color as the values in them and makes a table
            // harder to read than it needs to be. Dark gray is the first thing most
            // people set, and this build has no config file for them to set it in.
            config
                .color_config
                .insert("separator".into(), Value::string("dark_gray", Span::unknown()));
        }

        engine_state.config = std::sync::Arc::new(config);

        // Replace `print` with one that appends to OUTPUT. Nushell's own `print`
        // writes to `std::io::stdout()`, which under `wasm32-unknown-unknown` goes
        // nowhere at all.
        let mut working_set = StateWorkingSet::new(&engine_state);
        working_set.add_decl(Box::new(print_command::Print));
        // And a stub `run-external`, without which the COMPILER rejects any external
        // call — including the ones inside std's own `@example` attributes, which is
        // what made `use std/assert` fail. See run_external_command.rs.
        working_set.add_decl(Box::new(run_external_command::RunExternal));
        engine_state
            .merge_delta(working_set.delta)
            .expect("failed to merge the command overrides");

        // The host's environment, exactly as the real `nu` takes it from the process
        // it was started in. Under WASI the host is JavaScript, so `runtime/nushell.js`
        // decides what is in here — including `PWD`, without which every filesystem
        // command fails with "$env.PWD is not set".
        for (name, value) in initial_environment_variables() {
            engine_state.add_env_var(name, Value::string(value, Span::unknown()));
        }

        // `$env.config` — the shell's own settings, readable and writable as ordinary
        // data, which is one of the things Nushell is liked for. The engine already
        // knows how to fold an assignment to it back into the real `Config`; nothing
        // was putting the starting value there, so `$env.config.table.mode` was a
        // "cannot find column 'config'" error here while working under `nu`.
        let config = (*engine_state.config).clone().into_value(Span::unknown());
        engine_state.add_env_var("config".into(), config);

        // NOTE: `$nu` is deliberately NOT populated, and it cannot be.
        //
        // The nushell binary calls `engine_state.generate_nu_constant()`;
        // `create_default_context` does not. Calling it here aborts the whole module
        // with `RuntimeError: unreachable`, because `create_nu_constant` reaches for
        // `std::process::id()`, which is `unimplemented!()` on wasm32-unknown-unknown.
        // Setting the constant by hand is not an option either: `$nu` is variable 0 in
        // the PERMANENT state, `EngineState::vars` is private, and
        // `StateWorkingSet::set_variable_const_val` explicitly panics for permanent
        // vars — so nu-protocol offers no wasm-safe path to it.
        //
        // The visible consequence: the bare `use std` (which loads the whole library,
        // including a `util` module whose first line is
        // `export const null_device = if $nu.os-info.name == "windows" { … }`) fails
        // with a parse-time "Not a constant" error. The SUBMODULE form — `use
        // std/assert`, `use std/iter` — works fine and is what the page uses.

        // Keep `stor`'s scratch database alive — see SCRATCH_DATABASE. The flags are
        // the ones nu-command opens it with, so this joins the same shared cache
        // rather than creating a second, private one.
        match rusqlite::Connection::open_with_flags(
            "file:memdb1?mode=memory&cache=shared",
            rusqlite::OpenFlags::default(),
        ) {
            Ok(connection) => {
                *SCRATCH_DATABASE.lock().expect("scratch database poisoned") = Some(connection);
            }
            Err(error) => {
                // Not fatal: everything except `stor` still works, and `stor` will
                // report its own failure.
                push_output(&format!("failed to open the `stor` scratch database: {error}\n"));
            }
        }

        // The standard library, so `use std assert` and `use std/iter` resolve here
        // exactly as they do under the local `nu` the test suite runs.
        if let Err(error) = nu_std::load_standard_library(&mut engine_state) {
            push_output(&format!("failed to load the Nushell standard library: {error:?}\n"));
        }

        let mut working_set = StateWorkingSet::new(&engine_state);
        let table_block = nu_parser::parse(&mut working_set, None, b"table", false);
        assert!(
            working_set.parse_errors.is_empty(),
            "failed to parse the built-in `table` command"
        );
        let delta = working_set.render();
        engine_state
            .merge_delta(delta)
            .expect("failed to merge the table block");
        *TABLE_BLOCK.lock().expect("table block poisoned") = Some(table_block);

        engine_state
    }

    /// A pristine engine for one run.
    ///
    /// The expensive part of `build_base_state` is parsing the standard library, which
    /// is Nushell source compiled at load time — doing it on every click took runs from
    /// well under a second to roughly ten. So the base state is built ONCE and cloned
    /// here. `EngineState` is `Clone` and IDs are indices into its own tables, so a
    /// clone is a genuinely independent engine: definitions merged into it during a run
    /// cannot reach the template or any later run.
    fn new() -> Self {
        let base = BASE_STATE.lock().expect("base state poisoned");
        let engine_state = match base.as_ref() {
            Some(state) => state.clone(),
            None => unreachable!("the base state is initialized before the first run"),
        };

        Self {
            engine_state,
            stack: Stack::default(),
        }
    }

    fn run_code(&mut self, code: &str) -> Result<String, String> {
        let mut working_set = StateWorkingSet::new(&self.engine_state);
        let block = nu_parser::parse(&mut working_set, None, code.as_bytes(), false);

        // The working set is what resolves a span back to the line it came from, so
        // errors have to be rendered against it while it is still in scope — before
        // `render` consumes it.
        if let Some(error) = working_set.parse_errors.first() {
            return Err(nu_protocol::format_cli_error(
                None,
                &working_set,
                error,
                Some("nu::parser::error"),
            ));
        }
        if let Some(error) = working_set.compile_errors.first() {
            return Err(nu_protocol::format_cli_error(
                None,
                &working_set,
                error,
                Some("nu::compile::error"),
            ));
        }

        let delta = working_set.render();
        self.engine_state
            .merge_delta(delta)
            .map_err(|error| self.format_error(&error))?;

        let result = nu_engine::eval_block::<WithoutDebug>(
            &self.engine_state,
            &mut self.stack,
            &block,
            PipelineData::Empty,
        );

        match result {
            Ok(data) => {
                let rendered = render_pipeline(&self.engine_state, &mut self.stack, data.body)
                    .map_err(|error| self.format_error(&error))?;
                if !rendered.text.is_empty() {
                    push_output(&rendered.text);
                    if rendered.needs_line_ending {
                        push_line_ending();
                    }
                }
                Ok(String::new())
            }
            Err(error) => Err(self.format_error(&error)),
        }
    }

    fn format_error(&self, error: &nu_protocol::ShellError) -> String {
        format_shell_error(&self.engine_state, Some(&self.stack), error)
    }
}

/// Renders a runtime error the way the `nu` binary does.
///
/// Nushell's error reports — the message, the underlined span of source, the help
/// line — are one of the things people switch to it for, and they are all on the far
/// side of `miette`. Reporting `{error:?}` instead threw that away and showed a Rust
/// struct with byte offsets in it. `format_cli_error` is the call the binary makes.
fn format_shell_error(
    engine_state: &EngineState,
    stack: Option<&Stack>,
    error: &nu_protocol::ShellError,
) -> String {
    nu_protocol::format_cli_error(
        stack,
        &StateWorkingSet::new(engine_state),
        error,
        Some("nu::shell::error"),
    )
}

/// Runs a snippet and returns a JSON document: `{"ok":true,"output":"…"}` on success,
/// `{"ok":false,"output":"…","error":"…"}` when Nushell reported a parse or runtime
/// error. JSON keeps the JS side down to one string in and one string out.
pub fn run_code(code: &str) -> String {
    OUTPUT.lock().expect("output buffer poisoned").clear();

    // A FRESH engine per run, deliberately. Keeping one engine alive across clicks
    // would let a `def`, a `module`, or a `let` from an earlier example still be in
    // scope for a later one — so a snippet that is silently incomplete would appear
    // to work in the browser while failing under `nu -c` in the test suite.
    {
        let mut base = BASE_STATE.lock().expect("base state poisoned");
        if base.is_none() {
            *base = Some(Engine::build_base_state());
        }
    }
    let outcome = Engine::new().run_code(code);

    let output = OUTPUT.lock().expect("output buffer poisoned").clone();

    match outcome {
        Ok(_) => json_object(&[("ok", "true"), ("output", &json_string(&output))]),
        Err(error) => json_object(&[
            ("ok", "false"),
            ("output", &json_string(&output)),
            ("error", &json_string(&error)),
        ]),
    }
}

/// The same failure document `run_code` produces, for problems that happen before
/// there is any Nushell source to run.
pub(crate) fn error_document(message: &str) -> String {
    json_object(&[
        ("ok", "false"),
        ("output", &json_string("")),
        ("error", &json_string(message)),
    ])
}

fn json_object(fields: &[(&str, &str)]) -> String {
    let body = fields
        .iter()
        .map(|(key, value)| format!("\"{key}\":{value}"))
        .collect::<Vec<_>>()
        .join(",");
    format!("{{{body}}}")
}

fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for character in value.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
