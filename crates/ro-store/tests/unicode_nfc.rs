// verifies: B-6da78d5f
use ro_store::plan_md::{parse_plan_markdown, plan_approval_digest_v1};
use ro_store::unicode_nfc::{nfc_lf, to_nfc};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct DigestFixtureFile {
    gdd_version: String,
    vectors: Vec<DigestVector>,
}

#[derive(Debug, Deserialize)]
struct DigestVector {
    name: String,
    markdown: String,
    sections: DigestSections,
    expected_v1_digest: String,
}

#[derive(Debug, Deserialize)]
struct DigestSections {
    concept: String,
    workflows: String,
    specifications: String,
}

#[test]
fn plan_approval_digest_matches_gdd_32_1_3_committed_vectors_exactly() {
    let raw = include_str!("fixtures/plan_digest_gdd_vectors.json");
    let fixture: DigestFixtureFile = serde_json::from_str(raw).expect("valid fixture json");
    assert_eq!(fixture.gdd_version, "32.1.3");
    assert!(fixture.vectors.len() >= 9);

    for v in &fixture.vectors {
        let parsed = parse_plan_markdown(&v.markdown)
            .unwrap_or_else(|e| panic!("vector {} failed to parse: {e}", v.name));
        assert_eq!(
            parsed.sections.concept, v.sections.concept,
            "vector {} concept mismatch",
            v.name
        );
        assert_eq!(
            parsed.sections.workflows, v.sections.workflows,
            "vector {} workflows mismatch",
            v.name
        );
        assert_eq!(
            parsed.sections.specifications, v.sections.specifications,
            "vector {} specifications mismatch",
            v.name
        );
        let digest = plan_approval_digest_v1(&parsed);
        assert_eq!(
            digest, v.expected_v1_digest,
            "vector {} v1 digest mismatch",
            v.name
        );
    }
}

#[test]
fn uax15_nfc_latin_greek_hangul_cjk_pairs() {
    assert_eq!(to_nfc("Cafe\u{0301}"), "Caf\u{00e9}");
    assert_eq!(to_nfc("re\u{0301}sume\u{0301}"), "r\u{00e9}sum\u{00e9}");
    assert_eq!(to_nfc("nai\u{0308}ve"), "na\u{00ef}ve");
    assert_eq!(to_nfc("A\u{030a}"), "\u{00c5}");
    assert_eq!(to_nfc("\u{212b}"), "\u{00c5}");
    // Canonical reordering: dot-below (220) before acute (230) -> a + dot-below composes to 1EA1, then + acute.
    assert_eq!(to_nfc("a\u{0301}\u{0323}"), "\u{1ea1}\u{0301}");
    assert_eq!(to_nfc("a\u{0323}\u{0301}"), "\u{1ea1}\u{0301}");
    // Greek smooth breathing + acute on Alpha; rough breathing + perispomeni on omega.
    assert_eq!(to_nfc("\u{0391}\u{0313}\u{0301}"), "\u{1f0c}");
    assert_eq!(to_nfc("\u{03c9}\u{0314}\u{0342}"), "\u{1f67}");
    // Hangul L+V+T jamo compose to syllables and round-trip.
    assert_eq!(
        to_nfc("\u{1112}\u{1161}\u{11ab}\u{1100}\u{1173}\u{11af}"),
        "\u{d55c}\u{ae00}"
    );
    assert_eq!(to_nfc("\u{d55c}\u{ae00}"), "\u{d55c}\u{ae00}");
    // CJK compatibility singleton.
    assert_eq!(to_nfc("\u{f900}"), "\u{8c48}");
}

#[test]
fn uax15_nfc_blocked_composition_and_exclusions() {
    // Blocked composition: A + double-acute (230) + acute (230) -> double-acute does not compose with A,
    // and acute is blocked by double-acute (ccc 230 >= 230), so A + acute MUST NOT compose.
    assert_eq!(to_nfc("A\u{030b}\u{0301}"), "A\u{030b}\u{0301}");
    assert_eq!(to_nfc("e\u{030b}\u{0301}"), "e\u{030b}\u{0301}");
    // Partial composition: A + dot-above composes to U+0226, followed by uncomposed acute.
    assert_eq!(to_nfc("A\u{0307}\u{0301}"), "\u{0226}\u{0301}");
    // Blocked Hangul: L + acute (230) + V -> non-starter blocks starter V from composing with L.
    assert_eq!(to_nfc("\u{1112}\u{0301}\u{1161}"), "\u{1112}\u{0301}\u{1161}");
    // Non-blocked reordering: o + grave (230) + horn (216) -> o + horn (1A1) + grave -> 1EDD.
    assert_eq!(to_nfc("o\u{0300}\u{031b}"), "\u{1edd}");
    // Script-specific composition exclusions stay decomposed.
    assert_eq!(to_nfc("\u{0958}"), "\u{0915}\u{093c}");
    assert_eq!(to_nfc("\u{0915}\u{093c}"), "\u{0915}\u{093c}");
    assert_eq!(to_nfc("\u{0f43}"), "\u{0f42}\u{0fb7}");
    assert_eq!(to_nfc("\u{fb1d}"), "\u{05d9}\u{05b4}");
    assert_eq!(to_nfc("\u{2adc}"), "\u{2add}\u{0338}");
    // Non-starter decomposition exclusion.
    assert_eq!(to_nfc("\u{0344}"), "\u{0308}\u{0301}");
    // Singletons.
    assert_eq!(to_nfc("\u{2126}"), "\u{03a9}");
    assert_eq!(to_nfc("\u{037e}"), ";");
}

#[test]
fn nfc_lf_folds_crlf_and_is_idempotent() {
    let raw = "Cafe\u{0301}\r\nA\u{030b}\u{0301}\r\n\u{0958}\r\n";
    let once = nfc_lf(raw);
    assert_eq!(once, "Caf\u{00e9}\nA\u{030b}\u{0301}\n\u{0915}\u{093c}\n");
    assert_eq!(nfc_lf(&once), once);
}

#[test]
fn without_work_row_owners_leaves_invalid_slice_zero_verbatim() {
    use ro_store::plan_md::without_work_row_owners;

    let spec = "### Work\n\n- **Valid slice** — implement — `src/a.rs` — slice 1\n- **Invalid slice zero** — implement — `src/b.rs` — slice 0\n";
    let stripped = without_work_row_owners(spec);
    assert!(
        stripped.contains("- **Valid slice** — implement — `src/a.rs`\n"),
        "valid slice 1 owner must be stripped: {stripped:?}"
    );
    assert!(
        stripped.contains("- **Invalid slice zero** — implement — `src/b.rs` — slice 0"),
        "invalid slice 0 must NOT be stripped (gdd 32.1.3 parity): {stripped:?}"
    );
}
