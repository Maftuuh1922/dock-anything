//! DockAnything Rust SDK — Zero Dependencies, Zero Containers.
//!
//! Spawns `dock rpc` over stdin/stdout (newline-delimited JSON-RPC 2.0) using
//! only the Rust standard library — no Docker, no external crates required.

use std::io::{self, BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

pub struct DockClient {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: AtomicU64,
}

impl DockClient {
    /// Spawn `dock rpc` (or pass a custom program + args, e.g. `["node", "bin/dock.js", "rpc"]`).
    pub fn spawn(program: &str, args: &[&str]) -> io::Result<Self> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| io::Error::other("missing stdin"))?;
        let stdout = BufReader::new(child.stdout.take().ok_or_else(|| io::Error::other("missing stdout"))?);
        Ok(Self { child, stdin, stdout, next_id: AtomicU64::new(1) })
    }

    pub fn new() -> io::Result<Self> {
        if let Ok(env_bin) = std::env::var("DOCK_BIN") {
            if !env_bin.is_empty() && std::path::Path::new(&env_bin).exists() {
                return Self::spawn(&env_bin, &[]);
            }
        }
        let sea_bin = if cfg!(windows) { "dist/dock-rpc.exe" } else { "dist/dock-rpc" };
        if std::path::Path::new(sea_bin).exists() {
            return Self::spawn(sea_bin, &[]);
        }
        Self::spawn("dock", &["rpc"])
    }

    /// Invoke any Document API method with a JSON object string for `params_json`.
    pub fn call_raw(&mut self, method: &str, params_json: &str) -> io::Result<String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let params = if params_json.trim().is_empty() { "{}" } else { params_json };
        let payload = format!(
            "{{\"jsonrpc\":\"2.0\",\"id\":{},\"method\":\"{}\",\"params\":{}}}\n",
            id, method, params
        );
        self.stdin.write_all(payload.as_bytes())?;
        self.stdin.flush()?;
        let mut line = String::new();
        let n = self.stdout.read_line(&mut line)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "dock rpc exited"));
        }
        Ok(line)
    }
}

impl Drop for DockClient {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
