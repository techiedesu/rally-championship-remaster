const BUNDLE_URL = "./local-assets.bin";
const CACHE_DIRECTORY = "rally1999-original-assets";
const INCOMING_FILE = "incoming.bin";
const LOCK_NAME = "rally1999-original-assets";
const MAX_RESUMES = 3;
const CHUNK_SIZE = 1024 * 1024;
const DEFAULT_SCOPE = "full";

export function manifestLength(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("The local resource manifest is empty or invalid.");
  }
  let length = 0;
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !Number.isSafeInteger(entry[1]) || entry[1] < 0 || !Number.isSafeInteger(length + entry[1])) {
      throw new Error("The local resource manifest contains an invalid entry.");
    }
    length += entry[1];
  }
  if (length === 0) {
    throw new Error("The local resource manifest has no data.");
  }
  return length;
}

function responseLength(response) {
  const value = response.headers.get("content-length");
  if (value === null) {
    return null;
  }
  const length = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(length)) {
    throw new Error("The local resource response has an invalid Content-Length.");
  }
  return length;
}

function strongETag(value) {
  return value !== null && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(value) ? value : null;
}

async function bundleName(etag, length, cryptoImpl) {
  const digest = await cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(`${etag}\n${length}`));
  return `bundle-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}.bin`;
}
function checkedBundleUrl(bundleUrl) {
  const base = globalThis.location?.href ?? "http://localhost/";
  let url;
  try {
    url = new URL(bundleUrl, base);
  } catch {
    throw new Error("The local resource bundle URL is invalid.");
  }
  if (typeof bundleUrl !== "string" || !bundleUrl || url.origin !== new URL(base).origin || url.hash || url.username || url.password || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("The local resource bundle URL must be on this origin.");
  }
  return url.href;
}

function versionedUrl(bundleUrl, version) {
  if (!version) {
    return bundleUrl;
  }
  const separator = bundleUrl.indexOf("?");
  const path = separator < 0 ? bundleUrl : bundleUrl.slice(0, separator);
  const params = new URLSearchParams(separator < 0 ? "" : bundleUrl.slice(separator + 1));
  params.set("v", version);
  return `${path}?${params}`;
}

function chunkName(scope, identity, index) {
  return `chunk-${scope}~${identity}-${index}.bin`;
}

function completeName(scope, identity) {
  return `complete-${scope}~${identity}.bin`;
}

async function chunkIdentity(scope, etag, length, url, version, cryptoImpl) {
  const digest = await cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(`${scope}\n${etag}\n${length}\n${url}\n${version ?? ""}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function removeIfPresent(directory, name) {
  try {
    await directory.removeEntry(name);
  } catch (error) {
    if (error.name !== "NotFoundError") {
      throw error;
    }
  }
}

function validateRange(response, offset, length, etag) {
  if (response.status !== 206 || !response.body ||
      response.headers.get("content-range") !== `bytes ${offset}-${length - 1}/${length}` ||
      responseLength(response) !== length - offset || response.headers.get("etag") !== etag) {
    throw new Error("The local resource range response does not match the requested bundle.");
  }
}

function networkParts(fetchImpl, url, length, etag, response, offset, rangeSupported) {
  let reader = response.body.getReader();
  let received = offset;
  let segmentStart = offset;
  let resumes = 0;
  const canResume = () => rangeSupported && received > segmentStart && received < length && resumes < MAX_RESUMES;

  async function resume() {
    resumes++;
    await reader.cancel().catch(() => {});
    const resumed = await fetchImpl(url, { cache: "no-store", headers: { "If-Match": etag, Range: `bytes=${received}-` } });
    try {
      validateRange(resumed, received, length, etag);
    } catch (error) {
      await resumed.body?.cancel().catch(() => {});
      throw error;
    }
    segmentStart = received;
    reader = resumed.body.getReader();
  }

  return {
    async read() {
      while (true) {
        let part;
        try {
          part = await reader.read();
        } catch (error) {
          if (!canResume()) {
            throw error;
          }
          await resume();
          continue;
        }
        if (part.done && received < length && canResume()) {
          await resume();
          continue;
        }
        return part;
      }
    },
    advance(size) {
      if (received + size > length) {
        throw new Error("The local resource stream exceeds the manifest size.");
      }
      received += size;
      return received;
    },
    get received() { return received; },
    cancel(reason) { return reader.cancel(reason).catch(() => {}); },
  };
}

async function removeIncoming(directory, writable) {
  if (writable) {
    try {
      await writable.abort();
    } catch {
      // A failed disk write can also make abort unavailable.
    }
  }
  try {
    await directory.removeEntry(INCOMING_FILE);
  } catch {
    // The incoming file may already have been removed or storage may be unavailable.
  }
}

async function fetchNetwork(fetchImpl, length, etag, version, directory, finalName, onMiss, onProgress, bundleUrl, chunkCache = null) {
  const prefix = chunkCache?.prefix ?? [];
  const offset = prefix.length * CHUNK_SIZE;
  onMiss(length);
  const url = versionedUrl(bundleUrl, version);
  const headers = etag ? { "If-Match": etag } : {};
  if (offset) {
    headers.Range = `bytes=${offset}-`;
  }
  const response = await fetchImpl(url, { cache: offset ? "no-store" : version ? "default" : "no-store", headers });
  try {
    if (offset) {
      validateRange(response, offset, length, etag);
    } else {
      if (!response.ok || !response.body) {
        throw new Error("Cannot read local game resources.");
      }
      const advertised = responseLength(response);
      if (advertised !== null && advertised !== length) {
        throw new Error("The local resource response does not match the manifest size.");
      }
      if (etag && response.headers.get("etag") !== etag) {
        throw new Error("The local resource bundle changed during loading. Reload the page.");
      }
    }
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    throw error;
  }

  let writable;
  let incoming;
  if (directory && !chunkCache) {
    try {
      incoming = await directory.getFileHandle(INCOMING_FILE, { create: true });
      if (typeof incoming.move !== "function") {
        throw new Error("Atomic OPFS moves are unavailable.");
      }
      writable = await incoming.createWritable();
    } catch {
      await removeIncoming(directory, writable);
      directory = null;
      writable = undefined;
    }
  }

  const parts = networkParts(fetchImpl, url, length, etag, response, offset, Boolean(chunkCache || etag && response.headers.get("accept-ranges")?.trim().toLowerCase() === "bytes"));
  let persisted = offset;
  let activeChunk;
  let prefixIndex = 0;
  let prefixReader;
  let forwardedPrefix = 0;
  let resolveFinished;
  const finished = new Promise((resolve) => { resolveFinished = resolve; });

  async function discard() {
    if (directory) {
      if (chunkCache) {
        try {
          await writable?.abort();
        } catch {
          // A failed disk write can also make abort unavailable.
        }
        if (activeChunk) {
          await removeIfPresent(directory, activeChunk).catch(() => {});
        }
      } else {
        await removeIncoming(directory, writable);
      }
      directory = null;
      writable = undefined;
      incoming = undefined;
      activeChunk = undefined;
    }
  }

  async function writeChunk(value) {
    let position = 0;
    while (position < value.byteLength) {
      if (!writable) {
        activeChunk = chunkName(chunkCache.scope, chunkCache.identity, Math.floor(persisted / CHUNK_SIZE));
        const handle = await directory.getFileHandle(activeChunk, { create: true });
        writable = await handle.createWritable();
      }
      const count = Math.min(CHUNK_SIZE - persisted % CHUNK_SIZE, value.byteLength - position);
      await writable.write(value.subarray(position, position + count));
      persisted += count;
      position += count;
      if (persisted % CHUNK_SIZE === 0 && persisted < length) {
        await writable.close();
        writable = undefined;
        activeChunk = undefined;
      }
    }
  }

  async function publish() {
    if (!directory) {
      return;
    }
    if (chunkCache) {
      if (writable) {
        await writable.close();
        writable = undefined;
        activeChunk = undefined;
      }
      await directory.getFileHandle(completeName(chunkCache.scope, chunkCache.identity), { create: true });
    } else {
      await writable.close();
      writable = undefined;
      await incoming.move(directory, finalName);
      for await (const [name] of directory.entries()) {
        if (name.startsWith("bundle-") && name.endsWith(".bin") && name !== finalName) {
          await directory.removeEntry(name);
        }
      }
    }
  }

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        while (prefixIndex < prefix.length) {
          prefixReader ??= prefix[prefixIndex].stream().getReader();
          const part = await prefixReader.read();
          if (!part.done) {
            forwardedPrefix += part.value.byteLength;
            onProgress(forwardedPrefix, length);
            controller.enqueue(part.value);
            return;
          }
          prefixReader.releaseLock();
          prefixReader = undefined;
          prefixIndex++;
        }
        const part = await parts.read();
        if (part.done) {
          if (parts.received !== length) {
            throw new Error("The local resource stream ended before the manifest size.");
          }
          try {
            await publish();
          } catch {
            await discard();
          }
          resolveFinished();
          controller.close();
          return;
        }
        const received = parts.advance(part.value.byteLength);
        if (directory) {
          try {
            if (chunkCache) {
              await writeChunk(part.value);
            } else {
              await writable.write(part.value);
            }
          } catch {
            await discard();
          }
        }
        onProgress(received, length);
        controller.enqueue(part.value);
      } catch (error) {
        await discard();
        await parts.cancel(error);
        resolveFinished();
        controller.error(error);
      }
    },
    async cancel(reason) {
      await prefixReader?.cancel(reason).catch(() => {});
      await parts.cancel(reason);
      await discard();
      resolveFinished();
    },
  }, { highWaterMark: 1 });
  return { stream, cached: false, finished };
}

function streamCompletedChunks(files) {
  let index = 0;
  let reader;
  let resolveFinished;
  const finished = new Promise((resolve) => { resolveFinished = resolve; });
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        while (index < files.length) {
          reader ??= files[index].stream().getReader();
          const part = await reader.read();
          if (!part.done) {
            controller.enqueue(part.value);
            return;
          }
          reader.releaseLock();
          reader = undefined;
          index++;
        }
        resolveFinished();
        controller.close();
      } catch (error) {
        resolveFinished();
        controller.error(error);
      }
    },
    async cancel(reason) {
      await reader?.cancel(reason).catch(() => {});
      resolveFinished();
    },
  }, { highWaterMark: 1 });
  return { stream, cached: true, finished };
}

async function completedFile(directory, finalName, length) {
  try {
    const handle = await directory.getFileHandle(finalName);
    const file = await handle.getFile();
    if (file.size === length) {
      return file;
    }
    await directory.removeEntry(finalName);
  } catch (error) {
    if (error.name !== "NotFoundError") {
      throw error;
    }
  }
  return null;
}

async function preparedChunks(directory, scope, identity, length, legacyName) {
  await removeIfPresent(directory, INCOMING_FILE);
  if (legacyName) {
    const legacy = await completedFile(directory, legacyName, length);
    if (legacy) {
      return { complete: { stream: legacy.stream(), cached: true, finished: Promise.resolve() } };
    }
  }

  const prefix = `chunk-${scope}~${identity}-`;
  const scopePrefix = `chunk-${scope}~`;
  const markerName = completeName(scope, identity);
  const markerPrefix = `complete-${scope}~`;
  const chunkCount = Math.ceil(length / CHUNK_SIZE);
  const names = new Map();
  let hasMarker = false;
  for await (const [name] of directory.entries()) {
    if (name.startsWith(scopePrefix)) {
      const match = name.startsWith(prefix) && /^(0|[1-9]\d*)\.bin$/.exec(name.slice(prefix.length));
      const index = match ? Number(match[1]) : -1;
      if (!Number.isSafeInteger(index) || index < 0 || index >= chunkCount) {
        await directory.removeEntry(name);
      } else {
        names.set(index, name);
      }
    } else if (name.startsWith(markerPrefix)) {
      if (name === markerName) {
        hasMarker = true;
      } else {
        await directory.removeEntry(name);
      }
    } else if (legacyName && name.startsWith("bundle-") && name.endsWith(".bin") && name !== legacyName) {
      await directory.removeEntry(name);
    }
  }
  const files = [];
  for (let index = 0; index < chunkCount && names.has(index); index++) {
    const file = await (await directory.getFileHandle(names.get(index))).getFile();
    if (file.size !== Math.min(CHUNK_SIZE, length - index * CHUNK_SIZE)) {
      break;
    }
    files.push(file);
  }
  if (hasMarker) {
    const marker = await (await directory.getFileHandle(markerName)).getFile();
    if (marker.size === 0 && files.length === chunkCount) {
      return { complete: streamCompletedChunks(files) };
    }
    await directory.removeEntry(markerName);
  }
  const committedCount = Math.min(files.length, Math.floor((length - 1) / CHUNK_SIZE));
  for (const [index, name] of names) {
    if (index >= committedCount) {
      await directory.removeEntry(name);
    }
  }
  files.length = committedCount;
  return { files };
}

async function openChunkedOrNetwork(directory, finalName, scope, identity, fetchImpl, length, etag, version, bundleUrl, onMiss, onProgress) {
  let prepared;
  try {
    prepared = await preparedChunks(directory, scope, identity, length, finalName);
  } catch {
    return fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress, bundleUrl);
  }
  if (prepared.complete) {
    return prepared.complete;
  }
  return fetchNetwork(fetchImpl, length, etag, version, directory, null, onMiss, onProgress, bundleUrl, { scope, identity, prefix: prepared.files });
}

async function openCachedOrNetwork(directory, finalName, fetchImpl, length, etag, version, bundleUrl, onMiss, onProgress) {
  try {
    await removeIfPresent(directory, INCOMING_FILE);
    const file = await completedFile(directory, finalName, length);
    if (file) {
      return { stream: file.stream(), cached: true, finished: Promise.resolve() };
    }
  } catch {
    return fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress, bundleUrl);
  }
  return fetchNetwork(fetchImpl, length, etag, version, directory, finalName, onMiss, onProgress, bundleUrl);
}

function withCacheLock(locks, open, fallback) {
  return new Promise((resolve, reject) => {
    let acquired = false;
    try {
      void locks.request(LOCK_NAME, async () => {
        acquired = true;
        try {
          const source = await open();
          resolve(source);
          await source.finished;
        } catch (error) {
          reject(error);
        }
      }).catch((error) => {
        if (acquired) {
          reject(error);
        } else {
          resolve(fallback());
        }
      });
    } catch {
      resolve(fallback());
    }
  });
}

export async function openLocalAssetStream(entries, { fetchImpl = fetch, storage = globalThis.navigator?.storage, locks = globalThis.navigator?.locks, cryptoImpl = globalThis.crypto, bundleUrl = BUNDLE_URL, cacheScope = DEFAULT_SCOPE, expectedVersion = null, onMiss = () => {}, onProgress = () => {} } = {}) {
  const length = manifestLength(entries);
  const resourceUrl = checkedBundleUrl(bundleUrl);
  if (typeof cacheScope !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(cacheScope)) {
    throw new Error("The local resource cache scope is invalid.");
  }
  if (expectedVersion !== null && !/^[0-9a-f]{64}$/.test(expectedVersion)) {
    throw new Error("The expected local resource version is invalid.");
  }
  let head;
  try {
    head = await fetchImpl(bundleUrl, { method: "HEAD", cache: "no-store" });
  } catch {
    // A localhost server may only implement GET.
  }
  let etag = null;
  let version = null;
  let ranges = false;
  if (head?.ok) {
    const advertised = responseLength(head);
    if (advertised !== null && advertised !== length) {
      throw new Error("The local resource HEAD size does not match the manifest.");
    }
    if (advertised !== null) {
      etag = strongETag(head.headers.get("etag"));
      ranges = head.headers.get("accept-ranges")?.trim().toLowerCase() === "bytes";
    }
    const advertisedVersion = head.headers.get("x-rally-bundle-version");
    if (/^[0-9a-f]{64}$/.test(advertisedVersion ?? "")) {
      version = advertisedVersion;
    }
  }
  if (expectedVersion !== null && (head?.ok !== true || version !== expectedVersion)) {
    throw new Error("The local resource bundle version does not match the manifest.");
  }
  if (!ranges && (cacheScope !== DEFAULT_SCOPE || bundleUrl !== BUNDLE_URL)) {
    return fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress, bundleUrl);
  }
  if (etag && storage?.getDirectory && locks?.request && cryptoImpl?.subtle?.digest) {
    try {
      const directory = await (await storage.getDirectory()).getDirectoryHandle(CACHE_DIRECTORY, { create: true });
      if (ranges) {
        const identity = await chunkIdentity(cacheScope, etag, length, resourceUrl, version, cryptoImpl);
        const legacyName = cacheScope === DEFAULT_SCOPE && bundleUrl === BUNDLE_URL ? await bundleName(etag, length, cryptoImpl) : null;
        return withCacheLock(locks, () => openChunkedOrNetwork(directory, legacyName, cacheScope, identity, fetchImpl, length, etag, version, bundleUrl, onMiss, onProgress), () => fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress, bundleUrl));
      }
      const finalName = await bundleName(etag, length, cryptoImpl);
      return withCacheLock(locks, () => openCachedOrNetwork(directory, finalName, fetchImpl, length, etag, version, bundleUrl, onMiss, onProgress), () => fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress, bundleUrl));
    } catch {
      // Storage permission and quota failures do not prevent playing from the network.
    }
  }
  return fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress, bundleUrl);
}
