//! A stub `run-external`.
//!
//! `nu-command` only registers the real one behind its `os` feature, which cannot be
//! enabled for WebAssembly. Without *some* `run-external` decl, though, the COMPILER
//! fails on any external call — `nu_engine::compile` looks the decl up by name and
//! returns `CompileError::RunExternalNotFound` when it is absent.
//!
//! That is not just a problem for snippets that deliberately shell out. It made
//! `use std/assert` fail outright, because std's own source documents its commands
//! with attributes like
//!
//!     @example "This assert passes" { assert (3 == 3) }
//!
//! and inside that block `assert` is not yet defined, so it parses as an EXTERNAL
//! call — which then failed to compile, taking the whole module import down with it.
//! Registering this stub lets such code compile.
//!
//! # Why a typo must not be answered with a lecture about subprocesses
//!
//! Every name the parser cannot resolve arrives here, and the overwhelming majority
//! of them are misspellings of ordinary commands, not attempts to launch a program.
//! Answering `strlength` with "external commands are not available in the browser"
//! describes a limitation the user was not anywhere near, and buries the thing they
//! needed to know, which is that the command is spelled `length`.
//!
//! So this asks Nushell the same question a terminal asks — the search that produces
//! "Did you mean `length`?", "A command with that name exists in module `x`", and
//! the rest — and when it has an answer, reports it in exactly the form a terminal
//! reports it, down to the error code and the span. Only when that search comes up
//! empty is the name treated as what it then most likely is: a call out to another
//! program, which really is impossible here.
//!
//! The search itself is Nushell's own; `patches/` lifts it out of the `os`-gated
//! module it upstream shares with the subprocess launcher.
//!
//! # The one case that can be told apart
//!
//! `^echo hello` and a mistyped `echo` arrive here as the same thing — the caret that
//! forces external dispatch is a parsing instruction and leaves no trace in the call.
//! There is one exception worth taking: if the name is already a command in this
//! shell, then nothing but the caret could have sent it here, because the parser
//! would otherwise have resolved it. Such a call is a deliberate subprocess, so it
//! gets the explanation rather than a suggestion — which also spares the reader
//! Nushell's own odd answer for that case, "Command `echo` not found. Did you mean
//! `echo`?".
//!
//! For a name that is *not* a command here, the two remain indistinguishable, and the
//! suggestion wins: `^grep foo` says "Command `grep` not found. Did you mean `find`?",
//! which is what a terminal with no grep installed would say, and points at the thing
//! a reader of a Nushell page actually wants.

use nu_command::command_not_found_suggestion;
use nu_engine::CallExt;
use nu_protocol::{
    engine::{Call, Command, EngineState, Stack},
    shell_error::generic::GenericError,
    Category, PipelineData, ShellError, Signature, SyntaxShape, Type, Value,
};

#[derive(Clone)]
pub struct RunExternal;

impl Command for RunExternal {
    fn name(&self) -> &str {
        "run-external"
    }

    fn signature(&self) -> Signature {
        // The same shape the real one has, so that a name reaches this command in
        // the same form it would reach that one.
        Signature::build("run-external")
            .input_output_types(vec![(Type::Any, Type::Any)])
            .allow_variants_without_examples(true)
            .rest(
                "command",
                SyntaxShape::OneOf(vec![SyntaxShape::GlobPattern, SyntaxShape::Any]),
                "External command to run, with arguments.",
            )
            .category(Category::System)
    }

    fn description(&self) -> &str {
        "Run an external command (unavailable in this WebAssembly build)."
    }

    fn run(
        &self,
        engine_state: &EngineState,
        stack: &mut Stack,
        call: &Call,
        _input: PipelineData,
    ) -> Result<PipelineData, ShellError> {
        let arguments = call.rest::<Value>(engine_state, stack, 0)?;
        let Some(name) = arguments.first() else {
            return Err(ShellError::MissingParameter {
                param_name: "no command given".into(),
                span: call.head,
            });
        };

        let name = match name {
            Value::Glob { val, .. } | Value::String { val, .. } => val.clone(),
            Value::List { vals, .. } => match vals.first() {
                Some(first) => first.coerce_str()?.into_owned(),
                None => {
                    return Err(ShellError::MissingParameter {
                        param_name: "external command given as list empty".into(),
                        span: call.head,
                    })
                }
            },
            other => other.clone().coerce_into_string()?,
        };

        // Already a command here, so the parser would have resolved it: the only way
        // it reached this stub is a caret asking for a process by that name.
        let deliberate = engine_state.find_decl(name.as_bytes(), &[]).is_some();

        let cwd = engine_state.cwd(Some(stack))?;
        if let Some(help) = (!deliberate)
            .then(|| command_not_found_suggestion(&name, engine_state, &cwd))
            .flatten()
        {
            // Byte for byte what a terminal running the same Nushell would print.
            return Err(ShellError::ExternalCommand {
                label: format!("Command `{name}` not found"),
                help,
                span: call.head,
            });
        }

        Err(ShellError::Generic(
            GenericError::new(
                "External commands are not available in the browser",
                "this Nushell runs as WebAssembly and cannot start a process",
                call.head,
            )
            .with_help(
                "Everything inside Nushell — pipelines, tables, custom commands — works; \
                 only calls out to other programs do not.",
            ),
        ))
    }
}
