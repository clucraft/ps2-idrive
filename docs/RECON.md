# Recon: PS2 on the iDrive 7 head unit

Phase 0 of the project. What is known before any emulator is built, where each fact comes from, and what is still a guess. Written on 2026-12-11, on the PC. **Nothing of this project has run on the car, and nothing has been built.**

Every fact carries one of these marks:

| Mark | Meaning |
|---|---|
| **[car]** | Read from the owner's head unit, read-only, by a sibling project. The date and the project are given. |
| **[owner]** | The owner reports it from this car. |
| **[other car]** | Another owner documented it from another car, with other firmware. |
| **[code]** | What source code does, at the commit named. It says what the author meant, not that it ran on a head unit. |
| **[doc]** | A README or a protocol document says so. |
| **[pc]** | Checked on the build PC on 2026-12-11. |
| **[guess]** | Inference. Needs a measurement. |

## 1. What was read

| Repository | Commit | Where |
|---|---|---|
| clucraft/ps1-idrive | `3f2058f` (2026-12-11) **plus the owner's uncommitted work of the same day** (loader 0.2.1: the disk's limit for a user) | `../ps1-idrive` |
| clucraft/halflife-idrive | `b72bda5` (2026-11-20) | `../halflife-idrive` |
| clucraft/nes-idrive, snes-idrive, plex-idrive | their heads of 2026-12-11 | beside this repository |
| cauliflowermossgrape/idrive7-apps (the kit) | `64486c5` (what ps1-idrive vendors) and `3fed142` (head, 2026-12-10) | `../ps1-idrive/vendor`, `.cache/ref` |
| M850i-amn/idrive7-apps (the kit copy with video) | `0dfa583`, as halflife-idrive and plex-idrive carry it in `kit/` | `../halflife-idrive/kit` |
| robertnisipeanu/mgu-store | `946fb5f` (2026-12-11): `docs/PUBLISHING.md`, `deploy/README.md`, `native/mgu-render/PROTOCOL.md` | `.cache/ref` |
| torvalds/linux | tag `v6.12`: `drivers/hid/hid-playstation.c`, `hid-ids.h` | `.cache/ref` |
| The emulators | see section 9 | `.cache/ref` |

`.cache/` is ignored by git. Nothing from these repositories is in this one yet, except three probe scripts (section 11).

## 2. The build PC [pc]

- Windows 11; Ryzen 7 9800X3D (16 threads, 47 GB visible to WSL). WSL2 with Ubuntu 26.04.1 (kernel 6.18), Docker Engine 29.8.1 inside it.
- On the Windows side: Node 24.5, Python 3.12.8, Go 1.26.5, git 2.45, the GitHub CLI signed in as `clucraft`, usbipd-win 5.3.0 (hands a USB pad to WSL).
- zig 0.14.1 is in ps1-idrive's `.cache/py14`: its C++ compiler is clang 19.1.7 and it knows glibc 2.27 as a target. PyPI has zig up to 0.17.1 should a newer C++ library be needed.
- **Missing in WSL itself:** gcc, clang, cmake, ninja, go. Nothing is missing that a container or zig does not bring; Phase 1 builds in a container or with zig, as the siblings do.
- Disk: 143 GB free on `C:`, 924 GB free in WSL.

## 3. The head unit

CLAUDE.md has the table of what is known (read on 2026-11-20 by halflife-idrive, [car] unless marked there). This section adds only what CLAUDE.md does not have, or what changed since.

### New since the brief was written

| Fact | Source |
|---|---|
| **The data disk lets the user `nobody` hold 400,000 KiB (about 390 MB) in all.** `/var/opt` is mounted with user and group quotas. NES, SNES and PS1 games, Half-Life's saves and anything this project keeps as `nobody` count towards the same limit. One PS1 game of 303 MB and its saves already hold 312 MB of it | [car] 2026-12-11, ps1-idrive `README.md` and `loader/README.md` ("The room a head unit has for it"); a second PS1 game was refused half way with `EDQUOT` |
| ps1-idrive is on the car since 2026-12-09 (app and loader 0.1, then 0.2.0). A game of the owner's was sent from a phone, saved, and **started by the emulator**: its memory card and its saved place are there | [car] ps1-idrive `README.md`, "What has run where" |
| So a recompiler has run on this car as `nobody`: PCSX-ReARMed's lightrec makes machine code at run time, in memory it writes and then runs | [guess] from the line above. Nobody read the self-check line, and the loader has a setting that switches to the interpreter |
| **How fast PS1 runs on the car is not recorded**: not the self-check's line, not the panel's "N of 60" | [car] the same README |
| ps1-idrive already reads a PlayStation 5 pad on a cable (loader 0.1.1, `loader/pad.js`, `tools/pad-try.js --raw`), from the kernel's layout. No real pad has been plugged in anywhere | [code] ps1-idrive `835f578`; its README |
| The Store's renderer is at 0.6.33 in its repository today; the car had 0.6.23 on 2026-11-20 (I420 frame files only; NV12 needs 0.6.24 and the capability bit 256) | [code] mgu-store `946fb5f`; [car] 2026-11-20 |

### What the brief assumed and the code does not bear out

| The brief | What was found |
|---|---|
| "ps1-idrive takes files up to 3 GiB and keeps 512 MB of the disk free" | Both are still in `loader/games.js` (`MAX_FILE`, `RESERVE`), but the limit that counts is the 390 MB above. **No PS2 game fits on the head unit**, on a DVD or on a CD. See section 7 |
| "Nothing in my repositories reads [a PS5 pad]" | ps1-idrive does since 2026-12-10, untested on a pad. See section 8 |
| "ps1-idrive: PC only as of 2026-12-09" | On the car since that day; speed not written down |
| "the upstream kit ps1-idrive vendors" may not know the video operation | Confirmed at its head of 2026-12-10: no video in `kit/runtime`. See section 5 |

## 4. What the siblings give, and what would be copied

All [code]. "As it is" means the file is copied under this project's names with only the names changed.

| Part | From | Change needed for a PS2 |
|---|---|---|
| Loader service, socket activation, the app's group on the socket, cleanup | ps1-idrive `loader/service.js`, `sockgroup.js`, `cleanup.js`, `systemd/` | Names; limits in the unit (CPU, memory) from what the benchmark measures; the ps1 unit has `CPUQuota=200%` and `MemoryLimit=384M`, both too small here |
| Starting the emulator as `nobody`, handing it the app's connection | ps1-idrive `loader/core.js`, `service.js` | Names. The emulator also needs the groups `video` (only for the GPU) and none for the frame file |
| Packets between app and emulator | ps1-idrive `core/ps1_core.c`, `app/corelink.js`, `app/game.js` | The picture packet `f` goes; the emulator writes a frame file instead and tells the app its name and size. Sound stays a packet (48000 Hz, about 190 KB a second) |
| A frame file and its writer | halflife-idrive `port/engine/platform/mgu/mgvf.h`, `vid_mgu.c` | The writer converts from 32-bit colour, not RGB565. These two files carry GPL-3.0-or-later headers, which suits a PCSX2 build |
| Showing a frame file from the app | halflife-idrive `kit/runtime/renderd.js` (`video(id, file)`), `record.js` (operation 19), `apps/clucraft_halflife/main.js`, `fullview.js` | See section 5 |
| Games on a USB stick, the library's folders, what counts as a game | ps1-idrive `loader/games.js` | Folder `ps2`/`playstation2`; the PS2's file types; a disc is told from a PS1 disc by `BOOT2` in `SYSTEM.CNF`; the BIOS by size and contents |
| The phone's page, its firewall rule, zip | ps1-idrive `loader/page.js`, `nft.js`, `unzip.js`, `app/phone.js`, `app/qr.js` | Port 8496. What it may take changes a great deal: section 7. `unzip.js` already reads the zip64 fields of the list at a zip's end, so entries over 4 GB are understood [code]; no file that large has been through it |
| The Xbox pad and the PS5 pad through usbfs | ps1-idrive `loader/pad.js`, `loader/src/ps1-usbpipe/main.go`, `app/pad.js`, `tools/pad-try.js` | As it is. New: the triggers' travel as pressure, a DualShock 4 (section 8) |
| Sound into the car's mixer, the speakers | ps1-idrive `loader/src/ps1-sound/main.go` (`ps1-sound <device> <rate>`), `loader/sound.js`, `app/sound.js`, `app/caraudio.js` | As it is, with rate 48000 |
| Temperature, load and memory every 15 s into the app's log | halflife-idrive `native/clucraft-halflife/service.js` (`temperature`, the stats loop) | As it is. It already reads `hwmon` where there is no thermal zone, which is this car's case |
| Read-only probe batches and the proof that they use only the ten commands | halflife-idrive `tools/probe/` | Copied: `20-usb-snapshot.sh`, `90-free-space.sh`, `check.sh`, unchanged. New: `30-ps2.sh` (section 11) |
| The check that a built file can load on the head unit | halflife-idrive `tools/build/check-elf.sh` | As it is, with `libEGL.so.1` and `libgbm.so.1` allowed for a build that uses the GPU |
| The zig build, repeatable, with `--check` | ps1-idrive `core/build.js` | The target becomes `x86_64-linux-gnu.2.27` when the GPU is used; C++ |
| Store packaging, tests, the Node 8 runner, the kit's emulator | ps1-idrive `mgu-repo.json`, `loader/component.json`, `tools/`, `test/` | Names; `loggingId` (SNES `OACA`, PS1 `OACB`; `OACC` is free as far as the four siblings go) |

What ps1-idrive's frontend does with fatal signals matters here (`core/ps1_core.c`, `be_careful`): it turns `SIGSEGV`, `SIGBUS`, `SIGILL` and four more into a plain exit. A PS2 emulator's recompiler takes page faults on purpose. So in `ps2-core` the order is fixed: this project's plain-exit handler is installed first, the emulator's own handler after it, and the emulator's handler passes on to ours only what is not its own fault. LRPS2's handler does exactly that as it is; PCSX2's forgets the earlier handler and aborts, and would have to be changed (section 9).

## 5. How the picture gets to the screen

- **The frame file is the way.** [code] mgu-render `PROTOCOL.md`, "Video": a file `/dev/shm/mgu-video-<name>`, a 64-byte header, then one to four frames of I420. The renderer looks at the header every 5 ms while the app is shown, reads the newest frame whole and uploads it; the graphics chip turns it to RGB and scales it, aspect kept, centred. No lock.
- **It has run on this car**: plex-idrive's film and Half-Life's 1280 x 480 at 30 frames a second. [car] 2026-11-19 and 20.
- **Size.** A PS2 picture of 640 x 448 is 430 KB as I420; three slots are 1.3 MB. 60 of them a second are 26 MB a second, which is what Half-Life's 922 KB at 30 a second already was on this car (28 MB a second). The renderer's limits (a side of 16 to 2048, even; 12 MiB an app) are far away. [code]; the comparison is a [guess] that the renderer's cost goes with the bytes.
- **What it costs in colour:** I420 halves the colour's resolution each way. On a PS2's picture, stretched to 720 lines, that is hard to see. [guess]
- **The kit.** The upstream kit (cauliflowermossgrape, also at its head of 2026-12-10) has no video operation in `kit/runtime`. The copy halflife-idrive and plex-idrive carry (M850i-amn `0dfa583`) has `video(id, file)`, operation 19, and a full-screen page (`fullscreen.js`). **I take halflife-idrive's `kit/` for this project**, copied with its `UPSTREAM.json`, as halflife-idrive did. The cost: ps1-idrive's app (the tabs, the shelf of covers) was written against the upstream kit, so in Phase 3 its drawing code has to be checked against the other copy's `canvas.js` and `record.js`. The benchmark app (one drawn screen) does not care.
- **A drawn screen and a video at once.** halflife-idrive's app holds a second connection to the renderer for the game's page. The benchmark app needs only the first.
- The renderer hides an app that sends nothing for 3 s, and a new video frame does not count as the app talking. The app sends something at least once a second. [code]
- **Interlace.** Most PS2 games draw 640 x 448 as two fields. Whatever joins the fields has to run before the frame file is written. PCSX2 does it in a shader on the GPU; LRPS2's "Software (SW)" path does it on the processor (section 9).

## 6. Speed: what is known before anything is measured

- **The PC is about six times the head unit, core for core, on the one program measured on both.** Half-Life's software renderer drew a frame of the tram ride in 2.5 ms on the PC [pc, halflife-idrive BUILD.md] and took 40 to 54% of one core at 30 frames a second on the car, which is 13 to 18 ms [car, 2026-11-20]. That is a factor of 5.3 to 7.2.
- An emulator's recompiled code and its 32 MB of console memory lean harder on the processor's caches than a renderer's inner loop does, and the PC has 96 MB of cache [pc] where Intel's figure for this Atom family is 2 MB (not read from the car; the probe reads it). So for a PS2 emulator the factor is **likely larger than Half-Life's**. [guess]
- **The one number that would tighten this is on the car already**: the PS1 loader's self-check line in the PS1 app's log (`120 frames in N ms`; 90 ms on this PC). `cat` and `grep` can read it. It is in the probe (section 11).
- A PS2 makes 59.94 pictures a second (NTSC) or 50 (PAL). Each of the emulator's threads has 16.7 ms (or 20 ms) of its own core for a picture, and about two and a half cores are free beside the HMI. [car] for the cores.
- **What the PC can tell:** for each thread, the milliseconds of processor time a picture costs. Times 5.3, the smallest factor measured, that is a floor for the car: a game whose main thread needs more than 3.1 ms a picture on the PC should not hold full speed on the car, whatever else is true. The factor itself comes from another kind of program, so this too is a [guess] until the car has given one PS2 figure. **What the PC cannot tell:** the real factor, what the HMI's load does to it, heat, and whether the threads get the cores they need. Only the car's benchmark says those.

## 7. Room on the head unit

The 390 MB limit of section 3 decides most of this. It is the head unit's own limit for the user `nobody`, and ps1-idrive's loader keeps to it and does not keep files as another user to get around it. This project should do the same.

| Thing | Size | Consequence |
|---|---|---|
| A PS2 game | 700 MB (CD) to 4.7 GB, a few 8.5 GB | **From the USB stick only.** The phone's page cannot take a game: none fits, and what is left of the 390 MB belongs to the other consoles too |
| The BIOS | 4 MiB, and small companions | Fits. By phone, or from `ps2/bios/` on the stick, read where it is |
| A memory card | 8 MB each as PCSX2 keeps it | Ten games would be 80 MB of the 390. See the proposal below |
| Where a game was left | tens of megabytes (to be measured in Phase 1) | One at most, for the game played last; or none |
| Covers | 16 MB at most in ps1-idrive | Smaller here, or shared rules |

Proposals, for the owner to decide (STATUS.md):

1. **Games from the stick only.** The phone's page stays, for the BIOS, memory cards (in and out) and covers. It says plainly why it takes no game.
2. **Memory cards are kept packed.** A formatted, empty card packs to a few kilobytes and a used one to what its saves are. While a game runs, its card is unpacked in memory (`/dev/shm`, 8 MB), and a moment after the game writes to it the loader packs it into a new file that then takes the old one's place. The phone's page hands out and takes in the plain file PCSX2 reads.
3. **One saved place in all**, written when the game is left and when the loader stops, never on a timer. With Play! this may differ (section 9).

**Not read yet:** how much of the 390 MB is free today, and the disk's own free space (`df`, which needs the owner's separate OK). `ls -ln` of the loaders' libraries, which is on the allowed list, gives the first; it is in the probe.

## 8. Pads

- **Xbox One and Series pads:** ps1-idrive's reader as it is. It passes both sticks and both triggers (0 to 1023) at most every 4 ms. [code] On the car the same reader played NES and Half-Life with the owner's Xbox One S pad. [car] 2026-11-19 and 20
- **The PS5 pad:** ps1-idrive `loader/pad.js` already finds the one interface of class 03 by its class, for `054c:0ce6` and `054c:0df2`, claims only that, sends nothing, and reads report 01. I checked its layout against the kernel's `hid-playstation.c` at v6.12 [code]: `struct dualsense_input_report` begins at the report's second byte with x, y, rx, ry, z (L2), rz (R2), a count, then four bytes of buttons; the hat is the low four bits of the first, Square, Cross, Circle, Triangle its bits 4 to 7; L1, R1, L2, R2, Create, Options, L3, R3 are the second byte; the PS button is bit 0 of the third. The report is 64 bytes on a cable. ps1-idrive's reader agrees with all of it.
- **Not known for the PS5 pad** [guess until a pad is plugged in]: that it sends report 01 unasked on a cable (the kernel driver asks for calibration and firmware reports first, for its own use; nothing in it switches the pad on), and what the head unit does with the pad's three sound interfaces.
- **A DualShock 4 is cheap.** The same driver reads it: `054c:05c4` and `054c:09cc`, report 01, 64 bytes, `struct dualshock4_input_report_common` at the second byte: x, y, rx, ry, three bytes of buttons with the same bits as the DualSense's, then z and rz. That is one more small decoder in `pad.js` and its tests. [code]
- **Triggers as pressure:** both readers already give the travel. The DualShock 2's face buttons are pressure-sensitive and no modern pad's are; a pressed button is a full press.
- **On the PC:** `tools/pad-try.js` in ps1-idrive explains handing a pad to WSL with usbipd-win, which this PC has. For an Xbox One S pad that needed `--force`. Whether WSL's kernel binds its own HID driver to a DualSense, which would have to be unbound there, was not tried.

## 9. The emulators

Each was read at the commit named, by a reader that had to give a file and a line for every claim; I checked the claims the choice rests on in the source myself. **Nothing was built.** All of this section is [code] unless marked.

### PCSX2 (PCSX2/pcsx2, `cf68d51`, 2026-12-10, nightly v2.9.226; newest stable tag v2.8.2)

| | |
|---|---|
| Licence | GPL-3.0-or-later (`COPYING.GPLv3`, and the files' own lines). Nothing in its bundled parts stands in the way of one GPL-3 binary |
| BIOS | Needed, always, also for a bare program file (`pcsx2/VMManager.cpp:1461`). Recognised by `RESET` and `ROMVER` in its `ROMDIR`, 4 to 8 MB. It writes `.nvm` and `.mec` beside the BIOS file |
| **The software renderer is not free of the GPU.** | It draws each of the console's two outputs into memory, then uploads them to a GPU device, and joining the outputs and the two fields is done there, by shaders (`pcsx2/GS/GS.cpp:79`, `Renderers/SW/GSRendererSW.cpp:159`). There is no device that needs no GPU: a folder `Renderers/Null` exists, a null *device* does not. A headless build needs a device written new, about 30 functions and the joining of fields on the processor |
| What its OpenGL asks | Desktop only (`eglBindAPI(EGL_OPENGL_API)`, `GLContextEGL.cpp:486`; no ES anywhere). At the least 3.3 and `GL_ARB_shading_language_420pack` (`GSDeviceOGL.cpp:830`, `:857`); the brief's other two extensions have fallbacks. **On Linux it makes a context only for X11 or Wayland**: for a surfaceless window it returns nothing (`GLContext.cpp:47`). No GBM, no render node anywhere in the tree |
| Vulkan | 1.1; the head unit has none |
| What must be there to build it, with no switch to leave it out | SDL3, X11's libraries (also with `X11_API` off: `common/CMakeLists.txt:181`), dbus, libudev, FFmpeg's headers, curl, pcap, fontconfig, freetype, plutosvg, PNG, JPEG, WebP. Its on-screen interface (ImGui) is compiled in and started with the renderer, and wants its font files |
| A frontend of one's own | About 60 `Host::` functions (`pcsx2-gsrunner/Main.cpp` is the smallest example, and it leaves some unwritten). No call hands out a finished picture or the sound: both need changes in the emulator's own files |
| Processor | Built with `DISABLE_ADVANCE_SIMD=ON` it asks for SSE4.1 and picks AVX or AVX2 at run time only where the processor has them (`pcsx2/GS/MultiISA.cpp:43`); the recompilers emit AVX only behind the same check (`VMManager.cpp:407`). The default build is `-march=native`, which is no use here. C++20, clang |
| The recompiler's memory | As LRPS2: `shm_open` for the console's memory (no other way: `common/Linux/LnxHostSys.cpp:66`), 305 MB mapped write-and-run and left so, 4 GB reserved for fast memory |
| Signals | Its handler for `SIGSEGV` and `SIGBUS` **does not keep the one that was there**, and a fault that is not its own ends in `abort()` (`common/CrashHandler.cpp:325`). That would have to be changed: on the head unit a program that aborts is a crash |
| Threads | The main processor's, always a separate one for drawing, the software renderer's workers (`extrathreads`, 2 at first, 3 on four cores), and the second vector unit's (`vuThread`, on by itself from three cores). On four cores it starts six busy threads by default |
| Speed levers | `EECycleRate` (-3 to 3), `EECycleSkip` (0 to 3), `vuThread`, `vu1Instant`, `fastCDVD`, `WaitLoop`, `IntcStat`, `vuFlagHack`, `extrathreads`, `mipmap`, `autoflush_sw`, the recompilers' switches, per-game fixes from its 2.8 MB game list. **No frame skipping** (only "skip duplicate frames") |
| Discs | `.iso .bin .img .mdf .gz .cso .zso .chd` |
| Memory cards, saved place | The plain 8 MB file (8,650,752 bytes), or a folder. A saved place is a zip packed with Zstandard, holding 32 MB and 2 MB of console memory and more |

What that means: PCSX2 is the reference and has the most levers, and as it is published it cannot run on the head unit in any form. Before its first frame there it needs a drawing device written new, a dozen libraries cut out or built for glibc 2.27, the signal handler changed, and taps for the picture and the sound. That is weeks of work to answer a question whose expected answer is no.

### LRPS2 (`29d310e`, 2026-12-11)

**The address in the brief, `github.com/libretro/lrps2`, does not exist** [pc: "Repository not found"]. The libretro organisation's PS2 core is at `github.com/libretro/ps2`, which GitHub now calls `libretro/parallel-ps2`; its README is headed "LRPS2". That is what was read. The owner should say whether it is the project he meant.

| | |
|---|---|
| What it is today | A hard fork of PCSX2 as a libretro core, **rewritten into C** (in `pcsx2/` and `common/`: 317 `.c` files, 17 `.cpp` left; `AGENTS.md`: "the C++ in the core is going away"). The README's headline is a new recompiler for ARM; the x86 recompilers are PCSX2's, kept |
| How it is developed | Six commits in the two hours before it was read, five of them by an author named "Codex", all five fixes for one game. No release, no tag. 70 open issues and pull requests. Its own README makes no promise for x86 |
| Licence | `COPYING.GPLv3` at the top; the source files' headers are PCSX2's older LGPL-3.0-or-later. Its Vulkan renderer (paraLLEl-GS) is LGPL-3.0-or-later; Granite and libretro-common are MIT |
| BIOS | Needed. Looked for in `<system>/pcsx2/bios/`, 4 to 8 MB, recognised by its `ROMDIR`; the frontend names the file through the option `pcsx2_bios` |
| **Renderers** | OpenGL, Vulkan, paraLLEl-GS, and the software renderer in two ways: shown through the GPU ("Software (HW)") or **through no GPU at all ("Software (SW)")**. In the second it never asks the frontend for a graphics context and hands each finished picture over as plain 32-bit pixels (`pcsx2/GS/Renderers/SW/GSDeviceSW.c:793`). Joining the two fields and the console's two outputs is done on the processor there |
| What its OpenGL asks | Desktop 3.3 core, or **OpenGL ES 3.1 with `shader_io_blocks`, or ES 3.2** (`GSDeviceOGL.c:661`). The head unit's ES 3.2 would do. Upstream PCSX2 takes no ES |
| Processor | Built for SSE4.1 (`Makefile:869`). Seven drawing files are built three times, for SSE4.1, AVX and AVX2, and chosen at run time by what the processor has; the recompilers emit AVX only behind the same check. The reader found no AVX that is not behind one |
| Libraries it needs | `pthread`, `dl`, `rt`, `m`. zlib, zstd, libchdr and the rest are in the tree. No GL library is linked |
| Build | A Makefile with `STATIC_LINKING=1` makes an archive; C (gnu99) with a little C++17 without exceptions. `IS_X86` is taken from the build machine and has to be set by hand when crossing |
| The recompiler's memory | 305 MB of address space mapped write-and-run at once, protections changed as it goes. 320 MB of console memory through `shm_open`, so **`/dev/shm` must be writable** (on this car anyone may make files there [car, 2026-11-20]). 4 GB reserved without access for fast memory; when that fails it switches itself off (`pcsx2_fastmem`). Another 625 MB of address space sits in the program itself as a fallback |
| Signals | One `SIGSEGV` handler for the process, which keeps the handler that was there before and **passes on to it what is not its own fault** (`libretro-common/faulthandler/faulthandler.c:284`) |
| Interpreters | For the main processor (`pcsx2_ee_cpu`) and the vector units. Not offered for the second processor |
| **Threads** | The main processor's; the drawing, on the thread that calls `retro_run`; the software renderer's workers (`pcsx2_sw_renderer_threads`, 0 to 11, 2 at first); and, when asked, the second vector unit's (`pcsx2_mtvu`, wants three cores) |
| Speed levers | `pcsx2_ee_cycle_rate` (50% to 300%), `pcsx2_ee_cycle_skip`, `pcsx2_mtvu`, `pcsx2_instant_vu1`, `pcsx2_fastmem`, `pcsx2_fastcdvd`, `pcsx2_sw_renderer_threads`, and four switches for how exactly the floating point is done. **No frame skipping** |
| Sound | 48000 Hz, the mixer's own rate |
| Pad | Two ports. Buttons as a bit mask, both sticks, and **pressure for each button** when the frontend gives it |
| Discs | `iso`, `ciso`, `cso`, `zso`, `chd`, `gz`, `cue`, `m3u`, `elf` |
| Memory cards | The plain 8 MB file, made when missing; one a game in the save folder when `pcsx2_shared_memory_cards` is off |
| Where a game was left | Through libretro's `retro_serialize`; the size is worked out at run time |

What that means: this is the shortest way to a first number. ps1-idrive's frontend is already a libretro frontend that takes plain pixels, 16-bit sound and a pad, and this core asks for no library and no GPU, so `ps2-core` could again be **one statically linked file that asks the head unit for nothing**. Against it: a tree that changes many times a day, mostly by a machine, with ARM as its aim. A commit pinned today has had no one's weeks of testing on x86. Its speed on x86 should be near PCSX2's, since the recompilers and the software renderer are PCSX2's, but that is a [guess] until both are timed on the PC.

### Play! (jpd002/Play-, `c15873b`, 2026-12-04)

| | |
|---|---|
| Licence | BSD 2-clause (`License.txt`), and the same for its `CodeGen` and `Framework` parts |
| BIOS | None, and none possible: "Using an external BIOS file is not necessary or possible" (`README.md`). The console's system software is this project's own stand-in |
| **Renderers** | OpenGL, Vulkan, and one that draws nothing (`Source/gs/GSH_Null.cpp`). **No software renderer.** A picture needs the GPU |
| What it asks of the GPU | Built with `USE_GLES`: OpenGL ES 3.0 and nothing above it (`#version 300 es`; uniform blocks, integer attributes, `glReadPixels`). That is inside the OpenGL ES 3.2 the head unit is known to have. Built for the desktop: OpenGL 3.2 core with dual-source blending |
| Processor | The recompiler asks the processor what it has and uses AVX only where it is there (`deps/CodeGen/src/X86CpuFeatures.cpp`, `Jitter_CodeGen_x86.cpp`); the build's own flags stop at SSSE3. Nothing the Atom lacks is needed |
| Interpreter | None. Every block of the console's code is compiled; each gets a mapping of its own that may be written and run (`deps/CodeGen/src/MemoryFunction.cpp`) |
| Signals | It installs a `SIGSEGV` handler of its own, to notice a game changing its own code (`Source/ee/EeExecutor.cpp`) |
| **Threads** | **One** for the whole console: both processors, both vector units and the sound chip in turn (`Source/PS2VM.cpp`). A second for drawing. No more than two cores can be used |
| Speed levers | It skips a game's idle loops. No frame skipping, no slower clock, no vector-unit thread |
| Sound | 44100 Hz in its libretro core (`Source/ui_libretro/main_libretro.cpp:188`); `ps1-sound` would convert |
| Pad | One port, buttons as on or off, two sticks. No pressure |
| Discs | `.iso .cso .isz .chd .cue` (a `.cue` only with plain `.bin`), `.elf` |
| Memory cards | Folders on the host, not a card file |
| Where a game was left | 64 MB of console memory and more before packing; its libretro core allows 40 MiB for the packed state |
| How it would be driven | A subclass of its OpenGL handler that makes its own EGL context and reads the picture back (the Android port's `GSH_OpenGLAndroid.cpp` is the model), or its libretro core, which insists on a hardware context |
| Would break on the head unit as it stands | It wants a writable `HOME` or `XDG_CONFIG_HOME`; its per-game fixes are looked for in `/usr/local/share` |

What that means: Play! is the only one whose GPU needs the head unit is known to meet, and the only one without a BIOS. But it cannot show a picture without the GPU, so on the car it comes after the context probe and the owner's yes, never before. And everything the console computes shares one core of an Atom. With its renderer that draws nothing, the emulation alone can be timed with no GPU at all; that run gives a ceiling for it.

### Side by side

| | PCSX2 | LRPS2 | Play! |
|---|---|---|---|
| A picture with no GPU | No: a device has to be written | **Yes, as it is** | No, and none can be written cheaply: it has no software renderer |
| GPU it could use on the head unit | Desktop OpenGL 3.3, if BMW's EGL gives one, and only after its EGL code is changed for GBM | Desktop 3.3 or **OpenGL ES 3.2** | **OpenGL ES 3.0** |
| Libraries asked of the head unit | Many, or many cut out | **None** | libEGL and libGLESv2 |
| Frontend | New, about 60 functions | **ps1-idrive's, changed** | ps1-idrive's with a graphics context, or new |
| BIOS | Needed | Needed | **None** |
| Busy threads | Main, drawing, 2 to 3 workers, vector unit | The same set | **One, and one for drawing** |
| Slower clock, cycle skipping, vector-unit thread | Yes | Yes | No |
| Frame skipping | No | No | No |
| Who has tested it on x86 | Its many users | **Nobody says** | Its users |
| Licence | GPL-3.0-or-later | LGPL-3.0-or-later files under a GPL-3 notice | BSD 2-clause |

### Which I would take

**LRPS2 for the benchmark, pinned at one commit, with two checks on the PC before anything goes near the car.**

1. It is the only one of the three that runs a game and hands over a picture with no GPU, no window system and no library. So the software renderer really does come first, with no risk to the screen, and `ps2-core` can be built as ps1-core is: one static file.
2. Its recompilers and its software renderer are PCSX2's. A frame rate it reaches on the head unit is a fair figure for the whole PCSX2 family. That is a [guess], and it is the first PC check: the same game, the same settings, timed in `ps2-core` and in the official PCSX2 for Windows on this PC. If the two are within a few percent of each other, PCSX2 itself would not change the car's answer and need not be ported for the gate.
3. The second PC check is whether it is right, not only fast: the same scenes looked at beside the official PCSX2. A tree that changes this often can be broken on the day it is pinned.
4. PCSX2 itself stays the better emulator. If the gate is passed, whether the app is built on LRPS2 or on a PCSX2 ported properly is a new decision, made with the figures in hand.
5. **Play! gets one run, on the PC, with its renderer that draws nothing**: the processor time its one thread needs for a picture, beside LRPS2's main thread on the same game. If Play!'s one thread needs more than LRPS2's main thread, it is out without the car being asked. If it needs less, it earns a run on the car.

No candidate has frame skipping. The frontend can leave out the cheap part (converting a picture and writing it to the frame file); the drawing itself cannot be skipped without changing the emulator.

**Every PCSX2-family emulator needs the BIOS before it runs anything**, this project's own Pad Test included. Until the owner's BIOS dump is on the PC, Phase 1 can build `ps2-core`, check its memory and time Play!, and nothing else.

## 10. What a read-only probe cannot answer

- Whether the emulator's program loads and its recompiler runs. That takes running it: the benchmark's first two buttons.
- Whether EGL gives a desktop OpenGL context on the render node, and which version. The libraries' names and strings can hint; only making a context says. That is the benchmark's fifth button, and it waits for the owner's yes.
- Any frame rate.

## 11. The probe proposed

Three batches are in `tools/probe/`, fed to the unit's shell on standard input so that nothing is copied to the car. `check.sh` runs each in a container that has only the ten allowed commands; all three pass it [pc]. **None has been run on the car.**

| Batch | Reads | Needs |
|---|---|---|
| `30-ps2.sh` (new) | The GL libraries with their links followed and the Mesa version in them; the processor's flags and caches; what the kernel allows a program's memory (overcommit, map count, whether `/dev/shm` forbids running code); the temperature now; the version each Store tool is at; the data disk's mount options and what the loaders' libraries hold (`ls -ln`); the PS1 emulator's self-check lines in the PS1 app's log | The owner's OK, the car awake on the Wi-Fi |
| `20-usb-snapshot.sh` (halflife-idrive's, unchanged) | The USB tree with a PS5 pad plugged in: is it listed, at what current, with which interfaces, does any driver bind | The same, and the pad in the car's port |
| `90-free-space.sh` (halflife-idrive's, unchanged) | `df -h` and `df -i` | The owner's separate OK: `df` is not one of the ten commands |

The raw output goes to `out/probe/`, which git ignores.

## 12. What this changes in the brief

| The brief | What was found | Proposed |
|---|---|---|
| "The software renderer comes first: it needs no GPU" | True of LRPS2 alone. PCSX2's software renderer finishes its picture on a GPU device; Play! has no software renderer | LRPS2 for the benchmark (section 9) |
| LRPS2 at `github.com/libretro/lrps2` | That address is gone. The libretro organisation's core is `libretro/parallel-ps2`, rewritten into C, changing many times a day | The owner confirms it is the one meant; it is pinned and checked against the official PCSX2 on the PC |
| PCSX2's hardware renderer through EGL on a GBM device, surfaceless | PCSX2 on Linux makes a context for X11 or Wayland only, and for desktop OpenGL only. LRPS2's OpenGL renderer also takes OpenGL ES 3.2, which the head unit is known to have | Whether BMW's EGL gives a desktop context matters less than thought. The context probe stays the fifth button and still waits for a yes |
| A glibc build with zig and its own libc++ | Needed only for a build that loads the head unit's libEGL. LRPS2 with "Software (SW)" links nothing from the head unit and has two C++ files without exceptions | `x86_64-linux-musl`, static, `-march=silvermont`, as ps1-core. The glibc build is designed only if the GPU is ever tried |
| Frame skipping as a lever | None of the three has it | The sweep is: a slower clock, cycle skipping, the vector unit's thread, the renderer's workers, fast memory, the floating-point switches, fast disc reads |
| The benchmark times "a game on my stick" for each setting | A game started from its disc spends its first minutes in logos and menus, which are light, and nobody is pressing buttons. LRPS2's own README says to profile from a saved place, not from a boot | Saved places are made on the PC, by the same `ps2-core`, in the scenes that count (a race, a fight), and put on the stick beside the game. The car's benchmark loads one and runs a fixed number of pictures. A saved place holds the game's memory, so it is the owner's and never in git |
| Pad Test is the self-check and the benchmark's baseline | With a PCSX2-family emulator nothing runs without the BIOS, Pad Test included | Two checks: one that needs no BIOS (the recompiler's memory, a page fault taken on purpose, a few made instructions run) for the Store's check and the first two buttons; Pad Test once a BIOS is there |
| `MemoryLimit` against what it really uses | The console's memory is shared memory from `/dev/shm`, which the kernel counts to the service that touched it, as it counts the frame file | Measured on the PC as resident memory plus shared memory; the unit's limit from that |
| Games from a phone, with a cap decided once the free space is known | The cap is there already: 390 MB for `nobody`, for all consoles | Section 7: games from the stick only |
| One 8 MB memory card a game, in the loader's library | Ten of them are a fifth of everything `nobody` may keep | Section 7: kept packed |
| The PS5 pad is new work | ps1-idrive has the reader; it agrees with the kernel's layout | Copy it. What is left: real packets from a real pad into the tests, the look at the car with it plugged in, a DualShock 4 |
| Pressure only for L2 and R2 | LRPS2 takes a pressure for every button | Triggers by their travel; every other pressed button as a full press, as the brief says |

## 13. Open questions

For the probe of the car (section 11): the Mesa version and which GL libraries are there; what the kernel allows a program's memory; how much of the 390 MB `nobody` holds today; the PS1 emulator's self-check line; the free space; what the head unit makes of a PS5 pad.

For the owner: the six questions of the brief, and the decisions listed in [STATUS.md](STATUS.md).

For Phase 1, on the PC: whether LRPS2 at the pinned commit builds static with zig; whether it runs the owner's games rightly and as fast as the official PCSX2; what a saved place and the emulator's memory really weigh; what each lever is worth.
