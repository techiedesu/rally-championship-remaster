import assert from "node:assert/strict";
import test from "node:test";
import { planGameFiles } from "./assets.mjs";

function localFile(path, size = 4) {
  return { webkitRelativePath: path, size };
}

test("normalizes mixed-case game data paths for MEMFS and excludes unrelated files", () => {
  const image = localFile("My Game/rAl.ExE", 50);
  const texture = localFile("My Game/FiLeS/Tracks/ROAD.TEX", 100);
  const save = localFile("My Game/vAr/RAL.DAT", 20);
  const plan = planGameFiles([
    image,
    texture,
    save,
    localFile("My Game/RALLY.LOG"),
    localFile("My Game/profiles/unrelated.cfg"),
    localFile("My Game/FILES/tools/installer.EXE"),
    localFile("My Game/FILES/.DS_Store"),
  ]);
  assert.deepEqual(plan.files, [
    { file: image, path: "/rally-data/ral.exe" },
    { file: texture, path: "/rally-data/files/tracks/road.tex" },
    { file: save, path: "/rally-user/var/ral.dat" },
  ]);
  assert.equal(plan.assetCount, 1);
  assert.equal(plan.skippedCount, 4);
  assert.equal(plan.totalBytes, 170);
});

test("does not mistake files from a nested installation or an empty FILES folder for the required root", () => {
  assert.throws(() => planGameFiles([
    localFile("Picked/Archive/RAL.EXE"),
    localFile("Picked/Archive/FILES/TRACK.DAT"),
  ]), /containing RAL.EXE/);
  assert.throws(() => planGameFiles([
    localFile("Picked/RAL.EXE"),
    localFile("Picked/FILES/.DS_Store"),
  ]), /non-empty FILES/);
});

test("rejects traversal and case-colliding paths before staging into MEMFS", () => {
  assert.throws(() => planGameFiles([
    localFile("Picked/RAL.EXE"),
    localFile("Picked/FILES/../outside.bin"),
  ]), /Unsafe folder-relative path/);
  assert.throws(() => planGameFiles([
    localFile("Picked/RAL.EXE"),
    localFile("Picked/FILES/A/TEX.BIN"),
    localFile("Picked/files/a/OTHER.BIN"),
  ]), /names that differ only by case/);
  assert.throws(() => planGameFiles([
    localFile("Picked/RAL.EXE"),
    localFile("Picked/FILES/A\\TEX.BIN"),
  ]), /Unsafe folder-relative path/);
});
