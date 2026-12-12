'use strict';
/**
 * The PS2 game loader (loader/) on a PC, for the emulator of the app: without it the app has no games and no
 * PlayStation 2, there as on the car. It keeps the games, runs the emulator program on them, and opens the page
 * a phone sends games through: a phone on the PC's network can scan the code.
 *
 * tools/emu.js starts it (npm run emu). Here the loader runs as you, changes no firewall, and serves on the PC's
 * own addresses while the app's screen is up. The PC's own firewall may ask whether Node.js may be reached: the
 * phone needs that.
 *
 *   the games       .cache/library (git-ignored; PS2_LIBRARY names another folder): games/<Game>/..., saves/
 *   USB sticks      .cache/media/<any name>/ps2/... stands in for /media (PS2_MEDIA names another folder)
 *   the BIOS        PS2_BIOS=<your own console's file>: it is read where it lies, through a link in a scratch folder
 *                   outside the repository (tools/core.js), and never copied. Without it the real emulator starts
 *                   no game, and the app says what it says on a car without a BIOS.
 *   in memory       .cache/shm stands in for the head unit's /dev/shm (a game's memory card and saved place
 *                   while it runs)
 *   the GPU         no device is named: the emulator's GPU program asks whatever graphics library this computer
 *                   has, when the app's setting "Draw with the graphics chip" is switched on
 *   the emulator    loader/ps2-core, a Linux program: run as it is on Linux, through WSL on Windows (it takes a few
 *                   seconds to start there). Where neither is to be had, or with fake: true, test/fake-core.js
 *                   stands in: a picture that shows the pad, and no PlayStation 2.
 *
 * start() -> { socket: what the app connects to (PS2_LOADER_SOCK), library, core: 'native' | 'wsl' | 'stand-in', stop() }
 * start({ service: { ... } }) hands more to the loader's createService (a stand-in for a USB gamepad: its
 * padFind and padPipe, as test/run.js uses them; Windows and macOS have no usbfs to read a real one through).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT } = require('./setup');

/** which emulator there is to run here (and PS2_CORE set for the stand-in) */
function pickCore(fake) {
    const standIn = path.join(ROOT, 'test', 'fake-core.js');
    if (process.env.PS2_CORE) return 'stand-in';
    const real = fs.existsSync(path.join(ROOT, 'loader', 'ps2-core'));
    if (!fake && real && process.platform === 'linux' && process.arch === 'x64') return 'native';
    if (!fake && real && process.platform === 'win32') {
        const r = spawnSync('wsl.exe', ['-e', 'true'], { timeout: 20000, windowsHide: true });
        if (r.status === 0) return 'wsl';
    }
    process.env.PS2_CORE = standIn;
    return 'stand-in';
}

function start(opts) {
    const log = (opts && opts.log) || ((s) => console.log('loader: ' + s));
    const tag = 'clucraft-ps2-loader-' + process.pid;
    // (Windows has pipes of this kind of name where other systems have socket files)
    const socket = process.platform === 'win32' ? '\\\\.\\pipe\\' + tag : path.join(os.tmpdir(), tag + '.sock');
    const library = path.resolve(process.env.PS2_LIBRARY || path.join(ROOT, '.cache', 'library'));
    const media = path.resolve(process.env.PS2_MEDIA || path.join(ROOT, '.cache', 'media'));
    [library, media].forEach((d) => d.split(path.sep).reduce((dir, part) => { const next = dir ? dir + path.sep + part : part || path.sep; if (!fs.existsSync(next)) fs.mkdirSync(next); return next; }, ''));
    if (process.platform !== 'win32') { try { fs.unlinkSync(socket); } catch (e) { /* none */ } }
    const core = pickCore(opts && opts.fake);
    const shm = path.join(ROOT, '.cache', 'shm');
    if (!fs.existsSync(shm)) fs.mkdirSync(shm);
    // the owner's BIOS, linked (the real emulator); the stand-in needs none
    const tcore = require('./core');
    let systemSeen = core === 'stand-in' ? 'stand-in' : null;
    // (on Windows the emulator runs in WSL, which is kept awake for as long as this loader runs: tools/core.js)
    const release = core === 'wsl' ? tcore.hold() : () => {};
    if (core !== 'stand-in' && process.env.PS2_BIOS) {
        try { systemSeen = tcore.scratch(process.env.PS2_BIOS); log('the BIOS is read where it lies: ' + process.env.PS2_BIOS); } catch (e) { log('PS2_BIOS: ' + e.message); }
    }
    const { createService } = require(path.join(ROOT, 'loader', 'service'));
    const service = createService(Object.assign({ listen: socket, library, media, interfaces: ['*'], nft: null, asSelf: true, exit: false, idleMs: 1e12, soundPipe: null, log,
        shm, frames: false, gpuNode: null }, systemSeen ? { systemSeen } : {}, (opts && opts.service) || {}));
    const stop = () => {
        try { service.stop(0); } catch (e) { /* stopped */ }
        if (systemSeen && systemSeen !== 'stand-in') { try { tcore.drop(systemSeen); } catch (e) { /* gone */ } }
        release();
        if (process.platform !== 'win32') { try { fs.unlinkSync(socket); } catch (e) { /* gone */ } }
    };
    return { socket, library, media, core, stop };
}

module.exports = { start, pickCore };
