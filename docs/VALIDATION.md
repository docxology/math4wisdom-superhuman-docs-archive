# Validation and evidence

## Required gates

Run these from the repository root:

```sh
git diff --check
npm test
npm run validate
```

`npm test` builds TypeScript and runs deterministic tests for snapshot creation, read-only tool selection, checksum tamper detection, asset-download safety and limits, and rendered-image coverage refusal. `npm run validate` verifies the canonical snapshot structure and every listed file digest. For a candidate image-capture JSON, consolidate a local copy to a temporary destination and compare the outputs. The default consolidation command writes the tracked inventory path.

The synthetic suite supplies a fake MCP client and deterministic PNG bytes.
It exercises the same local writer and verifier used for full snapshots and
checks refusal after modifying a captured file or removing or duplicating
a checksum entry. It also invokes the built rendered-image command from a
path containing spaces and through a directory symlink. With a sparse checkout, use
the [manuscript receipt check](manuscript/README.md) to validate the retained
manifest and image inventory aggregates. Full file-by-file verification
requires the complete snapshot tree.

## Review checks

Before publishing a refresh, confirm:

1. the MCP catalog contains no write-like tool selected by the extractor;
2. the snapshot manifest names the intended document and official endpoint;
3. page, table, row, and failed-call counts are reviewed for unexpected drift;
4. `git diff --check`, tests, and snapshot validation pass;
5. no token-like value or `.env` file is staged;
6. only one canonical snapshot and one consolidated rendered-image inventory remain;
7. the remote branch equals the reviewed local commit.

Passing `npm test` shows that the writer and verifier behave as expected on
the synthetic fixtures. Passing `npm run validate` checks a selected local
snapshot's manifest structure, required files, and recorded file digests.
The sparse manuscript receipt checks the two retained inventories and their
aggregate counts. Source freshness, browser coverage, and binary
materialization require separate evidence.
