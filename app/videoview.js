'use strict';
/**
 * videoview.js - the game's picture on the screen without the app touching a pixel of it.
 *
 * A PlayStation 2 picture is 640 x 448 or more, sixty times a second: four times a PlayStation's. Sent through the
 * app as the PS1 app does it, that is about 70 MB a second through Node 8 on a head unit that has no core to
 * spare. So on the car the emulator writes its pictures into a file in /dev/shm, in the layout the MGU Store's
 * renderer shows as a video (core/mgvf.h), and the app only says which file and where on the screen. Half-Life
 * for iDrive 7 shows its game this way (its apps/clucraft_halflife/fullview.js, which this file comes from, cut
 * down: here nothing is steered through this connection); that ran on a car on 2026-11-20. THIS FILE HAS NOT.
 *
 * It is a second connection to the renderer, beside the one the kit draws the app's page with, and it asks for
 * the renderer's own dialect (mgu-render/1): only that one has video. It gets a layer of its own, placed exactly
 * over the rectangle the page leaves free for the picture. It claims no touch and does not hold the controller:
 * all of that stays with the page, as in the PS1 app. The renderer itself hides the layer when the app is not in
 * front, when it says nothing for three seconds, and whenever a camera's picture is up.
 *
 *   const vv = createVideoView({ RenderClient, Recorder, appId, log, off });
 *   vv.can()                     the renderer here shows video (false in the kit's emulator, and on a renderer without)
 *   vv.show({ x, y, w, h }, file)   the picture's place in screen pixels, and the emulator's frame file
 *   vv.hide()
 *   vv.tick()                    call it with every frame the app draws: names the file again when it is another
 *                                (the emulator makes a new one for every size), and says "still here" to the renderer
 *   vv.shown()
 *
 * MIT. Runs on the head unit's Node 8.
 */
const fs = require('fs');

const VID = 7;
const KEEPALIVE_MS = 500;   // the renderer hides a layer that sends nothing for 3 s; new pictures in the file do not count
const LOOK_MS = 250;        // how often the file is looked at: is it there, is it another one

function createVideoView(o) {
    const log = o.log;
    const none = { can: () => false, show() {}, hide() {}, tick() {}, shown: () => false, close() {} };
    if (o.off || !o.RenderClient || typeof o.RenderClient.prototype.video !== 'function' || typeof o.Recorder.prototype.video !== 'function') return none;
    const gpu = new o.RenderClient(o.appId, log, { native: true });
    let ready = false, want = null, up = false, rec = null, placed = '', file = null, ino = null, lookT = 0, frameT = 0, dirty = false;

    gpu.on('ready', () => {
        const can = !!(gpu.native && gpu.info && gpu.info.video);
        if (can !== ready) log.info('video: the renderer ' + (can ? 'shows a frame file' : 'shows no video here: the pictures come through the app'));
        ready = can;
        // (a new connection has nothing of the old one's: the place, the file and the frame are sent again)
        placed = ''; ino = null; lookT = 0; up = false; dirty = true;
    });
    gpu.on('close', () => { ready = false; up = false; placed = ''; ino = null; });
    gpu.connect();

    function frame() {
        rec.reset();
        rec.fillRect(0, 0, rec.w, rec.h, '#000000');
        rec.video(VID, 0, 0, rec.w, rec.h);
        gpu.frame(rec);
        frameT = Date.now();
        dirty = false;
    }
    function down() {
        if (!up) return;
        up = false;
        gpu.show(false);
        log.info('video: hidden');
    }
    return {
        _gpu: gpu,                                      // (for the tests)
        can: () => ready,
        shown: () => up,
        show(rect, name) {
            if (!rect || !(rect.w > 0 && rect.h > 0) || !name) { want = null; return; }
            want = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h), file: String(name) };
        },
        hide() { want = null; down(); },
        tick() {
            if (!ready || !want) { down(); return; }
            const now = Date.now();
            const at = want.x + ',' + want.y + ',' + want.w + ',' + want.h;
            if (at !== placed) {
                // (a new size drops what the renderer had of this connection: renderd.js names the file again)
                gpu.place({ x: want.x, y: want.y, w: want.w, h: want.h, scale: 1, ox: 0, oy: 0 });
                if (!rec || rec.w !== want.w || rec.h !== want.h) rec = new o.Recorder(want.w, want.h);
                placed = at; dirty = true;
            }
            if (want.file !== file || now - lookT > LOOK_MS) {
                lookT = now;
                let n = null;
                try { n = fs.statSync(want.file).ino; } catch (e) { /* not made yet, or the game has ended */ }
                if (want.file !== file || n !== ino) {
                    file = want.file; ino = n;
                    if (n != null) { gpu.video(VID, file); dirty = true; log.info('video: ' + file + ' (inode ' + n + ') named to the renderer, at ' + at); }
                }
            }
            if (ino == null) { down(); return; }           // no picture yet: the page says "Starting..."
            if (!up) { up = true; gpu.show(true); dirty = true; log.info('video: shown'); }
            if (dirty || now - frameT > KEEPALIVE_MS) frame();
        },
        close() { want = null; down(); try { gpu.close(); } catch (e) { /* gone */ } },
    };
}

module.exports = { createVideoView, VID };
