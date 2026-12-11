# Status

Last updated 2026-12-11.

- **Phase 0 (reading): done on the PC.** One step of it is left: the read-only probe of the car, which waits for the owner's OK, the SSH key and the car's address. What was read is in [RECON.md](RECON.md).
- **Phase 1 (on the PC): the programs are built, and nothing has been timed.** The emulator `ps2-core` and the test program Pad Test exist as files built from this repository, and the checks that need no BIOS pass on the PC. **No PlayStation 2 program has run yet, not even Pad Test: the emulator starts nothing without a BIOS, and there is none on this PC that the owner has named.** Every figure the brief asks for waits on that.
- **Nothing of this project has run on the car.**

## Phase 1 so far: what is built and where it ran

Everything in this table is **on the PC** (Ryzen 7 9800X3D, Windows 11, the Linux programs in WSL2), on 2026-12-11. None of it says anything about the head unit.

| What | Result |
|---|---|
| `loader/ps2-core`: LRPS2 at `29d310e` with this project's frontend, one static file for x86-64 Linux (musl), `-march=silvermont`, software renderer only | 6,364,040 bytes. Built twice, the second time with an empty compiler cache: the same bytes. A build from nothing takes 26 seconds here |
| `ps2-core --version` | `ps2-core 1 LRPS2 29d310e` |
| `ps2-core --check` (the light one, for the Store's check) | `ok`, in under 10 ms, 1.5 MB, writes nothing |
| `ps2-core --check memory` (for the benchmark's second button) | All six steps `ok`: code written into memory and run; the console's memory taken from `/dev/shm` and mapped twice; 4 GB of addresses reserved; a page fault taken on purpose and handed back through the emulator's handler; a real fault ending the program with a plain exit code and no core file; and the emulator's own start (its memory, its 4 GB area, its handler) as far as the message that there is no BIOS. 20 ms, 14 MB, writes nothing |
| The same two checks as root in an Alpine container | Pass. A game as root is refused (`will not run a game as root`) |
| Without a BIOS: a timed run, and a game started the way the loader will | Both end with the emulator's own message (`Could not find any valid PS2 BIOS File in ...`) and exit code 3, no crash |
| Every instruction in `ps2-core` read (`tools/check-elf.sh`) | No AVX, AVX2, AVX-512, FMA or BMI instruction in the file. 23 LZCNT instructions, all in the FLAC decoder, on a path it takes only when told the processor has LZCNT, which the frontend never tells it |
| `loader/games/Pad_Test.elf`, built from `padtest/padtest.c` with the PS2SDK in a container | 218,420 bytes, the same bytes from two builds. **It compiles and links. It has never run**, on anything |
| Tests (`npm test`, and `npm run test:node8` on Node 8.17) | 11 of 11 pass on both |

What has **not** been done, because each needs a running game: a picture from the emulator, the frame file (`--frames`), sound, a gamepad packet reaching a game, a saved place, memory really held, any frame rate.

### The levers the emulator has

`ps2-core --options` lists what LRPS2 at this commit can be told. The ones `tools/bench.js` will try, each alone and then together: the software renderer's threads (0 to 3; the core ships with 2), the vector unit's own thread (MTVU), "instant VU1", the console processor's clock at 75, 60 and 50%, cycle skipping in three strengths, the second processor's modules done by the host ("HLE emulation"), fast disc reads, the looser floating point, fast memory off, and the interpreter for comparison.

- **Frame skipping is not there.** This core has no such option, so that lever from the brief cannot be tried with it.
- "HLE emulation" replaces functions of the second processor's modules. It is not a replacement for the BIOS.

## What was taken from ps1-idrive, and what changed

| File here | From | What changed, and why |
|---|---|---|
| `core/build.js` | ps1-idrive `core/build.js` | The list of files is no longer kept by hand: it is read from LRPS2's own `Makefile.common`, with the switches that leave both hardware renderers out, because the tree has 324 files and changes daily. The game database is made in the build's temporary folder, as the core's own script makes it. Three things are switched for the head unit's processor: the decoders' AVX2, AVX-512 and BMI2 versions are not built (the files' own switches), and every question about the processor is compiled as a call to the frontend. An empty `sys/cdefs.h` is supplied, which musl lacks and one header asks for. The core's commit is cut to seven digits by the script, not by git, so another clone gives the same bytes |
| `core/ps2_core.c` | ps1-idrive `core/ps1_core.c` | Same packets, queue, options, saved places and main loop. New: `--check memory`, `--bench` with each thread's processor time, `--options`; pictures as I420 into the renderer's frame file (`--frames`), since 640 x 448 at 60 a second through the socket is too much; 48000 Hz; a DualShock 2 with pressure for the two triggers; memory cards left to the emulator, which writes them as files itself (`--saves`); the emulator is told there is no GPU. AVX, FMA and LZCNT are hidden from the emulator on every processor, so the PC runs the code the head unit would. `RLIMIT_CORE` is 1, not 0: with the head unit's crash handler on a pipe, 0 does not stop a dump and 1 does. The fatal-signal handler is installed before the emulator's, so the emulator's page-fault handler sits in front of it and hands on what is not its own. At the end the game is unloaded in order, under a five-second alarm, so memory cards are closed |
| `core/cpu_model.c` | ps1-idrive `core/cpu_model.c` | Checks everything `-march=silvermont` lets the compiler use (also MOVBE, PCLMULQDQ, RDRAND, CMPXCHG16B, PREFETCHW, LAHF) and names the first thing missing |
| `core/mgvf.h` | written from mgu-store's `proto.h` | The frame file's header. halflife-idrive's copy is under the GPL with the engine; this one is the project's own |
| `padtest/padtest.c` | ps1-idrive `padtest/padtest.c` | The same screen at 640 x 448. A PS2 program cannot reach the gamepad or the sound chip by itself, so it uses the PS2SDK, gsKit and three modules from the console's ROM, and therefore needs a BIOS to run. Shows trigger pressure. No memory-card write (the brief does not ask for one here) |
| `tools/build-padtest.js` | ps1-idrive `tools/build-padtest.js` | Builds in the ps2dev container, named by digest; the source goes in and the program comes out through pipes, nothing is mounted |
| `tools/check-elf.sh` | halflife-idrive `tools/build/check-elf.sh` | That one checks which libraries a program asks for. These programs ask for none, so this one checks that, and reads every instruction |
| `tools/node8.js` | ps1-idrive | Unchanged |
| `tools/core.js`, `tools/bench.js`, `test/run.js` | new | Run `ps2-core` on the PC (through WSL), the timed runs under every setting, the tests |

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

## The emulator

**LRPS2 (`libretro/parallel-ps2`), pinned at `29d310e2` of 2026-12-11.** The owner said yes on 2026-12-11. RECON.md, section 9, has the comparison and the reasons. Its recompilers are PCSX2's, so its figures stand for the family; that claim is to be checked on the PC against the official PCSX2 before anything goes to the car. Play! gets one timed run on the PC with its renderer that draws nothing.

## The plan, for the owner to change

### Phase 1: on the PC

Each step stops if it fails, and says so.

| | Step | Where it stands |
|---|---|---|
| 1 | Pin LRPS2 as a submodule. Build `ps2-core` with zig as one static file for `x86_64-linux-musl`, `-march=silvermont`: `--version`, and a `--check` that needs no BIOS | **Done on the PC**, 2026-12-11 |
| 2 | The frontend: ps1-idrive's `ps1_core.c` under this project's name, with a timed run that reports each thread's processor time a picture | **Written and built.** Only its paths without a game have run |
| 3 | Pad Test for the PS2, from source in this repository (ps2sdk in a container): every button, both sticks, a tone, a frame counter | **Built, never run** |
| 4 | With the BIOS: Pad Test, free homebrew that works the console harder, and the owner's games. For each, saved places in the scenes that count, made by `ps2-core` itself | **Waits for the BIOS dump and the folder of game dumps**, read where they are |
| 5 | The same scenes in the official PCSX2 for Windows on this PC: is `ps2-core` as fast, and is its picture right | Waits for 4. PCSX2 was not found in the usual places on this PC; fetching it needs the owner's OK |
| 6 | Play!, built without a window, with its renderer that draws nothing: its one thread's time a picture on the same games | Waits for the games |
| 7 | The sweep (`tools/bench.js`, written; its settings are checked against the built emulator). Memory really held; the weight of a saved place | Waits for 4 |
| 8 | Report: a table of each game and setting with each thread's milliseconds a picture, and times 5.3 as the car's floor. Which games are already out, which are worth the car. Then stop | Waits for 7 |

What the PC figures will be able to say: a floor. A game whose busiest thread needs more than 3.1 ms a picture here should not hold full speed on the car (16.7 ms, at the smallest factor measured between the two machines), and a setting that does not help here will not help there. What they cannot say: the real factor for an emulator, the HMI's share, heat.

### Phase 2: the benchmark on the car

Designed after Phase 1; this much is fixed by the brief and the rules.

- **What the Store installs:** the tool `clucraft-ps2-loader` (the service's scripts, `ps2-core`, the sound's player, the licence texts) and the app `clucraft_ps2` with one drawn screen. The files under `/var/opt/clucraft-ps2-loader/versions/<version>`, two units and the Store's drop-ins in `/etc/systemd/system`, the programs' names on the crash handler's list and the unit's on the recovery manager's, the app in its own folder with its own user. **Undone** by removing the app, then the tool, in the Store.
- **What it writes while it runs:** the BIOS copied from the stick into its own folder (4 MiB, with the two small files the emulator keeps beside it); the frame file and the console's memory in `/dev/shm`, which is memory; its figures into the app's log (2 MB at most). The emulator also makes six empty folders under its system folder when it loads a game.
- **The service runs as `nobody` and nothing of it is root**, as halflife-idrive's does. The root part ps1-idrive's loader has is for the phone's firewall rule, which the benchmark does not have.
- **The Store's check stays light:** the service answers, `ps2-core --check` runs (it takes no memory to speak of and writes nothing). Never the benchmark.
- **Buttons, each its own, in this order:** (1) does it load, and has the processor what the build uses; (2) the recompiler's memory, as `nobody` (`--check memory`); (3) the sweep on saved places from the stick; (4) ten minutes of the best setting at the console's pace, a line every 15 s; (5) only with a yes: the plain EGL context probe, a separate small program; (6) picture and sound once.
- **It never starts by itself, runs only while parked, holds at the temperature ceiling, and has a Stop on the screen.**

## Decisions made so far, for the owner to overrule

1. **The working folder was empty**, so `clucraft/ps2-idrive` was cloned into it. `nes-idrive`, `snes-idrive`, `halflife-idrive` and `plex-idrive` were cloned beside it, as CLAUDE.md says (plex-idrive for its copy of the kit). `ps1-idrive` was there, with uncommitted work of the owner's: read, not touched.
2. **Other people's sources are read in `.cache/ref/`**, which git ignores: PCSX2, LRPS2, Play!, the Store, the upstream kit, one file of the Linux kernel.
3. **The work is committed on branches**, `phase-0` and on top of it `phase-1`, not on `main`, and not pushed.
4. **The kit:** halflife-idrive's copy (M850i-amn `0dfa583`), because it can show a frame file. Not copied yet.
5. **The probe's scripts:** halflife-idrive's `20-usb-snapshot.sh`, `90-free-space.sh` and `check.sh`, unchanged, and a new `30-ps2.sh`. All pass the check that they use only the ten allowed commands (on the PC). None has run on the car.
6. **`.gitattributes`** as in the siblings: Unix line endings for everything that is piped to the head unit's shell or built there.
7. **Fetched onto the PC for Phase 1:** zig 0.14.1 (pip, into `.cache/`, as ps1-idrive does), LRPS2 as a submodule, and the ps2dev project's container image for the Pad Test (`ps2dev/ps2dev`, 290 MB, pulled into WSL's Docker and named by its digest). Node 8.17 was taken from ps1-idrive's `.cache`, where its own tool had fetched and verified it.
8. **Two checks, not one.** `--check` is light enough for the Store to run by itself. `--check memory` takes a fault on purpose and starts the emulator's memory, so it is a button of the benchmark and never runs unasked.
9. **AVX, FMA and LZCNT are hidden from the emulator on every processor**, so a figure from the PC is of the code the head unit would run, and no build for the PC alone exists.
10. **Memory cards are the emulator's own files** in the folder given as `--saves`; the frontend does not handle them as ps1-idrive's does. Keeping them packed (question 9 below) would be the loader's job.
11. **Pad Test uses the console's own gamepad and sound modules** (`rom0:`) and the SDK's `audsrv`, as the SDK's samples do, and forces the 60 Hz picture on every console. It writes no memory card.
12. **`.gitignore` lets one program file in:** `loader/games/Pad_Test.elf`. Every other `.elf` stays out.
13. **`README.md`'s first paragraph and file table** were brought up to date. `CLAUDE.md` and `PROMPT.md` are untouched; CLAUDE.md is behind on three things (the 390 MB, ps1-idrive having run on the car, LRPS2's address).

## Waiting on the owner

**The one that blocks everything now:**

2. **The BIOS dump and the game dumps: where are they on this PC?** Give `tools/bench.js` the BIOS file and the folder; both are read where they are (the BIOS through a link in a scratch folder outside the repository, because the emulator writes beside it). Without them Phase 1 ends here.

The others of the brief's six:

1. Which PS2 games count most. The gate is judged on those.
3. Which pads are at hand. (Seen on the PC: usbipd-win is installed and remembers an Xbox One controller; no pad was plugged in on 2026-12-11.)
4. ps1-idrive on the car: its README answers "since 2026-12-09". The self-check line has not been read; the probe reads it.
5. How much room games from a phone may take. Overtaken by the 390 MB: see 8.
6. The SSH key and the car's address, when the car is awake.

From the reading:

7. **Is `libretro/parallel-ps2` the LRPS2 that was meant?** (The word on the emulator was given: LRPS2.)
8. **Games from the USB stick only**, the phone's page for the BIOS, memory cards and covers?
9. **Memory cards kept packed** on the head unit (unpacked in memory while a game runs), and **one saved place in all**, written when the game is left and when the loader stops?
10. **OK for the read-only probe** (`30-ps2.sh`, and `20-usb-snapshot.sh` with a PS5 pad plugged in if there is one), and separately **OK for `df`** (`90-free-space.sh`).
11. **The benchmark's share of the processor:** 250% of the four cores, with `Nice=10`, leaving the HMI the core and a half it uses at rest?
12. **The temperature ceiling:** hold at 95 C as proposed in the brief, with a line in the log from 85 C?

New in Phase 1:

13. **May the official PCSX2 for Windows be downloaded to this PC** (from pcsx2.net), as the yardstick for step 5? And a Play! build for step 6?
14. **Free homebrew "that works the console harder":** none is on this PC. Name what you would accept, or say that I may pick and fetch some (open-source demos built from source in the same container would be my choice).

## Risks carried forward

- **LRPS2 is a moving tree** that nobody vouches for on x86. Wrong pictures or a crash in a game would make its frame rates worth nothing. The PC comparison with the official PCSX2 is there to catch that before the car.
- **Nothing of the frontend that needs a running game has run.** The picture path, sound, gamepad, saved places and the per-thread figures were written from the emulator's source and ps1-idrive's working frontend; the first run with a BIOS will find what is wrong in them.
- **Pad Test has never run.** If the console's own modules do not behave as the SDK's samples expect in this emulator, it will show a line saying so, not a gamepad.
- **A crash of a program the crash handler does not know restarts the head unit.** As in the siblings: the names in `crashNames`, `LimitCORE=1`, the program undumpable, fatal signals turned into a plain exit. New here: the emulator takes page faults on purpose, so the order of the handlers matters (RECON.md, section 4). Tested on the PC: a fault of the emulator's own is handed back, any other ends the program with exit code 111 and no core file. The emulator's handler covers four threads at most; whether that is enough under every setting is to be seen with a game.
- **The emulator reserves gigabytes of address space** and takes its console memory from `/dev/shm`. Whether the head unit's kernel settings allow that as `nobody` is in the probe (the settings) and in the benchmark's second button (the fact).
- **Three or four busy cores for ten minutes is new for this head unit.** Nothing longer than two minutes at half a core has been logged there.
- **A GPU that hangs takes the HMI and the reversing camera's picture with it.** Nothing of this project opens the GPU before the context probe, and that waits for a yes.
- **The 390 MB are shared.** A PS2 memory card written at the wrong moment could be the file that fills them and makes a PS1 or NES save fail. The loader has to ask for the room that is left before every write, as ps1-idrive's loader 0.2.1 does.
