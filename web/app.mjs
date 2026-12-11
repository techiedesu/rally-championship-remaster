import { planGameFiles } from "./assets.mjs";

const folderInput = document.querySelector("#game-folder");
const launchButton = document.querySelector("#launch");
const reloadButton = document.querySelector("#reload");
const canvas = document.querySelector("#canvas");
const selection = document.querySelector("#selection");
const status = document.querySelector("#status");
const progress = document.querySelector("#progress");
const output = document.querySelector("#output");

let plan;
let state = "waiting";
const lines = [];

function report(message) {
  status.textContent = message;
}

function log(...parts) {
  lines.push(parts.join(" "));
  if (lines.length > 120) {
    lines.shift();
  }
  output.textContent = lines.join("\n");
  output.scrollTop = output.scrollHeight;
}

function fail(error) {
  if (state === "failed") {
    return;
  }
  state = "failed";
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
  progress.hidden = false;
  progress.max = selected.totalBytes || selected.files.length;
  progress.value = 0;

  let stagedBytes = 0;
  let lastReportedBytes = 0;
  for (const [index, entry] of selected.files.entries()) {
    makeParentDirectories(FS, entry.path, directories);
    FS.writeFile(entry.path, new Uint8Array(await entry.file.arrayBuffer()), { canOwn: true });
    stagedBytes += entry.file.size;
    const count = index + 1;
    if (count === 1 || count === selected.files.length || count % 32 === 0 || stagedBytes - lastReportedBytes >= 8 * 1024 * 1024) {
      lastReportedBytes = stagedBytes;
      progress.value = selected.totalBytes ? stagedBytes : count;
      report(`Loading local files: ${count}/${selected.files.length} (${(stagedBytes / 1048576).toFixed(1)} / ${(selected.totalBytes / 1048576).toFixed(1)} MiB)`);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  progress.hidden = true;
}

async function launch() {
  if (state !== "ready" || !plan) {
    return;
  }
  state = "loading";
  folderInput.disabled = true;
  launchButton.disabled = true;
  report("Loading game engine…");

  try {
    const { default: createRallyModule } = await import("./game/rally.js");
    const module = await createRallyModule({
      canvas,
      noInitialRun: true,
      print: (...parts) => log(...parts),
      printErr: (...parts) => log(...parts),
      onExit: (code) => {
        if (state !== "failed") {
          state = "exited";
          report(code === 0 ? "Game exited. Reload to select and play again." : `Game exited with code ${code}. Check the output below, then reload.`);
          progress.hidden = true;
        }
      },
      onAbort: (reason) => fail(reason),
    });
    if (state === "failed") {
      return;
    }
    report("Preparing your local game files…");
    await stageFiles(module.FS, plan);
    state = "playing";
    report("Playing. Click the game or press Tab to focus it; reload to choose another folder.");
    canvas.focus();
    module.callMain(["--assets", "/rally-data", "--user-dir", "/rally-user", "--window", "800x600", "--windowed", "--no-vsync"]);
  } catch (error) {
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
}
