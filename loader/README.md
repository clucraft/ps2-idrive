# PS2 game loader

A service for the head unit that does for the [PS2 app](../README.md) what an app cannot do itself. Without it the app has no games and no PlayStation 2: install both.

> **Not on a car yet.** Everything here has run on a PC only, on 2026-12-11 ([docs/STATUS.md](../docs/STATUS.md) says what and how). The parts it shares with the NES, SNES and PS1 game loaders (the page and its firewall rule, the gamepad, the sound, the units) have run on one car in those projects. The emulator has never run on a head unit, and by the PC's figures the head unit is too slow for it unless its graphics chip does the drawing. That is not known either.

- It **finds the games** on a USB stick and reads them where they are. A PlayStation 2 game is a DVD of gigabytes; the head unit lets the loader keep about 390 MB.
- It **keeps what is small**: your console's BIOS, a memory card for each game, where the game played last was left, covers.
- It **runs the emulator**: LRPS2, built as a program of its own. The emulator writes its pictures into a file in memory that the head unit's renderer shows; the app sends it the gamepad and passes its sound on.
- It **takes small files from a phone**: *Add games* in the app shows a QR code; the phone opens a page and picks the files.
- It **reads a USB gamepad** (an Xbox pad or a PS5 pad on a cable) and **plays the sound**, as the other three loaders do.

**Beside the NES, SNES and PS1 game loaders.** Everything of this loader has its own name, so all four can be installed at once: the socket `/run/clucraft-ps2-loader.sock`, the units `clucraft-ps2-loader.socket` and `.service`, the folder `/var/opt/clucraft-ps2-loader`, the port 8496 (theirs are 8493, 8494 and 8495), the firewall rules' comment `clucraft-ps2-loader`, the programs `ps2-core`, `ps2-core-gl`, `ps2-usbpipe` and `ps2-sound`.

## Using it

1. In the MGU Store, from the source `clucraft/ps2-idrive`: install **PS2** first, then **PS2 game loader**.
2. **Restart the head unit once** (the Store's Settings → Restart head unit). The loader's socket is made at a start, and the head unit only then knows the loader's programs as ones that may stop without the unit restarting.
3. **The BIOS.** A PlayStation 2 starts nothing without its BIOS, and none comes with this. Put the file you dumped from your own console in a folder `ps2/bios/` on the USB stick; the loader takes it into its library the first time it sees it. Or send it from a phone (below). The app says so in plain words while none is there.
4. **The games** go on the same stick, in the folder `ps2` (or `playstation2`): files, or one folder a game. They are played from the stick and never copied; the stick is never written to.
5. In the PS2 app, **Games** lists them. *Pad Test* is always there: it comes with the loader.

**The stick's format.** The car reads exFAT and FAT32. FAT32 cannot hold a file over 4 GB, and many PlayStation 2 games are larger: format the stick as exFAT, or keep such a game as a `.chd`, which is smaller. The app says this on its *Add games* page.

### What a game is

| on the stick, or sent | it is |
|---|---|
| a `.iso`, `.chd`, `.cso` or `.zso` | one game |
| a `.cue` with its `.bin` files (a game that came on a CD) | one game, named after the `.cue` |
| a folder with several discs, with or without a `.m3u` | one game of several discs; without a `.m3u` the loader writes the list, discs in order |
| a `.zip` of a game, sent from a phone | unpacked on the head unit into one game as it arrives; the zip is deleted. A zip written the newer way (zip64) is read too |
| a `.bin` of exactly 4 MB that carries a PlayStation 2 BIOS's own table of contents | the BIOS. A new one takes the place of the one before |

A file is believed by what it begins with, not by its name. The loader reads the disc's own `SYSTEM.CNF`: the name on the shelf is the file's, and the disc's own id (`SLUS-20062` and the like) stands beside it. **A PlayStation disc is refused with a line that names the PS1 app**; anything else that is not a PlayStation 2 disc is refused too, and the app and the phone's page say why.

### Where things are

| | |
|---|---|
| `/media/<stick>/ps2/` | a USB stick's games: read, never written |
| `/media/<stick>/ps2/bios/` | your BIOS, taken into the library when first seen |
| `/var/opt/clucraft-ps2-loader/library/system/pcsx2/bios/` | the BIOS (4 MB), where the emulator looks for it |
| `…/library/saves/<Game>.ps2.gz` | the game's memory card: 8 MB in the format PCSX2 reads, kept packed (a card with one save on it is some tens of kilobytes) |
| `…/library/saves/last.state.gz`, `last.json` | where the game played last was left, packed, and which game that was. **One in all**: a PlayStation 2's state is 50 MB, about 16 MB packed |
| `…/library/games/<Game>/` | a game the phone's page saved (a small one only) |
| `…/library/covers/<Game>.png` | its cover, as the phone's page sent it |
| `…/library/gpu.json` | what the graphics chip answered when it was asked (below) |
| `/dev/shm/clucraft-ps2/` | while a game runs, in memory and not on the disk: its memory card unpacked, and its state before it is packed |
| `/dev/shm/mgu-video-clucraft-ps2` | the picture, for the head unit's renderer |

All of the library belongs to the user `nobody`. Expect removing the loader in the Store to take the library with it, memory cards included (not tried on a car): take the memory cards out through the phone's page first if they matter.

### What is written to the head unit's disk, and when

The disk is flash memory, so little, and seldom:

- **A memory card** a few seconds after the game saved on it: the card in memory is looked at every 4 seconds, and packed into the library once it has been still for 2 seconds and differs from what is kept. To a new file that then takes the old one's place. A card nothing was saved on is not kept at all.
- **Where the game was left**, once when the game is left (BACK to the menu, the app closed, another game started) and once when the loader stops. Never on a timer. The emulator writes the 50 MB into memory; a helper packs them into the library. If the head unit loses power in mid-game, the place is the one from the last time the game was left; the memory card has everything the game itself saved.
- **The BIOS, a cover, a game from a phone**: when they arrive.

### The room a head unit has for it

Small. A head unit's data disk (`/var/opt`) has a limit for every user, and for `nobody` it is 400,000 KiB: about 390 MB for everything the NES, SNES, PS1 and PS2 loaders keep, together (read on a car in the PS1 project, 2026-12-09). The loader asks for both the disk's free bytes and what `nobody` may still store (`ps2-core --free <folder>`), keeps 512 MB of the disk free whatever is sent, and keeps 48 MB of the limit for what games save: three packed places written beside one another would fit. A file that needs more is not begun, and the page and the app show the same figure. A USB stick's games take none of it.

## From a phone

*Add games* in the app shows a QR code. With the phone on the same Wi-Fi as the car (the Wi-Fi the car has joined, or the car's own), the code opens a page that takes:

- **the BIOS**, recognised by its size and its contents;
- **memory cards**, in and back out: a `.ps2` file as PCSX2 writes it, for a game the loader lists; and the card a game has, as a file to keep or to carry to a PC;
- **covers**: the phone looks a game's box art up by its name and sends it small, or takes a picture you pick;
- **a game**, if it fits. The page shows the file's size and the room left before anything is sent, says that a bigger game plays from a USB stick, and once a file is on its way shows how far it is and a guess of the time left, from how it has gone so far. One file may be 3 GB at the most; the room in the car is far less than that, so in practice this is for small games and test programs.

The page is at `http://<address>:8496/<20 random characters>/`, new each time. The port is open only while that page of the app shows and the car stands.

## The emulator, and who draws

Two programs, both LRPS2 (`libretro/parallel-ps2` at `29d310e2`, the submodule `vendor/lrps2`, unchanged) with this project's frontend, [`core/ps2_core.c`](../core/ps2_core.c):

| | draws with | built as |
|---|---|---|
| `ps2-core` | the processor (the emulator's software renderer) | one static file (musl): asks the head unit for no library |
| `ps2-core-gl` | the head unit's graphics chip (the emulator's OpenGL renderer) | a glibc program that asks for nothing newer than glibc 2.27 and opens the head unit's own `libEGL.so.1` and `libgbm.so.1` by name when it runs. No graphics library and no driver is shipped |

Both are built for the head unit's kind of processor (`-march=silvermont`, no AVX, no BMI), and `tools/check-elf.sh` reads every instruction in them to make sure. Two builds give the same bytes; `node core/build.js --check` and `node core/build.js --gl --check` say whether the committed files are what the source gives.

**The graphics chip is off until you switch it on.** The app's setting *Draw with the graphics chip* is off as it comes. Switched on, the loader first **asks** the chip what it gives, once: a small run of `ps2-core-gl` that makes a context the plain way (EGL on a GBM device from `/dev/dri/renderD128`, no window, no surface, a version and nothing else: no priority, no other parameter), reads the names of what it got, and ends. It draws nothing. The answer is kept in `gpu.json` and in the log. Only if the chip gives what the emulator needs is a game then started with `ps2-core-gl`; otherwise the processor draws and the app says so. If a game's start gets no context after all, the loader notes that and the processor draws from then on. `/dev/dri/card0`, the screen's own device, is never opened.

This matters because a graphics chip that hangs takes the head unit's own screen with it, the reversing camera's picture included. **None of it has run on a head unit.** On the PC it has run against Mesa's software driver, which says nothing about the car's chip or about BMW's build of the graphics library.

**The picture.** The emulator writes each finished picture into a file in memory, `/dev/shm/mgu-video-clucraft-ps2`, in the layout the head unit's renderer reads (`mgu-render`'s video file: I420). The app names the file to the renderer and says where on the screen it goes. The renderer keeps a picture's shape, so the emulator is told the shape of that place and makes the pictures in it: 640 x 448 as the console drew it becomes 640 x 480 for a 4:3 place, 796 x 448 for 16:9, 1142 x 448 for the whole screen. It is only ever made wider or higher, never smaller.

**Heat and the head unit's own work.** The unit keeps the loader at `Nice=10`, at most two and a half of the four cores (`CPUQuota=250%`) and 1100 MB (`MemoryLimit`). While a game runs the loader writes the processor's temperature and the game's pace into the log every 15 seconds, holds the game at 95 C and lets it go on at 85 C. The app shows "Held: the head unit is too hot".

```
ps2-core --version                     ps2-core 1 LRPS2 29d310e
ps2-core --check                       ok, in a few milliseconds: does it load, has the processor what the build uses
ps2-core --free DIR                    the bytes free on DIR's disk, and what DIR's owner may still store
ps2-core --options                     every option of the emulator, its default and its values (core/options.txt)
ps2-core --system DIR --game FILE --saves DIR [--state FILE] [--resume] [--frames FILE] [--var key=value]...
ps2-core-gl --gl-probe                 asks the graphics chip, draws nothing
```

## What runs, and as whom

| | runs as | does |
|---|---|---|
| `service.js` | root | answers the PS2 app on its socket; puts the page's port into the firewall and takes it out; starts the others. It looks at what a file on the stick begins with to know what it is, and reads your BIOS off the stick; it unpacks, decodes and runs nothing. It never opens the sound device or the graphics chip |
| `page.js` | `nobody` | listens on the Wi-Fi while *Add games* is up; checks and writes what the phone sends |
| `pack.js` | `nobody` | packs a memory card or a saved place into the library, and unpacks them into memory; writes the few small files the service wants kept (which game was left, the chip's answer, a list of a game's discs, the BIOS off a stick), makes the library's folders, and clears a game's folder in memory |
| `pictures.js` | `nobody` | reads a game's cover for the app |
| `ps2-core` | `nobody` | the emulator, one process a game |
| `ps2-core-gl` | `nobody`, in the group of the head unit's render device (`video`) | the emulator with the graphics chip drawing, and the question to the chip |
| `ps2-usbpipe` | the PS2 app's user, in the group of the head unit's USB devices | passes a gamepad's USB packets on. It detaches no driver: it can on a PC, whose kernel has one for the pad, and only when told to (`USBPIPE_DETACH=1`), which the loader never does |
| `ps2-sound` | `nobody`, in the group of the head unit's sound devices | plays a game's sound into the head unit's mixer, and closes the device before it ends |

- **Started by the app, never at boot.** systemd starts the service when the PS2 app connects to the socket. Two minutes after the app is gone it ends.
- **Only the PS2 app can ask.** The socket belongs to the PS2 app's own group (`sockgroup.js`).
- **Nothing that listens on the Wi-Fi, reads a game or runs one is root.** A game is data from the internet as far as the head unit is concerned, and the emulator executes code it makes from that data. The emulator refuses to run a game as root.
- **A game is named by an id out of the loader's own list**, never by a path from a request. The options the app may set are the emulator's own (`pcsx2_…`) with plain values, and the picture's shape; nothing else is passed on.
- **Root follows no link of `nobody`'s.** The library and a game's folder in memory belong to `nobody`, and the emulator, which is `nobody`, makes code from a game's data. Had it left a link in one of those folders, a root that wrote or cleared there by name would be led to any file on the head unit. So the service writes, hands over and removes nothing in them itself: `pack.js` does, as `nobody`. The one folder root hands over is the library's own, which lies in the loader's folder where only root can put anything, and the one thing root removes by name is its own socket. A test holds the service to this.
- **What a loader that ended in mid-game left in memory** (that game's 50 MB, its memory card's folder) is taken away before the next loader's first game.
- **It cannot restart the head unit by crashing.** No core file reaches the head unit's crash handler (`LimitCORE=1`, and the emulator's two programs refuse to dump one and turn a fatal signal into a plain exit), all four programs are named in `crashNames`, and a service that keeps failing is given up on after ten starts in ten minutes.
- **The Store's check is light:** the service answers on its socket. No emulator, no game.
- **The port is open only while the page is up**: one firewall rule per chain, for the Wi-Fi's interfaces and port 8496, each with the comment `clucraft-ps2-loader`. They go when the app leaves the page, when 15 minutes pass without a file, and when the service ends however it ends (`cleanup.js`).

## A USB gamepad, and the sound

Both are the other loaders' (ps1-idrive's and snes-idrive's READMEs have the detail), and their two programs are built from the same source under this project's names: the head unit's kernel has no gamepad driver, so `ps2-usbpipe` passes the packets of an Xbox One or Series pad, or a PS5 pad, on a cable through usbfs and `pad.js` knows what they mean; an app has no sound device, so `ps2-sound` plays what the app passes on into the head unit's mixer (`plug:smartx:CarLifeMedia_CF_48_STEREO`), and the app asks the head unit's audio manager for the speakers. The emulator makes 48000 samples a second, which is the device's own rate.

The app is told the whole pad, both sticks and both triggers, at most every 4 ms. A pad's input reaches only a game that runs, and the emulator is told "everything let go" before a hold. **Not in yet:** how hard L2 and R2 are pressed reaches the game as pressed or not; a second player.

## Trying it without a car

`npm run emu` (in the repository's top folder) runs the loader beside the app in the kit's emulator: as you, without a firewall. `ps2-core` is a Linux program: on Linux it runs as it is, on Windows through WSL; where neither is to be had, `test/fake-core.js` stands in (a picture that shows the pad, and no PlayStation 2). With `PS2_BIOS=<your own console's file>` the real emulator plays Pad Test and the games under `.cache/media/<any name>/ps2/`; the BIOS is read where it lies and never copied. On a PC the picture comes through the app's connection, because the kit's emulator shows no video file.

`npm test` runs the service against stand-ins for the firewall program, the gamepad's reader and the sound's player, and against the real emulator where the computer can run it; with `PS2_BIOS` named it plays through the real loader too. **In all of this the loader runs as you, not as root.**

`npm run try:root` is the one place it is root: on Windows it starts `tools/root-try.js` inside WSL, as root there, on a Linux build of Node 8, and looks at who each process was and whose each file is. The page, the emulator and the helper are `nobody` there, and with a render node in WSL the emulator for the graphics chip is `nobody` in that node's group. It passed on 2026-12-12 (7 of 7, with `PS2_BIOS` named). That is a PC's Linux: systemd's part, the firewall rule, the gamepad's reader and the sound's player are first tried on a head unit.

## Licence

The scripts, `ps2-usbpipe`, `ps2-sound` and Pad Test are under the MIT licence (`LICENSE`). **`ps2-core` and `ps2-core-gl` are under the GNU General Public License, version 3 or later** (`COPYING.GPL-3`), which is what their parts allow together. `NOTICE` lists every part with its licence, and says where the complete source of each program is: this repository, with its submodule `vendor/lrps2` and its build script.

No game and no BIOS comes with it.
