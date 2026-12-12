# PS2 for iDrive 7

An attempt to run PlayStation 2 games on the centre display of a BMW with iDrive 7 (the MGU head unit), for cars whose head unit is rooted and runs the [MGU Store](https://github.com/robertnisipeanu/mgu-store). The fourth of a family, after [nes-idrive](https://github.com/clucraft/nes-idrive), [snes-idrive](https://github.com/clucraft/snes-idrive) and [ps1-idrive](https://github.com/clucraft/ps1-idrive).

> **Nothing here has run on a car.** As of 2026-12-12 there is an app and its game loader, built the way the MGU Store installs them and tried on a PC: the app plays this project's test program and a disc from a "USB stick" through the real loader and the real emulator, and the tests pass on the PC's Node and on the Node the head unit has. **Whether the head unit is fast enough is not known.** The figures from the PC say: not with its processor doing the drawing, and at the edge if its graphics chip can do it, which nobody has tried. [docs/STATUS.md](docs/STATUS.md) has the figures and says exactly what ran where.

## Will it work?

Probably not well, and perhaps with the graphics chip. Both are estimates from a PC, not measurements on the car.

- **With the processor drawing** (the emulator's software renderer, `ps2-core`), a street with traffic in Grand Theft Auto III runs at 2.7 times a PlayStation 2's speed on four cores of a Ryzen 7 9800X3D, in rain at 1.9 times, and beside a car whose engine smokes at 1.0. The head unit's cores are estimated at a fifth to a seventh of those, and its own software keeps one and a half of the four busy. That comes to **about half speed in the street** on the head unit, and less wherever the screen fills with smoke or rain.
- **With a graphics chip drawing** (the emulator's OpenGL renderer, `ps2-core-gl`), the processor's share on the PC is 4.4 to 6.1 ms a frame whatever is on the screen. By the same estimate that is one and a half to two and a half of the head unit's cores, with the busiest thread at or just under a frame's time: **the edge of full speed, with nothing to spare**. Whether the head unit's small graphics chip and its graphics library can run that renderer, and what is left of the car's own screen's smoothness when they do, no PC can say.

For scale:

- PCSX2, the reference PS2 emulator, [asks for](https://pcsx2.net/docs/setup/requirements) a PassMark single-thread score of 1500 at the least, and about 1200 for some launch-era and 2D games.
- The head unit's processor is an Intel Atom A3960: four cores at 1.9 GHz, turbo off, no AVX. PassMark does not list it. The same cores in the Atom x7-E3950 [score 727](https://www.cpubenchmark.net/compare/2893vs2886/Intel-Atom-x7-E3950-vs-Intel-Pentium-N4200).

The brief for this work asked for a small benchmark on the car before any app. The owner chose to skip it and build the app; the app's own panel shows the pace and the load beside the picture, and its log has the temperature, so the first game played on the car gives the benchmark's figures.

## What it does

As built, and as tried on a PC. [loader/README.md](loader/README.md) has the detail.

- **Games from a USB stick**, in a folder `ps2`: `.iso`, `.chd`, `.cso`, or a `.cue` with its `.bin`. Played from the stick, never copied. A game is believed by what it begins with; the disc's own id stands beside its name; a PlayStation disc is refused with a line that names the PS1 app.
- **Your own console's BIOS** is needed and is not here. It reaches the head unit in `ps2/bios/` on the stick or through the phone's page, and the app says in plain words when none is there.
- **From a phone**, by a QR code on the car's screen: the BIOS, memory cards (in and back out), covers, and a game if it is small. The head unit lets all four loaders of this family keep about 390 MB together.
- **A gamepad on a cable**: an Xbox One or Series pad, or a PS5 pad, as a DualShock 2. The iDrive controller steers the menus, BACK returns to the menu and the game is kept. Touch buttons beside the picture.
- **The picture** as high as the screen, in three widths: as on a TV (4:3), wider (16:9), the whole screen. Nothing is upscaled.
- **Who draws**: the processor, or, with a setting that is off as it comes, the head unit's graphics chip. Switched on, the chip is first asked what it can do, and only draws if the answer is enough.
- **The pace on the screen**: "N of 60 a second", and the load of the emulator's threads. Settings that trade looks for speed, named in plain words.
- **Sound** on the car's speakers, in place of the radio; a setting switches it off.
- **A memory card for each game**, 8 MB in the format PCSX2 reads, kept packed. **Where the game played last was left** is kept too: written when the game is left, never on a timer.
- **Parked only**, by default: the game waits while the car moves. **The game is held when the head unit gets hot** (95 C), and goes on when it has cooled.

The app's pages, drawn on a PC from made-up games (`npm run shots`); no head unit has shown them:

![The games as a shelf of cards with their covers: the one played last in a wide card at the left with Continue and Start over, more cards to its right, the letters the titles begin with below](docs/tabs-games.png)

| | |
|---|---|
| ![Add games: the code to scan, a file on its way, and what came in](docs/tabs-add.png) | ![The settings in two columns, by group](docs/tabs-settings.png) |

## What has run where

| | |
|---|---|
| **On the car** | **Nothing.** |
| On the PC (Windows 11, the Linux programs in WSL2), 2026-12-11 and 12 | The emulator alone: this project's Pad Test, the BIOS's own screens, and the owner's dump of Grand Theft Auto III, played by script and timed under 18 settings with the processor drawing and six with a GPU drawing. The app and the loader: the tests on the PC's Node and on Node 8.17; Pad Test and a small test disc played through the real loader with the owner's BIOS; the app in the kit's PC emulator. With the graphics library's software driver standing in for a graphics chip. The loader as root inside WSL (`npm run try:root`), with the page, the emulator and its helper as `nobody`: Ubuntu's kernel, not the head unit's, and without systemd |
| Not tried anywhere | A real graphics chip. The picture through the head unit's renderer. The loader as root on a head unit, started by systemd. A real gamepad, phone or loudspeaker with this project. A game that saves onto its memory card through the loader |

## What is here

| File | What it is |
|---|---|
| [PROMPT.md](PROMPT.md) | The brief for the work: the goal, what the sibling projects already provide, what a PS2 changes, the benchmark gate, and what the finished app should do. |
| [CLAUDE.md](CLAUDE.md) | Standing notes for Claude Code in this repository: the rules for working on the car, what is known about the head unit, where things are in the sibling repositories, and the conventions they share. |
| [docs/STATUS.md](docs/STATUS.md) | Where the work stands: the figures, what ran where, what was taken from ps1-idrive and what changed, the steps for the car with what each writes there and how it is undone, the decisions made, and what waits on the owner. |
| [docs/RECON.md](docs/RECON.md) | What was read before anything was built. Every fact is marked with where it comes from. |
| `app/` | The app, `clucraft_ps2`: ps1-idrive's, with a PS2's settings and a video layer for the picture. |
| `loader/` | The game loader, `clucraft-ps2-loader`, a tool for the MGU Store: the service and its helpers, both emulator programs, the gamepad's and the sound's programs, the units. [Its README](loader/README.md) says what runs as whom. |
| `store/` | The app as the Store installs it (`npm run build:store`). |
| `core/` | The emulator's frontend (`ps2_core.c`) and the script that builds `loader/ps2-core` and `loader/ps2-core-gl` from it and from LRPS2 (`vendor/lrps2`, a submodule) with zig. `npm run check:core` and `npm run check:core:gl` say whether the committed files are what the source gives. |
| `padtest/` | Pad Test, a PlayStation 2 program written for this project: every button, both sticks, a tone, a frame counter. It needs a BIOS to run, like every PS2 program. |
| `vendor/idrive7-apps`, `patches/idrive7-apps/` | The app kit (a submodule) and the two patches `npm run setup` puts on it: ps1-idrive's for the PC emulator, and this project's, which adds the renderer's video operation. |
| `tools/` | `bench.js`, `scene.js` and `scenes/`: timed runs of a game from kept places, reached by a written recipe. `emu.js`, `loader-dev.js`: the app and the loader on a PC. `root-try.js`: the loader as root inside WSL, to see that everything that reads a game is `nobody` there (`npm run try:root`). `check-elf.sh`: reads every instruction in the emulator programs and fails if one is not on the head unit's processor. `probe/`: read-only batches for the head unit; none has been run on the car for this project. |
| `test/` | `npm test`, and `npm run test:node8` for the Node the head unit has. No BIOS, game or car needed; with `PS2_BIOS=<your own console's file>` the real emulator plays too. |
| [NOTICE](NOTICE) | What is whose, and under which licence. The emulator is GPL-3.0-or-later; this project's own code is MIT. |
| `.gitignore` | Keeps games, BIOS files, memory cards and probe output out of git. |

## Trying it on a PC

Windows with WSL2, or Linux. Node, zig 0.14.1 (as ps1-idrive fetches it) and Go for building; nothing but Node for the tests.

```
git clone --recurse-submodules https://github.com/clucraft/ps2-idrive.git
cd ps2-idrive
npm run setup
npm test
npm run test:node8
npm run emu
```

`npm run emu` shows the app in the kit's emulator at `http://localhost:8077`, with the loader beside it. Name your own console's BIOS with `PS2_BIOS=<file>` and the real emulator plays Pad Test, and whatever lies under `.cache/media/<any name>/ps2/`. The BIOS is read where it lies and never copied.

## Starting the work

How this repository was begun, on the Windows PC that has WSL2 and SSH to the car:

```
git clone https://github.com/clucraft/nes-idrive.git
git clone https://github.com/clucraft/snes-idrive.git
git clone --recurse-submodules https://github.com/clucraft/ps1-idrive.git
git clone https://github.com/clucraft/halflife-idrive.git
git clone --recurse-submodules https://github.com/clucraft/ps2-idrive.git
cd ps2-idrive
claude
```

Then the part of [PROMPT.md](PROMPT.md) below its line.

## What it will not contain

No game and no console BIOS is in this repository or in anything it builds, and none may be added. A PS2 BIOS is the owner's own, dumped from a console he had; it is read where it lies on his PC and reaches the head unit on his stick or from his phone.

"PlayStation" is a trademark of Sony Interactive Entertainment; BMW and iDrive are trademarks of BMW AG. This project is affiliated with neither.
