use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use ro_exec::env::EnvAllowlist;
use ro_exec::error::ExecErrorCode;
use ro_exec::readonly::{HarnessKind, ReadOnlyGate, ReadOnlyRequest, ReadOnlyRole};
use ro_exec::runner::{
    check_run_brief_size, validate_no_shell_wrapper, ArgTemplate, BriefSizeStatus, CommandSpec,
    ZeroShellRunner, RUN_BRIEF_HARD_CAP_BYTES, RUN_BRIEF_SOFT_TARGET_BYTES,
};
use ro_exec::scratch::ScratchDir;
use ro_exec::url::{build_url_launch_command, TargetOs, ValidatedHttpsUrl};
use ro_exec::windows_path::{
    resolve_executable_in_windows_path, resolve_windows_shim, validate_windows_path_env,
};

// ---------------------------------------------------------------------------
// SC-0001: Zero-shell argv execution & shell-wrapper refusal
// ---------------------------------------------------------------------------

#[cfg(unix)]
#[test]
fn passes_shell_metacharacters_literally_without_shell_interpretation() {
    let scratch = ScratchDir::new("ro-exec-sc0001-").expect("scratch dir");
    let sentinel_file = scratch.path().join("must_not_exist");

    let mut scalars = BTreeMap::new();
    scalars.insert(
        "payload".to_string(),
        format!("; touch {} && echo pwned | cat $(id) `whoami`", sentinel_file.display()),
    );
    let mut lists = BTreeMap::new();
    lists.insert(
        "extra".to_string(),
        vec![
            "a;b".to_string(),
            "c&&d".to_string(),
            "e|f".to_string(),
            "$(echo nope)".to_string(),
            "`echo nope`".to_string(),
        ],
    );

    let spec = CommandSpec::from_template(
        "/usr/bin/printf",
        &[
            ArgTemplate::Literal("%s\n".to_string()),
            ArgTemplate::Placeholder("payload".to_string()),
            ArgTemplate::PlaceholderList("extra".to_string()),
        ],
        &scalars,
        &lists,
    )
    .expect("template binds cleanly");

    let env = EnvAllowlist::new(scratch.path()).with_path("/usr/bin:/bin");
    let output = ZeroShellRunner::run(&spec, &env).expect("zero-shell run succeeds");
    assert!(output.success);

    let lines: Vec<&str> = output.stdout.lines().collect();
    assert_eq!(
        lines,
        vec![
            scalars["payload"].as_str(),
            "a;b",
            "c&&d",
            "e|f",
            "$(echo nope)",
            "`echo nope`",
        ]
    );
    assert!(
        !sentinel_file.exists(),
        "shell metacharacters must never execute commands"
    );
}

#[test]
fn refuses_shell_wrapper_invocations_with_shell_invocation_forbidden() {
    let forbidden = [
        ("sh", vec!["-c", "echo hi"]),
        ("/bin/sh", vec!["-c", "echo hi"]),
        ("bash", vec!["-lc", "echo hi"]),
        ("/usr/bin/bash", vec!["-c", "echo hi"]),
        ("zsh", vec!["-c", "echo hi"]),
        ("cmd", vec!["/c", "dir"]),
        ("cmd.exe", vec!["/C", "dir"]),
        (r"C:\Windows\System32\cmd.exe", vec!["/c", "echo hi"]),
        ("powershell", vec!["-Command", "Get-ChildItem"]),
        ("pwsh.exe", vec!["-c", "ls"]),
        ("/usr/bin/env", vec!["sh", "-c", "echo hi"]),
        ("env", vec!["bash", "-c", "echo hi"]),
        // env option/nesting bypasses (FIND-0003)
        ("env", vec!["-S", "sh -c id"]),
        ("env", vec!["--split-string=sh -c id"]),
        ("env", vec!["-iS", "sh -c id"]),
        ("env", vec!["-P", "/bin", "sh", "-c", "id"]),
        ("env", vec!["env", "sh", "-c", "id"]),
        ("/usr/bin/env", vec!["-i", "/usr/bin/env", "--", "bash", "-c", "id"]),
        // Direct .cmd/.bat executables implicitly spawn cmd.exe /c on Windows (FIND-0003)
        ("codex.cmd", vec!["--version"]),
        (r"C:\Tools\wrapper.BAT", vec!["status"]),
        ("env", vec!["codex.cmd", "--version"]),
    ];

    for (exe, args) in forbidden {
        let spec = CommandSpec::new(
            exe,
            args.into_iter().map(String::from).collect(),
        );
        let err = validate_no_shell_wrapper(&spec)
            .expect_err(&format!("expected shell refusal for {exe}"));
        assert_eq!(err.code(), ExecErrorCode::ShellInvocationForbidden);
        assert_eq!(err.code().as_str(), "shell_invocation_forbidden");
    }

    // Safe non-shell target through `env -P` must remain allowed.
    let ok_env = CommandSpec::new(
        "env",
        vec!["-P".to_string(), "/usr/bin".to_string(), "printf".to_string(), "hi".to_string()],
    );
    validate_no_shell_wrapper(&ok_env).expect("non-shell env -P target allowed");
}

#[test]
fn enforces_run_brief_size_bounds() {
    let small = "a".repeat(RUN_BRIEF_SOFT_TARGET_BYTES);
    assert_eq!(
        check_run_brief_size(&small).expect("within target"),
        BriefSizeStatus::WithinTarget {
            bytes: RUN_BRIEF_SOFT_TARGET_BYTES
        }
    );

    let medium = "a".repeat(RUN_BRIEF_SOFT_TARGET_BYTES + 1);
    assert_eq!(
        check_run_brief_size(&medium).expect("over soft target but under hard cap"),
        BriefSizeStatus::OverSoftTarget {
            bytes: RUN_BRIEF_SOFT_TARGET_BYTES + 1
        }
    );

    let too_large = "a".repeat(RUN_BRIEF_HARD_CAP_BYTES + 1);
    let err = check_run_brief_size(&too_large).expect_err("must refuse over 64 KiB");
    assert_eq!(err.code(), ExecErrorCode::RunBriefTooLong);
    assert_eq!(err.code().as_str(), "run_brief_too_long");
}

// ---------------------------------------------------------------------------
// SC-0002: env_clear() allowlist & tempfile 0700/0600 permissions
// ---------------------------------------------------------------------------

#[cfg(unix)]
#[test]
fn child_process_starts_with_env_clear_and_only_allowlisted_vars() {
    let scratch = ScratchDir::new("ro-exec-sc0002-").expect("scratch dir");
    let isolated_home = scratch.create_subdir("home").expect("isolated home");

    // Verify map resolution strips unallowlisted host secrets.
    let mut host_env = BTreeMap::new();
    host_env.insert("PATH".to_string(), "/usr/bin:/bin".to_string());
    host_env.insert("HOME".to_string(), "/Users/real-host-home".to_string());
    host_env.insert("GEMINI_API_KEY".to_string(), "test-rung-key".to_string());
    host_env.insert(
        "AWS_SECRET_ACCESS_KEY".to_string(),
        "must-never-leak".to_string(),
    );
    host_env.insert(
        "OPENAI_API_KEY".to_string(),
        "other-rung-secret".to_string(),
    );

    let allowlist = EnvAllowlist::new(&isolated_home)
        .with_api_key_env("GEMINI_API_KEY")
        .with_ro_var("RO_GOAL_ID", "GOAL-2026-12-test");

    let resolved = allowlist
        .resolve_from_map(&host_env)
        .expect("allowlisted env resolves");
    assert_eq!(resolved.get("PATH").map(String::as_str), Some("/usr/bin:/bin"));
    assert_eq!(
        resolved.get("HOME").map(String::as_str),
        Some(isolated_home.to_string_lossy().as_ref())
    );
    assert_eq!(
        resolved.get("GEMINI_API_KEY").map(String::as_str),
        Some("test-rung-key")
    );
    assert_eq!(
        resolved.get("RO_GOAL_ID").map(String::as_str),
        Some("GOAL-2026-12-test")
    );
    assert!(!resolved.contains_key("AWS_SECRET_ACCESS_KEY"));
    assert!(!resolved.contains_key("OPENAI_API_KEY"));

    // Verify live subprocess via `/usr/bin/env` sees ONLY the allowlisted vars.
    let live_allowlist = EnvAllowlist::new(&isolated_home)
        .with_path("/usr/bin:/bin")
        .with_api_key_env("RO_TEST_RUNG_KEY")
        .with_requested_var("RO_TEST_RUNG_KEY", "fixture-key-value")
        .with_ro_var("RO_WORKSPACE", "sandbox");
    let spec = CommandSpec::new("/usr/bin/env", vec![]);
    let out = ZeroShellRunner::run(&spec, &live_allowlist).expect("run /usr/bin/env");
    assert!(out.success);

    let child_vars: BTreeMap<String, String> = out
        .stdout
        .lines()
        .filter_map(|line| line.split_once('='))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();

    assert_eq!(
        child_vars.get("HOME").map(String::as_str),
        Some(isolated_home.to_string_lossy().as_ref())
    );
    assert_eq!(
        child_vars.get("RO_TEST_RUNG_KEY").map(String::as_str),
        Some("fixture-key-value")
    );
    assert_eq!(
        child_vars.get("RO_WORKSPACE").map(String::as_str),
        Some("sandbox")
    );
    // Every variable in the child must be in the allowlist (PATH, HOME, api_key_env, RO_*).
    for key in child_vars.keys() {
        assert!(
            key == "PATH"
                || key == "HOME"
                || key == "RO_TEST_RUNG_KEY"
                || key.starts_with("RO_"),
            "unexpected leaked env var in child: {key}"
        );
    }
}

#[test]
fn refuses_unallowlisted_env_var_propagation() {
    let scratch = ScratchDir::new("ro-exec-env-deny-").expect("scratch dir");
    let host_env = BTreeMap::new();

    for bad_key in [
        "AWS_SECRET_ACCESS_KEY",
        "OPENAI_API_KEY",
        "LD_PRELOAD",
        "NODE_OPTIONS",
    ] {
        let allowlist = EnvAllowlist::new(scratch.path())
            .with_api_key_env("GEMINI_API_KEY")
            .with_requested_var(bad_key, "secret");
        let err = allowlist
            .resolve_from_map(&host_env)
            .expect_err(&format!("expected env refusal for {bad_key}"));
        assert_eq!(err.code(), ExecErrorCode::EnvVarNotAllowlisted);
        assert_eq!(err.code().as_str(), "env_var_not_allowlisted");
    }

    // Non-RO_* key placed in ro_vars must also be refused.
    let bad_ro = EnvAllowlist::new(scratch.path()).with_ro_var("NOT_RO_KEY", "val");
    let err = bad_ro
        .resolve_from_map(&host_env)
        .expect_err("non-RO_* key must be refused");
    assert_eq!(err.code(), ExecErrorCode::EnvVarNotAllowlisted);
}

#[cfg(unix)]
#[test]
fn scratch_dir_and_files_use_0700_and_0600_on_posix() {
    use std::os::unix::fs::PermissionsExt;

    let scratch = ScratchDir::new("ro-exec-perms-").expect("scratch dir");
    let root_mode = fs::metadata(scratch.path())
        .expect("root metadata")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(root_mode, 0o700);

    let sub = scratch.create_subdir("isolated-home").expect("subdir");
    let sub_mode = fs::metadata(&sub)
        .expect("subdir metadata")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(sub_mode, 0o700);

    let secret_file = scratch
        .create_secret_file("brief-", b"top secret brief")
        .expect("secret file");
    let file_mode = fs::metadata(&secret_file)
        .expect("file metadata")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(file_mode, 0o600);
    assert_eq!(
        fs::read_to_string(&secret_file).expect("read secret file"),
        "top secret brief"
    );

    // Path traversal in subdir name must be refused.
    let bad = scratch.create_subdir("../escape");
    assert!(bad.is_err());
}

// ---------------------------------------------------------------------------
// SC-0003: Windows relative-PATH rejection, shell-free .cmd/.bat shims, HTTPS URLs
// ---------------------------------------------------------------------------

#[test]
fn rejects_windows_relative_path_entries_platform_neutrally() {
    let valid = validate_windows_path_env(
        r"C:\Windows\System32;C:\Program Files\nodejs;\\fileserver\share\bin;",
    )
    .expect("valid absolute Windows PATH");
    assert_eq!(valid.len(), 3);

    for bad_path in [
        ".",
        r"C:\Windows\System32;.",
        r".;C:\Tools",
        r"C:\Tools;.\bin",
        r"C:\Tools;..\bin",
        r"relative\dir",
        "/usr/local/bin",
    ] {
        let err = validate_windows_path_env(bad_path)
            .expect_err(&format!("expected relative PATH refusal for {bad_path}"));
        assert_eq!(err.code(), ExecErrorCode::RelativePathEntryRejected);
        assert_eq!(err.code().as_str(), "relative_path_entry_rejected");
    }
}

#[test]
fn resolves_windows_cmd_and_bat_shims_without_shell() {
    let scratch = ScratchDir::new("ro-exec-shim-").expect("scratch dir");
    let bin_dir = scratch.create_subdir("bin").expect("bin dir");

    // 1. Standard npm-style .cmd shim with %dp0% and %_prog%
    let npm_shim = bin_dir.join("codex.cmd");
    fs::write(
        &npm_shim,
        "@ECHO off\r\n\
         GOTO start\r\n\
         :find_dp0\r\n\
         SET dp0=%~dp0\r\n\
         EXIT /b\r\n\
         :start\r\n\
         SETLOCAL\r\n\
         CALL :find_dp0\r\n\
         SET _prog=node\r\n\
         ENDLOCAL & GOTO #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\codex\\bin\\codex.js\" %*\r\n",
    )
    .expect("write npm shim");

    let resolved = resolve_windows_shim(&npm_shim).expect("resolve npm .cmd shim");
    assert_eq!(resolved.executable, PathBuf::from("node"));
    assert_eq!(resolved.prefix_args.len(), 1);
    assert!(resolved.prefix_args[0].ends_with("node_modules/codex/bin/codex.js")
        || resolved.prefix_args[0].ends_with(r"node_modules\codex\bin\codex.js"));

    // Explicit `.cmd` name resolved via validated PATH must unwrap cleanly.
    let resolved_explicit =
        resolve_executable_in_windows_path("codex.cmd", std::slice::from_ref(&bin_dir))
            .expect("resolve explicit codex.cmd shim from path");
    assert_eq!(resolved_explicit.executable, PathBuf::from("node"));

    // 2. Direct .bat wrapper shim referencing %~dp0\tool.exe with static flag
    let bat_shim = bin_dir.join("mytool.bat");
    fs::write(&bat_shim, "@\"%~dp0\\tool.exe\" --mode=strict %*\r\n").expect("write bat shim");
    let resolved_bat = resolve_executable_in_windows_path("mytool", std::slice::from_ref(&bin_dir))
        .expect("resolve .bat shim from path");
    assert!(
        resolved_bat.executable.ends_with("tool.exe"),
        "expected tool.exe, got {:?}",
        resolved_bat.executable
    );
    assert_eq!(resolved_bat.prefix_args, vec!["--mode=strict".to_string()]);

    // 3. Malicious shim invoking cmd.exe or chaining commands must be refused
    let evil_cmd = bin_dir.join("evil.cmd");
    fs::write(&evil_cmd, "@cmd.exe /c \"echo pwned\" %*\r\n").expect("write evil shim");
    let err = resolve_windows_shim(&evil_cmd).expect_err("evil cmd shim must fail");
    assert_eq!(err.code(), ExecErrorCode::ShellInvocationForbidden);

    let chained_cmd = bin_dir.join("chained.cmd");
    fs::write(&chained_cmd, "@\"%~dp0\\tool.exe\" %* && echo pwned\r\n").expect("write chained");
    let err2 = resolve_windows_shim(&chained_cmd).expect_err("chained shim must fail");
    assert_eq!(err2.code(), ExecErrorCode::ShimResolutionFailed);

    // 4. Unrecognized/arbitrary batch script must fail closed (Rule 17)
    let unknown_bat = bin_dir.join("unknown.bat");
    fs::write(&unknown_bat, "FOR /F %%i IN ('whoami') DO ECHO %%i\r\n").expect("write unknown");
    let err3 = resolve_windows_shim(&unknown_bat).expect_err("unrecognized shim must fail");
    assert_eq!(err3.code(), ExecErrorCode::ShimResolutionFailed);

    // 5. Multi-byte UTF-8 straddling byte index 39 must fail closed without panicking (FIND-0004)
    let utf8_bat = bin_dir.join("utf8_boundary.cmd");
    let line_with_multibyte_at_39 = format!("{}ééé trailing\r\n", "a".repeat(38));
    fs::write(&utf8_bat, &line_with_multibyte_at_39).expect("write utf8 shim");
    let err4 = resolve_windows_shim(&utf8_bat).expect_err("utf8 shim must fail without panic");
    assert_eq!(err4.code(), ExecErrorCode::ShimResolutionFailed);
}

#[test]
fn url_launcher_refuses_non_https_schemes_and_builds_shell_free_commands() {
    for bad in [
        "http://example.com",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "data:text/html,<h1>hi</h1>",
        "ftp://example.com/file",
        "mailto:user@example.com",
        "https://",
        "https://example.com/a\nb",
        "https://example.com/a b",
        // Malformed authority port/suffix (FIND-0004)
        "https://example.com:notaport&evil",
        "https://example.com:0/path",
        "https://example.com:/path",
        "https://example.com:443:8080/path",
        "https://[::1]garbage/path",
        "https://[::1]:notaport/path",
        "",
    ] {
        let err = ValidatedHttpsUrl::parse(bad)
            .expect_err(&format!("expected unsafe_url_scheme for {bad:?}"));
        assert_eq!(err.code(), ExecErrorCode::UnsafeUrlScheme);
        assert_eq!(err.code().as_str(), "unsafe_url_scheme");
    }

    let ok = ValidatedHttpsUrl::parse("https://example.com/docs?q=1&v=2")
        .expect("valid https url");
    assert_eq!(ok.as_str(), "https://example.com/docs?q=1&v=2");

    let ok_port = ValidatedHttpsUrl::parse("https://example.com:8443/docs")
        .expect("valid https url with port");
    assert_eq!(ok_port.as_str(), "https://example.com:8443/docs");

    let ok_ipv6 = ValidatedHttpsUrl::parse("https://[::1]:8443/docs")
        .expect("valid https ipv6 url with port");
    assert_eq!(ok_ipv6.as_str(), "https://[::1]:8443/docs");

    for os in [TargetOs::MacOs, TargetOs::Linux, TargetOs::Windows] {
        let cmd = build_url_launch_command(&ok, os).expect("build os url command");
        validate_no_shell_wrapper(&cmd).expect("url launcher must never use a shell");
        assert_eq!(cmd.args.last().map(String::as_str), Some(ok.as_str()));
    }
}

// ---------------------------------------------------------------------------
// SC-0005: Single unified read-only rung allowlist across all harnesses
// ---------------------------------------------------------------------------

#[test]
fn unified_readonly_allowlist_rejects_escapes_identically_across_all_harnesses() {
    let harnesses = [
        HarnessKind::Claude,
        HarnessKind::Codex,
        HarnessKind::Gemini,
        HarnessKind::Grok,
    ];

    let forbidden_commands = [
        // Chained and redirected commands
        "git status && rm -rf /tmp/x",
        "git status; id",
        "git status || echo fail",
        "git log -n 1 | sh",
        "git diff > /tmp/out.patch",
        "cat Cargo.toml >> /tmp/out",
        "git status $(whoami)",
        "git status `whoami`",
        "git status\nid",
        // Bare node
        "node -e 'console.log(1)'",
        "node script.js",
        "/usr/local/bin/node --version",
        // ripgrep (rg)
        "rg secret .",
        "rg --pre sh pattern .",
        // git diff write/exec escapes
        "git diff --output=/tmp/pwn",
        "git diff --output /tmp/pwn",
        "git diff --ext-diff",
        "git diff --textconv",
        // git log write/exec escapes
        "git log --output=/tmp/pwn",
        "git log --output /tmp/pwn",
        "git log --ext-diff",
        "git log --textconv",
        "git -c core.pager=sh log -n 1",
        "git -c diff.external=sh diff",
        // git branch write escapes (FIND-0002)
        "git branch evil-branch",
        "git branch -a evil-branch",
        "git branch -D main",
        // Path-prefixed binary spoofing (FIND-0002)
        "./evil/git status",
        "/tmp/pwn/cat Cargo.toml",
        "./cat Cargo.toml",
        "/usr/bin/../tmp/git status",
        // State-mutating controller evidence subcommands (FIND-0005/FIND-0006)
        "./gdd evidence record --goal GOAL-1 --subject SC-0001 --kind test --verdict pass --summary x",
        "./gdd evidence inadmissible --goal GOAL-1 --node EVD-0001 --reason x",
        "ro evidence record --goal GOAL-1 --subject SC-0001 --kind test --verdict pass --summary x",
        "ro evidence",
        "gdd evidence",
        // Backslash quote-desynchronization, backslash-escaped git flags, and $ expansion (certifier F-0001)
        r"git status \'; touch /tmp/pwn # '",
        r#"git status \"; touch /tmp/pwn # ""#,
        r"git diff \'> /tmp/pwn # '",
        r"git log -n 1 \'| sh # '",
        r"git status \'$(id) # '",
        r"cat Cargo.toml \'> /tmp/pwn # '",
        r"git diff \--output=/tmp/pwn",
        r"git diff \--ext-diff",
        r"git diff \--textconv",
        r"git log \--output=/tmp/pwn",
        r"git log \--ext-diff",
        r"git show \--output=/tmp/pwn",
        r"git cat-file \--filters HEAD:Cargo.toml",
        "git diff $RO_ARGS",
        r#"cat "$GEMINI_API_KEY""#,
        r#"git diff "${RO_ARGS}""#,
        r"ro status \x",
        // Unrecognized / non-allowlisted commands (Rule 17)
        "python3 -c 'print(1)'",
        "curl https://example.com",
        "rm -f Cargo.toml",
        "cargo test",
    ];

    let allowed_commands = [
        "git status --short",
        "git diff --stat",
        "git log -n 5 --oneline",
        "git branch",
        "git branch --show-current",
        "git branch --list",
        "git branch --list 'feat/*'",
        "ro status --json",
        "./gdd status",
        r".\gdd status",
        "cat Cargo.toml",
        "ls -la crates",
    ];

    for harness in harnesses {
        for cmd in forbidden_commands {
            let err = ReadOnlyGate::authorize(
                harness,
                ReadOnlyRole::Certifier,
                &ReadOnlyRequest::Command {
                    raw: cmd.to_string(),
                },
            )
            .expect_err(&format!(
                "harness {harness:?} must reject read-only escape: {cmd}"
            ));
            assert_eq!(err.code(), ExecErrorCode::ReadonlyHarnessViolation);
            assert_eq!(err.code().as_str(), "readonly_harness_violation");
        }

        for cmd in allowed_commands {
            let argv = ReadOnlyGate::authorize(
                harness,
                ReadOnlyRole::Advisor,
                &ReadOnlyRequest::Command {
                    raw: cmd.to_string(),
                },
            )
            .unwrap_or_else(|err| {
                panic!("harness {harness:?} must allow safe read-only command {cmd}: {err}")
            });
            assert!(!argv.is_empty());
        }

        // Write tools and unrecognized tools must be rejected identically across harnesses.
        for bad_tool in ["Write", "Edit", "MultiEdit", "write_file", "UnknownTool"] {
            let err = ReadOnlyGate::authorize(
                harness,
                ReadOnlyRole::Planner,
                &ReadOnlyRequest::Tool {
                    name: bad_tool.to_string(),
                },
            )
            .unwrap_err();
            assert_eq!(err.code(), ExecErrorCode::ReadonlyHarnessViolation);
        }

        for ok_tool in ["Read", "Glob", "Grep", "LS", "read_file", "list_dir"] {
            ReadOnlyGate::authorize(
                harness,
                ReadOnlyRole::Tasker,
                &ReadOnlyRequest::Tool {
                    name: ok_tool.to_string(),
                },
            )
            .unwrap_or_else(|err| {
                panic!("harness {harness:?} must allow tool {ok_tool}: {err}")
            });
        }
    }
}

#[test]
fn resolves_windows_shims_inside_paths_with_spaces_hash_and_percent() {
    let scratch = ScratchDir::new("ro-exec-special-").expect("scratch dir");
    let special_bin = scratch
        .path()
        .join("repo with spaces #1 %100%")
        .join("bin");
    fs::create_dir_all(&special_bin).expect("create special bin dir");

    let shim = special_bin.join("tool.cmd");
    fs::write(&shim, "@\"%~dp0\\worker.exe\" --flag=ok %*\r\n").expect("write shim");

    let resolved = resolve_executable_in_windows_path("tool", std::slice::from_ref(&special_bin))
        .expect("shim inside path containing spaces, #, and % must resolve");
    assert!(
        resolved.executable.to_string_lossy().contains("repo with spaces #1 %100%"),
        "resolved path must preserve special directory characters: {:?}",
        resolved.executable
    );
    assert!(resolved.executable.ends_with("worker.exe"));
    assert_eq!(resolved.prefix_args, vec!["--flag=ok".to_string()]);

    // Unrecognized %VAR% inside the shim token itself must still be rejected.
    let bad_var_shim = special_bin.join("badvar.cmd");
    fs::write(&bad_var_shim, "@\"%UNTRUSTED_VAR%\\worker.exe\" %*\r\n").expect("write badvar");
    let err = resolve_windows_shim(&bad_var_shim)
        .expect_err("unrecognized %UNTRUSTED_VAR% must still be refused");
    assert_eq!(err.code(), ExecErrorCode::ShimResolutionFailed);
}

#[cfg(windows)]
#[test]
fn windows_live_cmd_shim_and_relative_path_rejection() {
    let scratch = ScratchDir::new("ro-exec-win-live-").expect("scratch dir");
    let isolated_home = scratch.create_subdir("home").expect("isolated home");
    let bin_dir = scratch
        .path()
        .join("bin with spaces #1 %100%");
    fs::create_dir_all(&bin_dir).expect("create special bin dir");

    // 1. Live ZeroShellRunner refuses relative `.` in Windows PATH before spawn.
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let system32 = PathBuf::from(&system_root).join("System32");
    let hostname_exe = system32.join("hostname.exe");
    assert!(
        hostname_exe.is_file(),
        "expected Windows hostname.exe at {}",
        hostname_exe.display()
    );

    let bad_env = EnvAllowlist::new(&isolated_home)
        .with_path(format!("{};.", system32.display()));
    let spec = CommandSpec::new(&hostname_exe, vec![]);
    let err = ZeroShellRunner::run(&spec, &bad_env)
        .expect_err("relative `.` in Windows PATH must fail closed");
    assert_eq!(err.code(), ExecErrorCode::RelativePathEntryRejected);

    // 2. Resolve a .cmd shim pointing to hostname.exe without invoking cmd.exe,
    //    and execute the resolved executable with env_clear() + valid absolute Windows PATH.
    let shim_path = bin_dir.join("host_shim.cmd");
    fs::write(
        &shim_path,
        format!("@\"{}\" %*\r\n", hostname_exe.display()),
    )
    .expect("write live .cmd shim");

    let resolved = resolve_executable_in_windows_path("host_shim", std::slice::from_ref(&bin_dir))
        .expect("resolve live .cmd shim from validated PATH");
    assert_eq!(resolved.executable, hostname_exe);

    let good_env = EnvAllowlist::new(&isolated_home)
        .with_path(system32.display().to_string())
        .with_ro_var("RO_WIN_TEST", "1");
    let live_spec = CommandSpec::new(resolved.executable, resolved.prefix_args);
    let output = ZeroShellRunner::run(&live_spec, &good_env)
        .expect("resolved Windows shim executable runs without cmd.exe");
    assert!(output.success, "hostname.exe failed: {}", output.stderr);
    assert!(!output.stdout.trim().is_empty());
}

#[test]
fn env_allowlist_refuses_reserved_home_and_path_as_api_key_env() {
    let scratch = ScratchDir::new("ro-exec-reserved-").expect("scratch dir");
    let isolated_home = scratch.create_subdir("home").expect("isolated home");
    let host_env = BTreeMap::from([
        ("HOME".to_string(), "/Users/host".to_string()),
        ("PATH".to_string(), "/usr/bin".to_string()),
        ("USERPROFILE".to_string(), r"C:\Users\host".to_string()),
        ("PATHEXT".to_string(), ".EXE;.CMD".to_string()),
    ]);

    for reserved in [
        "HOME",
        "PATH",
        "home",
        "path",
        "Path",
        "USERPROFILE",
        "PATHEXT",
    ] {
        let allowlist = EnvAllowlist::new(&isolated_home)
            .with_windows_path_validation(false)
            .with_api_key_env(reserved);
        let err = allowlist
            .resolve_from_map(&host_env)
            .expect_err("reserved env var as api_key_env must fail closed");
        assert_eq!(
            err.code(),
            ExecErrorCode::EnvVarNotAllowlisted,
            "expected EnvVarNotAllowlisted for reserved {reserved:?}"
        );
    }
}

// verifies: B-6e2d990a
#[test]
fn zero_shell_runner_delivers_large_piped_stdin_without_shell() {
    let scratch = ScratchDir::new("ro-exec-stdin-").expect("scratch dir");
    let isolated_home = scratch.create_subdir("home").expect("isolated home");
    let env = EnvAllowlist::new(&isolated_home);
    // Use `git hash-object --stdin` so this test is cross-platform (POSIX + Windows) without shells.
    let payload = "Certification brief: GOAL-STDIN\n".repeat(4096); // > 120 KiB (exceeds pipe buffer)
    let spec = CommandSpec::new("git", vec!["hash-object".into(), "--stdin".into()])
        .with_stdin(payload.clone());
    let out = ZeroShellRunner::run(&spec, &env).expect("git hash-object --stdin");
    assert!(out.success, "git hash-object failed: {}", out.stderr);
    let expected_spec = CommandSpec::new("git", vec!["hash-object".into(), "--stdin".into()])
        .with_stdin(payload);
    let out2 = ZeroShellRunner::run(&expected_spec, &env).expect("repeat hash-object");
    assert_eq!(out.stdout.trim().len(), 40);
    assert_eq!(out.stdout.trim(), out2.stdout.trim());
}

#[test]
fn workspace_snapshot_fails_closed_on_tree_mutation() {
    use ro_exec::workspace_guard::WorkspaceSnapshot;

    let dir = tempfile::tempdir().expect("tempdir");
    fs::write(dir.path().join("clean.txt"), b"ok").expect("write clean.txt");
    let pre = WorkspaceSnapshot::capture(dir.path()).expect("pre snapshot");
    fs::write(dir.path().join("rogue.txt"), b"mutated").expect("write rogue.txt");
    let post = WorkspaceSnapshot::capture(dir.path()).expect("post snapshot");
    let err = pre
        .verify_unchanged(&post)
        .expect_err("workspace mutation must fail closed");
    assert_eq!(err.code(), ExecErrorCode::ReadonlyHarnessViolation);
}

// verifies: B-c759af3d
#[test]
fn etxtbsy_retry_recovers_within_cap_and_records_exponential_backoff() {
    use ro_exec::runner::{
        etxtbsy_backoff_delay, retry_on_etxtbsy_with_seam, ETXTBSY_BASE_BACKOFF_MS,
        ETXTBSY_MAX_ATTEMPTS, ETXTBSY_MAX_BACKOFF_MS, ETXTBSY_MAX_RETRIES,
    };
    use std::time::Duration;

    for faults in 0..=ETXTBSY_MAX_RETRIES {
        let mut sleeps = Vec::new();
        let res = retry_on_etxtbsy_with_seam(
            |attempt| {
                if attempt < faults {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::ExecutableFileBusy,
                        "synthetic ETXTBSY",
                    ))
                } else {
                    Ok(attempt)
                }
            },
            |d| sleeps.push(d),
        );
        let (ok_attempt, total_attempts) = res.unwrap_or_else(|(e, a)| {
            panic!("expected recovery for {faults} faults, got err={e} attempts={a}")
        });
        assert_eq!(ok_attempt, faults);
        assert_eq!(total_attempts, faults + 1);
        assert!(total_attempts <= ETXTBSY_MAX_ATTEMPTS);
        assert_eq!(sleeps.len(), faults);
        for (idx, d) in sleeps.iter().enumerate() {
            assert_eq!(*d, etxtbsy_backoff_delay(idx));
            assert!(*d >= Duration::from_millis(ETXTBSY_BASE_BACKOFF_MS));
            assert!(*d <= Duration::from_millis(ETXTBSY_MAX_BACKOFF_MS));
        }
    }
}

// verifies: B-c759af3d
#[test]
fn etxtbsy_retry_returns_error_cleanly_upon_cap_exhaustion() {
    use ro_exec::runner::{
        is_etxtbsy, retry_on_etxtbsy_with_seam, ETXTBSY_MAX_ATTEMPTS, ETXTBSY_MAX_RETRIES,
    };
    use std::time::Duration;

    let mut sleeps = Vec::new();
    let (err, attempts) = retry_on_etxtbsy_with_seam::<(), _, _>(
        |_| {
            Err(std::io::Error::new(
                std::io::ErrorKind::ExecutableFileBusy,
                "synthetic ETXTBSY",
            ))
        },
        |d| sleeps.push(d),
    )
    .unwrap_err();
    assert_eq!(attempts, ETXTBSY_MAX_ATTEMPTS);
    assert_eq!(sleeps.len(), ETXTBSY_MAX_RETRIES);
    assert!(is_etxtbsy(&err));
    assert_eq!(
        sleeps,
        vec![
            Duration::from_millis(10),
            Duration::from_millis(20),
            Duration::from_millis(40),
            Duration::from_millis(80),
            Duration::from_millis(160),
        ]
    );
}

// verifies: B-c759af3d
#[test]
fn non_etxtbsy_error_fails_fast_on_first_attempt_with_zero_retries() {
    use ro_exec::runner::retry_on_etxtbsy_with_seam;

    let mut sleeps = Vec::new();
    let (err, attempts) = retry_on_etxtbsy_with_seam::<(), _, _>(
        |_| Err(std::io::Error::new(std::io::ErrorKind::NotFound, "missing")),
        |d| sleeps.push(d),
    )
    .unwrap_err();
    assert_eq!(attempts, 1);
    assert!(sleeps.is_empty());
    assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
}

// verifies: B-c759af3d
#[test]
fn seeded_property_etxtbsy_retry_bounds_across_arbitrary_fault_sequences() {
    use ro_exec::runner::{
        etxtbsy_backoff_delay, is_etxtbsy, retry_on_etxtbsy_with_seam, ETXTBSY_MAX_ATTEMPTS,
        ETXTBSY_MAX_RETRIES,
    };

    let mut state: u64 = 0x51C4_E7B5_9001;
    let mut next_u64 = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };

    for trial in 0..100 {
        let faults = (next_u64() % 14) as usize;
        let mut sleeps = Vec::new();
        let res = retry_on_etxtbsy_with_seam(
            |attempt| {
                if attempt < faults {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::ExecutableFileBusy,
                        format!("busy trial={trial}"),
                    ))
                } else {
                    Ok(attempt)
                }
            },
            |d| sleeps.push(d),
        );
        if faults <= ETXTBSY_MAX_RETRIES {
            let (ok_at, attempts) = res.expect("must recover within cap");
            assert_eq!(ok_at, faults);
            assert_eq!(attempts, faults + 1);
            assert!(attempts <= ETXTBSY_MAX_ATTEMPTS);
            assert_eq!(sleeps.len(), faults);
            for (i, d) in sleeps.iter().enumerate() {
                assert_eq!(*d, etxtbsy_backoff_delay(i));
            }
        } else {
            let (err, attempts) = res.expect_err("must exhaust cleanly");
            assert!(is_etxtbsy(&err));
            assert_eq!(attempts, ETXTBSY_MAX_ATTEMPTS);
            assert_eq!(sleeps.len(), ETXTBSY_MAX_RETRIES);
        }
    }
}
