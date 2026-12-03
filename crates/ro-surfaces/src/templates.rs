//! Crate-local surface templates packaged inside `crates/ro-surfaces/templates/`.

use std::str::FromStr;

use crate::error::SurfaceError;

/// Closed set of managed agent surface roots (`CON-06`, `[GLOBAL-BOOTSTRAP]`).
pub const MANAGED_SURFACE_ROOTS: &[&str] = &[
    ".agents/",
    ".claude/",
    ".codex/",
    ".pi/",
    ".grok/",
    ".github/prompts/",
    ".github/agents/",
    ".github/copilot-instructions.md",
];

/// Closed set of supported agent surface targets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SurfaceTarget {
    Agents,
    Claude,
    Codex,
    Pi,
    Grok,
    Github,
}

impl SurfaceTarget {
    pub const ALL: &'static [Self] = &[
        Self::Agents,
        Self::Claude,
        Self::Codex,
        Self::Pi,
        Self::Grok,
        Self::Github,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Agents => "agents",
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Pi => "pi",
            Self::Grok => "grok",
            Self::Github => "github",
        }
    }
}

impl FromStr for SurfaceTarget {
    type Err = SurfaceError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "agents" => Ok(Self::Agents),
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            "pi" => Ok(Self::Pi),
            "grok" => Ok(Self::Grok),
            "github" => Ok(Self::Github),
            other => Err(SurfaceError::UnknownSurfaceTarget {
                target: other.to_string(),
            }),
        }
    }
}

/// A single crate-local template mapped to a managed repository-relative surface path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SurfaceTemplate {
    pub id: String,
    pub target: SurfaceTarget,
    pub rel_path: String,
    pub template_rel_path: String,
    pub content: String,
}

const TPL_SKILL_RO: &str = include_str!("../templates/skills/ro/SKILL.md");
const TPL_SKILL_RO_RUN: &str = include_str!("../templates/skills/ro-run/SKILL.md");
const TPL_SKILL_RO_GOAL: &str = include_str!("../templates/skills/ro-goal/SKILL.md");
const TPL_SKILL_RO_PLAN: &str = include_str!("../templates/skills/ro-plan/SKILL.md");
const TPL_CMD_RO: &str = include_str!("../templates/commands/ro.md");
const TPL_GITHUB_COPILOT: &str = include_str!("../templates/github/copilot-instructions.md");

fn make_template(
    id: &str,
    target: SurfaceTarget,
    rel_path: &str,
    template_rel_path: &str,
    content: &str,
) -> SurfaceTemplate {
    SurfaceTemplate {
        id: id.to_string(),
        target,
        rel_path: rel_path.to_string(),
        template_rel_path: template_rel_path.to_string(),
        content: content.replace("\r\n", "\n"),
    }
}

/// Returns the deterministic catalog of built-in `ro-core` surface templates packaged inside
/// `crates/ro-surfaces/templates/`.
pub fn builtin_templates() -> Vec<SurfaceTemplate> {
    vec![
        make_template(
            "agents.skill.ro",
            SurfaceTarget::Agents,
            ".agents/skills/ro/SKILL.md",
            "templates/skills/ro/SKILL.md",
            TPL_SKILL_RO,
        ),
        make_template(
            "agents.skill.ro-run",
            SurfaceTarget::Agents,
            ".agents/skills/ro-run/SKILL.md",
            "templates/skills/ro-run/SKILL.md",
            TPL_SKILL_RO_RUN,
        ),
        make_template(
            "agents.skill.ro-goal",
            SurfaceTarget::Agents,
            ".agents/skills/ro-goal/SKILL.md",
            "templates/skills/ro-goal/SKILL.md",
            TPL_SKILL_RO_GOAL,
        ),
        make_template(
            "agents.skill.ro-plan",
            SurfaceTarget::Agents,
            ".agents/skills/ro-plan/SKILL.md",
            "templates/skills/ro-plan/SKILL.md",
            TPL_SKILL_RO_PLAN,
        ),
        make_template(
            "claude.skill.ro",
            SurfaceTarget::Claude,
            ".claude/skills/ro/SKILL.md",
            "templates/skills/ro/SKILL.md",
            TPL_SKILL_RO,
        ),
        make_template(
            "claude.command.ro",
            SurfaceTarget::Claude,
            ".claude/commands/ro.md",
            "templates/commands/ro.md",
            TPL_CMD_RO,
        ),
        make_template(
            "codex.skill.ro",
            SurfaceTarget::Codex,
            ".codex/skills/ro/SKILL.md",
            "templates/skills/ro/SKILL.md",
            TPL_SKILL_RO,
        ),
        make_template(
            "pi.skill.ro",
            SurfaceTarget::Pi,
            ".pi/skills/ro/SKILL.md",
            "templates/skills/ro/SKILL.md",
            TPL_SKILL_RO,
        ),
        make_template(
            "grok.skill.ro",
            SurfaceTarget::Grok,
            ".grok/skills/ro/SKILL.md",
            "templates/skills/ro/SKILL.md",
            TPL_SKILL_RO,
        ),
        make_template(
            "github.prompt.ro",
            SurfaceTarget::Github,
            ".github/prompts/ro.prompt.md",
            "templates/commands/ro.md",
            TPL_CMD_RO,
        ),
        make_template(
            "github.copilot-instructions",
            SurfaceTarget::Github,
            ".github/copilot-instructions.md",
            "templates/github/copilot-instructions.md",
            TPL_GITHUB_COPILOT,
        ),
    ]
}

/// Returns built-in templates filtered to the requested targets, preserving deterministic order.
pub fn templates_for_targets(targets: &[SurfaceTarget]) -> Vec<SurfaceTemplate> {
    builtin_templates()
        .into_iter()
        .filter(|tpl| targets.contains(&tpl.target))
        .collect()
}
