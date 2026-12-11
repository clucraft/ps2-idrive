# Status

Last updated 2026-12-11.

- **Phase 0 (reading): done on the PC.** One step of it is left: the read-only probe of the car, which waits for the owner's OK, the SSH key and the car's address. What was read is in [RECON.md](RECON.md).
- **Phase 1 and later: not started.** Nothing is built. Nothing of this project has run on a PC or on the car.

## What the reading found

1. **The head unit lets the games' user keep about 390 MB in all** (this car, 2026-12-11, read by ps1-idrive). No PS2 game fits. Games can only be played from the USB stick; memory cards and saved places have to be small.
2. **PCSX2 cannot draw without a GPU**, not even with its software renderer, and on Linux it makes a graphics context only under X11 or Wayland. As published it cannot run on the head unit in any form.
3. **LRPS2 can**: its software renderer can finish the picture in plain memory and it needs no library. But the address in the brief is gone; the project is now `libretro/parallel-ps2`, rewritten into C and changing many times a day.
4. **Play! needs the GPU for any picture** (it has no software renderer) and runs the whole console on one thread. It needs no BIOS and only OpenGL ES 3.0.
5. **None of the three has frame skipping.**
6. **Every PCSX2-family emulator needs the BIOS before it runs anything**, this project's own test program included.
7. **ps1-idrive already reads a PS5 pad** (since 2026-12-10), and its reading agrees with the Linux kernel's driver. No real pad has been tried.
8. **ps1-idrive has run on the car since 2026-12-09** and its emulator started a game there, so a recompiler has probably run on this car as `nobody`. How fast is written down nowhere; the line that says so is in a log `cat` can read.
9. **The kit ps1-idrive vendors cannot show a frame file**, also at its newest commit. halflife-idrive's copy can.

## The forecast, before any measurement

Still "too slow", for anything in 3D. Two figures stand behind that and neither is a PS2 figure:

- PCSX2's own floor, which the Atom's published score reaches about half of (README.md).
- **The PC is 5.3 to 7.2 times the head unit, core for core**, on Half-Life's software renderer, the one program timed on both (the PC: 2.5 ms a frame; this car, 2026-11-20: 13 to 18 ms). An emulator leans harder on the processor's caches, so its factor is likely larger.

The PS1 emulator's self-check line on the car would give the factor for a recompiler. It is the first thing the probe reads.

## The emulator: what I recommend

**LRPS2, pinned at one commit, for the benchmark.** RECON.md, section 9, has the comparison and the reasons. In short: it is the only one that needs no GPU and no library, so the software renderer comes first with no risk to the screen, and the frontend is ps1-idrive's. Its recompilers are PCSX2's, so its figures stand for the family; that claim is checked on the PC against the official PCSX2 before anything goes to the car. Play! gets one timed run on the PC with its renderer that draws nothing.

**This waits for the owner's word.** Nothing is built around any emulator until then.

## The plan, for the owner to change

### Phase 1: on the PC

Each step stops if it fails, and says so.

| | Step | Needs from the owner |
|---|---|---|
| 1 | Pin LRPS2 as a submodule. Build `ps2-core` with zig as one static file for `x86_64-linux-musl`, `-march=silvermont`: `--version`, and a `--check` that needs no BIOS (the console's memory through `/dev/shm`, the recompiler's memory written and run, a page fault taken on purpose and handed back) | The word on the emulator |
| 2 | The frontend: ps1-idrive's `ps1_core.c` under this project's name, changed for 32-bit pictures into a frame file, 48000 Hz sound, the PS2 pad with pressure, and a timed run that reports each thread's processor time a picture | - |
| 3 | Pad Test for the PS2, from source in this repository (ps2sdk in a container): every button, both sticks, a tone, a frame counter | - |
| 4 | With the BIOS: Pad Test, free homebrew that works the console harder, and the owner's games. For each, saved places in the scenes that count, made by `ps2-core` itself | **The BIOS dump and the folder of game dumps**, read where they are |
| 5 | The same scenes in the official PCSX2 for Windows on this PC: is `ps2-core` as fast, and is its picture right | - |
| 6 | Play!, built without a window, with its renderer that draws nothing: its one thread's time a picture on the same games | - |
| 7 | The sweep: a slower clock, cycle skipping, the vector unit's thread, the renderer's workers (0 to 3), fast memory, the floating-point switches, fast disc reads. Memory really held; the weight of a saved place | - |
| 8 | Report: a table of each game and setting with each thread's milliseconds a picture, and times 5.3 as the car's floor. Which games are already out, which are worth the car. Then stop | - |

What the PC figures can say: a floor. A game whose main thread needs more than 3.1 ms a picture here should not hold full speed on the car (16.7 ms, at the smallest factor measured between the two machines). What they cannot say: the real factor for an emulator, the HMI's share, heat.

### Phase 2: the benchmark on the car

Designed after Phase 1; this much is fixed by the brief and the rules.

- **What the Store installs:** the tool `clucraft-ps2-loader` (the service's scripts, `ps2-core`, the sound's player, the licence texts) and the app `clucraft_ps2` with one drawn screen. The files under `/var/opt/clucraft-ps2-loader/versions/<version>`, two units and the Store's drop-ins in `/etc/systemd/system`, the programs' names on the crash handler's list and the unit's on the recovery manager's, the app in its own folder with its own user. **Undone** by removing the app, then the tool, in the Store.
- **What it writes while it runs:** the BIOS copied from the stick into its own folder (4 MiB, with the two small files the emulator keeps beside it); the frame file and the console's memory in `/dev/shm`, which is memory; its figures into the app's log (2 MB at most).
- **The service runs as `nobody` and nothing of it is root**, as halflife-idrive's does. The root part ps1-idrive's loader has is for the phone's firewall rule, which the benchmark does not have.
- **The Store's check stays light:** the service answers, `ps2-core --version` runs. Never the benchmark.
- **Buttons, each its own, in this order:** (1) does it load, and has the processor what the build uses; (2) the recompiler's memory, as `nobody`; (3) the sweep on saved places from the stick; (4) ten minutes of the best setting at the console's pace, a line every 15 s; (5) only with a yes: the plain EGL context probe, a separate small program; (6) picture and sound once.
- **It never starts by itself, runs only while parked, holds at the temperature ceiling, and has a Stop on the screen.**

## Decisions made so far, for the owner to overrule

1. **The working folder was empty**, so `clucraft/ps2-idrive` was cloned into it. `nes-idrive`, `snes-idrive`, `halflife-idrive` and `plex-idrive` were cloned beside it, as CLAUDE.md says (plex-idrive for its copy of the kit). `ps1-idrive` was there, with uncommitted work of the owner's: read, not touched.
2. **Other people's sources are read in `.cache/ref/`**, which git ignores: PCSX2, LRPS2, Play!, the Store, the upstream kit, one file of the Linux kernel.
3. **The work is committed on a branch, `phase-0`**, not on `main`, and not pushed.
4. **The kit:** halflife-idrive's copy (M850i-amn `0dfa583`), because it can show a frame file. Not copied yet.
5. **The probe's scripts:** halflife-idrive's `20-usb-snapshot.sh`, `90-free-space.sh` and `check.sh`, unchanged, and a new `30-ps2.sh`. All pass the check that they use only the ten allowed commands (on the PC). None has run on the car.
6. **`.gitattributes`** as in the siblings: Unix line endings for everything that is piped to the head unit's shell or built there.

## Waiting on the owner

The six questions of the brief:

1. Which PS2 games count most. The gate is judged on those.
2. The BIOS dump and the game dumps: do they exist, and where on this PC. **Phase 1 cannot time a PCSX2-family emulator without the BIOS.**
3. Which pads are at hand. (Seen on the PC: usbipd-win is installed and remembers an Xbox One controller; no pad was plugged in on 2026-12-11.)
4. ps1-idrive on the car: its README answers "since 2026-12-09". The self-check line has not been read; the probe reads it.
5. How much room games from a phone may take. Overtaken by the 390 MB: see 8.
6. The SSH key and the car's address, when the car is awake.

New, from the reading:

7. **Is `libretro/parallel-ps2` the LRPS2 that was meant?** And the word on the emulator: LRPS2 for the benchmark, PCSX2 only as the yardstick on the PC, Play! one run on the PC.
8. **Games from the USB stick only**, the phone's page for the BIOS, memory cards and covers?
9. **Memory cards kept packed** on the head unit (unpacked in memory while a game runs), and **one saved place in all**, written when the game is left and when the loader stops?
10. **OK for the read-only probe** (`30-ps2.sh`, and `20-usb-snapshot.sh` with a PS5 pad plugged in if there is one), and separately **OK for `df`** (`90-free-space.sh`).
11. **The benchmark's share of the processor:** 250% of the four cores, with `Nice=10`, leaving the HMI the core and a half it uses at rest?
12. **The temperature ceiling:** hold at 95 C as proposed in the brief, with a line in the log from 85 C?

## Risks carried forward

- **LRPS2 is a moving tree** that nobody vouches for on x86. Wrong pictures or a crash in a game would make its frame rates worth nothing. The PC comparison with the official PCSX2 is there to catch that before the car.
- **A crash of a program the crash handler does not know restarts the head unit.** As in the siblings: the names in `crashNames`, `LimitCORE=1`, the program undumpable, fatal signals turned into a plain exit. New here: the emulator takes page faults on purpose, so the order of the handlers matters (RECON.md, section 4), and it is tested on the PC before the car.
- **The emulator reserves gigabytes of address space** and takes its console memory from `/dev/shm`. Whether the head unit's kernel settings allow that as `nobody` is in the probe (the settings) and in the benchmark's second button (the fact).
- **Three or four busy cores for ten minutes is new for this head unit.** Nothing longer than two minutes at half a core has been logged there.
- **A GPU that hangs takes the HMI and the reversing camera's picture with it.** Nothing of this project opens the GPU before the context probe, and that waits for a yes.
- **The 390 MB are shared.** A PS2 memory card written at the wrong moment could be the file that fills them and makes a PS1 or NES save fail. The loader has to ask for the room that is left before every write, as ps1-idrive's loader 0.2.1 does.
