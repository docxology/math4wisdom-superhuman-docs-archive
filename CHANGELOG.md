# Changelog

All notable changes to `math4wisdom-superhuman-docs-archive` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Calendar Versioning](https://calver.org/).

## [Unreleased]

### Fixed

- Reject stale manuscript renders when the configuration or bibliography changes.
- Report malformed render manifests and missing source or output digest maps.

- Snapshot validation rejects missing inventory checksums and duplicate file index entries.
- The rendered-image command runs from directories with spaces and through symlinks.
- CodeMeta and citation metadata declare the MIT license recorded in `LICENSE`.

## [2026.12.29] (planned)

### Changed

- Use calendar versions in the form `YYYY.MM.DD`, with an optional same-day revision. Earlier release identifiers remain unchanged.

## [0.1.0] - 2026-12-26

### Added

- Docxology public-repository standard surfaces: `docs/`, `docs/manuscript/`,
  `docs/api/`, `docs/guides/`, verification notes, citation metadata, tests/CI
  baseline, and version alignment.
