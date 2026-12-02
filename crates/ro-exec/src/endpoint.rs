//! `CON-04` HTTPS/loopback endpoint probe guard, response-size cap, and secret transmission guard.

use std::collections::BTreeMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use crate::error::ExecError;

/// Default probe timeout (10 seconds per `CON-04`).
pub const DEFAULT_PROBE_TIMEOUT_SECS: u64 = 10;

/// Default maximum probe response body size (1 MiB per `CON-04`).
pub const DEFAULT_MAX_PROBE_RESPONSE_BYTES: usize = 1024 * 1024;

/// Maximum allowed HTTP response header block size during loopback probes (16 KiB).
const MAX_PROBE_HEADER_BYTES: usize = 16 * 1024;

/// Closed set of allowed endpoint URL schemes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndpointScheme {
    Https,
    Http,
}

/// Parsed and trust-validated model/provider endpoint URL.
///
/// Accepts `https://` for any valid host and `http://` strictly for explicit loopback
/// targets (`127.0.0.1`, `[::1]`, or `localhost`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedEndpointUrl {
    scheme: EndpointScheme,
    host: String,
    port: u16,
    path_and_query: String,
    is_loopback: bool,
    normalized: String,
}

impl ValidatedEndpointUrl {
    /// Parses and validates an endpoint URL under `CON-04` trust rules.
    pub fn parse(raw: &str) -> Result<Self, ExecError> {
        if raw.is_empty() {
            return Err(ExecError::unsafe_url_scheme(
                "endpoint URL must not be empty",
            ));
        }
        if raw.bytes().any(|b| b <= 0x20 || b == 0x7f) {
            return Err(ExecError::unsafe_url_scheme(
                "endpoint URL must not contain whitespace or control characters",
            ));
        }

        let Some((scheme_raw, rest)) = raw.split_once("://") else {
            return Err(ExecError::unsafe_url_scheme(format!(
                "endpoint URL missing scheme: {raw}"
            )));
        };

        let scheme = if scheme_raw.eq_ignore_ascii_case("https") {
            EndpointScheme::Https
        } else if scheme_raw.eq_ignore_ascii_case("http") {
            EndpointScheme::Http
        } else {
            return Err(ExecError::unsafe_url_scheme(format!(
                "unsupported endpoint URL scheme: {scheme_raw}"
            )));
        };

        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let tail = &rest[authority_end..];

        if authority.is_empty() || authority.contains('@') {
            return Err(ExecError::unsafe_url_scheme(format!(
                "endpoint URL has empty or unsafe authority: {raw}"
            )));
        }

        let (host, port, is_loopback) = parse_authority(authority, scheme)?;

        // Strip any URL fragment (`#...`) and normalize empty path to `/`.
        let without_fragment = tail.split('#').next().unwrap_or("");
        let path_and_query = if without_fragment.is_empty() {
            "/".to_string()
        } else if without_fragment.starts_with('?') {
            format!("/{without_fragment}")
        } else {
            without_fragment.to_string()
        };

        if scheme == EndpointScheme::Http && !is_loopback {
            return Err(ExecError::insecure_cleartext_endpoint(format!(
                "non-loopback cleartext HTTP endpoint refused: {raw}"
            )));
        }

        let scheme_str = match scheme {
            EndpointScheme::Https => "https",
            EndpointScheme::Http => "http",
        };
        let default_port = default_port_for(scheme);
        let authority_norm = if port == default_port {
            host.clone()
        } else {
            format!("{host}:{port}")
        };
        let normalized = format!("{scheme_str}://{authority_norm}{path_and_query}");

        Ok(Self {
            scheme,
            host,
            port,
            path_and_query,
            is_loopback,
            normalized,
        })
    }

    pub const fn scheme(&self) -> EndpointScheme {
        self.scheme
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    pub const fn port(&self) -> u16 {
        self.port
    }

    pub fn path_and_query(&self) -> &str {
        &self.path_and_query
    }

    pub const fn is_loopback(&self) -> bool {
        self.is_loopback
    }

    pub fn as_str(&self) -> &str {
        &self.normalized
    }

    /// Enforces `CON-04` secret-transmission trust: never transmit `api_key_env` secrets
    /// to unapproved or cleartext targets.
    pub fn ensure_secret_transmission_allowed(
        &self,
        endpoint_approved: bool,
    ) -> Result<(), ExecError> {
        if self.scheme != EndpointScheme::Https {
            return Err(ExecError::insecure_cleartext_endpoint(format!(
                "refusing to transmit api_key_env secret to cleartext endpoint: {}",
                self.normalized
            )));
        }
        if !endpoint_approved {
            return Err(ExecError::config_unapproved(format!(
                "refusing to transmit api_key_env secret to unapproved endpoint: {}",
                self.normalized
            )));
        }
        Ok(())
    }
}

/// Operational bounds for endpoint probes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProbeConfig {
    pub timeout: Duration,
    pub max_response_bytes: usize,
}

impl Default for ProbeConfig {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(DEFAULT_PROBE_TIMEOUT_SECS),
            max_response_bytes: DEFAULT_MAX_PROBE_RESPONSE_BYTES,
        }
    }
}

/// Result of a bounded HTTP probe against a loopback endpoint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EndpointProbeResponse {
    pub status_code: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

/// Reads from `reader` enforcing a strict `max_bytes` ceiling without unbounded allocation.
pub fn read_bounded_response<R: Read>(
    reader: R,
    max_bytes: usize,
) -> Result<Vec<u8>, ExecError> {
    let limit = (max_bytes as u64).saturating_add(1);
    let mut buf = Vec::new();
    reader.take(limit).read_to_end(&mut buf)?;
    if buf.len() > max_bytes {
        return Err(ExecError::endpoint_probe_size_exceeded(
            max_bytes,
            buf.len(),
        ));
    }
    Ok(buf)
}

fn remaining_probe_budget(deadline: Option<Instant>) -> Result<Option<Duration>, ExecError> {
    let Some(deadline) = deadline else {
        return Ok(None);
    };
    let now = Instant::now();
    if now >= deadline {
        return Err(ExecError::endpoint_probe_failed(
            "endpoint probe exceeded wall-clock timeout",
        ));
    }
    Ok(Some(deadline.saturating_duration_since(now)))
}

fn read_bounded_stream_with_deadline(
    stream: &mut TcpStream,
    max_bytes: usize,
    deadline: Option<Instant>,
) -> Result<Vec<u8>, ExecError> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(remaining) = remaining_probe_budget(deadline)? {
            stream.set_read_timeout(Some(remaining))?;
        }
        let n = match stream.read(&mut chunk) {
            Ok(n) => n,
            Err(err) if matches!(err.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => {
                return Err(ExecError::endpoint_probe_failed(format!(
                    "endpoint probe exceeded wall-clock timeout: {err}"
                )));
            }
            Err(err) => return Err(ExecError::Io(err)),
        };
        if n == 0 {
            break;
        }
        let new_len = buf.len().saturating_add(n);
        if new_len > max_bytes {
            return Err(ExecError::endpoint_probe_size_exceeded(max_bytes, new_len));
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    Ok(buf)
}

/// Executes a bounded HTTP/1.1 GET probe against a validated loopback endpoint.
pub fn probe_loopback_http(
    url: &ValidatedEndpointUrl,
    config: &ProbeConfig,
) -> Result<EndpointProbeResponse, ExecError> {
    if !url.is_loopback() {
        return Err(ExecError::insecure_cleartext_endpoint(format!(
            "loopback HTTP probe refused for non-loopback target: {}",
            url.as_str()
        )));
    }
    if url.scheme() != EndpointScheme::Http {
        return Err(ExecError::endpoint_probe_failed(format!(
            "probe_loopback_http expects http:// loopback URL, got {}",
            url.as_str()
        )));
    }

    let deadline = Instant::now().checked_add(config.timeout);
    let addr = loopback_socket_addr(url)?;
    let connect_timeout = remaining_probe_budget(deadline)?.unwrap_or(config.timeout);
    let mut stream = TcpStream::connect_timeout(&addr, connect_timeout).map_err(|err| {
        ExecError::endpoint_probe_failed(format!("failed to connect to {addr}: {err}"))
    })?;
    let write_timeout = remaining_probe_budget(deadline)?.unwrap_or(config.timeout);
    stream.set_write_timeout(Some(write_timeout))?;

    let host_header = format!("{}:{}", url.host(), url.port());
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nUser-Agent: ro-exec/0.1\r\n\r\n",
        url.path_and_query(),
        host_header
    );
    stream.write_all(request.as_bytes())?;
    stream.flush()?;

    // Read headers incrementally up to MAX_PROBE_HEADER_BYTES within the total wall-clock
    // deadline, then enforce max_response_bytes + remaining deadline on the body.
    let mut raw = Vec::new();
    let mut header_end: Option<usize> = None;
    let mut chunk = [0u8; 1024];

    while header_end.is_none() {
        if let Some(remaining) = remaining_probe_budget(deadline)? {
            stream.set_read_timeout(Some(remaining))?;
        }
        let n = match stream.read(&mut chunk) {
            Ok(n) => n,
            Err(err) if matches!(err.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => {
                return Err(ExecError::endpoint_probe_failed(format!(
                    "endpoint probe exceeded wall-clock timeout reading headers: {err}"
                )));
            }
            Err(err) => return Err(ExecError::Io(err)),
        };
        if n == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_header_end(&raw) {
            header_end = Some(pos);
            break;
        }
        if raw.len() > MAX_PROBE_HEADER_BYTES {
            return Err(ExecError::endpoint_probe_size_exceeded(
                config.max_response_bytes,
                raw.len(),
            ));
        }
    }

    let header_split = header_end.ok_or_else(|| {
        ExecError::endpoint_probe_failed("endpoint closed connection before HTTP headers completed")
    })?;

    let header_bytes = &raw[..header_split];
    let already_read_body = &raw[header_split + 4..];

    let (status_code, headers) = parse_http_headers(header_bytes)?;

    // Reject immediately if declared Content-Length exceeds cap.
    if let Some(cl_val) = headers.get("content-length") {
        let declared = cl_val.trim().parse::<usize>().map_err(|_| {
            ExecError::endpoint_probe_failed(format!("invalid Content-Length header: {cl_val:?}"))
        })?;
        if declared > config.max_response_bytes {
            return Err(ExecError::endpoint_probe_size_exceeded(
                config.max_response_bytes,
                declared,
            ));
        }
    }

    if already_read_body.len() > config.max_response_bytes {
        return Err(ExecError::endpoint_probe_size_exceeded(
            config.max_response_bytes,
            already_read_body.len(),
        ));
    }

    let remaining_cap = config.max_response_bytes - already_read_body.len();
    let rest_body =
        read_bounded_stream_with_deadline(&mut stream, remaining_cap, deadline).map_err(|err| {
            match err {
                ExecError::EndpointProbeSizeExceeded { observed_bytes, .. } => {
                    ExecError::endpoint_probe_size_exceeded(
                        config.max_response_bytes,
                        already_read_body.len().saturating_add(observed_bytes),
                    )
                }
                other => other,
            }
        })?;

    let mut body = Vec::with_capacity(already_read_body.len() + rest_body.len());
    body.extend_from_slice(already_read_body);
    body.extend_from_slice(&rest_body);

    Ok(EndpointProbeResponse {
        status_code,
        headers,
        body,
    })
}

fn default_port_for(scheme: EndpointScheme) -> u16 {
    match scheme {
        EndpointScheme::Https => 443,
        EndpointScheme::Http => 80,
    }
}

fn parse_authority(
    authority: &str,
    scheme: EndpointScheme,
) -> Result<(String, u16, bool), ExecError> {
    if authority.starts_with('[') {
        let Some(end_bracket) = authority.find(']') else {
            return Err(ExecError::unsafe_url_scheme(
                "unclosed IPv6 host literal in endpoint URL",
            ));
        };
        let ipv6 = &authority[1..end_bracket];
        if ipv6.is_empty()
            || !ipv6
                .bytes()
                .all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.')
        {
            return Err(ExecError::unsafe_url_scheme(format!(
                "invalid IPv6 host literal: {ipv6:?}"
            )));
        }
        let remainder = &authority[end_bracket + 1..];
        let port = parse_optional_port(remainder, scheme)?;
        let normalized_inner = ipv6.to_ascii_lowercase();
        let is_loopback = normalized_inner == "::1";
        return Ok((format!("[{normalized_inner}]"), port, is_loopback));
    }

    let mut parts = authority.split(':');
    let host_raw = parts.next().unwrap_or("");
    let port_part = parts.next();
    if parts.next().is_some() {
        return Err(ExecError::unsafe_url_scheme(format!(
            "endpoint URL authority has unexpected extra colon: {authority:?}"
        )));
    }

    if host_raw.is_empty()
        || host_raw.starts_with('.')
        || host_raw.ends_with('.')
        || host_raw.starts_with('-')
        || host_raw.ends_with('-')
        || !host_raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return Err(ExecError::unsafe_url_scheme(format!(
            "invalid endpoint host: {host_raw:?}"
        )));
    }

    let port = match port_part {
        None => default_port_for(scheme),
        Some(p) => parse_port_str(p)?,
    };

    let host_lower = host_raw.to_ascii_lowercase();
    let is_loopback = host_lower == "127.0.0.1" || host_lower == "localhost";

    Ok((host_lower, port, is_loopback))
}

fn parse_optional_port(remainder: &str, scheme: EndpointScheme) -> Result<u16, ExecError> {
    if remainder.is_empty() {
        return Ok(default_port_for(scheme));
    }
    let Some(port_str) = remainder.strip_prefix(':') else {
        return Err(ExecError::unsafe_url_scheme(format!(
            "unexpected trailing characters in authority: {remainder:?}"
        )));
    };
    parse_port_str(port_str)
}

fn parse_port_str(port_str: &str) -> Result<u16, ExecError> {
    let port = port_str.parse::<u16>().map_err(|_| {
        ExecError::unsafe_url_scheme(format!("invalid port in endpoint URL: {port_str:?}"))
    })?;
    if port == 0 {
        return Err(ExecError::unsafe_url_scheme(
            "port 0 is not allowed in endpoint URL",
        ));
    }
    Ok(port)
}

fn loopback_socket_addr(url: &ValidatedEndpointUrl) -> Result<SocketAddr, ExecError> {
    match url.host() {
        "127.0.0.1" | "localhost" => Ok(SocketAddr::from(([127, 0, 0, 1], url.port()))),
        "[::1]" => Ok(SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], url.port()))),
        other => Err(ExecError::insecure_cleartext_endpoint(format!(
            "refusing loopback dial to non-loopback host: {other}"
        ))),
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_http_headers(header_bytes: &[u8]) -> Result<(u16, BTreeMap<String, String>), ExecError> {
    let text = std::str::from_utf8(header_bytes).map_err(|_| {
        ExecError::endpoint_probe_failed("endpoint HTTP response headers are not valid UTF-8")
    })?;
    let mut lines = text.split("\r\n");
    let status_line = lines.next().ok_or_else(|| {
        ExecError::endpoint_probe_failed("endpoint HTTP response missing status line")
    })?;
    let mut status_parts = status_line.split_whitespace();
    let http_ver = status_parts.next().unwrap_or("");
    if !http_ver.starts_with("HTTP/1.") {
        return Err(ExecError::endpoint_probe_failed(format!(
            "unexpected HTTP status line: {status_line:?}"
        )));
    }
    let code_str = status_parts.next().ok_or_else(|| {
        ExecError::endpoint_probe_failed(format!("missing HTTP status code: {status_line:?}"))
    })?;
    let status_code = code_str.parse::<u16>().map_err(|_| {
        ExecError::endpoint_probe_failed(format!("invalid HTTP status code: {code_str:?}"))
    })?;

    let mut headers = BTreeMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }

    Ok((status_code, headers))
}
