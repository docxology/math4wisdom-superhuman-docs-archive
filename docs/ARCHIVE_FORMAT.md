# Archive format

Each directory below `archive/snapshots/` is an immutable UTC capture. `archive/.staging/` is transient and ignored by Git.

```text
snapshot/
  manifest.json
  raw/
    tool-catalog.json
    mcp-00001-*.json
  pages/
    <title>-<page-id>.json
    <title>-<page-id>.md
  tables/
    <name>-<table-id>/
      schema.json
      rows.json
      rows.csv
  assets/
    <sha256>.<extension>
```

`raw/` is the source of truth: it holds the complete tool catalog and every MCP request/response boundary, excluding credentials. Page Markdown, table CSV, the inventory, and the asset index are projections generated from these responses.

`manifest.json` has schema version `1` and contains:

- source URL, internal document ID, capture timestamp, and official MCP endpoint;
- the discovered tool names used for the capture;
- page hierarchy, table inventories, media records, skipped media records, and aggregate counts;
- a SHA-256 digest and byte size for every archive file written before the manifest.

Media file names are SHA-256 hashes. Multiple document references to identical bytes use one file and retain their source URLs in the raw MCP transcript. Image magic bytes are checked when the content type makes a conflicting claim.

Asset downloads are HTTPS-only and are refused before any request when the host is loopback, private, link-local, or otherwise non-public, checked for literal addresses and after DNS resolution, including IPv6 forms that embed a non-public IPv4 address. Each unique source URL is fetched at most once per run, redirects are refused, a stalled download is aborted after `MATH4WISDOM_ASSET_TIMEOUT_MS` (default 30000 ms), and the 100 MiB limit is enforced while the response streams and for inline `data:` media before it is written. Candidates refused by this boundary are recorded with their reason in `inventory.skippedAssets` instead of being silently dropped.

Paths are relative to the snapshot directory. The writer uses `/` in the inventory and native separators in `files`. Validation treats `/` and `\` as separators on every platform. It rejects empty or rooted paths, drive prefixes, `..` components, trailing separators and paths that normalize to `.`. Validation collapses repeated separators and `.` components before matching and reading files. Only one of `pages/p.md`, `./pages/p.md` and `pages\p.md` may appear in `files`.

`npm run validate` requires a unique checksum entry for each page's Markdown and JSON, each table's schema and both row files, and each media file. It rejects duplicate index paths, checks page and table IDs and page parents, compares media digests with the index, and verifies every indexed file against its bytes, including raw transcripts. It does not separately compare recorded byte counts or enumerate extra unlisted files. Failed checks leave the snapshot unchanged.
