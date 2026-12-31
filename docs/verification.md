# Verification — math4wisdom-superhuman-docs-archive

Run these checks from a clean checkout:

```bash
npm test
python3 -m pytest -q tests/test_repository_standard.py
```

| Surface | Verified by |
| --- | --- |
| Tests | `npm test` |
| License metadata | `python3 -m pytest -q tests/test_repository_standard.py` checks that the license files and machine-readable metadata all declare MIT |
| Manuscript sources | files listed in `docs/manuscript/config.yaml` exist, are non-empty, and contain no unresolved placeholders |
| Documentation | `docs/` pages and local links resolve |
| Versioning | check that `2026.12.29` is consistent across metadata files |

## Expected results

Tests pass and the repository satisfies the required checks of
`docs/repository-standard.md`. Record exact command output when changing
results, figures, or manuscript claims.
