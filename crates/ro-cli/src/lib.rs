//! Ergonomic offline `ro` CLI with JSON parity, `CON-01`/`CON-04` config pinning,
//! `area`/`decide` commands, and `CON-03` zero-shell ACP runners.
// governs: B-a5ec6a00

pub mod acp;
pub mod args;
pub mod commands;
pub mod hooks;

use ro_authority::error::AuthorityError;
use ro_core::error::CoreError;
use ro_exec::error::ExecError;
use ro_mcp::McpError;
use serde_json::{json, Value};

use crate::args::ParsedArgs;

/// Command output pairing a human-readable summary with a JSON payload and CLI exit status.
#[derive(Debug, Clone)]
pub struct CommandOutput {
    pub human: String,
    pub json: Value,
    pub process_exit_code: i32,
    pub silent: bool,
}

impl CommandOutput {
    pub fn new(human: String, mut json: Value) -> Self {
        if let Some(obj) = json.as_object_mut() {
            obj.insert("ok".to_string(), json!(true));
        } else {
            json = json!({ "ok": true, "data": json });
        }
        Self {
            human,
            json,
            process_exit_code: 0,
            silent: false,
        }
    }

    pub fn with_failure(human: String, mut json: Value, process_exit_code: i32) -> Self {
        if let Some(obj) = json.as_object_mut() {
            obj.insert("ok".to_string(), json!(false));
        } else {
            json = json!({ "ok": false, "data": json });
        }
        Self {
            human,
            json,
            process_exit_code,
            silent: false,
        }
    }

    pub fn silent(mut self) -> Self {
        self.silent = true;
        self
    }
}

/// Exit status and captured output streams for a CLI invocation.
#[derive(Debug, Clone)]
pub struct CliOutcome {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Structured error type for `ro-cli`.
// governs: B-362d9391
#[derive(Debug)]
pub enum CliError {
    TestClockUnavailable,
    InvalidArgument(String),
    Io(String),
    Coded {
        code: &'static str,
        message: String,
        details: Option<Value>,
    },
    Core(CoreError),
    Exec(ExecError),
    Authority(AuthorityError),
    Mcp(McpError),
}

impl CliError {
    pub fn invalid_argument(msg: impl Into<String>) -> Self {
        Self::InvalidArgument(msg.into())
    }

    pub fn io(msg: impl Into<String>) -> Self {
        Self::Io(msg.into())
    }

    pub fn coded(code: &'static str, message: impl Into<String>, details: Option<Value>) -> Self {
        Self::Coded {
            code,
            message: message.into(),
            details,
        }
    }

    pub fn code_str(&self) -> &'static str {
        match self {
            Self::TestClockUnavailable => "test_clock_unavailable_in_release_build",
            Self::InvalidArgument(_) => "invalid_argument",
            Self::Io(_) => "io_error",
            Self::Coded { code, .. } => code,
            Self::Core(e) => e.code_str(),
            Self::Exec(e) => e.code().as_str(),
            Self::Authority(e) => e.code().map(|c| c.as_str()).unwrap_or("authority_error"),
            Self::Mcp(e) => e.code_str(),
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::TestClockUnavailable => {
                "--now is forbidden in compiled non-test ro binaries (CON-02)".to_string()
            }
            Self::InvalidArgument(m) => m.clone(),
            Self::Io(m) => m.clone(),
            Self::Coded { message, .. } => message.clone(),
            Self::Core(e) => e.to_string(),
            Self::Exec(e) => e.to_string(),
            Self::Authority(e) => e.to_string(),
            Self::Mcp(e) => e.to_string(),
        }
    }

    pub fn to_json_error(&self) -> Value {
        if let Self::Core(e) = self {
            return e.to_json_error();
        }
        let mut err_obj = serde_json::Map::new();
        err_obj.insert("code".to_string(), json!(self.code_str()));
        err_obj.insert("message".to_string(), json!(self.message()));
        if let Self::Coded {
            details: Some(d), ..
        } = self
        {
            err_obj.insert("details".to_string(), d.clone());
        }
        json!({
            "ok": false,
            "error": Value::Object(err_obj)
        })
    }
}

impl From<CoreError> for CliError {
    fn from(value: CoreError) -> Self {
        Self::Core(value)
    }
}

impl From<ExecError> for CliError {
    fn from(value: ExecError) -> Self {
        Self::Exec(value)
    }
}

impl From<AuthorityError> for CliError {
    fn from(value: AuthorityError) -> Self {
        Self::Authority(value)
    }
}

impl From<McpError> for CliError {
    fn from(value: McpError) -> Self {
        Self::Mcp(value)
    }
}

/// Runs the `ro` CLI with the given argument vector (excluding `argv[0]`).
pub fn run_cli(args: &[String]) -> CliOutcome {
    let wants_json = args::detect_wants_json(args);
    let parsed = match ParsedArgs::parse(args) {
        Ok(p) => p,
        Err(err) => return format_error(&err, wants_json),
    };

    match commands::dispatch(&parsed) {
        Ok(out) => {
            let stdout = if out.silent {
                String::new()
            } else if parsed.json {
                serde_json::to_string_pretty(&out.json).unwrap_or_else(|_| out.json.to_string())
            } else {
                out.human
            };
            CliOutcome {
                exit_code: out.process_exit_code,
                stdout,
                stderr: String::new(),
            }
        }
        Err(err) => format_error(&err, parsed.json),
    }
}

fn format_error(err: &CliError, json_mode: bool) -> CliOutcome {
    let stderr = if json_mode {
        serde_json::to_string_pretty(&err.to_json_error())
            .unwrap_or_else(|_| err.to_json_error().to_string())
    } else {
        format!("error [{}]: {}", err.code_str(), err.message())
    };
    CliOutcome {
        exit_code: 1,
        stdout: String::new(),
        stderr,
    }
}
