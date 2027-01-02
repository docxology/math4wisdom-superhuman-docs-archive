import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { archive, validateExistingSnapshot } from "../src/archive.js";
import type { McpClient, ToolDefinition } from "../src/mcp.js";
import { resolveToolPlan } from "../src/tools.js";

const tools: ToolDefinition[] = [
  { name: "url_convert", description: "Convert a document URL to a resource URI", inputSchema: { type: "object", properties: { action: {}, url: {}, scope: {} }, required: ["action"] }, annotations: { readOnlyHint: true } },
  { name: "document_outline", description: "Read a document page outline", inputSchema: { type: "object", properties: { uri: {}, pageLimit: {}, pageOffset: {} }, required: ["uri"] }, annotations: { readOnlyHint: true } },
  { name: "page_describe", description: "Read page metadata", inputSchema: { type: "object", properties: { uri: {} }, required: ["uri"] }, annotations: { readOnlyHint: true } },
  { name: "content_read", description: "Read markdown and table references from a page", inputSchema: { type: "object", properties: { uri: {}, contentTypesToInclude: {}, markdownBlockOffset: {}, markdownBlockLimit: {} }, required: ["uri", "contentTypesToInclude"] }, annotations: { readOnlyHint: true } },
  { name: "table_columns_read", description: "Read a table schema", inputSchema: { type: "object", properties: { uri: {}, include: {} }, required: ["uri"] }, annotations: { readOnlyHint: true } },
  { name: "table_rows_read", description: "Read table rows", inputSchema: { type: "object", properties: { uri: {}, rowLimit: {}, rowOffset: {} }, required: ["uri"] }, annotations: { readOnlyHint: true } },
];

function fixtureClient(options: { metadata?: unknown; content?: string } = {}): McpClient {
  return {
    listTools: async () => tools,
    callTool: async (name, args) => {
      if (name === "url_convert") return { structuredContent: { uri: "superhuman://docs/test-doc" } };
      if (name === "document_outline") {
        return {
          structuredContent: {
            pages: [{ pageId: "page-1", title: "Introduction", pageUri: "pages/page-1", parentPageUri: null }],
            pagination: { hasMore: false, totalPages: 1 },
          },
        };
      }
      if (name === "page_describe") return { structuredContent: options.metadata ?? { coverPhoto: "https://assets.example.test/cover.png" } };
      if (name === "content_read") {
        const offset = args.markdownBlockOffset;
        return {
          structuredContent: offset === 0
            ? {
                content: options.content ?? "# Introduction\n\nA formal capture.\n\n![diagram](https://assets.example.test/diagram.png)",
                tables: [{ name: "Terms", tableUri: "tables/table-1", sourceTableUri: "tables/table-1" }],
              }
            : { content: "", tables: [] },
        };
      }
      if (name === "table_columns_read") return { structuredContent: { columns: [{ columnId: "c-term", name: "Term" }, { columnId: "c-meaning", name: "Meaning" }] } };
      if (name === "table_rows_read") {
        return {
          structuredContent: {
            rows: [{ rowId: "row-1", values: { "c-term": { value: "FEP" }, "c-meaning": { value: "Free energy principle" } } }],
            hasMore: false,
            totalRows: 1,
          },
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    },
    close: async () => undefined,
  };
}

const publicResolver = async () => ["93.184.216.34"];

function contentClient(read: (offset: number) => Record<string, unknown>, offsets: number[] = []): McpClient {
  return {
    listTools: async () => tools,
    callTool: async (name, args) => {
      if (name === "url_convert") return { structuredContent: { uri: "superhuman://docs/test-doc" } };
      if (name === "document_outline") {
        return {
          structuredContent: {
            pages: [{ pageId: "page-1", title: "Introduction", pageUri: "pages/page-1", parentPageUri: null }],
            pagination: { hasMore: false, totalPages: 1 },
          },
        };
      }
      if (name === "page_describe") return { structuredContent: {} };
      if (name === "content_read") {
        const offset = Number(args.markdownBlockOffset);
        offsets.push(offset);
        return { structuredContent: read(offset) };
      }
      throw new Error(`Unexpected tool ${name}`);
    },
    close: async () => undefined,
  };
}

test("accepts identical nonempty markdown batches at distinct offsets until exhaustion", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-repeat-"));
  const offsets: number[] = [];
  const repeated = "# Introduction\n\nA repeated block.\n\nShared paragraph.";
  try {
    const result = await archive({
      cwd: root,
      client: contentClient((offset) => (offset < 200 ? { content: repeated, tables: [] } : { content: "", tables: [] }), offsets),
      now: new Date("2026-07-28T15:26:00.000Z"),
    });
    assert.deepEqual(offsets, [0, 100, 200]);
    assert.deepEqual({ pages: result.pages, tables: result.tables, assets: result.assets }, { pages: 1, tables: 0, assets: 0 });
    await validateExistingSnapshot(result.snapshot);
    const markdown = await readFile(join(result.snapshot, "pages/introduction-page-1.md"), "utf8");
    assert.equal(markdown.match(/A repeated block\./g)?.length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects content pagination when exposed continuation evidence does not advance", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-stall-"));
  try {
    await assert.rejects(
      () => archive({
        cwd: root,
        client: contentClient(() => ({ content: "Block.", nextOffset: 0, tables: [] })),
        now: new Date("2026-07-28T15:27:00.000Z"),
      }),
      /did not advance markdown pagination/,
    );
    const tokens = ["page-2", "page-2"];
    let calls = 0;
    await assert.rejects(
      () => archive({
        cwd: root,
        client: contentClient(() => ({ content: "Block.", nextCursor: tokens[Math.min(calls++, tokens.length - 1)], tables: [] })),
        now: new Date("2026-07-28T15:28:00.000Z"),
      }),
      /did not advance markdown pagination/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("creates a validated snapshot from read-only MCP responses", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-archive-"));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(["https://assets.example.test/diagram.png", "https://assets.example.test/cover.png"].includes(url));
    const suffix = url.endsWith("cover.png") ? 1 : 2;
    return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, suffix]), { headers: { "content-type": "image/png" } });
  };
  try {
    const result = await archive({ cwd: root, client: fixtureClient(), now: new Date("2026-07-28T15:20:00.000Z"), download: { resolveHost: publicResolver } });
    assert.deepEqual({ pages: result.pages, tables: result.tables, assets: result.assets }, { pages: 1, tables: 1, assets: 2 });
    await validateExistingSnapshot(result.snapshot);
    const manifest = JSON.parse(await readFile(join(result.snapshot, "manifest.json"), "utf8"));
    assert.equal(manifest.counts.rows, 1);
    assert.equal(manifest.inventory.assets.length, 2);
    assert.ok(manifest.inventory.assets.every((asset: { mimeType: string }) => asset.mimeType === "image/png"));
    assert.match(await readFile(join(result.snapshot, "tables/terms-table-1/rows.csv"), "utf8"), /Free energy principle/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses non-HTTPS and loopback asset candidates without fetching them", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-archive-"));
  const originalFetch = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = async (input) => {
    fetched.push(String(input));
    throw new Error("unexpected network request");
  };
  try {
    const client = fixtureClient({
      metadata: {
        coverPhoto: { type: "image", imageUrl: "http://127.0.0.1:7777/internal-secret" },
        logo: { type: "image", imageUrl: "https://127.0.0.1/secret.png" },
      },
      content: "# Introduction\n\nA formal capture.",
    });
    const result = await archive({
      cwd: root,
      client,
      now: new Date("2026-07-28T15:22:00.000Z"),
      download: { resolveHost: publicResolver },
    });
    assert.deepEqual(fetched, []);
    assert.equal(result.assets, 0);
    const manifest = JSON.parse(await readFile(join(result.snapshot, "manifest.json"), "utf8"));
    assert.deepEqual(
      manifest.inventory.skippedAssets.map((asset: { source: string }) => asset.source),
      ["http://127.0.0.1:7777/internal-secret", "https://127.0.0.1/secret.png"],
    );
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("downloads each unique asset source URL only once", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-archive-"));
  const originalFetch = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = async (input) => {
    fetched.push(String(input));
    return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 3]), { headers: { "content-type": "image/png" } });
  };
  try {
    const shared = "https://assets.example.test/cover.png";
    const client = fixtureClient({
      metadata: { coverPhoto: shared },
      content: `# Introduction\n\nA formal capture.\n\n![diagram](${shared})`,
    });
    const result = await archive({
      cwd: root,
      client,
      now: new Date("2026-07-28T15:23:00.000Z"),
      download: { resolveHost: publicResolver },
    });
    assert.deepEqual(fetched, [shared]);
    assert.equal(result.assets, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("localizes prefix-overlapping asset URLs without corrupting them", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-archive-"));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const marker = url.endsWith("?w=1") ? 2 : 1;
    return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, marker]), { headers: { "content-type": "image/png" } });
  };
  try {
    const shortUrl = "https://assets.example.test/a.png";
    const longUrl = `${shortUrl}?w=1`;
    const client = fixtureClient({
      metadata: {},
      content: `# Introduction\n\n![short](${shortUrl})\n\n![long](${longUrl})`,
    });
    const result = await archive({
      cwd: root,
      client,
      now: new Date("2026-07-28T15:24:00.000Z"),
      download: { resolveHost: publicResolver },
    });
    const markdown = await readFile(join(result.snapshot, "pages/introduction-page-1.md"), "utf8");
    const links = [...markdown.matchAll(/!\[[^\]]*\]\((\.\.\/assets\/[0-9a-f]{64}\.png)\)/g)].map((match) => match[1]);
    assert.equal(links.length, 2);
    assert.notEqual(links[0], links[1]);
    assert.doesNotMatch(markdown, /\?w=1/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses an inline data asset above the configured size limit", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-archive-"));
  try {
    const payload = Buffer.alloc(100, 1).toString("base64");
    const client = fixtureClient({
      metadata: {},
      content: `# Introduction\n\n![inline](data:image/png;base64,${payload})`,
    });
    await assert.rejects(
      () => archive({
        cwd: root,
        client,
        now: new Date("2026-07-28T15:25:00.000Z"),
        download: { resolveHost: publicResolver, maxBytes: 16 },
      }),
      /larger than 16 bytes/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects ambiguous or write-like MCP tools", () => {
  const ambiguous = tools.map((tool) => ({ ...tool }));
  ambiguous.push({ ...tools.find((tool) => tool.name === "content_read")! });
  assert.throws(() => resolveToolPlan(ambiguous), /Expected exactly one read-only contentRead/);

  const mutated = tools.map((tool) => tool.name === "table_rows_read"
    ? { ...tool, name: "table_rows_manage", description: "Manage rows in a table", annotations: { readOnlyHint: false } }
    : tool);
  assert.throws(() => resolveToolPlan(mutated), /Expected exactly one read-only tableRowsRead/);
});

async function indexedSnapshot(root: string) {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64");
  const client = fixtureClient({ metadata: {}, content: `![inline](data:image/png;base64,${png})` });
  const { snapshot } = await archive({ cwd: root, client });
  const path = join(snapshot, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const files: { path: string; sha256: string }[] = manifest.files;
  return { snapshot, path, manifest, files };
}

test("requires one checksum per inventoried file, including pages, tables and assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-index-"));
  try {
    const { snapshot, path, manifest, files } = await indexedSnapshot(root);
    const [page] = manifest.inventory.pages;
    const [table] = manifest.inventory.tables;
    const [asset] = manifest.inventory.assets;
    const required = [page.markdown, page.raw, asset.path,
      ...["schema.json", "rows.json", "rows.csv"].map((name) => join(table.directory, name))];

    for (const target of required) {
      const remaining = files.filter((file) => file.path !== join(target));
      assert.equal(remaining.length, files.length - 1);
      await writeFile(path, JSON.stringify({ ...manifest, files: remaining }));
      await assert.rejects(() => validateExistingSnapshot(snapshot), /Missing checksum entry/);
    }
    await writeFile(path, JSON.stringify({ ...manifest, files: [] }));
    await assert.rejects(() => validateExistingSnapshot(snapshot), /Missing checksum entry/);
    await writeFile(path, JSON.stringify({ ...manifest, files: [...files, files[0]] }));
    await assert.rejects(() => validateExistingSnapshot(snapshot), /Duplicate checksum entry/);

    asset.sha256 = "0".repeat(64);
    await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(() => validateExistingSnapshot(snapshot), /Checksum mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("accepts Windows checksum paths and rejects rooted or duplicate aliases", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-paths-"));
  try {
    const { snapshot, path, manifest, files } = await indexedSnapshot(root);
    const validate = async (index: typeof files) => {
      await writeFile(path, JSON.stringify({ ...manifest, files: index }));
      await validateExistingSnapshot(snapshot);
    };
    const portable = files.map((file) => ({ ...file, path: file.path.replaceAll("\\", "/") }));
    const windows = portable.map((file) => ({ ...file, path: file.path.replaceAll("/", "\\") }));
    await validate(windows);

    const { pages, tables, assets } = manifest.inventory;
    const markdown = portable.find((file) => file.path === pages[0].markdown);
    assert.ok(markdown);
    const withAlias = (alias: string) => validate([...portable, { ...markdown, path: alias }]);
    for (const alias of [`./${markdown.path}`, markdown.path.replace("/", "//"), markdown.path.replaceAll("/", "\\")]) {
      await assert.rejects(() => withAlias(alias), /Duplicate checksum entry/, alias);
    }
    for (const alias of ["", ".", `/${markdown.path}`, `\\${markdown.path}`, `C:${markdown.path}`,
      `./C:/${markdown.path}`, `tmp\\..\\${markdown.path}`, `${markdown.path}/`]) {
      await assert.rejects(() => withAlias(alias), /Invalid archive path/, JSON.stringify(alias));
    }

    for (const [item, field] of [[pages[0], "markdown"], [pages[0], "raw"], [tables[0], "directory"], [assets[0], "path"]]) {
      const original = item[field];
      item[field] = `tmp/../${original}`;
      await assert.rejects(() => validate(portable), /Invalid archive path/, field);
      item[field] = original.replaceAll("/", "\\");
    }
    await validate(portable);
    await rm(join(snapshot, markdown.path));
    await assert.rejects(() => validate(windows), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("detects post-capture checksum changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "math4wisdom-archive-"));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { "content-type": "image/png" } });
  try {
    const result = await archive({ cwd: root, client: fixtureClient(), now: new Date("2026-07-28T15:21:00.000Z"), download: { resolveHost: publicResolver } });
    await writeFile(join(result.snapshot, "pages/introduction-page-1.md"), "tampered\n");
    await assert.rejects(() => validateExistingSnapshot(result.snapshot), /Checksum mismatch/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
