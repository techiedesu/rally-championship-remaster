import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { openLocalAssetStream } from "./asset-cache.mjs";
import { streamedGameFiles } from "./assets.mjs";

const entries = [["RAL.EXE", 2], ["FILES/texture.bin", 3]];
const bytes = Uint8Array.of(1, 2, 3, 4, 5);
const version = "a".repeat(64);
const checkpoint = 1024 * 1024;
const largeEntries = [["RAL.EXE", checkpoint], ["FILES/texture.bin", 13]];
const largeBytes = Uint8Array.from({ length: checkpoint + 13 }, (_, index) => index % 251);

function memoryStorage({ quotaAfter = Infinity, withoutMove = false } = {}) {
  const files = new Map();
  let written = 0;
  const writeSizes = [];
  const directory = {
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name)) {
        if (!create) {
          throw Object.assign(new Error("Missing file"), { name: "NotFoundError" });
        }
        files.set(name, new Uint8Array());
      }
      return {
        async getFile() { return new Blob([files.get(name)]); },
        async createWritable(options) {
          assert.equal(options?.keepExistingData, undefined);
          const chunks = [];
          return {
            async write(chunk) {
              written += chunk.byteLength;
              writeSizes.push(chunk.byteLength);
              if (written > quotaAfter) {
                throw Object.assign(new Error("Quota exceeded"), { name: "QuotaExceededError" });
              }
              chunks.push(Uint8Array.from(chunk));
            },
            async close() { files.set(name, new Uint8Array(await new Blob(chunks).arrayBuffer())); },
            async abort() {},
          };
        },
        ...(!withoutMove ? { async move(destination, target) {
          assert.equal(destination, directory);
          files.set(target, files.get(name));
          files.delete(name);
        } } : {}),
      };
    },
    async removeEntry(name) {
      if (!files.delete(name)) {
        throw Object.assign(new Error("Missing file"), { name: "NotFoundError" });
      }
    },
    async *entries() {
      for (const name of files.keys()) {
        yield [name, null];
      }
    },
  };
  return { files, writeSizes, storage: { async getDirectory() { return { async getDirectoryHandle() { return directory; } }; } } };
}

function sequentialLocks() {
  let queue = Promise.resolve();
  return {
    request(_name, action) {
      const current = queue.then(action);
      queue = current.catch(() => {});
      return current;
    },
  };
}

function server({ etag = '"first"', advertised = 5, data = bytes, chunks = [data], headStatus = 200 } = {}) {
  let gets = 0;
  const fetchImpl = async (_url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { status: headStatus, headers: { "content-length": String(advertised), etag } });
    }
    gets++;
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-length": String(advertised), etag } });
  };
  return { fetchImpl, get gets() { return gets; } };
}

async function consume(source) {
  const resources = streamedGameFiles(entries, source.stream);
  const actual = [];
  for (const file of resources.files) {
    actual.push(...new Uint8Array(await file.arrayBuffer()));
  }
  await resources.finish();
  return actual;
}
async function consumeLarge(source) {
  const resources = streamedGameFiles(largeEntries, source.stream);
  const actual = [];
  for (const file of resources.files) {
    actual.push(new Uint8Array(await file.arrayBuffer()));
  }
  await resources.finish();
  assert.deepEqual(actual[0], largeBytes.subarray(0, checkpoint));
  assert.deepEqual(actual[1], largeBytes.subarray(checkpoint));
}

function rangeServer(data = largeBytes, { etag = '"first"', sha = version } = {}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { headers: { "content-length": String(data.byteLength), etag, "accept-ranges": "bytes", "x-rally-bundle-version": sha } });
    }
    requests.push({ url, cache: init.cache, headers: init.headers });
    const offset = init.headers.Range ? Number(init.headers.Range.slice(6, -1)) : 0;
    return new Response(data.subarray(offset), {
      status: offset ? 206 : 200,
      headers: {
        "content-length": String(data.byteLength - offset),
        etag,
        "accept-ranges": "bytes",
        ...(offset ? { "content-range": `bytes ${offset}-${data.byteLength - 1}/${data.byteLength}` } : {}),
      },
    });
  };
  return { fetchImpl, requests };
}

test("caches streamed bytes atomically and reuses the same strong ETag without a second GET", async () => {
  const { storage, files } = memoryStorage();
  const locks = sequentialLocks();
  const origin = server({ chunks: [bytes.subarray(0, 2), bytes.subarray(2)] });
  const steps = [];
  const options = { storage, locks, cryptoImpl: webcrypto, fetchImpl: origin.fetchImpl,
    onMiss: () => steps.push("miss"), onProgress: (received) => steps.push(received) };
  const first = await openLocalAssetStream(entries, options);
  assert.equal(first.cached, false);
  assert.deepEqual(await consume(first), [...bytes]);
  assert.deepEqual(steps, ["miss", 2, 5]);
  assert.equal([...files.keys()].filter((name) => name.startsWith("bundle-")).length, 1);
  assert.equal(files.has("incoming.bin"), false);
  const second = await openLocalAssetStream(entries, options);
  assert.equal(second.cached, true);
  assert.deepEqual(await consume(second), [...bytes]);
  assert.equal(origin.gets, 1);
  assert.deepEqual(steps, ["miss", 2, 5]);
});

test("uses a valid advertised version for GETs without changing completed cache identity", async () => {
  const { storage } = memoryStorage();
  const locks = sequentialLocks();
  const origin = server();
  const urls = [];
  const options = { storage, locks, cryptoImpl: webcrypto };
  await consume(await openLocalAssetStream(entries, { ...options, fetchImpl: origin.fetchImpl }));
  const fetchImpl = async (url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { headers: { "content-length": "5", etag: '"first"', "x-rally-bundle-version": version } });
    }
    urls.push([url, init.cache]);
    return origin.fetchImpl(url, init);
  };
  assert.equal((await openLocalAssetStream(entries, { ...options, fetchImpl })).cached, true);
  assert.deepEqual(urls, []);
  const { storage: freshStorage } = memoryStorage();
  assert.deepEqual(await consume(await openLocalAssetStream(entries, { ...options, storage: freshStorage, fetchImpl })), [...bytes]);
  assert.deepEqual(urls, [[`./local-assets.bin?v=${version}`, "default"]]);
});

test("ignores invalid advertised versions and retains the unversioned GET", async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { headers: { "content-length": "5", etag: '"first"', "x-rally-bundle-version": version.toUpperCase() } });
    }
    requests.push([url, init.cache]);
    return new Response(bytes, { headers: { "content-length": "5", etag: '"first"' } });
  };
  assert.deepEqual(await consume(await openLocalAssetStream(entries, { fetchImpl })), [...bytes]);
  assert.deepEqual(requests, [["./local-assets.bin", "no-store"]]);
});

test("continues a broken transfer at the exact forwarded offset and publishes only the complete bundle", async () => {
  const { storage, files } = memoryStorage();
  const requests = [];
  let firstRead = true;
  const fetchImpl = async (url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { headers: { "content-length": "5", etag: '"first"', "x-rally-bundle-version": version } });
    }
    requests.push({ url, cache: init.cache, headers: init.headers });
    if (!init.headers.Range) {
      return new Response(new ReadableStream({
        pull(controller) {
          if (firstRead) {
            firstRead = false;
            controller.enqueue(bytes.subarray(0, 2));
          } else {
            controller.error(new Error("Connection interrupted"));
          }
        },
      }), { headers: { "content-length": "5", etag: '"first"', "accept-ranges": "bytes" } });
    }
    return new Response(bytes.subarray(2), { status: 206, headers: { "content-range": "bytes 2-4/5", "content-length": "3", etag: '"first"' } });
  };
  const progress = [];
  const source = await openLocalAssetStream(entries, { storage, locks: sequentialLocks(), cryptoImpl: webcrypto, fetchImpl, onProgress: (received) => progress.push(received) });
  assert.deepEqual(await consume(source), [...bytes]);
  assert.deepEqual(progress, [2, 5]);
  assert.deepEqual(requests, [
    { url: `./local-assets.bin?v=${version}`, cache: "default", headers: { "If-Match": '"first"' } },
    { url: `./local-assets.bin?v=${version}`, cache: "no-store", headers: { "If-Match": '"first"', Range: "bytes=2-" } },
  ]);
  assert.equal([...files.keys()].filter((name) => name.startsWith("bundle-")).length, 1);
  assert.equal(files.has("incoming.bin"), false);
});

test("resumes early EOF only after progress and stops after three partial resumptions", async () => {
  const { storage, files } = memoryStorage();
  const offsets = [];
  const progress = [];
  const fetchImpl = async (_url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { headers: { "content-length": "5", etag: '"first"' } });
    }
    const offset = init.headers.Range ? Number(init.headers.Range.slice("bytes=".length, -1)) : 0;
    offsets.push(offset);
    return new Response(bytes.subarray(offset, offset + 1), {
      status: offset ? 206 : 200,
      headers: {
        "content-length": String(5 - offset),
        etag: '"first"',
        "accept-ranges": "bytes",
        ...(offset ? { "content-range": `bytes ${offset}-4/5` } : {}),
      },
    });
  };
  const source = await openLocalAssetStream(entries, { storage, locks: sequentialLocks(), cryptoImpl: webcrypto, fetchImpl, onProgress: (received) => progress.push(received) });
  await assert.rejects(consume(source), /ended before the manifest size/);
  assert.deepEqual(offsets, [0, 1, 2, 3]);
  assert.deepEqual(progress, [1, 2, 3, 4]);
  assert.deepEqual([...files.keys()], []);
});

test("an early EOF can resume and a stream without range support cannot", async () => {
  const offsets = [];
  const fetchImpl = async (_url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { headers: { "content-length": "5", etag: '"first"' } });
    }
    const offset = init.headers.Range ? 2 : 0;
    offsets.push(offset);
    return new Response(bytes.subarray(offset, offset ? 5 : 2), {
      status: offset ? 206 : 200,
      headers: { "content-length": String(5 - offset), etag: '"first"', "accept-ranges": "bytes", ...(offset ? { "content-range": "bytes 2-4/5" } : {}) },
    });
  };
  assert.deepEqual(await consume(await openLocalAssetStream(entries, { fetchImpl })), [...bytes]);
  assert.deepEqual(offsets, [0, 2]);
  const noRanges = server({ data: bytes.subarray(0, 2) });
  await assert.rejects(consume(await openLocalAssetStream(entries, { fetchImpl: noRanges.fetchImpl })), /ended before the manifest size/);
  assert.equal(noRanges.gets, 1);
});

test("rejects a mismatched range response without publishing partial data", async () => {
  for (const { status = 206, headers } of [
    { status: 200, headers: { "content-range": "bytes 2-4/5", "content-length": "3", etag: '"first"' } },
    { headers: { "content-range": "bytes 0-4/5", "content-length": "3", etag: '"first"' } },
    { headers: { "content-range": "bytes 2-4/5", "content-length": "2", etag: '"first"' } },
    { headers: { "content-range": "bytes 2-4/5", "content-length": "3", etag: '"changed"' } },
  ]) {
    const { storage, files } = memoryStorage();
    let gets = 0;
    const fetchImpl = async (_url, init) => {
      if (init.method === "HEAD") {
        return new Response(null, { headers: { "content-length": "5", etag: '"first"' } });
      }
      gets++;
      if (gets === 1) {
        return new Response(bytes.subarray(0, 2), { headers: { "content-length": "5", etag: '"first"', "accept-ranges": "bytes" } });
      }
      assert.equal(init.headers.Range, "bytes=2-");
      return new Response(bytes.subarray(2), { status, headers });
    };
    const source = await openLocalAssetStream(entries, { storage, locks: sequentialLocks(), cryptoImpl: webcrypto, fetchImpl });
    await assert.rejects(consume(source), /range response does not match/);
    assert.equal(gets, 2);
    assert.deepEqual([...files.keys()], []);
  }
});

test("never retries a zero-progress continuation or publishes excess resumed bytes", async () => {
  for (const resumedBytes of [new Uint8Array(), Uint8Array.of(3, 4, 5, 6)]) {
    const { storage, files } = memoryStorage();
    let gets = 0;
    const fetchImpl = async (_url, init) => {
      if (init.method === "HEAD") {
        return new Response(null, { headers: { "content-length": "5", etag: '"first"' } });
      }
      gets++;
      if (!init.headers.Range) {
        return new Response(bytes.subarray(0, 2), { headers: { "content-length": "5", etag: '"first"', "accept-ranges": "bytes" } });
      }
      assert.equal(init.headers.Range, "bytes=2-");
      return new Response(resumedBytes, { status: 206, headers: { "content-range": "bytes 2-4/5", "content-length": "3", etag: '"first"' } });
    };
    const source = await openLocalAssetStream(entries, { storage, locks: sequentialLocks(), cryptoImpl: webcrypto, fetchImpl });
    await assert.rejects(consume(source), resumedBytes.byteLength ? /exceeds the manifest size/ : /ended before the manifest size/);
    assert.equal(gets, 2);
    assert.deepEqual([...files.keys()], []);
  }
});

test("serializes concurrent launches and never publishes a partially consumed file", async () => {
  const { storage, files } = memoryStorage();
  const locks = sequentialLocks();
  const origin = server();
  const options = { storage, locks, cryptoImpl: webcrypto, fetchImpl: origin.fetchImpl };
  const first = await openLocalAssetStream(entries, options);
  const secondPending = openLocalAssetStream(entries, options);
  assert.equal(origin.gets, 1);
  assert.deepEqual(await consume(first), [...bytes]);
  const second = await secondPending;
  assert.equal(second.cached, true);
  assert.deepEqual(await consume(second), [...bytes]);
  assert.equal(origin.gets, 1);
  assert.equal(files.has("incoming.bin"), false);
});

test("changed version invalidates the old bundle even if its byte length stays the same", async () => {
  const { storage, files } = memoryStorage();
  const locks = sequentialLocks();
  const first = server();
  const second = server({ etag: '"second"', data: Uint8Array.of(5, 4, 3, 2, 1) });
  const options = { storage, locks, cryptoImpl: webcrypto };
  await consume(await openLocalAssetStream(entries, { ...options, fetchImpl: first.fetchImpl }));
  assert.deepEqual(await consume(await openLocalAssetStream(entries, { ...options, fetchImpl: second.fetchImpl })), [5, 4, 3, 2, 1]);
  assert.equal(second.gets, 1);
  assert.equal([...files.keys()].filter((name) => name.startsWith("bundle-")).length, 1);
});

test("a cached file with the wrong size is discarded and fetched again", async () => {
  const { storage, files } = memoryStorage();
  const locks = sequentialLocks();
  const origin = server();
  const options = { storage, locks, cryptoImpl: webcrypto, fetchImpl: origin.fetchImpl };
  await consume(await openLocalAssetStream(entries, options));
  const [name] = files.keys();
  files.set(name, Uint8Array.of(1, 2));
  assert.deepEqual(await consume(await openLocalAssetStream(entries, options)), [...bytes]);
  assert.equal(origin.gets, 2);
  assert.equal(files.get(name).byteLength, bytes.length);
});

test("truncated responses leave no published or temporary cache file", async () => {
  const { storage, files } = memoryStorage();
  const locks = sequentialLocks();
  const origin = server({ data: Uint8Array.of(1, 2, 3) });
  const options = { storage, locks, cryptoImpl: webcrypto, fetchImpl: origin.fetchImpl };
  const first = await openLocalAssetStream(entries, options);
  const resources = streamedGameFiles(entries, first.stream);
  await resources.files[0].arrayBuffer();
  await assert.rejects(resources.files[1].arrayBuffer(), /ended before the manifest size/);
  await resources.cancel().catch(() => {});
  assert.deepEqual([...files.keys()], []);
  const second = await openLocalAssetStream(entries, options);
  assert.equal(second.cached, false);
  await second.stream.cancel().catch(() => {});
  assert.equal(origin.gets, 2);
});

test("rejects extra network bytes before publishing the cache", async () => {
  const { storage, files } = memoryStorage();
  const origin = server({ chunks: [bytes, Uint8Array.of(9)] });
  const source = await openLocalAssetStream(entries, { storage, locks: sequentialLocks(), cryptoImpl: webcrypto, fetchImpl: origin.fetchImpl });
  const resources = streamedGameFiles(entries, source.stream);
  await resources.files[0].arrayBuffer();
  await resources.files[1].arrayBuffer();
  await assert.rejects(resources.finish(), /exceeds the manifest size/);
  await resources.cancel().catch(() => {});
  assert.deepEqual([...files.keys()], []);
});

test("quota errors continue the same network stream without another GET or persistent scratch", async () => {
  const { storage, files } = memoryStorage({ quotaAfter: 2 });
  const locks = sequentialLocks();
  const origin = server({ chunks: [bytes.subarray(0, 2), bytes.subarray(2)] });
  const source = await openLocalAssetStream(entries, { storage, locks, cryptoImpl: webcrypto, fetchImpl: origin.fetchImpl });
  assert.deepEqual(await consume(source), [...bytes]);
  assert.equal(origin.gets, 1);
  assert.deepEqual([...files.keys()], []);
});

test("a rejected browser lock falls back to one uncached GET", async () => {
  const { storage, files } = memoryStorage();
  const origin = server();
  const locks = { async request() { throw new Error("Locks denied"); } };
  assert.deepEqual(await consume(await openLocalAssetStream(entries, { storage, locks, cryptoImpl: webcrypto, fetchImpl: origin.fetchImpl })), [...bytes]);
  assert.equal(origin.gets, 1);
  assert.deepEqual([...files.keys()], []);
});

test("weak or missing ETags and unavailable OPFS use the network without persisting", async () => {
  const { storage, files } = memoryStorage();
  const locks = sequentialLocks();
  const weak = server({ etag: 'W/"weak"' });
  const options = { storage, locks, cryptoImpl: webcrypto, fetchImpl: weak.fetchImpl };
  await consume(await openLocalAssetStream(entries, options));
  await consume(await openLocalAssetStream(entries, options));
  assert.equal(weak.gets, 2);
  assert.deepEqual([...files.keys()], []);
  const missingHead = server({ headStatus: 404 });
  assert.deepEqual(await consume(await openLocalAssetStream(entries, { ...options, fetchImpl: missingHead.fetchImpl })), [...bytes]);
  const restricted = server();
  assert.deepEqual(await consume(await openLocalAssetStream(entries, { ...options, fetchImpl: restricted.fetchImpl, storage: { async getDirectory() { throw new Error("Storage denied"); } } })), [...bytes]);
});

test("rejects a changed GET ETag without caching its response", async () => {
  const { storage, files } = memoryStorage();
  const origin = server();
  const fetchImpl = async (url, init) => {
    const response = await origin.fetchImpl(url, init);
    if (init.method === "HEAD") {
      return response;
    }
    return new Response(response.body, { headers: { "content-length": "5", etag: '"different"' } });
  };
  await assert.rejects(openLocalAssetStream(entries, { storage, locks: sequentialLocks(), cryptoImpl: webcrypto, fetchImpl }), /changed during loading/);
  assert.equal(origin.gets, 1);
  assert.deepEqual([...files.keys()], []);
});

test("rejects HEAD/manifest disagreement before fetching the bundle", async () => {
  const origin = server({ advertised: 6 });
  await assert.rejects(openLocalAssetStream(entries, { fetchImpl: origin.fetchImpl }), /HEAD size does not match/);
  assert.equal(origin.gets, 0);
  await assert.rejects(openLocalAssetStream([["RAL.EXE", -1]], { fetchImpl: origin.fetchImpl }), /invalid entry/);
  assert.equal(origin.gets, 0);
});

test("resumes a committed chunk after reload with Range and If-Match, then serves a complete scoped hit", async () => {
  const { storage, files, writeSizes } = memoryStorage();
  const requests = [];
  let online = false;
  const fetchImpl = async (url, init) => {
    if (init.method === "HEAD") {
      return new Response(null, { headers: { "content-length": String(largeBytes.byteLength), etag: '"first"', "accept-ranges": "bytes", "x-rally-bundle-version": version } });
    }
    requests.push({ url, cache: init.cache, headers: init.headers });
    if (!online) {
      if (init.headers.Range) {
        throw new Error("offline");
      }
      return new Response(largeBytes.subarray(0, checkpoint + 5), { headers: { "content-length": String(largeBytes.byteLength), etag: '"first"', "accept-ranges": "bytes" } });
    }
    const offset = Number(init.headers.Range.slice(6, -1));
    return new Response(largeBytes.subarray(offset), { status: 206, headers: {
      "content-range": `bytes ${offset}-${largeBytes.byteLength - 1}/${largeBytes.byteLength}`,
      "content-length": String(largeBytes.byteLength - offset), etag: '"first"',
    } });
  };
  const options = { storage, cryptoImpl: webcrypto, fetchImpl, bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core", expectedVersion: version };
  const first = await openLocalAssetStream(largeEntries, { ...options, locks: sequentialLocks() });
  const resources = streamedGameFiles(largeEntries, first.stream);
  await resources.files[0].arrayBuffer();
  await assert.rejects(resources.finish(), /offline/);
  assert.equal([...files.keys()].filter((name) => name.startsWith("chunk-core~")).length, 1);
  assert.equal([...files.keys()].some((name) => name.startsWith("complete-core~")), false);
  assert.equal(files.has("incoming.bin"), false);
  files.set("incoming.bin", Uint8Array.of(99));

  online = true;
  const progress = [];
  const misses = [];
  const resumed = await openLocalAssetStream(largeEntries, { ...options, locks: sequentialLocks(), onMiss: (total) => misses.push(total), onProgress: (received, total) => {
    assert.equal(total, largeBytes.byteLength);
    progress.push(received);
  } });
  assert.equal(resumed.cached, false);
  await consumeLarge(resumed);
  assert.deepEqual(misses, [largeBytes.byteLength]);
  assert.ok(progress.length > 1 && progress[0] > 0 && progress.at(-1) === largeBytes.byteLength);
  assert.ok(progress.every((value, index) => index === 0 || value >= progress[index - 1]));
  assert.deepEqual(requests.map(({ headers }) => headers.Range), [undefined, `bytes=${checkpoint + 5}-`, `bytes=${checkpoint}-`]);
  assert.equal(requests[2].headers["If-Match"], '"first"');
  assert.equal(requests[2].cache, "no-store");
  assert.equal(requests[2].url, `./local-assets.bin?pack=core&v=${version}`);
  assert.ok(writeSizes.every((size) => size <= checkpoint));
  assert.equal([...files.keys()].filter((name) => name.startsWith("chunk-core~")).length, 2);
  assert.equal([...files.keys()].filter((name) => name.startsWith("complete-core~")).length, 1);
  assert.equal(files.has("incoming.bin"), false);

  const complete = await openLocalAssetStream(largeEntries, { ...options, locks: sequentialLocks(), onMiss: () => assert.fail("Completed hit must not report a miss") });
  assert.equal(complete.cached, true);
  await consumeLarge(complete);
  assert.equal(requests.length, 3);
});

test("does not reuse stale ETag chunks and preserves other package scopes", async () => {
  const { storage, files } = memoryStorage();
  const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks(), bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core" };
  const first = rangeServer();
  await consumeLarge(await openLocalAssetStream(largeEntries, { ...options, fetchImpl: first.fetchImpl, expectedVersion: version }));
  const oldNames = [...files.keys()];
  const otherScope = "chunk-level41~unrelated-0.bin";
  files.set(otherScope, Uint8Array.of(99));
  const changed = rangeServer(largeBytes.map((value) => value ^ 1), { etag: '"changed"', sha: "b".repeat(64) });
  const changedSource = await openLocalAssetStream(largeEntries, { ...options, fetchImpl: changed.fetchImpl, expectedVersion: "b".repeat(64) });
  assert.equal(changedSource.cached, false);
  const changedFiles = streamedGameFiles(largeEntries, changedSource.stream);
  assert.equal(new Uint8Array(await changedFiles.files[0].arrayBuffer())[0], 1);
  await changedFiles.finish();
  assert.deepEqual(changed.requests.map(({ headers }) => headers.Range), [undefined]);
  assert.ok(oldNames.every((name) => !files.has(name)));
  assert.equal(files.has(otherScope), true);
});

test("rejects missing and malformed chunks instead of reporting a false complete hit", async () => {
  for (const [damage, expectedRange] of [
    ["missing first", undefined],
    ["zero first", undefined],
    ["missing final", `bytes=${checkpoint}-`],
    ["wrong final size", `bytes=${checkpoint}-`],
  ]) {
    const { storage, files } = memoryStorage();
    const origin = rangeServer();
    const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks(), fetchImpl: origin.fetchImpl, bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core", expectedVersion: version };
    await consumeLarge(await openLocalAssetStream(largeEntries, options));
    const first = [...files.keys()].find((name) => name.startsWith("chunk-core~") && name.endsWith("-0.bin"));
    const last = [...files.keys()].find((name) => name.startsWith("chunk-core~") && name.endsWith("-1.bin"));
    if (damage === "missing first") files.delete(first);
    if (damage === "zero first") files.set(first, new Uint8Array());
    if (damage === "missing final") files.delete(last);
    if (damage === "wrong final size") files.set(last, Uint8Array.of(1, 2));
    const recovered = await openLocalAssetStream(largeEntries, options);
    assert.equal(recovered.cached, false, damage);
    await consumeLarge(recovered);
    assert.equal(origin.requests[1].headers.Range, expectedRange, damage);
    assert.equal(files.has("incoming.bin"), false);
    assert.equal([...files.keys()].filter((name) => name.startsWith("complete-core~")).length, 1);
  }
});

test("reuses a historical completed full bundle when the new server advertises ranges", async () => {
  const { storage, files } = memoryStorage();
  const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks() };
  await consume(await openLocalAssetStream(entries, { ...options, fetchImpl: server().fetchImpl }));
  const legacy = [...files.keys()].find((name) => name.startsWith("bundle-"));
  const origin = rangeServer(bytes);
  const source = await openLocalAssetStream(entries, { ...options, fetchImpl: origin.fetchImpl, expectedVersion: version });
  assert.equal(source.cached, true);
  assert.deepEqual(await consume(source), [...bytes]);
  assert.deepEqual(origin.requests, []);
  assert.equal(files.has(legacy), true);
});

test("expectedVersion requires matching successful HEAD before using storage or fetching bytes", async () => {
  const { storage } = memoryStorage();
  const origin = rangeServer(bytes);
  const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks(), bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core" };
  await consume(await openLocalAssetStream(entries, { ...options, fetchImpl: origin.fetchImpl, expectedVersion: version }));
  for (const head of [
    new Response(null, { status: 404 }),
    new Response(null, { headers: { "content-length": "5", etag: '"first"' } }),
    new Response(null, { headers: { "content-length": "5", etag: '"first"', "x-rally-bundle-version": "b".repeat(64) } }),
  ]) {
    const fetchImpl = async (_url, init) => {
      assert.equal(init.method, "HEAD");
      return head;
    };
    await assert.rejects(openLocalAssetStream(entries, { ...options, fetchImpl, expectedVersion: version }), /version does not match/);
  }
  await assert.rejects(openLocalAssetStream(entries, { ...options, fetchImpl: origin.fetchImpl, expectedVersion: version.toUpperCase() }), /expected local resource version is invalid/);
  assert.equal(origin.requests.length, 1);
});

test("refuses a mismatched restored range before exposing the verified prefix", async () => {
  const { storage, files } = memoryStorage();
  const origin = rangeServer();
  const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks(), bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core", expectedVersion: version };
  await consumeLarge(await openLocalAssetStream(largeEntries, { ...options, fetchImpl: origin.fetchImpl }));
  const finalChunk = [...files.keys()].find((name) => name.startsWith("chunk-core~") && name.endsWith("-1.bin"));
  files.delete(finalChunk);
  let progress = false;
  const badFetch = async (url, init) => {
    if (init.method === "HEAD") {
      return origin.fetchImpl(url, init);
    }
    assert.equal(init.headers.Range, `bytes=${checkpoint}-`);
    return new Response(largeBytes.subarray(checkpoint), { status: 206, headers: {
      "content-range": `bytes 0-${largeBytes.byteLength - 1}/${largeBytes.byteLength}`,
      "content-length": "13", etag: '"first"',
    } });
  };
  await assert.rejects(openLocalAssetStream(largeEntries, { ...options, fetchImpl: badFetch, onProgress: () => { progress = true; } }), /range response does not match/);
  assert.equal(progress, false);
  assert.equal(files.has("incoming.bin"), false);
  const recovered = await openLocalAssetStream(largeEntries, { ...options, fetchImpl: origin.fetchImpl });
  assert.equal(recovered.cached, false);
  await consumeLarge(recovered);
  assert.equal(origin.requests[1].headers.Range, `bytes=${checkpoint}-`);
});

test("a scoped server without strong range support uses repeatable full GETs without a shared full-cache key", async () => {
  const { storage, files } = memoryStorage();
  const origin = server();
  const urls = [];
  const fetchImpl = async (url, init) => {
    if (init.method !== "HEAD") {
      urls.push(url);
    }
    return origin.fetchImpl(url, init);
  };
  const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks(), fetchImpl, bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core" };
  await consume(await openLocalAssetStream(entries, options));
  await consume(await openLocalAssetStream(entries, options));
  assert.equal(origin.gets, 2);
  assert.deepEqual(urls, ["./local-assets.bin?pack=core", "./local-assets.bin?pack=core"]);
  assert.deepEqual([...files.keys()], []);
});

test("commits complete chunks without FileSystemFileHandle.move support", async () => {
  const { storage, files } = memoryStorage({ withoutMove: true });
  const origin = rangeServer();
  const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks(), fetchImpl: origin.fetchImpl, bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core", expectedVersion: version };
  await consumeLarge(await openLocalAssetStream(largeEntries, options));
  assert.equal(files.has("incoming.bin"), false);
  assert.equal([...files.keys()].filter((name) => name.startsWith("chunk-core~")).length, 2);
  const source = await openLocalAssetStream(largeEntries, options);
  assert.equal(source.cached, true);
  await consumeLarge(source);
  assert.equal(origin.requests.length, 1);
});

test("a new advertised SHA invalidates equal-size chunks even when the strong ETag is unchanged", async () => {
  const { storage, files } = memoryStorage({ withoutMove: true });
  const options = { storage, cryptoImpl: webcrypto, locks: sequentialLocks(), bundleUrl: "./local-assets.bin?pack=core", cacheScope: "core" };
  const original = rangeServer();
  await consumeLarge(await openLocalAssetStream(largeEntries, { ...options, fetchImpl: original.fetchImpl, expectedVersion: version }));
  const oldNames = [...files.keys()];
  const changedBytes = largeBytes.map((value) => value ^ 1);
  const updatedVersion = "b".repeat(64);
  const changed = rangeServer(changedBytes, { sha: updatedVersion });
  const source = await openLocalAssetStream(largeEntries, { ...options, fetchImpl: changed.fetchImpl, expectedVersion: updatedVersion });
  assert.equal(source.cached, false);
  const resources = streamedGameFiles(largeEntries, source.stream);
  assert.deepEqual(new Uint8Array(await resources.files[0].arrayBuffer()), changedBytes.subarray(0, checkpoint));
  assert.deepEqual(new Uint8Array(await resources.files[1].arrayBuffer()), changedBytes.subarray(checkpoint));
  await resources.finish();
  assert.deepEqual(changed.requests.map(({ headers }) => headers.Range), [undefined]);
  assert.ok(oldNames.every((name) => !files.has(name)));
});

test("rejects off-origin bundle URLs before sending a request", async () => {
  await assert.rejects(openLocalAssetStream(entries, { bundleUrl: "https://example.invalid/local-assets.bin", fetchImpl: () => assert.fail("No network request is permitted") }), /must be on this origin/);
});
