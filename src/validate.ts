import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";

import { isObject, sha256 } from "./json.js";

function archiveKey(path: string): string {
  // The writer indexes native paths but uses forward slashes in the inventory.
  const portable = path.replaceAll("\\", "/");
  const key = posix.normalize(portable);
  if (key === "." || key.startsWith("/") || key.endsWith("/") ||
      portable.split("/").some((part) => part === ".." || /^[a-z]:/i.test(part))) {
    throw new Error(`Invalid archive path: ${path}`);
  }
  return key;
}

export async function validateSnapshot(root: string): Promise<void> {
  const raw = await readFile(join(root, "manifest.json"), "utf8");
  const manifest: unknown = JSON.parse(raw);
  if (!isObject(manifest) || manifest.schemaVersion !== 1 || !isObject(manifest.inventory) || !Array.isArray(manifest.files)) throw new Error("Invalid archive manifest.");
  const inventory = manifest.inventory;
  if (!Array.isArray(inventory.pages) || !Array.isArray(inventory.tables) || !Array.isArray(inventory.assets)) throw new Error("Archive manifest is missing inventory arrays.");
  const checksums = new Map<string, string>();
  for (const file of manifest.files) {
    if (!isObject(file) || typeof file.path !== "string" || typeof file.sha256 !== "string") throw new Error("Invalid file checksum entry.");
    const path = archiveKey(file.path);
    if (checksums.has(path)) throw new Error(`Duplicate checksum entry for ${path}.`);
    checksums.set(path, file.sha256);
  }
  function requireChecksum(path: string): string {
    const digest = checksums.get(archiveKey(path));
    if (digest === undefined) throw new Error(`Missing checksum entry for ${path}.`);
    return digest;
  }

  const pageIds = new Set<string>();
  for (const page of inventory.pages) {
    if (!isObject(page) || typeof page.id !== "string" || typeof page.markdown !== "string" || typeof page.raw !== "string") throw new Error("Invalid page inventory entry.");
    if (pageIds.has(page.id)) throw new Error(`Duplicate manifest page ID ${page.id}.`);
    pageIds.add(page.id);
    if (typeof page.parentId === "string" && !pageIds.has(page.parentId)) {
      // Parent order is not part of the archive contract; check after all IDs are known.
    }
    requireChecksum(page.markdown);
    requireChecksum(page.raw);
  }
  for (const page of inventory.pages) if (isObject(page) && typeof page.parentId === "string" && !pageIds.has(page.parentId)) throw new Error(`Manifest refers to absent parent ${page.parentId}.`);
  const tableIds = new Set<string>();
  for (const table of inventory.tables) {
    if (!isObject(table) || typeof table.id !== "string" || typeof table.directory !== "string") throw new Error("Invalid table inventory entry.");
    if (tableIds.has(table.id)) throw new Error(`Duplicate manifest table ID ${table.id}.`);
    tableIds.add(table.id);
    const directory = archiveKey(table.directory);
    for (const name of ["schema.json", "rows.json", "rows.csv"]) requireChecksum(`${directory}/${name}`);
  }
  for (const asset of inventory.assets) {
    if (!isObject(asset) || typeof asset.path !== "string" || typeof asset.sha256 !== "string") throw new Error("Invalid media inventory entry.");
    if (requireChecksum(asset.path) !== asset.sha256) throw new Error(`Checksum mismatch for ${asset.path}.`);
  }
  for (const [path, digest] of checksums) {
    const bytes = await readFile(join(root, path));
    if (sha256(bytes) !== digest) throw new Error(`Checksum mismatch for ${path}.`);
  }
}
