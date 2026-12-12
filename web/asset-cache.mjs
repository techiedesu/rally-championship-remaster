const BUNDLE_URL = "./local-assets.bin";
const CACHE_DIRECTORY = "rally1999-original-assets";
const INCOMING_FILE = "incoming.bin";
const LOCK_NAME = "rally1999-original-assets";
const MAX_RESUMES = 3;

function manifestLength(entries) {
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

async function fetchNetwork(fetchImpl, length, etag, version, directory, finalName, onMiss, onProgress) {
  onMiss(length);
  const url = version ? `${BUNDLE_URL}?v=${version}` : BUNDLE_URL;
  const response = await fetchImpl(url, { cache: version ? "default" : "no-store", headers: etag ? { "If-Match": etag } : {} });
  try {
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
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    throw error;
  }

  let writable;
  let incoming;
  if (directory) {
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

  let reader = response.body.getReader();
  let received = 0;
  let segmentStart = 0;
  let resumes = 0;
  const rangeSupported = Boolean(etag && response.headers.get("accept-ranges")?.trim().toLowerCase() === "bytes");
  const canResume = () => rangeSupported && received > segmentStart && received < length && resumes < MAX_RESUMES;
  async function resume() {
    resumes++;
    await reader.cancel().catch(() => {});
    const resumed = await fetchImpl(url, { cache: "no-store", headers: { "If-Match": etag, Range: `bytes=${received}-` } });
    try {
      if (resumed.status !== 206 || !resumed.body ||
          resumed.headers.get("content-range") !== `bytes ${received}-${length - 1}/${length}` ||
          responseLength(resumed) !== length - received ||
          resumed.headers.get("etag") !== etag) {
        throw new Error("The local resource range response does not match the requested bundle.");
      }
    } catch (error) {
      await resumed.body?.cancel().catch(() => {});
      throw error;
    }
    segmentStart = received;
    reader = resumed.body.getReader();
  }
  async function readPart() {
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
  }
  let resolveFinished;
  const finished = new Promise((resolve) => { resolveFinished = resolve; });
  async function discard() {
    if (directory) {
      await removeIncoming(directory, writable);
      directory = null;
      writable = undefined;
    }
  }
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const part = await readPart();
        if (part.done) {
          if (received !== length) {
            throw new Error("The local resource stream ended before the manifest size.");
          }
          if (writable) {
            try {
              await writable.close();
              writable = undefined;
              await incoming.move(directory, finalName);
              for await (const [name] of directory.entries()) {
                if (name.startsWith("bundle-") && name.endsWith(".bin") && name !== finalName) {
                  await directory.removeEntry(name);
                }
              }
            } catch {
              await discard();
            }
          }
          resolveFinished();
          controller.close();
          return;
        }
        received += part.value.byteLength;
        if (received > length) {
          throw new Error("The local resource stream exceeds the manifest size.");
        }
        if (writable) {
          try {
            await writable.write(part.value);
          } catch {
            await discard();
          }
        }
        onProgress(received, length);
        controller.enqueue(part.value);
      } catch (error) {
        await discard();
        await reader.cancel(error).catch(() => {});
        resolveFinished();
        controller.error(error);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
      await discard();
      resolveFinished();
    },
  }, { highWaterMark: 1 });
  return { stream, cached: false, finished };
}

async function openCachedOrNetwork(directory, finalName, fetchImpl, length, etag, version, onMiss, onProgress) {
  // Only completed bundles survive reload; an incoming file is never a cache entry.
  try {
    await directory.removeEntry(INCOMING_FILE);
  } catch (error) {
    if (error.name !== "NotFoundError") {
      return fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress);
    }
  }
  try {
    const handle = await directory.getFileHandle(finalName);
    const file = await handle.getFile();
    if (file.size === length) {
      return { stream: file.stream(), cached: true, finished: Promise.resolve() };
    }
    await directory.removeEntry(finalName);
  } catch (error) {
    if (error.name !== "NotFoundError") {
      return fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress);
    }
  }
  return fetchNetwork(fetchImpl, length, etag, version, directory, finalName, onMiss, onProgress);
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

export async function openLocalAssetStream(entries, { fetchImpl = fetch, storage = globalThis.navigator?.storage, locks = globalThis.navigator?.locks, cryptoImpl = globalThis.crypto, onMiss = () => {}, onProgress = () => {} } = {}) {
  const length = manifestLength(entries);
  let head;
  try {
    head = await fetchImpl(BUNDLE_URL, { method: "HEAD", cache: "no-store" });
  } catch {
    // A localhost server may only implement GET.
  }
  let etag = null;
  let version = null;
  if (head?.ok) {
    const advertised = responseLength(head);
    if (advertised !== null && advertised !== length) {
      throw new Error("The local resource HEAD size does not match the manifest.");
    }
    if (advertised !== null) {
      etag = strongETag(head.headers.get("etag"));
    }
    const advertisedVersion = head.headers.get("x-rally-bundle-version");
    if (/^[0-9a-f]{64}$/.test(advertisedVersion ?? "")) {
      version = advertisedVersion;
    }
  }
  if (etag && storage?.getDirectory && locks?.request && cryptoImpl?.subtle?.digest) {
    try {
      const directory = await (await storage.getDirectory()).getDirectoryHandle(CACHE_DIRECTORY, { create: true });
      const finalName = await bundleName(etag, length, cryptoImpl);
      return withCacheLock(locks, () => openCachedOrNetwork(directory, finalName, fetchImpl, length, etag, version, onMiss, onProgress), () => fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress));
    } catch {
      // Storage permission and quota failures do not prevent playing from the network.
    }
  }
  return fetchNetwork(fetchImpl, length, etag, version, null, null, onMiss, onProgress);
}
