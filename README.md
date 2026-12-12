# Rally Championship Remaster

**A modern, playable reimplementation of Mobil 1 Rally Championship (1999)**
for Windows, Linux, Linux handhelds, Android, and the [browser](#web-browser).

Mobil 1 Rally Championship (1999) is a rally game with long point-to-point
stages and cars that feel like they weigh something. This project rebuilds it
for modern hardware, including handhelds and phones, while keeping the
original's handling, physics, damage and race rules as faithfully as possible.

> **You need your own copy of the game.** This project ships the new engine
> only. The original's data files are copyrighted and are not included, so you
> must supply `RAL.EXE` and `files/` from your own copy of Mobil 1 Rally
> Championship. Copy `var/` as well if you want to carry over existing saves.

## Background

Rally Championship was developed by **Magnetic Fields (Software Design) Ltd**
and published by **Actualize Ltd** in 1999. This repository is an independent
preservation and reimplementation effort and is not affiliated with, or
endorsed by, either company or any other rights holder.

From my perspective, I want to thank Magnetic Fields for the unbelievable game
they made. As a child I would spend hours rallying on this game using only the
keyboard on my old family-PC. I always loved the long rally courses and the
handling of the cars, and I hope that I've done justice to one of my all-time
favourites.

## Download

Download the packages below from the [techiedesu fork releases](https://github.com/techiedesu/rally-championship-remaster/releases/latest).
The [novocast upstream releases](https://github.com/novocast/rally-championship-remaster/releases/latest)
are maintained separately.

| Platform | File | Install |
| --- | --- | --- |
| Windows 10/11, 64-bit | `rally-<version>-windows-x64.zip` | [Windows](#windows) |
| Linux desktop, x86-64 (Ubuntu 24.04 or later) | `rally-<version>-linux-x64.tar.gz` | [Linux](#linux-desktop) |
| Linux handhelds with PortMaster (Knulli, muOS, ROCKNIX, ArkOS, ...) | `rally-<version>-portmaster-aarch64.zip` | [Handheld](#handhelds-portmaster) |
| Android ARM64 | `rally-<version>-android-arm64.apk` | [Android](#android) |

Each release also lists a `SHA256SUMS.txt` so you can check your download.

## What's been tested

**Tested** means someone has played a race on that device with the indicated
build. An empty box means that configuration has not been verified.

| Platform | Build | Tested | Plays well |
| --- | --- | --- | --- |
| Windows 10/11 x64 | Windows zip | ☑ | ☑ |
| Ubuntu 24.04+ desktop, x86-64 | Linux tarball | ☐ | ☐ |
| Lenovo Legion Go and other Windows handhelds | Windows zip | ☐ | ☐ |
| Anbernic RG40XX-H (Knulli) | Handheld zip | ☑ | ☐ ~48 fps in a race at the default 800x600 |
| Anbernic RG35XX-H / Plus / SP / Pro, RG28XX, RG34XX (Knulli, muOS) | Handheld zip, same chip as the RG40XX-H | ☐ | ☐ |
| Anbernic RG353 / RG503 / RG405 (Knulli, ROCKNIX) | Handheld zip | ☐ | ☐ |
| Other aarch64 Linux handhelds (ArkOS and similar) | Handheld zip | ☐ | ☐ |
| Raspberry Pi 4 / 5 (64-bit Linux) | Handheld zip | ☐ | ☐ |
| Steam Deck and other x86-64 Linux PCs | Linux tarball | ☐ | ☐ |
| Xiaomi 11T, Android 16 | Android `arm64-v8a` APK from source | ☑ | ☑ |
| Windows on Arm, macOS | Not built | ☐ | ☐ |

Other aarch64 Linux devices need SDL2, an OpenGL ES 2 driver and a compatible
glibc; check the device rather than assuming that a matching CPU is enough.

For widescreen or ultrawide races, set `--window` to the desired resolution.
The view shows more of the stage on either side instead of stretching it.
Menus retain their 4:3 proportions, and the race HUD remains undistorted.

Known issues: On the handheld the analogue throttle and brake act as on/off
buttons, because Knulli accurately reports the triggers as buttons.

**Got it running on something not ticked here?** Please open an issue with
your device, the release version, and (if possible) the log file (see
[Reporting a problem](#reporting-a-problem)).

---

## Install and play

### Windows

1. Download the Windows zip from the Releases page and unzip it.
2. Copy `rally.exe`, `SDL2.dll` and the `overrides` folder into your Rally
   Championship folder, next to `RAL.EXE`.
3. Double-click `rally.exe`. It finds the game beside itself and opens the
   menus fullscreen.

Alt+Enter switches between fullscreen and a window. Your saves are kept in the
game folder's `var\` folder, as in the original. If something goes wrong, look
at `rally.log` next to `rally.exe`.
The startup videos play from your game data. Press Enter, Space or Esc to skip
them, or start with `--no-intro`.

In menus, use the arrows or WASD to navigate, Enter or Space to select, and Esc
to go back.

**Default driving keys** (custom bindings carry over with your saves;
WASD and E/Q duplicate the stock bindings only when the letter is not already assigned):

| Key | Action |
| --- | --- |
| Up or W / Down or S | Throttle / brake |
| Left or A / Right or D | Steer left / right |
| `#` or E / Right Shift or Q | Gear up / down (gear up after the countdown) |
| `'` | Handbrake |
| `;` (hold) | Reset the car to the last checkpoint |
| Return or F1 | Change camera view |
| P | Pause |
| Esc | Retire (Y / N) |
| F3 / F4 | Volume down / up |
| F12 | Screenshot |

### Linux desktop

1. Download the Linux tarball from the Releases page and unpack it
   (`tar xzf rally-<version>-linux-x64.tar.gz`).
2. Copy `rally`, the `lib` folder and the `overrides` folder into your Rally
   Championship folder, next to `RAL.EXE`.
3. In a terminal, in that folder, run `./rally`. It finds the game beside
   itself and opens the menus fullscreen.

It needs glibc 2.38 or newer (Ubuntu 24.04, Fedora 39, or anything of the
same age or newer) and brings its own SDL2. Keys, saves and `rally.log` work
as on Windows.

### Handhelds (PortMaster)

The handheld build is packaged for [PortMaster](https://portmaster.games/),
which runs on most Linux handheld firmware (Knulli, muOS, ROCKNIX, ArkOS and
others). PortMaster must already be installed on the device.

1. Unzip `rally-<version>-portmaster-aarch64.zip`. It contains
   `Rally Championship.sh` and a `rallychampionship` folder.
2. Copy both into `roms/ports/` on the SD card (on Knulli the share is usually
   `\\KNULLI\share`).
3. Copy your own game files into `roms/ports/rallychampionship/game/`:
   `RAL.EXE`, `files/` and `var/`. That's about 600 MB. Copying your `var/`
   also carries your saves across.
4. On the handheld, refresh the game list (or reboot). Then open
   **Ports → Rally Championship**.

**Controls on the handheld:**

| Button | Menus | Race |
| --- | --- | --- |
| D-pad / left stick | Move | Left stick: steer |
| R2 / L2 | | Throttle / brake |
| A | Select | Handbrake |
| B | Back | Gear up (manual gearbox) |
| X | | Gear down (manual gearbox) |
| Y | | Next camera view |
| Start | Select | Pause |
| Select | Back | Retire |
| L1 (hold) | | Reset car |
| **Select + Start** | **Quit** | **Quit** |

### Android

The [Android project](android/) builds an SDL2/GLES APK from source. It targets
`arm64-v8a` and `x86_64`; the ARM64 build was tested on a Xiaomi 11T. The build
uses JDK 17, Gradle 9.1, Android SDK 36, NDK `28.2.13676358` and CMake `3.22.1`.
Use [`android/fetch-sdl.sh`](android/fetch-sdl.sh) to fetch SDL2 before building.

Install the published test-only APK with `adb install -t rally-1.2.0-android-arm64.apk`,
then copy `RAL.EXE` and `FILES/` into
`/sdcard/Android/media/org.rally.championship/game/`. Saves go into the
adjacent `save/` directory, not into the game data.

Use the on-screen arrows, OK and ESC in menus. OK and ESC also skip the intro.
In a race, drag on the left to steer; the pedals and gear buttons are on the
right, separate from the minimap. A connected gamepad can replace the touch controls.

On the tested Mali-G77 driver, the renderer automatically works around scenery
holes caused by discarded fragments occluding later draws. On other devices
running OpenGL ES 3, a shell launcher can opt in with `RALLY_GL_LATE_DEPTH=1`
if the same issue occurs. `RALLY_GL_LATE_DEPTH=0` disables the workaround.

### Web browser

The browser build uses WebAssembly and WebGL. It needs the extracted files
from your own copy of the game: a folder containing `RAL.EXE` and `FILES/`.
The original files are not included in the web build.

Activate the Emscripten SDK (tested with 4.0.23) and install CMake and Python 3.
From the repository root, build and serve the site:

```sh
python web/build.py
python web/serve.py
```

Open <http://127.0.0.1:8000/> and select your game folder. To skip the folder
picker on your own computer, run `python web/serve.py --assets /path/to/game`
instead. The server listens only on loopback.

Press Enter or tap the start screen after loading to enable audio. Use the
fullscreen button or Alt+Enter to toggle fullscreen. Saves stay in the
current browser profile; clearing site data removes them.

### Reporting a problem

For problems that also occur upstream, open an [upstream issue](https://github.com/novocast/rally-championship-remaster/issues).
Keep the log, build version or commit SHA, device, and a screenshot or replay
if available, especially if the problem occurs only on this fork.

| Platform | Log |
| --- | --- |
| Windows / Linux desktop | `rally.log` next to `rally.exe` or `rally` |
| PortMaster | `ports/rallychampionship/log.txt` |
| Android | `/sdcard/Android/media/org.rally.championship/rally.log` |

---

## For developers and the curious

### The approach

This is an evidence-led reverse-engineering project, not a byte-matching
decompilation. The original's logic is reconstructed from measurements of the
running game, while platform-specific systems (DirectDraw, DirectSound,
DirectInput) are replaced with portable equivalents:

- **Replace** legacy Win32 and DirectX services with portable platform layers
  (SDL2, OpenGL / OpenGL ES 2, miniaudio).
- **Rewrite** the file-format parsers as clean, testable C.
- **Reconstruct faithfully** the handling model, physics, damage, AI, race
  rules and replay behaviour that make the game what it is. The original's
  quirks are kept, not "fixed".
- **Keep original assets external**, so players provide their own copy of the
  game data.

### What is in the repository

- `port/`: the game and platform code in C: the renderer, simulation, menus,
  HUD, audio and the `rally` executable, built with CMake.
- `android/`: the Gradle project and SDL2 activity for the Android build.
- `tools/formats/`: the parsers for the original's file formats (`.ro3`
  geometry, `.bun` bundles, levels, textures), used by the game and usable as
  standalone command-line tools.
- `tools/portmaster/`: the PortMaster package for Linux handhelds, and the
  script that builds it.
- `tools/device/`: a diagnostic script for handhelds.
- `tools/release.sh`: builds every release file (Windows, Linux, handheld);
  `tools/release-macos.sh` is the macOS one, run on a Mac (not released yet).
- `overrides/`: replacement art packs.

No part of the original game is included.

### Building from source

See [`port/README.md`](port/README.md). In short, on Linux (or WSL) with
CMake, Ninja, a C compiler and SDL2:

```sh
cmake -S port -B port/build -G Ninja
cmake --build port/build --target rally
```

Windows and aarch64 handheld builds are cross-compiled from Linux; the guide
covers both.

For an original Windows executable icon, set the CMake cache entry
`RALLY_ICON_SOURCE` to the path of your own `RAL.EXE`. This optional step needs
Python 3; the extracted icon stays in the build directory. It does not set a
Linux window or launcher icon.

## Licence

- **Code:** [PolyForm Noncommercial 1.0.0](LICENSE.md). Keep the copyright notices
  for novocast (upstream) and techiedesu (fork contributions) when redistributing.
- **Replacement art** in `overrides/`: [CC BY-NC 4.0](overrides/LICENSE).
- **Third-party code** in `port/third_party/` keeps its own licence
  (miniaudio and stb_image: public domain or MIT).

"Mobil 1" is a trademark of its owner, and "Rally Championship" and the
original game belong to their respective rights holders. They are used here
only to identify the game this project is compatible with.
