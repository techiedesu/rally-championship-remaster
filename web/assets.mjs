const EXCLUDED_EXTENSIONS = /\.(?:log|exe|dll|com|bat|cmd|ps1|sh|msi|scr|so|dylib)$/i;

function unsafeComponent(part) {
  if (!part || part === "." || part === ".." || part.includes("\\") || part.includes(":")) {
    return true;
  }
  for (let index = 0; index < part.length; index++) {
    const code = part.charCodeAt(index);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}
const EXCLUDED_NAMES = new Set(["thumbs.db", "desktop.ini", ".ds_store"]);

function pathComponents(relativePath) {
  if (!relativePath) {
    throw new Error("This browser did not provide folder-relative paths. Choose a folder with a browser that supports directory uploads.");
  }
  const components = relativePath.split("/");
  if (components.length < 2 || components.some(unsafeComponent)) {
    throw new Error(`Unsafe folder-relative path: ${relativePath}`);
  }
  return components;
}

function isExcluded(components) {
  return components.some((part) => part.startsWith(".") || part.toLowerCase() === "__macosx") ||
    EXCLUDED_NAMES.has(components.at(-1).toLowerCase()) || EXCLUDED_EXTENSIONS.test(components.at(-1));
}

export function planGameFiles(fileList) {
  let folder;
  let imageCount = 0;
  let assetCount = 0;
  let skippedCount = 0;
  let totalBytes = 0;
  const files = [];
  const paths = new Map();
  const filePaths = new Set();

  for (const file of fileList) {
    const components = pathComponents(file.webkitRelativePath);
    if (folder === undefined) {
      folder = components[0];
    } else if (folder !== components[0]) {
      throw new Error("Select one extracted game folder, not multiple folders.");
    }

    const relative = components.slice(1);
    const top = relative[0].toLowerCase();
    let destination;
    if (relative.length === 1 && top === "ral.exe") {
      destination = "/rally-data";
      imageCount++;
      if (file.size === 0) {
        throw new Error("RAL.EXE is empty. Choose the extracted game folder from your own copy.");
      }
    } else if (relative.length > 1 && top === "files" && !isExcluded(relative)) {
      destination = "/rally-data";
      assetCount++;
    } else if (relative.length > 1 && top === "var" && !isExcluded(relative)) {
      destination = "/rally-user";
    } else {
      skippedCount++;
      continue;
    }

    let path = destination;
    for (const part of relative) {
      path += `/${part}`;
      const key = path.toLowerCase();
      const previous = paths.get(key);
      if (previous !== undefined && previous !== path) {
        throw new Error(`The folder has names that differ only by case: ${previous} and ${path}`);
      }
      paths.set(key, path);
    }
    const key = path.toLowerCase();
    if (filePaths.has(key)) {
      throw new Error(`The folder contains a duplicate path: ${path}`);
    }
    filePaths.add(key);
    files.push({ file, path: key });
    totalBytes += file.size;
  }

  if (imageCount !== 1 || assetCount === 0) {
    throw new Error("Choose the extracted game folder containing RAL.EXE and a non-empty FILES/ directory (VAR/ is optional). ISO and ZIP files cannot be opened here.");
  }

  return { folder, files, assetCount, skippedCount, totalBytes };
}

export function streamedGameFiles(entries, stream) {
  const reader = stream.getReader();
  let chunk = new Uint8Array();
  let offset = 0;
  let next = 0;
  let finished = false;

  async function consume(index, copy) {
    let remaining = entries[index][1];
    const result = copy ? new Uint8Array(remaining) : null;
    while (remaining > 0) {
      if (offset === chunk.length) {
        const part = await reader.read();
        if (part.done) {
          throw new Error(`Local resource stream ended while reading ${entries[index][0]}.`);
        }
        chunk = part.value;
        offset = 0;
      }
      const count = Math.min(remaining, chunk.length - offset);
      if (result) {
        result.set(chunk.subarray(offset, offset + count), result.length - remaining);
      }
      offset += count;
      remaining -= count;
    }
    return result?.buffer;
  }

  async function read(index) {
    if (finished || index < next) {
      throw new Error("Local resource stream is out of order.");
    }
    let result;
    for (; next <= index; next++) {
      result = await consume(next, next === index);
    }
    return result;
  }

  async function finish() {
    if (finished) {
      return;
    }
    for (; next < entries.length; next++) {
      await consume(next, false);
    }
    if (offset < chunk.length) {
      throw new Error("Local resource stream contains bytes beyond the manifest.");
    }
    while (true) {
      const part = await reader.read();
      if (part.done) {
        finished = true;
        return;
      }
      if (part.value.byteLength !== 0) {
        throw new Error("Local resource stream contains bytes beyond the manifest.");
      }
    }
  }

  return {
    files: entries.map(([path, size], index) => ({
      webkitRelativePath: `Local/${path}`,
      size,
      arrayBuffer: () => read(index),
    })),
    finish,
    cancel: (reason) => reader.cancel(reason),
  };
}
