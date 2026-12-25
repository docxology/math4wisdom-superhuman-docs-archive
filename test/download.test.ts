import assert from "node:assert/strict";
import test from "node:test";

import { assertSafeRemoteUrl, downloadAsset, isNonPublicAddress, UnsafeAssetSourceError } from "../src/download.js";

const publicResolver = async () => ["93.184.216.34"];

test("rejects non-HTTPS, loopback, private, link-local, and metadata asset sources", async () => {
  await assert.rejects(() => assertSafeRemoteUrl("http://example.com/a.png"), UnsafeAssetSourceError);
  await assert.rejects(() => assertSafeRemoteUrl("https://127.0.0.1/a.png"), /non-public/);
  await assert.rejects(() => assertSafeRemoteUrl("https://[::1]/a.png"), /non-public/);
  await assert.rejects(() => assertSafeRemoteUrl("https://169.254.169.254/latest/meta-data/"), /non-public/);
  await assert.rejects(() => assertSafeRemoteUrl("https://internal.example/a.png", { resolveHost: async () => ["10.0.0.5"] }), /non-public/);
  await assert.doesNotReject(() => assertSafeRemoteUrl("https://assets.example.test/a.png", { resolveHost: publicResolver }));
  assert.equal(isNonPublicAddress("192.168.1.10"), true);
  assert.equal(isNonPublicAddress("93.184.216.34"), false);
});

test("refuses IPv6 literals that embed a non-public IPv4 address", async () => {
  await assert.rejects(() => assertSafeRemoteUrl("https://[64:ff9b::7f00:1]/a.png"), /non-public/);
  await assert.rejects(() => assertSafeRemoteUrl("https://[2002:7f00:1::]/a.png"), /non-public/);
  await assert.rejects(() => assertSafeRemoteUrl("https://[::ffff:127.0.0.1]/a.png"), /non-public/);
  await assert.doesNotReject(() => assertSafeRemoteUrl("https://[2606:4700:4700::1111]/a.png"));
  await assert.doesNotReject(() => assertSafeRemoteUrl("https://[64:ff9b::808:808]/a.png"));

  assert.equal(isNonPublicAddress("64:ff9b::7f00:1"), true);
  assert.equal(isNonPublicAddress("2002:7f00:1::"), true);
  assert.equal(isNonPublicAddress("2001:0:4136:e378:8000:63bf:80ff:fffe"), true);
  assert.equal(isNonPublicAddress("64:ff9b::808:808"), false);
  assert.equal(isNonPublicAddress("2002:808:808::1"), false);
  assert.equal(isNonPublicAddress("2606:4700:4700::1111"), false);
  assert.equal(isNonPublicAddress("2001:4860:4860::8888"), false);
});

test("aborts a stalled download after the configured timeout", async () => {
  const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        reject(new Error("fetch stub did not receive an abort signal"));
        return;
      }
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })) as unknown as typeof fetch;
  await assert.rejects(
    () => downloadAsset("https://assets.example.test/stall.png", { fetchImpl, timeoutMs: 25, resolveHost: publicResolver }),
    /timed out after 25 ms/,
  );
});

test("rejects an oversized response while streaming", async () => {
  let pulls = 0;
  const fetchImpl = (async () => new Response(new ReadableStream({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new Uint8Array(8));
    },
  }))) as unknown as typeof fetch;
  await assert.rejects(
    () => downloadAsset("https://assets.example.test/big.png", { fetchImpl, maxBytes: 16, timeoutMs: 5_000, resolveHost: publicResolver }),
    /larger than 16 bytes/,
  );
  assert.ok(pulls <= 4, `expected streaming to stop early, saw ${pulls} pulls`);
});

test("rejects an oversized declared content length before reading the body", async () => {
  let pulled = false;
  const fetchImpl = (async () => new Response(new ReadableStream({
    pull(controller) {
      pulled = true;
      controller.enqueue(new Uint8Array(8));
      controller.close();
    },
  }, { highWaterMark: 0 }), { headers: { "content-length": "1000", "content-type": "image/png" } })) as unknown as typeof fetch;
  await assert.rejects(
    () => downloadAsset("https://assets.example.test/declared.png", { fetchImpl, maxBytes: 16, timeoutMs: 5_000, resolveHost: publicResolver }),
    /larger than 16 bytes/,
  );
  assert.equal(pulled, false);
});

test("returns downloaded bytes and content type", async () => {
  const payload = new Uint8Array([1, 2, 3, 4]);
  const fetchImpl = (async () => new Response(payload, { headers: { "content-type": "image/png; charset=binary" } })) as unknown as typeof fetch;
  const result = await downloadAsset("https://assets.example.test/a.png", { fetchImpl, timeoutMs: 5_000, resolveHost: publicResolver });
  assert.deepEqual([...result.bytes], [...payload]);
  assert.equal(result.contentType, "image/png");
});
