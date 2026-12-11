# ps2-idrive: standing notes for Claude Code

This repository is the attempt to run PlayStation 2 games on a BMW iDrive 7 head unit (the "MGU"), as an app from the [MGU Store](https://github.com/robertnisipeanu/mgu-store). It is the fourth of a family: [nes-idrive](https://github.com/clucraft/nes-idrive), [snes-idrive](https://github.com/clucraft/snes-idrive), [ps1-idrive](https://github.com/clucraft/ps1-idrive). The task itself is in [PROMPT.md](PROMPT.md). This file holds what stays true from one session to the next: the rules for the car, what is known about the head unit, and the conventions the sibling repositories follow.

The head unit is probably too slow for this. The project is built to find that out cheaply and say so plainly. Read "The gate" in PROMPT.md before building anything large.

## The car

A 2021 BMW X3 M40i (G01). It is the owner's daily driver, and the head unit also shows the reversing camera. A mistake on it costs a trip to a dealer, so every rule here has that reason behind it.

### What you may do on the head unit

- **Read only, unless the owner says yes to one named command.** Without asking, only these ten run there: `cat ls dmesg zcat grep readlink uname lsmod head hexdump`. Show any other command to the owner first and say what it changes and how to undo it.
- **Never write, create, delete or edit a file there by hand.** No remount. No kernel modules. No writes to `/sys` or `/proc`.
- **Never stop, start, restart or kill anything, and never reboot.** The unit restarts itself when a service it does not know stops, and wipes an app's data when the app's process dies.
- **Nothing is copied to the car by hand and run.** Everything this project puts on the car is installed and removed by the MGU Store, from files committed in this repository. That includes test and benchmark programs.
- **One short command at a time**, each read before the next. Stop and ask when something looks off.
- **The raw output of a probe stays out of git** (`out/` is ignored): it carries identifiers of this unit. So do the SSH key and the car's address. Ask the owner for those; never write them into a file here.
- The car is reachable only when it is awake and on the Wi-Fi. It can power-cycle in the middle of a session when it sleeps and wakes.

### What restarts, wipes or hangs a head unit

From the Store's documentation, the kit's, and other owners' cars. halflife-idrive's `docs/RECON.md`, section 9, has the sources.

1. **A crash of a program whose file name the crash handler does not know restarts the head unit.** Every executable this project ships is named in `crashNames` (it counts from the next start of the unit), the unit file keeps `LimitCORE=1` (1, not 0), and the program makes itself undumpable and turns fatal signals into a plain exit.
2. **Stopping a service the recovery manager does not know restarts the head unit.** Never make a trial unit by hand; the Store installs units and lists them.
3. **An app whose process ends unexpectedly loses its data folder, and is uninstalled the second time.** Never kill an app. Saves, memory cards and games never live in the app's data folder.
4. **Never restart `hmi.service` or `oapcontroller`.** Never stop a renderer that has an app's surface up.
5. **Never open `/dev/dri/card0`** (it is the compositor's). **Never ship a GPU driver or a Mesa of our own.** One i915 context parameter hung another owner's unit: create GPU contexts plainly, with no priority or other parameters.
6. Three head-unit starts that end within five minutes put the Store in safe mode with every tool off.
7. `ExecStartPost` and `deactivate` scripts always exit 0.
8. **Root never opens the sound device.** A root process that did left a lock behind and CarPlay stayed silent until the unit restarted. The sound device is closed before the process that has it exits.
9. A new tool's units start only after the next head-unit start. The Store then runs the tool's `check`; a unit that is not up and steady ten seconds later, or a failed check, takes the tool off again. So a check is quick and light: never a benchmark, never a game.
10. A service starts when the app connects to its socket, never at boot, and ends by itself when the app is gone.

### Rules of this project for the car

- **Parked only** is on by default, and the loader holds the game by itself when the app stops saying "parked". A speed that cannot be read counts as moving.
- **The HMI, CarPlay and the phone come first.** `Nice=10`, a `CPUQuota` that leaves the HMI its share, a `MemoryLimit`. If the HMI stutters, that is a failed test, whatever the game's frame rate.
- **Watch the heat.** The unit is cooled without a fan and nothing has loaded all four cores on it for long. Log the CPU's temperature every 15 seconds of a game or a benchmark, and hold the game at a ceiling well below the CPU's 110 C.
- **Nothing that listens on the Wi-Fi, reads a game or runs one is root.** A game is data from the internet as far as the head unit is concerned, and the emulator executes code it makes from that data.
- **Keep writes to the head unit's own storage small.** It is eMMC. Games are played from the USB stick where they are.

## What is known about the head unit

Read from this car on 2026-11-20, read-only (halflife-idrive `docs/RECON.md`, section 10), unless marked. Versions of the Store's parts change with updates: read them again before relying on them.

| | |
|---|---|
| Firmware | BMW MGU `J18_21w31.5-1-5`, variant `mgu-high`. Kernel `4.14.198-apl`, `module.sig_enforce=1`, no 32-bit emulation (other car) |
| CPU | Intel Atom A3960 @ 1.90 GHz: four cores, no hyper-threading, turbo off, governor `powersave`. SSE4.2, AES, SHA, MOVBE, POPCNT. **No AVX, AVX2, BMI or FMA** |
| Load at rest | About one and a half of the four cores are busy with only the HMI up |
| Memory | 5.5 GiB, 2.2 GB available; 3 GB zram swap. Apps are killed when memory runs low, and swap thrash froze another owner's unit for seconds |
| GPU | Intel HD Graphics 505 (`8086:5a84`, Gen9), driver i915, memory shared with the CPU. `/dev/dri/renderD128` is `crw-rw---- root:video` |
| Graphics libraries | libEGL (platforms Wayland and GBM, and the surfaceless-context extension), libGLESv2, libgbm, libdrm, libva, the `i965` DRI driver. No X11. Another owner's car: Mesa 19.0.6, OpenGL ES 3.2, EGL 1.4, **no Vulkan**. **Not known on this car: the Mesa version, and whether EGL gives a desktop OpenGL context** |
| C and C++ libraries | glibc 2.27 in `/lib`, the loader only at `/lib/ld-linux-x86-64.so.2`, no `/lib64`. libstdc++ 6.0.24 |
| Node | `/usr/bin/node` v8.16.2: ES2017, no optional chaining, no object spread |
| Screen | 1920 x 720 at 60 Hz. The HMI keeps a column on the left |
| Renderer | `mgu-render` 0.6.23 (frame files in I420 only; NV12 from 0.6.24), socket `/run/mgu-render/render.sock`. `mgu-inputgate` 1.1.0 is installed |
| Store | `mgu-deploy` 0.8.20. Tools in `/var/opt/<id>/versions/<version>` behind a `current` link; apps in `/var/opt/public/oap/oap_<uid>/`, one user each; an app's log is `/var/opt/public/oap/oap_<uid>/data/<app id>.log` |
| cgroups | Version 1 with `cpu`, `cpuacct`, `memory` only. `CPUQuota` and `MemoryLimit` hold; `TasksMax` does not |
| Sound | ALSA `plug:smartx:CarLifeMedia_CF_48_STEREO`, S16LE stereo, 48 kHz, a 64 ms buffer, group `mgu_alsa` (917). The app asks the audio manager to connect source 287 to sink 1024. No `default` device, no `aplay` |
| USB | **No HID, hidraw, evdev, joydev or xpad in the kernel, and no way to add one.** A pad is listed on the bus and nothing more. Raw USB works through usbfs: `/dev/bus/usb/<bus>/<dev>`, `crw-rw---- root:mgu_usb` (909). A hub works |
| USB stick | Mounted by the car at `/media/<label or volume serial>`, **read-only**, exFAT through the Tuxera driver, every file readable by everyone, names matched without regard to case |
| Storage | Root is read-only ext4. `/var/opt` is writable: a 36 GiB partition of the eMMC, with quotas. Free space has never been read (`df` needs the owner's OK). `/dev/shm`, `/run`, `/tmp` are memory |
| Temperature | No thermal zone. `hwmon0` (`coretemp`) read 54 to 57 C at rest and names 110 C as its limit |
| Users and groups | `nobody` 65534, `video` 44, `mgu_usb` 909, `mgu_wayland` 911, `mgu_alsa` 917 |

What has run on this car, in the sibling projects:

- **NES app and its loader** (2026-11-19 and 20): installed by the Store, an Xbox One S pad on a cable played, a game came from a phone, sound was heard.
- **Plex client**: video through the renderer's frame file, sound through the SmartXbar route.
- **Half-Life** (2026-11-20): a native program as a Store tool, as `nobody`. 1280 x 480 from a software renderer at its cap of 30 frames a second on about half a core, 100 MB, 50 to 53 C, sound without a gap, the Xbox pad read. Two minutes of play; nothing longer.
- **SNES and PS1**: on a PC only, as their READMEs of 2026-12-09 say. Ask the owner whether that has changed. The PS1 loader's self-check figure from the car would be the best single number this project could have.

## Where things are in the sibling repositories

Clone them next to this one and read them before writing anything: most of this project already exists there.

| What | Where |
|---|---|
| The whole shape to copy: app, loader, emulator as a program of its own, Store package, tests, tools | `ps1-idrive`: `README.md`, `loader/README.md`, `core/ps1_core.c` (the packets), `core/build.js`, `mgu-repo.json`, `loader/component.json`, `loader/systemd/` |
| Games from a phone: the QR code, the page, its firewall rule | `ps1-idrive`: `loader/page.js`, `loader/nft.js`, `loader/unzip.js`, `app/phone.js`, `app/qr.js` |
| Games from a USB stick, what counts as a game, the library's folders | `ps1-idrive`: `loader/games.js` |
| The Xbox pad through usbfs | `ps1-idrive`: `loader/pad.js`, `loader/src/ps1-usbpipe/main.go`, `app/pad.js`, `tools/pad-try.js`. The longer account is in `snes-idrive`'s `loader/README.md` |
| Sound | `ps1-idrive`: `loader/src/ps1-sound/main.go`, `loader/sound.js`, `app/sound.js`, `app/caraudio.js` |
| A native glibc program on this car, the frame file, a thermal and frame-rate log, the read-only probe | `halflife-idrive`: `docs/RECON.md`, `docs/STATUS.md`, `docs/BUILD.md`, `tools/probe/`, `port/engine/platform/mgu/` (`vid_mgu.c`, `mgvf.h`, `snd_mgu.c`), `native/clucraft-halflife/service.js` |
| The kit copy that can show video from a frame file | `halflife-idrive` and `plex-idrive`: `kit/` and `kit/UPSTREAM.json` |
| The app kit and its PC emulator | [cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) |
| The Store's rules for a source repository | [robertnisipeanu/mgu-store](https://github.com/robertnisipeanu/mgu-store): `README.md`, `docs/PUBLISHING.md`, `native/mgu-render/` |

## Conventions

- **Names.** App `clucraft_ps2`, tool `clucraft-ps2-loader`, socket `/run/clucraft-ps2-loader.sock`, folder `/var/opt/clucraft-ps2-loader`, programs `ps2-core`, `ps2-usbpipe`, `ps2-sound`, port 8496 (NES 8493, SNES 8494, PS1 8495), the USB stick's folder `ps2`. Pick a `loggingId` no sibling uses (SNES has `OACA`, PS1 `OACB`). Everything installs beside the other three and touches none of them.
- **No game and no BIOS in git, ever**, nor in anything this repository builds. The BIOS files are the owner's own dumps, from consoles he had; they lie in a folder on the PC outside this repository and are read where they are, and which of them is used is the owner's word. Claude Code never downloads or fetches one. (Changed at the owner's word on 2026-12-11. Before, this read: "A PS2 BIOS is never downloaded; the owner dumps it from his own console.") `.gitignore` keeps disc images out. The one exception is a test program written for this project.
- **Licences.** This project's own code is MIT, as in the siblings. An emulator binary is under its own licence (GPL for the PCSX2 family); `NOTICE` lists every part, and the complete source of every shipped binary is this repository with its pinned submodules and its build script. Check each licence in the source itself, at the commit you pin.
- **Say where a thing has run.** Every claim in the README and in `docs/STATUS.md` says "on the PC" or "on the car, on this date". Nothing is called working because it should work.
- **`docs/STATUS.md`** is kept current: what works, what is untested on the car, open questions, decisions made for the owner to overrule.
- **Tests** run on the PC's Node and on Node 8.17 (`npm test`, `npm run test:node8`), with stand-ins for the emulator, the firewall program, the gamepad's reader and the sound's player, as in ps1-idrive's `test/`.
- **Builds are repeatable**: pinned commits, two builds give the same bytes, and a `--check` says whether a committed binary is what the source gives.
- **Committed binaries.** The Store installs a tool from files in the repository, so built programs are committed. The repository's tarball may not exceed 64 MiB.
- **Git.** Commit locally as you go. Ask before every push. The repository stays private until the owner says otherwise (the Store needs it public, or a token, before it can install from it).
- **Plain language** in everything a person reads, in the manner of the siblings' READMEs.

## The PC

Windows 11 with WSL2 (Ubuntu) as the only distribution. Docker Engine runs inside WSL; there is no Docker Desktop. Git and the GitHub CLI (signed in as `clucraft`) are on the Windows side. ps1-idrive builds its emulator with zig (`pip install --target .cache/py14 ziglang==0.14.1`) and its two small programs with Go. Check what is there before the first build and say what is missing.
