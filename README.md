# PS2 for iDrive 7

An attempt to run PlayStation 2 games on the centre display of a BMW with iDrive 7 (the MGU head unit), for cars whose head unit is rooted and runs the [MGU Store](https://github.com/robertnisipeanu/mgu-store). The fourth of a family, after [nes-idrive](https://github.com/clucraft/nes-idrive), [snes-idrive](https://github.com/clucraft/snes-idrive) and [ps1-idrive](https://github.com/clucraft/ps1-idrive).

> **Nothing here has run on a car, and the figures from the PC say it will be too slow.** As of 2026-12-11 this repository holds the brief for the work, what was read before building, an emulator built as one program for the head unit's kind of processor (`ps2-core`: LRPS2 with a small frontend), a test program for the console (Pad Test), and the scripts that build, check and time them. On the PC, with the owner's BIOS and his dump of Grand Theft Auto III, the emulator plays the game, and seven scenes have been timed under 19 settings. [docs/STATUS.md](docs/STATUS.md) has the figures and says exactly what ran where.

## Will it work?

Probably not at full speed. That is an estimate, not a measurement on the car. The figures from the PC (2026-12-11) point the same way. With the software renderer, a busy street in Grand Theft Auto III runs at 82% of a PlayStation 2's speed on four cores of a Ryzen 7 9800X3D; the head unit's cores are estimated at a fifth to a seventh of those, and its own software keeps one and a half of the four busy. Even the console's start-up screen, with no game, asks for about as much drawing as the head unit is estimated to manage. [docs/STATUS.md](docs/STATUS.md) has the tables.

- PCSX2, the reference PS2 emulator, [asks for](https://pcsx2.net/docs/setup/requirements) a PassMark single-thread score of 1500 at the least, and about 1200 for some launch-era and 2D games.
- The head unit's processor is an Intel Atom A3960: four cores at 1.9 GHz, turbo off, no AVX. PassMark does not list it. The same cores in the Atom x7-E3950 [score 727](https://www.cpubenchmark.net/compare/2893vs2886/Intel-Atom-x7-E3950-vs-Intel-Pentium-N4200).
- The head unit's own interface keeps about one and a half of those four cores busy.

So the work is set up to measure first. The first thing meant for the car is a small benchmark that reports frames a second, processor load, memory and temperature from the head unit itself. The app is built only if those figures justify it.

## What is here

| File | What it is |
|---|---|
| [PROMPT.md](PROMPT.md) | The kickoff prompt for Claude Code: the goal, what the sibling projects already provide, what a PS2 changes, the benchmark gate, and what the finished app should do (games from a USB stick or a phone, Xbox and PS5 pads on a cable, picture, sound, saves). |
| [CLAUDE.md](CLAUDE.md) | Standing notes Claude Code loads by itself in this repository: the rules for working on the car, what is known about the head unit and where each fact comes from, where things are in the sibling repositories, and the conventions they share. |
| [docs/RECON.md](docs/RECON.md) | What was read before anything was built: the sibling projects, the Store's rules, three emulators at pinned commits. Every fact is marked with where it comes from. |
| [docs/STATUS.md](docs/STATUS.md) | Where the work stands, the plan, the decisions made, and what waits on the owner. |
| `tools/probe/` | Read-only batches for the head unit that use only the ten allowed commands, and the check that proves it on a PC. None has been run on the car for this project. |
| `core/` | The emulator's frontend (`ps2_core.c`) and the script that builds `loader/ps2-core` from it and from LRPS2 (`vendor/lrps2`, a submodule) with zig: `npm run build:core`, and `npm run check:core` to see that the committed file is what the source gives. |
| `padtest/` | Pad Test, a PlayStation 2 program written for this project: every button, both sticks, a tone, a frame counter. `npm run build:padtest` builds `loader/games/Pad_Test.elf` with the PS2SDK in a container. It needs a BIOS to run, like every PS2 program. |
| `tools/bench.js` | Timed runs of the emulator on the PC under every setting worth knowing: `node tools/bench.js --bios FILE --games FOLDER`. The BIOS and the games are read where they are. |
| `tools/scene.js`, `tools/scenes/` | Plays a game to a place by a script, with nobody at the gamepad, and keeps the place, so a game is timed where it counts and not on its makers' signs. A recipe is one game's way in, written down: button presses and frame counts, nothing of the game. |
| `tools/check-elf.sh` | Reads every instruction in `ps2-core` and fails if one is not on the head unit's processor. |
| `test/` | `npm test`, and `npm run test:node8` for the Node the head unit has. No BIOS, game or car needed. |
| [NOTICE](NOTICE) | What is whose, and under which licence. The emulator is GPL-3.0-or-later; this project's own code is MIT. |
| `.gitignore` | Keeps games, BIOS files, memory cards and probe output out of git. |

## Starting the work

On the Windows PC that has WSL2 and SSH to the car:

```
git clone https://github.com/clucraft/nes-idrive.git
git clone https://github.com/clucraft/snes-idrive.git
git clone --recurse-submodules https://github.com/clucraft/ps1-idrive.git
git clone https://github.com/clucraft/halflife-idrive.git
git clone --recurse-submodules https://github.com/clucraft/ps2-idrive.git
cd ps2-idrive
claude
```

Then paste the part of [PROMPT.md](PROMPT.md) below its line. Claude Code asks six questions first (which games, the BIOS and game dumps, the pads at hand, whether ps1-idrive has run on the car, room on the head unit, SSH), then reads and plans without touching the car.

## What it will not contain

No game and no console BIOS is in this repository, and none may be added. A PS2 BIOS is the owner's own, dumped from his own console.

"PlayStation" is a trademark of Sony Interactive Entertainment; BMW and iDrive are trademarks of BMW AG. This project is affiliated with neither.
