//! `code -> behavior -> outcome` traceability, source anchor scanning (`governs:`/`verifies:`),
//! workspace path confinement, and glob/prefix path matching.
// governs: B-29645faa, B-945b55cd

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use ro_store::error::StoreError;
use ro_store::safe_fs::{read_workspace_file_nofollow, resolve_workspace_rel_path};

use crate::error::CoreError;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct FileAnchors {
    pub governs: BTreeSet<String>,
    pub verifies: BTreeSet<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TripleDquote {
    None,
    Escaped,
    Raw,
    CSharpRaw,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LangMode {
    Rust,
    CStyleSingleQuote { js_regex: bool },
    HashSingleQuote { no_escape_single: bool },
    Go,
    CStyleCharOnly { c_raw: bool, triple_dquote: TripleDquote },
    Sql,
    Markup,
    Auto,
}

fn lang_mode_for_path(rel_path: &str) -> LangMode {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("rs") => LangMode::Rust,
        Some("js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "mts" | "cts") => {
            LangMode::CStyleSingleQuote { js_regex: true }
        }
        Some("css" | "scss" | "less" | "php" | "vue" | "svelte") => {
            LangMode::CStyleSingleQuote { js_regex: false }
        }
        Some("py" | "pyi" | "sh" | "bash" | "zsh" | "rb" | "yaml" | "yml") => {
            LangMode::HashSingleQuote {
                no_escape_single: false,
            }
        }
        Some("toml") => LangMode::HashSingleQuote {
            no_escape_single: true,
        },
        Some("go") => LangMode::Go,
        Some("c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh") => LangMode::CStyleCharOnly {
            c_raw: true,
            triple_dquote: TripleDquote::None,
        },
        Some("cs") => LangMode::CStyleCharOnly {
            c_raw: true,
            triple_dquote: TripleDquote::CSharpRaw,
        },
        Some("kt" | "kts") => LangMode::CStyleCharOnly {
            c_raw: false,
            triple_dquote: TripleDquote::Raw,
        },
        Some("java" | "swift") => LangMode::CStyleCharOnly {
            c_raw: false,
            triple_dquote: TripleDquote::Escaped,
        },
        Some("zig") => LangMode::CStyleCharOnly {
            c_raw: false,
            triple_dquote: TripleDquote::None,
        },
        Some("sql") => LangMode::Sql,
        Some("md" | "markdown" | "mdx" | "html" | "htm" | "xml" | "svg") => LangMode::Markup,
        _ => LangMode::Auto,
    }
}

/// Scans UTF-8 source text for `governs: <B-id>` and `verifies: <B-id>` anchors inside comments.
/// Supports `//`, `/* ... */`, `<!-- ... -->`, and `#` comments, while ignoring anchors inside
/// string literals (`"..."`, `r#*"..."#*`, `` `...` ``, single-quoted strings) and parsing multiple
/// comma/whitespace/connector-separated behavior IDs per marker.
pub fn scan_anchors_in_text(text: &str) -> FileAnchors {
    scan_anchors_with_mode(text, LangMode::Auto)
}

/// Scans UTF-8 source text using language-aware comment/string lexing inferred from `rel_path`.
pub fn scan_anchors_in_text_for_path(rel_path: &str, text: &str) -> FileAnchors {
    scan_anchors_with_mode(text, lang_mode_for_path(rel_path))
}

fn scan_anchors_with_mode(text: &str, mode: LangMode) -> FileAnchors {
    let mut out = FileAnchors::default();
    for comment in extract_comment_segments_with_mode(text, mode) {
        for line in comment.lines() {
            extract_anchor_ids(line, "governs:", &mut out.governs);
            extract_anchor_ids(line, "verifies:", &mut out.verifies);
        }
    }
    out
}

fn push_line_comment(segments: &mut Vec<String>, text: &str, i: &mut usize, prefix_len: usize) {
    let bytes = text.as_bytes();
    let start = *i + prefix_len;
    let mut end = start;
    while end < bytes.len() && bytes[end] != b'\n' {
        end += 1;
    }
    segments.push(text[start..end].to_string());
    *i = end;
}

fn push_delimited_comment(
    segments: &mut Vec<String>,
    text: &str,
    i: &mut usize,
    open_len: usize,
    close_pat: &str,
) {
    let start = *i + open_len;
    let end = text[start..]
        .find(close_pat)
        .map(|rel| start + rel)
        .unwrap_or(text.len());
    segments.push(text[start..end].to_string());
    *i = if end < text.len() {
        end + close_pat.len()
    } else {
        text.len()
    };
}

fn extract_comment_segments_with_mode(text: &str, mode: LangMode) -> Vec<String> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut segments = Vec::new();

    if mode == LangMode::Markup {
        while i < len {
            if bytes[i..].starts_with(b"```") || bytes[i..].starts_with(b"~~~") {
                let fence = if bytes[i] == b'`' { &b"```"[..] } else { &b"~~~"[..] };
                i += 3;
                while i < len && !bytes[i..].starts_with(fence) {
                    i += utf8_char_width_at(text, i);
                }
                if i < len {
                    i += 3;
                }
                continue;
            }
            if bytes[i] == b'`' {
                i += 1;
                while i < len && bytes[i] != b'`' && bytes[i] != b'\n' {
                    i += utf8_char_width_at(text, i);
                }
                if i < len && bytes[i] == b'`' {
                    i += 1;
                }
                continue;
            }
            if bytes[i..].starts_with(b"<!--") {
                push_delimited_comment(&mut segments, text, &mut i, 4, "-->");
                continue;
            }
            i += utf8_char_width_at(text, i);
        }
        return segments;
    }

    let ordinary_dquote_single_line = matches!(
        mode,
        LangMode::CStyleSingleQuote { .. }
            | LangMode::HashSingleQuote { .. }
            | LangMode::Go
            | LangMode::CStyleCharOnly { .. }
    );

    while i < len {
        // 1. Triple-quoted and multi-quote string/text-block literals:
        //    - Python """...""" / '''...''' (with optional r/u/f/b prefix, backslash-aware)
        //    - TOML """...""" (escaped) and '''...''' (no backslash escapes!)
        //    - Java/Swift """...""" (escaped), Kotlin """...""" (raw), C# N>=3 quote raw strings
        //    Must run before Rust raw strings so `r"""..."""` is not parsed as `r""` + `"..."`.
        match mode {
            LangMode::HashSingleQuote { no_escape_single } => {
                if no_escape_single {
                    if bytes[i..].starts_with(b"'''") {
                        i = scan_raw_quote_run_end(bytes, i + 3, b'\'', 3);
                        continue;
                    }
                    if bytes[i..].starts_with(b"\"\"\"") {
                        i = scan_escaped_delim_end(text, i + 3, b"\"\"\"");
                        continue;
                    }
                } else if let Some((quote_pos, delim)) = match_python_triple_quote_start(bytes, i) {
                    i = scan_escaped_delim_end(text, quote_pos + 3, delim);
                    continue;
                }
            }
            LangMode::Auto => {
                if let Some((quote_pos, delim)) = match_python_triple_quote_start(bytes, i) {
                    i = scan_escaped_delim_end(text, quote_pos + 3, delim);
                    continue;
                }
            }
            LangMode::CStyleCharOnly { triple_dquote, .. } => match triple_dquote {
                TripleDquote::None => {}
                TripleDquote::Escaped if bytes[i..].starts_with(b"\"\"\"") => {
                    i = scan_escaped_delim_end(text, i + 3, b"\"\"\"");
                    continue;
                }
                TripleDquote::Raw if bytes[i..].starts_with(b"\"\"\"") => {
                    i = scan_raw_quote_run_end(bytes, i + 3, b'"', 3);
                    continue;
                }
                TripleDquote::CSharpRaw if bytes[i..].starts_with(b"\"\"\"") => {
                    let mut open_quotes = 3usize;
                    while i + open_quotes < len && bytes[i + open_quotes] == b'"' {
                        open_quotes += 1;
                    }
                    i = scan_raw_quote_run_end(bytes, i + open_quotes, b'"', open_quotes);
                    continue;
                }
                _ => {}
            },
            _ => {}
        }

        // 1b. Rust raw string literals: r"...", r#"..."#, br#"..."#, cr#"..."#
        if matches!(mode, LangMode::Rust | LangMode::Auto)
            && (bytes[i] == b'r'
                || ((bytes[i] == b'b' || bytes[i] == b'c') && bytes.get(i + 1) == Some(&b'r')))
            && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_'))
        {
            let r_pos = if bytes[i] == b'r' { i } else { i + 1 };
            let mut j = r_pos + 1;
            let mut hashes = 0usize;
            while j < len && bytes[j] == b'#' {
                hashes += 1;
                j += 1;
            }
            if j < len && bytes[j] == b'"' {
                j += 1;
                while j < len {
                    if bytes[j] == b'"' {
                        let mut k = 0usize;
                        while k < hashes && j + 1 + k < len && bytes[j + 1 + k] == b'#' {
                            k += 1;
                        }
                        if k == hashes {
                            j += 1 + hashes;
                            break;
                        }
                    }
                    j += 1;
                }
                i = advance_to_char_boundary(bytes, j);
                continue;
            }
        }

        // 1c. C# verbatim strings (@"...", @$"...", $@"...") and C++ raw strings (R"delim(...)delim")
        if matches!(mode, LangMode::CStyleCharOnly { c_raw: true, .. }) {
            if let Some(end) = match_csharp_verbatim_string_end(text, i) {
                i = end;
                continue;
            }
            if let Some(end) = match_cpp_raw_string_end(bytes, i) {
                i = end;
                continue;
            }
        }

        // 2. Double-quoted string literals "..." (bounded to a line in single-line string modes).
        if bytes[i] == b'"' {
            i += 1;
            while i < len {
                if bytes[i] == b'\n' && ordinary_dquote_single_line {
                    break;
                }
                if bytes[i] == b'\\' {
                    i += 1;
                    if i < len {
                        if bytes[i] == b'\r' && bytes.get(i + 1) == Some(&b'\n') {
                            i += 2;
                        } else {
                            i += utf8_char_width_at(text, i);
                        }
                    }
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += utf8_char_width_at(text, i);
            }
            continue;
        }

        // 3. Backtick template/inline literals `...` (no backslash escapes in Go raw strings or SQL)
        if bytes[i] == b'`' && mode != LangMode::Rust {
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && !matches!(mode, LangMode::Go | LangMode::Sql) {
                    i += 1;
                    if i < len {
                        i += utf8_char_width_at(text, i);
                    }
                    continue;
                }
                if bytes[i] == b'`' {
                    i += 1;
                    break;
                }
                i += utf8_char_width_at(text, i);
            }
            continue;
        }

        // 4. Single-quoted char/string literals (dispatched by language syntax).
        if bytes[i] == b'\'' {
            let matched = match mode {
                LangMode::Rust | LangMode::Go | LangMode::CStyleCharOnly { .. } => {
                    match_rust_char_literal_end(text, i)
                }
                LangMode::CStyleSingleQuote { .. }
                | LangMode::HashSingleQuote {
                    no_escape_single: false,
                } => match_simple_single_quoted_string_end(text, i),
                LangMode::HashSingleQuote {
                    no_escape_single: true,
                } => match_no_escape_single_line_quote_end(bytes, i, b'\''),
                LangMode::Sql => match_sql_single_quoted_string_end(bytes, i),
                LangMode::Auto => match_single_quoted_literal_end(text, i),
                LangMode::Markup => None,
            };
            if let Some(end) = matched {
                i = end;
                continue;
            }
            i += 1;
            continue;
        }

        // 5. Comments outside strings: `// ...`, `/* ... */`, `<!-- ... -->`, `# ...`, `-- ...`
        if bytes[i] == b'/'
            && bytes.get(i + 1) == Some(&b'/')
            && !matches!(mode, LangMode::HashSingleQuote { .. } | LangMode::Sql)
        {
            push_line_comment(&mut segments, text, &mut i, 2);
            continue;
        }
        if bytes[i] == b'/'
            && bytes.get(i + 1) == Some(&b'*')
            && !matches!(mode, LangMode::HashSingleQuote { .. })
        {
            if mode == LangMode::Rust {
                let start = i + 2;
                let end = find_nested_block_comment_end(bytes, start);
                segments.push(text[start..end].to_string());
                i = if end < len { end + 2 } else { len };
            } else {
                push_delimited_comment(&mut segments, text, &mut i, 2, "*/");
            }
            continue;
        }
        // 5b. JS/TS regex literals `/pattern/flags` (after checking `//` and `/*`)
        if bytes[i] == b'/' && mode == (LangMode::CStyleSingleQuote { js_regex: true }) {
            if let Some(end) = match_js_regex_literal_end(text, i) {
                i = end;
                continue;
            }
        }
        if bytes[i..].starts_with(b"<!--") && mode == LangMode::Auto {
            push_delimited_comment(&mut segments, text, &mut i, 4, "-->");
            continue;
        }
        if bytes[i] == b'-' && bytes.get(i + 1) == Some(&b'-') && mode == LangMode::Sql {
            push_line_comment(&mut segments, text, &mut i, 2);
            continue;
        }
        if bytes[i] == b'#' && matches!(mode, LangMode::HashSingleQuote { .. } | LangMode::Auto) {
            let is_rust_attr = bytes.get(i + 1) == Some(&b'[')
                || (bytes.get(i + 1) == Some(&b'!') && bytes.get(i + 2) == Some(&b'['));
            let preceded_by_ident =
                i > 0 && (bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
            if is_rust_attr || preceded_by_ident {
                i += 1;
                continue;
            }
            push_line_comment(&mut segments, text, &mut i, 1);
            continue;
        }

        i += utf8_char_width_at(text, i);
    }

    segments
}

fn match_csharp_verbatim_string_end(text: &str, i: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let quote_pos = if bytes[i..].starts_with(b"@\"") {
        i + 1
    } else if (bytes[i..].starts_with(b"@$\"") || bytes[i..].starts_with(b"$@\""))
        && (i == 0 || !is_ident_continue(bytes[i - 1]))
    {
        i + 2
    } else {
        return None;
    };
    let mut scan = quote_pos + 1;
    while scan < bytes.len() {
        if bytes[scan] == b'"' {
            if bytes.get(scan + 1) == Some(&b'"') {
                scan += 2;
                continue;
            }
            return Some(scan + 1);
        }
        scan += utf8_char_width_at(text, scan);
    }
    Some(bytes.len())
}

fn match_cpp_raw_string_end(bytes: &[u8], i: usize) -> Option<usize> {
    if i > 0 && is_ident_continue(bytes[i - 1]) {
        return None;
    }
    let r_pos = if bytes[i] == b'R' {
        i
    } else if matches!(bytes[i], b'u' | b'U' | b'L') && bytes.get(i + 1) == Some(&b'R') {
        i + 1
    } else if bytes[i..].starts_with(b"u8R") {
        i + 2
    } else {
        return None;
    };
    if bytes.get(r_pos + 1) != Some(&b'"') {
        return None;
    }
    let delim_start = r_pos + 2;
    let mut d = delim_start;
    while d < bytes.len() && d - delim_start <= 16 {
        let b = bytes[d];
        if b == b'(' {
            let delim = &bytes[delim_start..d];
            let mut scan = d + 1;
            while scan < bytes.len() {
                if bytes[scan] == b')'
                    && bytes[scan + 1..].starts_with(delim)
                    && bytes.get(scan + 1 + delim.len()) == Some(&b'"')
                {
                    return Some(advance_to_char_boundary(bytes, scan + 2 + delim.len()));
                }
                scan += 1;
            }
            return Some(bytes.len());
        }
        if b.is_ascii_whitespace() || matches!(b, b')' | b'\\') {
            return None;
        }
        d += 1;
    }
    None
}

fn match_js_regex_literal_end(text: &str, i: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if bytes[i] != b'/' || matches!(bytes.get(i + 1), Some(b'/' | b'*')) {
        return None;
    }
    if !js_slash_starts_regex(bytes, i) {
        return None;
    }
    let mut scan = i + 1;
    let mut in_class = false;
    while scan < bytes.len() && bytes[scan] != b'\n' {
        let b = bytes[scan];
        if b == b'\\' {
            scan += 1;
            if scan >= bytes.len() || bytes[scan] == b'\n' {
                return None;
            }
            scan += utf8_char_width_at(text, scan);
            continue;
        }
        if b == b'[' {
            in_class = true;
        } else if b == b']' && in_class {
            in_class = false;
        } else if b == b'/' && !in_class {
            let mut end = scan + 1;
            while end < bytes.len() && bytes[end].is_ascii_alphabetic() {
                end += 1;
            }
            return Some(end);
        }
        scan += utf8_char_width_at(text, scan);
    }
    None
}

fn js_slash_starts_regex(bytes: &[u8], i: usize) -> bool {
    let mut back = i;
    while back > 0 && bytes[back - 1].is_ascii_whitespace() {
        back -= 1;
    }
    if back == 0 {
        return true;
    }
    let prev = bytes[back - 1];
    if matches!(prev, b'+' | b'-') && back >= 2 && bytes[back - 2] == prev {
        // Postfix `a++ / b` or `a-- / b` is division, not a regex literal.
        return false;
    }
    if back >= 2 && &bytes[back - 2..back] == b"=>" {
        return true;
    }
    if matches!(
        prev,
        b'(' | b'[' | b'{' | b',' | b';' | b':' | b'=' | b'?' | b'!' | b'&' | b'|' | b'^' | b'~'
            | b'+' | b'-' | b'*' | b'/'
    ) {
        return true;
    }
    if is_ident_continue(prev) {
        let mut word_start = back;
        while word_start > 0 && is_ident_continue(bytes[word_start - 1]) {
            word_start -= 1;
        }
        return matches!(
            &bytes[word_start..back],
            b"return"
                | b"throw"
                | b"case"
                | b"default"
                | b"delete"
                | b"void"
                | b"typeof"
                | b"await"
                | b"yield"
                | b"in"
                | b"instanceof"
                | b"new"
                | b"of"
                | b"else"
                | b"do"
        );
    }
    false
}

fn scan_escaped_delim_end(text: &str, mut i: usize, delim: &[u8]) -> usize {
    let bytes = text.as_bytes();
    let len = bytes.len();
    while i < len {
        if bytes[i] == b'\\' {
            i += 1;
            if i < len {
                i += utf8_char_width_at(text, i);
            }
            continue;
        }
        if bytes[i..].starts_with(delim) {
            return i + delim.len();
        }
        i += utf8_char_width_at(text, i);
    }
    len
}

fn scan_raw_quote_run_end(bytes: &[u8], mut i: usize, quote: u8, min_run: usize) -> usize {
    let len = bytes.len();
    while i < len {
        if bytes[i] == quote {
            let mut run = 1usize;
            while i + run < len && bytes[i + run] == quote {
                run += 1;
            }
            if run >= min_run {
                return advance_to_char_boundary(bytes, i + run);
            }
            i += run;
            continue;
        }
        i += 1;
    }
    len
}

fn match_no_escape_single_line_quote_end(bytes: &[u8], start: usize, quote: u8) -> Option<usize> {
    let mut scan = start + 1;
    while scan < bytes.len() && bytes[scan] != b'\n' {
        if bytes[scan] == quote {
            return Some(scan + 1);
        }
        scan += 1;
    }
    None
}

fn find_nested_block_comment_end(bytes: &[u8], start: usize) -> usize {
    let mut depth = 1usize;
    let mut i = start;
    while i + 1 < bytes.len() {
        if bytes[i] == b'/' && bytes[i + 1] == b'*' {
            depth += 1;
            i += 2;
        } else if bytes[i] == b'*' && bytes[i + 1] == b'/' {
            depth -= 1;
            if depth == 0 {
                return i;
            }
            i += 2;
        } else {
            i += 1;
        }
    }
    bytes.len()
}

fn match_rust_char_literal_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let j = start + 1;
    if j >= len || bytes[j] == b'\n' {
        return None;
    }
    if bytes[j] == b'\\' {
        let esc = *bytes.get(j + 1)?;
        if matches!(esc, b'\'' | b'\\' | b'"' | b'n' | b'r' | b't' | b'0') {
            if bytes.get(j + 2) == Some(&b'\'') {
                return Some(j + 3);
            }
            return None;
        }
        if esc == b'x' {
            if bytes.get(j + 2).is_some_and(u8::is_ascii_hexdigit)
                && bytes.get(j + 3).is_some_and(u8::is_ascii_hexdigit)
                && bytes.get(j + 4) == Some(&b'\'')
            {
                return Some(j + 5);
            }
            return None;
        }
        if esc == b'u' && bytes.get(j + 2) == Some(&b'{') {
            let mut k = j + 3;
            let mut digits = 0usize;
            while k < len && bytes[k].is_ascii_hexdigit() && digits < 6 {
                k += 1;
                digits += 1;
            }
            if digits > 0 && bytes.get(k) == Some(&b'}') && bytes.get(k + 1) == Some(&b'\'') {
                return Some(k + 2);
            }
        }
        return None;
    }
    if bytes[j] == b'\'' {
        return None;
    }
    let char_end = j + utf8_char_width_at(text, j);
    if bytes.get(char_end) == Some(&b'\'') {
        Some(char_end + 1)
    } else {
        None
    }
}

fn match_simple_single_quoted_string_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut scan = start + 1;
    while scan < len && bytes[scan] != b'\n' {
        if bytes[scan] == b'\\' {
            scan += 1;
            if scan < len {
                scan += utf8_char_width_at(text, scan);
            }
            continue;
        }
        if bytes[scan] == b'\'' {
            return Some(scan + 1);
        }
        scan += utf8_char_width_at(text, scan);
    }
    None
}

fn match_sql_single_quoted_string_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut scan = start + 1;
    while scan < bytes.len() {
        if bytes[scan] == b'\'' {
            if bytes.get(scan + 1) == Some(&b'\'') {
                scan += 2;
                continue;
            }
            return Some(scan + 1);
        }
        scan += 1;
    }
    Some(bytes.len())
}

fn match_python_triple_quote_start(bytes: &[u8], i: usize) -> Option<(usize, &'static [u8; 3])> {
    if bytes[i..].starts_with(b"\"\"\"") {
        return Some((i, b"\"\"\""));
    }
    if bytes[i..].starts_with(b"'''") {
        return Some((i, b"'''"));
    }
    let preceded_by_ident =
        i > 0 && (bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
    if preceded_by_ident {
        return None;
    }
    let is_prefix_byte = |b: u8| {
        matches!(
            b.to_ascii_lowercase(),
            b'r' | b'u' | b'f' | b'b'
        )
    };
    for prefix_len in [1usize, 2] {
        if i + prefix_len + 3 <= bytes.len()
            && bytes[i..i + prefix_len].iter().all(|b| is_prefix_byte(*b))
        {
            let q = i + prefix_len;
            if bytes[q..].starts_with(b"\"\"\"") {
                return Some((q, b"\"\"\""));
            }
            if bytes[q..].starts_with(b"'''") {
                return Some((q, b"'''"));
            }
        }
    }
    None
}

fn utf8_char_width_at(text: &str, idx: usize) -> usize {
    text[idx..].chars().next().map_or(1, char::len_utf8)
}

fn advance_to_char_boundary(bytes: &[u8], mut idx: usize) -> usize {
    while idx < bytes.len() && (bytes[idx] & 0xC0) == 0x80 {
        idx += 1;
    }
    idx
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_rust_lifetime_context(bytes: &[u8], start: usize, ident_end: usize) -> bool {
    if start > 0 && matches!(bytes[start - 1], b'&' | b'<') {
        return true;
    }
    if bytes.get(ident_end) == Some(&b'>') {
        return true;
    }
    // Bound / parenthesized trait-object lifetime (`&(dyn Display + 'static)`, `&(dyn Foo + 'a)`).
    if is_rust_bound_prefix(bytes, start) && bytes.get(ident_end) == Some(&b')') {
        return true;
    }
    // Loop / block label definition: `'outer: loop | for | while | {`
    if bytes.get(ident_end) == Some(&b':') {
        let mut p = ident_end + 1;
        while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
            p += 1;
        }
        if bytes[p..].starts_with(b"{")
            || ["loop", "for", "while"].iter().any(|kw| {
                bytes[p..].starts_with(kw.as_bytes())
                    && !bytes.get(p + kw.len()).is_some_and(|b| is_ident_continue(*b))
            })
        {
            return true;
        }
    }
    // Label jump (`break 'outer` / `continue 'outer`) or spaced `& 'a` / `< 'a`
    let mut back = start;
    while back > 0 && matches!(bytes[back - 1], b' ' | b'\t') {
        back -= 1;
    }
    if back > 0 && matches!(bytes[back - 1], b'&' | b'<') {
        return true;
    }
    if ["break", "continue"].iter().any(|kw| {
        back >= kw.len()
            && &bytes[back - kw.len()..back] == kw.as_bytes()
            && (back == kw.len() || !is_ident_continue(bytes[back - kw.len() - 1]))
    }) {
        return true;
    }
    // Comma-separated lifetime inside generics on the same line: `<'a, 'b>`
    let mut g = start;
    while g > 0 && bytes[g - 1] != b'\n' {
        let b = bytes[g - 1];
        if b == b'<' {
            return true;
        }
        if !(b.is_ascii_alphanumeric()
            || matches!(b, b'_' | b',' | b':' | b'+' | b'\'' | b' ' | b'\t'))
        {
            break;
        }
        g -= 1;
    }
    false
}

fn is_rust_bound_prefix(bytes: &[u8], start: usize) -> bool {
    let mut back = start;
    while back > 0 && matches!(bytes[back - 1], b' ' | b'\t') {
        back -= 1;
    }
    back > 0 && matches!(bytes[back - 1], b':' | b'+')
}

fn match_single_quoted_literal_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let j = start + 1;
    if j >= len {
        return None;
    }
    // Empty literal `''`
    if bytes[j] == b'\'' {
        return Some(j + 1);
    }
    // Escaped char literal `'\''` / `'\n'` / `'\"'` / escaped single-quoted string
    if bytes[j] == b'\\' {
        let mut k = j + 1;
        if k < len {
            k += utf8_char_width_at(text, k);
        }
        while k < len && bytes[k] != b'\n' {
            if bytes[k] == b'\\' {
                k += 1;
                if k < len {
                    k += utf8_char_width_at(text, k);
                }
                continue;
            }
            if bytes[k] == b'\'' {
                return Some(k + 1);
            }
            k += utf8_char_width_at(text, k);
        }
        return None;
    }
    // Single-char literal `'x'`, `'"'`, `'🦀'` (1 non-newline UTF-8 char immediately closed by `'`)
    if bytes[j] != b'\n' {
        let char_end = j + utf8_char_width_at(text, j);
        if bytes.get(char_end) == Some(&b'\'') {
            return Some(char_end + 1);
        }
    }

    // Check `'ident...` structure in Auto mode without rejecting normal JS/TS/Python expressions after `:` or `+`
    // (such as `{ note: 'see // governs: B-1' }`, `'a' + 'note // ...'`, `{ pat: 'foo/*bar' }`, or `'href="'`).
    let mut ident_end = j;
    if is_ident_start(bytes[j]) {
        ident_end += 1;
        while ident_end < len && is_ident_continue(bytes[ident_end]) {
            ident_end += 1;
        }
        if bytes.get(ident_end) == Some(&b'\'') {
            return Some(ident_end + 1);
        }
        if is_rust_lifetime_context(bytes, start, ident_end) {
            return None;
        }
    }
    let ident_is_rust_reserved_lifetime = ident_end > j
        && matches!(&text[j..ident_end], "static" | "_")
        && is_rust_bound_prefix(bytes, start);

    // Scan on the same line for a matching closing `'` that is not an English contraction (`don't`).
    let mut scan = j;
    let mut found_close = None;
    let mut in_dquote = false;
    while scan < len && bytes[scan] != b'\n' {
        if bytes[scan] == b'\\' {
            scan += 1;
            if scan < len {
                scan += utf8_char_width_at(text, scan);
            }
            continue;
        }
        if bytes[scan] == b'"' {
            in_dquote = !in_dquote;
        } else if bytes[scan] == b'\'' {
            let is_apostrophe = scan > start + 1
                && bytes[scan - 1].is_ascii_alphabetic()
                && bytes.get(scan + 1).is_some_and(|b| b.is_ascii_alphabetic());
            if !is_apostrophe {
                found_close = Some(scan + 1);
                break;
            }
        }
        scan += utf8_char_width_at(text, scan);
    }
    let close_end = found_close?;
    if ident_is_rust_reserved_lifetime {
        let interior = &text[start + 1..close_end - 1];
        if in_dquote
            || interior.contains("//")
            || interior.contains("/*")
            || interior.contains('>')
            || interior.contains('{')
            || interior.contains(';')
        {
            return None;
        }
    }
    Some(close_end)
}

fn extract_anchor_ids(line: &str, marker: &str, dest: &mut BTreeSet<String>) {
    let mut rest = line;
    while let Some(idx) = rest.find(marker) {
        let preceded_by_ident = rest[..idx]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        let after = &rest[idx + marker.len()..];
        if preceded_by_ident {
            rest = after;
            continue;
        }

        let boundary = ["governs:", "verifies:", "-->", "*/", ";"]
            .iter()
            .filter_map(|stop| after.find(stop))
            .chain(after.find(". ").into_iter())
            .min()
            .unwrap_or(after.len());
        let segment = &after[..boundary];

        for raw_token in segment.split(|c: char| c.is_whitespace() || c == ',' || c == '|') {
            if raw_token.is_empty() {
                continue;
            }
            if matches!(raw_token, "and" | "&" | "+") {
                continue;
            }
            let trimmed = raw_token.trim_matches(|c: char| {
                matches!(
                    c,
                    '(' | ')' | '[' | ']' | '{' | '}' | '"' | '\'' | '`' | '.' | ':'
                )
            });
            if trimmed.is_empty() {
                continue;
            }
            if is_behavior_id_token(trimmed) {
                dest.insert(trimmed.to_string());
            } else {
                break;
            }
        }
        rest = after;
    }
}

fn is_behavior_id_token(token: &str) -> bool {
    let Some(suffix) = token.strip_prefix("B-") else {
        return false;
    };
    !suffix.is_empty()
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn map_safe_fs_error(err: StoreError) -> CoreError {
    match err {
        StoreError::PathTraversal { .. } | StoreError::SymlinkOrReparsePointForbidden { .. } => {
            CoreError::PathOutsideWorkspace {
                detail: err.to_string(),
            }
        }
        StoreError::Io(io_err) => CoreError::Io(io_err),
        other => CoreError::Store(other),
    }
}

/// Reads a workspace-confined file using `O_NOFOLLOW` / `FILE_FLAG_OPEN_REPARSE_POINT`
/// and scans it for `governs:` and `verifies:` anchors using language-aware rules inferred
/// from `rel_path`. Non-UTF-8 (binary) files yield empty anchors rather than failing audit.
pub fn scan_anchors_in_file(workspace_root: &Path, rel_path: &str) -> Result<FileAnchors, CoreError> {
    let bytes = read_rel_path_within_workspace(workspace_root, rel_path)?;
    match std::str::from_utf8(&bytes) {
        Ok(text) => Ok(scan_anchors_in_text_for_path(rel_path, text)),
        Err(_) => Ok(FileAnchors::default()),
    }
}

/// Validates and resolves `rel_path` strictly inside `workspace_root` via `ro_store::safe_fs`,
/// normalizing backslashes and refusing traversal, absolute/drive/home prefixes, NUL bytes,
/// and symlinks/NTFS reparse points (including dangling symlinks).
pub fn resolve_rel_path_within_workspace(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<PathBuf, CoreError> {
    resolve_workspace_rel_path(workspace_root, rel_path).map_err(map_safe_fs_error)
}

/// Reads a regular file strictly inside `workspace_root` via `ro_store::safe_fs` using
/// `O_NOFOLLOW` / `FILE_FLAG_OPEN_REPARSE_POINT` (never following symlinks or NTFS reparse points).
pub fn read_rel_path_within_workspace(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<Vec<u8>, CoreError> {
    read_workspace_file_nofollow(workspace_root, rel_path).map_err(map_safe_fs_error)
}

/// Verifies that `rel_path` is a clean relative path that does not escape `workspace_root`
/// via `..`, backslashes, absolute/drive/home prefixes, NUL bytes, or symlinks/reparse points
/// (including dangling symlinks).
pub fn ensure_rel_path_within_workspace(workspace_root: &Path, rel_path: &str) -> Result<(), CoreError> {
    resolve_rel_path_within_workspace(workspace_root, rel_path).map(|_| ())
}

fn strip_leading_dot_slashes(mut s: &str) -> &str {
    while let Some(rest) = s.strip_prefix("./") {
        s = rest.trim_start();
    }
    s
}

fn is_pattern_confined(candidate: &str) -> bool {
    let trimmed = strip_leading_dot_slashes(candidate.trim()).trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return false;
    }
    if trimmed.starts_with('/') || trimmed.starts_with('~') {
        return false;
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return false;
    }
    !trimmed.split('/').any(|seg| seg == "..")
}

fn check_pattern_confined(raw: &str, candidate: &str) -> Result<(), CoreError> {
    let stripped = strip_leading_dot_slashes(candidate.trim()).trim();
    if stripped.is_empty() {
        return Err(CoreError::InvalidArgument {
            detail: format!("invalid behavior applies_to pattern: '{raw}'"),
        });
    }
    if !is_pattern_confined(stripped) {
        return Err(CoreError::PathOutsideWorkspace {
            detail: format!("applies_to pattern cannot point outside workspace: '{raw}'"),
        });
    }
    Ok(())
}

/// Validates an `applies_to` glob pattern so malformed braces, character classes, or path
/// escapes (`..`, leading `./` + `/` / drive / `~`, `~user`, NUL bytes, or brace-smuggled
/// traversal branches) are rejected before canonical state changes.
pub fn validate_applies_to_pattern(pattern: &str) -> Result<(), CoreError> {
    let trimmed = pattern.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidArgument {
            detail: format!("invalid behavior applies_to pattern: '{pattern}'"),
        });
    }
    if trimmed.contains('\0') {
        return Err(CoreError::PathOutsideWorkspace {
            detail: format!("applies_to pattern contains NUL byte: '{pattern}'"),
        });
    }
    let norm = trimmed.replace('\\', "/");
    validate_glob_syntax(&norm, 256).map_err(|msg| CoreError::InvalidArgument {
        detail: format!("invalid applies_to pattern '{pattern}': {msg}"),
    })?;
    check_pattern_confined(pattern, &norm)?;
    let expanded = expand_braces(&norm, 256).ok_or_else(|| CoreError::InvalidArgument {
        detail: format!("invalid applies_to pattern '{pattern}': brace expansion limit exceeded"),
    })?;
    for branch in expanded {
        check_pattern_confined(pattern, &branch)?;
    }
    Ok(())
}

fn validate_glob_syntax(pat: &str, max_expansions: usize) -> Result<(), String> {
    let chars: Vec<char> = pat.chars().collect();
    let mut i = 0usize;
    let mut brace_depth = 0usize;
    while i < chars.len() {
        match chars[i] {
            '[' => {
                let Some((_tok, next_i)) = parse_char_class(&chars, i) else {
                    return Err("unclosed or empty character class [...]".to_string());
                };
                i = next_i;
            }
            '{' => {
                brace_depth += 1;
                i += 1;
            }
            '}' => {
                if brace_depth == 0 {
                    return Err("unmatched '}'".to_string());
                }
                brace_depth -= 1;
                i += 1;
            }
            _ => i += 1,
        }
    }
    if brace_depth != 0 {
        return Err("unclosed '{'".to_string());
    }
    if expand_braces(pat, max_expansions).is_none() {
        return Err(format!("brace expansion exceeds {max_expansions} branches"));
    }
    Ok(())
}

/// Matches a normalized forward-slash relative path against a behavior `applies_to` pattern.
/// Supports exact paths, directory prefixes (`dir/`), recursive globs (`dir/**`, `**/*.rs`,
/// `src/**/*.rs`), single-segment `*`, `?`, `[...]` char classes, brace alternation `{a,b}`,
/// and basename suffix globs (`*.rs`, `*.{ts,tsx}`).
pub fn path_matches_pattern(rel_path: &str, pattern: &str) -> bool {
    let norm_path = rel_path.trim().replace('\\', "/");
    let norm_path = strip_leading_dot_slashes(&norm_path).trim();
    let norm_pat = pattern.trim().replace('\\', "/");
    let norm_pat = strip_leading_dot_slashes(&norm_pat).trim();

    if norm_path.is_empty() || norm_pat.is_empty() || !is_pattern_confined(norm_pat) {
        return false;
    }
    let Some(expanded_patterns) = expand_braces(norm_pat, 256) else {
        return false;
    };
    let mut normalized_branches = Vec::with_capacity(expanded_patterns.len());
    for branch in &expanded_patterns {
        let cleaned = strip_leading_dot_slashes(branch.trim()).trim();
        if cleaned.is_empty() || !is_pattern_confined(cleaned) {
            return false;
        }
        normalized_branches.push(cleaned);
    }
    normalized_branches
        .iter()
        .any(|pat| single_pattern_matches(norm_path, pat))
}

fn single_pattern_matches(norm_path: &str, norm_pat: &str) -> bool {
    if norm_pat.is_empty() {
        return false;
    }
    if norm_path == norm_pat {
        return true;
    }
    if let Some(prefix) = norm_pat.strip_suffix('/') {
        return norm_path == prefix || norm_path.starts_with(&format!("{prefix}/"));
    }
    if norm_pat.starts_with("*.") && !norm_pat.contains('/') {
        if let Some(base) = norm_path.rsplit('/').next() {
            return wildcard_segment_match(base, norm_pat, false);
        }
    }

    let path_segs: Vec<&str> = norm_path.split('/').filter(|s| !s.is_empty()).collect();
    let pat_segs: Vec<&str> = norm_pat.split('/').filter(|s| !s.is_empty()).collect();
    if path_segs.is_empty() || pat_segs.is_empty() {
        return false;
    }
    glob_segments_match(&path_segs, &pat_segs)
}

fn expand_braces(pat: &str, limit: usize) -> Option<Vec<String>> {
    let chars: Vec<char> = pat.chars().collect();
    // Find first top-level `{...}` skipping `[...]` character classes.
    let mut i = 0usize;
    let mut open_idx = None;
    while i < chars.len() {
        if chars[i] == '[' {
            if let Some((_tok, next_i)) = parse_char_class(&chars, i) {
                i = next_i;
                continue;
            }
        }
        if chars[i] == '{' {
            open_idx = Some(i);
            break;
        }
        if chars[i] == '}' {
            return None;
        }
        i += 1;
    }
    let Some(start) = open_idx else {
        return Some(vec![pat.to_string()]);
    };

    let mut depth = 0usize;
    let mut parts: Vec<String> = Vec::new();
    let mut part_start = start + 1;
    let mut j = start;
    let mut close_idx = None;
    while j < chars.len() {
        match chars[j] {
            '[' => {
                if let Some((_tok, next_j)) = parse_char_class(&chars, j) {
                    j = next_j;
                    continue;
                }
            }
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    parts.push(chars[part_start..j].iter().collect());
                    close_idx = Some(j);
                    break;
                }
            }
            ',' if depth == 1 => {
                parts.push(chars[part_start..j].iter().collect());
                part_start = j + 1;
            }
            _ => {}
        }
        j += 1;
    }
    let end = close_idx?;
    let prefix: String = chars[..start].iter().collect();
    let suffix: String = chars[end + 1..].iter().collect();
    let suffix_expanded = expand_braces(&suffix, limit)?;

    let mut out = Vec::new();
    for part in parts {
        let part_expanded = expand_braces(&part, limit)?;
        for pe in &part_expanded {
            for se in &suffix_expanded {
                out.push(format!("{prefix}{pe}{se}"));
                if out.len() > limit {
                    return None;
                }
            }
        }
    }
    Some(out)
}

fn glob_segments_match(path_segs: &[&str], pat_segs: &[&str]) -> bool {
    match (pat_segs.first(), path_segs.first()) {
        (None, None) => true,
        (Some(&"**"), _) => {
            if glob_segments_match(path_segs, &pat_segs[1..]) {
                return true;
            }
            !path_segs.is_empty() && glob_segments_match(&path_segs[1..], pat_segs)
        }
        (Some(pat), _) if pat.contains("**") => {
            let expanded = pat.replace("**", "*");
            for split_end in 1..=path_segs.len() {
                let joined = path_segs[..split_end].join("/");
                if wildcard_segment_match(&joined, &expanded, true)
                    && glob_segments_match(&path_segs[split_end..], &pat_segs[1..])
                {
                    return true;
                }
            }
            false
        }
        (Some(pat), Some(seg)) => {
            (*seg == *pat || wildcard_segment_match(seg, pat, false))
                && glob_segments_match(&path_segs[1..], &pat_segs[1..])
        }
        _ => false,
    }
}

#[derive(Debug, Clone)]
enum ClassItem {
    Single(char),
    Range(char, char),
}

#[derive(Debug, Clone)]
enum GlobToken {
    Literal(char),
    AnyOne,
    AnySeq,
    Class { negated: bool, items: Vec<ClassItem> },
}

fn parse_char_class(chars: &[char], start: usize) -> Option<(GlobToken, usize)> {
    let mut i = start + 1;
    if i >= chars.len() {
        return None;
    }
    let mut negated = false;
    if matches!(chars[i], '!' | '^') {
        negated = true;
        i += 1;
    }
    let mut items = Vec::new();
    let mut first = true;
    while i < chars.len() {
        if chars[i] == ']' && !first {
            return if items.is_empty() {
                None
            } else {
                Some((GlobToken::Class { negated, items }, i + 1))
            };
        }
        first = false;
        let c = chars[i];
        if i + 2 < chars.len() && chars[i + 1] == '-' && chars[i + 2] != ']' {
            let end_c = chars[i + 2];
            items.push(ClassItem::Range(c.min(end_c), c.max(end_c)));
            i += 3;
        } else {
            items.push(ClassItem::Single(c));
            i += 1;
        }
    }
    None
}

fn class_matches(negated: bool, items: &[ClassItem], ch: char) -> bool {
    let hit = items.iter().any(|item| match *item {
        ClassItem::Single(c) => c == ch,
        ClassItem::Range(lo, hi) => ch >= lo && ch <= hi,
    });
    if negated {
        !hit
    } else {
        hit
    }
}

fn compile_glob_tokens(pat: &str) -> Vec<GlobToken> {
    let chars: Vec<char> = pat.chars().collect();
    let mut tokens = Vec::with_capacity(chars.len());
    let mut i = 0usize;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if !matches!(tokens.last(), Some(GlobToken::AnySeq)) {
                    tokens.push(GlobToken::AnySeq);
                }
                i += 1;
            }
            '?' => {
                tokens.push(GlobToken::AnyOne);
                i += 1;
            }
            '[' => {
                if let Some((tok, next_i)) = parse_char_class(&chars, i) {
                    tokens.push(tok);
                    i = next_i;
                } else {
                    tokens.push(GlobToken::Literal('['));
                    i += 1;
                }
            }
            c => {
                tokens.push(GlobToken::Literal(c));
                i += 1;
            }
        }
    }
    tokens
}

fn wildcard_segment_match(seg: &str, pat: &str, star_matches_slash: bool) -> bool {
    let s: Vec<char> = seg.chars().collect();
    let p = compile_glob_tokens(pat);
    let (mut pi, mut si) = (0usize, 0usize);
    let (mut star_p, mut match_s) = (None::<usize>, 0usize);

    while si < s.len() {
        let matched = if pi < p.len() {
            match &p[pi] {
                GlobToken::Literal(c) => *c == s[si],
                GlobToken::AnyOne => s[si] != '/',
                GlobToken::Class { negated, items } => s[si] != '/' && class_matches(*negated, items, s[si]),
                GlobToken::AnySeq => false,
            }
        } else {
            false
        };

        if matched {
            pi += 1;
            si += 1;
        } else if pi < p.len() && matches!(p[pi], GlobToken::AnySeq) {
            star_p = Some(pi);
            match_s = si;
            pi += 1;
        } else if let Some(sp) = star_p {
            if !star_matches_slash && s[match_s] == '/' {
                return false;
            }
            pi = sp + 1;
            match_s += 1;
            si = match_s;
        } else {
            return false;
        }
    }
    while pi < p.len() && matches!(p[pi], GlobToken::AnySeq) {
        pi += 1;
    }
    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::{path_matches_pattern, scan_anchors_in_text, scan_anchors_in_text_for_path};

    // verifies: B-29645faa
    #[test]
    fn scans_anchors_only_in_comments_with_multi_ids_and_connectors() {
        let src = r####"
            pub fn example<'a>(input: &'a str) -> &'static str {
                let s1 = "// governs: B-FAKE1 verifies: B-FAKE2";
                let s2 = r#"/* governs: B-FAKE3 */"#;
                let s3 = '`<!-- governs: B-FAKE4 -->`';
                let s4 = '// governs: B-FAKE5';
                let _ = (s1, s2, s3, s4, input);
                // don't break on apostrophe! governs: B-1 and B-2 | B-3; proves parity
                /* verifies: B-10, B-11 + B-12 */
                // governs: B-20 verifies: B-21
                "<!-- governs: B-FAKE6 -->"
            }
            # governs: B-30 verifies: B-31
            #[test]
            fn attr_ignored() {}
        "####;
        let anchors = scan_anchors_in_text(src);
        let governs: Vec<&str> = anchors.governs.iter().map(String::as_str).collect();
        let verifies: Vec<&str> = anchors.verifies.iter().map(String::as_str).collect();
        assert_eq!(governs, vec!["B-1", "B-2", "B-20", "B-3", "B-30"]);
        assert_eq!(verifies, vec!["B-10", "B-11", "B-12", "B-21", "B-31"]);
    }

    #[test]
    fn scans_html_comments_in_markdown() {
        let md = "Prose with em-dash — emoji 🚀 and CJK 中文; governs: B-FAKE should ignore\n<!-- governs: B-100, B-101 -->\n";
        let anchors = scan_anchors_in_text(md);
        let governs: Vec<&str> = anchors.governs.iter().map(String::as_str).collect();
        assert_eq!(governs, vec!["B-100", "B-101"]);
    }

    // verifies: B-29645faa
    #[test]
    fn scans_multibyte_utf8_prose_and_strings_without_char_boundary_panic() {
        let content = "\
            Em-dash — curly quotes “hello” 🚀 outside comments\n\
            let escaped = \"\\—\"; // governs: B-UTF8_1\n\
            /* — comment — verifies: B-UTF8_2 */\n\
            <!-- em-dash — governs: B-UTF8_3 -->\n\
        ";
        let anchors = scan_anchors_in_text(content);
        assert!(anchors.governs.contains("B-UTF8_1"));
        assert!(anchors.governs.contains("B-UTF8_3"));
        assert!(anchors.verifies.contains("B-UTF8_2"));
    }

    // verifies: B-29645faa
    #[test]
    fn path_matches_double_star_with_extension_globs() {
        assert!(path_matches_pattern("crates/ro-core/tests/foo.rs", "crates/ro-core/tests/**.rs"));
        assert!(path_matches_pattern("crates/ro-core/tests/sub/bar.rs", "crates/ro-core/tests/**.rs"));
        assert!(!path_matches_pattern("crates/ro-core/tests/foo.txt", "crates/ro-core/tests/**.rs"));
        assert!(path_matches_pattern("dir/sub.rs", "dir/sub**.rs"));
        assert!(path_matches_pattern("dir/sub/nested.rs", "dir/sub**.rs"));
        assert!(!path_matches_pattern("dir/other.rs", "dir/sub**.rs"));
        assert!(path_matches_pattern("a/b/c.ts", "**.ts"));
        assert!(path_matches_pattern("c.ts", "**.ts"));
    }

    // verifies: B-29645faa
    #[test]
    fn ignores_identifier_single_quotes_triple_quotes_and_rust_raw_identifiers() {
        let polyglot = r#####"
            let r#type = "governs: B-FAKE_RAWIDENT";
            let js = 'note // governs: B-FAKE_SQ';
            let py = call('see # verifies: B-FAKE_SQ2');
            '''
            # governs: B-FAKE_PY_SINGLE
            '''
            """
            // verifies: B-FAKE_PY_DOUBLE
            """
            fn f<'a>(x: &'a str) {
                // don't break governs: B-REAL_LIFE
                let _ = x;
            }
            # verifies: B-REAL_HASH
        "#####;
        let anchors = scan_anchors_in_text(polyglot);
        let governs: Vec<&str> = anchors.governs.iter().map(String::as_str).collect();
        let verifies: Vec<&str> = anchors.verifies.iter().map(String::as_str).collect();
        assert_eq!(governs, vec!["B-REAL_LIFE"]);
        assert_eq!(verifies, vec!["B-REAL_HASH"]);
    }

    // verifies: B-29645faa
    #[test]
    fn handles_rust_lifetimes_with_char_or_double_quotes_and_python_raw_triple_quotes() {
        let polyglot = r######"
            pub const ERR1: &'static str = "missing 'goal' flag";
            pub const ERR2: &'static str = "see 'x' // governs: B-FAKE_ERR2";
            pub fn strip<'a>(s: &'a str) -> &'a str {
                let _ = s.trim_matches('"');
                "still in string 'a // governs: B-FAKE_STRIP"
            }
            pub fn generic<'a, 'b>(x: &'b str) where &'a str: Send {
                'outer: loop {
                    let _ = '"';
                    break 'outer;
                }
                // governs: B-REAL_AFTER_LIFETIMES
            }
            pub fn where_bound<T>() where T: 'static {
                let msg = "missing 'goal' // verifies: B-FAKE_WHERE";
                let _ = msg;
                // verifies: B-REAL_WHERE
            }
            doc_raw = r"""
            Contains single " and # governs: B-FAKE_RAW_PY1
            '''nested # verifies: B-FAKE_RAW_PY2'''
            """
            doc_raw_sq = r'''
            Contains 'single' and "double" // governs: B-FAKE_RAW_SQ
            '''
            # governs: B-REAL_AFTER_RAW_PY
            # verifies: B-REAL_AFTER_RAW_PY2
        "######;
        let anchors = scan_anchors_in_text(polyglot);
        let governs: Vec<&str> = anchors.governs.iter().map(String::as_str).collect();
        let verifies: Vec<&str> = anchors.verifies.iter().map(String::as_str).collect();
        assert_eq!(
            governs,
            vec!["B-REAL_AFTER_LIFETIMES", "B-REAL_AFTER_RAW_PY"]
        );
        assert_eq!(verifies, vec!["B-REAL_AFTER_RAW_PY2", "B-REAL_WHERE"]);
    }

    // verifies: B-29645faa
    #[test]
    fn language_aware_and_auto_scan_handle_js_py_object_concat_odd_quotes_and_rust_dyn_lifetimes() {
        let js = r#"
            const cfg = { note: 'see // governs: B-FAKE_COLON', pat: 'foo/*bar' };
            const msg = 'a' + 'note // verifies: B-FAKE_PLUS';
            const fake = "governs: B-FAKE_BLOCK";
            class Foo { #priv = 1; /* verifies: B-REAL_JS_PRIVATE */ }
            if (html.includes('href="')) {}
            // governs: B-REAL_JS_ODD_DQ
        "#;
        let js_anchors = scan_anchors_in_text_for_path("src/app.js", js);
        assert_eq!(
            js_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_JS_ODD_DQ"]
        );
        assert_eq!(
            js_anchors.verifies.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_JS_PRIVATE"]
        );
        let js_auto = scan_anchors_in_text(js);
        assert_eq!(
            js_auto.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_JS_ODD_DQ"]
        );

        let py = concat!(
            "d = {'k': 'see // verifies: B-FAKE_PY_DICT'}\n",
            "if line.startswith('class=\"'):\n",
            "    pass\n",
            "doc = r\"\"\" \" # governs: B-FAKE_PY_RAW \"\"\"\n",
            "x = 10 // 2\n",
            "# governs: B-REAL_PY\n",
            "# verifies: B-REAL_PY2\n",
        );
        let py_anchors = scan_anchors_in_text_for_path("tests/test_app.py", py);
        assert_eq!(
            py_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_PY"]
        );
        assert_eq!(
            py_anchors.verifies.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_PY2"]
        );
        let py_auto = scan_anchors_in_text(py);
        assert_eq!(
            py_auto.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_PY"]
        );
        assert_eq!(
            py_auto.verifies.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_PY2"]
        );

        let rs = r#"
            pub const ERR: &'static str = "missing 'goal' flag";
            pub fn f() {
                let _ = |x: &(dyn std::fmt::Display + 'static)| x.to_string().trim_matches('"');
                let _ = |y: &(dyn std::fmt::Display + 'static)| y.to_string();
                let _ch = '\u{1F600}';
                /* /* nested */ governs: B-REAL_RS_NESTED */
            }
            // verifies: B-REAL_RS_DYN
        "#;
        let rs_anchors = scan_anchors_in_text_for_path("tests/t.rs", rs);
        assert_eq!(
            rs_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_RS_NESTED"]
        );
        assert_eq!(
            rs_anchors.verifies.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_RS_DYN"]
        );
        let rs_auto = scan_anchors_in_text(rs);
        assert_eq!(
            rs_auto.verifies.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_RS_DYN"]
        );
    }

    // verifies: B-29645faa
    #[test]
    fn contains_unpaired_dquotes_and_handles_js_regex_csharp_verbatim_and_cpp_raw_strings() {
        // 1. JS regex containing `"` (`.replace(/"/g, '&quot;')`) followed by real and fake anchors
        let js_regex_real = r#"
            const safe = s.replace(/"/g, '&quot;');
            const pat = /[/"/]/i;
            // governs: B-REAL_JS_REGEX
            /* verifies: B-REAL_JS_REGEX_V */
        "#;
        let js_real = scan_anchors_in_text_for_path("src/escape.ts", js_regex_real);
        assert_eq!(
            js_real.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_JS_REGEX"]
        );
        assert_eq!(
            js_real.verifies.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_JS_REGEX_V"]
        );

        let js_regex_fake = r#"
            const safe = s.replace(/"/g, '&quot;');
            const fake = "// governs: B-FAKE_JS_REGEX";
        "#;
        let js_fake = scan_anchors_in_text_for_path("src/escape.js", js_regex_fake);
        assert!(js_fake.governs.is_empty());
        assert!(js_fake.verifies.is_empty());

        // 2. Unpaired ordinary double quote stops at newline in JS/TS, C-family, and Python
        let js_unpaired = "const broken = \"unclosed on this line\n// governs: B-REAL_NEXT_LINE\nconst fake = \"// verifies: B-FAKE_NEXT_LINE\";\n";
        let js_unpaired_anchors = scan_anchors_in_text_for_path("src/broken.js", js_unpaired);
        assert_eq!(
            js_unpaired_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_NEXT_LINE"]
        );
        assert!(js_unpaired_anchors.verifies.is_empty());

        let py_unpaired = "broken = \"unclosed line\n# governs: B-REAL_PY_NEXT\n";
        let py_unpaired_anchors = scan_anchors_in_text_for_path("tests/test_broken.py", py_unpaired);
        assert_eq!(
            py_unpaired_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_PY_NEXT"]
        );

        // 3. C# verbatim strings `@"C:\temp\"` (`""` escape, no `\` escape)
        let cs = concat!(
            "var path = @\"C:\\temp\\\";\n",
            "var quoted = @\"say \"\"hi\"\" // governs: B-FAKE_CS\";\n",
            "// governs: B-REAL_CS\n",
            "var fake = \"// verifies: B-FAKE_CS_AFTER\";\n",
        );
        let cs_anchors = scan_anchors_in_text_for_path("src/Program.cs", cs);
        assert_eq!(
            cs_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_CS"]
        );
        assert!(cs_anchors.verifies.is_empty());

        // 4. C++ raw string literals `R"(say "hi)"` and `R"sep(...)sep"`
        let cpp = concat!(
            "const char* a = R\"(say \"hi)\";\n",
            "const char* b = R\"sep(still )raw \" // governs: B-FAKE_CPP)sep\";\n",
            "// governs: B-REAL_CPP\n",
            "const char* c = \"// verifies: B-FAKE_CPP2\";\n",
        );
        let cpp_anchors = scan_anchors_in_text_for_path("src/main.cpp", cpp);
        assert_eq!(
            cpp_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_CPP"]
        );
        assert!(cpp_anchors.verifies.is_empty());
    }

    // verifies: B-29645faa
    #[test]
    fn handles_go_raw_backticks_css_jsx_markdown_tildes_and_extended_globs() {
        // 1. Go raw backtick string ending with `\` (`strings.ReplaceAll(p, `\`, "/")`)
        let go_src = concat!(
            "package main\n",
            "var norm = strings.ReplaceAll(p, `\\`, \"/\")\n",
            "// governs: B-REAL_GO\n",
            "// verifies: B-REAL_GO2\n",
            "var fake = `// governs: B-FAKE_GO`;\n",
        );
        let go_anchors = scan_anchors_in_text_for_path("pkg/norm.go", go_src);
        assert_eq!(
            go_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_GO"]
        );
        assert_eq!(
            go_anchors.verifies.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_GO2"]
        );

        // 2. CSS `% /`, JSX `</div>`, Markdown `~~~`, and Java `"""` text blocks
        let css = "body { width: calc(100% / 3); /* governs: B-REAL_CSS */ }";
        let css_anchors = scan_anchors_in_text_for_path("styles/app.css", css);
        assert_eq!(
            css_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_CSS"]
        );

        let jsx = "export const View = () => <div>a</div> /* governs: B-REAL_JSX */;\n";
        let jsx_anchors = scan_anchors_in_text_for_path("src/View.tsx", jsx);
        assert_eq!(
            jsx_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_JSX"]
        );

        let md = "~~~\n<!-- governs: B-FAKE_MD -->\n~~~\n<!-- governs: B-REAL_MD -->\n";
        let md_anchors = scan_anchors_in_text_for_path("docs/readme.md", md);
        assert_eq!(
            md_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_MD"]
        );

        let java = "String t = \"\"\"\n// governs: B-FAKE_JAVA\n\"\"\";\n// governs: B-REAL_JAVA\n";
        let java_anchors = scan_anchors_in_text_for_path("src/App.java", java);
        assert_eq!(
            java_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_JAVA"]
        );

        // 3. Brace alternation `{a,b}`, `?`, and `[..]` in path_matches_pattern + validation
        assert!(path_matches_pattern("src/index.ts", "src/**/*.{ts,tsx}"));
        assert!(path_matches_pattern("src/ui/Button.tsx", "src/**/*.{ts,tsx}"));
        assert!(!path_matches_pattern("src/ui/Button.js", "src/**/*.{ts,tsx}"));
        assert!(path_matches_pattern("tests/unit.test.tsx", "{src,tests}/**/*.{ts,tsx}"));
        assert!(path_matches_pattern("src/v2.ts", "src/v[0-9].ts"));
        assert!(!path_matches_pattern("src/va.ts", "src/v[0-9].ts"));
        assert!(path_matches_pattern("src/a1.ts", "src/a?.ts"));
        assert!(!path_matches_pattern("src/a12.ts", "src/a?.ts"));
        assert!(path_matches_pattern("src/ab.rs", "src/a[!0-9].rs"));
        assert!(!path_matches_pattern("src/a3.rs", "src/a[!0-9].rs"));
        assert!(path_matches_pattern("a/b/c.tsx", "*.{ts,tsx}"));

        assert!(super::validate_applies_to_pattern("src/**/*.{ts,tsx}").is_ok());
        assert!(super::validate_applies_to_pattern("src/**/{unclosed").is_err());
        assert!(super::validate_applies_to_pattern("src/**/[unclosed").is_err());
        assert!(super::validate_applies_to_pattern("src/**/[]").is_err());
    }

    // verifies: B-29645faa
    #[test]
    fn handles_no_escape_raw_kotlin_csharp_toml_arrow_regex_and_bracket_folders() {
        // 1. Kotlin raw """\""" followed by real comment and later fake anchor
        let kt = concat!(
            "val s = path.replace(\"\"\"\\\"\"\", \"/\")\n",
            "// governs: B-REAL_KT\n",
            "val fake = \"// verifies: B-FAKE_KT\"\n",
        );
        let kt_anchors = scan_anchors_in_text_for_path("src/Path.kt", kt);
        assert_eq!(
            kt_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_KT"]
        );
        assert!(kt_anchors.verifies.is_empty());

        // 2. C# 11 raw strings (`"""C:\temp\"""` and `""""a """ b""""`) followed by real and fake anchors
        let cs = concat!(
            "var r1 = \"\"\"C:\\temp\\\"\"\";\n",
            "var r2 = \"\"\"\"inner \"\"\" // governs: B-FAKE_CS_RAW1\n",
            "C:\\end\\\"\"\"\";\n",
            "// governs: B-REAL_CS_RAW\n",
            "var fake = \"// verifies: B-FAKE_CS_RAW2\";\n",
        );
        let cs_anchors = scan_anchors_in_text_for_path("src/Raw.cs", cs);
        assert_eq!(
            cs_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_CS_RAW"]
        );
        assert!(cs_anchors.verifies.is_empty());

        // 3. TOML no-escape '''C:\''' and 'C:\' literal strings followed by real and fake anchors
        let toml = concat!(
            "dir1 = '''C:\\'''\n",
            "dir2 = 'C:\\'\n",
            "# governs: B-REAL_TOML\n",
            "fake = \"# verifies: B-FAKE_TOML\"\n",
        );
        let toml_anchors = scan_anchors_in_text_for_path("config/app.toml", toml);
        assert_eq!(
            toml_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_TOML"]
        );
        assert!(toml_anchors.verifies.is_empty());

        // 4. JS arrow regex `s => /"/.test(s)` + Next.js literal `[id]` folder + consistent `..`
        let arrow = "const f = s => /\"/.test(s);\n// governs: B-REAL_ARROW\n";
        let arrow_anchors = scan_anchors_in_text_for_path("src/re.js", arrow);
        assert_eq!(
            arrow_anchors.governs.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["B-REAL_ARROW"]
        );
        assert!(path_matches_pattern("app/[id]/page.tsx", "app/[id]/**"));
        assert!(path_matches_pattern("docs/a..md", "docs/*..md"));
        assert!(super::validate_applies_to_pattern("docs/*..md").is_ok());
    }
}
