import "fake-indexeddb/auto";

import assert from "node:assert/strict";
import { test } from "node:test";

import { CONTENT_MANIFEST_PROTOCOL } from "../web/content-verification.js";
import {
  IndexedDbChunkPersistence,
  MemoryChunkPersistence,
  PersistentVerifiedChunkStore,
} from "../web/persistent-verified-chunk-store.js";

const hello = new TextEncoder().encode("hello");
const helloSha256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

function manifest(id, version) {
  return {
    protocol: CONTENT_MANIFEST_PROTOCOL,
    game: { id, version },
    files: [
      {
        path: "assets/hello.bin",
        bytes: hello.byteLength,
        sha256: helloSha256,
        role: "asset",
        chunks: { bytes: hello.byteLength, sha256: [helloSha256] },
      },
    ],
  };
}

/** The namespace the store uses for a release, taken from a store that persists nowhere durable. */
function namespaceOf(id, version) {
  return new PersistentVerifiedChunkStore({ manifest: manifest(id, version), persistence: new MemoryChunkPersistence() })
    .namespace;
}

let databases = 0;

function freshPersistence() {
  databases += 1;
  return new IndexedDbChunkPersistence({ databaseName: `indexeddb-chunk-persistence-test-${databases}` });
}

async function storedPaths(persistence, namespace) {
  return (await persistence.list(namespace)).map((entry) => `${entry.path}#${entry.index}`).sort();
}

test("clearOtherVersions deletes the other versions of the game and nothing else", async () => {
  const persistence = freshPersistence();
  const current = namespaceOf("cache-test", "2");
  // Versions that sort before and after the current one, and that start with it.
  const otherVersions = ["1", "3", "2.1", "20", "2-rc", " 2"].map((version) => namespaceOf("cache-test", version));
  // Ids that the game id starts with, that start with the game id, and that sort right next to it.
  const otherGames = ["cache", "cache-test-2", "cache-test\u0001", "cache-tess", "cache-tesu", "d"].map((id) =>
    namespaceOf(id, "2"),
  );
  for (const namespace of [current, ...otherVersions, ...otherGames]) {
    await persistence.put(namespace, "assets/hello.bin", 0, hello);
    await persistence.put(namespace, "assets/hello.bin", 1, hello);
  }

  await persistence.clearOtherVersions(current);

  const both = ["assets/hello.bin#0", "assets/hello.bin#1"];
  for (const namespace of otherVersions) {
    assert.deepEqual(await storedPaths(persistence, namespace), [], JSON.stringify(namespace));
  }
  for (const namespace of [current, ...otherGames]) {
    assert.deepEqual(await storedPaths(persistence, namespace), both, JSON.stringify(namespace));
  }
});

test("clearOtherVersions rejects a namespace without a game id", async () => {
  const persistence = freshPersistence();
  await assert.rejects(persistence.clearOtherVersions("cache-test"), /starts with a game id/);
  await assert.rejects(persistence.clearOtherVersions("\x002"), /starts with a game id/);
});

test("a new release replaces the earlier one in IndexedDB and survives a new store instance", async () => {
  const persistence = freshPersistence();
  const first = new PersistentVerifiedChunkStore({ manifest: manifest("cache-test", "1"), persistence });
  await first.putChunk("assets/hello.bin", 0, hello);
  const otherGame = new PersistentVerifiedChunkStore({ manifest: manifest("cache-test-2", "1"), persistence });
  await otherGame.putChunk("assets/hello.bin", 0, hello);

  const second = new PersistentVerifiedChunkStore({ manifest: manifest("cache-test", "2"), persistence });
  assert.deepEqual(await second.ready, { accepted: 0, rejected: 0, otherVersionsCleared: true });
  assert.deepEqual(await storedPaths(persistence, first.namespace), []);
  assert.deepEqual(await storedPaths(persistence, otherGame.namespace), ["assets/hello.bin#0"]);

  await second.putChunk("assets/hello.bin", 0, hello);
  const reopened = new PersistentVerifiedChunkStore({ manifest: manifest("cache-test", "2"), persistence });
  assert.deepEqual(await reopened.ready, { accepted: 1, rejected: 0, otherVersionsCleared: true });
  assert.deepEqual(await reopened.storageUsage(), {
    namespace: second.namespace,
    maxBytes: reopened.maxBytes,
    entries: 1,
    bytes: hello.byteLength,
  });

  await reopened.clear();
  assert.deepEqual(await storedPaths(persistence, second.namespace), []);
  assert.deepEqual(await storedPaths(persistence, otherGame.namespace), ["assets/hello.bin#0"]);
});
