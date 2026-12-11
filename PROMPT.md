# Kickoff prompt: PS2 on iDrive 7

Start Claude Code in a clone of this repository on the Windows PC (the one with WSL2, and with SSH to the car), with `nes-idrive`, `snes-idrive`, `ps1-idrive` and `halflife-idrive` cloned next to it. Then paste everything below the line. [CLAUDE.md](CLAUDE.md) holds the rules for the car and the facts read from it; Claude Code loads that file by itself.

---

I want to find out whether PlayStation 2 games can run on my BMW's iDrive 7 head unit, and if they can, to build it the way my other consoles are built: an app from the MGU Store, my own games from a USB stick or a phone, played with an Xbox or PS5 pad on a cable, sound on the car's speakers.

Read `CLAUDE.md` first, then the sibling repositories it points to. Most of this project already exists in `ps1-idrive`; what is new is the emulator, the size of everything, and the PS5 pad.

## What I expect, and what I want from you

I expect this to be too slow. PCSX2 asks for a PassMark single-thread score of 1500 at the least, and says about 1200 is enough only for some launch-era and 2D games. My head unit's Atom A3960 is not in PassMark's list; the same cores in the Atom x7-E3950 score 727, and my car runs them at 1.9 GHz with turbo off. That is about half of the least PCSX2 asks for, and the HMI keeps about one and a half of the four cores busy before a game starts.

So the project has a gate, and the gate comes early:

- **The first thing that goes onto the car is a benchmark**, not the app. It reports real figures from my head unit: frames a second, processor load, memory, temperature.
- **I decide from those figures** whether the app gets built, gets built for a narrow set of light games, or does not get built.
- **"No, and here are the numbers" is a good result.** Do not soften it, do not round up, and do not build past the gate without my word. If a figure is from the PC, say so; a PC figure says nothing about the car.

If the answer is no, write up what was measured and what the alternatives are (streaming PCSX2 from my PC through a Moonlight client such as Moonride is the obvious one), and stop.

## What already exists

| | Where | On my car? |
|---|---|---|
| The design: a small app, and a loader tool that keeps the games and runs the emulator as a program of its own; packets between app and emulator; a self-check | `ps1-idrive` | PC only as of 2026-12-09. Ask me if that changed |
| Games from a phone: a QR code, a page at an address nobody can guess, the port open only while that screen is up | `ps1-idrive` `loader/page.js`, `nft.js` | Yes, in the NES loader it is made from |
| Games from a USB stick, in a folder named after the console, played where they are | `ps1-idrive` `loader/games.js` | Yes (NES; Half-Life reads 500 MB of game data from the stick) |
| An Xbox One or Series pad on a cable, read through usbfs | `ps1-idrive` `loader/pad.js`, `loader/src/ps1-usbpipe` | Yes: my Xbox One S pad, in NES and Half-Life |
| Sound into the car's mixer, and the request for the speakers | `ps1-idrive` `loader/src/ps1-sound`, `app/caraudio.js` | Yes (NES, Plex, Half-Life) |
| A native glibc program as a Store tool, running as `nobody`; the renderer's frame file; a log of frame rate and temperature; read-only probe scripts | `halflife-idrive` | Yes: 30 frames a second, two minutes |
| Store packaging, the tests, the PC emulator of the head unit, the Node 8 runner | `ps1-idrive` | The same packaging is installed for NES, Plex and Half-Life |

Copy these under names of this project's own, changed as little as possible, so a fix in one repository can be taken into the others. Say what you changed and why.

## What a PS2 changes

These are the new problems. I have thought about them only this far; correct me where the code says otherwise.

1. **Processor.** See above. The emulator's own levers are what there is: its recompilers, a slower clock for the console's processor, cycle skipping, a second thread for the vector unit, frame skipping, the software renderer's thread count, and per-game fixes. Find out which exist in the emulator you pick and make the benchmark sweep them.
2. **Does the recompiler run at all?** It needs memory it may both write and run, as the user `nobody`, on this kernel. Nothing on my car has done that yet (Half-Life has no recompiler; PS1 has not run there). PCSX2 also catches page faults on purpose for its fast memory access, and reserves gigabytes of address space. The frontend's rule that a fatal signal ends the program plainly must not swallow the emulator's own handler, and `MemoryLimit` has to be set against what it really uses, not what it reserves.
3. **Graphics.** PCSX2's hardware renderer wants desktop OpenGL 3.3 with `GL_ARB_shading_language_420pack`, `GL_ARB_copy_image` and `GL_ARB_clip_control`, or Vulkan 1.1. The head unit has no Vulkan. It has Mesa's i965 driver, which on this GPU can offer desktop OpenGL 4.5 and OpenGL ES 3.2, but whether BMW's build gives a desktop context through EGL is not known. The only allowed way in is EGL on a GBM device made from `/dev/dri/renderD128` (group `video`), a surfaceless context, drawing into a framebuffer object and reading it back. **The software renderer comes first**: it needs no GPU and carries no risk to the screen. A hung GPU would take the HMI and the reversing camera's picture with it, so the hardware renderer is tried only after a plain context probe has passed and I have said yes.
4. **How the picture gets to the screen.** `ps1-idrive` sends each 320 x 240 picture as a packet through the app. A PS2 picture is 640 x 448 or more, four times the bytes, sixty times a second, through Node 8. `halflife-idrive` writes its picture into the renderer's frame file in `/dev/shm` (I420; `port/engine/platform/mgu/vid_mgu.c`, `mgvf.h`) and the app only names the file. That ran on my car. I think the frame file is the way here. It needs the kit copy that knows the `video` operation (`halflife-idrive/kit`, not the upstream kit `ps1-idrive` vendors). Check both and tell me which you take.
5. **Building it.** `ps1-core` is one statically linked musl file that asks the head unit for nothing. That still works for a build with the software renderer only. A build that uses the GPU has to load the head unit's own libEGL, so it must be a glibc program that needs nothing newer than glibc 2.27, with its C++ runtime linked in (the unit's libstdc++ 6.0.24 is far too old for a C++20 emulator). `halflife-idrive` builds in an Ubuntu 18.04 container, whose GCC 7.5 cannot compile C++20. zig can aim at `x86_64-linux-gnu.2.27` and brings its own libc++: try that first. Build for the Atom (`-march=goldmont` or `silvermont`), check that no AVX path can be chosen on this processor, and keep `halflife-idrive`'s check that every built file could load on the head unit.
6. **Games are big.** A PS2 game is a DVD of up to 4.7 GB (8.5 GB for a few), or a CD of 700 MB. See "Games" below.
7. **A BIOS is needed.** The PCSX2 family does not start without a real PS2 BIOS (a 4 MiB file, with a few small companions). See "Games" below.
8. **Memory.** 2.2 GB is free on the unit. Measure what the emulator really holds and set `MemoryLimit` from that.
9. **Heat.** Three or four busy cores for an hour is new for this unit. The benchmark has a ten-minute run that logs the temperature, and the loader holds the game at a ceiling (I suggest 95 C; the processor names 110 C).

## The emulator

Decide by reading the source at a commit you then pin, and by building. These are the ones I know of:

- **[PCSX2](https://github.com/PCSX2/pcsx2)** (GPL-3.0): the reference, with the best compatibility and the most speed levers. Its frontend is Qt; the repository also has `pcsx2-gsrunner`, a small runner without Qt for recorded graphics dumps, which is a place to see what a frontend of our own has to supply. Needs SSE4.1 (the Atom has it), a BIOS, and for its hardware renderer the OpenGL above.
- **[LRPS2](https://github.com/libretro/lrps2)**: a hard fork of PCSX2 as a libretro core. `ps1_core.c` is already a libretro frontend, so this may be the shortest way. It calls itself "in development" and unsupported. Check its processor baseline, its renderers and its licence files.
- **[Play!](https://github.com/jpd002/Play-)**: has a built-in stand-in for the BIOS, so it needs none; reads CHD; can draw with OpenGL ES; has a libretro core. Lower compatibility, and I do not know its speed against PCSX2 on a slow processor. Worth one benchmark run because it is the only one that starts without a BIOS.

Tell me which you would take and why before building the benchmark around it. If two are close, benchmark both.

## The gate

### Phase 0: read (PC only, nothing touches the car)

- Read the four sibling repositories, the kit and the Store's publishing rules.
- Read the emulator candidates: what each needs to build without Qt, SDL or X11; its processor baseline; what its renderers ask of the GPU; how it is driven headless; its licence.
- Write `docs/RECON.md` (what is known, each fact marked "this car", "another owner's car", "the code", "the PC" or "a guess", as `halflife-idrive` does) and start `docs/STATUS.md`.
- With my OK, one read-only probe of the car for what is still open: the Mesa version and the libEGL and libGL files, the versions of the Store's parts today, and the free space (`df` needs my separate OK). `halflife-idrive/tools/probe` has batches that use only the allowed commands.
- Then stop and give me your plan and your questions.

### Phase 1: the emulator on the PC

- Build `ps2-core` headless, with the software renderer first: `--version`, a `--check` that needs no game, and a timed run (N frames as fast as they go, and how long that took).
- A test program of this project's own, a PS2 "Pad Test" as the siblings have one: it shows every button and both sticks, plays a tone, counts frames. Built from source in this repository (ps2sdk in a container is one way). It is the self-check, the pad test and the baseline of the benchmark.
- Figures on the PC for each setting worth having, on the test program, on free homebrew that works the console harder, and on my own game dumps from a folder I name (read-only, never copied into the repository).
- The PC is a Ryzen 7 9800X3D, many times the head unit. Say what the PC figures can and cannot tell. Then stop and report.

### Phase 2: the benchmark on the car

The smallest thing the Store can install: the loader with `ps2-core`, and an app with one drawn screen. I install it, restart the head unit once, and press its buttons while parked. It writes everything into the app's log, which you read with `cat`.

What it answers, in this order, each a button of its own so a failure stops there:

1. Does the program load on the head unit, and does the processor have what the build uses?
2. Does the recompiler's memory work as `nobody`?
3. With a BIOS and a game on my stick: how many frames a second, headless, for each setting in the sweep, with the software renderer. Per run: frames a second, each thread's share of a core, memory, temperature.
4. Ten minutes of the best setting: the same figures every 15 seconds, and whether the HMI stayed smooth (I will tell you).
5. Only with my yes: a plain EGL context probe (which contexts the unit gives, the version and renderer strings, whether the extensions are there), and after that the hardware renderer's figures.
6. Picture and sound once, to see the frame file and the sound route carry a PS2's output.

The Store's own check of the tool stays light (rule 9 in `CLAUDE.md`). The benchmark never starts by itself, runs only while parked, holds at the temperature ceiling, and can be stopped from the screen.

**Then stop.** Put the figures in `docs/STATUS.md` and give me one table: which kind of game, at what speed, with which settings. Recommend going on, narrowing, or stopping, and say which figure decided it.

## If the gate is passed: what the app should do

Everything as `ps1-idrive` does it unless said otherwise here. Its README is the specification to start from.

### Games

**From a USB stick**, and this is the main way for a console whose games are gigabytes: a folder `ps2` (or `playstation2`) on the stick, the games in it as files or one folder a game. Played from the stick, never copied. My stick is exFAT and the car reads it; a FAT32 stick cannot hold a file over 4 GB, so say so where a user will see it. The stick is read-only as the car mounts it: memory cards and saved states go to the loader's folder, and nothing remounts the stick.

**From a phone**, with the same QR code, page and firewall rule as `ps1-idrive`. What changes:

- The page's limits. `ps1-idrive` takes files up to 3 GiB and keeps 512 MB of the disk free. A PS2 game can be larger than that, takes a long time over the car's Wi-Fi, and lands on the head unit's eMMC. Show the size, the room left and a fair guess of the time before it starts; recommend the stick for anything large; decide the cap with me once the free space is known.
- A `.zip` is unpacked on the way, as now. Check that `unzip.js` copes with files over 4 GB (zip64) or refuse them with a reason.
- The page also takes the BIOS and memory cards (a card sent in, and a card fetched back out to keep).

**What a game is.** Whatever the chosen emulator reads: `.iso`, `.chd`, `.cso`, and a `.cue` with its `.bin` for the CD games. As in `ps1-idrive`, a file is believed by what it begins with, not by its name. A PS2 disc carries a `SYSTEM.CNF` with a `BOOT2` line and a PS1 disc one with `BOOT`: a PS1 disc is refused with a line that names the PS1 app. The game's name on the list comes from the file, with the disc's own id beside it.

**The BIOS.** Never in this repository, never downloaded, never fetched by a script. It is mine, dumped from my own console, and reaches the head unit as a game does: through the phone's page, or in `ps2/bios/` on the stick. The loader recognises it by its size and its contents, keeps it in its own library, and the app says in plain words when none is there and what to do about it. If the emulator is Play!, none is needed and none is asked for.

**Pad Test** comes with the loader, as in the siblings.

### Controllers

The PS2's pad is the DualShock 2: two sticks, a D-pad, four face buttons, L1 L2 R1 R2, the sticks pressed in, Start and Select. Buttons go by position.

| PlayStation 2 | Xbox pad | PS5 pad |
|---|---|---|
| Cross, Circle, Square, Triangle | A, B, X, Y | the same four |
| L1, R1 | LB, RB | L1, R1 |
| L2, R2 | LT, RT | L2, R2 |
| D-pad, both sticks, L3, R3 | the same | the same |
| Start, Select | Menu, View | Options, Create |
| back to the list of games (the game is kept) | the Xbox button, or both sticks pressed in together | the PS button, or both sticks pressed in together |

**Xbox One and Xbox Series pads on a cable**: `ps1-idrive`'s reader as it is, which already passes both sticks and both triggers on, at most every 4 ms. It runs on my car. From my real pad the left trigger, the stick clicks and the Xbox button have not been seen yet; they follow the kernel's `xpad.c`.

**The PS5 pad (DualSense) on a cable is new.** Nothing in my repositories reads one. The head unit's kernel has no HID driver, so it is raw usbfs again, and `ps1-usbpipe` should serve as it is: it passes one interface's interrupt packets and knows nothing about pads. The new part is in `pad.js`: finding the pad and knowing its report.

- What I believe, and you verify against the Linux kernel's `drivers/hid/hid-playstation.c` and SDL's `SDL_hidapi_ps5.c` before writing a line: Sony's vendor id `054c`, product `0ce6` (DualSense) and `0df2` (DualSense Edge). The pad is several USB interfaces: sound ones, and one of class 03 (HID) with an interrupt endpoint each way. Find the HID interface by its class, not by its number, and claim only that one. On a cable it sends a 64-byte input report, id `01`, without being asked: the four stick axes, the two triggers, a counter, then the buttons with the D-pad as a hat in the low four bits. Unlike the Xbox pad it should need no switching on.
- Take the report's layout from the kernel source, not from this prompt.
- First on the PC: `ps1-idrive/tools/pad-try.js` shows a pad's buttons without the emulator. Make it show a DualSense. Record real packets and put them in the tests, as the Xbox reader's tests use the packets my Xbox pad sent.
- Then a read-only look on the car with the pad plugged in (`halflife-idrive/tools/probe/20-usb-snapshot.sh`): is it listed, at what current, with which interfaces, and does any driver bind. Do not detach a driver on the car.
- The triggers' travel goes to L2 and R2 as pressure. The DualShock 2's face buttons are pressure-sensitive too and no modern pad's are: a pressed button is a full press. Note in the README that a few games want a light press.
- No rumble, light bar or adaptive triggers at first. A DualShock 4 is nearly the same work with another report; do it if it is cheap, and say if it is not.

**Two players** if it is cheap: the PS2 has two ports, pads in the order they were plugged in.

**The iDrive controller** steers the menus and maps to a few buttons in a game, as in `ps1-idrive`. BACK returns to the menu and the game is kept. Touch buttons beside the picture where there is room.

A pad's input reaches only a game that runs, and the emulator is told "everything let go" before a hold.

### Picture, sound, saves

- **Picture**: as high as the screen. The widths of `ps1-idrive`: as on a TV (4:3, 960 wide), 16:9 (1280 wide, right for the many PS2 games with a widescreen mode of their own), and the whole screen stretched. Drawn at the console's own resolution; nothing is upscaled.
- **Pace**: an NTSC game makes 60 fields a second and a PAL game 50, on a 60 Hz screen. When the emulator cannot keep up, the setting of `ps1-idrive` decides: draw fewer pictures and keep the speed, or draw them all and run slower. The panel shows "N of 60 a second" and each thread's load.
- **Sound**: the PS2 makes 48000 samples a second, which is the mixer's own rate. `ps1-sound` takes the rate as an argument. In place of the radio while a game runs; a setting switches it off.
- **Memory cards**: one 8 MB card a game, in the format PCSX2 reads, in the loader's library, written to a new file that then takes the old one's place.
- **Where the game was left**: a PS2's saved state is tens of megabytes, not the PS1's four. Measure it. I do not want that written to the eMMC every two minutes: propose something (when the game is left and when the loader stops, at the least) and ask me.
- **Settings**: `ps1-idrive`'s, with the PS2's own speed levers in place of the PS1's, named in plain words, and each one's cost or gain stated from what the benchmark measured.

## After the gate

- **Phase 3**: the app and the full loader, on the PC: tests on Node 8.17, the kit's emulator (`npm run emu`), stand-ins where there is no car.
- **Phase 4**: the car, one step at a time, each step waiting for me, in a table like `ps1-idrive`'s "What to try on the car" and `halflife-idrive`'s Phase 3: what the step writes on the head unit, and how it is undone.
- **Phase 5**: the README in the siblings' manner, with "What has run where" kept honest; `LICENSE`, `NOTICE` and the licence texts of everything shipped; the Store package. Public only at my word.

## Ask me before you start

1. Which PS2 games do I most want to play? The gate is judged on those, and a 2D game and a large 3D one are very different questions.
2. Do I have a BIOS dump from my own console, and my own game dumps, and where are they on the PC?
3. Which pads do I have at hand: the Xbox One S pad, a DualSense, a DualShock 4? Can a pad be handed to WSL on this PC?
4. Has `ps1-idrive` run on the car since 2026-12-09, and what did its self-check line say?
5. How much room may games from a phone take on the head unit?
6. The SSH key and the car's address, when the car is awake and on the Wi-Fi.

Then start Phase 0.
