"""Repository-standard sanity tests for math4wisdom-superhuman-docs-archive."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def _top_level_scalar(text: str, key: str) -> str | None:
    for line in text.splitlines():
        if line.startswith(f"{key}:"):
            return line.split(":", 1)[1].strip().strip("\"'")
    return None


def test_required_docs_exist() -> None:
    for rel in (
        "docs/README.md",
        "docs/repository-standard.md",
        "docs/documentation-index.md",
        "docs/verification.md",
        "docs/manuscript/config.yaml",
        "docs/manuscript/references.bib",
        "docs/api/README.md",
    ):
        assert (ROOT / rel).is_file(), rel


def test_manuscript_sections_exist() -> None:
    text = (ROOT / "docs" / "manuscript" / "config.yaml").read_text(encoding="utf-8")
    assert "files:" in text


def test_license_files_are_mit() -> None:
    assert _read("LICENSE").startswith("MIT License\n")
    assert (ROOT / "LICENSES" / "MIT.txt").read_bytes() == (ROOT / "LICENSE").read_bytes()


def test_codemeta_license_agrees_with_license_file() -> None:
    codemeta = json.loads(_read("codemeta.json"))
    assert codemeta["license"] == "https://spdx.org/licenses/MIT"


def test_citation_license_agrees_with_license_file() -> None:
    assert _top_level_scalar(_read("CITATION.cff"), "license") == "MIT"


def test_package_and_reuse_license_metadata_agree_with_license_file() -> None:
    assert json.loads(_read("package.json"))["license"] == "MIT"
    assert 'SPDX-License-Identifier = "MIT"' in _read("REUSE.toml").splitlines()
