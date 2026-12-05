//! Three-level markdown plan parser, `gdd 32.1.3` `planApprovalDigest`-exact `v1` SHA-256
//! digest computation, `withoutWorkRowOwners`, slice contract / `Constraint:` extraction,
//! and header callout rewriting.
// governs: B-6da78d5f

use std::collections::{BTreeMap, BTreeSet};

use sha2::{Digest, Sha256};

use crate::error::StoreError;
use crate::unicode_nfc::nfc_lf;

pub const PLACEHOLDER_PREFIX: &str = "_Not drafted yet";

pub const WORK_CAPABILITIES: [&str; 9] = [
    "architecture",
    "clarify",
    "deliver",
    "design",
    "document",
    "implement",
    "operate",
    "plan",
    "verify",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanSections {
    pub concept: String,
    pub workflows: String,
    pub specifications: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPlan {
    pub title: String,
    pub status: Option<String>,
    pub idea_id: Option<String>,
    pub disposition: Option<String>,
    pub resolves: Vec<String>,
    pub preserves: Vec<String>,
    pub retires: Vec<String>,
    pub approved_by: Option<String>,
    pub approved: Option<String>,
    pub sections: PlanSections,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSliceContract {
    pub slice: u32,
    pub label: String,
    pub outcome: Option<String>,
    pub constraints: Vec<String>,
    pub criteria: Vec<String>,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSingleContract {
    pub outcome: Option<String>,
    pub constraints: Vec<String>,
    pub criteria: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedAcceptance {
    pub present: bool,
    pub is_stub: bool,
    pub slices: BTreeMap<u32, ParsedSliceContract>,
    pub single: Option<ParsedSingleContract>,
    pub problems: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedWorkRow {
    pub title: String,
    pub capability: String,
    pub paths: Vec<String>,
    pub slice: Option<u32>,
    pub goal_id: Option<String>,
    pub work_id: Option<String>,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedWorkList {
    pub present: bool,
    pub is_stub: bool,
    pub items: Vec<ParsedWorkRow>,
    pub problems: Vec<String>,
}

#[derive(Debug, Clone)]
struct Heading {
    index: usize,
    after: usize,
    level: usize,
    title: String,
}

/// Splits input text on `/\r?\n/`, matching JavaScript `String(text).split(/\r?\n/)` exactly.
fn split_crlf_lines(text: &str) -> Vec<&str> {
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect()
}

/// Strips inline HTML comments `<!-- ... -->` from a single line, updating multiline comment state.
fn strip_comments_line(line: &str, in_comment: &mut bool) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    loop {
        if *in_comment {
            if let Some(end) = rest.find("-->") {
                rest = &rest[end + 3..];
                *in_comment = false;
            } else {
                break;
            }
        } else if let Some(start) = rest.find("<!--") {
            out.push_str(&rest[..start]);
            rest = &rest[start + 4..];
            if let Some(end) = rest.find("-->") {
                rest = &rest[end + 3..];
            } else {
                *in_comment = true;
                break;
            }
        } else {
            out.push_str(rest);
            break;
        }
    }
    out
}

/// Detects a fenced code block opener (` ``` ` or `~~~`, 3+ chars, up to 3 leading spaces).
fn fence_opener(line: &str) -> Option<(char, usize)> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && i < 3 && bytes[i] == b' ' {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    let ch = bytes[i] as char;
    if ch != '`' && ch != '~' {
        return None;
    }
    let mut len = 0;
    while i + len < bytes.len() && bytes[i + len] as char == ch {
        len += 1;
    }
    if len < 3 {
        return None;
    }
    // Backtick fence info string cannot contain backticks.
    if ch == '`' && line[i + len..].contains('`') {
        return None;
    }
    Some((ch, len))
}

fn is_fence_closer(line: &str, fence_char: char, fence_len: usize) -> bool {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && i < 3 && bytes[i] == b' ' {
        i += 1;
    }
    let mut len = 0;
    while i + len < bytes.len() && bytes[i + len] as char == fence_char {
        len += 1;
    }
    len >= fence_len && line[i + len..].trim().is_empty()
}

fn parse_atx_heading(line: &str) -> Option<(usize, String)> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && i < 3 && bytes[i] == b' ' {
        i += 1;
    }
    let mut level = 0;
    while i + level < bytes.len() && bytes[i + level] == b'#' {
        level += 1;
    }
    if level == 0 || level > 6 {
        return None;
    }
    let after = &line[i + level..];
    if !after.is_empty() && !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    let mut title = after.trim();
    // Strip optional closing `#` run preceded by whitespace.
    let trimmed_hashes = title.trim_end_matches('#');
    if trimmed_hashes.len() < title.len()
        && (trimmed_hashes.is_empty()
            || trimmed_hashes.ends_with(' ')
            || trimmed_hashes.ends_with('\t'))
    {
        title = trimmed_hashes.trim_end();
    }
    Some((level, title.to_string()))
}

fn scan_headings(lines: &[&str]) -> Vec<Heading> {
    let mut headings = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut in_comment = false;

    for (idx, line) in lines.iter().enumerate() {
        if let Some((fc, fl)) = fence {
            if is_fence_closer(line, fc, fl) {
                fence = None;
            }
            continue;
        }
        if !in_comment {
            if let Some(open) = fence_opener(line) {
                fence = Some(open);
                continue;
            }
        }
        let visible = strip_comments_line(line, &mut in_comment);
        if visible.trim().is_empty() {
            continue;
        }
        if let Some((level, title)) = parse_atx_heading(&visible) {
            headings.push(Heading {
                index: idx,
                after: idx,
                level,
                title,
            });
        }
    }
    headings
}

fn normalize_subsection_title(title: &str) -> String {
    let stripped: String = title
        .chars()
        .filter(|c| !matches!(c, '*' | '_' | '`' | '~'))
        .collect();
    stripped
        .trim_end_matches(|c: char| c.is_whitespace() || c == ':' || c == '.')
        .trim()
        .to_lowercase()
}

fn split_callout_ids(raw: Option<&str>) -> Vec<String> {
    let Some(val) = raw else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    for token in val.split(|c: char| c == ',' || c.is_whitespace()) {
        let cleaned = token.trim().trim_matches('`').trim();
        if cleaned.is_empty()
            || cleaned == "—"
            || cleaned == "--"
            || cleaned == "-"
            || cleaned.eq_ignore_ascii_case("none")
            || cleaned.eq_ignore_ascii_case("(none)")
        {
            continue;
        }
        if seen.insert(cleaned.to_string()) {
            out.push(cleaned.to_string());
        }
    }
    out
}

fn parse_header_callouts(lines: &[&str], end: usize) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let mut fence: Option<(char, usize)> = None;
    let mut in_comment = false;
    for line in &lines[..end.min(lines.len())] {
        if let Some((fc, fl)) = fence {
            if is_fence_closer(line, fc, fl) {
                fence = None;
            }
            continue;
        }
        if !in_comment {
            if let Some(open) = fence_opener(line) {
                fence = Some(open);
                continue;
            }
        }
        let visible = strip_comments_line(line, &mut in_comment);
        let trimmed = visible.trim_start_matches([' ', '\t']);
        let Some(after_gt) = trimmed.strip_prefix('>') else {
            continue;
        };
        let after_gt = after_gt.trim_start();
        let Some((key_raw, val_raw)) = after_gt.split_once(':') else {
            continue;
        };
        let key = key_raw.trim().to_lowercase();
        if key.is_empty()
            || !key
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == ' ' || c == '-')
        {
            continue;
        }
        map.entry(key).or_insert_with(|| val_raw.trim().to_string());
    }
    map
}

/// Parses a three-level markdown plan document using `gdd 32.1.3`'s `parsePlan` grammar.
pub fn parse_plan_markdown(text: &str) -> Result<ParsedPlan, StoreError> {
    let lines = split_crlf_lines(text);
    let title_idx = lines
        .iter()
        .position(|line| line.starts_with("Plan: "))
        .ok_or_else(|| StoreError::SchemaViolation {
            detail: "a plan document must open with `Plan: <name>` underlined by `=`".to_string(),
        })?;
    let underline = lines.get(title_idx + 1).copied().unwrap_or("");
    if underline.is_empty() || !underline.bytes().all(|b| b == b'=') {
        return Err(StoreError::SchemaViolation {
            detail: "a plan document must open with `Plan: <name>` underlined by `=`".to_string(),
        });
    }
    let title = lines[title_idx]["Plan: ".len()..].trim().to_string();

    let all_headings = scan_headings(&lines);
    let level2: Vec<&Heading> = all_headings.iter().filter(|h| h.level == 2).collect();
    let header_end = level2.first().map(|h| h.index).unwrap_or(lines.len());
    let meta = parse_header_callouts(&lines, header_end);

    let resolves = split_callout_ids(meta.get("resolves").map(String::as_str));
    let defect_rooted = !resolves.is_empty();

    let extract_section = |title_name: &str, alias_name: &str| -> String {
        let wanted = if defect_rooted { alias_name } else { title_name };
        let Some(pos) = level2.iter().position(|h| h.title == wanted) else {
            return String::new();
        };
        let start = level2[pos].after + 1;
        let end = level2.get(pos + 1).map(|h| h.index).unwrap_or(lines.len());
        if start >= end {
            return String::new();
        }
        lines[start..end].join("\n").trim().to_string()
    };

    let sections = PlanSections {
        concept: extract_section("Concept", "Diagnosis"),
        workflows: extract_section("Workflows", "Fix"),
        specifications: extract_section("Specifications", "Verification"),
    };

    Ok(ParsedPlan {
        title,
        status: meta.get("status").cloned(),
        idea_id: meta.get("idea").cloned().filter(|v| !v.is_empty()),
        disposition: meta.get("disposition").cloned().filter(|v| !v.is_empty()),
        resolves,
        preserves: split_callout_ids(meta.get("preserves").map(String::as_str)),
        retires: split_callout_ids(meta.get("retires").map(String::as_str)),
        approved_by: meta.get("approved-by").cloned().filter(|v| !v.is_empty()),
        approved: meta.get("approved").cloned().filter(|v| !v.is_empty()),
        sections,
    })
}

/// Finds all `\s+(?:—|--)\s+` separator byte ranges `(start, end)` inside `s`.
fn find_dash_separators(s: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ws_start = i;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i == ws_start {
            // Advance one UTF-8 char.
            let ch = s[i..].chars().next().unwrap();
            i += ch.len_utf8();
            continue;
        }
        // Check for `—` (UTF-8: E2 80 94) or `--`.
        let dash_end = if s[i..].starts_with('—') {
            Some(i + '—'.len_utf8())
        } else if s[i..].starts_with("--") {
            Some(i + 2)
        } else {
            None
        };
        if let Some(de) = dash_end {
            let mut j = de;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j > de {
                out.push((ws_start, j));
                i = j;
                continue;
            }
        }
    }
    out
}

fn split_dash_segments(s: &str) -> Vec<&str> {
    let seps = find_dash_separators(s);
    let mut out = Vec::with_capacity(seps.len() + 1);
    let mut start = 0;
    for (sep_start, sep_end) in seps {
        out.push(s[start..sep_start].trim());
        start = sep_end;
    }
    out.push(s[start..].trim());
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum WorkRowOwner {
    Slice(u32),
    Minted { goal_id: String, work_id: String },
}

fn parse_work_row_owner(segment: &str) -> Option<WorkRowOwner> {
    let trimmed = segment.trim();
    // `slice <N>` case-insensitive
    if trimmed.len() > 6 && trimmed[..5].eq_ignore_ascii_case("slice") {
        let rest = &trimmed[5..];
        if rest.starts_with(char::is_whitespace) {
            let num_str = rest.trim();
            if !num_str.is_empty() && num_str.bytes().all(|b| b.is_ascii_digit()) {
                if let Ok(n) = num_str.parse::<u32>() {
                    return Some(WorkRowOwner::Slice(n));
                }
            }
        }
    }
    // `GOAL-[A-Za-z0-9-]+/WORK-\d{4,}`
    if let Some((goal, work)) = trimmed.split_once('/') {
        if goal.starts_with("GOAL-")
            && goal.len() > 5
            && goal["GOAL-".len()..]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && work.starts_with("WORK-")
            && work.len() >= 9
            && work["WORK-".len()..].bytes().all(|b| b.is_ascii_digit())
        {
            return Some(WorkRowOwner::Minted {
                goal_id: goal.to_string(),
                work_id: work.to_string(),
            });
        }
    }
    None
}

/// Parses a single `### Work` row of the form `- **<title>** — <rest>`.
/// Returns `(title, rest_byte_offset)` on match.
fn match_work_row(line: &str) -> Option<(&str, usize)> {
    let trimmed_start = line.trim_start();
    let leading = line.len() - trimmed_start.len();
    let after_bullet = trimmed_start.strip_prefix("- **")?;
    let title_end = after_bullet.find("**")?;
    let title = &after_bullet[..title_end];
    if title.is_empty() {
        return None;
    }
    let after_bold_offset = leading + "- **".len() + title_end + 2;
    let tail = &line[after_bold_offset..];
    let seps = find_dash_separators(tail);
    let (sep_start, sep_end) = *seps.first()?;
    if sep_start != 0 {
        return None;
    }
    let rest_offset = after_bold_offset + sep_end;
    if line[rest_offset..].trim().is_empty() {
        return None;
    }
    Some((title, rest_offset))
}

/// Locates the first `### <heading>` subsection body line range `(start, end)` inside
/// a `specifications` section body (matching `openSpecificationSubsection`).
fn find_spec_subsection_range(spec_lines: &[&str], wanted_lower: &str) -> Option<(usize, usize)> {
    let headings = scan_headings(spec_lines);
    let pos = headings
        .iter()
        .position(|h| h.level == 3 && normalize_subsection_title(&h.title) == wanted_lower)?;
    let start = headings[pos].index + 1;
    let end = headings[pos + 1..]
        .iter()
        .find(|h| h.level <= 3)
        .map(|h| h.index)
        .unwrap_or(spec_lines.len());
    Some((start, end))
}

fn opens_with_placeholder(lines: &[&str]) -> bool {
    for line in lines {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        return t.starts_with(PLACEHOLDER_PREFIX);
    }
    false
}

/// Strips `— slice <N>` and `— GOAL-.../WORK-nnnn` owner segments and trailing blanks on recognized
/// `### Work` rows inside `specifications_body`, leaving every other line verbatim.
/// Matches `gdd 32.1.3`'s `withoutWorkRowOwners` byte-for-byte.
pub fn without_work_row_owners(specifications_body: &str) -> String {
    let lines = split_crlf_lines(specifications_body);
    let Some((sub_start, sub_end)) = find_spec_subsection_range(&lines, "work") else {
        return specifications_body.to_string();
    };
    if opens_with_placeholder(&lines[sub_start..sub_end]) {
        return specifications_body.to_string();
    }

    let mut owned_lines: Vec<String> = lines.iter().map(|s| (*s).to_string()).collect();
    let mut fence: Option<(char, usize)> = None;
    let mut in_comment = false;

    for idx in sub_start..sub_end {
        let raw = lines[idx];
        if let Some((fc, fl)) = fence {
            if is_fence_closer(raw, fc, fl) {
                fence = None;
            }
            continue;
        }
        if !in_comment {
            if let Some(open) = fence_opener(raw) {
                fence = Some(open);
                continue;
            }
        }
        let visible = strip_comments_line(raw, &mut in_comment);
        let Some((_title, rest_offset)) = match_work_row(&visible) else {
            continue;
        };
        let segments = split_dash_segments(&visible[rest_offset..]);
        let mut has_owner = false;
        let mut owner_count = 0usize;
        for seg in segments.iter().skip(1) {
            if let Some(owner) = parse_work_row_owner(seg) {
                owner_count += 1;
                if owner_count == 1 {
                    match owner {
                        WorkRowOwner::Slice(n) if n >= 1 => has_owner = true,
                        WorkRowOwner::Minted { .. } => has_owner = true,
                        WorkRowOwner::Slice(_) => {}
                    }
                }
            }
        }
        if has_owner {
            // Strip the last `\s+(?:—|--)\s+<owner>` segment from the visible line, then trim_end.
            let trimmed_vis = visible.trim_end();
            let seps = find_dash_separators(trimmed_vis);
            if let Some(&(sep_start, _)) = seps.last() {
                // Only strip if raw line has no comment hiding the cut; simple direct slice on raw
                // when no comment is present (or on visible text).
                if !raw.contains("<!--") {
                    owned_lines[idx] = raw[..sep_start].trim_end().to_string();
                } else {
                    owned_lines[idx] = visible[..sep_start].trim_end().to_string();
                }
            } else {
                owned_lines[idx] = raw.trim_end().to_string();
            }
        } else {
            owned_lines[idx] = raw.trim_end().to_string();
        }
    }

    owned_lines.join("\n")
}

/// Computes `gdd 32.1.3`'s exact `v1` `planApprovalDigest` (`sha256:<hex>`) over
/// `JSON.stringify([concept, workflows, specifications])` after `parsePlan` trimming,
/// `withoutWorkRowOwners` on `specifications` only, deterministic UAX #15 NFC, and CRLF->LF.
pub fn plan_approval_digest_v1(parsed: &ParsedPlan) -> String {
    let concept = nfc_lf(&parsed.sections.concept);
    let workflows = nfc_lf(&parsed.sections.workflows);
    let specifications = nfc_lf(&without_work_row_owners(&parsed.sections.specifications));
    let canonical = serde_json::to_string(&[concept, workflows, specifications])
        .expect("serializing 3 strings to JSON cannot fail");
    let hash = Sha256::digest(canonical.as_bytes());
    format!("sha256:{}", hex::encode(hash))
}

/// Convenience helper: parses plan markdown and computes its `v1` approval digest.
pub fn compute_plan_markdown_v1_digest(markdown: &str) -> Result<String, StoreError> {
    let parsed = parse_plan_markdown(markdown)?;
    Ok(plan_approval_digest_v1(&parsed))
}

fn collapse_ws(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parses `### Acceptance criteria` inside a plan's `specifications` section body.
pub fn parse_acceptance_contracts(specifications_body: &str) -> ParsedAcceptance {
    let lines = split_crlf_lines(specifications_body);
    let Some((sub_start, sub_end)) = find_spec_subsection_range(&lines, "acceptance criteria") else {
        return ParsedAcceptance {
            present: false,
            is_stub: false,
            slices: BTreeMap::new(),
            single: None,
            problems: Vec::new(),
        };
    };
    let body = &lines[sub_start..sub_end];
    if opens_with_placeholder(body) {
        return ParsedAcceptance {
            present: true,
            is_stub: true,
            slices: BTreeMap::new(),
            single: None,
            problems: Vec::new(),
        };
    }

    let mut slices: BTreeMap<u32, ParsedSliceContract> = BTreeMap::new();
    let mut current_slice: Option<u32> = None;
    let mut single_outcome: Option<String> = None;
    let mut single_constraints: Vec<String> = Vec::new();
    let mut single_criteria: Vec<String> = Vec::new();
    let mut in_criterion = false;
    let mut problems = Vec::new();

    for (offset, raw) in body.iter().enumerate() {
        let line_no = sub_start + offset + 1;
        if raw.trim().is_empty() {
            continue;
        }
        let trimmed_end = raw.trim_end();
        // Check `**Slice <N>: <Title>**`
        if let Some(inner) = trimmed_end
            .strip_prefix("**Slice ")
            .and_then(|s| s.strip_suffix("**"))
        {
            if let Some((num_part, label_part)) = inner.split_once(": ") {
                if !num_part.is_empty()
                    && num_part.bytes().all(|b| b.is_ascii_digit())
                    && !num_part.starts_with('0')
                {
                    if let Ok(n) = num_part.parse::<u32>() {
                        let label = collapse_ws(label_part);
                        if label.is_empty() {
                            problems.push(format!(
                                "line {line_no}: empty slice title in `{trimmed_end}`"
                            ));
                            current_slice = None;
                            in_criterion = false;
                            continue;
                        }
                        if slices.contains_key(&n) {
                            problems.push(format!(
                                "line {line_no}: duplicate slice heading for slice {n}"
                            ));
                            current_slice = None;
                            in_criterion = false;
                            continue;
                        }
                        slices.insert(
                            n,
                            ParsedSliceContract {
                                slice: n,
                                label,
                                outcome: None,
                                constraints: Vec::new(),
                                criteria: Vec::new(),
                                line: line_no,
                            },
                        );
                        current_slice = Some(n);
                        in_criterion = false;
                        continue;
                    }
                }
            }
        }

        // Check `Outcome: <text>`
        if let Some(rest) = raw.strip_prefix("Outcome: ") {
            in_criterion = false;
            let collapsed = collapse_ws(rest);
            if collapsed.is_empty() {
                problems.push(format!(
                    "line {line_no}: `Outcome: <text>` must not be empty"
                ));
                continue;
            }
            if let Some(sn) = current_slice {
                let entry = slices.get_mut(&sn).expect("slice exists");
                if entry.outcome.is_some() {
                    problems.push(format!("line {line_no}: duplicate `Outcome:` for slice {sn}"));
                } else {
                    entry.outcome = Some(collapsed);
                }
            } else if slices.is_empty() {
                if single_outcome.is_some() {
                    problems.push(format!("line {line_no}: duplicate `Outcome:` line"));
                } else {
                    single_outcome = Some(collapsed);
                }
            } else {
                problems.push(format!(
                    "line {line_no}: `Outcome:` appeared outside a slice heading"
                ));
            }
            continue;
        }

        // Check `Constraint: <fragment>`
        if let Some(rest) = raw.strip_prefix("Constraint: ") {
            in_criterion = false;
            let frag = rest.trim();
            if frag.is_empty() {
                problems.push(format!(
                    "line {line_no}: `Constraint: <fragment>` must not be empty"
                ));
                continue;
            }
            if let Some(sn) = current_slice {
                slices
                    .get_mut(&sn)
                    .expect("slice exists")
                    .constraints
                    .push(frag.to_string());
            } else if slices.is_empty() {
                single_constraints.push(frag.to_string());
            } else {
                problems.push(format!(
                    "line {line_no}: `Constraint:` appeared outside a slice heading"
                ));
            }
            continue;
        }

        // Check numbered criterion `<k>. <text>`
        if let Some(dot_idx) = raw.find(". ") {
            let prefix = &raw[..dot_idx];
            if !prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_digit()) {
                let text = collapse_ws(&raw[dot_idx + 2..]);
                if text.is_empty() {
                    problems.push(format!(
                        "line {line_no}: numbered criterion must not be empty"
                    ));
                    in_criterion = false;
                    continue;
                }
                if let Some(sn) = current_slice {
                    slices
                        .get_mut(&sn)
                        .expect("slice exists")
                        .criteria
                        .push(text);
                    in_criterion = true;
                } else if slices.is_empty() {
                    single_criteria.push(text);
                    in_criterion = true;
                } else {
                    problems.push(format!(
                        "line {line_no}: criterion appeared outside a slice heading"
                    ));
                }
                continue;
            }
        }

        // Indented continuation under an active criterion
        if in_criterion && (raw.starts_with(' ') || raw.starts_with('\t')) {
            let inner = raw.trim();
            let target = if let Some(sn) = current_slice {
                slices.get_mut(&sn).and_then(|e| e.criteria.last_mut())
            } else {
                single_criteria.last_mut()
            };
            if let Some(crit) = target {
                if let Some(bullet) = inner
                    .strip_prefix("- ")
                    .or_else(|| inner.strip_prefix("* "))
                {
                    crit.push_str("; ");
                    crit.push_str(&collapse_ws(bullet));
                } else {
                    crit.push(' ');
                    crit.push_str(&collapse_ws(inner));
                }
            }
            continue;
        }

        in_criterion = false;
        problems.push(format!(
            "line {line_no}: unrecognized line in ### Acceptance criteria: {:?}",
            raw.trim()
        ));
    }

    let single = if slices.is_empty()
        && (single_outcome.is_some()
            || !single_constraints.is_empty()
            || !single_criteria.is_empty())
    {
        Some(ParsedSingleContract {
            outcome: single_outcome,
            constraints: single_constraints,
            criteria: single_criteria,
        })
    } else {
        None
    };

    ParsedAcceptance {
        present: true,
        is_stub: false,
        slices,
        single,
        problems,
    }
}

/// Parses `### Work` rows inside a plan's `specifications` section body.
pub fn parse_work_list(specifications_body: &str) -> ParsedWorkList {
    let lines = split_crlf_lines(specifications_body);
    let Some((sub_start, sub_end)) = find_spec_subsection_range(&lines, "work") else {
        return ParsedWorkList {
            present: false,
            is_stub: false,
            items: Vec::new(),
            problems: Vec::new(),
        };
    };
    let body = &lines[sub_start..sub_end];
    if opens_with_placeholder(body) {
        return ParsedWorkList {
            present: true,
            is_stub: true,
            items: Vec::new(),
            problems: Vec::new(),
        };
    }

    let mut items = Vec::new();
    let mut problems = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut in_comment = false;

    for (offset, raw) in body.iter().enumerate() {
        let line_no = sub_start + offset + 1;
        if let Some((fc, fl)) = fence {
            if is_fence_closer(raw, fc, fl) {
                fence = None;
            }
            continue;
        }
        if !in_comment {
            if let Some(open) = fence_opener(raw) {
                fence = Some(open);
                continue;
            }
        }
        let visible = strip_comments_line(raw, &mut in_comment);
        if !visible.trim_start().starts_with("- **") {
            continue;
        }
        let Some((title, rest_offset)) = match_work_row(&visible) else {
            problems.push(format!(
                "line {line_no}: malformed ### Work row: {:?}",
                visible.trim()
            ));
            continue;
        };
        let segments = split_dash_segments(&visible[rest_offset..]);
        let capability = segments[0].to_string();
        if !WORK_CAPABILITIES.contains(&capability.as_str()) {
            problems.push(format!(
                "line {line_no}: unrecognized work capability {capability:?}"
            ));
        }
        let mut paths = Vec::new();
        let mut slice = None;
        let mut goal_id = None;
        let mut work_id = None;
        let mut path_segments = 0usize;
        let mut owner_segments = 0usize;

        for seg in segments.iter().skip(1) {
            if let Some(owner) = parse_work_row_owner(seg) {
                owner_segments += 1;
                if owner_segments > 1 {
                    problems.push(format!(
                        "line {line_no}: multiple slice/owner segments on one work row"
                    ));
                    continue;
                }
                match owner {
                    WorkRowOwner::Slice(n) => {
                        if n < 1 {
                            problems.push(format!(
                                "line {line_no}: slice number must be >= 1, got {n}"
                            ));
                        } else {
                            slice = Some(n);
                        }
                    }
                    WorkRowOwner::Minted {
                        goal_id: g,
                        work_id: w,
                    } => {
                        goal_id = Some(g);
                        work_id = Some(w);
                    }
                }
            } else {
                path_segments += 1;
                if path_segments > 1 || owner_segments > 0 {
                    problems.push(format!(
                        "line {line_no}: unexpected path segment {seg:?} after owner segment"
                    ));
                    continue;
                }
                for raw_path in seg.split(',') {
                    let cleaned = raw_path.trim().trim_matches('`').trim();
                    if !cleaned.is_empty() {
                        paths.push(cleaned.to_string());
                    }
                }
            }
        }

        items.push(ParsedWorkRow {
            title: title.trim().to_string(),
            capability,
            paths,
            slice,
            goal_id,
            work_id,
            line: line_no,
        });
    }

    ParsedWorkList {
        present: true,
        is_stub: false,
        items,
        problems,
    }
}

/// Inserts or updates a single `> Key: value` header callout line BEFORE the first `## ` heading,
/// leaving all three plan sections (`Concept`, `Workflows`, `Specifications`) byte-identical so
/// updating metadata callouts never changes the `v1` approval digest.
pub fn upsert_header_callout(text: &str, key: &str, value: &str) -> String {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let lines = split_crlf_lines(text);
    let headings = scan_headings(&lines);
    let header_end = headings
        .iter()
        .find(|h| h.level == 2)
        .map(|h| h.index)
        .unwrap_or(lines.len());
    let key_lower = key.trim().to_lowercase();
    let formatted = format!("> {}: {}", key.trim(), value.trim());

    let mut out: Vec<String> = lines.iter().map(|l| (*l).to_string()).collect();
    let mut last_callout_idx: Option<usize> = None;
    for (idx, line) in lines[..header_end].iter().enumerate() {
        let trimmed = line.trim_start_matches([' ', '\t']);
        if let Some(after_gt) = trimmed.strip_prefix('>') {
            if let Some((k, _)) = after_gt.trim_start().split_once(':') {
                let k_low = k.trim().to_lowercase();
                last_callout_idx = Some(idx);
                if k_low == key_lower {
                    out[idx] = formatted;
                    return out.join(eol);
                }
            }
        }
    }
    let insert_at = last_callout_idx
        .map(|i| i + 1)
        .unwrap_or_else(|| header_end.min(out.len()));
    out.insert(insert_at, formatted);
    out.join(eol)
}

/// Removes a `> Key: ...` header callout line before the first `## ` heading if present.
pub fn remove_header_callout(text: &str, key: &str) -> String {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let lines = split_crlf_lines(text);
    let headings = scan_headings(&lines);
    let header_end = headings
        .iter()
        .find(|h| h.level == 2)
        .map(|h| h.index)
        .unwrap_or(lines.len());
    let key_lower = key.trim().to_lowercase();

    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    for (idx, line) in lines.iter().enumerate() {
        if idx < header_end {
            let trimmed = line.trim_start_matches([' ', '\t']);
            if let Some(after_gt) = trimmed.strip_prefix('>') {
                if let Some((k, _)) = after_gt.trim_start().split_once(':') {
                    if k.trim().to_lowercase() == key_lower {
                        continue;
                    }
                }
            }
        }
        out.push((*line).to_string());
    }
    out.join(eol)
}

/// Generates a canonical three-level markdown plan scaffold (`Concept`/`Workflows`/`Specifications`
/// or `Diagnosis`/`Fix`/`Verification` when defect-rooted).
pub fn render_plan_scaffold(
    title: &str,
    idea_id: Option<&str>,
    resolves: &[String],
    summary: &str,
) -> String {
    let defect_rooted = !resolves.is_empty();
    let (h1, h2, h3) = if defect_rooted {
        ("Diagnosis", "Fix", "Verification")
    } else {
        ("Concept", "Workflows", "Specifications")
    };
    let mut lines = vec![
        format!("Plan: {title}"),
        "=".repeat(79),
        String::new(),
        "> Status: draft".to_string(),
    ];
    if let Some(idea) = idea_id {
        lines.push(format!("> Idea: {idea}"));
    }
    if !resolves.is_empty() {
        lines.push(format!("> Resolves: {}", resolves.join(", ")));
    }
    lines.push("> Preserves: —".to_string());
    lines.push("> Retires: —".to_string());
    lines.push(String::new());
    lines.push(format!("## {h1}"));
    lines.push(String::new());
    if summary.trim().is_empty() {
        lines.push(format!(
            "{PLACEHOLDER_PREFIX} — describe the broad goal and architecture."
        ));
    } else {
        lines.push(summary.trim().to_string());
    }
    lines.push(String::new());
    lines.push(format!("## {h2}"));
    lines.push(String::new());
    lines.push(format!(
        "{PLACEHOLDER_PREFIX} — describe user journeys, actors, approvals, and next actions."
    ));
    lines.push(String::new());
    lines.push(format!("## {h3}"));
    lines.push(String::new());
    lines.push("### Acceptance criteria".to_string());
    lines.push(String::new());
    lines.push(format!(
        "{PLACEHOLDER_PREFIX} — replace this placeholder with slice groups (`**Slice N: <Title>**`, `Outcome: ...`, optional `Constraint: ...`, numbered criteria)."
    ));
    lines.push(String::new());
    lines.push(format!("**Slice 1: {title}**"));
    lines.push("Outcome: _Specify confirmed outcome (O-*)_".to_string());
    lines.push("Constraint: _Optional linked idea constraint fragment_".to_string());
    lines.push("1. _Specify acceptance criterion_".to_string());
    lines.push(String::new());
    lines.push("### Work".to_string());
    lines.push(String::new());
    lines.push(format!(
        "{PLACEHOLDER_PREFIX} — replace this placeholder with bounded work rows (`- **<Title>** — <capability> — `<path>` — slice N`)."
    ));
    lines.push(String::new());
    lines.push(format!("- **Implement {title}** — implement — `src/**` — slice 1"));
    lines.push(String::new());
    lines.join("\n")
}
