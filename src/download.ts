import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { ASSET_DOWNLOAD_TIMEOUT_ENV, DEFAULT_ASSET_DOWNLOAD_TIMEOUT_MS, MAX_ASSET_BYTES } from "./constants.js";

export type DownloadOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  resolveHost?: (hostname: string) => Promise<string[]>;
  fetchImpl?: typeof fetch;
};

export type DownloadedAsset = {
  bytes: Uint8Array;
  contentType: string | null;
};

export class UnsafeAssetSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeAssetSourceError";
  }
}

function isPrivateIPv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [first, second, third] = parts;
  if (first === 0 || first === 10 || first === 127) return true;
  if (first === 100 && second >= 64 && second <= 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  if (first === 192 && second === 0 && third === 0) return true;
  if (first === 198 && (second === 18 || second === 19)) return true;
  if (first === 198 && second === 51 && third === 100) return true;
  if (first === 203 && second === 0 && third === 113) return true;
  if (first >= 224) return true;
  return false;
}

function isPrivateIPv6(address: string): boolean {
  const lower = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower) ?? /^::(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPrivateIPv4(mapped[1]);
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hexMapped) {
    const high = Number.parseInt(hexMapped[1], 16);
    const low = Number.parseInt(hexMapped[2], 16);
    return isPrivateIPv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  if (lower === "::" || lower === "::1") return true;
  const first = lower.split(":", 1)[0] ?? "";
  if (/^fe[89ab]/.test(first)) return true;
  if (/^f[cd]/.test(first)) return true;
  if (/^ff/.test(first)) return true;
  if (/^fec/.test(first)) return true;
  return false;
}

export function isNonPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateIPv4(address);
  if (family === 6) return isPrivateIPv6(address);
  return true;
}

async function defaultResolveHost(hostname: string): Promise<string[]> {
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  return addresses.map((entry) => entry.address);
}

export async function assertSafeRemoteUrl(raw: string, options: DownloadOptions = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeAssetSourceError("Asset source is not a valid URL.");
  }
  if (url.protocol !== "https:") throw new UnsafeAssetSourceError(`Refusing a non-HTTPS asset source (${url.protocol.replace(":", "") || "unknown"}).`);
  if (url.username || url.password) throw new UnsafeAssetSourceError("Refusing an asset source that embeds credentials.");
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!hostname) throw new UnsafeAssetSourceError("Refusing an asset source without a host name.");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new UnsafeAssetSourceError(`Refusing an asset source on a local host (${hostname}).`);
  }
  if (isIP(hostname)) {
    if (isNonPublicAddress(hostname)) throw new UnsafeAssetSourceError(`Refusing an asset source on a non-public address (${hostname}).`);
    return url;
  }
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  let addresses: string[];
  try {
    addresses = await resolveHost(hostname);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to resolve asset host ${hostname}: ${message}`);
  }
  if (addresses.length === 0) throw new Error(`Asset host ${hostname} did not resolve to any address.`);
  const blocked = addresses.find((address) => isNonPublicAddress(address));
  if (blocked) throw new UnsafeAssetSourceError(`Refusing an asset source on a non-public address (${hostname} resolves to ${blocked}).`);
  return url;
}

function configuredTimeoutMs(): number {
  const raw = process.env[ASSET_DOWNLOAD_TIMEOUT_ENV];
  if (!raw) return DEFAULT_ASSET_DOWNLOAD_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${ASSET_DOWNLOAD_TIMEOUT_ENV} must be a positive number of milliseconds.`);
  return Math.floor(value);
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function parseContentLength(value: string | null): number | undefined {
  if (value === null) return undefined;
  const length = Number(value);
  return Number.isFinite(length) && length >= 0 ? length : undefined;
}

async function readBoundedBody(response: Response, maxBytes: number, signal: AbortSignal, timeoutMs: number): Promise<Uint8Array> {
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error(`Refusing an asset larger than ${maxBytes} bytes.`);
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) throw new Error(`Asset download timed out after ${timeoutMs} ms.`);
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Refusing an asset larger than ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (isTimeoutError(error) || signal.aborted) throw new Error(`Asset download timed out after ${timeoutMs} ms.`);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function downloadAsset(source: string, options: DownloadOptions = {}): Promise<DownloadedAsset> {
  const url = await assertSafeRemoteUrl(source, options);
  const timeoutMs = options.timeoutMs ?? configuredTimeoutMs();
  const maxBytes = options.maxBytes ?? MAX_ASSET_BYTES;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("Asset download timeout must be a positive number of milliseconds.");
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error("Asset size limit must be a positive number of bytes.");
  const signal = AbortSignal.timeout(timeoutMs);
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, { redirect: "error", signal });
  } catch (error) {
    if (isTimeoutError(error)) throw new Error(`Asset download timed out after ${timeoutMs} ms.`);
    throw error;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Asset download failed with HTTP ${response.status}.`);
  }
  const declaredLength = parseContentLength(response.headers.get("content-length"));
  if (declaredLength !== undefined && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Refusing an asset larger than ${maxBytes} bytes.`);
  }
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() || null;
  const bytes = await readBoundedBody(response, maxBytes, signal, timeoutMs);
  if (bytes.byteLength === 0) throw new Error("Asset response was empty.");
  return { bytes, contentType };
}
