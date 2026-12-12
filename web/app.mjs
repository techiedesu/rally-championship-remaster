import { planGameFiles, streamedGameFiles } from "./assets.mjs";
import { openLocalAssetStream } from "./asset-cache.mjs";

const folderInput = document.querySelector("#game-folder");
const launchButton = document.querySelector("#launch");
const reloadButton = document.querySelector("#reload");
const canvas = document.querySelector("#canvas");
const selection = document.querySelector("#selection");
const status = document.querySelector("#status");
const progress = document.querySelector("#progress");
const output = document.querySelector("#output");
const percent = document.querySelector("#percent");

let plan;
let state = "waiting";
const local = document.body.hasAttribute("data-local-assets");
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

function fail(error) {
  if (state === "failed") {
    return;
  }
  showPhase("failed");
  const message = error instanceof Error ? error.message : String(error);
  report(`Could not launch: ${message}`);
  log(message);
  folderInput.disabled = true;
  launchButton.disabled = true;
  progress.hidden = true;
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
  FS.mkdir("/rally-user");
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
    makeParentDirectories(FS, entry.path, directories);
    FS.writeFile(entry.path, new Uint8Array(await entry.file.arrayBuffer()), { canOwn: true });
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

async function localPlan() {
  const manifest = await fetch("./local-assets.json", { cache: "no-store" });
  if (!manifest.ok) {
    throw new Error("Cannot read local game resources.");
  }
  const entries = await manifest.json();
  let lastDisplayed = 0;
  const source = await openLocalAssetStream(entries, {
    onMiss: (totalBytes) => {
      document.body.dataset.installer = "active";
      progress.max = totalBytes;
      progress.value = 0;
      percent.textContent = "0%";
      report("Installing original game data");
    },
    onProgress: (received, totalBytes) => {
      if (received - lastDisplayed >= 4 * 1024 * 1024 || received === totalBytes) {
        lastDisplayed = received;
        progress.value = received;
        percent.textContent = `${Math.floor(received * 100 / totalBytes)}%`;
      }
    },
  });
  const resources = streamedGameFiles(entries, source.stream);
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
  report("Starting game engine");

  let selected;
  try {
    const { default: createRallyModule } = await import("./game/rally.js");
    const module = await createRallyModule({
      canvas,
      noInitialRun: true,
      print: (...parts) => log(...parts),
      printErr: (...parts) => log(...parts),
      onExit: (code) => {
        if (state !== "failed") {
          showPhase("exited");
          output.textContent = lines.join("\n");
          report(code === 0 ? "Game exited. Reload to play again." : `Game exited with code ${code}.`);
        }
      },
      onAbort: (reason) => fail(reason),
    });
    if (state === "failed") {
      return;
    }
    selected = local ? await localPlan() : plan;
    await stageFiles(module.FS, selected);
    if (local) {
      await selected.finish();
    }
    showPhase("playing");
    delete document.body.dataset.installer;
    canvas.focus();
    const args = ["--assets", "/rally-data", "--user-dir", "/rally-user", "--window", `${Math.max(1, canvas.clientWidth)}x${Math.max(1, canvas.clientHeight)}`, "--windowed"];
    if (local) {
      args.push("--no-intro");
    }
    module.callMain(args);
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
window.addEventListener("keydown", (event) => {
  if (state === "playing" && document.activeElement === canvas && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(event.key)) {
    event.preventDefault();
  }
}, { capture: true });

if (window.location.protocol === "file:") {
  report("This page must be served from localhost. Run python web/serve.py and open the URL it prints.");
  folderInput.disabled = true;
} else if (local) {
  showPhase("ready");
  void launch();
}
