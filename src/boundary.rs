//! The exported WebAssembly surface: three functions and a length-prefixed buffer.
//!
//! The previous `wasm32-unknown-unknown` build let `wasm-bindgen` generate this glue,
//! but wasm-bindgen's generated JavaScript assumes it is the only thing instantiating
//! the module, and a WASI module has to be instantiated by the WASI host instead. The
//! surface is small enough to hand-write, and hand-writing it keeps the module a plain
//! WASI reactor that any host — `runtime/nushell.js`, Node, wasmtime — can load.
//!
//! The protocol, in both directions, is a length-prefixed UTF-8 buffer: a four-byte
//! little-endian length followed by that many bytes. The caller allocates the input
//! with `nushell_allocate` and frees the result with `nushell_release`.

/// Reserves `length` bytes inside the module's memory and hands back the offset.
///
/// The caller writes its UTF-8 source there and passes the same offset and length to
/// [`nushell_run`], which takes ownership — there is no need to release it separately.
#[no_mangle]
pub extern "C" fn nushell_allocate(length: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// Frees a buffer produced by [`nushell_run`] (or reserved by [`nushell_allocate`] and
/// never used). `length` must be the same length that was allocated.
///
/// # Safety
///
/// `pointer` must come from `nushell_allocate` or `nushell_run`, and must not have
/// been released already.
#[no_mangle]
pub unsafe extern "C" fn nushell_release(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        drop(Vec::from_raw_parts(pointer, 0, length));
    }
}

/// Turns ANSI escapes in the output on (non-zero) or off (zero).
///
/// Off is the default and is what a host that shows plain text wants. A host that
/// can render escapes gets what a terminal shows: gray table gridlines, colored
/// headers, and errors drawn with rules and underlines. Call it before the first
/// `nushell_run` — changing it later discards the cached engine and pays for the
/// standard library to be parsed again.
#[no_mangle]
pub extern "C" fn nushell_set_ansi_coloring(enabled: i32) {
    crate::set_ansi_coloring(enabled != 0);
}

/// Evaluates a snippet.
///
/// `pointer`/`length` describe UTF-8 source. The return value is the offset of a
/// length-prefixed buffer holding the JSON result document; release it with
/// [`nushell_release`] passing `4 + length` as the length.
///
/// # Safety
///
/// `pointer` must point at `length` readable bytes allocated by `nushell_allocate`.
#[no_mangle]
pub unsafe extern "C" fn nushell_run(pointer: *mut u8, length: usize) -> *mut u8 {
    let source = Vec::from_raw_parts(pointer, length, length);
    // Anything that is not UTF-8 could not have been Nushell source anyway, and
    // reporting it as an ordinary error beats trapping the whole module.
    let result = match String::from_utf8(source) {
        Ok(code) => crate::run_code(&code),
        Err(_) => crate::error_document("the source passed to nushell_run was not valid UTF-8"),
    };

    into_length_prefixed_buffer(result)
}

/// Leaks `text` as a four-byte little-endian length followed by its UTF-8 bytes.
fn into_length_prefixed_buffer(text: String) -> *mut u8 {
    let bytes = text.into_bytes();
    let mut buffer = Vec::with_capacity(4 + bytes.len());
    buffer.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    buffer.extend_from_slice(&bytes);

    // `into_boxed_slice` drops the excess capacity, so the length the caller
    // computes as `4 + length` is exactly the allocation to release.
    let boxed = buffer.into_boxed_slice();
    Box::into_raw(boxed) as *mut u8
}
