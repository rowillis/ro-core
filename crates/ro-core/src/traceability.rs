//! `code -> behavior -> outcome` traceability, source anchor scanning (`governs:`/`verifies:`),
//! workspace path confinement, and glob/prefix path matching.
// governs: B-29645faa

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
enum LangMode {
    Rust,
    CStyleSingleQuote,
    HashSingleQuote,
    CStyleCharOnly,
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
        Some(
            "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "mts" | "cts" | "css" | "scss"
            | "less" | "php" | "vue" | "svelte",
        ) => LangMode::CStyleSingleQuote,
        Some("py" | "pyi" | "sh" | "bash" | "zsh" | "rb" | "yaml" | "yml" | "toml") => {
            LangMode::HashSingleQuote
        }
        Some(
            "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "go" | "java" | "kt" | "kts"
            | "swift" | "cs" | "zig",
        ) => LangMode::CStyleCharOnly,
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
            if bytes[i..].starts_with(b"```") {
                i += 3;
                while i < len && !bytes[i..].starts_with(b"```") {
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
        LangMode::CStyleSingleQuote | LangMode::HashSingleQuote | LangMode::CStyleCharOnly
    );

    while i < len {
        // 1. Python triple-quoted string literals (including optional r/u/f/b prefix):
        //    """...""", '''...''', r"""...""", r'''...''', f"""...""", etc.
        //    Must run before Rust raw strings so `r"""..."""` is not parsed as `r""` + `"..."`.
        if matches!(mode, LangMode::HashSingleQuote | LangMode::Auto) {
            if let Some((quote_pos, delim)) = match_python_triple_quote_start(bytes, i) {
                i = quote_pos + 3;
                while i < len {
                    if bytes[i] == b'\\' {
                        i += 1;
                        if i < len {
                            i += utf8_char_width_at(text, i);
                        }
                        continue;
                    }
                    if bytes[i..].starts_with(delim) {
                        i += 3;
                        break;
                    }
                    i += utf8_char_width_at(text, i);
                }
                continue;
            }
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
        if mode == LangMode::CStyleCharOnly {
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

        // 3. Backtick template/inline literals `...`
        if bytes[i] == b'`' && mode != LangMode::Rust {
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && mode != LangMode::Sql {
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
                LangMode::Rust | LangMode::CStyleCharOnly => {
                    match_rust_char_literal_end(text, i)
                }
                LangMode::CStyleSingleQuote | LangMode::HashSingleQuote => {
                    match_simple_single_quoted_string_end(text, i)
                }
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
            && !matches!(mode, LangMode::HashSingleQuote | LangMode::Sql)
        {
            push_line_comment(&mut segments, text, &mut i, 2);
            continue;
        }
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') && mode != LangMode::HashSingleQuote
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
        if bytes[i] == b'/' && mode == LangMode::CStyleSingleQuote {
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
        if bytes[i] == b'#' && matches!(mode, LangMode::HashSingleQuote | LangMode::Auto) {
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
    if matches!(
        prev,
        b'(' | b'[' | b'{' | b',' | b';' | b':' | b'=' | b'?' | b'!' | b'&' | b'|' | b'^' | b'~'
            | b'+' | b'-' | b'*' | b'%' | b'<' | b'>' | b'/'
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

/// Matches a normalized forward-slash relative path against a behavior `applies_to` pattern.
/// Supports exact paths, directory prefixes (`dir/`), recursive globs (`dir/**`, `**/*.rs`,
/// `src/**/*.rs`), single-segment `*` wildcards, and basename suffix globs (`*.rs`).
pub fn path_matches_pattern(rel_path: &str, pattern: &str) -> bool {
    let norm_path = rel_path.replace('\\', "/");
    let norm_path = norm_path.trim_start_matches("./");
    let norm_pat = pattern.replace('\\', "/");
    let norm_pat = norm_pat.trim_start_matches("./");

    if norm_path.is_empty() || norm_pat.is_empty() || norm_pat.contains("..") {
        return false;
    }
    if norm_path == norm_pat {
        return true;
    }
    if let Some(prefix) = norm_pat.strip_suffix('/') {
        return norm_path == prefix || norm_path.starts_with(&format!("{prefix}/"));
    }
    if let Some(suffix) = norm_pat.strip_prefix("*.") {
        return !suffix.contains('/') && norm_path.ends_with(&format!(".{suffix}"));
    }

    let path_segs: Vec<&str> = norm_path.split('/').filter(|s| !s.is_empty()).collect();
    let pat_segs: Vec<&str> = norm_pat.split('/').filter(|s| !s.is_empty()).collect();
    if path_segs.is_empty() || pat_segs.is_empty() {
        return false;
    }
    glob_segments_match(&path_segs, &pat_segs)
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
                if wildcard_segment_match(&joined, &expanded)
                    && glob_segments_match(&path_segs[split_end..], &pat_segs[1..])
                {
                    return true;
                }
            }
            false
        }
        (Some(pat), Some(seg)) => {
            wildcard_segment_match(seg, pat) && glob_segments_match(&path_segs[1..], &pat_segs[1..])
        }
        _ => false,
    }
}

fn wildcard_segment_match(seg: &str, pat: &str) -> bool {
    let p: Vec<u8> = pat.bytes().collect();
    let s: Vec<u8> = seg.bytes().collect();
    let (mut pi, mut si) = (0usize, 0usize);
    let (mut star_p, mut match_s) = (None::<usize>, 0usize);

    while si < s.len() {
        if pi < p.len() && p[pi] == s[si] {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_p = Some(pi);
            match_s = si;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            match_s += 1;
            si = match_s;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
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
}
