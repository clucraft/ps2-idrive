'use strict';
// A stand-in for loader/ps2-core, the emulator: for test/run.js, and for the emulator of the app on a PC that has
// no Linux to run the real one (PS2_CORE=test/fake-core.js; loader/core.js). It speaks the emulator's packets
// (core/ps2_core.c) and has no PlayStation 2 in it: its "game" is a picture that shows what it was told.
//
//   node fake-core.js --version | --check [--system DIR --game FILE] | --free DIR | --gl-probe [--gl-device NODE]
//   node fake-core.js --system DIR --game FILE [--saves DIR] [--state FILE] [--resume] [--frames FILE]
//                     [--gl es|core [--gl-device NODE]] [--var key=value]...
//
// --gl-probe says what FAKE_CORE_GPU names: "es" (OpenGL ES 3.2 and no desktop OpenGL), "core" (both), "old" (an
// OpenGL ES that lacks what the emulator needs), or nothing: no GPU at all. With FAKE_CORE_NO_CONTEXT a game asked
// for with --gl ends as the emulator does when the GPU gives it nothing (exit code 4).
//
// The picture is 320 x 240. Its first pixels tell the pad it was sent: pixel 0 is (buttons' low byte, their high
// byte, the pad's kind), pixel 1 (lx, ly, rx as their high bytes), pixel 2 (ry's high byte, the disc, the frame
// counter's low byte). The rest is a colour that changes with the buttons, and a bar that moves with the frames.
// Like the emulator it makes a blank memory card in --saves when there is none (8 MB, named after the game's file),
// and Start and Select held together save on it, as a game would. With --frames the pictures go into that file
// (here: the frame's number, as text) and none are sent. The state it saves is its frame counter and disc. With FAKE_CORE_LOG=<file> every word it is told is written there, one a line: "args ...", "R 1", "S",
// "V key=value", "C 1", "A 0", "X", "Q 1", "end" (the connection closed).
// Runs on the head unit's Node 8 as on a current one.
const fs = require('fs');

const path = require('path');

const PROTO = 1, W = 320, H = 240, RATE = 48000, CARD = 8650752;
const argv = process.argv.slice(2);
const logFile = process.env.FAKE_CORE_LOG || null;
const note = (s) => { if (logFile) { try { fs.appendFileSync(logFile, s + '\n'); } catch (e) { /* a test's folder that is gone */ } } };

if (argv[0] === '--version') { console.log('ps2-core ' + PROTO + ' stand-in (test/fake-core.js)'); process.exit(0); }
if (argv[0] === '--free') { console.log(process.env.FAKE_CORE_FREE || String(8 * 1024 * 1024 * 1024)); process.exit(0); }
if (argv[0] === '--gl-probe') {
    const gpu = process.env.FAKE_CORE_GPU || '', node = argv[1] === '--gl-device' ? argv[2] : null;
    note('probe ' + (node || 'no device'));
    if (!gpu) { console.error('ps2-core: no display: the GPU was not opened, or EGL refused'); process.exit(1); }
    const has = gpu === 'old' ? 'EXT_clip_control' : 'EXT_shader_io_blocks OES_draw_elements_base_vertex OES_draw_buffers_indexed EXT_clip_control';
    const lacks = gpu === 'old' ? 'EXT_shader_io_blocks OES_draw_elements_base_vertex OES_draw_buffers_indexed' : '';
    const lines = ['EGL: 1.4 - Stand-in', 'OpenGL ES 3.1: yes - Stand-in GPU - OpenGL ES 3.1 - textures to 16384', 'OpenGL ES 3.1: has ' + has, 'OpenGL ES 3.1: lacks ' + lacks,
        gpu === 'old' ? 'OpenGL ES 3.2: no (0x3009)' : 'OpenGL ES 3.2: yes - Stand-in GPU - OpenGL ES 3.2 - textures to 16384'];
    if (gpu === 'core') lines.push('OpenGL 3.3 core: yes - Stand-in GPU - 4.5 (Core Profile) - textures to 16384', 'OpenGL 3.3 core: has ARB_shading_language_420pack ARB_clip_control', 'OpenGL 3.3 core: lacks ');
    else lines.push('OpenGL 3.3 core: no (0x3009)', 'OpenGL 4.5 core: no (0x3009)');
    console.log(lines.join('\n'));
    process.exit(0);
}
if (argv[0] === '--check') {
    if (process.env.FAKE_CORE_CHECK_FAILS) { console.error('ps2-core: ' + process.env.FAKE_CORE_CHECK_FAILS); process.exit(65); }
    console.log('ok ps2-core ' + PROTO + ' stand-in' + (argv.indexOf('--game') >= 0 ? ': 120 frames in 1 ms, 120 pictures of ' + W + 'x' + H : ''));
    process.exit(0);
}

const o = { vars: {} };
for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--resume') o.resume = true;
    else if (a === '--var') { const at = String(v).indexOf('='); if (at > 0) o.vars[v.slice(0, at)] = v.slice(at + 1); i++; }
    else if (/^--(system|game|saves|state|frames|gl|gl-device)$/.test(a)) { o[a.slice(2)] = v; i++; }
    else { console.error('fake-core: ' + a + '?'); process.exit(64); }
}
if (!o.game) { console.error('fake-core: --game FILE'); process.exit(64); }
note('args ' + argv.join(' '));

function packet(type, payload) {
    const n = payload ? payload.length : 0, b = Buffer.allocUnsafe(5 + n);
    b[0] = type.charCodeAt(0);
    b.writeUInt32LE(n, 1);
    if (n) payload.copy(b, 5);
    return b;
}
let gone = false;
const out = (type, payload, cb) => { if (!gone) { try { process.stdout.write(packet(type, payload), cb); } catch (e) { gone = true; } } else if (cb) cb(); };
const say = (type, obj, cb) => out(type, Buffer.from(JSON.stringify(obj)), cb);
process.stdout.on('error', () => { gone = true; });

say('h', { proto: PROTO, core: 'stand-in', rev: 'test', cpu: 'none' });
let discs = 1;
try {
    const head = fs.readFileSync(o.game);
    if (!head.length) throw new Error('an empty file');
    if (/\.m3u$/i.test(o.game)) discs = head.toString('utf8').split(/\r?\n/).filter((l) => l.trim() && l[0] !== '#').length || 1;
} catch (e) {
    say('g', { ok: false, error: 'unsupported/invalid CD image: ' + o.game }, () => process.exit(3));
    return;
}

if (o.gl && process.env.FAKE_CORE_NO_CONTEXT) {
    console.error('ps2-core: no GPU context for the emulator');
    say('g', { ok: false, error: 'The GPU gave the emulator nothing to draw with. Start the game again: the processor draws it then' }, () => process.exit(4));
    return;
}

// the memory card: the game's own, in the folder it was told; a blank one is made when there is none
const cardFile = o.saves ? path.join(o.saves, path.basename(o.game).replace(/\.[^.]*$/, '') + '.ps2') : null;
let cardHad = -1;
if (cardFile) {
    try { const c = fs.readFileSync(cardFile); cardHad = c[70000]; } catch (e) { try { fs.writeFileSync(cardFile, Buffer.alloc(CARD, 0xff)); } catch (e2) { /* a folder that is gone */ } }
}

let frame = 0, disc = 0, resumed = false;
if (o.resume && o.state) {
    try { const st = JSON.parse(fs.readFileSync(o.state, 'utf8')); frame = st.frame | 0; disc = st.disc | 0; resumed = true; } catch (e) { /* none, or not ours */ }
}
// (card: what the stand-in found on the memory card it was given, -1 when there was none - a real emulator does not say)
say('g', { ok: true, fps: 60, rate: RATE, w: W, h: H, discs, disc, pal: false, resumed, card: cardHad, state: 64, frames: o.frames || '', gl: o.gl || '', rgb32: false });

const pad = { kind: 2, buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0 };
let due = Date.now(), running = false, sound = true, wroteCard = false, ran = 0, shown = 0, lastHeard = Date.now(), stateFrame = -1;
const pic = Buffer.alloc(8 + W * H * 4);
const tone = Buffer.alloc(735 * 4);
for (let i = 0; i < 735; i++) { const v = i % 100 < 50 ? 1000 : -1000; tone.writeInt16LE(v, i * 4); tone.writeInt16LE(v, i * 4 + 2); }

function saveState() {
    if (!o.state || stateFrame === frame) return !!o.state;
    try { fs.writeFileSync(o.state, JSON.stringify({ frame, disc })); stateFrame = frame; return true; } catch (e) { return false; }
}

function draw() {
    pic.writeUInt16LE(W, 0); pic.writeUInt16LE(H, 2); pic.writeUInt32LE(frame >>> 0, 4);
    const r = (pad.buttons & 255) ^ 0x20, g = ((pad.buttons >> 8) & 255) ^ 0x30, b = 0x60;
    for (let i = 8; i < pic.length; i += 4) { pic[i] = r; pic[i + 1] = g; pic[i + 2] = b; pic[i + 3] = 255; }
    const x = (frame * 2) % (W - 16);
    for (let y = 100; y < 140; y++) for (let k = 0; k < 16; k++) { const i = 8 + (y * W + x + k) * 4; pic[i] = pic[i + 1] = pic[i + 2] = 255; }
    const px = (n, c0, c1, c2) => { const i = 8 + n * 4; pic[i] = c0 & 255; pic[i + 1] = c1 & 255; pic[i + 2] = c2 & 255; pic[i + 3] = 255; };
    px(0, pad.buttons, pad.buttons >> 8, pad.kind);
    px(1, pad.lx >> 8, pad.ly >> 8, pad.rx >> 8);
    px(2, pad.ry >> 8, disc, frame);
}

let hot = false, paced = 0;
// (the loader says the head unit is too hot, or has cooled: not on Windows, which has no such signals)
if (process.platform !== 'win32') {
    process.on('SIGUSR1', () => { hot = true; note('hot'); console.error('ps2-core: the head unit is too hot: the game is held until it has cooled'); });
    process.on('SIGUSR2', () => { hot = false; note('cool'); console.error('ps2-core: cooled: the game goes on'); });
}
const tick = setInterval(() => {
    // (an app that went quiet for three seconds: the game is held and saved, as the emulator does it)
    if (running && Date.now() - lastHeard > 3000) { running = false; saveState(); }
    if (!running || gone || hot) { due = Date.now(); return; }
    // (a frame every sixtieth of a second by the clock: this computer's timers are coarser than that)
    if (Date.now() < due) return;
    due = Math.max(due + 1000 / 60, Date.now() - 50);
    frame++; ran++;
    if ((pad.buttons & 0x0c) === 0x0c) {
        if (!wroteCard && cardFile) {
            wroteCard = true;
            const c = Buffer.alloc(CARD, 0xff);
            c.write('Sony PS2 Memory Card Format 1.2.0.0', 0, 'latin1'); c[70000] = (frame & 127) | 1;
            try { fs.writeFileSync(cardFile, c); } catch (e) { /* a folder that is gone */ }
        }
    } else wroteCard = false;
    if (o.frames) { try { fs.writeFileSync(o.frames, 'frame ' + frame + '\n'); } catch (e) { /* a folder that is gone */ } shown++; }
    else { draw(); out('f', pic); shown++; }
    if (sound) out('a', tone);
}, 4);
const figures = setInterval(() => {
    say('t', { run: running && !hot ? 1 : 0, fps: ran, shown, lost: 0, busy: 3, cpu: 12, late: 0, slips: 0, w: W, h: H, queue: 0, nosound: 0, want: 60, kb: 123456, hot: hot ? 1 : 0, th: [['main', 5], ['load', 7]] });
    if (++paced % (Number(process.env.FAKE_CORE_PACE) || 15) === 0) console.error('ps2-core: pace ' + ran + '.0 of 60.00 a second, ' + shown + '.0 shown, 0 late, all threads 12, 120 MB, last second [["main",5],["load",7]]');
    ran = shown = 0;
}, 1000);

function leave(save) {
    clearInterval(tick); clearInterval(figures);
    if (save) saveState();
    if (o.frames) { try { fs.unlinkSync(o.frames); } catch (e) { /* none */ } }
    if (gone) return process.exit(0);
    say('e', { why: 'quit' }, () => process.exit(0));
    setTimeout(() => process.exit(0), 500);
}

let inbuf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
    lastHeard = Date.now();
    inbuf = inbuf.length ? Buffer.concat([inbuf, d]) : d;
    while (inbuf.length >= 5) {
        const len = inbuf.readUInt32LE(1);
        if (len > 8192) { note('a packet of ' + len + ' bytes'); return leave(true); }
        if (inbuf.length < 5 + len) break;
        const type = String.fromCharCode(inbuf[0]), p = inbuf.slice(5, 5 + len);
        inbuf = inbuf.slice(5 + len);
        if (type === 'T') continue;
        if (type === 'P') {
            if (p.length >= 12 && p[0] === 0) { pad.kind = p[1]; pad.buttons = p.readUInt16LE(2); pad.lx = p.readInt16LE(4); pad.ly = p.readInt16LE(6); pad.rx = p.readInt16LE(8); pad.ry = p.readInt16LE(10); }
            note('P ' + p[0] + ' ' + pad.kind + ' ' + pad.buttons + ' ' + pad.lx + ' ' + pad.ly + ' ' + pad.rx + ' ' + pad.ry);
            continue;
        }
        note(type + (p.length === 1 ? ' ' + p[0] : p.length ? ' ' + p.toString('utf8') : ''));
        if (type === 'R') running = !!p[0];
        else if (type === 'S') { const ok = saveState(); say('s', { ok, bytes: ok ? 64 : 0 }); }
        else if (type === 'X') frame = 0;
        else if (type === 'C') { if (p[0] < discs) { disc = p[0]; say('d', { disc, discs }); } }
        else if (type === 'A') sound = !!p[0];
        else if (type === 'V') { const kv = p.toString('utf8'), at = kv.indexOf('='); if (at > 0) o.vars[kv.slice(0, at)] = kv.slice(at + 1); }
        else if (type === 'Q') return leave(p.length ? !!p[0] : true);
    }
});
const closed = () => { if (gone) return; gone = true; note('end'); leave(true); };
process.stdin.on('end', closed);
process.stdin.on('error', closed);
process.on('SIGTERM', () => leave(true));
