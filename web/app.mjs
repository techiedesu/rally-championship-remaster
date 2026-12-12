import { planGameFiles, streamedGameFiles } from "./assets.mjs";
import { manifestLength, openLocalAssetStream } from "./asset-cache.mjs";

const folderInput = document.querySelector("#game-folder");
const launchButton = document.querySelector("#launch");
const reloadButton = document.querySelector("#reload");
const enterButton = document.querySelector("#game-enter");
const canvas = document.querySelector("#canvas");
const fullscreenButton = document.querySelector("#fullscreen");
const screen = canvas.parentElement;
const mobileScreen = matchMedia("(pointer: coarse)");
fullscreenButton.hidden = !document.fullscreenEnabled;
const selection = document.querySelector("#selection");
const status = document.querySelector("#status");
const progress = document.querySelector("#progress");
const output = document.querySelector("#output");
const percent = document.querySelector("#percent");

let plan;
let prepared;
let enterHeld = false;
let state = "waiting";
const local = document.body.hasAttribute("data-local-assets");
const assetMode = local && new URLSearchParams(location.search).get("mode");
const quick = assetMode === "quick";
const packNames = quick ? ["core", "level41"] : [""];
const sizeFormat = new Intl.NumberFormat("ru", { maximumFractionDigits: 1 });
const lines = [];

function report(message) {
  status.textContent = message;
}


function showPhase(phase) {
  state = phase;
  document.body.dataset.phase = phase;
}
function log(...parts) {
  lines.push(parts.join(" "));
  if (lines.length > 120) {
    lines.shift();
  }
  if (state !== "playing") {
    output.textContent = lines.join("\n");
    output.scrollTop = output.scrollHeight;
  }
}

function startGame() {
  if (state !== "armed") {
    return;
  }
  const module = prepared;
  prepared = undefined;
  enterButton.hidden = true;
  showPhase("playing");
  canvas.focus();
  const args = ["--assets", "/rally-data", "--user-dir", "/rally-user", "--window", `${Math.max(1, canvas.clientWidth)}x${Math.max(1, canvas.clientHeight)}`, "--windowed"];
  if (quick) {
    args.push("--stage", "LEVEL41", "--car", "12", "--gearbox", "2", "--no-save");
  }
  try {
    module.callMain(args);
    if (mobileScreen.matches && document.fullscreenEnabled && !document.fullscreenElement) {
      toggleFullscreen();
    }
  } catch (error) {
    fail(error);
  }
}

function fail(error) {
  if (state === "failed") {
    return;
  }
  showPhase("failed");
  const message = error instanceof Error ? error.message : String(error);
  report(local ? `Не удалось запустить игру: ${message}` : `Could not launch: ${message}`);
  log(message);
  folderInput.disabled = true;
  launchButton.disabled = true;
  progress.hidden = true;
}

let releaseProfile;

function claimProfile() {
  if (!navigator.locks) {
    return Promise.resolve(true);
  }
  return new Promise((resolve, reject) => {
    navigator.locks.request("rally1999-profile", { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(false);
        return;
      }
      return new Promise((release) => {
        releaseProfile = release;
        resolve(true);
      });
    }).catch(reject);
  });
}

async function restoreProfile(FS) {
  const dir = "/rally-user";
  const warning = document.querySelector("#profile-warning");
  FS.mkdir(dir);
  let mounted = false;
  try {
    const writable = await claimProfile();
    FS.mount(FS.filesystems.IDBFS, { autoPersist: writable }, dir);
    mounted = true;
    await new Promise((resolve, reject) => {
      FS.syncfs(true, (error) => error ? reject(error) : resolve());
    });
    if (!writable) {
      warning.textContent = "Профиль открыт в другой вкладке. Здесь изменения не сохраняются.";
      warning.hidden = false;
    }
  } catch (error) {
    if (mounted) {
      FS.unmount(dir);
    }
    releaseProfile?.();
    releaseProfile = undefined;
    warning.textContent = "Хранилище браузера недоступно. Сохранения останутся в этом сеансе.";
    warning.hidden = false;
    console.warn("Could not restore the game profile", error);
  }
}

function makeParentDirectories(FS, path, known) {
  const components = path.split("/");
  let directory = "";
  for (let index = 1; index < components.length - 1; index++) {
    directory += `/${components[index]}`;
    if (!known.has(directory)) {
      FS.mkdir(directory);
      known.add(directory);
    }
  }
}

async function stageFiles(FS, selected) {
  const directories = new Set();
  FS.mkdir("/rally-data");
  if (quick) {
    FS.mkdir("/rally-user");
  } else {
    await restoreProfile(FS);
  }
  const hasProfile = FS.readdir("/rally-user").some((name) => name !== "." && name !== "..");
  directories.add("/rally-data");
  directories.add("/rally-user");
  if (!local) {
    progress.max = selected.totalBytes;
    progress.value = 0;
    percent.textContent = "0%";
    report("Loading game resources");
  }

  let stagedBytes = 0;
  let lastReportedBytes = 0;
  for (const [index, entry] of selected.files.entries()) {
    if (!hasProfile || !entry.path.startsWith("/rally-user/")) {
      makeParentDirectories(FS, entry.path, directories);
      FS.writeFile(entry.path, new Uint8Array(await entry.file.arrayBuffer()), { canOwn: true });
    }
    stagedBytes += entry.file.size;
    const count = index + 1;
    if (count === 1 || count === selected.files.length || count % 32 === 0 || stagedBytes - lastReportedBytes >= 8 * 1024 * 1024) {
      lastReportedBytes = stagedBytes;
      if (!local) {
        progress.value = stagedBytes;
        percent.textContent = `${Math.floor(stagedBytes * 100 / selected.totalBytes)}%`;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}

async function localManifest(name) {
  const query = name ? `?pack=${name}` : "";
  const manifest = await fetch(`./local-assets.json${query}`, { cache: "no-store" });
  if (!manifest.ok) {
    throw new Error("Список игровых файлов недоступен.");
  }
  const entries = await manifest.json();
  const version = manifest.headers.get("x-rally-bundle-version");
  if (name && !version) {
    throw new Error("Версия мини-пакета недоступна. Обновите страницу.");
  }
  return { name, query, entries, length: manifestLength(entries), version };
}

async function localPlan(packs) {
  const total = packs.reduce((sum, pack) => sum + pack.length, 0);
  const displayStep = Math.min(4 * 1024 * 1024, Math.ceil(total / 100));
  let base = 0;
  let lastDisplayed = 0;
  let index = 0;
  let reader;
  let canceled = false;
  progress.max = total;
  progress.value = 0;
  percent.textContent = "0%";
  function display(received) {
    if (received - lastDisplayed >= displayStep || received === total) {
      lastDisplayed = received;
      progress.value = received;
      percent.textContent = `${Math.floor(received * 100 / total)}%`;
    }
  }
  const stream = new ReadableStream({
    async pull(controller) {
      while (index < packs.length) {
        const pack = packs[index];
        if (!reader) {
          const source = await openLocalAssetStream(pack.entries, {
            bundleUrl: `./local-assets.bin${pack.query}`,
            cacheScope: pack.name || undefined,
            expectedVersion: pack.version,
            onMiss: () => {
              document.body.dataset.installer = "active";
              report("Установка игровых файлов…");
            },
            onProgress: (received) => display(base + received),
          });
          reader = source.stream.getReader();
          if (canceled) {
            await reader.cancel();
            return;
          }
        }
        const result = await reader.read();
        if (canceled) {
          return;
        }
        if (!result.done) {
          controller.enqueue(result.value);
          return;
        }
        reader.releaseLock();
        reader = undefined;
        base += pack.length;
        display(base);
        index++;
      }
      controller.close();
    },
    cancel(reason) {
      canceled = true;
      return reader?.cancel(reason);
    },
  }, { highWaterMark: 0 });
  const resources = streamedGameFiles(packs.flatMap(({ entries }) => entries), stream);
  try {
    return { ...planGameFiles(resources.files), finish: resources.finish, cancel: resources.cancel };
  } catch (error) {
    await resources.cancel().catch(() => {});
    throw error;
  }
}

async function launch() {
  if (state !== "ready") {
    return;
  }
  showPhase("loading");
  folderInput.disabled = true;
  launchButton.disabled = true;
  if (!local) {
    progress.removeAttribute("value");
  }
  report(local ? "Подготовка игры…" : "Starting game engine");

  let selected;
  try {
    const [{ default: createRallyModule }, packs] = await Promise.all([
      import("./game/rally.js"),
      local ? Promise.all(packNames.map(localManifest)) : null,
    ]);
    const module = await createRallyModule({
      canvas,
      noInitialRun: true,
      print: (...parts) => log(...parts),
      printErr: (...parts) => log(...parts),
      onExit: (code) => {
        if (state !== "failed") {
          showPhase("exited");
          output.textContent = lines.join("\n");
          if (local) {
            if (document.fullscreenElement) {
              void document.exitFullscreen().catch(() => {});
            }
            report(code === 0 ? (quick ? "Заезд завершён." : "Игра завершена.") : `Игра завершилась с ошибкой (${code}).`);
          } else {
            report(code === 0 ? "Game exited. Reload to play again." : `Game exited with code ${code}.`);
          }
        }
      },
      onAbort: (reason) => fail(reason),
    });
    if (state === "failed") {
      return;
    }
    selected = local ? await localPlan(packs) : plan;
    await stageFiles(module.FS, selected);
    if (local) {
      await selected.finish();
    }
    prepared = module;
    showPhase("armed");
    delete document.body.dataset.installer;
    report("Установка завершена.");
    enterButton.hidden = false;
    enterButton.focus();
    window.dispatchEvent(new Event("rally-shell-prepared"));
  } catch (error) {
    if (selected?.cancel) {
      await selected.cancel().catch(() => {});
    }
    fail(error);
  }
}


folderInput.addEventListener("change", () => {
  plan = undefined;
  state = "waiting";
  launchButton.disabled = true;
  selection.textContent = "";
  try {
    if (!folderInput.files || folderInput.files.length === 0) {
      report("Choose your extracted game folder to continue.");
      return;
    }
    plan = planGameFiles(folderInput.files);
    selection.textContent = `${plan.folder}: RAL.EXE, ${plan.assetCount} game data files, ${(plan.totalBytes / 1048576).toFixed(1)} MiB total. ${plan.skippedCount} unrelated files skipped. Saves in VAR/ are imported when present.`;
    state = "ready";
    launchButton.disabled = false;
    report("Folder ready. Select Launch game to load it locally.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report(message);
    log(message);
  }
});

launchButton.addEventListener("click", () => {
  void launch();
});
reloadButton.addEventListener("click", () => {
  window.location.reload();
});
canvas.addEventListener("pointerdown", () => canvas.focus());
enterButton.addEventListener("click", startGame);
function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch((error) => console.warn("Could not exit fullscreen", error));
    return;
  }
  screen.requestFullscreen().then(() => {
    const orientation = window.screen.orientation;
    if (mobileScreen.matches && orientation?.lock) {
      return orientation.lock("landscape").catch(() => {
        // Browsers without orientation lock show the rotate hint in portrait.
      });
    }
  }).catch((error) => console.warn("Could not enter fullscreen", error));
}

fullscreenButton.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", () => {
  const active = document.fullscreenElement === screen;
  fullscreenButton.setAttribute("aria-pressed", String(active));
  fullscreenButton.title = active ? "Выйти: Alt+Enter. Esc в игре: Alt+Insert." : "На весь экран (Alt+Enter)";
  const keyboard = navigator.keyboard;
  if (!active) {
    keyboard?.unlock();
  } else if (keyboard?.lock) {
    void keyboard.lock(["Escape"]).then(() => {
      if (document.fullscreenElement === screen) {
        fullscreenButton.title = "Выйти: Alt+Enter или удерживайте Esc. Короткий Esc — в игре.";
      }
    }).catch(() => {});
  }
  if (state === "playing") {
    canvas.focus();
  }
});
window.addEventListener("keydown", (event) => {
  if (state === "playing" && document.fullscreenEnabled && event.altKey && event.key === "Enter") {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) {
      toggleFullscreen();
    }
    return;
  }
  if (event.key === "Enter" && ((!event.altKey && state === "armed") || enterHeld)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!enterHeld && !event.repeat) {
      enterHeld = true;
      startGame();
    }
    return;
  }
  if (state === "playing" && document.activeElement === canvas && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(event.key)) {
    event.preventDefault();
  }
}, { capture: true });
window.addEventListener("keyup", (event) => {
  if (enterHeld && event.key === "Enter") {
    enterHeld = false;
    event.stopImmediatePropagation();
  }
}, { capture: true });

if (window.location.protocol === "file:") {
  report("This page must be served from localhost. Run python web/serve.py and open the URL it prints.");
  folderInput.disabled = true;
} else if (local) {
  if (quick || assetMode === "full") {
    document.querySelector("#mode-retry").href = `?mode=${assetMode}`;
    showPhase("ready");
    void launch();
  } else {
    for (const [mode, bytes] of [["quick", document.body.dataset.quickBytes], ["full", document.body.dataset.fullBytes]]) {
      if (bytes) {
        document.querySelector(`#${mode}-size`).textContent = ` · ${sizeFormat.format(Number(bytes) / 1048576)} МиБ`;
      }
    }
    showPhase("choosing");
  }
}
