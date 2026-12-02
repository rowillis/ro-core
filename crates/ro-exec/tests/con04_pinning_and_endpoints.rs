use std::fs;
use std::io::{Cursor, Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Duration;

use ro_exec::config_pin::{
    compute_sha256_digest, load_pinned_config, load_pinned_config_as, verify_config_bytes,
    ConfigKind, ConfigPinRecord, ConfigPinStore,
};
use ro_exec::endpoint::{
    probe_loopback_http, read_bounded_response, EndpointScheme, ProbeConfig, ValidatedEndpointUrl,
    DEFAULT_MAX_PROBE_RESPONSE_BYTES, DEFAULT_PROBE_TIMEOUT_SECS,
};
use ro_exec::error::ExecErrorCode;
use serde::Deserialize;
use tempfile::TempDir;

fn make_pin(kind: ConfigKind, path: &str, bytes: &[u8]) -> ConfigPinRecord {
    ConfigPinRecord {
        kind,
        path: path.to_string(),
        sha256: compute_sha256_digest(bytes),
        approval_receipt_id: "APR-0001".to_string(),
        approved_by: "Rodney Willis".to_string(),
        pinned_at: "2026-12-02T00:00:00Z".to_string(),
    }
}

#[test]
fn config_pinning_verifies_tests_models_and_certification_configs() {
    let dir = TempDir::new().expect("tempdir");

    let tests_json = br#"{"schema_version":"1.0","commands":["cargo test"]}"#;
    let models_json = br#"{"schema_version":"1.0","rungs":[{"provider":"local","endpoint":"http://127.0.0.1:11434"}]}"#;
    let cert_json = br#"{"schema_version":"1.0","certifier":"bundled"}"#;

    let tests_path = dir.path().join("tests.json");
    let models_path = dir.path().join("models.json");
    let cert_path = dir.path().join("certification.json");
    std::fs::write(&tests_path, tests_json).unwrap();
    std::fs::write(&models_path, models_json).unwrap();
    std::fs::write(&cert_path, cert_json).unwrap();

    let mut store = ConfigPinStore::new();
    store
        .insert(make_pin(ConfigKind::Tests, ".ro/tests.json", tests_json))
        .expect("insert tests pin");
    store
        .insert(make_pin(ConfigKind::Models, ".ro/models.json", models_json))
        .expect("insert models pin");
    store
        .insert(make_pin(
            ConfigKind::Certification,
            ".ro/certification.json",
            cert_json,
        ))
        .expect("insert certification pin");

    // Round-trip pin store on disk.
    let pins_path = dir.path().join("config-pins.json");
    store.save_to_file(&pins_path).expect("save pins");
    let loaded_store = ConfigPinStore::load_from_file(&pins_path).expect("load pins");

    let verified_tests =
        load_pinned_config(ConfigKind::Tests, &tests_path, &loaded_store).expect("tests verified");
    assert_eq!(verified_tests.kind, ConfigKind::Tests);
    assert!(verified_tests.sha256.starts_with("sha256:"));
    assert_eq!(verified_tests.sha256.len(), 7 + 64);

    let verified_models = load_pinned_config(ConfigKind::Models, &models_path, &loaded_store)
        .expect("models verified");
    assert_eq!(verified_models.kind, ConfigKind::Models);

    #[derive(Deserialize)]
    struct CertCfg {
        certifier: String,
    }
    let (cert_cfg, verified_cert): (CertCfg, _) =
        load_pinned_config_as(ConfigKind::Certification, &cert_path, &loaded_store)
            .expect("certification verified");
    assert_eq!(cert_cfg.certifier, "bundled");
    assert_eq!(verified_cert.kind, ConfigKind::Certification);
}

#[test]
fn config_pinning_refuses_unapproved_and_tampered_configs() {
    let dir = TempDir::new().expect("tempdir");
    let empty_store = ConfigPinStore::new();

    for (kind, file_name) in [
        (ConfigKind::Tests, "tests.json"),
        (ConfigKind::Models, "models.json"),
        (ConfigKind::Certification, "certification.json"),
    ] {
        let path = dir.path().join(file_name);
        let original = br#"{"schema_version":"1.0","ok":true}"#;
        std::fs::write(&path, original).unwrap();

        // Missing pin -> config_unapproved
        let err = load_pinned_config(kind, &path, &empty_store)
            .expect_err("unpinned config must fail");
        assert_eq!(err.code(), ExecErrorCode::ConfigUnapproved);

        // Pin missing CON-01 approval metadata -> config_unapproved
        let mut bad_store = ConfigPinStore::new();
        bad_store.pins.insert(
            kind,
            ConfigPinRecord {
                kind,
                path: format!(".ro/{file_name}"),
                sha256: compute_sha256_digest(original),
                approval_receipt_id: String::new(),
                approved_by: "Rodney Willis".to_string(),
                pinned_at: "2026-12-02T00:00:00Z".to_string(),
            },
        );
        let err = load_pinned_config(kind, &path, &bad_store)
            .expect_err("pin without receipt id must fail");
        assert_eq!(err.code(), ExecErrorCode::ConfigUnapproved);

        // Valid pin, then tampered file -> config_digest_mismatch
        let mut valid_store = ConfigPinStore::new();
        valid_store
            .insert(make_pin(kind, &format!(".ro/{file_name}"), original))
            .expect("insert valid pin");
        let tampered = br#"{"schema_version":"1.0","ok":false,"injected":"curl evil"}"#;
        std::fs::write(&path, tampered).unwrap();

        let err = load_pinned_config(kind, &path, &valid_store)
            .expect_err("tampered config must fail");
        assert_eq!(err.code(), ExecErrorCode::ConfigDigestMismatch);
    }

    // Unrecognized ConfigKind form (closed-form rule 17)
    let err = ConfigKind::parse("arbitrary_config").expect_err("unknown kind must be refused");
    assert_eq!(err.code(), ExecErrorCode::ConfigUnapproved);

    // Non-existent pin manifest file fails closed with config_unapproved
    let missing_manifest = dir.path().join("does-not-exist.json");
    let err = ConfigPinStore::load_from_file(&missing_manifest)
        .expect_err("missing pin manifest must fail closed");
    assert_eq!(err.code(), ExecErrorCode::ConfigUnapproved);

    // Direct byte verification rejects invalid JSON even if pinned
    let not_json = b"not valid json";
    let mut store = ConfigPinStore::new();
    store
        .insert(make_pin(ConfigKind::Tests, ".ro/tests.json", not_json))
        .expect("insert pin");
    let err = verify_config_bytes(ConfigKind::Tests, not_json, &store)
        .expect_err("non-JSON config must be refused");
    assert_eq!(err.code(), ExecErrorCode::InvalidCommand);
}

#[test]
fn endpoint_url_enforces_https_and_allows_explicit_loopback_only() {
    // HTTPS remote and loopback URLs accepted
    let https_remote =
        ValidatedEndpointUrl::parse("https://api.openai.com/v1/models").expect("https remote");
    assert_eq!(https_remote.scheme(), EndpointScheme::Https);
    assert_eq!(https_remote.host(), "api.openai.com");
    assert_eq!(https_remote.port(), 443);
    assert!(!https_remote.is_loopback());

    // Explicit HTTP loopback allowed: 127.0.0.1, [::1], localhost
    let http_ipv4 =
        ValidatedEndpointUrl::parse("http://127.0.0.1:11434/api/tags").expect("http 127.0.0.1");
    assert_eq!(http_ipv4.scheme(), EndpointScheme::Http);
    assert!(http_ipv4.is_loopback());
    assert_eq!(http_ipv4.port(), 11434);

    let http_ipv6 =
        ValidatedEndpointUrl::parse("http://[::1]:8080/health").expect("http [::1]");
    assert_eq!(http_ipv6.scheme(), EndpointScheme::Http);
    assert!(http_ipv6.is_loopback());
    assert_eq!(http_ipv6.port(), 8080);

    let http_localhost =
        ValidatedEndpointUrl::parse("http://LOCALHOST:3000/v1/models").expect("http localhost");
    assert_eq!(http_localhost.scheme(), EndpointScheme::Http);
    assert!(http_localhost.is_loopback());
    assert_eq!(http_localhost.port(), 3000);

    // Non-loopback cleartext HTTP refused with insecure_cleartext_endpoint
    for cleartext in [
        "http://api.openai.com/v1/models",
        "http://example.com/health",
        "http://10.0.0.5:8080/v1/models",
        "http://192.168.1.10/health",
        "http://0.0.0.0:8080/health",
        "http://127.0.0.2:8080/health",
        "http://localhost.evil.com/v1/models",
        "http://127.0.0.1.evil.com/v1/models",
        "http://[::ffff:127.0.0.1]:8080/health",
    ] {
        let err = ValidatedEndpointUrl::parse(cleartext)
            .expect_err(&format!("expected cleartext refusal for {cleartext}"));
        assert_eq!(
            err.code(),
            ExecErrorCode::InsecureCleartextEndpoint,
            "wrong error code for {cleartext}: {err}"
        );
    }

    // Unrecognized / unsafe schemes refused (closed-form rule 17)
    for bad_scheme in [
        "ftp://example.com/file",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "ws://127.0.0.1:8080/ws",
        "gopher://127.0.0.1:70/",
        "not-a-url",
        "",
        "https://user:pass@api.example.com/v1",
        "https://api.example.com/v1\r\nX-Injected: yes",
    ] {
        let err = ValidatedEndpointUrl::parse(bad_scheme)
            .expect_err(&format!("expected scheme refusal for {bad_scheme}"));
        assert_eq!(
            err.code(),
            ExecErrorCode::UnsafeUrlScheme,
            "wrong error code for {bad_scheme}: {err}"
        );
    }
}

#[test]
fn secret_transmission_guard_refuses_unapproved_or_cleartext_targets() {
    let https_remote =
        ValidatedEndpointUrl::parse("https://api.anthropic.com/v1/messages").unwrap();
    let http_loopback = ValidatedEndpointUrl::parse("http://127.0.0.1:11434/v1/models").unwrap();

    // Approved HTTPS target allowed
    https_remote
        .ensure_secret_transmission_allowed(true)
        .expect("approved https target should allow api_key_env");

    // Unapproved HTTPS target refused
    let err = https_remote
        .ensure_secret_transmission_allowed(false)
        .expect_err("unapproved target must refuse api_key_env");
    assert_eq!(err.code(), ExecErrorCode::ConfigUnapproved);

    // Cleartext HTTP target (even loopback) refused for api_key_env transmission
    let err = http_loopback
        .ensure_secret_transmission_allowed(true)
        .expect_err("cleartext target must refuse api_key_env");
    assert_eq!(err.code(), ExecErrorCode::InsecureCleartextEndpoint);
}

#[test]
fn response_size_cap_and_defaults_enforced() {
    let defaults = ProbeConfig::default();
    assert_eq!(defaults.timeout, Duration::from_secs(DEFAULT_PROBE_TIMEOUT_SECS));
    assert_eq!(defaults.timeout, Duration::from_secs(10));
    assert_eq!(defaults.max_response_bytes, DEFAULT_MAX_PROBE_RESPONSE_BYTES);
    assert_eq!(defaults.max_response_bytes, 1024 * 1024);

    // Exact cap allowed
    let exact = vec![b'a'; 128];
    let out = read_bounded_response(Cursor::new(exact.clone()), 128).expect("exact cap allowed");
    assert_eq!(out.len(), 128);

    // Cap + 1 refused with endpoint_probe_size_exceeded
    let oversized = vec![b'b'; 129];
    let err = read_bounded_response(Cursor::new(oversized), 128)
        .expect_err("cap + 1 must fail");
    assert_eq!(err.code(), ExecErrorCode::EndpointProbeSizeExceeded);

    // Default 1 MiB + 1 refused
    let over_1mib = vec![b'c'; DEFAULT_MAX_PROBE_RESPONSE_BYTES + 1];
    let err = read_bounded_response(Cursor::new(over_1mib), DEFAULT_MAX_PROBE_RESPONSE_BYTES)
        .expect_err("over 1 MiB must fail");
    assert_eq!(err.code(), ExecErrorCode::EndpointProbeSizeExceeded);
}

#[test]
fn loopback_http_probe_succeeds_within_cap_and_refuses_oversized_response() {
    // 1. Small valid response over 127.0.0.1
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let addr = listener.local_addr().expect("local addr");

    let server = thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut req_buf = [0u8; 1024];
            let _ = stream.read(&mut req_buf);
            let body = r#"{"status":"ok"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    let url = ValidatedEndpointUrl::parse(&format!("http://127.0.0.1:{}/health", addr.port()))
        .expect("parse loopback url");
    let resp = probe_loopback_http(&url, &ProbeConfig::default()).expect("probe ok");
    assert_eq!(resp.status_code, 200);
    assert_eq!(resp.body, br#"{"status":"ok"}"#);
    server.join().unwrap();

    // 2. Oversized response refused with endpoint_probe_size_exceeded
    let listener2 = TcpListener::bind("127.0.0.1:0").expect("bind loopback 2");
    let addr2 = listener2.local_addr().expect("local addr 2");

    let server2 = thread::spawn(move || {
        if let Ok((mut stream, _)) = listener2.accept() {
            let mut req_buf = [0u8; 1024];
            let _ = stream.read(&mut req_buf);
            let body = "x".repeat(4096);
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    let url2 = ValidatedEndpointUrl::parse(&format!("http://localhost:{}/big", addr2.port()))
        .expect("parse localhost url");
    let small_cap = ProbeConfig {
        timeout: Duration::from_secs(5),
        max_response_bytes: 512,
    };
    let err = probe_loopback_http(&url2, &small_cap).expect_err("oversized probe must fail");
    assert_eq!(err.code(), ExecErrorCode::EndpointProbeSizeExceeded);
    server2.join().unwrap();
}

#[test]
fn config_pin_save_is_atomic_and_slow_drip_loopback_enforces_wall_clock_deadline() {
    // 1. FIND-0014 / FIND-0003: ConfigPinStore::save_to_file atomically writes over pre-existing
    // `.ro/config-pins.json`, leaves zero temp files, and preserves prior directory state if persist fails.
    let dir = TempDir::new().expect("tempdir");
    let ro_dir = dir.path().join(".ro");
    fs::create_dir_all(&ro_dir).expect("pre-create .ro dir");
    let pin_path = ro_dir.join("config-pins.json");

    let mut store = ConfigPinStore::new();
    let sample_bytes = br#"{"schema_version":"1.0","entries":[]}"#;
    store
        .insert(ConfigPinRecord {
            kind: ConfigKind::Tests,
            path: ".ro/tests.json".to_string(),
            sha256: compute_sha256_digest(sample_bytes),
            approval_receipt_id: "APPR-1".to_string(),
            approved_by: "rodney".to_string(),
            pinned_at: "2026-12-02T00:00:00Z".to_string(),
        })
        .expect("insert pin 1");
    store.save_to_file(&pin_path).expect("initial atomic save_to_file");

    let model_bytes = br#"{"schema_version":"1.0","rungs":[]}"#;
    store
        .insert(ConfigPinRecord {
            kind: ConfigKind::Models,
            path: ".ro/models.json".to_string(),
            sha256: compute_sha256_digest(model_bytes),
            approval_receipt_id: "APPR-2".to_string(),
            approved_by: "rodney".to_string(),
            pinned_at: "2026-12-02T00:00:01Z".to_string(),
        })
        .expect("insert pin 2");
    store.save_to_file(&pin_path).expect("overwrite existing atomic save_to_file");

    let reloaded = ConfigPinStore::load_from_file(&pin_path).expect("reload saved pins");
    assert_eq!(reloaded.pins.len(), 2);
    let ro_entries: Vec<String> = fs::read_dir(&ro_dir)
        .expect("read .ro")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(ro_entries, vec!["config-pins.json".to_string()]);

    // When target replacement fails (e.g., target path is a non-empty directory), no `.tmp`
    // files are left behind and existing state under `.ro/` remains intact.
    let dir2 = TempDir::new().expect("tempdir 2");
    let ro_dir2 = dir2.path().join(".ro");
    let blocking_dir = ro_dir2.join("config-pins.json");
    fs::create_dir_all(&blocking_dir).expect("create blocking target dir");
    fs::write(blocking_dir.join("keep.txt"), b"prior-intact").expect("write keep marker");
    let err = store
        .save_to_file(&blocking_dir)
        .expect_err("persist over non-empty directory must fail");
    assert_eq!(err.code(), ExecErrorCode::Io);
    assert_eq!(
        fs::read_to_string(blocking_dir.join("keep.txt")).expect("keep marker intact"),
        "prior-intact"
    );
    let ro_entries2: Vec<String> = fs::read_dir(&ro_dir2)
        .expect("read .ro 2")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(ro_entries2, vec!["config-pins.json".to_string()]);

    // 2. FIND-0009: slow-drip loopback server trickling bytes below per-read timeout still fails
    // within total wall-clock budget.
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind slow-drip loopback");
    let addr = listener.local_addr().expect("local addr");
    let server = thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut req_buf = [0u8; 1024];
            let _ = stream.read(&mut req_buf);
            for _ in 0..10 {
                if stream.write_all(b"H").is_err() {
                    break;
                }
                let _ = stream.flush();
                thread::sleep(Duration::from_millis(120));
            }
        }
    });

    let url = ValidatedEndpointUrl::parse(&format!("http://127.0.0.1:{}/slow", addr.port()))
        .expect("parse slow loopback");
    let started = std::time::Instant::now();
    let cfg = ProbeConfig {
        timeout: Duration::from_millis(350),
        max_response_bytes: 1024,
    };
    let err = probe_loopback_http(&url, &cfg).expect_err("slow-drip probe must time out");
    let elapsed = started.elapsed();
    assert_eq!(err.code(), ExecErrorCode::EndpointProbeFailed);
    assert!(
        elapsed < Duration::from_millis(1100),
        "slow-drip probe exceeded total wall-clock budget: elapsed={elapsed:?}"
    );
    let _ = server.join();
}
