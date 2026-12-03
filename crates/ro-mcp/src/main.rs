//! Standalone non-test `ro-mcp` stdio JSON-RPC 2.0 server binary (`CON-02`).
//! Uses `SystemClock` exclusively and rejects `--now` and `--certification-config`.

use std::io;
use std::path::PathBuf;
use std::process::ExitCode;

use ro_core::clock::SystemClock;
use ro_core::types::RO_CORE_VERSION;
use ro_mcp::{capability_manifest, McpServer};
use serde_json::json;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run_binary(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err((code, msg)) => {
            let err_json = json!({
                "ok": false,
                "error": {
                    "code": code,
                    "message": msg,
                }
            });
            eprintln!("{err_json}");
            ExitCode::from(2)
        }
    }
}

fn run_binary(args: &[String]) -> Result<(), (&'static str, String)> {
    let mut workspace: Option<PathBuf> = None;
    let mut home: Option<PathBuf> = None;
    let mut print_manifest = false;

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--now" || arg.starts_with("--now=") {
            return Err((
                "test_clock_unavailable_in_release_build",
                "--now is forbidden in compiled non-test ro-mcp binaries (CON-02)".to_string(),
            ));
        }
        if arg == "--certification-config"
            || arg.starts_with("--certification-config=")
            || arg == "--models-config"
            || arg.starts_with("--models-config=")
            || arg == "--tests-config"
            || arg.starts_with("--tests-config=")
        {
            return Err((
                "unpinned_config_path_forbidden",
                format!("arbitrary config path override {arg:?} is forbidden in ro-mcp (CON-02)"),
            ));
        }
        match arg {
            "--help" | "-h" => {
                println!(
                    "ro-mcp {RO_CORE_VERSION} - Capability-scoped workspace-jailed MCP server (CON-02)\n\nUSAGE:\n  ro-mcp [--workspace <path>] [--home <path>] [--manifest]"
                );
                return Ok(());
            }
            "--version" | "-V" => {
                println!("ro-mcp {RO_CORE_VERSION}");
                return Ok(());
            }
            "--manifest" => {
                print_manifest = true;
                i += 1;
            }
            "--workspace" => {
                let val = args.get(i + 1).ok_or((
                    "invalid_argument",
                    "--workspace requires a path value".to_string(),
                ))?;
                workspace = Some(PathBuf::from(val));
                i += 2;
            }
            "--home" => {
                let val = args.get(i + 1).ok_or((
                    "invalid_argument",
                    "--home requires a path value".to_string(),
                ))?;
                home = Some(PathBuf::from(val));
                i += 2;
            }
            other if other.starts_with("--workspace=") => {
                workspace = Some(PathBuf::from(&other["--workspace=".len()..]));
                i += 1;
            }
            other if other.starts_with("--home=") => {
                home = Some(PathBuf::from(&other["--home=".len()..]));
                i += 1;
            }
            other => {
                return Err((
                    "invalid_argument",
                    format!("unrecognized argument {other:?}"),
                ));
            }
        }
    }

    if print_manifest {
        let manifest = capability_manifest();
        println!(
            "{}",
            serde_json::to_string_pretty(&manifest).expect("serialize manifest")
        );
        return Ok(());
    }

    let ws_root = match workspace {
        Some(p) => p,
        None => std::env::current_dir()
            .map_err(|err| ("io_error", format!("failed to read current_dir: {err}")))?,
    };
    let home_dir = match home {
        Some(p) => p,
        None => std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .ok_or(("io_error", "HOME/USERPROFILE not set and --home not provided".to_string()))?,
    };

    let clock = SystemClock;
    let mut server =
        McpServer::new(&ws_root, &home_dir, &clock).map_err(|err| (err.code_str(), err.to_string()))?;

    let stdin = io::stdin();
    let stdout = io::stdout();
    server
        .serve_stdio(stdin.lock(), stdout.lock())
        .map_err(|err| ("io_error", err.to_string()))?;
    Ok(())
}
