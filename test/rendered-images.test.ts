import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { archiveRenderedImages, resolvePngConverter } from "../src/rendered-images.js";

const captureNow = new Date("2026-01-01T00:00:00.000Z");

async function writeCapture(root: string, value: unknown): Promise<string> {
  const inputPath = join(root, "capture.json");
  await writeFile(inputPath, JSON.stringify(value), "utf8");
  return inputPath;
}

test("runs the built CLI from paths with spaces and through a directory symlink", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-cli-"));
  try {
    const directory = join(root, "compiled sources");
    const alias = join(root, "alias");
    await cp(new URL("../src/", import.meta.url), directory, { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
    await symlink(directory, alias, process.platform === "win32" ? "junction" : "dir");
    const options = { cwd: root, encoding: "utf8", timeout: 10000 } as const;
    const missing = spawnSync(process.execPath, [join(directory, "rendered-images.js")], options);
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /Usage: node rendered-images\.js/);

    const input = await writeCapture(root, {
      baseSnapshot: "archive/snapshots/test",
      coverage: { attemptedPageIds: ["p1"], completedPageIds: ["p1"], failedPageIds: [] },
      assets: [],
    });
    const run = spawnSync(process.execPath, [join(alias, "rendered-images.js"), input], options);
    assert.equal(run.status, 0, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.complete, true);
    await access(join(result.output, "manifest.json"));

    const imported = spawnSync(process.execPath, [
      "--input-type=module", "--eval", 'await import("./compiled sources/rendered-images.js")',
    ], options);
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses to publish a capture with a failed page route", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-rendered-"));
  try {
    const inputPath = await writeCapture(root, {
      baseSnapshot: "archive/snapshots/test",
      coverage: { attemptedPageIds: ["p1", "p2"], completedPageIds: ["p1"], failedPageIds: ["p2"] },
      assets: [],
    });
    await assert.rejects(
      () => archiveRenderedImages(root, inputPath, captureNow),
      /Refusing to publish an incomplete rendered-image capture: 1 page\(s\) failed \(p2\)/,
    );
    await assert.rejects(() => access(join(root, "archive/rendered-images")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects inconsistent or empty coverage input", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-rendered-"));
  try {
    const cases: Array<{ coverage: unknown; expected: RegExp }> = [
      {
        coverage: { attemptedPageIds: ["p1"], completedPageIds: ["p1"], failedPageIds: ["p1"] },
        expected: /same page as completed and failed/,
      },
      {
        coverage: { attemptedPageIds: ["p1", "p2"], completedPageIds: ["p1"], failedPageIds: [] },
        expected: /disjoint union/,
      },
      {
        coverage: { attemptedPageIds: [], completedPageIds: [], failedPageIds: [] },
        expected: /coverage is empty/,
      },
    ];
    for (const { coverage, expected } of cases) {
      const inputPath = await writeCapture(root, { baseSnapshot: "archive/snapshots/test", coverage, assets: [] });
      await assert.rejects(() => archiveRenderedImages(root, inputPath, captureNow), expected);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects an asset whose page is not listed as completed", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-rendered-"));
  try {
    const inputPath = await writeCapture(root, {
      baseSnapshot: "archive/snapshots/test",
      coverage: { attemptedPageIds: ["p1"], completedPageIds: ["p1"], failedPageIds: [] },
      assets: [{ pageId: "p9", pageTitle: "Other", sourceUrl: "https://assets.example.test/a.png", contentType: "image/png" }],
    });
    await assert.rejects(() => archiveRenderedImages(root, inputPath, captureNow), /not in completedPageIds/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("publishes a complete capture with consistent coverage", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-rendered-"));
  try {
    const imagePath = join(root, "image.png");
    await writeFile(imagePath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]));
    const inputPath = await writeCapture(root, {
      baseSnapshot: "archive/snapshots/test",
      coverage: { attemptedPageIds: ["p1"], completedPageIds: ["p1"], failedPageIds: [] },
      assets: [{
        pageId: "p1",
        pageTitle: "Page One",
        sourceUrl: "https://assets.example.test/a.png",
        localPath: imagePath,
        contentType: "image/png",
        alt: "a",
      }],
    });
    const result = await archiveRenderedImages(root, inputPath, captureNow);
    assert.equal(result.complete, true);
    assert.equal(result.images, 1);
    const manifest = JSON.parse(await readFile(join(result.output, "manifest.json"), "utf8"));
    assert.equal(manifest.complete, true);
    assert.deepEqual(manifest.coverage, { attemptedPageIds: ["p1"], completedPageIds: ["p1"], failedPageIds: [] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports missing conversion tools instead of spawning hardcoded macOS paths", async () => {
  await assert.rejects(() => resolvePngConverter(".svg", { PATH: "" }), /rsvg-convert/);
  await assert.rejects(() => resolvePngConverter(".jpg", { PATH: "" }), /sips.*ImageMagick/);
});

test("removes staging only after in-flight workers settle on failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-rendered-"));
  try {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9]);
    const fetchImpl = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return new Response(png, { headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    const inputPath = await writeCapture(root, {
      baseSnapshot: "archive/snapshots/test",
      coverage: { attemptedPageIds: ["p1"], completedPageIds: ["p1"], failedPageIds: [] },
      assets: [
        { pageId: "p1", pageTitle: "Page One", sourceUrl: "https://assets.example.test/missing.png", localPath: join(root, "does-not-exist.png") },
        ...Array.from({ length: 8 }, (_, index) => ({ pageId: "p1", pageTitle: "Page One", sourceUrl: `https://assets.example.test/slow-${index}.png` })),
      ],
    });
    await assert.rejects(
      () => archiveRenderedImages(root, inputPath, captureNow, {
        resolveHost: async () => ["93.184.216.34"],
        fetchImpl,
        timeoutMs: 5_000,
      }),
      /ENOENT/,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    let leftovers: string[] = [];
    try { leftovers = await readdir(join(root, "archive/rendered-images/.staging")); } catch { leftovers = []; }
    assert.deepEqual(leftovers, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses a localPath image above the configured size limit", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-rendered-"));
  try {
    const imagePath = join(root, "big.png");
    await writeFile(imagePath, Buffer.alloc(100, 1));
    const inputPath = await writeCapture(root, {
      baseSnapshot: "archive/snapshots/test",
      coverage: { attemptedPageIds: ["p1"], completedPageIds: ["p1"], failedPageIds: [] },
      assets: [{
        pageId: "p1",
        pageTitle: "Page One",
        sourceUrl: "https://assets.example.test/a.png",
        localPath: imagePath,
        contentType: "image/png",
      }],
    });
    await assert.rejects(
      () => archiveRenderedImages(root, inputPath, captureNow, { maxBytes: 16 }),
      /larger than 16 bytes/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
