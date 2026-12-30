// Copyright (c) 2021-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0

//! Reads a flat folder of OFP `.xml` files out of the WASM module's own sandboxed `work`
//! directory, using plain libc stdio (`fopen`/`fread`/`opendir`/`readdir`).
//!
//! `msfs-rs` wraps SimConnect, the Network API and Commbus, but has no file-I/O bindings, so this
//! talks to wasi-libc directly. This is the same mechanism (not the newer, still-flaky
//! `MSFS_IO.h` async API) already proven in isolation against a real, running MSFS 2024 session
//! with a `work\coroutes` folder link, before this port was written. Paths passed to [`list_dir`]
//! and [`read_file`] need a backslash before `work` and forward slashes after it; see
//! `service.rs`'s module docs for why.

use std::ffi::{c_char, c_void, CStr, CString};

extern "C" {
    fn fopen(filename: *const c_char, mode: *const c_char) -> *mut c_void;
    fn fread(ptr: *mut c_void, size: usize, nmemb: usize, stream: *mut c_void) -> usize;
    fn fclose(stream: *mut c_void) -> i32;
    fn opendir(name: *const c_char) -> *mut c_void;
    fn readdir(dirp: *mut c_void) -> *const u8;
    fn closedir(dirp: *mut c_void) -> i32;
}

/// Prints to stdout, visible (prefixed `[coroute.wasm]`) in the in-sim WASM console.
pub fn debug_log(line: &str) {
    println!("A32NX_COROUTE: {line}");
}

/// Lists the entries of `path` (an absolute, sandboxed `\work/...` path), excluding `.`/`..`.
/// Mirrors what `fs.readdir(coRouteDirectory)` gave SimBridge's `FileService.getFiles`.
pub fn list_dir(path: &str) -> Result<Vec<String>, String> {
    let dir_c = CString::new(path).map_err(|e| e.to_string())?;
    let dir = unsafe { opendir(dir_c.as_ptr()) };
    if dir.is_null() {
        return Err(format!("opendir failed for {path}"));
    }
    let mut out = Vec::new();
    loop {
        let ent = unsafe { readdir(dir) };
        if ent.is_null() {
            break;
        }
        // wasi-libc dirent layout: u64 d_ino (8 bytes); u8 d_type (1 byte); char d_name[].
        let name = unsafe { CStr::from_ptr(ent.add(9) as *const c_char) }
            .to_string_lossy()
            .into_owned();
        if name != "." && name != ".." {
            out.push(name);
        }
    }
    unsafe { closedir(dir) };
    out.sort();
    Ok(out)
}

/// Reads the whole content of `path` (an absolute, sandboxed `\work/...` path) as bytes. Mirrors
/// `FileService.getFile`.
pub fn read_file(path: &str) -> Result<Vec<u8>, String> {
    let path_c = CString::new(path).map_err(|e| e.to_string())?;
    let mode_c = CString::new("rb").unwrap();
    let f = unsafe { fopen(path_c.as_ptr(), mode_c.as_ptr()) };
    if f.is_null() {
        return Err(format!("fopen failed for {path}"));
    }
    let mut data = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    loop {
        let n = unsafe { fread(buf.as_mut_ptr() as *mut c_void, 1, buf.len(), f) };
        if n == 0 {
            break;
        }
        data.extend_from_slice(&buf[..n]);
    }
    unsafe { fclose(f) };
    Ok(data)
}
