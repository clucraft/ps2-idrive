# Status

Last updated 2026-12-12, after the app and its loader were built on the PC, the loader was tried as root in the PC's WSL, and the repository was made public.

- **Nothing of this project has run on the car.** Every figure in this file is the PC's, and a PC figure says nothing about the car.
- **Phase 0 (reading): done on the PC.** The read-only probe of the car has not been run: no key and no address have been given, and the owner asked on 2026-12-11 whether building could go on without it. It could, and did. What was read is in [RECON.md](RECON.md).
- **Phase 1 (measuring on the PC): done for one game**, twice. With the software renderer the head unit is estimated too slow for Grand Theft Auto III: about half speed in a street, a third in rain. With a GPU doing the drawing the PC's figures no longer say no: one and a half to two and a half of the head unit's cores by the one factor there is, the busiest thread at or just under a frame's time. Whether the head unit's GPU and BMW's graphics library can run that renderer, and how fast, no PC figure can say. The tables are below, unchanged.
- **Phase 2 (the benchmark on the car): set aside at the owner's word** (2026-12-11: "I would say skip the benchmark", and then "why can't you just build it for the car's gpu?"). **The gate in the brief has therefore not been passed. It has been stepped over.** The app's own panel and log give the figures the benchmark would have given, from the first game played.
- **Phase 3 (the app and its loader, on the PC): built.** An app `clucraft_ps2` 0.1.0 and a loader `clucraft-ps2-loader` 0.1.0 as the Store wants them, two emulator programs (the processor draws; the graphics chip draws), the phone's page, the gamepad's and the sound's programs. On the PC the app plays Pad Test and a disc from a "stick" through the real loader and the real emulator with the owner's BIOS, and the tests pass on the PC's Node and on Node 8.17. The loader has been root in the PC's WSL, with the page, the emulator and its helper as `nobody` (2026-12-12). The next section says what ran and what did not.
- **Pushed on 2026-12-12, at the owner's word:** the branch `phase-1`, and `main` moved forward to it.
- **Public since 2026-12-12, at the owner's word**, so the Store can read it. Nothing has been installed from it, by anyone, as far as is known here. Before that the author on every commit was changed to the owner's GitHub name (decision 48).
- **Phase 4 (the car): not begun.** The steps, what each writes on the head unit and how it is undone, are in "Phase 4: what to try on the car" below. Each waits for the owner's word.

## Phase 3: the app and its loader, on the PC

**Everything in this section is the PC** (Ryzen 7 9800X3D, Windows 11, the Linux programs in WSL2), 2026-12-11 and 12. None of it says anything about the head unit.

### What is built

| | |
|---|---|
| The app, `app/` → `store/clucraft_ps2@0.1.0.tgz` | 102 files, 967 KiB, built by `npm run build:store`. ps1-idrive's app with a PS2's settings, three picture widths, a panel that shows "N of 60 a second", each thread's load and who draws, and a video layer for the picture (`app/videoview.js`). No SDK, no game, no BIOS and no emulator in it |
| The loader, `loader/` (a Store tool) | `service.js` and its helpers, the units, `component.json` with all four programs in `crashNames`. 17.4 MB installed |
| `loader/ps2-core`: the processor draws | 6,370,184 bytes, SHA-256 `27b553b9…65c9c6`. Static (musl), `-march=silvermont`. `npm run check:core`: the committed file is what the source gives |
| `loader/ps2-core-gl`: the graphics chip draws | 6,699,392 bytes, SHA-256 `2a41aa23…ed7e8b`. A glibc program that wants nothing newer than glibc 2.27, names its loader at `/lib/ld-linux-x86-64.so.2`, and opens `libEGL.so.1` and `libgbm.so.1` by name when it runs. `npm run check:core:gl`: the same |
| Both, every instruction read (`tools/check-elf.sh`) | No AVX, FMA or BMI. 23 LZCNT in the FLAC decoder, on a path never taken (as before) |
| `loader/ps2-usbpipe`, `loader/ps2-sound` | 1,634,430 and 2,146,533 bytes; ps1-idrive's Go source under this project's names and not a line different otherwise, built with the Go on this PC (1.26.5), two builds the same bytes. `check-elf.sh` is not for these: Go's runtime carries AVX code that it uses only on a processor that has it. The NES loader's two programs, which have run on this car, are the same source but for 12 lines in the gamepad's and 2 in the sound's; ps1-idrive's README says its own have run there since 2026-12-09 |
| `core/options.txt` | Every option the emulator has, as `ps2-core --options` prints them. A test holds the app's settings to this list |
| `patches/idrive7-apps/video.patch` | The one thing added to the kit: the renderer's `video` operation (below) |

### What ran, and how

| | |
|---|---|
| `npm test` and `npm run test:node8`, no BIOS named | `test/run.js` (the emulator alone): 17 of 17, and the group that needs a BIOS skipped. `test/app.js` (the app, the loader, the page, the Store package): 72 of 72, and the group that needs a BIOS skipped. The same on the PC's Node and on Node 8.17 |
| The same with `PS2_BIOS=<the owner's file>` (linked into a scratch folder, never copied) | `test/run.js`: 22 of 22. `test/app.js`: 75 of 75. The same on both Nodes; the last full run was on 2026-12-12, after the last change to the code |
| The same again on the Linux build of Node 8.17, inside WSL and not through Windows (2026-12-12) | 22 of 22 and 75 of 75. Here the loader hands the emulator the app's connection itself, as on the head unit, and the parts of the tests that only a Linux can run are run |
| **The loader as root** (`npm run try:root`: inside WSL, as root there, on the Linux Node 8.17), 2026-12-12 | 7 of 7. The service is root and is told nothing about staying as it is. The library's folder is made by root and handed over; what is in it is made by `nobody`. A stand-in BIOS on a "stick" is taken in as `nobody`'s file. The phone's page runs as `nobody` in no other group; a memory card sent to it is `nobody`'s file and comes out again. Pad Test is played by the emulator as `nobody` in no other group, on the app's own connection, 59.9 of 59.94 a second; its place is packed by `nobody` and it goes on from there. A disc on the "stick" (root's, readable by everybody) is played. The graphics library is asked as `nobody` **in the group of the render node** (the kernel's `vgem` stand-in, `crw-rw---- root:render`, the shape of the car's `root:video`), and Pad Test is drawn that way. A kept place is forgotten. When the service ends, nothing it started is left, nothing of a game is left in memory, and every file in the library is `nobody`'s. **This is Ubuntu's kernel and the PC's graphics library, not the head unit's**, and not systemd: the socket handed over by systemd, the socket's group, the firewall rule, the gamepad's reader as the app's user and the sound's player in the sound group were not part of it |
| Pad Test through the real loader, the processor drawing | 59.9 pictures of 640 x 448 a second (of 59.94), sound at 48000 Hz, a button changes the picture; all threads together 10% of one PC core; 285 MB. Left, its place is packed into the library and named as this game's; started again, it goes on from there. A blank memory card is not kept |
| A disc on a "stick" (`tools/disc.js` makes a small PS2 disc image around Pad Test) | Listed with the disc's own id beside its name, started by the BIOS from the disc's `SYSTEM.CNF` |
| The question to the graphics chip, then Pad Test with it drawing | On the PC's Mesa software driver (llvmpipe: desktop OpenGL 4.5 core): the question is answered, the answer kept, and the game draws at the same size and pace, all threads 37 to 40% of one PC core. **This is not a GPU, and not the car's graphics library.** The way in is the one the brief allows: EGL on a GBM device made from a render node, a context with no surface, made plainly. Tried on 2026-12-12 against a stand-in render node (the kernel's `vgem`, loaded into the PC's WSL for the purpose and gone with its next restart): the question is answered on `/dev/dri/renderD128`, and Pad Test draws through it, 302 pictures of 640 x 448 in a timed run. The test suite names no device and takes whichever way the PC's library offers |
| The picture into the renderer's frame file | The file's header, a new file for every new size, and the shapes: 640 x 448 as drawn, 640 x 480 for a 4:3 place, 796 x 448 for 16:9, 1142 x 448 for the whole screen, each with the pace kept. Read back by a test; **no renderer has shown it** (the kit's PC emulator shows no video) |
| The app in the kit's emulator (`npm run emu`), with the dev loader and the real emulator | The shelf with Pad Test; PLAY; the picture with the panel beside it: "60 of 60 a second", "busiest thread 6%, all 10% of a core"; the setting *Draw with the graphics chip* switched on: asked, answered, "Drawn by: The graphics chip", 38% of a core. On the PC the picture comes through the app's connection |
| The app's pages drawn into pictures (`npm run shots`) | Games, Add games, Settings, as PNGs |

Faults found by these runs, and fixed. **The place a game was left at could be taken for another game's for a moment**: the packed place was in the library before the note saying whose it is. The note is taken away first now. **WSL shuts down after a minute with nothing running in it**, and its next start empties `/tmp`, where the dev loader links the BIOS; the dev loader keeps WSL awake while it runs.

**A file from a phone that was refused before it was read could reach the phone as a broken connection**, with the reason lost: the page answered while the file was still on its way. It showed as a test that failed once in five runs on Node 8. A small file is read to its end and thrown away before the answer now; a big one is answered and cut off, as before. ps1-idrive's page answers the same early way.

Two more came out of the trial as root (2026-12-12). **Root still removed a few files by name in `nobody`'s folders**: where a game was left and its note, and the 50 MB of a game's place in memory. A folder swapped for a link would have had root remove a file of those names somewhere else. The helper removes them now, as `nobody`, and a test holds the service to one removal by name, its own socket. **A loader that ended in mid-game left that game's 50 MB in memory** until the head unit's next start (seen when the trial itself crashed on a mistake of mine). Before its first game a loader now has what a loader that is gone left there taken away.

A fifth was found by reading, not by a run, and it would have mattered on the car. **The loader's root part wrote a few small files into folders that belong to `nobody`, by name** (which game was left, the chip's answer, a list of discs, the BIOS off a stick), handed folders in there over to `nobody`, and cleared a game's folder in memory. The emulator is `nobody` and makes code from a game's data; a link left in one of those folders would have led root to any file on the head unit. All of that is done by a helper that is `nobody` now (`loader/pack.js`), and a test holds the service to it. ps1-idrive's loader has two of these spots, the ones this project copied (`loader/games.js`: the library's folders handed over through `statSync` and `chownSync`, and the disc list written by root). ps1-idrive was not touched.

### How the picture gets to the screen: which kit, and why

The brief asked that both kits be checked.

- **The upstream kit** (cauliflowermossgrape/idrive7-apps at `64486c5`, the one ps1-idrive vendors) has no `video` operation. An app screen with `"chrome": false` talks to the renderer in the upstream dialect, where pixel pictures work and video files do not.
- **The fork** (M850i-amn/idrive7-apps at `0dfa583`, in halflife-idrive and plex-idrive as `kit/`) has `video`. But its runtime differs from upstream's in every file (`renderd.js` by 264 lines, `record.js` 197, `display.js` 236, `mgu.js` 319, `canvas.js` 160), and those two projects follow another Store convention: the app is built on the head unit by `kit/tools/build.py`, and draws the whole screen itself.

**Taken: the upstream kit, as ps1-idrive vendors it, with one patch** (`patches/idrive7-apps/video.patch`, 100 lines) that adds only the `video` operation, in the fork's own lines. So ps1-idrive's whole way of building, its PC emulator and its Store package carry over unchanged, and what differs from a kit that has run on this car is small enough to read. The app opens **a second connection** to the renderer in the native dialect, as a layer that holds nothing but the video, placed exactly over the picture's place (`app/videoview.js`, cut down from halflife-idrive's `fullview.js`). The page keeps the first connection, with the controller and the touch buttons, as in ps1-idrive and nes-idrive, and leaves the picture's place transparent, so either of the two layers may be on top.

**This has not run on a car, and it is the part of the app most likely to need a second try there.** Two connections of one app, each with a layer, is what Half-Life and Plex do on this car; this pairing of one upstream and one native is new. If the renderer says it shows no video, the pictures go through the app's connection as in ps1-idrive: four times the bytes through Node 8, which will cost frames.

The renderer keeps a video's shape (it fits the picture into its rectangle, centred), so a 640 x 448 picture would not fill a 4:3 or a 16:9 place. The emulator's frontend is therefore told the shape of the place (`ps2_shape=960x720` and the like) and makes the file's pictures in it: wider or higher than the console drew them, never smaller. The mixing across is done a byte at a time and has not been timed on an Atom.

### What is not done, and not tried

- **Anything on the car.**
- **The loader as root on a head unit.** In the PC's WSL it has been root, and the page, the emulator and the helper were `nobody` (above). Not tried anywhere: the socket that systemd hands over and its group, the firewall rule, the gamepad's reader as the app's user, the sound's player in the sound group. The PS1 and NES loaders do these on the car with the same code.
- **A real game saving onto its memory card through the loader.** The card's path is tested with the stand-in and with Pad Test (which writes none); Grand Theft Auto III has been played by the emulator alone, not through the loader, and has not saved.
- **A real GPU.** llvmpipe only.
- **A real gamepad, a real phone, real sound.** Stand-ins, as in the siblings' tests.
- **How hard L2 and R2 are pressed** does not reach the game through the app (the emulator's frontend takes it; the app's packet does not carry it yet). **A second player.** **Changing discs in mid-game.**
- **A guess of the time before a file is sent from the phone.** The page shows the size and the room before, and the time left once the file is on its way.
- **The cap for games from a phone**: the brief says to decide it together once the free space is known. Until then: one file of 3 GB at the most, and never more than the room the head unit gives (about 340 MB after what is kept back).

## The figures, and what they say

**All of this is the PC** (Ryzen 7 9800X3D, the emulator held to four of its cores, in WSL2), 2026-12-11, with `ps2-core` at LRPS2 `29d310e`. Each run's full line is in `out/` (not in git).

### The software renderer, which is what `loader/ps2-core` has

`node tools/bench.js --bios FILE --cpus 0,2,4,6 --bios-screen --scenes out/scenes/gta3.scenes.json --scenes out/scenes/gta3-smoke.scenes.json` prints the whole table (180 runs, half an hour).

As the core ships: recompilers, two drawing threads.

| Scene | Frames a second | Times the console's speed | Processor time a frame, all threads | The console's processor | Each drawing thread | The thread that feeds them | 99 frames in 100 within | Dots drawn a frame, in screens | Memory at most |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Pad Test (a console with next to nothing to do) | 1537 | 25.6 | 0.99 ms | 0.38 ms | 0.15 ms | 0.32 ms | 1.0 ms | | 293 MB |
| The BIOS's start-up animation, no game | 236 | 3.9 | 8.7 ms | 1.1 ms | 3.0 ms | 1.8 ms | 5.3 ms | | 339 MB |
| The screen the BIOS then waits on | 236 | 3.9 | 8.4 ms | 0.5 ms | 3.1 ms | 1.9 ms | 5.0 ms | | 340 MB |
| GTA III: its opening film (drawn by the console, not a video) | 273 | 4.6 | 8.6 ms | 2.9 ms | 1.9 ms | 1.9 ms | 8.6 ms | 3.9 | 430 MB |
| GTA III: on foot at the bridge, at night, nothing moving | 267 | 4.4 | 9.3 ms | 2.7 ms | 2.7 ms | 1.3 ms | 8.2 ms | 6.5 | 449 MB |
| GTA III: driving from the bridge into the city | 142 | 2.4 | 15.5 ms | 3.8 ms | 5.1 ms | 1.6 ms | 34.5 ms | 9.5 | 464 MB |
| **GTA III: in a car at a crossing, traffic and people around** | **162** | **2.7** | 13.2 ms | 3.3 ms | 4.3 ms | 1.3 ms | 20.5 ms | 7.4 | 459 MB |
| GTA III: driving off from that crossing | 160 | 2.7 | 13.4 ms | 3.3 ms | 4.4 ms | 1.4 ms | 12.2 ms | 7.7 | 455 MB |
| GTA III: the same crossing in rain | 112 | 1.9 | 19.1 ms | 3.5 ms | 7.0 ms | 1.5 ms | 21.4 ms | 7.9 | 458 MB |
| GTA III: a car whose engine smokes, by a wall | 60 | 0.99 | 34.5 ms | 3.4 ms | 14.9 ms | 1.3 ms | 32.7 ms | 35.3 | 455 MB |

- A frame has 16.7 ms. **Only the smoking car brings the PC itself down to the console's speed.**
- "Dots drawn a frame" is from a trial copy that counts them: how many times the 640 x 448 picture is filled over, all layers together. The street is seven to eight screens. Smoke is another 29: the game draws it as large see-through layers, one over the other, and 82% of all the dots in that scene are of that one kind. The software renderer's time follows the dots, and the kind of dot counts too: rain has few more of them than a dry street, and each drawing thread needs 7.0 ms for it instead of 4.3.
- The game draws 30 pictures a second of its own (every second frame is a new one), in every scene, as it does on a console.
- "99 frames in 100 within" shows the stutter an average hides: on the drive into the city, one frame in a hundred takes 35 ms or more on the PC.
- The console's processor stays at 2.7 to 3.8 ms a frame throughout. **The drawing (the two threads and the one that feeds them) is two thirds to nine tenths of the processor time in every game scene.**
- The two BIOS rows were measured a second time. In the long sweep the first ten settings of the start-up animation came out a quarter slow (172 frames a second for the baseline); something else was busy on the PC in those two minutes. Measured again alone, they agree with the first report (238).

**The first report's "crossing" (49 frames a second, 0.82 of a console) is withdrawn.** It was a smoking car and was written up as a busy street. Its place cannot be made again (see "the console's clock" below); the smoking-car row above is the same kind of scene from a recipe that can.

#### What each setting did, on the game

Frames a second.

| Setting | Film | Bridge | Into the city | Crossing | Driving off | Rain | Smoke | What it does |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| as it ships | 273 | 267 | 142 | 162 | 160 | 112 | 60 | |
| no drawing thread | 226 | 175 | 89 | 105 | 106 | 68 | 33 | all the drawing on the thread that feeds it |
| one drawing thread | 232 | 182 | 92 | 108 | 108 | 69 | 33 | |
| three drawing threads | 293 | 293 | 167 | 190 | 184 | 132 | 78 | 7 to 31% more frames for 4 to 11% more processor time: only where a core is free |
| textures not smoothed | 290 | 283 | 179 | 201 | 200 | 154 | 91 | **a quarter to a half more in the street, and a fifth to a third less processor time**; a coarser picture |
| cycle skipping, mild | 272 | 257 | 168 | 169 | 157 | 112 | 59 | |
| cycle skipping, moderate | 280 | 273 | 213 | 208 | 176 | 138 | 76 | the game draws 26 to 29 pictures of 30 in the city |
| cycle skipping, maximum | 301 | 312 | 254 | 246 | 236 | 168 | 117 | the game draws 21 to 27 of 30: faster because it shows less |
| the vector unit's own thread (six PC cores; without it there: 279, 268, 144, 164, 163, 113, 59) | 296 | 273 | 141 | 163 | 161 | 113 | 59 | the console processor's thread a quarter to two thirds lighter; more frames only in the film |
| "instant VU1" off | 215 | 235 | 141 | 154 | 153 | 106 | 58 | slower everywhere |
| the host doing the second processor's modules | 268 | 266 | 142 | 161 | 159 | 113 | 60 | nothing (but see below) |
| fast disc reads | 272 | 266 | 140 | 161 | 159 | 113 | 59 | |
| looser floating point | 284 | 275 | 146 | 169 | 169 | 116 | 60 | |
| fast memory off | 258 | 241 | 132 | 146 | 148 | 105 | 58 | 3 to 10% slower, 20 to 25 MB less |
| the slower clock, 75, 60, 50% | 273 to 277 | 266 to 268 | 141 to 142 | 161 to 162 | 159 to 160 | 111 to 113 | 59 to 60 | **nothing at all: this emulator does not apply it** (below) |
| all the cheap ones together | 281 | 274 | 217 | 189 | 179 | 144 | 75 | the game draws 26 to 29 of 30 |

- **Not smoothing textures is the one setting that makes the drawing itself cheaper** without the game showing fewer pictures. (The first report said it did nothing at the crossing. That was the smoke.)
- More drawing threads help by using more cores, which the head unit does not have to give.
- **Everything on the console processor's side is worth little here**, because that processor is not what the game waits for.
- **The slower clock does nothing in this revision of the emulator.** The setting is read, and then the larger of it and a per-game patch's value is used; without a patch that value is the normal clock (`effective_ee_cycle_rate()` in the core's `libretro/main.c`). A trial copy with that one line changed showed, on the first set of scenes, that it is cycle skipping by another name: the game drops pictures.
- **The vector unit's thread was refused under the four-core pin on this PC** by the shipped build: it counts two cores there (it looks at the first four processors it may use, which on this PC are two cores with two threads each). So it was measured on six. The head unit has four cores and no second threads, so the count should come out right there; that is for the benchmark's first button to show.
- "The host doing the second processor's modules" and "fast disc reads" were started from a kept place, where the game's modules are already loaded; for those two the rows say little.
- The interpreter was not timed again. On the first set of scenes it gave 29 to 43 frames a second, 23 to 27 ms a frame on the console's processor alone.
- **Frame skipping is not there** to be tried.

### With a GPU doing the drawing: a trial, on the PC only

**This is not the program the Store installs, and it has been nowhere near the car.** A second build (`node core/build.js --gl --out .cache/trial-gl`) has the emulator's OpenGL renderer and a small piece that gives it a GPU (`core/gl_trial.h`): a context from EGL with no window, the picture drawn into a framebuffer, fetched back only for the one picture a run keeps. On the PC's Linux side the GPU is the Ryzen's own small one, through Mesa 26.0.8's Direct3D driver (`GALLIUM_DRIVER=d3d12`, "D3D12 (AMD Radeon(TM) Graphics)").

`PS2_CORE=<this folder>/.cache/trial-gl/ps2-core node tools/bench.js --bios FILE --cpus 0,2,4,6 --no-pad-test --gl core --env GALLIUM_DRIVER=d3d12 --scenes ...` prints the table.

Desktop OpenGL (the driver gives 4.6 core), the same four cores, the same kept places:

| Scene | Frames a second | Processor time a frame, all threads | The console's processor | The thread that feeds the GPU | The GPU driver's own thread | 99 frames in 100 within | Memory at most |
|---|---:|---:|---:|---:|---:|---:|---:|
| The opening film | 315 | 5.2 ms | 2.9 ms | 2.0 ms | 0.2 ms | 9.2 ms | 746 MB |
| On foot at the bridge | 353 | 4.7 ms | 2.7 ms | 1.7 ms | 0.3 ms | 6.3 ms | 738 MB |
| Driving into the city | 254 | 6.1 ms | 3.6 ms | 2.0 ms | 0.5 ms | 7.6 ms | 793 MB |
| In a car at a crossing | 305 | 5.2 ms | 3.2 ms | 1.7 ms | 0.3 ms | 4.9 ms | 780 MB |
| Driving off from the crossing | 297 | 5.2 ms | 3.2 ms | 1.7 ms | 0.3 ms | 6.3 ms | 752 MB |
| The crossing in rain | 283 | 5.6 ms | 3.4 ms | 1.9 ms | 0.3 ms | 5.3 ms | 768 MB |
| A car whose engine smokes | 284 | 5.5 ms | 3.4 ms | 1.8 ms | 0.4 ms | 5.3 ms | 757 MB |

The same with the vector unit on a thread of its own, which is the setting that counts once the drawing is off the processor:

| Scene | Frames a second | Processor time a frame, all threads | The console's processor | The vector unit's thread | The thread that feeds the GPU | The GPU driver's own thread |
|---|---:|---:|---:|---:|---:|---:|
| The opening film | 356 | 5.2 ms | 1.0 ms | 1.9 ms | 2.1 ms | 0.2 ms |
| On foot at the bridge | 427 | 4.4 ms | 1.7 ms | 1.1 ms | 1.3 ms | 0.3 ms |
| Driving into the city | 278 | 6.0 ms | 2.8 ms | 1.1 ms | 1.6 ms | 0.5 ms |
| In a car at a crossing | 357 | 4.9 ms | 2.3 ms | 1.0 ms | 1.3 ms | 0.3 ms |
| Driving off from the crossing | 341 | 5.1 ms | 2.4 ms | 1.0 ms | 1.3 ms | 0.3 ms |
| The crossing in rain | 343 | 5.4 ms | 2.5 ms | 1.1 ms | 1.4 ms | 0.3 ms |
| A car whose engine smokes | 326 | 5.3 ms | 2.5 ms | 1.0 ms | 1.4 ms | 0.4 ms |

- **The processor's work no longer depends on what is drawn.** Smoke, rain and an empty bridge are within a third of each other, where the software renderer has a factor of four between them.
- **What is left is the console's processor** (2.7 to 3.6 ms a frame on one thread, or 1.0 to 2.8 with the vector unit's work moved to a second) and the thread that hands the drawing to the GPU (1.3 to 2.1 ms).
- **OpenGL ES 3.1 does as well as desktop OpenGL here**: 320, 355, 254, 301, 293, 283 and 284 frames a second in the same seven scenes, the picture at the crossing the same dot for dot, and 620 to 669 MB instead of 738 to 793. That matters because OpenGL ES is what another owner's head unit reports; whether BMW's library gives a desktop context is not known.
- **The picture is right**: at the crossing and at the smoking car the GPU's picture and the software renderer's differ in 0.2% of their dots by more than a shade (edges of things), and to the eye not at all.
- The renderer's own cheap settings change nothing: the least exact blending, and never fetching a picture back from the GPU. Cycle skipping at its strongest takes the processor time to 4.4 to 5.0 ms.
- Under the same four-core pin this build did start the vector unit's thread. It is a glibc program, and glibc's count of processors does not look at the pin where musl's does; that is the likely reason, and it was not looked into further. On six cores the figures were the same.
- The time under "99 frames in 100" includes the first appearance of things, when the GPU's programs are built. On this PC the driver builds them on threads of its own (25 of 49). The head unit's driver is from 2019 and may build them on the drawing thread, where each would be a pause.
- **Memory is higher**: the renderer keeps the game's textures a second time for the GPU, and on the head unit the GPU's memory is the same memory.

### What this says about the head unit, and how far

The only factor measured between the two machines is Half-Life's software renderer: the PC is 5.3 to 7.2 times the head unit, core for core. The head unit's own software keeps about one and a half of its four cores busy, so two and a half are left: 41.7 ms of processor time in a frame of 16.7 ms. Put on the figures above, **and it is an estimate until the car has been measured**:

**The software renderer**, as shipped:

| Scene | Processor time a frame on the head unit | Cores that is, at full speed | The best it could do on the two and a half cores left |
|---|---:|---:|---:|
| Pad Test | 5 to 7 ms | 0.3 to 0.4 | full speed |
| The BIOS's own screens | 44 to 63 ms | 2.7 to 3.8 | 67 to 94% |
| GTA III: the opening film | 45 to 62 ms | 2.7 to 3.7 | 67 to 92% |
| GTA III: on foot at the bridge | 49 to 67 ms | 2.9 to 4.0 | 62 to 85% |
| GTA III: driving into the city | 82 to 112 ms | 4.9 to 6.7 | 37 to 51% |
| GTA III: at the crossing | 70 to 95 ms | 4.2 to 5.7 | **44 to 59%** |
| GTA III: the crossing in rain | 101 to 138 ms | 6.1 to 8.2 | 30 to 41% |
| GTA III: a smoking car | 183 to 249 ms | 11 to 15 | 17 to 23% |

- The last column is kind: it assumes the work spreads evenly over the cores, which it does not, and that the HMI gives up nothing.
- With textures not smoothed the crossing comes to 54 to 73%, the rain to 41 to 55%, the smoking car to 25 to 34%.
- **So by the PC's figures the software renderer cannot carry this game on the head unit at full speed anywhere, and in a street it would run at about half.** That is a smaller gap than the first report gave (a fifth to a seventh), and it is still a no. Half speed is not playable, and every effect that fills the screen with see-through layers would take it lower.

**With the GPU drawing**, the vector unit on its own thread, **if the head unit's GPU and driver cost the processor what the PC's did**:

| Scene | Processor time a frame on the head unit | Cores that is, at full speed | Its busiest thread | The best the processor would allow |
|---|---:|---:|---:|---:|
| The opening film | 27 to 37 ms | 1.6 to 2.2 | 11 to 15 ms | full speed |
| On foot at the bridge | 23 to 32 ms | 1.4 to 1.9 | 9 to 12 ms | full speed |
| Driving into the city | 32 to 43 ms | 1.9 to 2.6 | 15 to 20 ms | 83% to full speed |
| At the crossing | 26 to 35 ms | 1.6 to 2.1 | 12 to 17 ms | full speed, with nothing to spare |
| Driving off | 27 to 37 ms | 1.6 to 2.2 | 13 to 17 ms | 96% to full speed |
| The crossing in rain | 28 to 39 ms | 1.7 to 2.3 | 13 to 18 ms | 93% to full speed |
| A smoking car | 28 to 38 ms | 1.7 to 2.3 | 13 to 18 ms | 92% to full speed |

- **By this the processor would just about do**: every scene timed lands between five sixths of full speed and full speed. That is the edge, not a margin. Without the vector unit's thread the console's processor alone needs 14 to 26 ms a frame, which is two thirds of full speed at worst.
- **The factor is the weak leg.** It comes from one program that is not an emulator. An emulator's recompiled code leans harder on the processor's caches than Half-Life does, so the true factor is more likely larger than smaller; at ten, the crossing's busiest thread would need 23 ms and the game would run at 72%. The PS1 emulator's self-check line on the car would give a recompiler's own factor, and the read-only probe reads it.
- **None of this says anything about the GPU itself.** The PC's GPU is many times the head unit's HD Graphics 505, so its time does not show here at all. The smoking car asks for 35 screens of blended dots a frame, 600 million dots a second at full speed, from a GPU that shares its memory with the processor and that the HMI draws with too. Whether it has that to give while the HMI stays smooth is not known, and a stuttering HMI is a failed test whatever the game does.
- **Nor about the driver.** The processor time of "the thread that feeds the GPU" is this emulator's work plus the PC's driver (Mesa 26, through Direct3D). The head unit's is Mesa's i965 driver of about 2019, and what it costs is not known in either direction.
- **Nor whether it runs at all.** The renderer asks for desktop OpenGL 3.3 with `GL_ARB_shading_language_420pack`, or OpenGL ES 3.1 with `shader_io_blocks`, `draw_elements_base_vertex` and `draw_buffers_indexed` (all three are part of ES 3.2). It works without `clip_control`, `blend_func_extended`, `texture_barrier`, `buffer_storage` and `copy_image`, but less exactly or more slowly. Another owner's head unit reports OpenGL ES 3.2, which would be enough to start; this car's has never been asked.
- **The way in would have to be built again for the car.** The trial lets Mesa pick the device. On the car the only allowed way is a GBM device on `/dev/dri/renderD128`, after a plain context probe has passed and the owner has said yes. A GPU that hangs takes the HMI and the reversing camera's picture with it.
- Pad Test fits with room to spare, so the benchmark's baseline will run.

What the figures cannot say: the real factor for this emulator, what the HMI leaves over under load, heat, the head unit's GPU and its driver, and any game but this one. Grand Theft Auto III is one large 3D game of 2001, seen for its first two minutes, at night; a 2D game would be a different question, and no such game has been named or timed.

**Memory, really held:** 293 MB for Pad Test, 339 MB for the BIOS's screens, **430 to 464 MB in the game** with the software renderer (20 to 25 MB less without fast memory, 17 MB more with the vector unit's thread). A `MemoryLimit` has to stand well above that: 600 MB at the least. With the GPU drawing the trial held 620 to 669 MB (OpenGL ES) and 738 to 793 MB (desktop OpenGL) on the PC; how much of that is the PC's driver is not known.

**A saved place** weighs 50.7 MB as the emulator writes it. Packed (gzip, fastest setting) one of the BIOS's screen is 3.8 MB, **one of the game at the crossing 16.3 MB**. On the head unit, where 390 MB is all there is for every console's saves together, it would have to be kept packed, and one at a time.

### The console's clock, and why a recipe names one

The same button presses at the same frames did not end in the same street twice. The emulator sets the console's battery clock from the PC's clock at every start, and Grand Theft Auto III takes its chance from that clock: which cars and people are about, and so what the scripted drive runs into. `ps2-core` has a `--clock` now (the seconds since 1970 the console's clock shows when the game starts; without it, the real time as before), and a recipe names its clock.

- Each of three clocks was played twice from the game's start, by two builds of the emulator and with other copies running beside: the kept places came out the same, picture for picture (five of the six in `gta3.json` were compared, and the one in `gta3-smoke.json`). With another clock the game differs from the bridge on.
- Eight clocks were tried with the same presses. The car ended upright at a crossing with traffic in one (`tools/scenes/gta3.json` uses it), smoking against a wall in another (`tools/scenes/gta3-smoke.json`), on its roof in a third, and in one the player never got into it.
- The scripted drive knocks the car about either way. `gta3.json` then presses the game's own button code for health, which mends a car, and the one for rain. They are the game's own, and they change nothing outside the kept place.
- Two kept places made with the same clock are still not the same bytes (15 of 50 million differ in Pad Test), so there is no test that compares them byte for byte.

## Phase 1 so far: what is built and where it ran

Everything in this table is **on the PC** (Ryzen 7 9800X3D, Windows 11, the Linux programs in WSL2), on 2026-12-11. None of it says anything about the head unit.

| What | Result |
|---|---|
| `loader/ps2-core`: LRPS2 at `29d310e` with this project's frontend, one static file for x86-64 Linux (musl), `-march=silvermont`, software renderer only | 6,370,184 bytes now (6,366,712 when this table was written; the frontend has grown since). `node core/build.js --check` builds it again and gets the same bytes. A build from nothing takes 26 seconds here |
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
| The game played by a script (`tools/scene.js --recipe tools/scenes/gta3.json`): 7870 frames from power-on | Presses the signs and the film away, gets into the car at Callahan Bridge, drives it down to the first crossing in Trenton, mends it with the game's own button code, and turns the rain on with another. Six places on the way are kept (50.7 MB each, in `out/scenes/`) |
| The same recipe played again from the game's start, the console's clock set by the recipe | The same places, picture for picture. With another clock the game differs from the bridge on |
| A second recipe, the same presses under another clock (`tools/scenes/gta3-smoke.json`) | Ends against a wall with the car's engine smoking; also the same picture when played again |
| Timed runs from a kept place, the gamepad scripted | The same place and script give the same last picture, dot for dot, run after run |
| A trial copy with the emulator's OpenGL renderer (`node core/build.js --gl --out .cache/trial-gl`; **for the PC only, never the file the Store installs**) | Builds: 6,692,352 bytes, a glibc program that asks for nothing newer than glibc 2.27, its C++ runtime linked in. Its context probe (`--gl-probe`) on the PC's Linux side, with no window and no surface: desktop OpenGL 3.3 and 4.5 core and OpenGL ES 3.1 from the PC's GPU (OpenGL ES 3.2 is refused by that driver), and all four from Mesa's software driver. The game runs on it from the places the software renderer kept, and the picture is right |
| Where the owner keeps the game | Nothing written: one file, 4,640,997,376 bytes, dated 2019 as before. Memory cards and the console's settings go to a scratch folder in `/tmp` |
| Tests (`npm test`, and `npm run test:node8` on Node 8.17) | 16 of 16 pass on both. With a BIOS named (`PS2_BIOS=<file>`), 21 of 21: the five more play Pad Test, by hand and by script |

**One fault was found by the first run, and it was in Pad Test, not in the emulator:** its tone never started, because the SDK's sound module counts half of its buffer as waiting before it has been given anything, and Pad Test waited for that to drain. Fixed, and the test now listens for the tone.

**A second fault was found by the game, in the frontend:** Grand Theft Auto III never saw the sticks. A DualShock 2 has a button that turns its sticks on, the emulator's pad starts with them off, and this game does not turn them on itself. The pads this project reads have no such button, so `ps2-core` now starts both pads with their sticks on (`pcsx2_analog_mode1` and `2`; the app can ask otherwise).

**A third fault was found by playing the recipe a second time, in the tools:** the same presses ended in another street, because the console's clock was the PC's (above). The places timed for the first report could not be made again, and they are gone. `ps2-core` has `--clock` now, and the build sends the emulator's one question about the time of day through the frontend.

**A fourth was in how a scene was read, and it was mine:** the "crossing with traffic and people" of the first report, the scene its answer hung on, was a car with a smoking engine. The scripted drive had knocked the car about, and I took the weight of its smoke for the weight of the street. A trial copy that counts the dots of each kind of draw showed it: 31 to 33 screens of see-through layers a frame at the car's bonnet, about 5 for everything else. They stayed in every weather, went when the player walked away from the car, and went when the car was mended: the same crossing with the same traffic then ran at 181 frames a second instead of 52.

What has **not** been done: any game but this one; sound of the game listened to (the timed runs throw it away); a game played by hand; a memory card written by a game; a second gamepad; changing discs; the kit showing the frame file (only the file itself was read back); anything on real hardware.

### The levers the emulator has

`ps2-core --options` lists what LRPS2 at this commit can be told, with what this program starts each at. The ones `tools/bench.js` tries, each alone and then some together: the software renderer's threads (0 to 3; the core ships with 2), textures not smoothed, the vector unit's own thread (MTVU), "instant VU1", the console processor's clock at 75, 60 and 50%, cycle skipping in three strengths, the second processor's modules done by the host ("HLE emulation"), fast disc reads, the looser floating point, fast memory off, and the interpreter for comparison. What each did is in the table above.

With a GPU doing the drawing (the trial copy, `tools/bench.js --gl`), the processor's levers stay the same, and the hardware renderer adds its own: how exactly colours are mixed (`pcsx2_blending_accuracy`), whether pictures are fetched back from the GPU when the game asks (`pcsx2_hw_download_mode`), and the resolution (the console's own, as it starts; more would be the GPU's work).

- **Frame skipping is not there.** This core has no such option, so that lever from the brief cannot be tried with it.
- **The slower clock is there by name only** at this commit (above).
- "HLE emulation" replaces functions of the second processor's modules. It is not a replacement for the BIOS.

## What was taken from ps1-idrive, and what changed

| File here | From | What changed, and why |
|---|---|---|
| `core/build.js` | ps1-idrive `core/build.js` | The list of files is no longer kept by hand: it is read from LRPS2's own `Makefile.common`, with the switches that leave both hardware renderers out, because the tree has 324 files and changes daily. The game database is made in the build's temporary folder, as the core's own script makes it. Three things are switched for the head unit's processor: the decoders' AVX2, AVX-512 and BMI2 versions are not built (the files' own switches), and every question about the processor is compiled as a call to the frontend. An empty `sys/cdefs.h` is supplied, which musl lacks and one header asks for. The core's commit is cut to seven digits by the script, not by git, so another clone gives the same bytes. The one file that asks the time of day for the console's clock is compiled so that it asks the frontend (`--clock`). With `--gl` and a folder of its own it makes the trial copy with the OpenGL renderer, and refuses to put that where the Store's file is |
| `core/ps2_core.c` | ps1-idrive `core/ps1_core.c` | Same packets, queue, options, saved places and main loop. New: `--check memory`, `--bench` with each thread's processor time, `--options`; pictures as I420 into the renderer's frame file (`--frames`), since 640 x 448 at 60 a second through the socket is too much; 48000 Hz; a DualShock 2 with pressure for the two triggers; memory cards left to the emulator, which writes them as files itself (`--saves`); the emulator is told there is no GPU. AVX, FMA and LZCNT are hidden from the emulator on every processor, so the PC runs the code the head unit would. `RLIMIT_CORE` is 1, not 0: with the head unit's crash handler on a pipe, 0 does not stop a dump and 1 does. The fatal-signal handler is installed before the emulator's, so the emulator's page-fault handler sits in front of it and hands on what is not its own. At the end the game is unloaded in order, under a five-second alarm, so memory cards are closed |
| `core/gl_trial.h` | new | **For trials on the PC only, and compiled only into a build made with `--gl`**; `loader/ps2-core` has none of it, and a test holds the build to that. An OpenGL context from EGL with no window and no surface, made plainly (a version, and for desktop OpenGL the core profile; nothing else), a framebuffer for the finished picture, and reading it back for the one picture a run keeps. libEGL is opened by name when the program runs, so nothing is needed to build it. It is not the car's way in as it stands: it lets Mesa pick the device, where the car's rule is a GBM device on the render node |
| `core/cpu_model.c` | ps1-idrive `core/cpu_model.c` | Checks everything `-march=silvermont` lets the compiler use (also MOVBE, PCLMULQDQ, RDRAND, CMPXCHG16B, PREFETCHW, LAHF) and names the first thing missing |
| `core/mgvf.h` | written from mgu-store's `proto.h` | The frame file's header. halflife-idrive's copy is under the GPL with the engine; this one is the project's own |
| `padtest/padtest.c` | ps1-idrive `padtest/padtest.c` | The same screen at 640 x 448. A PS2 program cannot reach the gamepad or the sound chip by itself, so it uses the PS2SDK, gsKit and three modules from the console's ROM, and therefore needs a BIOS to run. Shows trigger pressure. No memory-card write (the brief does not ask for one here) |
| `tools/build-padtest.js` | ps1-idrive `tools/build-padtest.js` | Builds in the ps2dev container, named by digest; the source goes in and the program comes out through pipes, nothing is mounted |
| `tools/check-elf.sh` | halflife-idrive `tools/build/check-elf.sh` | That one checks which libraries a program asks for. These programs ask for none, so this one checks that, and reads every instruction |
| `tools/node8.js` | ps1-idrive | Unchanged |
| `tools/core.js`, `tools/bench.js`, `test/run.js`, `test/play.js` | new | Run `ps2-core` on the PC (through WSL), the timed runs under every setting, the tests |
| `tools/scene.js`, `tools/scenes/gta3.json`, `tools/scenes/gta3-smoke.json` | new | Plays a game to a place with nobody at the gamepad and keeps the place; a recipe writes a whole way into one game down (button presses, frame counts and the console's clock, nothing of the game). For this, `ps2-core` learned `--pad` (a script for the gamepad), `--keep` (write the place the run ended at), `--clock` (what the console's clock shows when the game starts), and two more figures in a timed run's line: the time 99 frames in 100 stay within, and how many pictures differ from the one before (the game's own frame rate, which the emulator's does not tell) |

### The app and the loader (Phase 3)

Copied from ps1-idrive's working tree as it stood on this PC on 2026-12-11, under this project's names (`ps1` → `ps2`, port 8496, logging id `OACC`). What is not in this table changed in its names only.

| File here | From | What changed, and why |
|---|---|---|
| `app/main.js` | ps1-idrive `app/main.js` | The settings are a PS2's and are passed on as the emulator's own options (`pcsx2_…`), each checked against `core/options.txt`. The picture goes to the video layer, and the page leaves its place open. The panel beside the picture shows the pace as "N of 60 a second", the load of all threads and of the busiest, who draws, and "Held: the head unit is too hot". The graphics chip is asked once when its setting is switched on. Says in plain words when no BIOS is there, and that FAT32 holds no file over 4 GB |
| `app/app.json` | ps1-idrive | The settings: three picture widths; *Draw with the graphics chip* (off); a core of its own for the vector unit; let the game fall behind (the emulator's frame skipping); the console's processor clock; cores that help draw; mixing of colours; skip the console's start-up screen. Version 0.1.0 |
| `app/videoview.js` | new, cut down from halflife-idrive's `fullview.js` | The second connection to the renderer, for the video layer alone (above) |
| `app/game.js`, `app/picture.js`, `app/sound.js` | ps1-idrive | The play request says whether the GPU may draw and whether the renderer shows video; the answer says who draws and names the frame file. Three widths, each as high as the screen. 48000 Hz |
| `loader/service.js` | ps1-idrive `loader/service.js` | A game's memory card and saved place live in memory while it runs and are packed into the library by a helper; one saved place in all; the BIOS is taken from the stick and is needed; the question to the graphics chip and its kept answer; `ps2-core-gl` started in the render device's group when the chip draws; the frame file; the heat read every 15 seconds and the game held at 95 C; the emulator's thread loads passed to the log; nothing written by root into `nobody`'s folders |
| `loader/games.js` | ps1-idrive `loader/games.js` | What a game is (`.iso`, `.chd`, `.cso`, `.zso`, `.cue` with `.bin`); the stick's folder `ps2` or `playstation2`; the disc's own id read from its `SYSTEM.CNF`, and a PlayStation disc told from a PlayStation 2 one by it; the BIOS known by its 4 MB and its table of contents; 8 MB cards as PCSX2 reads them; 48 MB of the room kept for what games save |
| `loader/pack.js` | new | The helper that is `nobody`: packs and unpacks a card and a place, and does the service's small writes |
| `loader/page.js` | ps1-idrive `loader/page.js` | Takes the BIOS, and memory cards in and back out; says that a big game belongs on a stick |
| `loader/core.js` | ps1-idrive | Two programs instead of one, and their arguments |
| `loader/systemd/clucraft-ps2-loader.service` | ps1-idrive | `CPUQuota=250%` (was 200%), `MemoryLimit=1100M` (was 384M), `TimeoutStopSec=25` so a place can be packed when the service stops. `LimitCORE=1`, `Nice=10` and the rest as they were |
| `loader/component.json`, `mgu-repo.json` | ps1-idrive | The names, the files, four programs in `crashNames` |
| `loader/src/ps2-usbpipe`, `loader/src/ps2-sound` | ps1-idrive | Names only |
| `loader/nft.js`, `unzip.js`, `covers.js`, `pictures.js`, `pad.js`, `sound.js`, `sockgroup.js`, `check.js`, `cleanup.js` | ps1-idrive | Names only |
| `tools/setup.js`, `emu.js`, `loader-dev.js`, `build-store.js`, `prebuilt.js`, `build-car.js`, `licenses.js`, `shots.js`, `pad-try.js` | ps1-idrive | The names; the second kit patch; the dev loader links the BIOS named by `PS2_BIOS` and keeps WSL awake; the licences are this emulator's |
| `tools/disc.js` | new | Makes a small PS2 disc image around a program, for the tests: no game is needed to test "a disc from a stick" |
| `test/app.js`, `test/fake-*.js` | ps1-idrive `test/` | The same tests for what is the same; new ones for what is new. ps1-idrive's `tools/core-try.js` was not carried over (`test/play.js` and `tools/scene.js` do its job here) |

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
| 4 | With the BIOS: Pad Test, free homebrew that works the console harder, and the owner's games. For each, saved places in the scenes that count, made by `ps2-core` itself | Pad Test, the BIOS's own screen and **Grand Theft Auto III: done on the PC**, seven kept places in the game. Homebrew waits for a word; other games for their dumps |
| 5 | The same scenes in the official PCSX2 for Windows on this PC: is `ps2-core` as fast, and is its picture right | **Open.** What made the first "crossing" heavy is answered without it (smoke). It would still say whether `ps2-core` is as fast as the emulator everyone uses and whether the pictures agree. PCSX2 is not on this PC; fetching it needs the owner's OK |
| 6 | Play!, built without a window, with its renderer that draws nothing: its one thread's time a picture on the same games | Open. Needs the owner's OK to fetch and build it |
| 7 | The sweep (`tools/bench.js`). Memory really held; the weight of a saved place | **Done on the PC**: ten scenes under 18 settings with the software renderer; the game's seven under six more with a GPU drawing (a trial copy) |
| 8 | Report: a table of each game and setting with each thread's milliseconds a picture, and times 5.3 as the car's floor. Which games are already out, which are worth the car. Then stop | **Done for the one game there is** (the top of this file), and done a second time at the owner's word ("measure more on the PC first"). By it, Grand Theft Auto III is out with the software renderer, and at the edge on the processor if the GPU draws. Stopped here for the owner's word |

What the PC figures will be able to say: a floor. A game whose busiest thread needs more than 3.1 ms a picture here should not hold full speed on the car (16.7 ms, at the smallest factor measured between the two machines), and a setting that does not help here will not help there. What they cannot say: the real factor for an emulator, the HMI's share, heat.

### Phase 2: the benchmark on the car

**Set aside at the owner's word on 2026-12-11.** No benchmark package was built. What it would have measured is in the app instead: the panel beside the picture shows the pace and the load, and the loader writes the temperature and the pace into the app's log every 15 seconds of a game.

### Phase 3: the app and the loader on the PC

Done: the section near the top of this file.

### Phase 4: what to try on the car, one step at a time

Nothing here is begun. Each step waits for the owner's word, and the next one for what the step before showed. Everything is installed and removed by the MGU Store; nothing is copied by hand.

| | Step | What it writes on the head unit | How it is undone |
|---|---|---|---|
| 0 | The repository where the Store can read it: pushed to `main`, and public. **The owner's word, twice** (both given, both done on 2026-12-12) | Nothing | Make it private again |
| 1 | *Optional, and cheap:* the read-only probe (`tools/probe/30-ps2.sh`, the ten allowed commands), and `df` with its own OK | Nothing | Nothing to undo. It would say which Mesa the car has, whether `libEGL.so.1` and `libgbm.so.1` are there under those names, how much room is free, and the PS1 emulator's self-check line |
| 2 | In the Store: install **PS2**, then **PS2 game loader** | The loader's files under `/var/opt/clucraft-ps2-loader/versions/0.1.0` (17.4 MB) and its `current` link; two units and the Store's drop-ins in `/etc/systemd/system`; four names on the crash handler's list, the unit's on the recovery manager's; the app in its own `/var/opt/public/oap/oap_<uid>/` (1 MB) | Uninstall both in the Store |
| 3 | Restart the head unit once, from the Store's settings. The Store then runs the loader's check: the service answers on its socket. No emulator runs | The socket in `/run` (memory) | If the check fails the Store takes the loader off by itself. Otherwise: uninstall |
| 4 | Open the app with no stick in. It should show its pages, say that no BIOS is there, and list Pad Test | The library's seven empty folders in `/var/opt/clucraft-ps2-loader/library`; the app's settings in its own folder; lines in the app's log (2 MB at most). The loader's first lines say whether the emulator loads and whether the processor has what the build uses | Uninstall; the library is expected to go with the loader (untried) |
| 5 | A stick with a folder `ps2/bios/` holding the owner's BIOS, put there by the owner. Then **Pad Test**, the processor drawing. The first time the emulator runs on the car, and the first time the picture goes through the video layer. To watch: is there a picture, "N of 60 a second", the load, the temperature in the log, and **is the HMI as smooth as before** | The BIOS into the library (4 MB, once). In memory only: the picture's file (under 2 MB), the console's memory, the game's folder. When Pad Test is left: its place, packed (a few megabytes), and a note of 30 bytes | Leave the game; uninstall takes the library |
| 6 | A game from the stick, the processor drawing, ten minutes. These are the benchmark's figures: the pace, each thread's load, the temperature every 15 seconds | The game's memory card when it saves (tens of kilobytes, each time a new file that takes the old one's place). Its place when it is left (about 16 MB, in place of the one before) | The app's *Start over* forgets the place; the phone's page takes a card out |
| 7 | **Only with a yes of its own:** the setting *Draw with the graphics chip*. Switching it on asks the chip once: `ps2-core-gl` opens `/dev/dri/renderD128`, makes a context plainly, reads what it got, draws nothing and ends. **This is the first step that touches the GPU, and the one with a risk to the screen** | The answer, a few hundred bytes (`gpu.json`), and the same lines in the log | Switch the setting off. If the screen hangs: the head unit's own restart |
| 8 | **Only if 7 said yes, and with another yes:** Pad Test with the chip drawing, then the game. To watch besides the pace: the HMI, CarPlay, and the reversing camera's picture while a game is held | Nothing more than step 6 | Switch the setting off: the processor draws again |

**What would count as a no:** the HMI stuttering at any step, whatever the game's pace; a temperature that reaches the hold; a pace far under 60 with every setting at its lightest.

## Decisions made so far, for the owner to overrule

1. **The working folder was empty**, so `clucraft/ps2-idrive` was cloned into it. `nes-idrive`, `snes-idrive`, `halflife-idrive` and `plex-idrive` were cloned beside it, as CLAUDE.md says (plex-idrive for its copy of the kit). `ps1-idrive` was there, with uncommitted work of the owner's: read, not touched.
2. **Other people's sources are read in `.cache/ref/`**, which git ignores: PCSX2, LRPS2, Play!, the Store, the upstream kit, one file of the Linux kernel.
3. **The work is committed on branches**, `phase-0` and on top of it `phase-1`. Pushed on 2026-12-12 at the owner's word, and `main` moved forward to `phase-1` (no force, no merge commit). What came after that push is local until the next one is asked for. The commits were written again on the same day (48); `phase-0` is local only.
4. **The kit:** ~~halflife-idrive's copy~~ changed in Phase 3, see 31.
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
23. **The emulator's OpenGL renderer was tried on the PC without asking first.** The brief says the hardware renderer is tried only after a plain context probe has passed and the owner has said yes. I read that as a rule for the car, where a hung GPU takes the HMI and the reversing camera's picture with it, and not for the PC's own GPU. If it was meant for the PC too, say so, and `core/gl_trial.h` and the `--gl` switches come out again. Nothing of the trial is in `loader/ps2-core`: the build refuses to put it there, and a test checks both that and that every line of the frontend that reaches a GPU is switched off in the shipped build.
24. **`loader/ps2-core` was built again** for `--clock` (6,366,712 bytes). Without `--clock` it does what it did: the console's clock is the real time.
25. **The recipe's clock was picked from eight tried**, for a drive that ends upright at a crossing with traffic and people. A second recipe keeps the clock under which the car ends smoking, because that is the heaviest drawing found so far.
26. **The game's own button codes are used as levers** in the recipe: the one for health, which mends the car, and the one for rain. They are part of the game, and what they change stays in the kept place in `out/`.
27. **Trial copies of the emulator with counters built in** (how many dots each kind of draw makes) were built into `.cache/`, and the core's source was put back each time, as in 21. The shipped file is built from the pinned source as it is.
28. **The first report's "crossing" figures are withdrawn**, not kept beside the new ones: the place they were measured at cannot be made again.
29. **One scene was dropped from the recipe after it was timed** (the crossing before the car is mended: 170 frames a second, much the same as after). I had named it for smoke that was not there under the recipe's clock.

Made in Phase 3:

30. **The app was built before the gate was passed**, at the owner's word (2026-12-11). The brief says not to build past the gate without it; the word was given, the gate was not passed.
31. **The kit is the upstream one with a small patch for video, and the app opens a second connection for the picture** (the reasons are near the top of this file). The kit's submodule was cloned from ps1-idrive's checkout on this PC, at the same commit; nothing was fetched for it.
32. **The emulator makes the frame file's pictures in the shape of their place on the screen**, because the renderer keeps a video's shape. Three widths: as on a TV (4:3, 960 wide), wider (16:9, 1280 wide), the whole screen. ps1-idrive's fourth, "the console's own dots", is gone: at 640 x 448 on a screen 720 high it is nearly the first.
33. **Both emulator programs are in the loader, and the graphics chip is off as it comes.** Switching the app's setting on is what asks the chip, and what lets it draw if it answers well. **I have taken that switch as the place where the owner's yes is given on the car.** If the GPU should rather be out of reach until a version made for it, say so: it is two lines in `component.json` and one setting.
34. **Where the game was left: one place in all, written when the game is left and when the loader stops.** Never on a timer. The brief asked for a proposal: this is it. What it costs: a head unit that loses power in mid-game goes back to where the game was last left; what the game itself saved is on its memory card.
35. **Memory cards are kept packed, and are in memory while a game runs.** Looked at every 4 seconds, packed into the library once still for 2 seconds and changed. A blank card is not kept.
36. **One BIOS in the library**: a new one takes the old one's place. Which console's it is, is the owner's to say; the PC's runs used SCPH-39001.
37. **Of the room the head unit gives, 48 MB are kept for what games save** (three packed places side by side), and 512 MB of the disk stay free.
38. **The game is held at 95 C and goes on at 85 C; `CPUQuota=250%`; `MemoryLimit=1100M`.** On the PC, with the processor drawing, Pad Test held 285 to 293 MB and Grand Theft Auto III 430 to 464 MB; with a GPU drawing the game held 620 to 793 MB in Phase 1's trial, and Pad Test 740 MB on the PC's software driver today; how much of that is the PC's driver is not known. On top comes the game's saved place for a moment (50 MB, in memory, which counts). The head unit had 2.2 GB available when it was read. Whether 1100 MB is enough for every game is not known.
39. **Logging id `OACC`; both versions 0.1.0.**
40. **The loader's root part writes nothing into `nobody`'s folders** (above). It costs a helper started for each small write.
41. **The GPU draws only for a request that asks for it.** A play request that says nothing about the GPU gets the processor.
42. **Pressure of L2 and R2, a second player, and a time guess before a phone's file is sent are left out of 0.1.0.**
43. **`vgem` was loaded into the PC's WSL twice** (as root in WSL, `modprobe vgem`), to have a render node to try the GBM way against. It is gone after WSL restarts.
44. **Read for this phase, on the PC:** the Store's `native/mgu-render/PROTOCOL.md`, through the GitHub CLI, for the video file's rules. Kept outside the repository.
45. **The loader was tried as root in the PC's WSL** (`tools/root-try.js`), on a Linux build of Node 8.17 that was on this PC already: ps1-idrive's own tool had fetched and verified it into its `.cache`. Nothing was downloaded. It wrote a folder in WSL's `/tmp` and `/dev/shm/clucraft-ps2`, and removed both. `vgem` was loaded into WSL a third time for it (43).
46. **Removals in `nobody`'s folders are the helper's too** (`pack.js`: `drop`, `dropat`), not only writes. Where a game is running, the helper is not waited for: the game's sound passes through the service.
47. **What a dead loader left in memory is taken away before the next loader's first game**, by the number of the process in its name, and only if no process of that number runs.
48. **The commits carry the owner's GitHub name** (his word, 2026-12-12), and the repository is public (his word, the same day). All ten commits were written again with `clucraft` and GitHub's no-reply address for that account as author and committer. Their files, messages and dates are what they were; every commit's id is new; the first commit's signature could not be kept, because a signature covers the author's line. GitHub goes on showing a commit by its id after no branch points to it, so the new history was not pushed over the old one: the repository that held the old commits was renamed `ps2-idrive-old` and stays private, and `ps2-idrive` was made anew from the new history, checked, and then made public. This repository's own git setting names the no-reply address now; the PC-wide setting is as it was. Before it was public, every commit's files (the built programs too) and messages were searched for a mail address, the PC's user name, a path of this PC, a key or a token, and for a game, a BIOS or a probe's output by name: none. CLAUDE.md still reads "stays private until the owner says otherwise"; he has now said otherwise.


## Waiting on the owner

**What this report asks:**

0. **Is this what you meant by "build it for the car's GPU"?** An app and a loader that are ready for the Store as far as a PC can make them, the GPU renderer in them but switched off until you switch it on, and nothing on the car.
1. ~~The repository is pushed and private.~~ Public since 2026-12-12 at the owner's word, with his GitHub name on the commits (48). The private `ps2-idrive-old` holds the commits as they were before; it is his to keep or delete.
2. **The steps for the car** are in "Phase 4" above. Step 1, the read-only probe, is still the cheapest thing there is, and it would say before anything is installed whether the car's graphics library has what `ps2-core-gl` opens by name. It needs the key and the address.
3. **The yes for the GPU on the car** is yours to give or keep (decision 33).
4. **Where the game was left** (decision 34), **the phone's cap** (3 GB a file now, and never more than the room there is), **the temperature** (95 C and 85 C): say if any should be otherwise.
5. **ps1-idrive's loader has the two root writes this project had** (`loader/games.js`). Worth the same fix there; it is your repository and I have not touched it.
6. ~~A Linux build of Node 8 on this PC~~ One was here already, in ps1-idrive's `.cache`; the loader has been root in WSL with it (above).

From before, still open:

2b. **Other game dumps**, if more than one game is to be judged. `node tools/bench.js --bios FILE --games FOLDER` times any game from its start.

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

13. **May the official PCSX2 for Windows be downloaded to this PC** (from pcsx2.net), as the yardstick for step 5? It would say whether `ps2-core` is as fast as the emulator everyone uses, with either renderer, and whether the picture agrees. And a Play! build for step 6?
15. **Was the OpenGL trial on the PC within the brief** (decision 23)?
14. **Free homebrew "that works the console harder":** none is on this PC. Name what you would accept, or say that I may pick and fetch some (open-source demos built from source in the same container would be my choice).

## Risks carried forward

- **The app was built on an estimate, not on a measurement.** By the PC's figures the software renderer is too slow on the head unit for the one game measured, and the GPU renderer is at the edge if the head unit's GPU can run it at all. The first game on the car may simply say no.
- **The picture's way to the screen is new** (two connections, one upstream and one native; a video layer under or over the page). It is the part most likely not to work the first time.
- **The loader has been root only in a PC's WSL.** The changes of user work there. What systemd does on the head unit (the socket, its group, the limits), the firewall rule and the two programs for the gamepad and the sound are first tried on the car.
- **`ps2-core-gl` asks the car for `libEGL.so.1` and `libgbm.so.1` by those names**, and for the functions of EGL 1.4 with the GBM platform. Another owner's car has them; this car's have not been read.
- **A game through the whole loader with a save on its memory card has not been played**, on the PC or anywhere.

- **LRPS2 is a moving tree** that nobody vouches for on x86. Wrong pictures or a crash in a game would make its frame rates worth nothing. The PC comparison with the official PCSX2 is there to catch that before the car.
- **One game has run, for two minutes of its own time, by script.** Changing discs, a memory card written by a game, and hours of play have not been exercised. The emulator's database had no fix for this game and none was needed for what was seen.
- **The drawing is the bottleneck in every scene timed**, and the software renderer is the only renderer this project may use on the car before the owner's yes.
- **A scene can be heavy for a reason nobody looked at.** The first report took a smoking car for a busy street. Every scene's picture is looked at now and its dots are counted, but a game has many effects of the smoke's kind (dust, fire, water, explosions), and each is a hole in the frame rate for the software renderer.
- **The hardware renderer's case rests on a PC's GPU and a PC's driver.** The head unit's GPU is slow, shares its memory with the processor and is the HMI's too; its driver is probably seven years older than the one measured (another owner's unit has Mesa 19; this one's has not been read); and the trial's way to a context is not the one the car allows.
- **Two settings the brief counts on do not work as named in this revision of the emulator** (the slower clock not at all; the vector unit's thread depends on the emulator's own count of cores). The emulator's tree changes daily, so both may differ at a later commit.
- **A crash of a program the crash handler does not know restarts the head unit.** As in the siblings: the names in `crashNames`, `LimitCORE=1`, the program undumpable, fatal signals turned into a plain exit. New here: the emulator takes page faults on purpose, so the order of the handlers matters (RECON.md, section 4). Tested on the PC: a fault of the emulator's own is handed back, any other ends the program with exit code 111 and no core file. The emulator's handler covers four threads at most; whether that is enough under every setting is to be seen with a game.
- **The emulator reserves gigabytes of address space** and takes its console memory from `/dev/shm`. Whether the head unit's kernel settings allow that as `nobody` is in the probe (the settings) and in the benchmark's second button (the fact).
- **Three or four busy cores for ten minutes is new for this head unit.** Nothing longer than two minutes at half a core has been logged there.
- **A GPU that hangs takes the HMI and the reversing camera's picture with it.** Nothing of this project opens the GPU before the context probe, and that waits for a yes.
- **The 390 MB are shared.** A PS2 memory card written at the wrong moment could be the file that fills them and makes a PS1 or NES save fail. The loader has to ask for the room that is left before every write, as ps1-idrive's loader 0.2.1 does.
