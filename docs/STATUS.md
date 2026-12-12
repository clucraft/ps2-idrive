# Status

Last updated 2026-12-11.

- **Phase 0 (reading): done on the PC.** One step of it is left: the read-only probe of the car, which waits for the owner's OK, the SSH key and the car's address. What was read is in [RECON.md](RECON.md).
- **Phase 1 (on the PC): a game has been timed, and the answer it points to is no.** With the owner's BIOS (SCPH-39001, USA, v1.60) and his dump of Grand Theft Auto III, `ps2-core` plays the game on the PC from power-on into the first street, by a script, with nobody at the gamepad. Seven scenes have been timed under 19 settings. **On four cores of the PC the game's busy street runs at 82% of a PlayStation 2's speed**; the head unit's cores are estimated at a fifth to a seventh of those, and it has two and a half of them to give.
- **Nothing of this project has run on the car.** Every figure below is the PC's.

## The figures, and what they say

**All of this is the PC** (Ryzen 7 9800X3D, the emulator held to four of its cores, in WSL2), 2026-12-11, with `ps2-core` at LRPS2 `29d310e`. `node tools/bench.js --bios FILE --cpus 0,2,4,6 --bios-screen --slow --scenes out/scenes/gta3.scenes.json` prints the whole table (133 runs, half an hour); each run's full line is in `out/` (not in git).

As the core ships: recompilers, the software renderer with two drawing threads.

| Scene | Frames a second | Times the console's speed | Processor time a frame, all threads | The console's processor | Each drawing thread | The thread that feeds them | 99 frames in 100 within | Memory at most |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Pad Test (a console with next to nothing to do) | 1543 | 25.7 | 0.98 ms | 0.39 ms | 0.14 ms | 0.33 ms | 0.8 ms | 293 MB |
| The BIOS's start-up animation, no game | 238 | 4.0 | 8.7 ms | 1.1 ms | 2.9 ms | 1.9 ms | 5.3 ms | 339 MB |
| The screen the BIOS then waits on | 236 | 3.9 | 8.4 ms | 0.5 ms | 3.0 ms | 1.9 ms | 5.1 ms | 339 MB |
| GTA III: its opening film (drawn by the console, not a video) | 273 | 4.6 | 8.6 ms | 2.9 ms | 1.9 ms | 1.9 ms | 8.8 ms | 430 MB |
| GTA III: on foot at the bridge, at night, nothing moving | 268 | 4.5 | 9.2 ms | 2.6 ms | 2.7 ms | 1.2 ms | 8.2 ms | 449 MB |
| GTA III: driving from the bridge into the city | 126 | 2.1 | 17.2 ms | 3.5 ms | 6.1 ms | 1.4 ms | 46.8 ms | 466 MB |
| **GTA III: stopped at a crossing, traffic and people around** | **49** | **0.82** | 41.1 ms | 3.1 ms | **18.6 ms** | 1.4 ms | 41.0 ms | 455 MB |

- A frame has 16.7 ms. **At the crossing the PC itself is below full speed**: each of the two drawing threads needs 18.6 ms of a frame, and nothing else in the table is near that.
- The game draws 30 pictures a second of its own (every second frame is a new one), in every scene, as it does on a console.
- "99 frames in 100 within" shows the stutter an average hides: on the drive, one frame in a hundred takes 47 ms or more on the PC.
- **The drawing is two thirds to nine tenths of the processor time in every game scene**, and it is what grows when the street fills. The console's processor stays at 2.6 to 3.5 ms a frame throughout.

### What each setting did, on the game

| Setting | Film | Bridge | Drive | Crossing | What it does |
|---|---:|---:|---:|---:|---|
| as it ships | 273 | 268 | 126 | 49 | frames a second |
| no drawing thread | 227 | 174 | 76 | 27 | all the drawing on the thread that feeds it |
| one drawing thread | 229 | 179 | 78 | 27 | |
| three drawing threads | 294 | 296 | 152 | 63 | the fourth core's worth: only where a core is free |
| textures not smoothed | 291 | 289 | 168 | 49 | coarser picture; nothing at the crossing |
| cycle skipping, mild | 275 | 260 | 175 | 49 | |
| cycle skipping, moderate | 281 | 274 | 177 | 50 | the game draws 27 pictures of 30 on the drive |
| cycle skipping, maximum | 307 | 315 | 259 | 67 | the game draws 23 to 27 of 30: faster because it shows less |
| the vector unit's own thread (six PC cores, see below) | 294 | 272 | 126 | 49 | the console processor's thread a quarter to two thirds lighter; more frames only in the film |
| "instant VU1" off | 216 | 238 | 133 | 49 | slower in two scenes, 5% faster on the drive |
| the host doing the second processor's modules | 275 | 268 | 127 | 49 | nothing (but see below) |
| fast disc reads | 276 | 270 | 135 | 49 | |
| looser floating point | 283 | 276 | 130 | 50 | |
| fast memory off | 260 | 245 | 118 | 48 | 3 to 9% slower, 20 to 25 MB less |
| the slower clock, 75, 60, 50% | 276 | 269 | 126 | 49 | **nothing at all: this emulator does not apply it** (below) |
| all the cheap ones together | 272 | 275 | 197 | 50 | |
| no recompiler (the interpreter) | 43 | 41 | 36 | 29 | 23 to 27 ms a frame on the console's processor alone |

- **Only the drawing threads move the heavy scene**, and they move it by using more cores, which the head unit does not have to give.
- **Everything on the console processor's side is worth little here**, because that processor is not what the game waits for. Cycle skipping at its strongest gains a third at the crossing by making the game itself drop pictures.
- **The slower clock does nothing in this revision of the emulator.** The setting is read, and then the larger of it and a per-game patch's value is used; without a patch that value is the normal clock, so a slower one never wins (`effective_ee_cycle_rate()` in the core's `libretro/main.c`). Every run with it gave the same picture as the baseline, dot for dot. A trial copy with that one line changed (built into `.cache/`, never the shipped file; the core's source put back after) showed what it would do: at 50% the drive goes from 126 to 220 frames a second and the crossing from 49 to 61, because the game then draws 23 to 28 pictures of 30. The console processor's own thread got no lighter at the bridge (2.65 to 2.68 ms). It is cycle skipping by another name.
- **The vector unit's thread was refused under the four-core pin on this PC**, by the emulator's own count of cores: it counted two (it looks at the first four processors, which on this PC are two cores with two threads each). So those rows of the sweep are the baseline again. Measured apart on six PC cores, with and without: the console processor's thread drops from 2.6 to 1.7 ms at the bridge and from 3.1 to 2.4 at the crossing, the new thread takes 1.0 to 1.9 ms, 17 MB more. The frame rate rises only in the film (271 to 294); elsewhere the drawing is what is waited for. The head unit has four cores and no second threads, so the count should come out right there; that is for the benchmark's first button to show.
- "The host doing the second processor's modules" and "fast disc reads" were started from a kept place, where the game's modules are already loaded; for those two the rows say little.
- **Frame skipping is not there** to be tried.

### What this says about the head unit, and how far

The only factor measured between the two machines is Half-Life's software renderer: the PC is 5.3 to 7.2 times the head unit, core for core. The head unit's own software keeps about one and a half of its four cores busy. Put on the figures above, **and it is an estimate until the car has been measured**:

| Scene | Processor time a frame on the head unit | Cores that is, at full speed | The best it could do on the two and a half cores left |
|---|---:|---:|---:|
| Pad Test | 5 to 7 ms | 0.3 to 0.4 | full speed |
| The BIOS's own screens | 44 to 62 ms | 2.7 to 3.7 | 67 to 94% |
| GTA III: the opening film | 45 to 62 ms | 2.7 to 3.7 | 68 to 92% |
| GTA III: on foot at the bridge | 49 to 66 ms | 2.9 to 4.0 | 63 to 86% |
| GTA III: driving into the city | 91 to 124 ms | 5.5 to 7.4 | 34 to 46% |
| GTA III: at the crossing | 218 to 296 ms | 13 to 18 | **14 to 19%** |

- The last column is kind: it assumes the work spreads evenly over the cores, which it does not (the console's processor is one thread, the feeder another), and that the HMI gives up nothing.
- **So by the PC's figures the software renderer cannot carry this game on the head unit**: about two thirds to nine tenths of full speed in its emptiest scenes, a third to a half while driving, a fifth to a seventh where the street is busy. No setting in the sweep closes a gap of that size. The ones that help do it by spending cores the head unit lacks, or by making the game show fewer pictures.
- **The hardware renderer** would take the drawing off the processor. What stays is the console's processor, 14 to 25 ms a frame by the same estimate (5 to 19 with the vector unit on its own thread), and the thread that talks to the GPU, which has not been measured with a real GPU driver anywhere. **Even with the drawing gone, this game would sit at the edge on the processor alone.** And whether the head unit's GPU and its Mesa can run that renderer at all is not known; it stays behind the context probe and the owner's yes.
- Pad Test fits with room to spare, so the benchmark's baseline will run. That is all that can be said to fit.

What the figures cannot say: the real factor for this emulator (an emulator leans on the caches harder than Half-Life does, so the true factor is more likely larger than smaller), what the HMI leaves over under load, heat, and any game but this one. Grand Theft Auto III is one large 3D game of 2001; a 2D game would be a different question, and no such game has been named or timed.

**Why the crossing costs seven times the bridge is not known.** Same game, same night, twenty seconds apart. It is not the smoothing of textures (turning that off changed nothing there). It has not been compared with the official PCSX2, so it is also not known whether this is the game's own weight or a slow path in this emulator's software renderer; question 13 below would settle it.

**Memory, really held:** 293 MB for Pad Test, 339 MB for the BIOS's screens, **430 to 466 MB in the game** (the resident peak; 20 to 25 MB less without fast memory, 17 MB more with the vector unit's thread). A `MemoryLimit` has to stand well above that: 600 MB at the least.

**A saved place** weighs 50.7 MB as the emulator writes it. Packed (gzip, fastest setting) one of the BIOS's screen is 3.8 MB, **one of the game at the crossing 16.3 MB**. On the head unit, where 390 MB is all there is for every console's saves together, it would have to be kept packed, and one at a time.

## Phase 1 so far: what is built and where it ran

Everything in this table is **on the PC** (Ryzen 7 9800X3D, Windows 11, the Linux programs in WSL2), on 2026-12-11. None of it says anything about the head unit.

| What | Result |
|---|---|
| `loader/ps2-core`: LRPS2 at `29d310e` with this project's frontend, one static file for x86-64 Linux (musl), `-march=silvermont`, software renderer only | 6,366,456 bytes. `node core/build.js --check` builds it again and gets the same bytes. A build from nothing takes 26 seconds here |
| `ps2-core --version` | `ps2-core 1 LRPS2 29d310e` |
| `ps2-core --check` (the light one, for the Store's check) | `ok`, in under 10 ms, 1.5 MB, writes nothing |
| `ps2-core --check memory` (for the benchmark's second button) | All six steps `ok`: code written into memory and run; the console's memory taken from `/dev/shm` and mapped twice; 4 GB of addresses reserved; a page fault taken on purpose and handed back through the emulator's handler; a real fault ending the program with a plain exit code and no core file; and the emulator's own start (its memory, its 4 GB area, its handler) as far as the message that there is no BIOS. 20 ms, 14 MB, writes nothing |
| The same two checks as root in an Alpine container | Pass. A game as root is refused (`will not run a game as root`) |
| Without a BIOS: a timed run, and a game started the way the loader will | Both end with the emulator's own message (`Could not find any valid PS2 BIOS File in ...`) and exit code 3, no crash |
| Every instruction in `ps2-core` read (`tools/check-elf.sh`) | No AVX, AVX2, AVX-512, FMA or BMI instruction in the file. 23 LZCNT instructions, all in the FLAC decoder, on a path it takes only when told the processor has LZCNT, which the frontend never tells it |
| `loader/games/Pad_Test.elf`, built from `padtest/padtest.c` with the PS2SDK in a container | 218,676 bytes, the same bytes from two builds |
| With the BIOS: the self-check (`--check --system DIR --game Pad_Test.elf`) | `ok ...: 120 frames in 274 ms, 106 pictures of 640x448` (the first of those frames are the console starting) |
| With the BIOS: Pad Test played through the frontend's packets, at the console's pace | 59.9 pictures a second of 640 x 448; 192,192 bytes of sound a second (48000 Hz); a button lights its key and a tone comes back; the left stick moves its dot; L2 half pressed fills half its bar, fully pressed all of it. 10 to 11% of one processor over all threads, 284 MB held |
| With the BIOS: a saved place | Written on request (50.7 MB) and when told to leave; the next start goes on from it |
| With the BIOS: pictures into the renderer's frame file instead of the connection | The header is right, the picture number advances, the stick's dot is in the brightness plane; the file is gone when the program ends |
| With the BIOS and no game: the BIOS's own start-up | Picture and its sound come through |
| Where the owner keeps the BIOS | Nothing written: the file is linked into a scratch folder in `/tmp`, and the emulator's own small files (the console's settings) land there |
| With the BIOS and the owner's dump of Grand Theft Auto III (USA, SLUS-20062, a 4.6 GB DVD image) | The emulator knows the disc, starts it and plays it: the makers' signs, the title, the loading screens, the opening film, and the game itself with its map, its clock and its instructions on the screen. Picture right to the eye in every scene looked at; not compared with another emulator |
| The game played by a script (`tools/scene.js --recipe tools/scenes/gta3.json`): 6766 frames from power-on | Presses the signs and the film away, gets into the car at Callahan Bridge and drives it down to the first crossing in Trenton. Run from the game's start twice: it arrived both times. Four places on the way are kept (50.7 MB each, in `out/scenes/`) |
| Timed runs from a kept place, the gamepad scripted | The same place and script give the same last picture, dot for dot, run after run |
| Where the owner keeps the game | Nothing written: one file, 4,640,997,376 bytes, dated 2019 as before. Memory cards and the console's settings go to a scratch folder in `/tmp` |
| Tests (`npm test`, and `npm run test:node8` on Node 8.17) | 15 of 15 pass on both. With a BIOS named (`PS2_BIOS=<file>`), 20 of 20: the five more play Pad Test, by hand and by script |

**One fault was found by the first run, and it was in Pad Test, not in the emulator:** its tone never started, because the SDK's sound module counts half of its buffer as waiting before it has been given anything, and Pad Test waited for that to drain. Fixed, and the test now listens for the tone.

**A second fault was found by the game, in the frontend:** Grand Theft Auto III never saw the sticks. A DualShock 2 has a button that turns its sticks on, the emulator's pad starts with them off, and this game does not turn them on itself. The pads this project reads have no such button, so `ps2-core` now starts both pads with their sticks on (`pcsx2_analog_mode1` and `2`; the app can ask otherwise).

What has **not** been done: any game but this one; sound of the game listened to (the timed runs throw it away); a game played by hand; a memory card written by a game; a second gamepad; changing discs; the kit showing the frame file (only the file itself was read back); anything on real hardware.

### The levers the emulator has

`ps2-core --options` lists what LRPS2 at this commit can be told, with what this program starts each at. The ones `tools/bench.js` tries, each alone and then some together: the software renderer's threads (0 to 3; the core ships with 2), textures not smoothed, the vector unit's own thread (MTVU), "instant VU1", the console processor's clock at 75, 60 and 50%, cycle skipping in three strengths, the second processor's modules done by the host ("HLE emulation"), fast disc reads, the looser floating point, fast memory off, and the interpreter for comparison. What each did is in the table above.

- **Frame skipping is not there.** This core has no such option, so that lever from the brief cannot be tried with it.
- **The slower clock is there by name only** at this commit (above).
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
| `tools/core.js`, `tools/bench.js`, `test/run.js`, `test/play.js` | new | Run `ps2-core` on the PC (through WSL), the timed runs under every setting, the tests |
| `tools/scene.js`, `tools/scenes/gta3.json` | new | Plays a game to a place with nobody at the gamepad and keeps the place; a recipe writes a whole way into one game down (button presses and frame counts, nothing of the game). For this, `ps2-core --bench` learned three things: `--pad` (a script for the gamepad), `--keep` (write the place the run ended at), and two more figures in its line: the time 99 frames in 100 stay within, and how many pictures differ from the one before (the game's own frame rate, which the emulator's does not tell) |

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
| 2 | The frontend: ps1-idrive's `ps1_core.c` under this project's name, with a timed run that reports each thread's processor time a picture | **Done on the PC**: Pad Test played through it |
| 3 | Pad Test for the PS2, from source in this repository (ps2sdk in a container): every button, both sticks, a tone, a frame counter | **Done on the PC**: runs in `ps2-core` with the BIOS |
| 4 | With the BIOS: Pad Test, free homebrew that works the console harder, and the owner's games. For each, saved places in the scenes that count, made by `ps2-core` itself | Pad Test, the BIOS's own screen and **Grand Theft Auto III: done on the PC**, four kept places in the game. Homebrew waits for a word; other games for their dumps |
| 5 | The same scenes in the official PCSX2 for Windows on this PC: is `ps2-core` as fast, and is its picture right | **Open, and it matters more now**: it would say whether the crossing's weight is the game's or this emulator's. PCSX2 is not on this PC; fetching it needs the owner's OK |
| 6 | Play!, built without a window, with its renderer that draws nothing: its one thread's time a picture on the same games | Open. Needs the owner's OK to fetch and build it |
| 7 | The sweep (`tools/bench.js`). Memory really held; the weight of a saved place | **Done on the PC**: seven scenes, 19 settings |
| 8 | Report: a table of each game and setting with each thread's milliseconds a picture, and times 5.3 as the car's floor. Which games are already out, which are worth the car. Then stop | **Done for the one game there is** (the top of this file). By it, Grand Theft Auto III is out with the software renderer. Stopped here for the owner's word |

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
13. **`README.md`'s first paragraph and file table** were brought up to date. `PROMPT.md` is untouched. `CLAUDE.md` was changed in one place only, the BIOS rule (14), and is still behind on three things (the 390 MB, ps1-idrive having run on the car, LRPS2's address).
14. **The BIOS rule was changed at the owner's word** (2026-12-11): his BIOS files are his own dumps of consoles he had, kept in a folder on the PC, and which one is used is his to say. CLAUDE.md says so now, with the old wording beside it. Claude Code still never downloads one. For the PC measurements the SCPH-39001 one is used (USA, v1.60); the two SCPH-10000 ones are left alone.
15. **The BIOS with no game is timed as a scene of its own** (`--bios-screen`), because it needs nothing but the BIOS and is the first real drawing load there is.
16. **Pad Test shows the sound queue's size** beside "SOUND ON", so it can be seen on the car whether sound flows.
17. **The owner's game dump** was given as `Downloads\Grand Theft Auto III (USA)(PS2).iso`, which is a folder; the image is the one file in it. It is read where it is, through WSL, and never copied.
18. **Both pads start with their sticks on.** The emulator's own default is off, for games that expect the player to press the pad's ANALOG button; the pads this project reads have none. The app can still ask for off.
19. **A game is timed from kept places, not from its start**, and the way to each place is a recipe in the repository (`tools/scenes/`). The places themselves are 50 MB of the console's memory with the game in it and stay in `out/`, out of git.
20. **The scenes chosen in Grand Theft Auto III:** the opening film, standing at the bridge, the drive down into the city, and stopped at the first crossing with traffic. They are the first two minutes of the game, at night; nothing later in the game has been looked at.
21. **A trial copy of the emulator was built once with one line of the core changed**, to see what the slower clock would do if it were applied. It went into `.cache/` and the core's source was put back; the shipped `ps2-core` is built from the pinned source as it is.
22. **Sweeps are run on four PC cores** (`--cpus 0,2,4,6`), as many as the head unit has. One pair of runs used six, because the emulator would not start the vector unit's thread on four of this PC's (above).

## Waiting on the owner

**The decision this report asks for:**

0. **Is this enough to stop, or should the car be measured?** By the PC's figures the software renderer is out for Grand Theft Auto III by a factor of five to seven in a busy street, and the hardware renderer would at best be at the edge. The benchmark on the car (Phase 2) would replace the estimate with the head unit's own figures; it costs the Store package, one restart of the head unit, and a BIOS and a game on a stick. It is the owner's call, and nothing is built for the car without it.

2. **Other game dumps**, if the gate is to be judged on more than this one. A 2D game or a light early one would be the other end of the range. `node tools/bench.js --bios FILE --games FOLDER` times any game from its start; scenes inside a game need a recipe like `tools/scenes/gta3.json`, which takes about an hour a game to write.

The others of the brief's six:

1. Which PS2 games count most. The gate is judged on those. (One has been given: Grand Theft Auto III.)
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

13. **May the official PCSX2 for Windows be downloaded to this PC** (from pcsx2.net), as the yardstick for step 5? It would say whether the crossing in Grand Theft Auto III is as heavy in the emulator everyone uses, and whether the picture agrees. And a Play! build for step 6?
14. **Free homebrew "that works the console harder":** none is on this PC. Name what you would accept, or say that I may pick and fetch some (open-source demos built from source in the same container would be my choice).

## Risks carried forward

- **LRPS2 is a moving tree** that nobody vouches for on x86. Wrong pictures or a crash in a game would make its frame rates worth nothing. The PC comparison with the official PCSX2 is there to catch that before the car.
- **One game has run, for two minutes of its own time, by script.** Changing discs, a memory card written by a game, and hours of play have not been exercised. The emulator's database had no fix for this game and none was needed for what was seen.
- **The drawing is the bottleneck in every scene timed**, and the software renderer is the only renderer this project may use before the owner's yes.
- **Two settings the brief counts on do not work as named in this revision of the emulator** (the slower clock not at all; the vector unit's thread depends on the emulator's own count of cores). The emulator's tree changes daily, so both may differ at a later commit.
- **A crash of a program the crash handler does not know restarts the head unit.** As in the siblings: the names in `crashNames`, `LimitCORE=1`, the program undumpable, fatal signals turned into a plain exit. New here: the emulator takes page faults on purpose, so the order of the handlers matters (RECON.md, section 4). Tested on the PC: a fault of the emulator's own is handed back, any other ends the program with exit code 111 and no core file. The emulator's handler covers four threads at most; whether that is enough under every setting is to be seen with a game.
- **The emulator reserves gigabytes of address space** and takes its console memory from `/dev/shm`. Whether the head unit's kernel settings allow that as `nobody` is in the probe (the settings) and in the benchmark's second button (the fact).
- **Three or four busy cores for ten minutes is new for this head unit.** Nothing longer than two minutes at half a core has been logged there.
- **A GPU that hangs takes the HMI and the reversing camera's picture with it.** Nothing of this project opens the GPU before the context probe, and that waits for a yes.
- **The 390 MB are shared.** A PS2 memory card written at the wrong moment could be the file that fills them and makes a PS1 or NES save fail. The loader has to ask for the room that is left before every write, as ps1-idrive's loader 0.2.1 does.
