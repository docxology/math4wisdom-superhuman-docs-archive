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

`npm run validate` checks the required page and table files, unique page and table IDs, page parents, media digests, and each listed file digest. The current validator does not separately compare recorded byte counts or enumerate extra unlisted files. It reports failed checks without repairing the snapshot.
