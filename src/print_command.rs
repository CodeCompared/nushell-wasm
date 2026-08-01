//! A drop-in replacement for Nushell's `print`.
//!
//! The built-in writes to `std::io::stdout()`, which under `wasm32-unknown-unknown`
//! is a sink that discards everything — so every `print` in an example would vanish.
//! This version renders through the same `table` command the CLI uses and appends the
//! result to the buffer `runCode` returns.

use nu_engine::CallExt;
use nu_protocol::{
    engine::{Call, Command, EngineState, Stack},
    Category, PipelineData, ShellError, Signature, SyntaxShape, Type, Value,
};

#[derive(Clone)]
pub struct Print;

impl Command for Print {
    fn name(&self) -> &str {
        "print"
    }

    fn signature(&self) -> Signature {
        Signature::build("print")
            .input_output_types(vec![
                (Type::Nothing, Type::Nothing),
                (Type::Any, Type::Nothing),
            ])
            .allow_variants_without_examples(true)
            .rest("rest", SyntaxShape::Any, "The values to print.")
            .switch(
                "no-newline",
                "print without inserting a newline for the line ending",
                Some('n'),
            )
            .switch("stderr", "print to stderr instead of stdout", Some('e'))
            .switch("raw", "print without formatting (as raw bytes)", Some('r'))
            .category(Category::Strings)
    }

    fn description(&self) -> &str {
        "Print the given values to stdout."
    }

    fn run(
        &self,
        engine_state: &EngineState,
        stack: &mut Stack,
        call: &Call,
        input: PipelineData,
    ) -> Result<PipelineData, ShellError> {
        let arguments: Vec<Value> = call.rest(engine_state, stack, 0)?;
        let no_newline = call.has_flag(engine_state, stack, "no-newline")?;
        let raw = call.has_flag(engine_state, stack, "raw")?;

        // `--raw` is `PipelineData::print_raw`, which never goes through `table`; a
        // value written that way always gets its line ending.
        let render = |value: Value, stack: &mut Stack| -> Result<crate::Rendering, ShellError> {
            if raw {
                Ok(crate::Rendering {
                    text: value.to_expanded_string("\n", &engine_state.config),
                    needs_line_ending: true,
                })
            } else {
                crate::render_pipeline(engine_state, stack, PipelineData::value(value, None))
            }
        };

        // A failure while rendering propagates, as it does from the real `print`:
        // the value being printed can be a lazy stream that only errors once it is
        // pulled on.
        let emit = |value: Value, stack: &mut Stack| -> Result<(), ShellError> {
            let rendered = render(value, stack)?;
            crate::push_output(&rendered.text);
            if rendered.needs_line_ending && !no_newline {
                crate::push_line_ending();
            }
            Ok(())
        };

        if arguments.is_empty() {
            // With no arguments `print` renders its pipeline input instead.
            if !matches!(input, PipelineData::Empty) {
                let value = input.into_value(call.head)?;
                if !matches!(value, Value::Nothing { .. }) {
                    emit(value, stack)?;
                }
            }
        } else {
            for value in arguments {
                emit(value, stack)?;
            }
        }

        Ok(PipelineData::Empty)
    }
}
