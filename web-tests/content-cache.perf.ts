import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { test } from "node:test";

import { CONTENT_MANIFEST_PROTOCOL } from "../web/content-verification.js";
import {
  MemoryChunkPersistence,
  PersistentVerifiedChunkStore,
} from "../web/persistent-verified-chunk-store.js";

const PATH = "assets/large.bin";
const BUDGET_MULTIPLIER = Number(process.env.PERF_BUDGET_MULTIPLIER ?? "1");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

class CountingPersistence extends MemoryChunkPersistence {
  listedBytes = 0;

  async list(namespace) {
    const entries = await super.list(namespace);
    for (const entry of entries) this.listedBytes += entry.bytes.byteLength;
    return entries;
  }
}

for (const [name, maxChunks] of [["within budget", 1024], ["at a full budget", 256]]) {
  test(`caching a chunked file does not reread the stored cache per chunk ${name}`, async () => {
    const chunkBytes = 16 * 1024;
    const chunkCount = 1024;
    const data = Uint8Array.from({ length: chunkBytes * chunkCount }, (_, index) => (index * 7 + (index >> 14)) % 251);
    const chunk = (index) => data.subarray(index * chunkBytes, (index + 1) * chunkBytes);
    const manifest = {
      protocol: CONTENT_MANIFEST_PROTOCOL,
      game: { id: "cache-perf", version: "1" },
      files: [{
        path: PATH,
        bytes: data.byteLength,
        sha256: sha256(data),
        role: "asset",
        chunks: { bytes: chunkBytes, sha256: Array.from({ length: chunkCount }, (_, index) => sha256(chunk(index))) },
      }],
    };
    const persistence = new CountingPersistence();
    const store = new PersistentVerifiedChunkStore({ manifest, persistence, maxBytes: maxChunks * chunkBytes });
    await store.ready;

    const started = performance.now();
    for (let index = 0; index < chunkCount; index += 1) await store.putChunk(PATH, index, chunk(index));
    const elapsedMs = performance.now() - started;
    const listedMiB = persistence.listedBytes / 1024 / 1024;
    console.log(`cache ${chunkCount} chunks ${name}: ${elapsedMs.toFixed(1)} ms, ${listedMiB.toFixed(0)} MiB reread`);

    const usage = await store.storageUsage();
    assert.equal(usage.entries, maxChunks);
    assert.equal(usage.bytes, maxChunks * chunkBytes);
    // The newest chunks survive.
    const kept = (await persistence.list(store.namespace)).map((entry) => entry.index).sort((a, b) => a - b);
    assert.equal(kept[0], chunkCount - maxChunks);
    assert.ok(listedMiB < 1, `reread ${listedMiB} MiB while caching`);
    assert.ok(elapsedMs < 2_000 * BUDGET_MULTIPLIER, `took ${elapsedMs} ms`);
  });
}
