# Working on the archive and verification manuscript

- Use the [manuscript README](README.md) to identify the canonical report and
  its pinned public evidence. Keep the structured snapshot counts distinct
  from rendered-image occurrences, unique assets, and failed page routes.
- Run the [evidence stager](../../scripts/stage-manuscript-evidence.mjs) in a
  clean worktree. It verifies the manifest and inventory digests and writes
  the aggregate CSV under `output/data/`. Preserve the archived records and
  keep manuscript examples at the aggregate level.
- Use the pinned Template render and validation steps in the README. Inspect
  the report's PDF and HTML and check the validation reports. The
  [validation guide](../VALIDATION.md) distinguishes aggregate staging,
  synthetic fixture tests, and full local snapshot verification.
