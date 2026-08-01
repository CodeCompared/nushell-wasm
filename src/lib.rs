//! A minimal Nushell engine compiled to WebAssembly for codecompared.to.
//!
//! The goal is narrow on purpose: `runCode(source)` should produce the same text a
//! user would see from `nu --no-config-file -c '<source>' | cat` in a terminal, so
//! that a green local test run (which shells out to the real `nu`) actually predicts
//! what the browser will show. Everything the playground demos need beyond that —
//! completions, a virtual filesystem, Monaco integration — is deliberately absent.

mod print_command;
mod run_external_command;

use std::sync::Mutex;

use nu_protocol::{
    ast::Block,
    debugger::WithoutDebug,
    engine::{EngineState, Stack, StateWorkingSet},
    PipelineData, Span, Value,
};
use wasm_bindgen::prelude::*;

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

pub(crate) fn push_output(text: &str) {
    let mut output = OUTPUT.lock().expect("output buffer poisoned");
    output.push_str(text);
}

/// Appends a newline only if the buffer does not already end with one.
///
/// `table` renders multi-line output WITH a trailing newline but scalars WITHOUT
/// one, so unconditionally adding a line ending after each `print` put a blank line
/// between consecutive tables that the terminal does not print. That is invisible to
/// the test suite (which only checks exit status) and wrong on every row that prints
/// two structured values.
pub(crate) fn push_line_ending() {
    let mut output = OUTPUT.lock().expect("output buffer poisoned");
    if !output.ends_with('\n') {
        output.push('\n');
    }
}

/// Renders a pipeline through Nushell's own `table` command, which is what turns a
/// list of records into the box-drawing table and passes plain scalars straight
/// through. Falls back to a debug-ish rendering if `table` itself fails.
pub(crate) fn render_pipeline(
    engine_state: &EngineState,
    stack: &mut Stack,
    input: PipelineData,
) -> String {
    let block = {
        let guard = TABLE_BLOCK.lock().expect("table block poisoned");
        match guard.as_ref() {
            Some(block) => block.clone(),
            None => return String::new(),
        }
    };

    let mut stack = stack.clone();
    // `eval_block` returns a PipelineExecutionData wrapper; `.body` is the pipeline
    // itself (the other field carries external-process exit statuses, which this
    // build has no `os` feature for anyway).
    match nu_engine::eval_block::<WithoutDebug>(engine_state, &mut stack, &block, input)
        .and_then(|data| data.body.into_value(Span::unknown()))
    {
        Ok(Value::String { val, .. }) => val,
        Ok(Value::Nothing { .. }) => String::new(),
        Ok(other) => other.to_expanded_string("\n", &engine_state.config),
        Err(error) => format!("{error:?}"),
    }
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

        // The browser is never a terminal, so ANSI escapes would only ever show up as
        // mojibake in the output div.
        let mut config = (*engine_state.config).clone();
        config.use_ansi_coloring = nu_protocol::UseAnsiColoring::False;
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

        if let Some(error) = working_set.parse_errors.first() {
            return Err(format!("{error:?}"));
        }
        if let Some(error) = working_set.compile_errors.first() {
            return Err(format!("{error:?}"));
        }

        let delta = working_set.render();
        self.engine_state
            .merge_delta(delta)
            .map_err(|error| format!("{error:?}"))?;

        let result = nu_engine::eval_block::<WithoutDebug>(
            &self.engine_state,
            &mut self.stack,
            &block,
            PipelineData::Empty,
        );

        match result {
            Ok(data) => {
                let rendered = render_pipeline(&self.engine_state, &mut self.stack, data.body);
                if !rendered.is_empty() {
                    push_output(&rendered);
                    push_line_ending();
                }
                Ok(String::new())
            }
            Err(error) => Err(format!("{error:?}")),
        }
    }
}

#[wasm_bindgen(start)]
pub fn init() {
    console_error_panic_hook::set_once();
}

/// Runs a snippet and returns a JSON document: `{"ok":true,"output":"…"}` on success,
/// `{"ok":false,"output":"…","error":"…"}` when Nushell reported a parse or runtime
/// error. JSON keeps the JS side free of `wasm-bindgen` type plumbing.
#[wasm_bindgen(js_name = "runCode")]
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
