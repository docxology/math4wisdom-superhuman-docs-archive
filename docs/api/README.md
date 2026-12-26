# Archive interfaces

This guide maps the repository's commands, internal TypeScript modules, and
local file interfaces. The [reproduction guide](../REPRODUCING.md) owns live
connection setup, and the [validation guide](../VALIDATION.md) owns the
checks used before publishing a snapshot.

## Commands

| Command | Input and result |
| --- | --- |
| `npm run discover` | Reads the configured archive service's tool catalog and prints the catalog and selected read-only roles as JSON. |
| `npm run dry-run` | Resolves the read-only tool plan, returns zero captured pages, tables and assets, and removes its temporary staging directory. The archive service is still contacted. |
| `npm run archive` | Captures into staging, validates the result, and publishes a timestamped local snapshot. The returned JSON contains its path and the counts for pages, tables and assets. |
| `npm run validate` | Validates the last directory by sorted name under `archive/snapshots/`. The writer names snapshots by timestamp. Pass a snapshot path after `--` to select it explicitly. This command does not connect to the MCP service. |
| `npm run archive:rendered-images` | Takes a capture-input JSON and writes a separate rendered-image capture and its manifest. The [rendered coverage guide](../IMAGE_COVERAGE.md) explains what those records verify. |
| `npm run consolidate:images` | Consolidates one capture JSON or rewrites a schema-v2 inventory at the selected output and prints counts. With no paths, it reads and writes the tracked consolidated inventory. Use the [validation guide](../VALIDATION.md) to review a scratch result. |

The [CLI source](../../src/cli.ts) reports command errors on stderr and sets
exit status 1. The snapshot and image workflows have separate outputs.

## Internal modules and file handoffs

| Owner | Interface |
| --- | --- |
| [`src/mcp.ts`](../../src/mcp.ts) | `McpClient` is the archive adapter's interface for listing and calling tools and closing the connection. The CLI closes its client in a `finally` block. |
| [`src/tools.ts`](../../src/tools.ts) | `resolveToolPlan` takes a tool catalog and returns the tools selected by the archive's read-only roles. An unavailable or ambiguous role stops the run. |
| [`src/archive.ts`](../../src/archive.ts) | `archive` takes a working directory and client, with an optional clock and dry-run flag. It returns the snapshot path and page, table, and asset counts. `loadLatestSnapshot` finds the last sorted snapshot directory and fails when none exists. `validateExistingSnapshot` delegates to the local format verifier. |
| [`src/validate.ts`](../../src/validate.ts) | `validateSnapshot(root)` checks a snapshot directory against its required files, manifest, and recorded digests. The [archive format](../ARCHIVE_FORMAT.md) owns the file contract. |
| [`src/rendered-images.ts`](../../src/rendered-images.ts) | `archiveRenderedImages` accepts a working directory, capture-input path, and optional clock. It returns the capture folder, image count, and completion state. The [image inventory guide](../IMAGE_INVENTORY.md) owns the rendered-image record format. |
| [Manuscript staging](../../scripts/stage-manuscript-evidence.mjs) | Reads the retained public snapshot manifest and consolidated image inventory, validates their aggregates, and writes the CSV input used by the pinned Template build. See the [manuscript guide](../manuscript/README.md) for the reader artifacts. |

The [tests](../../test/archive.test.ts) exercise the writer through an
in-process fixture client. Use the [validation guide](../VALIDATION.md)
to match each check to the evidence it supplies.

- [Generated API index](index.md)
