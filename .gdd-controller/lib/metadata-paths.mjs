// Process designer: Rodney Willis

// governs: B-149ac50f, B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
const SLUG = "[A-Za-z0-9][A-Za-z0-9-]*";
// governs: B-149ac50f, B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
const STAMP = "[0-9]{8}T[0-9]{6,9}Z-[0-9a-f]{8}";

// governs: B-149ac50f, B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
const RECORD_SHAPES = [
  `\\.gdd/areas/AREA-${SLUG}\\.json`,
  "\\.gdd/behaviors/B-[0-9a-f]{8}\\.json",
  `\\.gdd/close-attempts/${STAMP}\\.json`,
  `\\.gdd/goals/GOAL-${SLUG}/(?:events\\.jsonl|goal\\.json|goal\\.md|graph\\.json|autonomy-report\\.md)`,
  `\\.gdd/ideas/IDEA-${SLUG}/(?:events\\.jsonl|idea\\.json|idea\\.md)`,
  "\\.gdd/outcomes/O-[0-9a-f]{8}\\.json",
  `\\.gdd/plans/${SLUG}\\.md`,
  `\\.gdd/releases/REL-${SLUG}\\.json`,
  "\\.gdd/sessions/SESSION-[0-9a-f]{24}/session\\.json",
  "\\.gdd/sessions/events\\.jsonl",
  `\\.gdd/test-runs/RUN-${STAMP}\\.json`,
  `\\.gdd/usage/(?:goal/GOAL-${SLUG}|plan/${SLUG}|overhead/overhead|unattributed/${SLUG})/[0-9a-f]{64}\\.json`,
].map((shape) => new RegExp(`^${shape}$`));

/** Whether `path` is an ordinary record in a recognized family and shape. */
// governs: B-149ac50f, B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
export function isMetadataPath(path) {
  return RECORD_SHAPES.some((shape) => shape.test(path));
}

/**
 * Whether `path` is a controller-owned catalog or journal record safe to exempt
 * in closed-profile `results: "node"` `--rerun-failed` retries and chain authentication.
 */
// governs: B-7cd683c7, B-a5f20cf6, B-fb64c266, B-8d4fc5be
export function isRerunExemptMetadataPath(path) {
  return isMetadataPath(path) || path === ".gdd/behaviors/verifications.jsonl";
}
