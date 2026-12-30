import { constants, existsSync, realpathSync } from "node:fs";
import { access, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { delimiter, dirname, extname, join, relative } from "node:path";

import { ARCHIVE_ROOT, DOCUMENT_URL, MAX_ASSET_BYTES } from "./constants.js";
import { downloadAsset, type DownloadOptions } from "./download.js";
import { sha256, stableJson } from "./json.js";

type CapturedImage = {
  pageId: string;
  pageTitle: string;
  sourceUrl?: string;
  sourceUrlRaw?: string;
  contentType?: string | null;
  name?: string;
  localPath?: string;
  alt?: string;
  width?: number | null;
  height?: number | null;
  naturalWidth?: number | null;
  naturalHeight?: number | null;
};

type CaptureInput = {
  baseSnapshot: string;
  coverage: { attemptedPageIds: string[]; completedPageIds: string[]; failedPageIds: string[] };
  assets: CapturedImage[];
};

type OutputAsset = {
  pageId: string;
  pageTitle: string;
  sourceUrl: string;
  name: string;
  contentType: string | null;
  occurrences: Array<{ pageId: string; pageTitle: string; alt: string; width: number | null; height: number | null; naturalWidth: number | null; naturalHeight: number | null }>;
  original: { sha256: string; bytes: number };
  png: { path: string; sha256: string; bytes: number };
};

function captureName(now = new Date()): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

function extension(asset: CapturedImage): string {
  if (asset.contentType === "image/svg+xml") return ".svg";
  if (asset.contentType === "image/png") return ".png";
  if (asset.contentType === "image/jpeg") return ".jpg";
  if (asset.contentType === "image/gif") return ".gif";
  if (asset.contentType === "image/webp") return ".webp";
  if (asset.contentType === "image/avif") return ".avif";
  const suffix = extname(asset.name ?? asset.sourceUrlRaw ?? asset.sourceUrl ?? "").toLowerCase();
  return suffix || ".bin";
}

function remoteSource(asset: CapturedImage): string {
  const source = asset.sourceUrlRaw ?? asset.sourceUrl;
  if (!source || !source.startsWith("https://")) throw new Error("Rendered image source must be HTTPS.");
  return source;
}

async function fetchImage(source: string, download: DownloadOptions = {}): Promise<{ bytes: Buffer; contentType: string | null }> {
  const downloaded = await downloadAsset(source, download);
  const contentType = downloaded.contentType;
  if (contentType && !contentType.startsWith("image/")) throw new Error(`Rendered image returned non-image content (${contentType}).`);
  return { bytes: Buffer.from(downloaded.bytes), contentType };
}

async function command(binary: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binary, args, { stdio: "ignore" });
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") reject(new Error(`PNG converter ${binary} could not be started. Install a documented converter or set its environment variable.`));
      else reject(error);
    });
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${binary} exited with status ${code ?? "unknown"}.`)));
  });
}

async function findExecutable(names: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const pathEntries = (env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    if (name.includes("/") || name.includes("\\")) {
      try { await access(name, constants.X_OK); return name; } catch { continue; }
    }
    for (const directory of pathEntries) {
      const candidate = join(directory, name);
      try { await access(candidate, constants.X_OK); return candidate; } catch { continue; }
    }
  }
  return undefined;
}

export type PngConverter = { binary: string; arguments: (source: string, destination: string) => string[] };

export async function resolvePngConverter(sourceExtension: string, env: NodeJS.ProcessEnv = process.env): Promise<PngConverter> {
  if (sourceExtension === ".svg") {
    const override = env.MATH4WISDOM_RSVG_CONVERT?.trim();
    const overrideBinary = override ? await findExecutable([override], env) : undefined;
    if (override && !overrideBinary) throw new Error(`MATH4WISDOM_RSVG_CONVERT was not found or is not executable: ${override}`);
    const binary = overrideBinary ?? await findExecutable(["rsvg-convert"], env);
    if (!binary) throw new Error("PNG conversion for SVG requires rsvg-convert (install librsvg) on PATH, or set MATH4WISDOM_RSVG_CONVERT.");
    return { binary, arguments: (source, destination) => ["--format=png", "--output", destination, source] };
  }
  const override = env.MATH4WISDOM_PNG_CONVERTER?.trim();
  if (override) {
    const binary = await findExecutable([override], env);
    if (!binary) throw new Error(`MATH4WISDOM_PNG_CONVERTER was not found or is not executable: ${override}`);
    return { binary, arguments: (source, destination) => [source, destination] };
  }
  const sips = await findExecutable(["sips"], env);
  if (sips) return { binary: sips, arguments: (source, destination) => ["--setProperty", "format", "png", source, "--out", destination] };
  const magick = await findExecutable(["magick", "convert"], env);
  if (magick) return { binary: magick, arguments: (source, destination) => [source, destination] };
  throw new Error(`PNG conversion for ${sourceExtension || "raster images"} requires sips (macOS) or ImageMagick (magick/convert) on PATH, or set MATH4WISDOM_PNG_CONVERTER.`);
}

async function toPng(source: string, destination: string, sourceExtension: string): Promise<void> {
  if (sourceExtension === ".png") {
    await writeFile(destination, await readFile(source), { flag: "wx" });
    return;
  }
  const converter = await resolvePngConverter(sourceExtension);
  await command(converter.binary, converter.arguments(source, destination));
}

async function indexedFiles(root: string, directory = root): Promise<{ path: string; sha256: string; bytes: number }[]> {
  const entries = await (await import("node:fs/promises")).readdir(directory, { withFileTypes: true });
  const files: { path: string; sha256: string; bytes: number }[] = [];
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await indexedFiles(root, full));
    else {
      const bytes = await readFile(full);
      files.push({ path: relative(root, full), sha256: sha256(bytes), bytes: bytes.byteLength });
    }
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function pageIdSet(list: unknown, label: string): Set<string> {
  if (!Array.isArray(list) || list.some((id) => typeof id !== "string" || !id.trim())) throw new Error(`Invalid ${label} in rendered-image capture input.`);
  const set = new Set(list as string[]);
  if (set.size !== list.length) throw new Error(`Duplicate page ID in ${label}.`);
  return set;
}

function validateCoverage(coverage: CaptureInput["coverage"]): { attempted: Set<string>; completed: Set<string> } {
  const attempted = pageIdSet(coverage.attemptedPageIds, "attemptedPageIds");
  const completed = pageIdSet(coverage.completedPageIds, "completedPageIds");
  const failed = pageIdSet(coverage.failedPageIds, "failedPageIds");
  if (attempted.size === 0) throw new Error("Rendered-image capture coverage is empty; refusing to publish.");
  const overlap = [...completed].filter((id) => failed.has(id));
  if (overlap.length > 0) throw new Error(`Rendered-image coverage lists the same page as completed and failed: ${overlap.join(", ")}.`);
  const union = new Set([...completed, ...failed]);
  const missing = [...attempted].filter((id) => !union.has(id));
  const extra = [...union].filter((id) => !attempted.has(id));
  if (missing.length > 0 || extra.length > 0) throw new Error("Rendered-image coverage attemptedPageIds must equal the disjoint union of completedPageIds and failedPageIds.");
  if (failed.size > 0) throw new Error(`Refusing to publish an incomplete rendered-image capture: ${failed.size} page(s) failed (${[...failed].join(", ")}).`);
  return { attempted, completed };
}

export async function archiveRenderedImages(cwd: string, inputPath: string, now = new Date(), download: DownloadOptions = {}): Promise<{ output: string; images: number; complete: boolean }> {
  const inputValue = JSON.parse(await readFile(inputPath, "utf8")) as CaptureInput & { instances?: CapturedImage[] };
  const input = { ...inputValue, assets: inputValue.assets ?? inputValue.instances ?? [] };
  if (!Array.isArray(input.assets) || !input.coverage || typeof input.coverage !== "object") throw new Error("Invalid rendered-image capture input.");
  const { completed } = validateCoverage(input.coverage);
  const maxBytes = download.maxBytes ?? MAX_ASSET_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error("Asset size limit must be a positive number of bytes.");
  const name = captureName(now);
  const root = join(cwd, ARCHIVE_ROOT, "rendered-images");
  const stage = join(root, ".staging", `${name}-${process.pid}`);
  const output = join(root, name);
  await mkdir(stage, { recursive: true });

  try {
    const uniqueAssets = new Map<string, CapturedImage & { occurrences: OutputAsset["occurrences"] }>();
    for (const asset of input.assets) {
      if (!asset || typeof asset.pageId !== "string" || typeof asset.pageTitle !== "string") throw new Error("Invalid rendered image occurrence input.");
      if (!completed.has(asset.pageId)) throw new Error(`Rendered image refers to page ${asset.pageId}, which is not in completedPageIds.`);
      const sourceUrl = remoteSource(asset);
      const occurrence = { pageId: asset.pageId, pageTitle: asset.pageTitle, alt: asset.alt ?? "", width: asset.width ?? null, height: asset.height ?? null, naturalWidth: asset.naturalWidth ?? null, naturalHeight: asset.naturalHeight ?? null };
      const existing = uniqueAssets.get(sourceUrl);
      if (existing) { existing.occurrences.push(occurrence); continue; }
      uniqueAssets.set(sourceUrl, { ...asset, sourceUrl, occurrences: [occurrence] });
    }

    const results: Array<OutputAsset | undefined> = [];
    const conversionByOriginal = new Map<string, Promise<{ path: string; sha256: string; bytes: number }>>();
    const assets = [...uniqueAssets.values()];
    let cursor = 0;
    async function processAsset(asset: CapturedImage & { occurrences: OutputAsset["occurrences"] }): Promise<OutputAsset> {
      const sourceUrl = remoteSource(asset);
      let fetched: { bytes: Buffer; contentType: string | null };
      if (typeof asset.localPath === "string") {
        const info = await stat(asset.localPath);
        if (info.size > maxBytes) throw new Error(`Refusing an asset larger than ${maxBytes} bytes.`);
        fetched = { bytes: await readFile(asset.localPath), contentType: asset.contentType ?? null };
      } else {
        fetched = await fetchImage(sourceUrl, download);
      }
      const bytes = fetched.bytes;
      if (bytes.byteLength === 0) throw new Error(`Rendered image is empty: ${sourceUrl}`);
      if (bytes.byteLength > maxBytes) throw new Error(`Refusing an asset larger than ${maxBytes} bytes.`);
      const normalizedAsset = { ...asset, sourceUrl, contentType: fetched.contentType ?? asset.contentType ?? null, name: asset.name ?? new URL(sourceUrl).pathname.split("/").pop() ?? "asset" };
      const extensionName = extension(normalizedAsset);
      const originalDigest = sha256(bytes);
      let pngPromise = conversionByOriginal.get(originalDigest);
      if (!pngPromise) {
        pngPromise = (async () => {
          const pngTemporary = join(stage, "png", `${originalDigest}.pending.png`);
          await mkdir(dirname(pngTemporary), { recursive: true });
          const sourceTemporary = join(stage, "working", `${originalDigest}${extensionName}`);
          await mkdir(dirname(sourceTemporary), { recursive: true });
          await writeFile(sourceTemporary, bytes, { flag: "wx" });
          await toPng(sourceTemporary, pngTemporary, extensionName);
          await rm(sourceTemporary, { force: true });
          const pngBytes = await readFile(pngTemporary);
          if (pngBytes.byteLength < 8 || !pngBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error(`PNG conversion failed for ${sourceUrl}.`);
          const pngDigest = sha256(pngBytes);
          const pngPath = `png/${pngDigest}.png`;
          await rename(pngTemporary, join(stage, pngPath));
          return { path: pngPath, sha256: pngDigest, bytes: pngBytes.byteLength };
        })();
        conversionByOriginal.set(originalDigest, pngPromise);
      }
      const outputAsset: OutputAsset = {
        pageId: asset.pageId,
        pageTitle: asset.pageTitle,
        sourceUrl,
        name: normalizedAsset.name!,
        contentType: normalizedAsset.contentType ?? null,
        occurrences: asset.occurrences,
        original: { sha256: originalDigest, bytes: bytes.byteLength },
        png: await pngPromise,
      };
      return outputAsset;
    }
    let failure: unknown;
    let stopped = false;
    async function worker(): Promise<void> {
      while (!stopped) {
        const index = cursor;
        cursor += 1;
        if (index >= assets.length) return;
        try {
          results[index] = await processAsset(assets[index]);
        } catch (error) {
          if (!stopped) {
            stopped = true;
            failure = error;
          }
          return;
        }
      }
    }
    await Promise.all(Array.from({ length: 8 }, () => worker()));
    if (stopped) throw failure;
    const outputs = results.filter((asset): asset is OutputAsset => asset !== undefined);
    const files = await indexedFiles(stage);
    await writeFile(join(stage, "manifest.json"), stableJson({
      schemaVersion: 1,
      source: { documentUrl: DOCUMENT_URL, baseSnapshot: input.baseSnapshot, method: "public rendered-page asset capture" },
      capturedAt: now.toISOString(),
      complete: true,
      coverage: input.coverage,
      counts: { images: outputs.length, occurrences: outputs.reduce((total, asset) => total + asset.occurrences.length, 0), pngs: outputs.length },
      assets: outputs.sort((left, right) => left.sourceUrl.localeCompare(right.sourceUrl)),
      files,
    }), "utf8");
    await mkdir(root, { recursive: true });
    await rename(stage, output);
    return { output, images: outputs.length, complete: true };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function main(): Promise<void> {
  const inputPath = process.argv[2];
  if (!inputPath) throw new Error("Usage: node rendered-images.js <capture-input.json>");
  const result = await archiveRenderedImages(process.cwd(), inputPath);
  process.stdout.write(stableJson(result));
}

const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync(entry) === realpathSync(import.meta.filename)) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
