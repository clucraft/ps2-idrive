# PS2 for iDrive 7

An attempt to run PlayStation 2 games on the centre display of a BMW with iDrive 7 (the MGU head unit), for cars whose head unit is rooted and runs the [MGU Store](https://github.com/robertnisipeanu/mgu-store). The fourth of a family, after [nes-idrive](https://github.com/clucraft/nes-idrive), [snes-idrive](https://github.com/clucraft/snes-idrive) and [ps1-idrive](https://github.com/clucraft/ps1-idrive).

> **Nothing is built yet.** This repository holds the brief for the work, written on 2026-12-10, what was read before building (2026-12-11), and no code but three read-only probe scripts. Nothing here has run on a car, and no emulator has run anywhere.

## Will it work?

Probably not at full speed. That is an estimate from published figures, not a measurement.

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
| `.gitignore` | Keeps games, BIOS files, memory cards and probe output out of git. |

## Starting the work

On the Windows PC that has WSL2 and SSH to the car:

```
git clone https://github.com/clucraft/nes-idrive.git
git clone https://github.com/clucraft/snes-idrive.git
git clone --recurse-submodules https://github.com/clucraft/ps1-idrive.git
git clone https://github.com/clucraft/halflife-idrive.git
git clone https://github.com/clucraft/ps2-idrive.git
cd ps2-idrive
claude
```

Then paste the part of [PROMPT.md](PROMPT.md) below its line. Claude Code asks six questions first (which games, the BIOS and game dumps, the pads at hand, whether ps1-idrive has run on the car, room on the head unit, SSH), then reads and plans without touching the car.

## What it will not contain

No game and no console BIOS is in this repository, and none may be added. A PS2 BIOS is the owner's own, dumped from his own console.

"PlayStation" is a trademark of Sony Interactive Entertainment; BMW and iDrive are trademarks of BMW AG. This project is affiliated with neither.
