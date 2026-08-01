//! A stub `run-external`.
//!
//! `nu-command` only registers the real one behind its `os` feature, which cannot be
//! enabled for `wasm32-unknown-unknown`. Without *some* `run-external` decl, though,
//! the COMPILER fails on any external call — `nu_engine::compile` looks the decl up by
//! name and returns `CompileError::RunExternalNotFound` when it is absent.
//!
//! That is not just a problem for snippets that deliberately shell out. It made
//! `use std/assert` fail outright, because std's own source documents its commands
//! with attributes like
//!
//!     @example "This assert passes" { assert (3 == 3) }
//!
//! and inside that block `assert` is not yet defined, so it parses as an EXTERNAL
//! call — which then failed to compile, taking the whole module import down with it.
//! Registering this stub lets such code compile; anything that actually reaches an
//! external call at runtime gets a clear explanation instead of a cryptic compile
//! error about a command nobody wrote.

use nu_protocol::{
    engine::{Call, Command, EngineState, Stack},
    shell_error::generic::GenericError,
    Category, PipelineData, ShellError, Signature, SyntaxShape, Type,
};

#[derive(Clone)]
pub struct RunExternal;

impl Command for RunExternal {
    fn name(&self) -> &str {
        "run-external"
    }

    fn signature(&self) -> Signature {
        Signature::build("run-external")
            .input_output_types(vec![(Type::Any, Type::Any)])
            .allow_variants_without_examples(true)
            .required("command", SyntaxShape::Any, "External command to run.")
            .rest("args", SyntaxShape::Any, "Arguments for the external command.")
            .category(Category::System)
    }

    fn description(&self) -> &str {
        "Run an external command (unavailable in this WebAssembly build)."
    }

    fn run(
        &self,
        _engine_state: &EngineState,
        _stack: &mut Stack,
        call: &Call,
        _input: PipelineData,
    ) -> Result<PipelineData, ShellError> {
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
