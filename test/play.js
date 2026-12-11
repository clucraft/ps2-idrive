'use strict';

// play.js - ps2-core started the way the loader will start it, for the tests: packets in, packets out.
// (The packets are listed at the top of core/ps2_core.c.) Runs on Node 8 as on a current one.

const { spawn } = require('child_process');
const core = require('../tools/core');

/** libretro's joypad bits, which the P packet carries; on a PlayStation: B cross, A circle, Y square, X triangle */
const BTN = { CROSS: 1 << 0, SQUARE: 1 << 1, SELECT: 1 << 2, START: 1 << 3, UP: 1 << 4, DOWN: 1 << 5, LEFT: 1 << 6, RIGHT: 1 << 7,
    CIRCLE: 1 << 8, TRIANGLE: 1 << 9, L1: 1 << 10, R1: 1 << 11, L2: 1 << 12, R2: 1 << 13, L3: 1 << 14, R3: 1 << 15 };

function session(args, opt) {
    const c = core.command(args, opt || {});
    const child = spawn(c.file, c.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const s = { child, hello: null, game: null, pictures: 0, last: null, soundBytes: 0, loud: 0, figures: [], saved: [], ended: null, exit: null, log: [], err: '' };
    let buf = Buffer.alloc(0);
    const on = (type, body) => {
        if (type === 'f') { s.pictures++; s.last = { w: body.readUInt16LE(0), h: body.readUInt16LE(2), n: body.readUInt32LE(4), px: body.slice(8) }; return; }
        if (type === 'a') {
            s.soundBytes += body.length;
            for (let i = 0; i + 1 < body.length; i += 64) s.loud = Math.max(s.loud, Math.abs(body.readInt16LE(i)));
            return;
        }
        const text = body.toString('utf8');
        if (type === 'l') s.log.push(text);
        else if (type === 'h') s.hello = JSON.parse(text);
        else if (type === 'g') s.game = JSON.parse(text);
        else if (type === 't') s.figures.push(JSON.parse(text));
        else if (type === 's') s.saved.push(JSON.parse(text));
        else if (type === 'e') s.ended = JSON.parse(text);
    };
    child.stdout.on('data', (d) => {
        buf = buf.length ? Buffer.concat([buf, d]) : d;
        for (;;) {
            if (buf.length < 5) break;
            const n = buf.readUInt32LE(1);
            if (buf.length < 5 + n) break;
            on(String.fromCharCode(buf[0]), buf.slice(5, 5 + n));
            buf = buf.slice(5 + n);
        }
    });
    child.stderr.on('data', (d) => { s.err = (s.err + d).slice(-4000); });
    child.on('exit', (code) => { s.exit = code === null ? -1 : code; });
    child.stdin.on('error', () => {});

    s.send = (type, body) => {
        const h = Buffer.alloc(5);
        h[0] = type.charCodeAt(0);
        h.writeUInt32LE(body ? body.length : 0, 1);
        if (s.exit === null) child.stdin.write(body ? Buffer.concat([h, body]) : h);
    };
    /** the gamepad in port 1: buttons, both sticks (-32768..32767), and how far the two triggers are pressed */
    s.pad = (buttons, lx, ly, rx, ry, l2, r2) => {
        const b = Buffer.alloc(l2 === undefined ? 12 : 14);
        b[0] = 0; b[1] = 2;
        b.writeUInt16LE(buttons & 0xffff, 2);
        [lx, ly, rx, ry].forEach((v, i) => b.writeInt16LE(v || 0, 4 + i * 2));
        if (l2 !== undefined) { b[12] = l2; b[13] = r2 || 0; }
        s.send('P', b);
    };
    s.run = (on_) => s.send('R', Buffer.from([on_ ? 1 : 0]));
    s.sound = (on_) => s.send('A', Buffer.from([on_ ? 1 : 0]));
    /** the colour of one dot of the last picture, as [red, green, blue] */
    s.dot = (x, y) => { const p = s.last, o = (y * p.w + x) * 4; return [p.px[o], p.px[o + 1], p.px[o + 2]]; };
    const alive = setInterval(() => s.send('T'), 500);
    child.on('exit', () => clearInterval(alive));
    /** wait until fn() is true; throws with what was last heard when it does not become true */
    s.until = (what, fn, ms) => new Promise((resolve, reject) => {
        const t0 = Date.now();
        const tick = () => {
            let ok = false;
            try { ok = fn(); } catch (e) { ok = false; }
            if (ok) return resolve();
            if (Date.now() - t0 > (ms || 10000)) return reject(new Error('waited for ' + what + ' | exit ' + s.exit + ' | ' + s.log.slice(-3).join(' | ') + ' | ' + s.err.split('\n').slice(-3).join(' | ')));
            return setTimeout(tick, 20);
        };
        tick();
    });
    s.wait = (ms) => new Promise((r) => setTimeout(r, ms));
    s.stop = () => { clearInterval(alive); if (s.exit === null) { try { child.stdin.end(); } catch (e) { /* gone */ } } };
    return s;
}

module.exports = { session, BTN };
