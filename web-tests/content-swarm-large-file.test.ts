import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { ContentChunkExchange } from "../web/content-chunk-exchange.js";
import { ContentSwarmDownloader } from "../web/content-swarm-downloader.js";
import { CONTENT_MANIFEST_PROTOCOL } from "../web/content-verification.js";
import { VerifiedChunkStore } from "../web/verified-chunk-store.js";

const PATH = "assets/large.bin";
const LEECHER = "11111111";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function content(chunkCount, chunkBytes = 4) {
  const data = Uint8Array.from({ length: chunkCount * chunkBytes }, (_, index) => index % 251);
  const manifest = {
    protocol: CONTENT_MANIFEST_PROTOCOL,
    game: { id: "large-file", version: "1.0.0" },
    files: [
      {
        path: PATH,
        bytes: data.byteLength,
        sha256: sha256(data),
        role: "asset",
        chunks: {
          bytes: chunkBytes,
          sha256: Array.from({ length: chunkCount }, (_, index) =>
            sha256(data.slice(index * chunkBytes, (index + 1) * chunkBytes)),
          ),
        },
      },
    ],
  };
  return { data, manifest };
}

/** A ready content pool: binary frames take `frameDelayMs`, like a paced upload. */
class PacedPool extends EventTarget {
  constructor(participantId, frameDelayMs = 0) {
    super();
    this.participantId = participantId;
    this.contentSharing = true;
    this.frameDelayMs = frameDelayMs;
    this.remotes = new Map();
  }

  contentPeerIds() {
    return [...this.remotes.keys()].sort();
  }

  peerIds() {
    return this.contentPeerIds();
  }

  hasCapacity() {
    return true;
  }

  async connect() {}

  async sendContent(peerId, data) {
    if (typeof data !== "string" && this.frameDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.frameDelayMs));
    }
    const remote = this.remotes.get(peerId);
    queueMicrotask(() =>
      remote.dispatchEvent(
        new CustomEvent("content", { detail: { peerId: this.participantId, data } }),
      ),
    );
  }
}

async function swarm({ manifest, data, seeders, frameDelayMs = 0, requestTimeoutMs = 15_000, batchSize }) {
  const leecherPool = new PacedPool(LEECHER);
  const store = new VerifiedChunkStore({ manifest });
  const exchange = new ContentChunkExchange({ transport: leecherPool, manifest, store, requestTimeoutMs });
  const exchanges = [exchange];
  for (const seeder of seeders) {
    const pool = new PacedPool(seeder, frameDelayMs);
    pool.remotes.set(LEECHER, leecherPool);
    leecherPool.remotes.set(seeder, pool);
    const seederStore = new VerifiedChunkStore({ manifest });
    await seederStore.putFile(PATH, data);
    exchanges.push(new ContentChunkExchange({ transport: pool, manifest, store: seederStore }));
  }
  const downloader = new ContentSwarmDownloader({
    manifest,
    discovery: { seedersForPath: () => seeders },
    peerPool: leecherPool,
    exchange,
    store,
    batchSize,
  });
  const errors = [];
  downloader.addEventListener("source-error", (event) => errors.push(event.detail.error.message));
  return { downloader, errors, close: () => exchanges.forEach((entry) => entry.close()) };
}

test("a file with more batches than the pending-request limit downloads completely", async () => {
  const { data, manifest } = content(80);
  const { downloader, errors, close } = await swarm({
    data,
    manifest,
    seeders: ["AAAAAAAA", "BBBBBBBB"],
    batchSize: 1,
  });
  try {
    const result = await downloader.download(PATH);
    assert.deepEqual(result.bytes, data);
    assert.deepEqual(result.sources, ["AAAAAAAA", "BBBBBBBB"]);
    assert.deepEqual(errors, []);
  } finally {
    close();
  }
});

test("a steadily delivering seeder is not timed out while later batches wait their turn", async () => {
  const { data, manifest } = content(12);
  const { downloader, errors, close } = await swarm({
    data,
    manifest,
    seeders: ["AAAAAAAA"],
    batchSize: 3,
    frameDelayMs: 40,
    requestTimeoutMs: 100,
  });
  try {
    const result = await downloader.download(PATH);
    assert.deepEqual(result.bytes, data);
    assert.deepEqual(errors, []);
  } finally {
    close();
  }
});

test("a seeder that stops delivering still times out", async () => {
  const { data, manifest } = content(4);
  const { downloader, errors, close } = await swarm({
    data,
    manifest,
    seeders: ["AAAAAAAA"],
    batchSize: 2,
    frameDelayMs: 400,
    requestTimeoutMs: 50,
  });
  try {
    await assert.rejects(() => downloader.download(PATH), /could not provide all trusted chunks|No available seeder/);
    assert.match(errors[0], /timed out/);
  } finally {
    close();
  }
});
