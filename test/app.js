'use strict';

// PS2 app and PS2 game loader: the packets between the app and the emulator (corelink.js), how big the picture is
// drawn (picture.js), the Xbox pad as the PlayStation 2's (pad.js), the iDrive controller (controls.js), the tabs of
// the game's screen (tabs.js: the shelf of games, the settings), the games' covers (png.js, covers.js, cards.js; the
// loader keeps them: loader/covers.js, pictures.js), the page "Add games" (addpage.js), the QR code (qr.js); the loader's games (games.js: its library, USB sticks, what it
// takes and refuses), zips (unzip.js), the page a phone sends games through, and the service from the app's
// request to a game running: with a stand-in for the emulator (test/fake-core.js), for the head unit's firewall
// program (test/fake-nft.js), for the program that reads a gamepad (test/fake-usbpipe.js) and the one that plays
// sound (test/fake-sound.js). Then the emulator itself, where this computer can run it (Linux, or Windows with
// WSL): its self-check, and the test program Pad Test played through the loader. Last the MGU Store's view of
// this repository: mgu-repo.json and the committed package in store/.
// No SDK, head unit, game or BIOS needed; runs on Node 8 (the head unit's) as on a current one:
//   node test/run.js        (npm test; npm run test:node8 for Node 8)

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const http = require('http');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const STAND_IN = path.join(ROOT, 'test', 'fake-core.js');
process.env.PS2_CORE = STAND_IN;        // (loader/core.js: the stand-in is the emulator until the last part)

const link = require(path.join(ROOT, 'app/corelink'));
const PAD = link.PAD;
const picture = require(path.join(ROOT, 'app/picture'));
const { Pad, XPAD, toPs2, stick, wantsOut, TRIGGER, REST } = require(path.join(ROOT, 'app/pad'));
const { Controls, TAP, GAP } = require(path.join(ROOT, 'app/controls'));
const { Tabs } = require(path.join(ROOT, 'app/tabs'));
const png = require(path.join(ROOT, 'app/png'));
const { Covers, fit, well, SIDE, SLOTS, FIRST } = require(path.join(ROOT, 'app/covers'));
const { cards } = require(path.join(ROOT, 'app/cards'));
const addpage = require(path.join(ROOT, 'app/addpage'));
const { qr } = require(path.join(ROOT, 'app/qr'));
const { Phone } = require(path.join(ROOT, 'app/phone'));
const { Library, ask } = require(path.join(ROOT, 'app/library'));
const { Game } = require(path.join(ROOT, 'app/game'));
const { Sound } = require(path.join(ROOT, 'app/sound'));
const { unpack } = require(path.join(ROOT, 'tools/tar'));
const loader = { games: require(path.join(ROOT, 'loader/games')), covers: require(path.join(ROOT, 'loader/covers')), pictures: require(path.join(ROOT, 'loader/pictures')), nft: require(path.join(ROOT, 'loader/nft')), service: require(path.join(ROOT, 'loader/service')),
    pad: require(path.join(ROOT, 'loader/pad')), page: require(path.join(ROOT, 'loader/page')), sound: require(path.join(ROOT, 'loader/sound')),
    unzip: require(path.join(ROOT, 'loader/unzip')), core: require(path.join(ROOT, 'loader/core')) };

let failed = 0;
const check = async (name, fn) => {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (process.env.TEST_VERBOSE ? String(e && e.stack) : String(e && e.message).split('\n')[0])); }
};
const log = { info() {}, debug() {}, warn() {}, error(s, e) { console.log('     ' + s + ' ' + ((e && e.message) || '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, tries) => { for (let i = 0; i < (tries || 160); i++) { if (fn()) return; await sleep(50); } throw new Error('never: ' + what); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps2-test-'));
// (Windows has pipes of this kind of name where other systems have socket files)
const sock = (name) => (process.platform === 'win32' ? '\\\\.\\pipe\\ps2-test-' + process.pid + '-' + name : path.join(tmp, name + '.sock'));
const mkdirs = (d) => loader.games.mkdirs(d);
const put = (file, data) => { mkdirs(path.dirname(file)); fs.writeFileSync(file, data); return file; };
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const rmrf = (d) => { try { fs.readdirSync(d).forEach((f) => { const p = path.join(d, f); if (fs.lstatSync(p).isDirectory()) rmrf(p); else fs.unlinkSync(p); }); fs.rmdirSync(d); } catch (e) { /* in use: the system clears its temporary folder */ } };

const CUE = (bin) => 'FILE "' + bin + '" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n';
const CHD = Buffer.concat([Buffer.from('MComprHD'), Buffer.alloc(120, 7)]);
/** the first bytes of a disc as it is read raw: the mark every sector begins with */
const RAW = Buffer.concat([Buffer.from([0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0]), Buffer.alloc(4084, 1)]);
const BUILT_IN = path.join(ROOT, 'loader', 'games');
/** A small disc image as a PlayStation 2's are laid out (ISO 9660): its description, its top folder, and in that the
 * file SYSTEM.CNF with `boot` as its first line. A plain image: sectors of 2048 bytes. */
const ISO = (boot) => {
    const b = Buffer.alloc(20 * 2048), pvd = 16 * 2048, root = 18 * 2048, text = Buffer.from(boot + '\r\nVER = 1.00\r\nVMODE = NTSC\r\n', 'latin1');
    b[pvd] = 1; b.write('CD001', pvd + 1, 'latin1'); b[pvd + 6] = 1;
    const entry = (at, name, sector, size, dir) => {
        const n = Buffer.from(name, 'latin1'), len = 33 + n.length + ((33 + n.length) & 1);
        b[at] = len; b.writeUInt32LE(sector, at + 2); b.writeUInt32BE(sector, at + 6); b.writeUInt32LE(size, at + 10); b.writeUInt32BE(size, at + 14);
        b[at + 25] = dir ? 2 : 0; b[at + 32] = n.length; n.copy(b, at + 33);
        return at + len;
    };
    entry(pvd + 156, '\u0000', 18, 2048, true);
    let at = entry(root, '\u0000', 18, 2048, true);
    at = entry(at, '\u0001', 18, 2048, true);
    entry(at, 'SYSTEM.CNF;1', 19, text.length, false);
    text.copy(b, 19 * 2048);
    return b;
};
/** A file of the size of a PlayStation 2's BIOS with what marks one: the list of its own parts. Nothing of a real one. */
const BIOS = (() => { const b = Buffer.alloc(4 * 1024 * 1024, 0x5a); b.fill(0, 0x2700, 0x2740); b.write('RESET', 0x2700, 'latin1'); b.write('ROMDIR', 0x2710, 'latin1'); b.write('EXTINFO', 0x2720, 'latin1'); return b; })();
/** the beginning of a PlayStation 2 program: an ELF file for a 32-bit MIPS */
const ELF = (() => { const b = Buffer.alloc(64); b.write('\u007fELF', 0, 'latin1'); b[4] = 1; b[5] = 1; b[16] = 2; b[18] = 8; return b; })();

/** A .zip of these files, as zip programs write one: [{ name, data, store: true (not deflated), says: a size to claim, flags, method }] */
const zipOf = (files) => {
    const locals = [], centrals = [];
    let at = 0;
    files.forEach((f) => {
        const name = Buffer.from(f.name, 'utf8'), packed = f.store ? f.data : zlib.deflateRawSync(f.data);
        const method = f.method !== undefined ? f.method : f.store ? 0 : 8, size = f.says !== undefined ? f.says : f.data.length, flags = (f.flags || 0) | 0x800;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
        local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(flags, 8); central.writeUInt16LE(method, 10);
        central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(at, 42);
        locals.push(local, name, packed);
        centrals.push(central, name);
        at += 30 + name.length + packed.length;
    });
    const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
    return Buffer.concat(locals.concat([dir, end]));
};

(async () => {
    /* ---------- the packets between the app and the emulator ---------- */
    await check('packets: whatever the size of the pieces they arrive in, every packet comes out whole and in order', () => {
        const frame = (seq, fill) => { const b = Buffer.alloc(8 + 16 * 8 * 4, fill); b.writeUInt16LE(16, 0); b.writeUInt16LE(8, 2); b.writeUInt32LE(seq, 4); return b; };
        const sent = [['h', Buffer.from('{"proto":1}')], ['f', frame(1, 11)], ['a', Buffer.alloc(2940, 3)], ['t', Buffer.alloc(0)], ['f', frame(2, 22)], ['f', frame(3, 33)], ['e', Buffer.from('{"why":"quit"}')]];
        const stream = Buffer.concat(sent.map((p) => link.packet(p[0], p[1])));
        [1, 7, 4096, stream.length].forEach((piece) => {
            const got = [];
            const r = new link.Reader((type, p) => got.push([type, Buffer.from(p)]), () => { throw new Error('refused'); });
            for (let i = 0; i < stream.length; i += piece) r.push(stream.slice(i, i + piece));
            assert.strictEqual(got.length, sent.length, 'in pieces of ' + piece);
            got.forEach((g, i) => assert(g[0] === sent[i][0] && g[1].equals(sent[i][1]), 'packet ' + i + ' in pieces of ' + piece));
        });
        assert.deepStrictEqual(link.json(Buffer.from('{"a":1}')), { a: 1 });
        assert.strictEqual(link.json(Buffer.from('{"a":')), null);
    });
    await check('packets: a picture stays as it arrived until the picture after the next begins (two buffers a size, no new memory a picture)', () => {
        const pics = [];
        const r = new link.Reader((type, p) => pics.push(p));
        const pic = (fill) => link.packet('f', Buffer.alloc(8 + 64, fill));
        r.push(pic(1)); r.push(pic(2));
        assert(pics[0] !== pics[1] && pics[0][8] === 1 && pics[1][8] === 2, 'the first picture was written over by the second');
        r.push(pic(3));
        assert(pics[2] === pics[0] && pics[1][8] === 2 && pics[2][8] === 3, 'the third picture is not in the first one\'s memory');
    });
    await check('packets: what cannot be a packet of the emulator\'s ends it once, and nothing after it is taken', () => {
        const got = [], bad = [];
        const r = new link.Reader((t) => got.push(t), (why) => bad.push(why));
        r.push(link.packet('h', Buffer.from('{}')));
        const huge = Buffer.alloc(5); huge[0] = 0x66; huge.writeUInt32LE(link.MAX + 1, 1);
        r.push(huge);
        r.push(link.packet('g', Buffer.from('{}')));
        assert.deepStrictEqual([got, bad.length], [['h'], 1]);
        const r2 = new link.Reader((t) => got.push(t), (why) => bad.push(why));
        r2.push(Buffer.from('HTTP/1.1 400 Bad Request\r\n'));
        assert.strictEqual(bad.length, 2, 'text is no packet');
    });
    await check('packets: the gamepad is port, kind, sixteen buttons in the emulator\'s order and four signed sticks', () => {
        const b = link.pad(0, 2, PAD.CROSS | PAD.R3, 32767, -32768, -1, 256);
        assert.strictEqual(b.toString('hex'), '500c0000000002' + '0180' + 'ff7f' + '0080' + 'ffff' + '0001');
        assert.deepStrictEqual([PAD.CROSS, PAD.SQUARE, PAD.SELECT, PAD.START, PAD.UP, PAD.DOWN, PAD.LEFT, PAD.RIGHT, PAD.CIRCLE, PAD.TRIANGLE, PAD.L1, PAD.R1, PAD.L2, PAD.R2, PAD.L3, PAD.R3],
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => 1 << n), 'libretro\'s order of a pad\'s buttons');
        assert.strictEqual(link.byte('R', 1).toString('hex'), '520100000001');
        assert.strictEqual(link.text('V', 'a=b').toString('hex'), '5603000000613d62');
    });

    /* ---------- the picture as a video layer of the renderer's (videoview.js) ---------- */
    await check('video: the app names the emulator\'s frame file to the renderer and gives it a layer exactly where the picture goes; a new file is named again; hidden when the game is', async () => {
        const { createVideoView, VID } = require(path.join(ROOT, 'app/videoview'));
        const { EventEmitter } = require('events');
        const record = require(path.join(ROOT, 'vendor/idrive7-apps/kit/runtime/record'));
        const told = [];
        class Client extends EventEmitter {
            constructor(id, l, opts) { super(); told.push(['new', id, opts.native]); this.native = false; this.info = null; }
            connect() { told.push(['connect']); }
            place(p) { told.push(['place', p.x, p.y, p.w, p.h, p.scale]); }
            show(on) { told.push(['show', on]); }
            video(id, file) { told.push(['video', id, file]); return true; }
            frame(r) { const w = r.words(); told.push(['frame', Array.from(new Uint32Array(w.buffer, w.byteOffset, w.length).slice(0, 1)), r.w, r.h, record.OP.VIDEO, Array.from(w).indexOf(record.OP.VIDEO) >= 0]); return true; }
            close() { told.push(['close']); }
        }
        // (a kit without the video operation, or the kit's emulator: no layer, the pictures come through the app)
        assert.strictEqual(createVideoView({ RenderClient: class {}, Recorder: record.Recorder, appId: 'x', log }).can(), false);
        assert.strictEqual(createVideoView({ RenderClient: Client, Recorder: record.Recorder, appId: 'x', log, off: true }).can(), false);
        assert.deepStrictEqual(told, []);
        const vv = createVideoView({ RenderClient: Client, Recorder: record.Recorder, appId: 'clucraft_ps2', log });
        assert.deepStrictEqual(told.splice(0), [['new', 'clucraft_ps2', true], ['connect']]);
        const gpu = vv._gpu;
        assert.strictEqual(vv.can(), false, 'before the renderer has said what it shows');
        gpu.native = true; gpu.info = { video: false }; gpu.emit('ready');
        assert.strictEqual(vv.can(), false, 'a renderer without video');
        gpu.info = { video: true }; gpu.emit('ready');
        assert.strictEqual(vv.can(), true);
        const ff = path.join(tmp, 'mgu-video-test');
        vv.show({ x: 960, y: 0, w: 960, h: 720 }, ff);
        vv.tick();
        assert.deepStrictEqual(told.splice(0), [['place', 960, 0, 960, 720, 1]], 'placed, and nothing shown before the emulator has made the file');
        assert.strictEqual(vv.shown(), false);
        fs.writeFileSync(ff, 'one');
        await sleep(300);
        vv.tick();
        const t1 = told.splice(0);
        assert.deepStrictEqual(t1.map((t) => t[0]), ['video', 'show', 'frame'], JSON.stringify(t1));
        assert.deepStrictEqual([t1[0], t1[1]], [['video', VID, ff], ['show', true]]);
        assert(t1[2][2] === 960 && t1[2][3] === 720 && t1[2][5] === true, 'the frame is the layer\'s size and has the video in it: ' + JSON.stringify(t1[2]));
        vv.tick();
        assert.deepStrictEqual(told.splice(0), [], 'nothing changed: nothing said');
        await sleep(600);
        vv.tick();
        assert.deepStrictEqual(told.splice(0).map((t) => t[0]), ['frame'], 'the same frame again, so the renderer knows the app is there');
        // the emulator makes a new file for another size: it is another file under the same name
        fs.unlinkSync(ff); fs.writeFileSync(ff + '.new', 'two'); fs.renameSync(ff + '.new', ff);
        await sleep(300);
        vv.tick();
        assert.deepStrictEqual(told.splice(0).map((t) => t[0]), ['video', 'frame']);
        // another width of the picture: another place
        vv.show({ x: 640, y: 0, w: 1280, h: 720 }, ff);
        vv.tick();
        const t2 = told.splice(0);
        assert.deepStrictEqual([t2.map((t) => t[0]), t2[0], t2[1].slice(2, 4)], [['place', 'frame'], ['place', 640, 0, 1280, 720, 1], [1280, 720]], JSON.stringify(t2));
        vv.hide();
        assert.deepStrictEqual(told.splice(0), [['show', false]]);
        vv.tick();
        assert.deepStrictEqual(told.splice(0), []);
        // the renderer went away and came back: everything is said again
        vv.show({ x: 640, y: 0, w: 1280, h: 720 }, ff);
        gpu.emit('close');
        assert.strictEqual(vv.can(), false);
        gpu.emit('ready');
        vv.tick();
        assert.deepStrictEqual(told.splice(0).map((t) => t[0]), ['place', 'video', 'show', 'frame']);
        vv.close();
        assert.deepStrictEqual(told.splice(0), [['show', false], ['close']]);
    });

    /* ---------- the picture's size ---------- */
    await check('picture: as high as the screen, and as wide as the setting says: 960 (4:3), 1280 (16:9) or all the room', () => {
        const room = { w: 1836, h: 720 };
        const sizes = (pic) => picture.MODES.map((m) => { const s = picture.size(pic, room, m); return s.w + 'x' + s.h; });
        assert.deepStrictEqual(picture.MODES, ['tv', 'wider', 'full']);
        assert.deepStrictEqual(sizes({ w: 640, h: 448 }), ['960x720', '1280x720', '1836x720']);
        // (a game's own size says nothing of its shape: all of these are one TV screen)
        [[512, 448], [640, 224], [640, 480], [640, 512], [512, 416]].forEach((q) => assert.deepStrictEqual(sizes({ w: q[0], h: q[1] }), ['960x720', '1280x720', '1836x720'], q.join(' x ')));
        assert.deepStrictEqual(picture.size({ w: 640, h: 448 }, { w: 1000, h: 720 }, 'wider'), { w: 1000, h: 720 }, 'never wider than there is room');
        assert.deepStrictEqual(picture.size({ w: 640, h: 448 }, { w: 1836, h: 720 }, 'nonsense'), { w: 960, h: 720 }, 'a setting that is none: a TV\'s shape');
        assert.deepStrictEqual(picture.size({ w: 0, h: 0 }, room, 'tv'), { w: 0, h: 0 }, 'no picture yet');
        // beside a panel when there is room for one, else in the middle of what the head unit leaves
        assert.deepStrictEqual(picture.across(960, 1920, 84, 84, true), { x: 960, side: true });
        assert.deepStrictEqual(picture.across(1280, 1920, 84, 84, true), { x: 84 + 278, side: false });
        assert.deepStrictEqual(picture.across(960, 1920, 84, 84, false), { x: 84 + 438, side: false });
        assert.deepStrictEqual(picture.across(1836, 1920, 84, 84, true), { x: 84, side: false });
    });

    /* ---------- the Xbox pad as the PlayStation 2's ---------- */
    await check('gamepad: every button of an Xbox pad is the PlayStation 2 button in its place; the triggers are L2 and R2 from a third of the way', () => {
        const pairs = [[XPAD.A, PAD.CROSS], [XPAD.B, PAD.CIRCLE], [XPAD.X, PAD.SQUARE], [XPAD.Y, PAD.TRIANGLE], [XPAD.L, PAD.L1], [XPAD.R, PAD.R1], [XPAD.START, PAD.START], [XPAD.SELECT, PAD.SELECT],
            [XPAD.UP, PAD.UP], [XPAD.DOWN, PAD.DOWN], [XPAD.LEFT, PAD.LEFT], [XPAD.RIGHT, PAD.RIGHT], [XPAD.LS, PAD.L3], [XPAD.RS, PAD.R3]];
        pairs.forEach((p) => assert.strictEqual(toPs2(p[0], 0, 0), p[1], 'button ' + p[0].toString(16)));
        assert.strictEqual(toPs2(pairs.reduce((m, p) => m | p[0], 0) & ~(XPAD.LS | XPAD.RS), 255, 255), 0xffff & ~(PAD.L3 | PAD.R3), 'all of them at once');
        assert.deepStrictEqual([toPs2(0, TRIGGER - 1, 0), toPs2(0, TRIGGER, 0), toPs2(0, 0, TRIGGER), toPs2(0, 255, 255)], [0, PAD.L2, PAD.R2, PAD.L2 | PAD.R2]);
        // the way out of a game: both sticks pressed in (which are not L3 and R3 then), or the Xbox button (which is no PlayStation 2 button)
        assert.strictEqual(toPs2(XPAD.LS | XPAD.RS | XPAD.A, 0, 0), PAD.CROSS);
        assert.strictEqual(toPs2(XPAD.GUIDE, 0, 0), 0);
        assert.deepStrictEqual([wantsOut(XPAD.LS), wantsOut(XPAD.RS), wantsOut(XPAD.LS | XPAD.RS), wantsOut(XPAD.GUIDE), wantsOut(XPAD.A | XPAD.START)], [false, false, true, true, false]);
    });
    await check('gamepad: a stick is the emulator\'s from end to end, down the greater number, and still in its middle while it rests there', () => {
        assert.deepStrictEqual(stick(0, 0), [0, 0]);
        assert.deepStrictEqual(stick(REST - 5, 5), [0, 0], 'a stick that does not quite rest in its middle');
        assert.deepStrictEqual(stick(127, 0), [32766, 0]);
        assert.deepStrictEqual(stick(0, 127), [0, -32766], 'up is the smaller number for a PlayStation 2');
        assert.deepStrictEqual(stick(-128, -128), [-32768, 32767]);
        assert.deepStrictEqual(stick(64, -32), [16512, 8256]);
    });
    await check('gamepad: as a DualShock the sticks are sticks; as a pad of the first kind the left stick is the D-pad', () => {
        let digital = false, changes = 0;
        const own = [];
        const p = new Pad({ log, digital: () => digital, onChange: () => changes++, onButtons: (b) => own.push(b) });
        const word = { buttons: XPAD.RIGHT | XPAD.X, state: { b: XPAD.X, lx: 117, ly: 0, rx: 0, ry: -100, lt: 0, rt: 200 } };
        p._take(word);
        assert.deepStrictEqual([p.mask, p.lx, p.ly, p.rx, p.ry], [PAD.SQUARE | PAD.R2, 117 * 258, 0, 0, 25800]);
        assert.deepStrictEqual([changes, own], [1, [XPAD.RIGHT | XPAD.X]], 'the pad\'s own buttons, for the tabs, have the stick as the D-pad');
        p._take(word);
        assert.strictEqual(changes, 1, 'told again though nothing changed');
        digital = true;
        p.again();
        assert.deepStrictEqual([p.mask, p.lx, p.ly, p.rx, p.ry, changes], [PAD.SQUARE | PAD.RIGHT | PAD.R2, 0, 0, 0, 0, 2]);
        p._take(null);
        assert.deepStrictEqual([p.mask, changes, own], [0, 3, [XPAD.RIGHT | XPAD.X, 0]], 'a pad that is gone lets go of everything');
    });

    /* ---------- the iDrive controller ---------- */
    const ctlMsg = (push, defl, pos) => ({ frontRotaryEncoderPushButton: push, frontRotaryEncoderDeflection: defl, frontRotaryEncoderOperation: pos });
    await check('controls: a push holds the D-pad, a press Cross (or the setting\'s button); a click of the knob is one tap of Circle or Start', () => {
        let press = 'cross';
        const c = new Controls({ log, press: () => press, turnR: () => 'circle', turnL: () => 'start' });
        assert.strictEqual(c.mask(), 0, 'buttons before a game runs');
        c.enable(true);
        c.raw(ctlMsg(0, 0, 100));
        assert.strictEqual(c.mask(), 0);
        c.raw(ctlMsg(0, 1, 100));
        assert.strictEqual(c.mask(), PAD.UP);
        c.raw(ctlMsg(1, 4, 100));
        assert.strictEqual(c.mask(), PAD.RIGHT | PAD.CROSS);
        press = 'triangle';
        assert.strictEqual(c.mask(), PAD.RIGHT | PAD.TRIANGLE, 'the setting is asked each frame');
        c.raw(ctlMsg(0, 0, 100));
        c.mask(); c.mask();
        assert.strictEqual(c.mask(), 0, 'let go');
        // two clicks to the right: two taps of Circle, with a gap; one to the left: Start
        c.raw(ctlMsg(0, 0, 102));
        const seen = [];
        for (let i = 0; i < 2 * (TAP + GAP) + 2; i++) seen.push(c.mask() & PAD.CIRCLE ? 1 : 0);
        assert.strictEqual(seen.join(''), '1'.repeat(TAP) + '0'.repeat(GAP) + '1'.repeat(TAP) + '0'.repeat(GAP + 2));
        c.raw(ctlMsg(0, 0, 101));
        assert.strictEqual(c.mask(), PAD.START);
    });
    await check('controls: a touch button taps its button; a gamepad\'s buttons are the game\'s at once; left with right is neither', () => {
        let t = 1e6;
        const c = new Controls({ log, now: () => t });
        assert.strictEqual(c.bar('BTN_START'), false, 'a tap while no game runs and no tabs show');
        c.enable(true);
        assert(c.bar('BTN_START') && c.bar('BTN_SELECT') && !c.bar('BTN_NONE'));
        assert.strictEqual(c.mask(), PAD.START | PAD.SELECT);
        assert(c.lit('BTN_START') > 0.9 && c.lit('BTN_CROSS') === 0);
        t += 300;
        assert.strictEqual(c.lit('BTN_START'), 0, 'the button\'s picture fades');
        for (let i = 0; i < TAP + GAP; i++) c.mask();
        c.setExternal(PAD.SQUARE | PAD.LEFT);
        assert.strictEqual(c.peek(), PAD.SQUARE | PAD.LEFT, 'between two frames');
        c.setExternal(PAD.LEFT | PAD.RIGHT | PAD.UP);
        assert.strictEqual(c.mask(), PAD.UP);
        c.enable(false);
        assert.deepStrictEqual([c.mask(), c.peek()], [0, 0], 'everything is let go when the game stops');
    });
    await check('controls: while the tabs show, the controller and the four touch buttons steer them; the press that chose a game is not the game\'s until it was let go', () => {
        const nav = [];
        const c = new Controls({ log, nav: (ev) => nav.push(JSON.stringify(ev)) });
        c.navigate(true);
        c.raw(ctlMsg(0, 0, 10));
        c.raw(ctlMsg(0, 7, 12));
        c.raw(ctlMsg(0, 0, 11));
        ['BTN_START', 'BTN_CIRCLE', 'BTN_CROSS', 'BTN_SELECT'].forEach((b) => c.bar(b));
        c.raw(ctlMsg(1, 0, 11));
        // (the four touch buttons as they lie on the screen: the next tab, a step back, a step on, the press)
        assert.deepStrictEqual(nav, ['{"turn":2}', '{"push":"S"}', '{"turn":-1}', '{"tab":1}', '{"step":-1}', '{"step":1}', '{"press":true}', '{"press":true}']);
        c.setExternal(PAD.CROSS);
        c.enable(true);                                 // (that press, and the gamepad's A, chose a game)
        assert.strictEqual(c.mask(), 0, 'the choosing press reached the game');
        c.raw(ctlMsg(0, 0, 11));
        c.setExternal(0);
        c.raw(ctlMsg(1, 0, 11));
        c.setExternal(PAD.CROSS | PAD.L1);
        assert.strictEqual(c.mask(), PAD.CROSS | PAD.L1, 'pressed again, it is the game\'s');
        assert.strictEqual(nav.length, 8, 'the tabs were steered while a game ran');
    });

    /* ---------- the tabs of the game's screen (tabs.js) ---------- */
    // (a stand-in for the kit's Recorder: what was written, and which pictures were drawn where)
    const paper = () => {
        const said = [], images = [];
        const r = { said, images, text(t, x, y, size) { said.push(String(t)); return String(t).length * size * 0.5; }, textWidth: (t, size) => String(t).length * size * 0.5,
            image(id, x, y, w, h) { images.push([id, x, y, w, h]); return r; } };
        ['roundRect', 'strokeRoundRect', 'fillRect', 'circle', 'line', 'arc', 'fill'].forEach((k) => { r[k] = () => r; });
        return r;
    };
    {
        const kept = (schema) => {
            const v = {};
            schema.forEach((q) => { v[q.key] = q.default; });
            return { schema, v, get: (k) => v[k], set: (k, x) => { v[k] = x; }, shown: (q) => !q.hidden, display: (k) => { const q = schema.find((it) => it.key === k), o = (q.options || []).find((it) => it[0] === v[k]); return o ? o[1] : 'is ' + v[k]; } };
        };
        const games = 'Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima'.split(' ').map((t, i) => ({ id: 'g' + i, title: t }));
        // (a card's buttons as an app gives them: one game has nothing to carry on from, one has a second disc)
        const actions = (g, last) => (g.id === 'g2' ? [{ id: 'play', label: 'Play' }]
            : [{ id: 'play', label: last ? 'Continue' : 'Play' }, { id: 'fresh', label: 'Start over' }].concat(g.id === 'g5' ? [{ id: 'disc', label: 'Disc 1 of 2', icon: 'disc', stay: true }] : []));
        const about = (g, last) => ({ tag: last ? 'Played last' : 'A game', lines: ['kept ' + g.id, 'where ' + g.id], note: 'note ' + g.id });
        await check('tabs: the games are a shelf of cards, the one played last first; the controller goes along them, a press plays the one in focus, a push down goes to its other buttons', () => {
            const played = [];
            let cur = games[3];
            const tabs = new Tabs({ games: () => games, current: () => cur, settings: kept([]), actions, about, onAct: (g, id) => played.push([g.id, id]) });
            tabs.open('games');
            assert.deepStrictEqual(tabs.rows().map((q) => q.game.id + (q.last ? '*' : '')), ['g3*'].concat(games.map((g) => g.id)));
            tabs.input({ press: true });
            tabs.input({ turn: 2 }); tabs.input({ push: 'S' }); tabs.input({ press: true });
            tabs.input({ press: true });                           // ("Start over" was for that one press)
            tabs.input({ push: 'S' }); tabs.input({ push: 'E' }); tabs.input({ press: true });   // (and is left by moving on; pushed right is the next card)
            tabs.input({ push: 'S' }); tabs.input({ push: 'S' }); tabs.input({ press: true });   // (that card has the one button)
            tabs.input({ push: 'W' }); tabs.input({ step: 1 }); tabs.input({ step: 1 }); tabs.input({ step: 1 }); tabs.input({ step: 1 });    // (a touch button: a card on)
            tabs.input({ push: 'S' }); tabs.input({ push: 'S' }); tabs.input({ push: 'S' }); tabs.input({ press: true });   // (its third and last button)
            tabs.input({ press: true });                           // (which keeps the focus: the next press is the disc after)
            tabs.input({ step: -1 }); tabs.input({ push: 'S' }); tabs.input({ push: 'N' }); tabs.input({ press: true });   // (down a button and up again: the first)
            assert.deepStrictEqual(played, [['g3', 'play'], ['g1', 'fresh'], ['g1', 'play'], ['g2', 'play'], ['g2', 'play'], ['g5', 'disc'], ['g5', 'disc'], ['g4', 'play']]);
            assert.strictEqual(tabs.zone, 'page');
        });
        await check('tabs: the card in focus is the wide one, with what is kept of its game and its buttons; as many more follow as the page is wide; a cover is drawn at its own size, a tile where there is none', () => {
            let cur = games[3];
            const asked = [], framed = [];
            const tabs = new Tabs({ name: 'PS2', games: () => games, current: () => cur, settings: kept([]), actions, about, empty: ['Send them from a phone.'],
                cover: (g) => { asked.push(g.id); return g.id === 'g1' ? 21 : 0; }, frame: () => framed.push(asked.length) });
            tabs.open('games');
            // iDrive 7's page: 1836 wide beside the head unit's own column, 588 high over the touch buttons
            let r = paper();
            tabs.draw(r, 84, 0, 1, 1836, 588, { status: '12 games', pad: 'Xbox pad' });
            const titles = (q) => q.said.filter((t) => games.some((g) => g.title === t));
            assert.deepStrictEqual(titles(r), ['Delta', 'Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'], 'the card in focus, and the five that fit beside it (the last cut by the page\'s edge)');
            ['PS2', 'Games', 'Add games', 'Settings', '12 games', 'Xbox pad', 'PLAYED LAST', 'kept g3', 'where g3', 'Continue', 'Start over', 'note g0', 'note g4', '1', 'of 13', 'A', 'L'].forEach((t) => assert(r.said.indexOf(t) >= 0, t + ' is not said: ' + r.said.join(' | ')));
            ['note g5', 'Play', 'Foxtrot'].forEach((t) => assert(r.said.indexOf(t) < 0, t + ' is said'));
            // the one cover there is: 256 screen pixels each way, 12 inside its card (the third: 40 + 520 + 20 + 300 from the page's edge)
            assert.deepStrictEqual(r.images, [[21, 84 + 880 + 12, 102 + 12, 256, 256]]);
            // every card on the page was asked for its cover, the one in focus first, then the next three and nothing before the first
            assert.deepStrictEqual([framed, asked], [[0], ['g3', 'g0', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7']]);
            // twice as big, as where there is no renderer the page is shown smaller or bigger than it is laid out
            r = paper();
            tabs.draw(r, 0, 10, 2, 1836, 588, {});
            assert.deepStrictEqual(r.images, [[21, 892 * 2, 10 + 114 * 2, 512, 512]]);
            // further along: the cards before the one in focus are off the page; the last one stands alone
            tabs.input({ turn: 6 });
            r = paper();
            tabs.draw(r, 84, 0, 1, 1836, 588, { notice: 'Parked only', pad: null });
            assert.deepStrictEqual(titles(r), ['Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo']);
            ['A GAME', 'Play', 'Start over', 'Disc 1 of 2', 'Parked only', 'No gamepad', '7', 'of 13'].forEach((t) => assert(r.said.indexOf(t) >= 0, t + ' is not said: ' + r.said.join(' | ')));
            tabs.input({ turn: 100 });
            r = paper();
            tabs.draw(r, 84, 0, 1, 1836, 588, {});
            assert.deepStrictEqual(titles(r), ['Lima']);
            // a long name takes as many lines as the card has room for, and is cut after them
            const long = [{ id: 'x', title: 'The Very Long Name Of A Game That Goes On And On Beyond Any Card' }];
            const wide = new Tabs({ games: () => long, current: () => null, settings: kept([]) });
            wide.open('games');
            r = paper();
            wide.draw(r, 0, 0, 1, 1836, 588, {});
            const lines = r.said.filter((t) => /^The |Name|^Of |\.\.\.$/.test(t));
            assert(lines.length === 3 && /\.\.\.$/.test(lines[2]) && lines.every((t) => t.length * 18 <= 212), 'its name is ' + JSON.stringify(lines));
            // no game played yet, no games at all
            cur = null;
            assert.strictEqual(tabs.rows().length, games.length);
            const none = new Tabs({ games: () => [], current: () => null, settings: kept([]), empty: ['Send them from a phone.'] });
            none.open('games');
            assert.strictEqual(none.zone, 'tabs', 'the focus on a page without cards');
            r = paper();
            none.draw(r, 0, 0, 1, 1836, 588, {});
            assert(r.said.indexOf('No games yet') >= 0 && r.said.indexOf('Send them from a phone.') >= 0);
            none.input({ press: true }); none.input({ push: 'S' }); none.input({ step: 1 }); none.input({ turn: 3 });
            assert.deepStrictEqual([none.zone, none.name], ['tabs', 'settings']);
            // an app that knows why there are none says so in its own words
            let why = { title: 'This needs the game loader', lines: ['Install it.'] };
            const told = new Tabs({ games: () => [], current: () => null, settings: kept([]), empty: () => why });
            told.open('games');
            r = paper(); told.draw(r, 0, 0, 1, 1836, 588, {});
            assert(r.said.indexOf('This needs the game loader') >= 0 && r.said.indexOf('Install it.') >= 0 && r.said.indexOf('No games yet') < 0, r.said.join(' | '));
            why = ['Send one.'];
            r = paper(); told.draw(r, 0, 0, 1, 1836, 588, {});
            assert(r.said.indexOf('No games yet') >= 0 && r.said.indexOf('Send one.') >= 0);
        });
        await check('tabs: up from a card\'s first button to the tabs, along them and down into a page; a gamepad\'s LB and RB go round them from anywhere', () => {
            const opened = [], drawn = [];
            const tabs = new Tabs({ games: () => games, current: () => null, settings: kept([{ key: 'a', label: 'A switch', type: 'bool', default: true }]), onTab: (n) => opened.push(n),
                drawAdd: (r, x, y, k, w, h) => drawn.push([x, y, k, w, h]) });
            tabs.open('games');
            tabs.input({ push: 'S' }); tabs.input({ push: 'N' });
            assert.deepStrictEqual([tabs.zone, tabs.at.games, tabs.act], ['page', 0, 0]);
            tabs.input({ push: 'N' });
            assert.strictEqual(tabs.zone, 'tabs');
            tabs.input({ push: 'W' }); tabs.input({ turn: -3 });   // the first tab: no further
            assert.deepStrictEqual([tabs.name, opened], ['games', []]);
            tabs.input({ turn: 1 });
            tabs.input({ press: true }); tabs.input({ push: 'S' }); tabs.input({ step: 1 });   // (the page of a phone's code has nothing to go to)
            assert.deepStrictEqual([tabs.name, tabs.zone], ['add', 'tabs']);
            tabs.draw(paper(), 100, 10, 2, 900, 500, {});
            assert.deepStrictEqual(drawn, [[100, 10 + 76 * 2, 2, 900, 424]], 'the page of a phone\'s code goes under the tabs');
            tabs.input({ push: 'E' }); tabs.input({ push: 'E' });
            tabs.input({ step: 1 });                                // (a touch button goes into the page from the tabs)
            assert.deepStrictEqual([tabs.name, tabs.zone, tabs.at.settings], ['settings', 'page', 0]);
            tabs.input({ tab: 1 });
            assert.deepStrictEqual([tabs.name, tabs.zone], ['games', 'page']);
            tabs.input({ tab: -1 }); tabs.input({ tab: -1 });
            assert.deepStrictEqual([tabs.name, tabs.zone], ['add', 'tabs'], 'nothing to go to on that page: the focus is on the tabs');
            assert.deepStrictEqual(opened, ['add', 'settings', 'games', 'settings', 'add']);
            const rev = tabs.rev;
            tabs.input({ turn: 1 });
            assert(tabs.rev > rev, 'what changed is not told (rev)');
        });
        await check('tabs: the settings by their groups, in two columns; a switch, or one value of several: a press goes on to the next, a push right or left as far as the last or first; hidden ones are no rows', () => {
            const s = kept([{ key: 'parked', label: 'Parked only (pauses while driving)', group: 'Play', type: 'bool', default: true },
                { key: 'turn', label: 'Turn left', group: 'Controls', type: 'choice', default: 'start', options: [['start', 'Start'], ['select', 'Select (the small one)'], ['none', 'Nothing']] },
                { key: 'late', label: 'Named late', group: 'Play', type: 'bool', default: false },
                { key: 'loose', label: 'In no group', type: 'bool', default: false },
                { key: 'secret', label: 'Not shown', type: 'bool', default: false, hidden: true }]);
            const tabs = new Tabs({ games: () => [], current: () => null, settings: s });
            tabs.open('settings');
            assert.deepStrictEqual(tabs.rows().map((q) => q.item.key), ['parked', 'late', 'turn', 'loose'], 'gone through as they are drawn: group by group');
            assert.deepStrictEqual(tabs.help(), { title: 'Parked only', text: 'Pauses while driving' });
            tabs.input({ press: true });
            assert.strictEqual(s.v.parked, false);
            tabs.input({ push: 'W' });
            assert.strictEqual(s.v.parked, false, 'off, pushed left');
            tabs.input({ push: 'E' });
            assert.strictEqual(s.v.parked, true);
            tabs.input({ turn: 1 }); tabs.input({ push: 'S' });
            tabs.input({ push: 'W' });
            assert.strictEqual(s.v.turn, 'start', 'the first value, pushed left');
            tabs.input({ push: 'E' }); tabs.input({ push: 'E' }); tabs.input({ push: 'E' });
            assert.strictEqual(s.v.turn, 'none');
            tabs.input({ press: true });
            assert.strictEqual(s.v.turn, 'start', 'a press goes round');
            tabs.input({ press: true });
            assert.strictEqual(s.v.turn, 'select');
            assert.deepStrictEqual(tabs.help(), { title: 'Turn left', text: 'Select: the small one' });
            const r = paper();
            tabs.draw(r, 0, 0, 1, 1836, 588, {});
            assert(['PLAY', 'CONTROLS', 'MORE', 'Parked only', 'On', 'Off', 'Turn left', 'Select', 'Named late', 'In no group'].every((t) => r.said.indexOf(t) >= 0) && r.said.indexOf('Not shown') < 0, r.said.join(' | '));
            assert(r.said.indexOf('PLAY') < r.said.indexOf('Named late') && r.said.indexOf('Named late') < r.said.indexOf('CONTROLS'), 'a group\'s settings stand together');
            // too many for the page: it moves up as far as the one in focus needs, and no row is drawn half
            const many = kept(Array.from({ length: 40 }, (q, i) => ({ key: 'k' + i, label: 'Setting ' + i, group: 'Group ' + (i >> 2), type: 'bool', default: false })));
            const long = new Tabs({ games: () => [], current: () => null, settings: many });
            long.open('settings');
            const seen = (q) => { const p = paper(); q.draw(p, 0, 0, 1, 1836, 588, {}); return p.said.filter((t) => /^Setting /.test(t)); };
            assert(seen(long).indexOf('Setting 0') >= 0 && seen(long).indexOf('Setting 19') < 0);
            long.input({ turn: 19 });
            assert(seen(long).indexOf('Setting 19') >= 0 && seen(long).indexOf('Setting 0') < 0, seen(long).join(' | '));
            long.input({ turn: 100 });
            assert(seen(long).indexOf('Setting 39') >= 0);
        });
        await check('tabs: the four touch buttons under the page say what they do on it, and beside them what steers it; a setting in focus is told in words', () => {
            const s = kept([{ key: 'sound', label: 'Sound (needs the loader)', group: 'Sound', type: 'bool', default: true }]);
            const tabs = new Tabs({ games: () => games, current: () => games[0], settings: s, actions, about, words: { ok: 'Cross', tabs: 'L1 and R1', noPad: 'BACK: the menu. A game wants a gamepad' }, addHints: ['Covers come with the games'] });
            const bar = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 200, y: 606, w: 180, h: 104, lit: i === 3 }));
            const told = (pad) => { const p = paper(); tabs.draw(paper(), 0, 0, 1, 1836, 588, { pad }); tabs.drawBar(p, bar, { x: 1000, y: 606, w: 900 }); return p.said; };
            tabs.open('games');
            assert.deepStrictEqual(told('Xbox pad'), ['TABS', 'PLAY', 'Turn: next game · Press: continue · Push down: start over', 'Gamepad: D-pad and Cross · L1 and R1 switch tabs']);
            tabs.input({ push: 'S' });
            assert.deepStrictEqual(told(null).slice(2), ['Push up or down: the card\'s buttons · Press: start over', 'BACK: the menu. A game wants a gamepad']);
            assert.strictEqual(new Tabs({ games: () => games, current: () => null, settings: s }).hints().lines[1], 'BACK: the menu', 'an app that says nothing of its own');
            tabs.input({ push: 'N' }); tabs.input({ push: 'N' });
            assert(/another tab/.test(told(null)[2]), 'the focus on the tabs');
            tabs.input({ tab: 1 });
            assert.deepStrictEqual(told(null), ['TABS', 'OK', 'Covers come with the games']);
            tabs.input({ tab: 1 }); tabs.input({ step: 1 });
            assert.deepStrictEqual(told(null), ['TABS', 'OK', 'Sound', 'Needs the loader', 'Push left or right, or press, to change it']);
            // without room for the words there are none, with little they are cut, and without the buttons the words alone
            let p = paper();
            tabs.drawBar(p, bar, null);
            assert.deepStrictEqual(p.said, ['TABS', 'OK']);
            p = paper();
            tabs.drawBar(p, bar, { x: 1500, y: 606, w: 300 });
            assert.deepStrictEqual(p.said.slice(2), ['Sound', 'Needs the loader', 'Push left or right, or p...']);
            p = paper();
            tabs.drawBar(p, [], { x: 40, y: 600, w: 900 });
            assert.deepStrictEqual(p.said, ['Sound', 'Needs the loader', 'Push left or right, or press, to change it']);
        });
    }

    /* ---------- the games' covers: a PNG into pixels (png.js), the pictures on the cards (covers.js), their words (cards.js) ---------- */
    const soon = async (what, fn) => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('never: ' + what); };
    /** bytes that look like nothing, the same at every run */
    const noise = (n, seed) => { const b = Buffer.alloc(n); let v = seed || 1; for (let i = 0; i < n; i++) { v = (Math.imul(v, 1103515245) + 12345) >>> 0; b[i] = v >>> 16; } return b; };
    /**
     * A PNG as a picture program writes one: lines: its rows as they are before packing (the samples, bit for bit);
     * o: { filters: [how each row is packed, 0..4, in turn], palette, clear (tRNS), interlace, says: [w, h] to claim, raw: in place of the rows }
     */
    const pngOf = (w, h, type, depth, lines, o) => {
        o = o || {};
        const bits = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type] * depth, row = Math.ceil(w * bits / 8), step = Math.max(1, bits >> 3), raw = Buffer.alloc((row + 1) * h);
        for (let y = 0; y < h && !o.raw; y++) {
            const kind = o.filters ? o.filters[y % o.filters.length] : 0, at = y * (row + 1);
            raw[at] = kind;
            for (let x = 0; x < row; x++) {
                const a = x >= step ? lines[y][x - step] : 0, c = y ? lines[y - 1][x] : 0, d = y && x >= step ? lines[y - 1][x - step] : 0;
                let sub = 0;
                if (kind === 1) sub = a; else if (kind === 2) sub = c; else if (kind === 3) sub = (a + c) >> 1;
                else if (kind === 4) { const q = a + c - d, qa = Math.abs(q - a), qc = Math.abs(q - c), qd = Math.abs(q - d); sub = qa <= qc && qa <= qd ? a : qc <= qd ? c : d; }
                raw[at + 1 + x] = (lines[y][x] - sub) & 255;
            }
        }
        const chunk = (name, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(name, 4, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(png.crc32(b, 4, 8 + data.length), 8 + data.length); return b; };
        const head = Buffer.alloc(13);
        head.writeUInt32BE(o.says ? o.says[0] : w, 0); head.writeUInt32BE(o.says ? o.says[1] : h, 4);
        head[8] = depth; head[9] = type; head[12] = o.interlace ? 1 : 0;
        const packed = zlib.deflateSync(o.raw || raw), cut = packed.length >> 1, parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head)];
        if (o.palette) parts.push(chunk('PLTE', Buffer.from(o.palette)));
        if (o.clear) parts.push(chunk('tRNS', Buffer.from(o.clear)));
        // (the packed pixels in two pieces, as a writer may, and a note in between that is nobody's business)
        parts.push(chunk('IDAT', packed.slice(0, cut)), chunk('IDAT', packed.slice(cut)), chunk('tEXt', Buffer.from('Comment\0made for a test')), chunk('IEND', Buffer.alloc(0)));
        return Buffer.concat(parts);
    };
    /** a picture of one colour per quarter, as RGBA pixels: something to tell apart from any other by its seed */
    const swatch = (w, h, seed) => {
        const px = Buffer.alloc(w * h * 4), tones = noise(12, seed);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const q = (y * 2 >= h ? 2 : 0) + (x * 2 >= w ? 1 : 0), o = (y * w + x) * 4; px[o] = tones[q * 3]; px[o + 1] = tones[q * 3 + 1]; px[o + 2] = tones[q * 3 + 2]; px[o + 3] = 255; }
        return px;
    };
    await check('png: a picture of each kind is read to the same pixels: RGB and RGBA of 8 and 16 bits, grey, grey with alpha, a palette of 8, 4 and 1 bits with see-through colours; each row packed any of the five ways', async () => {
        const w = 5, h = 6, all = [0, 1, 2, 3, 4];
        const rows = (n, seed, mask) => { const b = noise(n * h, seed); return Array.from({ length: h }, (q, y) => { const line = b.slice(y * n, y * n + n); if (mask !== undefined) for (let i = 0; i < n; i++) line[i] &= mask; return line; }); };
        const each = (lines, fn) => { const px = Buffer.alloc(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from(fn(lines[y], x)).copy(px, (y * w + x) * 4); return px; };
        const palette = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120], clear = [0, 128];
        const ink = (v) => [palette[v * 3], palette[v * 3 + 1], palette[v * 3 + 2], v < clear.length ? clear[v] : 255];
        const kinds = [
            ['RGBA', 6, 8, rows(20, 1), (l, x) => [l[x * 4], l[x * 4 + 1], l[x * 4 + 2], l[x * 4 + 3]]],
            ['RGB', 2, 8, rows(15, 2), (l, x) => [l[x * 3], l[x * 3 + 1], l[x * 3 + 2], 255]],
            ['RGBA of 16 bits', 6, 16, rows(40, 3), (l, x) => [l[x * 8], l[x * 8 + 2], l[x * 8 + 4], l[x * 8 + 6]]],
            ['RGB of 16 bits', 2, 16, rows(30, 4), (l, x) => [l[x * 6], l[x * 6 + 2], l[x * 6 + 4], 255]],
            ['grey', 0, 8, rows(5, 5), (l, x) => [l[x], l[x], l[x], 255]],
            ['grey of 16 bits', 0, 16, rows(10, 6), (l, x) => [l[x * 2], l[x * 2], l[x * 2], 255]],
            ['grey of 2 bits', 0, 2, rows(2, 7), (l, x) => { const v = Math.round(((l[x >> 2] >> (6 - (x & 3) * 2)) & 3) * 85); return [v, v, v, 255]; }],
            ['grey with alpha', 4, 8, rows(10, 8), (l, x) => [l[x * 2], l[x * 2], l[x * 2], l[x * 2 + 1]]],
            ['a palette', 3, 8, rows(5, 9, 3), (l, x) => ink(l[x]), { palette, clear }],
            ['a palette of 4 bits', 3, 4, rows(3, 10, 0x33), (l, x) => ink((l[x >> 1] >> (x & 1 ? 0 : 4)) & 15), { palette, clear }],
            ['a palette of 1 bit', 3, 1, rows(1, 11), (l, x) => ink((l[0] >> (7 - x)) & 1), { palette, clear }],
        ];
        for (const k of kinds) {
            const file = pngOf(w, h, k[1], k[2], k[3], Object.assign({ filters: all }, k[5])), head = png.info(file);
            assert.deepStrictEqual([head.w, head.h, head.type, head.depth], [w, h, k[1], k[2]], k[0]);
            const pic = await png.decode(file, { w: 16, h: 16, bytes: 4096 });
            assert(pic.w === w && pic.h === h && pic.px.equals(each(k[3], k[4])), k[0] + ' came out as other pixels');
        }
        // and the app's own: what it writes, it reads; the loader takes it for a cover, any reader for a PNG
        const px = swatch(40, 28, 77), mine = png.encode(40, 28, px);
        assert((await png.decode(mine)).px.equals(px));
        assert.strictEqual(loader.covers.refuse(mine), null);
        assert.strictEqual(mine.readUInt32BE(mine.length - 4), 0xae426082, 'the checksum of its last part, which is the same in every PNG');
        assert(mine.length < px.length / 8, 'a picture of four colours is ' + mine.length + ' bytes');
    });
    await check('png: one that is no PNG, is interlaced, bigger than asked for, cut short, lies about its size or unpacks to more than it says (64 MB of a few kilobytes) is refused, with the reason', async () => {
        const w = 4, h = 4, lines = Array.from({ length: h }, (q, y) => noise(w * 4, 20 + y)), fine = pngOf(w, h, 6, 8, lines);
        const why = (file, max) => png.decode(file, max).then(() => 'read', (e) => (e.png ? e.message : 'not the picture\'s fault: ' + e.message));
        assert.strictEqual(await why(fine), 'read');
        assert.strictEqual(await why(Buffer.from('GIF89a' + 'x'.repeat(60))), 'not a PNG picture');
        assert.strictEqual(await why(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), noise(200, 3)])), 'not a PNG picture');
        assert.strictEqual(await why(null), 'not a PNG picture');
        assert(/interlaced/.test(await why(pngOf(w, h, 6, 8, lines, { interlace: true }))));
        assert.strictEqual(await why(fine, { w: 3, h: 16 }), 'a picture of 4 x 4 pixels: too big');
        assert.strictEqual(await why(fine, { bytes: fine.length - 1 }), 'a picture file too big');
        assert.strictEqual(await why(fine.slice(0, fine.length - 60)), 'a damaged picture', 'cut short in its pixels');
        assert.strictEqual(await why(fine.slice(0, fine.length - 12)), 'read', 'cut short after them: nothing is missing');
        assert.strictEqual(await why(pngOf(w, h, 6, 8, lines, { says: [4, 5] })), 'a damaged picture', 'fewer rows than it says');
        assert.strictEqual(await why(pngOf(w, h, 6, 8, lines, { says: [4, 3] })), 'a damaged picture (more in it than it says)');
        assert.strictEqual(await why(pngOf(w, h, 6, 8, lines, { raw: Buffer.concat([Buffer.from([9]), noise(w * 4 * h + h - 1, 5)]) })), 'a damaged picture', 'a row packed in no way there is');
        assert.strictEqual(await why(pngOf(w, h, 3, 8, lines.map((l) => l.slice(0, w)))), 'a damaged picture (no palette)');
        assert.strictEqual(await why(pngOf(w, h, 3, 8, lines.map((l) => l.slice(0, w)), { palette: [1, 2, 3, 4, 5, 6] })), 'a damaged picture', 'a colour its palette does not have');
        // the header says 16 x 16; what is packed in it is 64 MB of nothing: given up on at once, without unpacking the rest
        const bomb = pngOf(16, 16, 6, 8, [], { raw: Buffer.alloc(64 << 20) });
        assert(bomb.length < 100000, 'the bomb is ' + bomb.length + ' bytes');
        const before = Date.now();
        assert.strictEqual(await why(bomb, { w: 256, h: 256 }), 'a damaged picture (more in it than it says)');
        assert(Date.now() - before < 3000, 'it took ' + (Date.now() - before) + ' ms');
        assert.strictEqual(loader.covers.refuse(bomb), null, 'the loader, which does not unpack, takes it; the app, which does, refuses it (above)');
    });
    await check('covers: a picture is made small by the mean of what each new pixel covers, never bigger; a card shows it in the middle of a square of its own colour, darkened', () => {
        const pic = { w: 4, h: 2, px: Buffer.from([10, 20, 30, 255, 30, 40, 50, 255, 100, 0, 0, 255, 200, 0, 0, 0,
            20, 30, 40, 255, 40, 50, 60, 255, 0, 0, 0, 0, 0, 0, 0, 0]) };
        const small = fit(pic, 2);
        // (a see-through pixel has no say in the colour: the right half is the one red pixel, a quarter there)
        assert.deepStrictEqual([small.w, small.h, Array.from(small.px)], [2, 1, [25, 35, 45, 255, 100, 0, 0, 64]]);
        assert.strictEqual(fit(pic, 4), pic, 'one that fits is left as it is');
        assert.deepStrictEqual([fit({ w: 1000, h: 10, px: Buffer.alloc(40000) }, 256).w, fit({ w: 1000, h: 10, px: Buffer.alloc(40000) }, 256).h], [256, 3]);
        const sq = well(small, 4), at = (x, y) => Array.from(sq.slice((y * 4 + x) * 4, (y * 4 + x) * 4 + 4));
        // its ground: (25 * 255 + 100 * 64) / 319 = 40 of red and so on, a third as bright
        const ground = [Math.round((25 * 255 + 100 * 64) / 319 * 0.34), Math.round(35 * 255 / 319 * 0.34), Math.round(45 * 255 / 319 * 0.34)];
        assert.strictEqual(sq.length, 64);
        assert.deepStrictEqual(at(0, 0), ground.concat(255));
        assert.deepStrictEqual(at(1, 1), [25, 35, 45, 255], 'the picture, in the middle');
        assert.deepStrictEqual(at(2, 1), [0, 1, 2].map((c) => Math.round(([100, 0, 0][c] * 64 + ground[c] * 191) / 255)).concat(255), 'what is half see-through lets the ground through');
        assert.deepStrictEqual(at(3, 3), ground.concat(255));
        for (let i = 3; i < 64; i += 4) assert.strictEqual(sq[i], 255, 'the renderer takes no see-through picture');
        assert.deepStrictEqual(Array.from(well({ w: 1, h: 1, px: Buffer.from([9, 9, 9, 0]) }, 1)), [18, 21, 26, 255], 'see-through all over: the cards\' own dark');
    });
    const coverDir = path.join(tmp, 'covers');
    await check('covers: a game\'s cover is read between frames and handed to the renderer as a square of 256; the page being drawn first, in the order it asks; a broken one is tried once', async () => {
        fs.mkdirSync(coverDir);
        const names = Array.from({ length: SLOTS + 2 }, (q, i) => 'Game ' + i);
        names.forEach((n, i) => fs.writeFileSync(path.join(coverDir, n + '.png'), png.encode(64, 48, swatch(64, 48, 100 + i))));
        fs.writeFileSync(path.join(coverDir, 'Broken.png'), png.encode(64, 48, swatch(64, 48, 1)).slice(0, 90));
        fs.writeFileSync(path.join(coverDir, 'Huge.png'), pngOf(300, 2, 6, 8, [noise(1200, 1), noise(1200, 2)]));
        const game = (n) => ({ id: n.replace(/ /g, '_'), title: n, cover: path.join(coverDir, n + '.png') });
        const g = names.map(game), set = [], warned = [];
        let changed = 0;
        const covers = new Covers({ dir: coverDir, setImage: (id, w, h, px) => set.push({ id, w, h, px: Buffer.from(px) }), log: { warn: (m) => warned.push(m) }, onChange: () => changed++ });
        assert.strictEqual(covers.id({ id: 'none', title: 'None' }), 0, 'a game without a cover');
        assert.strictEqual(covers.id(null), 0);
        covers.frame();
        assert.deepStrictEqual([covers.id(g[0]), covers.id(g[1]), covers.id(g[2])], [0, 0, 0], 'not there yet: the card shows its tile');
        await soon('the three', () => set.length === 3);
        assert.deepStrictEqual(set.map((q) => [q.id, q.w, q.h, q.px.length]), [0, 1, 2].map((i) => [FIRST + i, SIDE, SIDE, SIDE * SIDE * 4]));
        assert.deepStrictEqual([covers.id(g[0]), covers.id(g[1]), covers.id(g[2]), changed, covers.rev], [FIRST, FIRST + 1, FIRST + 2, 3, 3]);
        // the picture in the middle (64 x 48 in 256 x 256: from 96, 104), its own colours, on its darkened ground
        const px = swatch(64, 48, 100), o = (104 * SIDE + 96) * 4, edge = set[0].px.slice(0, 4);
        assert(set[0].px.slice(o, o + 4).equals(px.slice(0, 4)) && !edge.equals(px.slice(0, 4)) && edge[3] === 255);
        // a page asks for two; before the first is read the page moves on and asks for another: that one is next
        covers.frame();
        covers.id(g[3]); covers.id(g[4]);
        covers.frame();
        covers.id(g[5]);
        await soon('the next three', () => set.length === 6);
        assert.deepStrictEqual(set.slice(3).map((q) => q.id), [FIRST + 3, FIRST + 5, FIRST + 4]);
        // no more are held than the renderer is asked to keep: the one not asked for longest makes room
        covers.frame();
        for (let i = 6; i < SLOTS; i++) covers.id(g[i]);
        await soon('all the slots', () => set.length === SLOTS);
        for (let i = 1; i < SLOTS; i++) assert(covers.id(g[i]) > 0);          // (all but the first were on a page since)
        assert.strictEqual(covers.id(g[SLOTS]), 0);
        await soon('one more', () => set.length === SLOTS + 1);
        assert.deepStrictEqual([set[SLOTS].id, covers.id(g[SLOTS]), covers.id(g[1])], [FIRST, FIRST, FIRST + 1], 'it has the place of the first');
        assert.strictEqual(covers.id(g[0]), 0, 'and the first is read anew when it is asked for');
        await soon('the first again', () => set.length === SLOTS + 2);
        assert.deepStrictEqual([set[SLOTS + 1].id, covers.id(g[0])], [FIRST + 2, FIRST + 2]);
        assert(set.every((q) => q.id >= FIRST && q.id < FIRST + SLOTS));
        // what cannot be read, or is no cover by its size: its card keeps the tile, and it is not read at every frame
        const broken = game('Broken'), huge = game('Huge');
        for (let i = 0; i < 5; i++) { assert.strictEqual(covers.id(broken) + covers.id(huge), 0); await new Promise((r) => setTimeout(r, 20)); }
        await soon('the warnings', () => warned.length === 2);
        assert(/Broken\.png: a damaged picture/.test(warned.join(' | ')) && /Huge\.png: a picture of 300 x 2 pixels: too big/.test(warned.join(' | ')), warned.join(' | '));
        assert.strictEqual(set.length, SLOTS + 2);
        // games came from a phone: every cover may be another file now
        const rev = covers.rev;
        fs.writeFileSync(path.join(coverDir, 'Broken.png'), png.encode(8, 8, swatch(8, 8, 5)));
        covers.reset();
        assert(covers.rev > rev);
        assert.deepStrictEqual([covers.id(g[1]), covers.id(broken)], [0, 0]);
        await soon('read anew', () => set.length === SLOTS + 4);
        assert(covers.id(g[1]) > 0 && covers.id(broken) > 0 && covers.id(broken) !== covers.id(g[1]));
    });
    await check('covers: an app whose covers are not its own files says where their bytes come from; a picture too big for a card is made small each time, and nothing is kept', async () => {
        const asked = [], set = [], kept = path.join(tmp, 'covers-none');
        const bytes = { 'cover:a': png.encode(64, 48, swatch(64, 48, 41)), 'art:b': png.encode(512, 384, swatch(512, 384, 42)), 'cover:c': png.encode(512, 384, swatch(512, 384, 43)) };
        const covers = new Covers({ dir: kept, setImage: (id, w, h, px) => set.push(Buffer.from(px)), log: { warn() {} },
            read: (what, max, game) => { asked.push([what, max, game.id]); return bytes[what] ? Promise.resolve(bytes[what]) : Promise.reject(new Error('not there')); } });
        const a = { id: 'a', cover: 'cover:a' }, b = { id: 'b', art: 'art:b' }, c = { id: 'c', cover: 'cover:c' }, d = { id: 'd', cover: 'cover:d' };
        covers.frame();
        [a, b, c, d].forEach((g) => covers.id(g));
        await soon('the two that can be shown', () => set.length === 2 && asked.length === 4);
        assert.deepStrictEqual(asked.map((q) => q[0] + ' ' + q[2] + ' ' + (q[1] >> 10)), ['cover:a a 320', 'art:b b 2048', 'cover:c c 320', 'cover:d d 320']);
        assert(covers.id(a) > 0 && covers.id(b) > 0 && covers.id(c) === 0 && covers.id(d) === 0, 'a cover bigger than a card is no cover; one that is not there neither');
        assert(set[1].equals(well(fit({ w: 512, h: 384, px: swatch(512, 384, 42) }, SIDE), SIDE)));
        assert(!fs.existsSync(kept), 'a covers folder was made');
    });
    await check('cards: a card says what is kept of its game and where the game is; it carries on with a game that has a place to carry on from; a game of several discs in the emulator has a button for the next', () => {
        let resume = true, live = null, disc = null;
        const card = cards({ resume: () => resume, live: (g) => g === live, disc: (g) => (g === live ? disc : null) });
        const own = { id: 'own/Pad_Test.elf', where: 'own', discs: 1, size: 20000, state: false, card: false };
        const car = { id: 'car/Long Quest', where: 'car', discs: 3, size: 1900 << 20, state: true, card: true };
        const usb = { id: 'usb/STICK/ps2/Stick Game.chd', where: 'usb', discs: 1, size: 420 << 20, state: false, card: true };
        const dot = '·';
        assert.deepStrictEqual(card.about(own, false), { tag: 'Not played yet', lines: ['Not played yet', 'Comes with the loader'], note: 'Comes with the loader' });
        assert.deepStrictEqual(card.about(car, true), { tag: 'Played last', lines: ['Saved game ' + dot + ' memory card', 'On the car ' + dot + ' 3 discs ' + dot + ' 1.9 GB'], note: 'Saved game ' + dot + ' memory card' });
        assert.strictEqual(card.about(car, false).tag, 'Saved game');
        assert.strictEqual(card.about(Object.assign({}, car, { state: false, card: false }), false).note, '3 discs ' + dot + ' 1.9 GB');
        assert.deepStrictEqual(card.about(usb, false), { tag: 'Memory card', lines: ['Memory card', 'USB stick ' + dot + ' 420 MB'], note: 'USB stick ' + dot + ' 420 MB' });
        assert.strictEqual(card.about(Object.assign({}, usb, { state: true }), false).note, 'USB stick ' + dot + ' saved game');
        const labels = (g) => card.actions(g).map((a) => a.id + ':' + a.label + (a.stay ? ' (stays)' : '') + (a.icon ? ' ' + a.icon : ''));
        assert.deepStrictEqual([labels(own), labels(car), labels(usb)], [['play:Play'], ['play:Continue', 'fresh:Start over'], ['play:Play']]);
        resume = false;
        assert.deepStrictEqual(labels(car), ['play:Play'], 'the setting "carry on" is off: every game starts from its beginning');
        live = car; disc = { disc: 1, discs: 3 };
        assert.deepStrictEqual(labels(car), ['play:Continue', 'fresh:Start over', 'disc:Disc 2 of 3 (stays) disc'], 'the game the emulator holds is carried on with, and its disc can be changed');
        assert.deepStrictEqual(labels(usb), ['play:Play']);
        assert.deepStrictEqual([require(path.join(ROOT, 'app/cards')).size(300), require(path.join(ROOT, 'app/cards')).size(700 << 20), require(path.join(ROOT, 'app/cards')).size(3 * 1073741824)], ['1 MB', '700 MB', '3.0 GB']);
    });
    await check('add games: the page says what to scan and what came in, a game with its cover or without; or why there is nothing to scan', () => {
        assert.deepStrictEqual(addpage.told({ name: 'A.chd', cover: true }), ['A.chd', 'Added, with its cover', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.chd', replaced: true }), ['A.chd', 'Replaced', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.chd', cover: false }), ['A.chd', 'Added. No cover found by its name: pick a picture on the phone', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.chd', coverOnly: true, cover: true }), ['A.chd', 'Its cover is here', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.chd', removed: true, cover: true }), ['A.chd', 'Removed', false]);
        assert.deepStrictEqual(addpage.told({ name: 'notes.txt', refused: 'not a game' }), ['notes.txt', 'Not taken: not a game', true]);
        assert.deepStrictEqual(addpage.told({ name: 'scph39001.bin', bios: true }), ['scph39001.bin', 'A console BIOS, added', false]);
        const words = { files: '.chd files', loader: 'PS2 game loader', folder: 'ps2' };
        const page = { url: 'http://192.168.0.1:8496/0123456789abcdef0123/', nets: [{ kind: 'car' }], saved: [{ name: 'Old.chd' }, { name: 'One.chd', cover: true }, { name: 'Two.chd', cover: false }, { name: 'notes.txt', refused: 'not a CHD file' }] };
        const said = (o) => { const p = paper(); p.squares = 0; p.fillRect = () => { p.squares++; return p; }; addpage.draw(p, 84, 76, 1, 1836, 512, Object.assign({ words }, o)); return p; };
        let p = said({ state: { step: 'open', page } });
        ['Scan with your phone', 'The phone on the car\'s Wi-Fi (wireless CarPlay, or its hotspot)', 'Scan the code with the camera and pick your games: .chd files', page.url,
            'One.chd', 'Added, with its cover', 'Two.chd', 'notes.txt', 'Not taken: not a CHD file'].forEach((t) => assert(p.said.indexOf(t) >= 0, t + ' is not said: ' + p.said.join(' | ')));
        assert(p.said.indexOf('Old.chd') < 0 && p.squares > 100, 'the last three, and a code of ' + p.squares + ' runs');
        p = said({ state: { step: 'open', page: Object.assign({}, page, { nets: [{ kind: 'joined' }, { kind: 'car' }], saved: [] }) }, joined: true });
        assert(p.said.some((t) => /same Wi-Fi as the car/.test(t)) && p.said.some((t) => /wireless CarPlay is on the car's own Wi-Fi/.test(t)), p.said.join(' | '));
        const first = (o) => said(o).said[0];
        assert.deepStrictEqual([first({ wait: true, state: { step: 'open', page } }), first({ state: { step: 'open', page: {} } }), first({ state: { step: 'open', page: {} }, joined: true }),
            first({ state: { step: 'missing' } }), first({ state: { step: 'refused' } }), first({ state: { step: 'failed', error: 'no' } }), first({ state: { step: 'asking' } })],
        ['Parked only', 'The car\'s Wi-Fi is off', 'No Wi-Fi to send over', 'This needs the PS2 game loader', 'Restart the head unit once', 'The page did not open', 'Opening the page...']);
        // a game that takes minutes to arrive says how far it is; an app may have steps and lines of its own
        const own = { loader: 'PS2 game loader', steps: ['Pick a game', 'Keep the page open'], idle: ['Room for 3 GB more'], missing: ['It keeps the games.'], size: (n) => (n >> 20) + ' megs' };
        p = said({ words: own, state: { step: 'open', page: Object.assign({}, page, { receiving: { name: 'Big Disc.chd', got: 100 << 20, size: 400 << 20 } }) } });
        assert(['Pick a game', 'Keep the page open', 'Receiving Big Disc.chd: 100 megs of 400 megs', 'Two.chd', 'notes.txt'].every((t) => p.said.indexOf(t) >= 0) && p.said.indexOf('One.chd') < 0 && !p.said.some((t) => /Covers come along/.test(t)), p.said.join(' | '));
        p = said({ words: own, state: { step: 'open', page: Object.assign({}, page, { saved: [] }) } });
        assert(p.said.indexOf('Room for 3 GB more') >= 0, p.said.join(' | '));
        p = said({ words: own, state: { step: 'missing' } });
        assert(p.said.indexOf('This needs the PS2 game loader') >= 0 && p.said.indexOf('It keeps the games.') >= 0 && !p.said.some((t) => /USB stick/.test(t)), p.said.join(' | '));
        assert(said({ state: { step: 'missing' } }).said.some((t) => /put your \.chd files in a folder "ps2" on a USB stick/.test(t)));
    });

    /* ---------- the code a phone scans ---------- */
    await check('phone: a QR code is, module for module, what a reference encoder makes of the same text', () => {
        // (from python-qrcode: byte mode, level L, the mask named; rows from the top, 8 modules a byte)
        const known = [
            ['A', 1, 0, 'fe5bfc13906eb6bb74a5dba2aec10507faafe01b00eff6258411979a22b1844368aa804aabfaddf05fb8bad76dd311aeb22305046feeab80'],
            ['http://172.16.222.97:8493/0123456789abcdef0123', 3, 6, 'fe9e4bfc1334d06e8becbb741ae5dba521aec1167107faaaafe016c100da726a0dea5ce5bacde82828f6b3143d9360f063b56d8d7f61bb1a6125ca6db505c1ceafbfe55fc38bf945cf6036ff006dc463f8f5eb10410910ba933f85d6e88b6e895c270517665fed7aec00'],
        ];
        known.forEach((k) => {
            const q = qr(k[0], { mask: k[2] });
            assert(q.version === k[1] && q.size === 17 + 4 * k[1] && q.modules.length === q.size * q.size, 'version ' + q.version + ' for ' + k[0].slice(0, 20));
            const bytes = Buffer.alloc(Math.ceil(q.modules.length / 8));
            q.modules.forEach((d, i) => { if (d) bytes[i >> 3] |= 0x80 >> (i & 7); });
            assert.strictEqual(bytes.toString('hex'), k[3], 'the code of ' + k[0].slice(0, 30));
        });
        assert.strictEqual(qr('http://172.16.222.97:' + loader.service.PORT + '/0123456789abcdef0123/').version, 3, 'the page\'s address is a small code');
    });

    /* ---------- the loader's games ---------- */
    const lib = path.join(tmp, 'library'), media = path.join(tmp, 'media'), where = { library: lib, media, builtIn: BUILT_IN };
    const G = loader.games;
    await check('games: a name is made safe; a file is taken by what it begins with, and a .bin only with its sheet', () => {
        assert.strictEqual(G.safeFile('../../Final Fantasy X (Disc 1).ISO'), 'Final Fantasy X (Disc 1).iso');
        assert.strictEqual(G.safeFile('C:\\games\\Wipeout <Fusion>.cue'), 'Wipeout _Fusion_.cue');
        assert.deepStrictEqual([G.safeFile('notes.txt'), G.safeFile('game.zip'), G.safeFile('...'), G.safeFile('.cue'), G.safeFile('game.pbp'), G.safeFile('game.exe')], [null, null, null, null, null, null]);
        assert.deepStrictEqual([G.safeGame('Okami (USA).zip'), G.safeGame('Gran Turismo 4.iso'), G.safeGame('../x/My Game'), G.safeGame('???')], ['Okami (USA)', 'Gran Turismo 4', 'My Game', null]);
        const no = (name, head, sheet) => G.refuse(name, head, sheet);
        assert.strictEqual(no('a.cue', Buffer.from(CUE('a.bin'))), null);
        assert(/not a cue sheet/.test(no('a.cue', Buffer.from('hello'))));
        assert.deepStrictEqual([no('a.chd', CHD), no('a.cso', Buffer.from('CISO\u0000\u0000\u0000\u0000')), no('a.zso', Buffer.from('ZISO\u0000\u0000\u0000\u0000')), no('a.elf', ELF), no('a.m3u', Buffer.from('a.chd\n'))], [null, null, null, null, null]);
        assert(/not a CHD/.test(no('a.chd', RAW)) && /not a CSO/.test(no('a.cso', CHD)) && /not a file of a PlayStation 2 game/.test(no('setup.exe', Buffer.from('MZ\u0090\u0000'))));
        const pc = Buffer.from(ELF); pc[4] = 2; pc[18] = 62;
        assert(/not a PlayStation 2 program/.test(no('a.elf', pc)), 'a program for a PC is none for a PlayStation 2');
        assert.strictEqual(no('track.bin', Buffer.alloc(4096, 9), true), null, 'a track of a disc with a sheet');
        assert(/needs its \.cue sheet/.test(no('track.bin', RAW, false)));
        assert.strictEqual(no('disc.iso', ISO('BOOT2 = cdrom0:\\SLUS_200.62;1').slice(0, 0x8800), false), null);
        assert(/not a disc image/.test(no('disc.iso', Buffer.alloc(0x8800, 3), false)));
        assert(/not a file of a PlayStation 2 game/.test(no('a.txt', RAW)));
        // a BIOS: four megabytes, and its contents say so
        assert.deepStrictEqual([G.isBios('scph39001.bin', 4194304), G.isBios('SCPH-70012.BIN', 4194304), G.isBios('scph39001.bin', 4194305), G.isBios('scph1001.bin', 524288), G.isBios('game.cue', 4194304)], [true, true, false, false, false]);
        assert.deepStrictEqual([G.biosIn(BIOS), G.biosIn(Buffer.alloc(4194304, 0x5a)), G.biosIn(ISO('BOOT2 = cdrom0:\\SLUS_200.62;1'))], [true, false, false]);
        assert(G.natural('Disc 2', 'Disc 10') < 0 && G.natural('disc 10', 'Disc 2') > 0 && G.natural('a', 'a') === 0);
    });
    await check('games: a disc says what it is: a PlayStation 2 disc by the BOOT2 line of its SYSTEM.CNF, with its id; a PlayStation disc is told apart', () => {
        const at = (name, data) => put(path.join(tmp, 'discs', name), data);
        assert.deepStrictEqual(G.discInfo(at('ps2.iso', ISO('BOOT2 = cdrom0:\\SLUS_200.62;1'))), { kind: 'ps2', id: 'SLUS-20062' });
        assert.deepStrictEqual(G.discInfo(at('ps2-pal.iso', ISO('BOOT2=cdrom0:\\SLES_503.30;1'))), { kind: 'ps2', id: 'SLES-50330' });
        assert.deepStrictEqual(G.discInfo(at('ps1.iso', ISO('BOOT = cdrom:\\SCUS_944.26;1'))), { kind: 'ps1', id: 'SCUS-94426' });
        // a disc read raw (a sheet's .bin): 2352 bytes a sector, the data 24 bytes in
        const plain = ISO('BOOT2 = cdrom0:\\SLPS_250.50;1'), raw = Buffer.alloc(20 * 2352);
        for (let i = 0; i < 20; i++) plain.copy(raw, i * 2352 + 24, i * 2048, (i + 1) * 2048);
        assert.deepStrictEqual(G.discInfo(at('raw.bin', raw)), { kind: 'ps2', id: 'SLPS-25050' });
        assert.deepStrictEqual([G.discInfo(at('packed.chd', CHD)), G.discInfo(at('noise.iso', Buffer.alloc(50000, 7))), G.discInfo(path.join(tmp, 'discs', 'none.iso'))],
            [{ kind: null, id: '' }, { kind: null, id: '' }, { kind: null, id: '' }], 'what cannot be read is not a no');
        assert.strictEqual(G.cueBin(at('a.cue', CUE('a (Track 1).bin'))), 'a (Track 1).bin');
    });
    await check('games: the loader\'s own folder, a USB stick\'s folder "ps2" and the test program that came with it, each game with its discs and its disc\'s id', () => {
        put(path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.cue'), CUE('Alpha Quest.bin'));
        put(path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.bin'), RAW);
        ['Two Discs (Disc 10).chd', 'Two Discs (Disc 2).chd', 'Two Discs (Disc 1).chd'].forEach((n) => put(path.join(lib, 'games', 'Two Discs', n), CHD));
        put(path.join(lib, 'games', 'Listed', 'Listed.m3u'), '# the discs\nb.chd\na.chd\n');
        ['a.chd', 'b.chd'].forEach((n) => put(path.join(lib, 'games', 'Listed', n), CHD));
        mkdirs(path.join(lib, 'games', 'Empty'));
        put(path.join(lib, 'games', 'Only notes', 'readme.txt'), 'nothing to play');
        put(path.join(media, 'STICK', 'PS2', 'Loose_Game.chd'), CHD);
        put(path.join(media, 'STICK', 'PS2', 'Big Game.iso'), ISO('BOOT2 = cdrom0:\\SLUS_200.62;1'));
        put(path.join(media, 'STICK', 'PS2', 'Old Game.iso'), ISO('BOOT = cdrom:\\SCUS_944.26;1'));
        put(path.join(media, 'STICK', 'PS2', 'Sheet Game.cue'), CUE('Sheet Game.bin'));
        put(path.join(media, 'STICK', 'PS2', 'Sheet Game.bin'), RAW);
        put(path.join(media, 'STICK', 'PS2', 'Folder Game', 'fg.cue'), CUE('fg (Track 1).bin'));
        put(path.join(media, 'STICK', 'PS2', 'Folder Game', 'fg (Track 1).bin'), RAW);
        put(path.join(media, 'STICK', 'PS2', 'Folder Game', 'fg (Track 2).bin'), Buffer.alloc(3000, 5));
        put(path.join(media, 'STICK', 'PS2', 'Lone.bin'), RAW);
        put(path.join(media, 'STICK', 'music', 'Not here.chd'), CHD);
        put(path.join(media, 'OTHER', 'photos', 'x.chd'), CHD);
        const list = G.list(where);
        assert.deepStrictEqual(list.map((g) => [g.id, g.name, g.where, g.discs, g.disc]), [
            ['car/Alpha Quest', 'Alpha Quest', 'car', 1, ''], ['car/Listed', 'Listed', 'car', 2, ''], ['car/Two Discs', 'Two Discs', 'car', 3, ''],
            ['usb/STICK/PS2/Big Game.iso', 'Big Game', 'usb', 1, 'SLUS-20062'], ['usb/STICK/PS2/Folder Game/', 'Folder Game', 'usb', 1, ''], ['usb/STICK/PS2/Loose_Game.chd', 'Loose Game', 'usb', 1, ''],
            ['usb/STICK/PS2/Old Game.iso', 'Old Game', 'usb', 1, 'SCUS-94426'], ['usb/STICK/PS2/Sheet Game.cue', 'Sheet Game', 'usb', 1, ''],
            ['own/Pad_Test.elf', 'Pad Test', 'own', 1, '']]);
        const by = (id) => list.filter((g) => g.id === id)[0];
        assert(/PlayStation disc.*PS1 app/.test(by('usb/STICK/PS2/Old Game.iso').refused) && !by('usb/STICK/PS2/Big Game.iso').refused, 'a PlayStation disc is listed with why it will not start');
        assert.strictEqual(by('car/Alpha Quest').size, CUE('Alpha Quest.bin').length + RAW.length);
        assert.strictEqual(by('usb/STICK/PS2/Sheet Game.cue').size, RAW.length, 'a sheet\'s size is its disc\'s');
        assert.deepStrictEqual([by('usb/STICK/PS2/Folder Game/').stick, by('usb/STICK/PS2/Folder Game/').size], ['STICK', CUE('fg (Track 1).bin').length + RAW.length + 3000]);
        assert.deepStrictEqual(G.list({ library: lib, media: path.join(tmp, 'no-media'), builtIn: null }).map((g) => g.where), ['car', 'car', 'car'], 'no stick, and nothing that came with the loader');
    });
    await check('games: a game is started from its sheet, its one file or a list of its discs in order, written when it brought none; its memory card is kept by its name, packed', () => {
        let r = G.resolve(where, 'car/Alpha Quest');
        assert.deepStrictEqual([r.start, r.card, r.content, r.state, r.last, r.system], [path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.cue'), path.join(lib, 'saves', 'Alpha Quest.ps2.gz'), 'Alpha Quest',
            path.join(lib, 'saves', 'last.state.gz'), false, path.join(lib, 'system')]);
        r = G.resolve(where, 'car/Two Discs');
        assert.deepStrictEqual([r.start, r.content], [path.join(lib, 'lists', 'Two Discs.m3u'), 'Two Discs']);
        assert.deepStrictEqual(lines(r.start), [1, 2, 10].map((n) => path.join(lib, 'games', 'Two Discs', 'Two Discs (Disc ' + n + ').chd')), 'disc 2 before disc 10');
        assert.strictEqual(G.resolve(where, 'car/Listed').start, path.join(lib, 'games', 'Listed', 'Listed.m3u'), 'the game\'s own list');
        r = G.resolve(where, 'usb/STICK/PS2/Loose_Game.chd');
        assert.deepStrictEqual([r.start, r.card, r.content], [path.join(media, 'STICK', 'PS2', 'Loose_Game.chd'), path.join(lib, 'saves', 'Loose Game.ps2.gz'), 'Loose_Game'], 'a stick is only read: its game\'s card is in the car');
        assert.strictEqual(G.resolve(where, 'own/Pad_Test.elf').start, path.join(BUILT_IN, 'Pad_Test.elf'));
        ['car/No Such Game', '../../etc/passwd', 'car/../Alpha Quest', ''].forEach((id) => assert.throws(() => G.resolve(where, id), (e) => e.refused === true, 'the id ' + id));
        // what is kept: a card a game, and where one game was left - the one played last
        const game = G.list(where)[0], other = G.list(where)[2];
        assert.deepStrictEqual(G.saves(lib, game), { card: 0, state: 0 });
        put(path.join(lib, 'saves', 'Alpha Quest.ps2.gz'), Buffer.alloc(900));
        put(path.join(lib, 'saves', 'last.state.gz'), 'here');
        put(path.join(lib, 'saves', 'last.json'), JSON.stringify({ game: 'Alpha Quest' }));
        assert.deepStrictEqual([G.saves(lib, game), G.saves(lib, other), G.lastOf(lib), G.resolve(where, 'car/Alpha Quest').last, G.resolve(where, 'car/Two Discs').last], [{ card: 900, state: 4 }, { card: 0, state: 0 }, 'Alpha Quest', true, false]);
        assert.deepStrictEqual([G.forget(where, 'car/Two Discs'), G.saves(lib, game).state], [false, 4], 'another game\'s place is not this one\'s to forget');
        assert.deepStrictEqual([G.forget(where, 'car/Alpha Quest'), G.forget(where, 'car/Alpha Quest'), G.saves(lib, game)], [true, false, { card: 900, state: 0 }], 'forgetting where a game was left keeps its memory card');
    });
    await check('games: a game taken out goes with its place and its list, not with its memory card; a BIOS is four megabytes that say they are one, taken from a stick\'s ps2/bios once; half files are swept away', () => {
        put(path.join(lib, 'saves', 'last.state.gz'), 'here');
        put(path.join(lib, 'saves', 'last.json'), JSON.stringify({ game: 'Two Discs' }));
        put(path.join(lib, 'saves', 'Two Discs.ps2.gz'), Buffer.alloc(900));
        assert.deepStrictEqual(G.carGames(lib).map((g) => g.name + ' ' + g.files), ['Alpha Quest 2', 'Empty 0', 'Listed 3', 'Only notes 1', 'Two Discs 3']);
        assert.deepStrictEqual([G.removeGame(lib, 'two discs'), G.removeGame(lib, 'Two Discs'), G.removeGame(lib, '../saves')], [true, false, false]);
        assert.deepStrictEqual([fs.existsSync(path.join(lib, 'games', 'Two Discs')), fs.existsSync(path.join(lib, 'saves', 'last.state.gz')), fs.existsSync(path.join(lib, 'saves', 'last.json')), fs.existsSync(path.join(lib, 'lists', 'Two Discs.m3u')),
            fs.existsSync(path.join(lib, 'saves', 'Two Discs.ps2.gz'))], [false, false, false, false, true]);
        // the BIOS: where the emulator looks for it
        assert.strictEqual(G.biosDir(lib), path.join(lib, 'system', 'pcsx2', 'bios'));
        put(path.join(G.biosDir(lib), 'scph39001.bin'), BIOS);
        put(path.join(G.biosDir(lib), 'notes.bin'), Buffer.alloc(100));
        put(path.join(G.biosDir(lib), 'four-megabytes.bin'), Buffer.alloc(G.BIOS_SIZE, 1));
        assert.deepStrictEqual(G.biosList(lib).map((f) => f.name), ['scph39001.bin']);
        ['scph39001.bin', 'notes.bin', 'four-megabytes.bin'].forEach((n) => fs.unlinkSync(path.join(G.biosDir(lib), n)));
        // ...and from a stick: ps2/bios on it, once
        assert.deepStrictEqual(G.takeBios(where), [], 'no BIOS on the stick yet');
        put(path.join(media, 'STICK', 'PS2', 'BIOS', 'four-megabytes.bin'), Buffer.alloc(G.BIOS_SIZE, 1));
        put(path.join(media, 'STICK', 'PS2', 'BIOS', 'SCPH-39001.BIN'), BIOS);
        assert.deepStrictEqual([G.takeBios(where), G.biosList(lib).map((f) => f.name + ' ' + f.size), G.takeBios(where)], [['SCPH-39001.BIN'], ['SCPH-39001.BIN ' + G.BIOS_SIZE], []]);
        assert(fs.readFileSync(path.join(G.biosDir(lib), 'SCPH-39001.BIN')).equals(BIOS) && !G.list(where).some((g) => /bios/i.test(g.id)), 'the folder of the BIOS is no game');
        fs.unlinkSync(path.join(G.biosDir(lib), 'SCPH-39001.BIN'));
        fs.unlinkSync(path.join(media, 'STICK', 'PS2', 'BIOS', 'SCPH-39001.BIN')); fs.unlinkSync(path.join(media, 'STICK', 'PS2', 'BIOS', 'four-megabytes.bin')); fs.rmdirSync(path.join(media, 'STICK', 'PS2', 'BIOS'));
        put(path.join(lib, 'games', 'Half', '.7.123.part'), 'half a game');
        put(path.join(lib, 'games', 'Alpha Quest', '.8.123.part'), 'half a file');
        put(path.join(lib, 'saves', 'Alpha Quest.ps2.gz.part'), 'half a card');
        G.sweep(lib);
        assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games')).sort(), ['Alpha Quest', 'Listed', 'Only notes']);
        assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games', 'Alpha Quest')).sort(), ['Alpha Quest.bin', 'Alpha Quest.cue']);
        assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'saves')).sort(), ['Alpha Quest.ps2.gz', 'Two Discs.ps2.gz']);
        fs.unlinkSync(path.join(lib, 'games', 'Only notes', 'readme.txt')); fs.rmdirSync(path.join(lib, 'games', 'Only notes'));
        fs.unlinkSync(path.join(lib, 'saves', 'Two Discs.ps2.gz')); fs.unlinkSync(path.join(lib, 'saves', 'Alpha Quest.ps2.gz'));
    });
    await check('games: what is written into the library, or cleared out of memory, is done by a helper that is the library\'s owner, and never through a link left there; the service itself, root on the head unit, writes there by no name', () => {
        const { execFileSync } = require('child_process');
        const helper = path.join(ROOT, 'loader', 'pack.js'), dir = path.join(tmp, 'owner');
        const run = (args, input) => execFileSync(process.execPath, [helper].concat(args), { input: input || '', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        // as a process of its own, as the service starts it on the head unit
        run(['folders', '755', path.join(dir, 'lib', 'saves'), path.join(dir, 'lib', 'system', 'pcsx2', 'bios')]);
        run(['put', path.join(dir, 'lib', 'saves', 'last.json')], '{"game":"One"}\n');
        run(['put', path.join(dir, 'lib', 'saves', 'last.json')], '{"game":"Two"}\n');
        assert.deepStrictEqual([fs.readFileSync(path.join(dir, 'lib', 'saves', 'last.json'), 'utf8'), fs.readdirSync(path.join(dir, 'lib', 'saves')), fs.statSync(path.join(dir, 'lib', 'system', 'pcsx2', 'bios')).isDirectory()],
            ['{"game":"Two"}\n', ['last.json'], true]);
        // and in this process, as a loader does that is the library's owner already
        const big = Buffer.alloc(4 * 1024 * 1024, 7);
        G.put(path.join(dir, 'lib', 'system', 'pcsx2', 'bios', 'bios.bin'), big, null);
        assert(fs.readFileSync(path.join(dir, 'lib', 'system', 'pcsx2', 'bios', 'bios.bin')).equals(big));
        // a link left under the name, or under the name of the new file beside it, is not written through
        const other = put(path.join(dir, 'elsewhere', 'precious.txt'), 'untouched');
        let links = true;
        try { fs.symlinkSync(other, path.join(dir, 'lib', 'saves', 'gpu.json'), 'file'); fs.symlinkSync(other, path.join(dir, 'lib', 'saves', 'gpu.json.part'), 'file'); } catch (e) { links = false; }
        if (links) {
            run(['put', path.join(dir, 'lib', 'saves', 'gpu.json')], '{"ok":true}\n');
            assert.deepStrictEqual([fs.readFileSync(other, 'utf8'), fs.lstatSync(path.join(dir, 'lib', 'saves', 'gpu.json')).isFile(), fs.readFileSync(path.join(dir, 'lib', 'saves', 'gpu.json'), 'utf8')], ['untouched', true, '{"ok":true}\n']);
        }
        // a folder in place of which there is a file is an error; clearing takes plain files and the folder, and leaves a link's folder alone
        put(path.join(dir, 'lib', 'covers'), 'not a folder');
        assert.throws(() => run(['folders', '755', path.join(dir, 'lib', 'covers')]), /./);
        const cards = path.join(dir, 'shm', 'cards-1-1');
        run(['folders', '700', cards]);
        put(path.join(cards, 'Game.ps2'), 'card'); put(path.join(cards, 'Game.ps2.sum'), 'sum');
        run(['clear', cards]);
        assert(!fs.existsSync(cards), 'the folder is still there');
        run(['clear', cards]);                                  // gone already: nothing to do, and no error
        let dirLink = true;
        try { fs.symlinkSync(path.join(dir, 'elsewhere'), cards, 'junction'); } catch (e) { dirLink = false; }
        if (dirLink) {
            assert.throws(() => run(['clear', cards]), /./);
            assert.strictEqual(fs.readFileSync(other, 'utf8'), 'untouched');
        }
        // removing: a plain file goes, one that is not there is no error, a folder is refused, and a link goes as the link it is
        const gone = put(path.join(dir, 'shm', 'state-1-1'), 'where a game was');
        run(['drop', gone, path.join(dir, 'shm', 'never-there')]);
        assert(!fs.existsSync(gone));
        assert.throws(() => run(['drop', path.join(dir, 'lib', 'saves')]), /./);
        assert(fs.existsSync(path.join(dir, 'lib', 'saves', 'last.json')), 'a folder was removed with what is in it');
        if (links) {
            fs.symlinkSync(other, path.join(dir, 'shm', 'state-1-2'), 'file');
            run(['drop', path.join(dir, 'shm', 'state-1-2')]);
            assert.deepStrictEqual([fs.readFileSync(other, 'utf8'), fs.readdirSync(path.join(dir, 'shm')).indexOf('state-1-2')], ['untouched', -1]);
        }
        // ...and only if it is still the file that was looked at: one written anew since then stays
        const read = put(path.join(dir, 'shm', 'state-1-3'), 'read by the emulator'), at = fs.lstatSync(read).mtime.getTime();
        assert.strictEqual(String(run(['dropat', read, String(at + 1000)])).trim(), '');
        assert(fs.existsSync(read), 'a file written since it was looked at was removed');
        run(['dropat', read, String(at)]);
        assert(!fs.existsSync(read));
        run(['dropat', read, String(at)]);                       // gone already: no error
        // the service and the games module: no write, hand-over, folder or removal by name but these
        const src = (f) => fs.readFileSync(path.join(ROOT, 'loader', f), 'utf8'), count = (t, re) => (t.match(re) || []).length;
        assert.deepStrictEqual([count(src('service.js'), /writeFileSync|renameSync|rmdirSync|appendFileSync|createWriteStream/g), count(src('service.js'), /chownSync/g), count(src('service.js'), /mkdirSync/g)], [0, 1, 1],
            'service.js: only the folder in memory is made and handed over, once, while it is still root\'s');
        assert.deepStrictEqual([count(src('service.js'), /unlinkSync/g), /if \(!systemd\) \{ try \{ fs\.unlinkSync\(socket\)/.test(src('service.js'))], [1, true], 'service.js removes one thing by name: its own socket, in a folder of root\'s');
        const forget = /\nfunction forget\([\s\S]*?\n}\n/.exec(src('games.js'))[0];
        assert(!/unlinkSync|rmdirSync/.test(forget) && /asOwner\(\['drop'/.test(forget), 'games.js: where a game was left is forgotten by the library\'s owner');
        assert.deepStrictEqual([count(src('games.js'), /writeFileSync|renameSync|createWriteStream/g), count(src('games.js'), /chownSync/g)], [0, 1], 'games.js: only the library\'s own folder is handed over');
        assert(/useGpu = m\.gpu === true &&/.test(src('service.js')), 'the GPU draws only for a request that asks for it');
        return links && dirLink ? 'with links' : 'this computer lets this user make no ' + (links ? 'folder links' : 'links') + ': that part was not tried here';
    });
    await check('games: the app\'s user is the number in its folder\'s name; the user the emulator runs as is the head unit\'s "nobody"', () => {
        const oap = path.join(tmp, 'oap');
        put(path.join(oap, 'oap_12201', 'source', 'package.json'), JSON.stringify({ name: 'mainapp' }));
        put(path.join(oap, 'oap_12345', 'source', 'package.json'), JSON.stringify({ name: 'clucraft_ps2', version: '0.1.0' }));
        put(path.join(oap, 'oap_x', 'source', 'package.json'), JSON.stringify({ name: 'clucraft_ps2' }));
        const app = G.findApp(oap);
        assert(app && app.uid === 12345 && app.root === path.join(oap, 'oap_12345') && app.data === path.join(oap, 'oap_12345', 'data'));
        assert.strictEqual(G.findApp(path.join(tmp, 'no-oap')), null);
        assert.strictEqual(G.APP, 'clucraft_ps2');
        put(path.join(tmp, 'etc', 'passwd'), 'root:x:0:0:root:/root:/bin/sh\nnobody:x:65534:65534:nobody:/nonexistent:/bin/false\n');
        assert.deepStrictEqual(G.runAs(path.join(tmp, 'etc')), { uid: 65534, gid: 65534 });
        put(path.join(tmp, 'etc2', 'passwd'), 'root:x:0:0:root:/root:/bin/sh\n');
        assert.throws(() => G.runAs(path.join(tmp, 'etc2')), /no user "nobody"/);
    });

    /* ---------- games that come zipped ---------- */
    await check('zip: what is in one is listed, and comes out as it went in, stored or deflated; one that lies about a size, is locked or damaged is refused', async () => {
        const big = Buffer.alloc(300000); for (let i = 0; i < big.length; i++) big[i] = (i * 7) & 255;
        const z = put(path.join(tmp, 'a.zip'), zipOf([{ name: 'Game/Game.cue', data: Buffer.from(CUE('Game.bin')) }, { name: 'Game/', data: Buffer.alloc(0), store: true }, { name: 'Game/Game.bin', data: big }, { name: 'stored.bin', data: RAW, store: true }, { name: 'empty.txt', data: Buffer.alloc(0), store: true }]));
        const list = loader.unzip.entries(z);
        assert.deepStrictEqual(list.map((e) => [e.name, e.size, e.dir]), [['Game/Game.cue', CUE('Game.bin').length, false], ['Game/', 0, true], ['Game/Game.bin', 300000, false], ['stored.bin', RAW.length, false], ['empty.txt', 0, false]]);
        const seen = [];
        assert.strictEqual(await loader.unzip.extract(z, list[2], path.join(tmp, 'out.bin'), (n) => seen.push(n)), 300000);
        assert(fs.readFileSync(path.join(tmp, 'out.bin')).equals(big) && seen[seen.length - 1] === 300000, 'a deflated file');
        await loader.unzip.extract(z, list[3], path.join(tmp, 'out2.bin'));
        assert(fs.readFileSync(path.join(tmp, 'out2.bin')).equals(RAW), 'a stored file');
        assert.strictEqual(await loader.unzip.extract(z, list[4], path.join(tmp, 'out3.bin')), 0);
        const fails = async (file, i, re, what) => { let e = null; try { await loader.unzip.extract(file, loader.unzip.entries(file)[i], path.join(tmp, 'bad.bin')); } catch (x) { e = x; } assert(e && e.zip === true && re.test(e.message), what + ': ' + (e && e.message)); assert(!fs.existsSync(path.join(tmp, 'bad.bin')), what + ': a half file was left'); };
        await fails(put(path.join(tmp, 'b.zip'), zipOf([{ name: 'liar.bin', data: big, says: 1000 }])), 0, /damaged/, 'more in it than it says');
        await fails(put(path.join(tmp, 'c.zip'), zipOf([{ name: 'short.bin', data: big, says: big.length + 1 }])), 0, /damaged/, 'less in it than it says');
        await fails(put(path.join(tmp, 'd.zip'), zipOf([{ name: 'locked.bin', data: big, flags: 1 }])), 0, /password/, 'a locked one');
        await fails(put(path.join(tmp, 'e.zip'), zipOf([{ name: 'odd.bin', data: big, method: 12 }])), 0, /not read here/, 'another way of packing');
        assert.throws(() => loader.unzip.entries(put(path.join(tmp, 'f.zip'), 'no zip at all, only some text that is long enough')), (e) => e.zip === true && /not a zip/.test(e.message));
        assert.throws(() => loader.unzip.entries(z + '.missing'), /ENOENT/);
    });

    /* ---------- where the page is, and the firewall ---------- */
    await check('loader: the page is on the car\'s own Wi-Fi; on a Wi-Fi the car has joined only when the app asks, and that one is first then; never on the car\'s other networks', () => {
        const v4 = (address, internal) => [{ family: 'IPv4', address, internal: !!internal }, { family: 'IPv6', address: 'fe80::1', internal: !!internal }];
        const all = { lo: v4('127.0.0.1', true), wlan_bridge: v4('172.16.222.97'), wlan0: v4('192.168.1.50'), vlan3: v4('160.48.199.99'), socnet0: v4('169.254.1.1'), uap0: v4('172.16.250.1') };
        const names = (list) => list.map((i) => i.name + ' ' + i.kind);
        assert.deepStrictEqual(names(loader.service.carWifi(null, false, all)), ['wlan_bridge car', 'uap0 car']);
        assert.deepStrictEqual(names(loader.service.carWifi(null, true, all)), ['wlan0 joined', 'wlan_bridge car', 'uap0 car']);
        assert.deepStrictEqual(names(loader.service.carWifi(['lo'], false, all)), ['lo car']);
        assert.strictEqual(loader.service.PORT, 8496, 'the loader\'s port is its own (8493 is the NES game loader\'s, 8494 the SNES one\'s)');
        assert.deepStrictEqual(loader.nft.rulesFor('input', ['wlan_bridge', 'x"; drop'], 8496).map((r) => r.join(' ')), ['iifname "wlan_bridge" tcp dport 8496 accept comment "clucraft-ps2-loader"']);
        assert.deepStrictEqual(loader.nft.rulesFor('output', ['uap0'], 8496).map((r) => r.join(' ')), ['oifname "uap0" tcp sport 8496 accept comment "clucraft-ps2-loader"']);
        assert.deepStrictEqual(loader.nft.rulesFor('forward', ['uap0'], 8496), []);
    });

    /* ---------- the service: the page a phone sends games through ---------- */
    const request = (method, address, body) => new Promise((resolve, reject) => {
        const u = require('url').parse(address);
        const r = http.request({ method, hostname: u.hostname, port: u.port, path: u.path, headers: body ? { 'Content-Length': body.length } : {} }, (m) => { const parts = []; m.on('data', (d) => parts.push(d)); m.on('end', () => resolve({ status: m.statusCode, type: m.headers['content-type'], body: Buffer.concat(parts).toString() })); });
        r.on('error', reject);
        r.end(body);
    });
    const answer = (r) => { try { return JSON.parse(r.body); } catch (e) { return {}; } };
    {
        // the head unit's firewall in small: it drops what no rule accepts (not on Windows: the stand-in is a shell script)
        const state = path.join(tmp, 'nft.json'), nftProgram = process.platform === 'win32' ? null : path.join(tmp, 'nft');
        const rules = (family, table, chain) => JSON.parse(fs.readFileSync(state, 'utf8')).tables.find((t) => t.family === family && t.name === table).chains.find((c) => c.name === chain).rules.map((r) => r.text);
        fs.writeFileSync(state, JSON.stringify({ next: 100, tables: [
            { family: 'ip', name: 'filter', chains: [{ name: 'INPUT', hook: 'input', policy: 'drop', rules: [{ text: 'ct state established,related accept', handle: 5 }] }, { name: 'OUTPUT', hook: 'output', policy: 'drop', rules: [] }] }] }));
        if (nftProgram) { fs.writeFileSync(nftProgram, '#!/bin/sh\nFAKE_NFT_STATE="' + state + '" exec "' + process.execPath + '" "' + path.join(ROOT, 'test', 'fake-nft.js') + '" "$@"\n'); fs.chmodSync(nftProgram, 0o755); }
        const said = [], PORT = 18496;
        const service = loader.service.createService({ listen: sock('page'), library: lib, media, builtIn: BUILT_IN, port: PORT, interfaces: ['lo', 'Loopback Pseudo-Interface 1'], nft: nftProgram, asSelf: true, exit: false, refreshMs: 100, idleMs: 1e9, soundPipe: null, log: (s) => said.push(s) });
        const phone = new Phone({ socket: sock('page'), log });
        let base = null;
        try {
            await check('page: the app asks, and gets a page behind an address nobody can guess' + (nftProgram ? ', its port open in the firewall' : ''), async () => {
                const lost = new Phone({ socket: sock('no-loader'), log });
                lost.open();
                await until('no loader', () => lost.state.step === 'missing');
                lost.close();
                phone.open();
                await until('the page', () => phone.state.step === 'open' && phone.state.page.url);
                base = phone.state.page.url;
                assert(new RegExp('^http://127\\.0\\.0\\.1:' + PORT + '/[0-9a-f]{20}/$').test(base), base);
                if (nftProgram) {
                    await until('the rules', () => rules('ip', 'filter', 'INPUT').length === 2);
                    assert.strictEqual(rules('ip', 'filter', 'INPUT')[0], 'iifname "lo" tcp dport ' + PORT + ' accept comment "clucraft-ps2-loader"');
                }
                let r = null;
                for (let i = 0; i < 60 && !r; i++) { r = await request('GET', base).catch(() => null); if (!r) await sleep(50); }
                assert(r && r.status === 200 && /^text\/html/.test(r.type) && /Choose a game's files/.test(r.body) && r.body === loader.page.HTML, 'the page: ' + (r && r.status));
                assert.strictEqual((await request('GET', base.slice(0, -1))).status, 302);
                for (const wrong of ['http://127.0.0.1:' + PORT + '/', base.replace(/[0-9a-f]\/$/, 'x/'), base.replace(/\/$/, 'ff/'), 'http://127.0.0.1:' + PORT + '/' + '0'.repeat(20) + '/games', base + 'other']) {
                    assert.strictEqual((await request('GET', wrong)).status, 404, wrong);
                }
                assert.deepStrictEqual(answer(await request('GET', base + 'games')).games.map((g) => g.name), ['Alpha Quest', 'Listed']);
            });
            await check('page: a sheet and its tracks sent one after the other are one game in the loader\'s folder; what is no game is refused and leaves nothing', async () => {
                const q = (name, game) => base + 'games?name=' + encodeURIComponent(name) + '&game=' + encodeURIComponent(game);
                let r = await request('POST', q('../../Sent Game (USA).cue', 'Sent Game (USA)'), Buffer.from(CUE('Sent Game (USA) (Track 1).bin')));
                assert.deepStrictEqual([r.status, answer(r)], [200, { ok: true, name: 'Sent Game (USA)', size: CUE('Sent Game (USA) (Track 1).bin').length, files: 1, replaced: false, bios: false }]);
                r = await request('POST', q('Sent Game (USA) (Track 1).bin', 'Sent Game (USA)'), Buffer.alloc(100000, 0x55));
                assert.deepStrictEqual([r.status, answer(r).files, answer(r).replaced], [200, 2, false], 'a track of a game with a sheet needs no mark');
                r = await request('POST', q('sent game (usa) (track 1).BIN', 'Sent Game (USA)'), Buffer.alloc(100001, 0x56));
                assert.deepStrictEqual([r.status, answer(r).files, answer(r).replaced], [200, 2, true], 'sent again, whatever its letters\' case: the file is replaced');
                assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games', 'Sent Game (USA)')).sort(), ['Sent Game (USA).cue', 'sent game (usa) (track 1).bin']);
                r = await request('POST', q('notes.txt', 'Notes'), Buffer.from('hello'));
                assert(r.status === 400 && /not a file of a PlayStation 2 game/.test(answer(r).error), r.body);
                r = await request('POST', q('Mystery.bin', 'Mystery'), Buffer.alloc(50000, 3));
                assert(r.status === 400 && /needs its \.cue sheet/.test(answer(r).error), r.body);
                r = await request('POST', q('setup.exe', 'Setup'), Buffer.concat([Buffer.from('MZ'), Buffer.alloc(50000)]));
                assert(r.status === 400 && /not a file of a PlayStation 2 game/.test(answer(r).error), r.body);
                assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games')).sort(), ['Alpha Quest', 'Listed', 'Sent Game (USA)'], 'a refused file left a folder');
                assert(!fs.readdirSync(lib).some((f) => /\.part$/.test(f)));
                // the BIOS: a .bin of 4 MB that says it is one; four megabytes of anything else are not
                r = await request('POST', q('other.bin', 'other'), Buffer.alloc(G.BIOS_SIZE, 1));
                assert(r.status === 400 && /not a PlayStation 2 BIOS/.test(answer(r).error), r.body);
                r = await request('POST', q('scph39001.bin', 'scph39001'), BIOS);
                assert.deepStrictEqual([r.status, answer(r).bios, answer(r).name], [200, true, 'scph39001.bin'], 'a .bin of 4 MB with a BIOS\'s mark is the PlayStation 2 BIOS');
                assert.deepStrictEqual([fs.readdirSync(G.biosDir(lib)), fs.existsSync(path.join(lib, 'games', 'scph39001')), fs.existsSync(path.join(lib, 'games', 'other'))], [['scph39001.bin'], false, false]);
                await until('the app hearing of it', () => (phone.state.page.saved || []).length >= 8);
                const heard = phone.state.page.saved;
                assert.deepStrictEqual(heard.map((s) => (s.refused ? 'refused' : s.bios ? 'bios' : 'saved')), ['saved', 'saved', 'saved', 'refused', 'refused', 'refused', 'refused', 'bios'], JSON.stringify(heard));
                const state = answer(await request('GET', base + 'games'));
                assert.deepStrictEqual([state.games.map((g) => g.name + ' ' + g.files), state.bios.map((b) => b.name)], [['Alpha Quest 2', 'Listed 3', 'Sent Game (USA) 2'], ['scph39001.bin']]);
                assert.deepStrictEqual([state.cards, state.names], [[], ['Alpha Quest', 'Big Game', 'Folder Game', 'Listed', 'Loose Game', 'Old Game', 'Sent Game (USA)', 'Sheet Game']], 'whom a memory card can be given to: the games in the car and on the stick');
                assert(state.free > 1e9, 'the room left: ' + state.free);
            });
            await check('page: a .zip is kept until it is whole, unpacked into the game, and gone; a zip without a game, or one that lies, leaves nothing', async () => {
                const track = Buffer.alloc(200000); for (let i = 0; i < track.length; i++) track[i] = (i * 13) & 255;
                const zip = zipOf([{ name: 'Zipped Game (Europe)/Zipped Game (Europe).cue', data: Buffer.from(CUE('Zipped Game (Europe).bin')) }, { name: 'Zipped Game (Europe)/Zipped Game (Europe).bin', data: track }, { name: 'Zipped Game (Europe)/readme.txt', data: Buffer.from('hello') }, { name: '__MACOSX/', data: Buffer.alloc(0), store: true }]);
                let r = await request('POST', base + 'games?name=' + encodeURIComponent('Zipped Game (Europe).zip') + '&game=' + encodeURIComponent('Zipped Game (Europe)'), zip);
                assert.deepStrictEqual([r.status, answer(r).name, answer(r).files, answer(r).bios], [200, 'Zipped Game (Europe)', 2, false], r.body);
                const dir = path.join(lib, 'games', 'Zipped Game (Europe)');
                assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['Zipped Game (Europe).bin', 'Zipped Game (Europe).cue']);
                assert(fs.readFileSync(path.join(dir, 'Zipped Game (Europe).bin')).equals(track), 'the track is not what was zipped');
                r = await request('POST', base + 'games?name=Nothing.zip&game=Nothing', zipOf([{ name: 'readme.txt', data: Buffer.from('hello') }]));
                assert(r.status === 400 && /no PlayStation 2 game in the zip/.test(answer(r).error), r.body);
                r = await request('POST', base + 'games?name=Liar.zip&game=Liar', zipOf([{ name: 'Liar.cue', data: Buffer.from(CUE('Liar.bin')) }, { name: 'Liar.bin', data: track, says: 5000 }]));
                assert(r.status === 400 && /damaged/.test(answer(r).error), r.body);
                r = await request('POST', base + 'games?name=NoZip.zip&game=NoZip', Buffer.alloc(3000, 0x41));
                assert(r.status === 400 && /not a zip/.test(answer(r).error), r.body);
                // a zip of only a BIOS is a BIOS
                r = await request('POST', base + 'games?name=notbios.zip&game=notbios', zipOf([{ name: 'OTHER.BIN', data: Buffer.alloc(G.BIOS_SIZE, 2) }]));
                assert(r.status === 400 && /not a PlayStation 2 BIOS/.test(answer(r).error), r.body);
                r = await request('POST', base + 'games?name=bios.zip&game=bios', zipOf([{ name: 'SCPH70012.BIN', data: BIOS }]));
                assert.deepStrictEqual([r.status, answer(r).bios], [200, true], r.body);
                assert.deepStrictEqual(fs.readdirSync(G.biosDir(lib)).sort(), ['scph70012.bin'], 'a BIOS is kept under a name in small letters, however it came, and takes the place of the one before');
                assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games')).sort(), ['Alpha Quest', 'Listed', 'Sent Game (USA)', 'Zipped Game (Europe)']);
                assert.deepStrictEqual(fs.readdirSync(lib).sort(), ['covers', 'games', 'lists', 'saves', 'system'], 'a zip, or a half of one, was left in the library');
                // and out again: its memory card stays
                put(path.join(lib, 'saves', 'Zipped Game (Europe).ps2.gz'), Buffer.alloc(900));
                assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent('zipped game (europe)'))).status, 200);
                assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent('zipped game (europe)'))).status, 404);
                assert.strictEqual((await request('PUT', base + 'games', Buffer.from('x'))).status, 405);
                assert(!fs.existsSync(dir) && fs.existsSync(path.join(lib, 'saves', 'Zipped Game (Europe).ps2.gz')));
                fs.unlinkSync(path.join(lib, 'saves', 'Zipped Game (Europe).ps2.gz'));
            });
            await check('page: a game\'s memory card goes out to the phone as PCSX2 reads it, comes in from the phone in place of the one it has, and is deleted; what is no card is not taken', async () => {
                const get = (address) => new Promise((resolve, reject) => { http.get(address, (m) => { const parts = []; m.on('data', (d) => parts.push(d)); m.on('end', () => resolve({ status: m.statusCode, type: m.headers['content-type'], name: m.headers['content-disposition'], body: Buffer.concat(parts) })); }).on('error', reject); });
                const card = Buffer.alloc(G.CARD_SIZE, 0xff); card.write('Sony PS2 Memory Card Format 1.2.0.0', 0, 'latin1'); card[70000] = 7;
                const at = base + 'cards?name=' + encodeURIComponent('Loose Game'), kept = path.join(lib, 'saves', 'Loose Game.ps2.gz');
                assert.deepStrictEqual([G.CARD_SIZE, G.CARD_SIZES.length, G.isCard(card, card.length), G.isCard(card, card.length - 1), G.isCard(Buffer.alloc(G.CARD_SIZE, 0xff), G.CARD_SIZE)], [8650752, 4, true, false, false]);
                assert.strictEqual((await get(at)).status, 404);
                let r = await request('POST', at, card);
                assert.deepStrictEqual([r.status, answer(r).ok, answer(r).name, answer(r).size < 100000], [200, true, 'Loose Game', true], r.body);
                assert(zlib.gunzipSync(fs.readFileSync(kept)).equals(card), 'the card is kept packed, and is what was sent');
                r = await get(at);
                assert(r.status === 200 && r.body.equals(card) && /filename="Loose Game\.ps2"/.test(r.name), 'the card as it goes out: ' + r.status + ' ' + r.name);
                const state = answer(await request('GET', base + 'games'));
                assert.deepStrictEqual(state.cards.map((c) => c.name), ['Loose Game']);
                // what is no card
                r = await request('POST', at, Buffer.alloc(131072, 1));
                assert(r.status === 400 && /not a memory card as PCSX2 keeps one/.test(answer(r).error), r.body);
                r = await request('POST', at, Buffer.alloc(G.CARD_SIZE, 0xff));
                assert(r.status === 400 && /not a memory card a game has saved on/.test(answer(r).error), r.body);
                assert((await request('POST', base + 'cards?name=' + encodeURIComponent('../../etc/x'), card)).status === 200 && fs.existsSync(path.join(lib, 'saves', 'x.ps2.gz')), 'a name is only ever a name in the saves folder');
                fs.unlinkSync(path.join(lib, 'saves', 'x.ps2.gz'));
                assert(zlib.gunzipSync(fs.readFileSync(kept)).equals(card) && !fs.readdirSync(path.join(lib, 'saves')).some((f) => /\.part$/.test(f)));
                assert.deepStrictEqual([(await request('DELETE', at)).status, (await request('DELETE', at)).status, fs.existsSync(kept), (await request('PUT', at, card)).status], [200, 404, false, 405]);
            });
            await check('page: a game\'s cover sent to the page is in the library\'s covers folder, named as its game, and the app hears of it; what is no cover is not taken; it goes with its game', async () => {
                const kept = path.join(lib, 'covers'), art = png.encode(256, 176, swatch(256, 176, 31)), name = 'Sent Game (USA)', at = base + 'covers?name=' + encodeURIComponent(name);
                const post = async (address, body) => { const r = await request('POST', address, body); return [r.status, answer(r)]; };
                const get = (address) => new Promise((resolve, reject) => { http.get(address, (m) => { const parts = []; m.on('data', (d) => parts.push(d)); m.on('end', () => resolve({ status: m.statusCode, type: m.headers['content-type'], body: Buffer.concat(parts) })); }).on('error', reject); });
                // a cover for a game the page has saved, and for no other: not for one on a stick, not for one that is not there
                assert.deepStrictEqual(await post(base + 'covers?name=' + encodeURIComponent('Loose Game'), art), [400, { ok: false, error: 'no such game in the car' }]);
                assert.deepStrictEqual(await post(base + 'covers?name=' + encodeURIComponent('../../etc'), art), [400, { ok: false, error: 'no such game in the car' }]);
                assert.strictEqual((await get(at)).status, 404);
                assert.deepStrictEqual(await post(at, art), [200, { ok: true, name, size: art.length, replaced: false }]);
                assert.deepStrictEqual(fs.readdirSync(kept), ['Sent Game (USA).png']);
                assert(fs.readFileSync(path.join(kept, 'Sent Game (USA).png')).equals(art));
                let r = await get(at);
                assert(r.status === 200 && r.type === 'image/png' && r.body.equals(art), 'the cover as the page shows it: ' + r.status);
                const listed = answer(await request('GET', base + 'games')).games;
                assert.deepStrictEqual(listed.map((g) => g.name + ' ' + g.cover), ['Alpha Quest false', 'Listed false', 'Sent Game (USA) true']);
                // another one takes its place, whatever the letters of the name it comes with
                const other = png.encode(120, 256, swatch(120, 256, 32));
                assert.deepStrictEqual(await post(base + 'covers?name=' + encodeURIComponent('sent game (usa)'), other), [200, { ok: true, name, size: other.length, replaced: true }]);
                assert.deepStrictEqual(fs.readdirSync(kept), ['Sent Game (USA).png']);
                // what is no cover
                const wide = png.encode(257, 8, swatch(257, 8, 1));
                for (const [body, why] of [[Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>' + ' '.repeat(40)), /not a PNG picture/], [Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]), /not a PNG picture/],
                    [wide, /not 256 pixels each way at most/], [art.slice(0, art.length - 20), /a damaged picture/], [Buffer.concat([art, Buffer.from('more')]), /a damaged picture/]]) {
                    const got = await post(at, body);
                    assert(got[0] === 400 && got[1].ok === false && why.test(got[1].error), JSON.stringify(got));
                }
                r = await request('POST', at, Buffer.concat([art.slice(0, 33), Buffer.alloc(loader.covers.MAX_COVER)])).catch((e) => ({ status: 413, body: e.code }));
                assert.strictEqual(r.status, 413, 'more than a cover may be is cut off');
                assert.strictEqual((await request('PUT', at, art)).status, 405);
                assert(fs.readFileSync(path.join(kept, 'Sent Game (USA).png')).equals(other) && fs.readdirSync(kept).length === 1, 'something else was written');
                // the app hears of it with the game; a game for which the phone found none says so
                assert.deepStrictEqual(await post(base + 'covers?name=' + encodeURIComponent('Alpha Quest') + '&found=0', null), [200, { ok: true }]);
                await until('the app hearing of them', () => { const s = phone.state.page.saved || []; return s.some((g) => g.name === name && g.cover === true) && s.some((g) => g.name === 'Alpha Quest' && g.coverOnly && g.cover === false); });
                const heard = phone.state.page.saved;
                assert.deepStrictEqual(addpage.told(heard.filter((g) => g.name === name && g.cover === true)[0]).slice(1), ['Replaced, with its cover', false]);
                assert.deepStrictEqual(addpage.told(heard.filter((g) => g.name === 'Alpha Quest')[0]).slice(1), ['No cover found by its name: pick a picture on the phone', false]);
                // taken out again by itself, and with its game
                assert.deepStrictEqual([(await request('DELETE', at)).status, (await request('DELETE', at)).status, fs.readdirSync(kept)], [200, 404, []]);
                const zip = zipOf([{ name: 'Boxed (Japan).cue', data: Buffer.from(CUE('Boxed (Japan).bin')) }, { name: 'Boxed (Japan).bin', data: RAW }]);
                assert.strictEqual((await request('POST', base + 'games?name=' + encodeURIComponent('Boxed (Japan).zip') + '&game=' + encodeURIComponent('Boxed (Japan)'), zip)).status, 200);
                assert.deepStrictEqual((await post(base + 'covers?name=' + encodeURIComponent('Boxed (Japan)'), art))[0], 200);
                assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent('Boxed (Japan)'))).status, 200);
                assert.deepStrictEqual([fs.readdirSync(kept), fs.existsSync(path.join(lib, 'games', 'Boxed (Japan)'))], [[], false]);
            });
            await check('page: it looks covers up at the one place it names, by the game\'s name and its first disc\'s, and nowhere else; its script is one a phone of any age runs', () => {
                const page = loader.page;
                assert.strictEqual(page.ART_HOST, 'https://raw.githubusercontent.com');
                const html = page.HTML, script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
                new Function(script);                                    // (it parses)
                assert(!/%[A-Z]+%/.test(html), 'a word was not filled in: ' + (/%[A-Z]+%/.exec(html) || [])[0]);
                assert(html.indexOf(page.ART_HOST + '/libretro-thumbnails/Sony_-_PlayStation_2/master/Named_Boxarts/') >= 0, 'where a cover is looked up');
                assert.deepStrictEqual((html.match(/https?:\/\/[^\s'"<>)]+/g) || []).filter((u) => u.indexOf(page.ART_HOST + '/libretro-thumbnails/') !== 0), [], 'another address in the page');
                assert(!/=>|\bconst\b|\blet\b|`|\basync\b|\bfetch\(/.test(script), 'the script wants a newer phone than it has to');
                assert(/Find covers by name/.test(html) && /Pick a picture/.test(script) && /DISCS = 1/.test(script));
                // the names it asks the collection for, as the page works them out
                const names = new Function('DISCS', /function artNames[\s\S]*?\n {2}}/.exec(script)[0] + '; return artNames;')(1);
                assert.deepStrictEqual(names('Long Quest VII (USA) (Disc 2)').slice(0, 2), ['Long Quest VII (USA) (Disc 2)', 'Long Quest VII (USA)']);
                assert.deepStrictEqual(names('Kart Cup (Europe)').slice(0, 3), ['Kart Cup (Europe)', 'Kart Cup (Europe) (Disc 1)', 'Kart Cup (USA)']);
                assert(names('Kart Cup').indexOf('Kart Cup (USA) (Disc 1)') > 0 && names('Kart Cup').length <= 10);
            });
            await check('page: when the app leaves the screen the page is gone' + (nftProgram ? ', and the firewall is as it was' : ''), async () => {
                phone.close();
                await until('the page gone', () => service.status().page.open === false);
                if (nftProgram) await until('the rules gone', () => rules('ip', 'filter', 'INPUT').length === 1 && !rules('ip', 'filter', 'OUTPUT').length);
                let r = 'answered';
                for (let i = 0; i < 60 && r === 'answered'; i++) { r = await request('GET', base).then(() => 'answered', (e) => e.code); if (r === 'answered') await sleep(50); }
                assert.strictEqual(r, 'ECONNREFUSED', 'the page still answers');
                assert(said.some((l) => /^page open for /.test(l)) && said.some((l) => /^page closed/.test(l)) && said.some((l) => /^saved Sent Game \(USA\)/.test(l)), said.join(' | '));
            });
        } finally {
            phone.close();
            service.stop(0);
        }
        await check('page: nothing is begun that would leave the disk with less than half a gigabyte free; a file bigger than three gigabytes is not taken', async () => {
            const told = [];
            let free = G.RESERVE + 1000000;
            const page = loader.page.createPage({ token: 'ab'.repeat(10), port: PORT + 1, dir: lib, tell: (m) => told.push(m), free: () => free });
            page.listen(['127.0.0.1']);
            try {
                await until('the page listening', () => told.some((m) => m.event === 'listening' && m.addresses.length === 1));
                const at = 'http://127.0.0.1:' + (PORT + 1) + '/' + 'ab'.repeat(10) + '/games';
                let r = await request('POST', at + '?name=Big.chd&game=Big', Buffer.concat([CHD, Buffer.alloc(1200000)]));
                assert(r.status === 507 && /no room in the car: 0 MB left/.test(answer(r).error), r.body);
                r = await request('POST', at + '?name=Small.chd&game=Small', CHD);
                assert.strictEqual(r.status, 200, r.body);
                // (a zip lies beside what comes out of it for a while: it needs its size twice)
                r = await request('POST', at + '?name=Z.zip&game=Z', Buffer.alloc(600000, 1));
                assert.strictEqual(r.status, 507, r.body);
                free = -1;                              // (it cannot be told: the disk says so itself when it is full)
                assert.strictEqual(answer(await request('GET', at)).free, -1);
                assert.strictEqual(G.removeGame(lib, 'Small'), true);
                assert(told.some((m) => m.event === 'refused' && /no room/.test(m.why)) && told.some((m) => m.event === 'saved' && m.name === 'Small'));
            } finally { page.close(); }
            assert(G.MAX_FILE === 3 * 1024 * 1024 * 1024 && G.RESERVE === 512 * 1024 * 1024);
        });
        await check('room: a head unit limits what the games\' user may store on its disk at all; the room told is the lesser of that and the disk\'s, with something kept for what games save', () => {
            const GB = 1024 * 1024 * 1024, MB = 1024 * 1024;
            assert.strictEqual(G.KEEP, 48 * MB);
            // the disk's free bytes alone, as before
            assert.deepStrictEqual([G.roomFor(G.RESERVE + 1000), G.roomFor(100), G.roomFor(-1), G.roomFor(undefined)], [1000, 0, -1, -1]);
            // a car as it was read (2026-12-11): 400000 KiB for the user, one game of 303 MB and its saves in it
            const car = { free: 8 * GB, left: 400000 * 1024 - 327258112 };
            assert.deepStrictEqual([G.roomFor(car), Math.floor(G.roomFor(car) / MB)], [car.left - G.KEEP, 30]);
            assert.deepStrictEqual([G.roomFor({ free: 8 * GB, left: -1 }), G.roomFor({ free: G.RESERVE + 5 * MB, left: 300 * MB }), G.roomFor({ free: -1, left: 100 * MB }), G.roomFor({ free: -1, left: -1 }), G.roomFor({ free: 8 * GB, left: 5 * MB })],
                [8 * GB - G.RESERVE, 5 * MB, 52 * MB, -1, 0]);
            // what the emulator's program says of a folder: the disk's free bytes, then what its owner may still store
            const before = process.env.FAKE_CORE_FREE;
            try {
                process.env.FAKE_CORE_FREE = '8589934592 82341888';
                assert.deepStrictEqual(loader.core.room(tmp), { free: 8589934592, left: 82341888 });
                process.env.FAKE_CORE_FREE = '8589934592 -1';
                assert.deepStrictEqual([loader.core.room(tmp), loader.core.free(tmp)], [{ free: 8589934592, left: -1 }, 8589934592]);
                process.env.FAKE_CORE_FREE = '8589934592';              // (a program from before the limit was known of)
                assert.deepStrictEqual(loader.core.room(tmp), { free: 8589934592, left: -1 });
                process.env.FAKE_CORE_FREE = 'no number';
                assert.deepStrictEqual(loader.core.room(tmp), { free: -1, left: -1 });
            } finally { if (before === undefined) delete process.env.FAKE_CORE_FREE; else process.env.FAKE_CORE_FREE = before; }
            // a disk that takes no more: Node 8 has no name for the limit's error
            const quota = Object.assign(new Error('Unknown system error -122: Unknown system error -122, write'), { code: 'Unknown system error -122', errno: -122 });
            assert.deepStrictEqual([G.isFull(quota), G.isFull({ code: 'EDQUOT' }), G.isFull({ code: 'ENOSPC' }), G.isFull({ code: 'EACCES', errno: -13 }), G.isFull(null), G.isFull({ code: 'Unknown system error -1220' })], [true, true, true, false, false, false]);
            assert.deepStrictEqual([G.fullWhy(quota), G.fullWhy({ code: 'ENOSPC' })], ['no room in the car: its limit for games is reached', 'the car\'s disk is full']);
        });
        await check('page: a game that would go past the car\'s limit for games is not begun, and the room the page tells is what the limit leaves; the limit reached while a game is on its way is said plainly, and nothing is left of the game', async () => {
            const told = [], MB = 1024 * 1024;
            const room = { free: 8 * 1024 * MB, left: G.KEEP + 1000000 };
            const page = loader.page.createPage({ token: 'cd'.repeat(10), port: PORT + 1, dir: lib, tell: (m) => told.push(m), free: () => room });
            page.listen(['127.0.0.1']);
            const write = fs.createWriteStream;
            try {
                await until('the page listening', () => told.some((m) => m.event === 'listening' && m.addresses.length === 1));
                const at = 'http://127.0.0.1:' + (PORT + 1) + '/' + 'cd'.repeat(10) + '/games';
                assert.strictEqual(answer(await request('GET', at)).free, 1000000);
                let r = await request('POST', at + '?name=Wide.chd&game=Wide', Buffer.concat([CHD, Buffer.alloc(1200000)]));
                assert(r.status === 507 && /^no room in the car: 0 MB left for games$/.test(answer(r).error), r.body);
                assert(!fs.existsSync(path.join(lib, 'games', 'Wide')), 'nothing was begun');
                r = await request('POST', at + '?name=Slim.chd&game=Slim', CHD);
                assert.strictEqual(r.status, 200, r.body);
                // the disk refuses half way (another loader's games share the limit): the write fails as on a head unit
                fs.createWriteStream = function () {
                    const s = write.apply(fs, arguments), w = s.write;
                    s.write = function () {
                        s.write = w;
                        process.nextTick(() => s.emit('error', Object.assign(new Error('Unknown system error -122: Unknown system error -122, write'), { code: 'Unknown system error -122', errno: -122 })));
                        return w.apply(s, arguments);
                    };
                    return s;
                };
                r = await request('POST', at + '?name=Half.chd&game=Half', Buffer.concat([CHD, Buffer.alloc(300000, 3)]));
                fs.createWriteStream = write;
                assert(r.status === 507 && answer(r).error === 'no room in the car: its limit for games is reached', r.status + ' ' + r.body);
                await until('the half game gone', () => !fs.existsSync(path.join(lib, 'games', 'Half')));
                assert(told.some((m) => m.event === 'refused' && /Half/.test(m.name) && m.why === 'no room in the car: its limit for games is reached'), JSON.stringify(told.filter((m) => m.event === 'refused')));
                assert.deepStrictEqual(G.carGames(lib).map((g) => g.name).filter((n) => /Slim|Half|Wide/.test(n)), ['Slim']);
                assert.strictEqual(G.removeGame(lib, 'Slim'), true);
            } finally { fs.createWriteStream = write; page.close(); }
        });
    }

    /* ---------- the service: the games, and the emulator that runs one (a stand-in for it: test/fake-core.js) ---------- */
    {
        const coreLog = path.join(tmp, 'core.log'), said = [];
        // (the BIOS the page tests left in the library is the one the games start with; what a game keeps in memory while it runs is in a folder of the test's)
        const shm = path.join(tmp, 'shm');
        mkdirs(shm);
        const service = loader.service.createService({ listen: sock('games'), library: lib, media, builtIn: BUILT_IN, nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null, shm,
            cardLookMs: 100, cardCalmMs: 150, heatMs: 400, stateReadMs: 300, hwmon: path.join(tmp, 'hwmon'), thermal: path.join(tmp, 'no-thermal'), hotC: 95, coolC: 85,
            coreEnv: { FAKE_CORE_LOG: coreLog, FAKE_CORE_PACE: '1' }, log: (s) => said.push(s) });
        put(path.join(tmp, 'hwmon', 'hwmon0', 'temp1_input'), '54000\n');
        const inMemory = () => { const out = []; const walk = (d, pre) => fs.readdirSync(d).forEach((n) => { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f, pre + n + '/'); else out.push(pre + n); }); try { walk(shm, ''); } catch (e) { /* none */ } return out; };
        const view = { pics: 0, snd: 0, last: null, info: null, figures: [], discs: [], ends: [] };
        const game = () => new Game({ socket: sock('games'), log,
            onGame: (g) => { view.info = g; },
            onPicture: (w, h, px) => { view.pics++; view.last = { w, h, bytes: px.length, buttons: px[0] | (px[1] << 8), kind: px[2], lx: px[4], ly: px[5], rx: px[6], ry: px[8], disc: px[9] }; },
            onSound: (b) => { view.snd += b.length; },
            onFigures: (t) => view.figures.push(t), onDisc: (d) => view.discs.push(d), onEnd: (why) => view.ends.push(why) });
        const args = () => lines(coreLog).filter((l) => /^args /.test(l)).pop();
        let changes = 0;
        const library = new Library({ socket: sock('games'), dataDir: path.join(tmp, 'appdata'), log, onChange: () => changes++ });
        mkdirs(path.join(tmp, 'appdata'));
        try {
            await check('library: the app asks the loader for the games: where each is, its discs and size, what is kept of it, the BIOS files, the room left and what the emulator says of itself', async () => {
                assert.strictEqual(library.loader, 'asking');
                library.refresh();
                await until('the list', () => library.loader === 'ok');
                assert.deepStrictEqual(library.games.map((g) => g.id), ['car/Alpha Quest', 'car/Listed', 'car/Sent Game (USA)', 'usb/STICK/PS2/Big Game.iso', 'usb/STICK/PS2/Folder Game/', 'usb/STICK/PS2/Loose_Game.chd',
                    'usb/STICK/PS2/Old Game.iso', 'usb/STICK/PS2/Sheet Game.cue', 'own/Pad_Test.elf']);
                const by = (id) => library.games.filter((g) => g.id === id)[0];
                assert.deepStrictEqual([by('car/Listed').title, by('car/Listed').discs, by('car/Listed').state, by('car/Listed').card], ['Listed', 2, false, false]);
                assert(/in the car/.test(by('car/Listed').note) && /2 discs/.test(by('car/Listed').note) && /USB stick/.test(by('usb/STICK/PS2/Loose_Game.chd').note) && /comes with the app/.test(by('own/Pad_Test.elf').note), library.games.map((g) => g.note).join(' | '));
                assert.deepStrictEqual([library.bios.slice().sort(), library.core, library.free], [['scph70012.bin'], true, 8 * 1024 * 1024 * 1024 - G.RESERVE]);
                // the disc's own id beside a game, and why a PlayStation disc will not start
                assert.deepStrictEqual([by('usb/STICK/PS2/Big Game.iso').disc, by('usb/STICK/PS2/Old Game.iso').disc, by('car/Listed').disc], ['SLUS-20062', 'SCUS-94426', '']);
                assert(/SLUS-20062/.test(by('usb/STICK/PS2/Big Game.iso').note) && /PS1 app/.test(by('usb/STICK/PS2/Old Game.iso').refused) && !by('usb/STICK/PS2/Big Game.iso').refused, by('usb/STICK/PS2/Big Game.iso').note);
                // the GPU: there is an emulator for it, and nobody has asked the GPU anything yet
                assert.deepStrictEqual(library.gpu, { there: true, asked: false, ok: false, kind: null, says: [] });
                await until('the emulator\'s word of itself', () => { library.refresh(); return /^ok ps2-core 1 /.test(library.check || ''); });
                assert(/120 frames in \d+ ms, 120 pictures of 320x240/.test(library.check) && said.some((l) => /^core: self-check ok /.test(l)), library.check);
                assert(changes >= 1, 'the app was not told of the list');
                // the game played last is remembered in the app's own folder, and only while the game is there
                assert.strictEqual(library.last(), null);
                library.setLast(by('car/Listed'));
                assert.strictEqual(new Library({ socket: sock('games'), dataDir: path.join(tmp, 'appdata'), log }).last(), null, 'before the list is known there is no game to go on with');
                assert.strictEqual(library.last().id, 'car/Listed');
                const lost = new Library({ socket: sock('no-loader'), dataDir: path.join(tmp, 'appdata'), log });
                lost.refresh();
                await until('no loader', () => lost.loader === 'missing');
                assert.deepStrictEqual(lost.games, []);
            });
            await check('covers: the loader says which games have a cover, or brought a picture on their stick; the app asks it for the picture when the card comes on screen, and a helper that is not root reads it', async () => {
                const C = loader.covers, cover = png.encode(200, 256, swatch(200, 256, 51)), big = png.encode(600, 400, swatch(600, 400, 52)), own = png.encode(64, 64, swatch(64, 64, 53));
                // a cover in the library, by the game's name: the same game from the car and from a stick share it
                put(path.join(lib, 'covers', 'Alpha Quest.png'), cover);
                put(path.join(lib, 'covers', 'loose game.PNG'), cover);
                // what games on a stick bring: a .png of the file's name beside it, or in a game's folder (named as the folder, or "cover")
                put(path.join(media, 'STICK', 'PS2', 'Sheet Game.png'), big);
                put(path.join(media, 'STICK', 'PS2', 'Loose_Game.png'), big);
                put(path.join(media, 'STICK', 'PS2', 'Folder Game', 'Cover.PNG'), own);
                put(path.join(media, 'STICK', 'PS2', 'holiday.png'), big);
                const list = G.list(where), seen = new Map(), found = (id) => { const f = C.find(lib, list.filter((g) => g.id === id)[0], seen); return [f.cover && path.basename(f.cover), f.art && path.basename(f.art)]; };
                assert.deepStrictEqual([found('car/Alpha Quest'), found('car/Listed'), found('usb/STICK/PS2/Loose_Game.chd'), found('usb/STICK/PS2/Sheet Game.cue'), found('usb/STICK/PS2/Folder Game/'), found('own/Pad_Test.elf')],
                    [['Alpha Quest.png', null], [null, null], ['loose game.PNG', 'Loose_Game.png'], [null, 'Sheet Game.png'], [null, 'Cover.PNG'], [null, null]]);
                assert.deepStrictEqual(G.list(where).map((g) => g.id), list.map((g) => g.id), 'a picture is no game');
                // the app's list has it, and the list is another when a cover came
                const before = changes;
                library.refresh();
                await until('the list with its covers', () => library.games.some((g) => g.cover));
                const by = (id) => library.games.filter((g) => g.id === id)[0];
                assert.deepStrictEqual(['car/Alpha Quest', 'car/Listed', 'usb/STICK/PS2/Loose_Game.chd', 'usb/STICK/PS2/Sheet Game.cue', 'usb/STICK/PS2/Folder Game/'].map((id) => [by(id).cover, by(id).art]),
                    [['cover:car/Alpha Quest', null], [null, null], ['cover:usb/STICK/PS2/Loose_Game.chd', null], [null, 'art:usb/STICK/PS2/Sheet Game.cue'], [null, 'art:usb/STICK/PS2/Folder Game/']]);
                assert(changes > before, 'the app was not told that covers came');
                // the picture's bytes, through the loader
                assert((await library.picture(by('car/Alpha Quest').cover, 320 << 10)).equals(cover));
                assert((await library.picture(by('usb/STICK/PS2/Sheet Game.cue').art, 2 << 20)).equals(big));
                const no = (what, max) => library.picture(what, max).then(() => 'read', (e) => e.message);
                assert.deepStrictEqual([await no('cover:car/Listed', 1e6), await no('cover:car/No such game', 1e6), await no('art:usb/STICK/PS2/Sheet Game.cue', 1000), await no('car/Alpha Quest', 1e6), await no(null, 1e6)],
                    ['no cover', 'That game is no longer there', 'bigger than 0 KB', 'no picture', 'no picture']);
                // on the card: a cover as it is, a stick's picture made small (and not kept: the app has no covers folder of its own)
                const set = [], shown = new Covers({ setImage: (id, w, h, px) => set.push([id, w, h, Buffer.from(px)]), log, read: (what, max) => library.picture(what, max) });
                shown.frame();
                [by('car/Alpha Quest'), by('usb/STICK/PS2/Sheet Game.cue'), by('car/Listed')].forEach((g) => shown.id(g));
                await until('the two pictures', () => set.length === 2);
                assert.deepStrictEqual(set.map((q) => q.slice(0, 3)), [[FIRST, SIDE, SIDE], [FIRST + 1, SIDE, SIDE]]);
                assert(set[0][3].equals(well({ w: 200, h: 256, px: swatch(200, 256, 51) }, SIDE)) && set[1][3].equals(well(fit({ w: 600, h: 400, px: swatch(600, 400, 52) }, SIDE), SIDE)));
                assert.strictEqual(shown.id(by('car/Listed')), 0, 'a game without a cover has none');
                // what the helper hands over: a plain file that begins as a PNG does, never through a link, no more than it was told
                const P = loader.pictures, secret = put(path.join(tmp, 'secret.txt'), 'not for the app');
                assert(P.picture(path.join(lib, 'covers', 'Alpha Quest.png'), C.MAX_COVER).equals(cover));
                assert.deepStrictEqual([P.picture(secret, 1e6), P.picture(path.join(lib, 'covers', 'none.png'), 1e6), P.picture(path.join(lib, 'covers'), 1e6), P.picture(path.join(media, 'STICK', 'PS2', 'Sheet Game.png'), 1000), P.picture(null, 1e6)], [null, null, null, null, null]);
                if (process.platform !== 'win32') {
                    fs.symlinkSync(path.join(lib, 'covers', 'Alpha Quest.png'), path.join(lib, 'covers', 'Linked.png'));
                    assert.strictEqual(P.picture(path.join(lib, 'covers', 'Linked.png'), 1e6), null, 'a link is no picture');
                    assert(!C.list(lib).some((c) => c.name === 'Linked.png'), 'a link is listed as a cover');
                    fs.unlinkSync(path.join(lib, 'covers', 'Linked.png'));
                }
                // a game taken out by the page takes its cover along; a game of another name keeps its own
                assert.deepStrictEqual([C.coverName('Loose_Game'), C.coverName('Final Quest: VII?'), C.coverName('...')], ['Loose Game.png', 'Final Quest_ VII_.png', null]);
                assert.deepStrictEqual([C.remove(lib, 'Loose Game'), C.remove(lib, 'Loose Game'), fs.readdirSync(path.join(lib, 'covers'))], [true, false, ['Alpha Quest.png']]);
                assert.deepStrictEqual([C.SIDE, C.MAX_COVER, C.MAX_ART], [SIDE, require(path.join(ROOT, 'app/covers')).MAX_FILE, require(path.join(ROOT, 'app/covers')).MAX_ART], 'the loader takes what the app shows, and the app reads what the loader hands over');
                fs.unlinkSync(path.join(lib, 'covers', 'Alpha Quest.png'));
                ['Sheet Game.png', 'Loose_Game.png', 'holiday.png'].forEach((f) => fs.unlinkSync(path.join(media, 'STICK', 'PS2', f)));
                fs.unlinkSync(path.join(media, 'STICK', 'PS2', 'Folder Game', 'Cover.PNG'));
            });
            let g = game();
            const card = path.join(lib, 'saves', 'Alpha Quest.ps2.gz'), state = path.join(lib, 'saves', 'last.state.gz'), lastFile = path.join(lib, 'saves', 'last.json');
            const cards = () => inMemory().filter((f) => /\.ps2$/.test(f));
            await check('play: a game is started by its id out of the list, held until the app lets it run; then its pictures and its sound come, and the pad reaches it', async () => {
                g.start('car/Alpha Quest', { resume: true, vars: { pcsx2_frameskip: '1', 'evil; rm -rf': 'x', pcsx2_mtvu: 'a`b', other_core_option: 'enabled' } });
                assert.strictEqual(g.step, 'asking');
                await until('the game', () => g.step === 'ready', 400);
                assert.deepStrictEqual([view.info.ok, view.info.rate, view.info.resumed, view.info.discs, view.info.w, view.info.h, view.info.card, view.info.gl], [true, 48000, false, 1, 320, 240, -1, '']);
                // what the emulator is started with: the library's system folder (the BIOS is in it), a folder in memory for the game's
                // memory card and a file there for where it is left, no --resume without a place to go on from, the processor drawing
                // (nobody has asked the GPU), only options that are the emulator's with values that are plain, and one card a game
                const m = /^args --system (.+) --game (.+) --saves (.+) --state (.+) --var pcsx2_frameskip=1 --var pcsx2_shared_memory_cards=disabled$/.exec(args());
                assert(m, args());
                assert.deepStrictEqual([m[1], m[2], path.dirname(m[3]), path.dirname(m[4])], [path.join(lib, 'system'), path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.cue'), path.join(shm, 'clucraft-ps2'), path.join(shm, 'clucraft-ps2')]);
                assert(/^cards-\d+-\d+$/.test(path.basename(m[3])) && /^state-\d+-\d+$/.test(path.basename(m[4])), args());
                assert.deepStrictEqual(cards().map((f) => path.basename(f)), ['Alpha Quest.ps2'], 'the emulator\'s own card, named after the game\'s file, in memory');
                await sleep(200);
                assert.strictEqual(view.pics, 0, 'pictures before the app let the game run');
                g.pad(2, PAD.CROSS | PAD.UP, 12000, -8000, 300, -32768);
                g.sound(true);
                g.run(true);
                await until('pictures with the pad in them', () => view.last && view.last.buttons === (PAD.CROSS | PAD.UP));
                assert.deepStrictEqual(view.last, { w: 320, h: 240, bytes: 320 * 240 * 4, buttons: PAD.CROSS | PAD.UP, kind: 2, lx: 46, ly: 224, rx: 1, ry: 128, disc: 0 });
                await until('sound', () => view.snd >= 2940);
                await until('the figures of a second', () => view.figures.length >= 1);
                assert(view.figures[0].run === 1 && view.figures[0].want === 60 && view.figures[0].hot === 0 && Array.isArray(view.figures[0].th), JSON.stringify(view.figures[0]));
                assert.deepStrictEqual(service.status().game, { on: true, id: 'car/Alpha Quest', name: 'Alpha Quest' });
                g.pad(1, PAD.LEFT, 0, 0, 0, 0);
                g.pad(1, PAD.LEFT, 0, 0, 0, 0);
                await until('a pad of the first kind', () => view.last.kind === 1 && view.last.buttons === PAD.LEFT);
                assert.strictEqual(lines(coreLog).filter((l) => /^P /.test(l)).length, 2, 'the pad is sent when it is another than before');
            });
            await check('play: a blank memory card is not kept; what the game saves on it is in the library a moment later, packed, written beside the old one and then in its place', async () => {
                await sleep(500);
                assert(!fs.existsSync(card), 'a card nothing was saved on was kept');
                g.pad(2, PAD.START | PAD.SELECT, 0, 0, 0, 0);
                // (the helper that packs it puts the card in place, then ends, and then the loader says so)
                await until('the memory card in the library', () => fs.existsSync(card) && said.some((l) => /^card: Alpha Quest's memory card is kept$/.test(l)), 400);
                const kept = zlib.gunzipSync(fs.readFileSync(card));
                assert(kept.length === G.CARD_SIZE && G.isCard(kept, kept.length) && kept[70000] > 0 && fs.statSync(card).size < 100000, 'the card as it is kept');
                assert(said.some((l) => /^card: Alpha Quest's memory card is kept$/.test(l)) && !fs.readdirSync(path.join(lib, 'saves')).some((f) => /\.part$/.test(f)), said.slice(-5).join(' | '));
                // saved again: another card takes its place; left alone, it is not written again
                const before = fs.statSync(card).mtime.getTime(), keeps = () => said.filter((l) => /memory card is kept$/.test(l)).length, n = keeps();
                g.pad(2, 0, 0, 0, 0, 0);
                await sleep(700);
                assert.deepStrictEqual([keeps(), fs.statSync(card).mtime.getTime()], [n, before], 'a card that has not changed was written again');
            });
            await check('play: the head unit\'s temperature is in the log with the game\'s pace; too hot, the game is held until it has cooled', async () => {
                await until('a reading in the log', () => said.some((l) => /^game: 54 C; pace \d+\.0 of 60\.00 a second/.test(l)), 400);
                if (process.platform === 'win32') return;                 // (no way to tell a program there)
                put(path.join(tmp, 'hwmon', 'hwmon0', 'temp1_input'), '96000\n');
                await until('the game held', () => lines(coreLog).indexOf('hot') >= 0 && said.some((l) => /^game: 96 C is too hot: Alpha Quest is held until it is 85 C$/.test(l)), 400);
                await until('the app told', () => view.figures.length && view.figures[view.figures.length - 1].hot === 1, 400);
                put(path.join(tmp, 'hwmon', 'hwmon0', 'temp1_input'), '90000\n');
                await sleep(900);
                assert(lines(coreLog).indexOf('cool') < 0, 'it went on before it had cooled enough');
                put(path.join(tmp, 'hwmon', 'hwmon0', 'temp1_input'), '84000\n');
                await until('the game going on', () => lines(coreLog).indexOf('cool') >= 0 && said.some((l) => /^game: cooled to 84 C: Alpha Quest goes on$/.test(l)), 400);
                put(path.join(tmp, 'hwmon', 'hwmon0', 'temp1_input'), '54000\n');
            });
            await check('play: where the game is is saved when the app asks; an option changed is told, once; held, it makes no pictures; left, its place is packed into the library as the one place kept', async () => {
                g.save();
                await until('the state, in memory', () => inMemory().some((f) => /state-\d+-\d+$/.test(f)));
                assert(!fs.existsSync(state), 'where a game is is not written to the disk while it runs');
                g.vars({ pcsx2_frameskip: '1' });
                g.vars({ pcsx2_frameskip: '0', pcsx2_ee_cycle_rate: '-1' });
                g.vars({ pcsx2_frameskip: '0', pcsx2_ee_cycle_rate: '-1' });
                g.sound(false); g.sound(false);
                g.reset();
                g.run(false);
                await until('the emulator hearing all of it', () => lines(coreLog).indexOf('R 0') >= 0);
                const told = lines(coreLog).filter((l) => /^[VAXS]( |$)/.test(l));
                assert.deepStrictEqual(told, ['A 1', 'S', 'V pcsx2_frameskip=0', 'V pcsx2_ee_cycle_rate=-1', 'A 0', 'X']);
                await sleep(150);
                const n = view.pics;
                await sleep(250);
                assert.strictEqual(view.pics, n, 'pictures of a held game');
                await g.stop(true);
                assert.deepStrictEqual([g.step, view.ends, lines(coreLog).indexOf('Q 1') >= 0], ['ended', [null], true], 'asked to leave, its end is no error');
                await until('the loader knowing it ended', () => service.status().game.on === false);
                await until('its place in the library, and nothing left in memory', () => fs.existsSync(state) && fs.existsSync(lastFile) && !inMemory().length, 400);
                assert.deepStrictEqual([JSON.parse(fs.readFileSync(lastFile, 'utf8')), typeof JSON.parse(zlib.gunzipSync(fs.readFileSync(state)).toString()).frame], [{ game: 'Alpha Quest' }, 'number']);
                library.refresh();
                await until('the list saying what is kept', () => library.games[0].state && library.games[0].card);
            });
            await check('play: the game goes on where it was left, with its memory card, or from its beginning with "Start over"; a game of several discs is told which one to put in', async () => {
                Object.assign(view, { info: null, ends: [], discs: [] });
                g = game();
                g.start('car/Alpha Quest', { resume: true, vars: {} });
                await until('the game', () => g.step === 'ready', 400);
                assert(view.info.resumed === true && view.info.card > 0 && / --resume /.test(args()), args() + ' ' + JSON.stringify(view.info));
                // (what was unpacked for the emulator to read is given back once it has read it)
                await until('the unpacked place gone from memory', () => !inMemory().some((f) => /state-/.test(f)), 400);
                await g.stop(false);
                assert(lines(coreLog).indexOf('Q 0') >= 0);
                await until('the loader knowing it ended', () => service.status().game.on === false);
                g = game();
                g.start('car/Alpha Quest', { resume: false });
                await until('the game', () => g.step === 'ready', 400);
                assert(view.info.resumed === false && view.info.card > 0 && !/--resume/.test(args()), args());
                await g.stop(true);
                await until('the loader knowing it ended', () => service.status().game.on === false);
                g = game();
                g.start('car/Listed', { resume: true });
                await until('the game', () => g.step === 'ready', 400);
                assert.deepStrictEqual([view.info.discs, view.info.disc, view.info.resumed, view.info.card], [2, 0, false, -1], 'another game: not the one whose place is kept, and a card of its own');
                g.disc(1);
                await until('the disc', () => view.discs.length === 1);
                assert.deepStrictEqual([view.discs[0], g.info.disc, lines(coreLog).indexOf('C 1') >= 0], [{ disc: 1, discs: 2 }, 1, true]);
                await g.stop(true);
                assert.deepStrictEqual(view.ends, [null, null, null]);
                await until('the place kept being this game\'s now', () => { try { return JSON.parse(fs.readFileSync(lastFile, 'utf8')).game === 'Listed'; } catch (e) { return false; } }, 400);
                library.refresh();
                await until('the list saying whose place is kept', () => library.games[1].state && !library.games[0].state && library.games[0].card);
            });
            await check('play: for an app whose renderer shows video the pictures go into a frame file in memory and none comes through the app; the picture\'s shape is told like an option', async () => {
                await until('the loader free', () => service.status().game.on === false, 400);
                const ff = path.join(shm, 'mgu-video-clucraft-ps2');
                g = game();
                const before = view.pics;
                g.start('car/Alpha Quest', { resume: false, video: true, vars: { ps2_shape: '960x720', ps2_other: '1' } });
                await until('the game', () => g.step === 'ready', 400);
                assert.strictEqual(g.frames, ff, 'the app is not told the file');
                assert(new RegExp(' --frames ' + ff.replace(/[\\.]/g, '\\$&') + ' --var ps2_shape=960x720 --var pcsx2_shared_memory_cards=disabled$').test(args()), args());
                g.pad(2, 0, 0, 0, 0, 0);
                g.run(true);
                await until('pictures in the file', () => fs.existsSync(ff) && /^frame \d+/.test(fs.readFileSync(ff, 'utf8')), 400);
                g.vars({ ps2_shape: '1280x720' });
                await until('the shape told', () => lines(coreLog).some((l) => l === 'V ps2_shape=1280x720'), 400);
                await sleep(200);
                assert.strictEqual(view.pics, before, 'pictures still came through the app');
                await g.stop(false);
                await until('the loader knowing it ended', () => service.status().game.on === false && !fs.existsSync(ff), 400);
                // an app that does not say so gets its pictures as before
                g = game();
                g.start('car/Alpha Quest', { resume: false });
                await until('the game', () => g.step === 'ready', 400);
                assert(g.frames === null && !/--frames/.test(args()), args());
                await g.stop(false);
            });
            await check('play: a game that is not in the list is not started, nor a PlayStation disc, and the app says why; a second game ends the first; forgetting a game\'s place keeps its card', async () => {
                Object.assign(view, { info: null, ends: [] });
                const none = game();
                none.start('car/../../etc/passwd', { resume: true });
                await until('the refusal', () => none.step === 'ended');
                assert.deepStrictEqual(view.ends, ['That game is no longer there']);
                const old = game();
                old.start('usb/STICK/PS2/Old Game.iso', { resume: true });
                await until('the refusal', () => old.step === 'ended');
                assert(/PlayStation disc, not a PlayStation 2 one: the PS1 app plays it/.test(view.ends[1]), view.ends[1]);
                const lost = new Game({ socket: sock('no-loader'), log, onEnd: (why) => view.ends.push(why) });
                lost.start('car/Listed', {});
                await until('no loader', () => lost.step === 'ended');
                assert(/needs the PS2 game loader/.test(view.ends[2]), view.ends[2]);
                view.ends = [];
                const first = game(), second = new Game({ socket: sock('games'), log });
                first.start('car/Listed', { resume: false });
                await until('the first game', () => first.step === 'ready', 400);
                second.start('car/Alpha Quest', { resume: false });
                await until('the second game, and the first one\'s end', () => second.step === 'ready' && first.step === 'ended', 400);
                assert(view.ends.length === 1 && said.some((l) => /is ended: another game is started/.test(l)), JSON.stringify(view.ends));
                // On a head unit (and any Linux) the emulator is asked to go: it writes where the game is and says
                // goodbye, which is no error to show. On Windows it can only be cut off.
                if (process.platform === 'win32') assert(view.ends[0] !== null, 'cut off without a word');
                else assert.strictEqual(view.ends[0], null);
                await second.stop(true);
                await until('the loader knowing it ended', () => service.status().game.on === false);
                await until('the place kept being the second game\'s', () => { try { return JSON.parse(fs.readFileSync(lastFile, 'utf8')).game === 'Alpha Quest' && !inMemory().length; } catch (e) { return false; } }, 400);
                const a = await new Promise((resolve) => ask(sock('games'), { cmd: 'forget', id: 'car/Alpha Quest' }, (e, m2) => resolve(m2 || { error: e })));
                assert.deepStrictEqual([a.ok, a.forgotten, fs.existsSync(state), fs.existsSync(lastFile), fs.existsSync(card)], [true, true, false, false, true], JSON.stringify(a));
            });
            await check('play: without a BIOS no game is started, and the app is told what to do about it', async () => {
                Object.assign(view, { info: null, ends: [] });
                const kept = fs.readFileSync(path.join(G.biosDir(lib), 'scph70012.bin'));
                fs.unlinkSync(path.join(G.biosDir(lib), 'scph70012.bin'));
                try {
                    const none = game();
                    none.start('car/Alpha Quest', { resume: false });
                    await until('the refusal', () => none.step === 'ended');
                    assert(/No PlayStation 2 BIOS is here yet\. Put your own console's BIOS file in a folder "ps2\/bios" on the USB stick, or send it from a phone/.test(view.ends[0]), view.ends[0]);
                    library.refresh();
                    await until('the list without a BIOS', () => library.bios.length === 0);
                } finally { put(path.join(G.biosDir(lib), 'scph70012.bin'), kept); }
            });
        } finally { service.stop(0); }
        await check('play: an emulator that does not run on this machine is found out before a game is tried, and the app is told why', async () => {
            const said2 = [];
            const broken = loader.service.createService({ listen: sock('broken'), library: lib, media, builtIn: BUILT_IN, nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null,
                coreEnv: { FAKE_CORE_CHECK_FAILS: 'this processor has no SSE4.2' }, log: (s) => said2.push(s) });
            const l2 = new Library({ socket: sock('broken'), dataDir: path.join(tmp, 'appdata'), log });
            try {
                await until('the emulator\'s word of itself', () => { l2.refresh(); return l2.check !== null; });
                assert.strictEqual(l2.check, 'failed: ps2-core: this processor has no SSE4.2');
                assert(said2.some((l) => /^core: self-check FAILED: /.test(l)), said2.join(' | '));
            } finally { broken.stop(0); }
        });
    }

    /* ---------- a USB gamepad, from the program that reads it to the app (a stand-in for that program: test/fake-usbpipe.js) ---------- */
    {
        /** an Xbox pad's report: its buttons (two bytes), triggers (0 to 1023) and both sticks */
        const report = (b4, b5, lt, rt, x, y, rx, ry) => { const d = Buffer.alloc(18); d[0] = 0x20; d[3] = 0x0e; d[4] = b4; d[5] = b5; d.writeUInt16LE(lt || 0, 6); d.writeUInt16LE(rt || 0, 8);
            d.writeInt16LE(x || 0, 10); d.writeInt16LE(y || 0, 12); d.writeInt16LE(rx || 0, 14); d.writeInt16LE(ry || 0, 16); return d; };
        const padLog = path.join(tmp, 'pad.log');
        // the pad, once switched on: A; left on the D-pad; the left stick right with X; both triggers and the right
        // stick up and left; Menu; nothing; the Xbox button, which wants an answer; then it waits to be pulled out
        const does = [report(0x10, 0), report(0, 0x04), report(0x40, 0, 0, 0, 30000, 0), report(0, 0, 1023, 400, 0, 0, -32768, 32767), report(0x04, 0), report(0, 0)].map((b) => b.toString('hex')).concat(['07302a02015b', 'pulled']).join(',');
        const dev = { kind: 'gip', node: '/dev/bus/usb/001/004', iface: 0, epIn: 0x82, epOut: 0x02, packet: 64, vid: 0x045e, pid: 0x02ea, name: 'Controller' };
        const padSaid = [], seen = [], own = [];
        let plugged = false;
        const padService = loader.service.createService({ listen: sock('pad'), nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null, padScanMs: 40, padFind: () => (plugged ? [dev] : []),
            padPipe: [process.execPath, path.join(ROOT, 'test', 'fake-usbpipe.js'), padLog, does], padEnv: process.env, log: (s) => padSaid.push(s) });
        const pad = new Pad({ socket: sock('pad'), log, onChange: () => seen.push([pad.mask, pad.lx, pad.ly, pad.rx, pad.ry].join(' ')), onButtons: (b) => own.push(b) });
        try {
            await check('gamepad: the app asks while its screen shows; an Xbox pad plugged in then is switched on, and its buttons, triggers and sticks are the PlayStation 2 pad\'s in the app', async () => {
                pad.start();
                await until('the loader\'s answer', () => padService.status().pad.on === true);
                await sleep(150);
                assert(pad.name === null && !seen.length && !lines(padLog).length, 'no pad is plugged in yet');
                plugged = true;
                await until('its buttons', () => seen.length >= 6);
                assert.deepStrictEqual(seen.slice(0, 6), [PAD.CROSS + ' 0 0 0 0', PAD.LEFT + ' 0 0 0 0', PAD.SQUARE + ' ' + 117 * 258 + ' 0 0 0', (PAD.L2 | PAD.R2) + ' 0 0 -32768 -32766', PAD.START + ' 0 0 0 0', '0 0 0 0 0']);
                assert.deepStrictEqual(own.slice(0, 6), [XPAD.A, XPAD.LEFT, XPAD.RIGHT | XPAD.X, 0, XPAD.START, 0], 'the pad\'s own buttons, for the tabs: the left stick is the D-pad there');
                assert.deepStrictEqual([pad.name, pad.kind, pad.sony], ['Controller', 'gip', false]);
                const log0 = lines(padLog);
                assert.strictEqual(log0[0], 'args /dev/bus/usb/001/004 0 82 2 64', 'what the program is started with');
                assert.deepStrictEqual(log0.slice(1, 5), ['out 0520000100', 'out 0520010f06', 'out 0a200203000114', 'out 062003020100'], 'what switches the pad on');
                await until('the Xbox button in the app', () => own.indexOf(XPAD.GUIDE) >= 0);
                assert(wantsOut(own[own.length - 1]) && seen.length === 6, 'the Xbox button is the way out of a game, and no button of the game\'s');
                assert.strictEqual(padService.status().page.open, false, 'a gamepad opens no page and no port');
            });
            await check('gamepad: pulled out, it is gone for the app and everything it held is let go; the screen going lets go of the pad', async () => {
                plugged = false;
                fs.writeFileSync(padLog + '.pull', '');
                await until('the pad gone', () => lines(padLog).indexOf('gone') >= 0 && pad.name === null && padService.status().pad.name === null);
                assert(padSaid.some((l) => /gamepad: unplugged/.test(l)), padSaid.join(' | '));
                fs.unlinkSync(padLog + '.pull');
                plugged = true;
                await until('the pad again', () => lines(padLog).filter((l) => /^args /.test(l)).length === 2 && seen.length >= 7);
                assert.strictEqual(seen[6], PAD.CROSS + ' 0 0 0 0');
                pad.stop();
                assert.strictEqual(seen[seen.length - 1], '0 0 0 0 0', 'a button held when the screen goes is let go');
                await until('the loader letting go', () => padService.status().pad.on === false && lines(padLog).indexOf('end') >= 0);
            });
        } finally {
            pad.stop();
            padService.stop(0);
        }
    }

    /* ---------- a PlayStation 5 pad (DualSense) on a cable: found on the bus, its report read, and through the loader to the app ---------- */
    {
        const F = loader.pad.PAD_FULL;
        /** a DualSense's report: both sticks and the triggers (0 to 255), then its three bytes of buttons (the first with the D-pad's number, 8 for nothing) */
        const report = (lx, ly, rx, ry, l2, r2, b8, b9, b10) => { const d = Buffer.alloc(64); d[0] = 0x01; d[1] = lx; d[2] = ly; d[3] = rx; d[4] = ry; d[5] = l2 || 0; d[6] = r2 || 0; d[7] = 0x5a; d[8] = b8; d[9] = b9 || 0; d[10] = b10 || 0; return d; };
        const still = (b8, b9, b10) => report(128, 128, 128, 128, 0, 0, b8, b9, b10);
        const dev = { kind: 'dualsense', node: '/dev/bus/usb/001/005', iface: 3, epIn: 0x84, epOut: 0x03, packet: 64, vid: 0x054c, pid: 0x0ce6, name: 'DualSense Wireless Controller' };
        await check('ps5 pad: found on the USB bus by its buttons\' interface, its headset\'s left alone; an Xbox pad is found as before; a pad a driver has, a keyboard and another Sony device are not taken', () => {
            // what sysfs lists: the files' texts, the folders' entries, and which interfaces a kernel driver has
            const files = {}, dirs = {}, driven = {}, SYS = '/sys/bus/usb/devices';
            const usb = (name, bus, num, vid, pid, product) => { const d = SYS + '/' + name; files[d + '/busnum'] = String(bus); files[d + '/devnum'] = String(num); files[d + '/idVendor'] = vid; files[d + '/idProduct'] = pid; files[d + '/product'] = product; };
            const iface = (name, cls, sub, proto, num, eps, driver) => {
                const d = SYS + '/' + name;
                files[d + '/bInterfaceClass'] = cls; files[d + '/bInterfaceSubClass'] = sub; files[d + '/bInterfaceProtocol'] = proto; files[d + '/bInterfaceNumber'] = num;
                dirs[d] = eps.map((e) => 'ep_' + e[0]).concat(['bInterfaceClass', 'uevent']);
                eps.forEach((e) => { files[d + '/ep_' + e[0] + '/bEndpointAddress'] = e[0]; files[d + '/ep_' + e[0] + '/bmAttributes'] = e[1]; files[d + '/ep_' + e[0] + '/wMaxPacketSize'] = '0040'; });
                if (driver) driven[d + '/driver'] = true;
            };
            const INT = '03', ISO = '09';
            // a DualSense: a headset's three interfaces (USB audio), then its buttons with an interrupt endpoint each way
            usb('1-1', 1, 5, '054c', '0ce6', 'DualSense Wireless Controller');
            iface('1-1:1.0', '01', '01', '00', '00', []); iface('1-1:1.1', '01', '02', '00', '01', [['01', ISO]]); iface('1-1:1.2', '01', '02', '00', '02', [['82', '05']]);
            iface('1-1:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]]);
            // an Xbox pad: its buttons, and its headset's interface
            usb('1-2', 1, 6, '045e', '02ea', 'Controller');
            iface('1-2:1.0', 'ff', '47', 'd0', '00', [['02', INT], ['82', INT]]); iface('1-2:1.1', 'ff', '47', 'd0', '01', [['03', ISO], ['83', ISO]]);
            // a keyboard; a Sony pad that is not on the list; a DualSense Edge behind a hub; one a kernel driver has (a PC)
            usb('1-3', 1, 7, '046d', 'c31c', 'USB Keyboard'); iface('1-3:1.0', '03', '01', '01', '00', [['81', INT], ['01', INT]]);
            usb('1-4', 1, 9, '054c', '09cc', 'Wireless Controller'); iface('1-4:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]]);
            usb('2-1.2', 2, 8, '054c', '0df2', 'DualSense Edge Wireless Controller'); iface('2-1.2:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]]);
            usb('2-2', 2, 11, '054c', '0ce6', 'DualSense Wireless Controller'); iface('2-2:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]], true);
            const names = Object.keys(dirs).map((d) => d.slice(SYS.length + 1)).concat(['usb1', '1-1', '1-0:1.0']);
            const io = { list: (d) => (d === SYS ? names : dirs[d] || []), read: (f) => (f in files ? files[f] : null), has: (f) => !!driven[f] };
            assert.deepStrictEqual(loader.pad.find({ sys: SYS, dev: '/dev/bus/usb', io }), [
                dev,
                { kind: 'gip', node: '/dev/bus/usb/001/006', iface: 0, epIn: 0x82, epOut: 0x02, packet: 64, vid: 0x045e, pid: 0x02ea, name: 'Controller' },
                { kind: 'dualsense', node: '/dev/bus/usb/002/008', iface: 3, epIn: 0x84, epOut: 0x03, packet: 64, vid: 0x054c, pid: 0x0df2, name: 'DualSense Edge Wireless Controller' }]);
        });
        await check('ps5 pad: its report is read as the kernel\'s driver has it: every button in its place, the D-pad\'s eight ways, the sticks from end to end, the triggers; the PS button is the way out; nothing is sent to it', () => {
            const ds = new loader.pad.DualSense(), b = (d) => ds.packet(d);
            assert.deepStrictEqual(ds.start(), [], 'it tells its buttons unasked');
            // byte 8: Square, Cross, Circle, Triangle above the D-pad's number; byte 9: L1, R1, (L2, R2,) Create, Options, L3, R3
            [[0x18, 0, F.X], [0x28, 0, F.A], [0x48, 0, F.B], [0x88, 0, F.Y], [8, 0x01, F.L], [8, 0x02, F.R], [8, 0x10, F.SELECT], [8, 0x20, F.START], [8, 0x40, F.LS], [8, 0x80, F.RS]]
                .forEach((t) => { const r = b(still(t[0], t[1])); assert.deepStrictEqual([r.buttons, r.state.buttons], [t[2], t[2]], 'bytes ' + t[0].toString(16) + ' ' + t[1].toString(16)); });
            assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 15].map((h) => b(still(h)).buttons),
                [F.UP, F.UP | F.RIGHT, F.RIGHT, F.DOWN | F.RIGHT, F.DOWN, F.DOWN | F.LEFT, F.LEFT, F.UP | F.LEFT, 0, 0], 'the D-pad: 0 is up, then clockwise; 8 and above nothing');
            // the triggers are numbers (their two bits among the buttons say no more, and are not counted)
            let r = b(report(128, 128, 128, 128, 255, 85, 8, 0x0c));
            assert.deepStrictEqual([r.buttons, r.state.lt, r.state.rt, r.state.rt >> 2], [0, loader.pad.TRIGGER_MAX, 341, TRIGGER], 'a third of the way is where the app has L2 and R2');
            // the sticks: left and up are 0 on the pad; told with right and up the greater numbers, from end to end
            r = b(report(0, 0, 255, 255, 0, 0, 8));
            assert.deepStrictEqual([r.state.lx, r.state.ly, r.state.rx, r.state.ry, r.state.buttons, r.buttons], [-32768, 32767, 32767, -32768, 0, F.LEFT | F.UP], 'the left stick is the D-pad too for the tabs, not for the game');
            r = b(still(8));
            assert([r.state.lx, r.state.ly, r.state.rx, r.state.ry].every((v) => (v >> 8) === 0 || (v >> 8) === -1) && r.buttons === 0, 'at rest: ' + JSON.stringify(r.state));
            // the PS button is told as the Xbox button is: among the pad's own buttons, not the game's
            r = b(still(0x28, 0, 0x01));
            assert.deepStrictEqual([r.buttons, r.state.buttons, wantsOut(r.buttons), toPs2(r.state.buttons, 0, 0)], [F.A | F.GUIDE, F.A, true, PAD.CROSS]);
            assert.strictEqual(b(still(8, 0, 0x06)).buttons, 0, 'the touchpad pressed and the microphone\'s button are nothing');
            // what is not its report of 64 bytes' beginning is left alone
            const other = still(0x28); other[0] = 0x31;
            assert.deepStrictEqual([b(other), b(Buffer.from([0x01, 128, 128, 128, 128])), b(null)], [{}, {}, {}]);
        });
        const padLog = path.join(tmp, 'ps5.log');
        // the pad, unasked: Cross; left on the D-pad; the left stick right with Square; both triggers and the right
        // stick up and left; Options; nothing; the PS button; then it waits to be pulled out
        const does = ['unasked'].concat([still(0x28), still(6), report(248, 128, 128, 128, 0, 0, 0x18), report(128, 128, 0, 0, 255, 100, 8), still(8, 0x20), still(8), still(8, 0, 0x01)].map((d) => d.toString('hex'))).concat(['pulled']).join(',');
        const padSaid = [], seen = [], own = [];
        let plugged = false;
        const padService = loader.service.createService({ listen: sock('ps5'), nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null, padScanMs: 40, padFind: () => (plugged ? [dev] : []),
            padPipe: [process.execPath, path.join(ROOT, 'test', 'fake-usbpipe.js'), padLog, does], padEnv: process.env, log: (s) => padSaid.push(s) });
        const pad = new Pad({ socket: sock('ps5'), log, onChange: () => seen.push([pad.mask, pad.lx, pad.ly, pad.rx, pad.ry].join(' ')), onButtons: (b) => own.push(b) });
        try {
            await check('ps5 pad: plugged in, the loader reads its buttons\' interface and sends it nothing; its buttons, triggers and sticks are the game\'s own in the app, and the app knows it for a PlayStation 2 pad; pulled out, it is gone', async () => {
                pad.start();
                await until('the loader\'s answer', () => padService.status().pad.on === true);
                plugged = true;
                await until('its buttons', () => seen.length >= 6);
                assert.deepStrictEqual(seen.slice(0, 6), [PAD.CROSS + ' 0 0 0 0', PAD.LEFT + ' 0 0 0 0', PAD.SQUARE + ' ' + 120 * 258 + ' 258 0 0', (PAD.L2 | PAD.R2) + ' 0 0 -32768 -32766', PAD.START + ' 0 0 0 0', '0 0 0 0 0']);
                assert.deepStrictEqual(own.slice(0, 6), [XPAD.A, XPAD.LEFT, XPAD.RIGHT | XPAD.X, 0, XPAD.START, 0], 'the pad\'s own buttons, for the tabs');
                assert.deepStrictEqual([pad.name, pad.kind, pad.sony, padService.status().pad.kind], ['DualSense Wireless Controller', 'dualsense', true, 'dualsense']);
                await until('the PS button in the app', () => own.indexOf(XPAD.GUIDE) >= 0);
                assert(wantsOut(own[own.length - 1]) && seen.length === 6, 'the PS button is the way out of a game, and no button of the game\'s');
                const log0 = lines(padLog);
                assert.strictEqual(log0[0], 'args /dev/bus/usb/001/005 3 84 3 64', 'what the program is started with: the buttons\' interface and its two endpoints');
                assert(!log0.some((l) => /^out /.test(l)), 'nothing is sent to the pad: ' + log0.join(' | '));
                assert(padSaid.some((l) => /gamepad: DualSense Wireless Controller \(054c:0ce6\)/.test(l)), padSaid.join(' | '));
                plugged = false;
                fs.writeFileSync(padLog + '.pull', '');
                await until('the pad gone', () => lines(padLog).indexOf('gone') >= 0 && pad.name === null && padService.status().pad.name === null);
                assert.deepStrictEqual([pad.sony, padService.status().pad.kind], [false, null]);
            });
        } finally {
            pad.stop();
            padService.stop(0);
        }
    }

    /* ---------- a game's sound: the app, the loader and the program that plays it (a stand-in: test/fake-sound.js) ---------- */
    {
        const soundLog = path.join(tmp, 'sound.log'), pcm = () => (fs.existsSync(soundLog + '.pcm') ? fs.readFileSync(soundLog + '.pcm') : Buffer.alloc(0));
        const said = [];
        const service = loader.service.createService({ listen: sock('sound'), nft: null, asSelf: true, exit: false, idleMs: 1e9,
            soundPipe: [process.execPath, path.join(ROOT, 'test', 'fake-sound.js'), soundLog], soundEnv: process.env, soundAgainMs: 30, log: (s) => said.push(s) });
        const states = [];
        const sound = new Sound({ socket: sock('sound'), log, onChange: (s) => states.push(s.step + (s.player ? ' ' + s.player : '')) });
        try {
            await check('sound: the app asks at the emulator\'s 48000 samples a second; what it sends then reaches the program that plays it, whole and in order', async () => {
                assert.strictEqual(sound.write(Buffer.alloc(400, 1)), false, 'sound taken before anybody asked for it');
                sound.start(48000);
                await until('the loader\'s yes', () => sound.ready);
                const sent = [];
                for (let i = 0; i < 20; i++) {
                    const b = Buffer.alloc(2940, i + 1); b.writeUInt32LE(i, 0); sent.push(b); assert(sound.write(b), 'part ' + i + ' not sent'); await sleep(5);
                    // (the stand-in says it waits with the first sound it gets: the second part goes once it has said so)
                    if (!i) await until('the program waiting for the speakers', () => states.indexOf('on waiting') >= 0);
                }
                const all = Buffer.concat(sent);
                await until('all of it', () => pcm().length >= all.length);
                assert(pcm().equals(all), 'what was played is not what was sent');
                await until('playing', () => sound.state.player === 'playing');
                assert.strictEqual(lines(soundLog)[0], 'args ' + loader.sound.DEVICE + ' 48000', 'what the program is started with');
                assert(said.some((l) => /sound: the app sends a game's, 48000 samples a second/.test(l)), said.join(' | '));
                sound.stop();
                await until('the program gone', () => lines(soundLog).indexOf('end') >= 0 && service.status().sound.on === false);
            });
        } finally {
            sound.stop();
            service.stop(0);
        }
    }

    /* ---------- the emulator itself, where this computer can run it ---------- */
    // (test/run.js has the emulator by itself. Here: the loader with the real one behind it, as the app meets it.)
    delete process.env.PS2_CORE;
    const core = loader.core;
    const canRun = core.present() && ((process.platform === 'linux' && process.arch === 'x64') || (process.platform === 'win32' && spawnSync('wsl.exe', ['-e', 'true'], { timeout: 30000, windowsHide: true }).status === 0));
    if (!canRun) console.log('skip the emulator itself: loader/ps2-core is a program for x86-64 Linux (this is ' + process.platform + ' ' + process.arch + (process.platform === 'win32' ? ' without WSL' : '') + ')');
    else {
        const how = core.command([]).how, root = process.platform === 'linux' && process.getuid && process.getuid() === 0;
        const padTest = path.join(BUILT_IN, 'Pad_Test.elf');
        await check('emulator (' + how + '): it says what it is and that it loads here, as the loader asks it; the room in a folder', () => {
            let r = core.ask(['--version'], 30000);
            assert(r.ok && /^ps2-core 1 LRPS2 [0-9a-f]{7,}$/.test(r.out), r.out + r.err);
            r = core.ask(['--check'], 60000);
            assert(r.ok && /^ok ps2-core 1 LRPS2 [0-9a-f]+/.test(r.out.split('\n').pop()), r.out + ' ' + r.err);
            // its options, as core/options.txt lists them for the tests that cannot run it
            r = core.ask(['--options'], 60000);
            assert(r.ok && r.out.replace(/\r/g, '').trim() + '\n' === fs.readFileSync(path.join(ROOT, 'core/options.txt'), 'utf8'), 'core/options.txt is not what "ps2-core --options" prints: write it again');
            // the room in a folder: the disk's free bytes, then what its owner may still store (-1: this disk sets no limit)
            r = core.ask(['--free', { path: tmp }], 30000);
            assert(r.ok && /^\d+ (-1|\d+)$/.test(r.out) && Number(r.out.split(' ')[0]) > 0, 'the room in a folder: ' + r.out + r.err);
            assert(core.ask(['--free', { path: path.join(tmp, 'no-such-folder') }], 30000).ok === false, 'a folder that is not there');
        });
        // A game needs a BIOS, and there is none in this repository: PS2_BIOS=<the owner's own file> switches the rest on.
        // The file is linked into a scratch folder (tools/core.js), never copied, and nothing is written beside it.
        const bios = process.env.PS2_BIOS;
        if (!bios) console.log('skip games played through the loader by the emulator itself: no BIOS named (PS2_BIOS=<file>, the owner\'s own; it is linked, never copied)');
        else {
            const tcore = require(path.join(ROOT, 'tools/core')), sys = tcore.scratch(bios);
            const realLib = path.join(tmp, 'real-library'), realShm = path.join(tmp, 'real-shm'), realMedia = path.join(tmp, 'real-media'), said = [];
            mkdirs(realShm);
            put(path.join(realMedia, 'STICK', 'ps2', 'Pad Disc.iso'), require(path.join(ROOT, 'tools/disc')).image(fs.readFileSync(padTest), 'TEST-00001'));
            const service = loader.service.createService({ listen: sock('real'), library: realLib, media: realMedia, builtIn: BUILT_IN, nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null,
                systemSeen: sys, shm: realShm, frames: false, gpuNode: null, cardLookMs: 500, coreEnv: root ? { PS2_CORE_ALLOW_ROOT: '1' } : {}, log: (l) => said.push(l) });
            const seen = { pics: [], snd: 0, info: null, figures: [], ends: [] };
            const game = () => new Game({ socket: sock('real'), log, onGame: (g) => { seen.info = g; }, onSound: (b) => { seen.snd += b.length; }, onFigures: (t) => seen.figures.push(t), onEnd: (why) => seen.ends.push(why),
                onPicture: (w, h, px) => { let sum = 0; for (let i = 0; i < px.length; i += 16) sum = (sum + px[i] + px[i + 1] * 3 + px[i + 2] * 7) | 0; seen.pics.push({ w, h, bytes: px.length, sum }); } });
            const state = path.join(realLib, 'saves', 'last.state.gz');
            const played = async (id, opts, title) => {
                await until('the loader free', () => service.status().game.on === false, 400);
                seen.pics.length = 0; seen.figures.length = 0; seen.ends.length = 0; seen.snd = 0; seen.info = null;
                const g = game();
                g.start(id, opts);
                await until('the game', () => g.step === 'ready' || g.step === 'ended', 1200);
                assert.strictEqual(g.step, 'ready', title + ' ended: ' + seen.ends.join(' ') + ' | ' + said.slice(-6).join(' | '));
                g.pad(2, 0, 0, 0, 0, 0);
                g.sound(true);
                g.run(true);
                return g;
            };
            try {
                await check('emulator (' + how + '): Pad Test is played through the loader: 60 pictures a second of 640 x 448, sound at 48000, a button that changes the picture, each thread\'s load; its place is kept packed and it goes on from there', async () => {
                    let g = await played('own/Pad_Test.elf', { resume: true, gpu: false }, 'Pad Test');
                    assert.deepStrictEqual([seen.info.ok, seen.info.rate, seen.info.resumed, seen.info.pal], [true, 48000, false, false], JSON.stringify(seen.info));
                    await until('pictures', () => seen.pics.length >= 240, 600);
                    const calm = seen.pics[seen.pics.length - 1];
                    assert.deepStrictEqual([calm.w, calm.h, calm.bytes], [640, 448, 640 * 448 * 4]);
                    g.pad(2, PAD.CROSS | PAD.L1 | PAD.UP, 0, 0, 0, 0);
                    const n = seen.pics.length;
                    await until('pictures with the buttons held', () => seen.pics.length >= n + 30, 400);
                    const lit = seen.pics[seen.pics.length - 1];
                    g.pad(2, 0, 0, 0, 0, 0);
                    const n2 = seen.pics.length;
                    await until('pictures with them let go', () => seen.pics.length >= n2 + 30, 400);
                    const dark = seen.pics[seen.pics.length - 1];
                    assert(lit.sum !== calm.sum && Math.abs(lit.sum - calm.sum) > 3 * Math.abs(dark.sum - calm.sum), 'the held buttons do not show: ' + [calm.sum, lit.sum, dark.sum].join(' '));
                    await until('sound, and the figures of a second', () => seen.snd > 48000 && seen.figures.length >= 3, 400);
                    const t = seen.figures[seen.figures.length - 1];
                    assert(t.run === 1 && t.fps > 50 && t.fps < 70 && t.w === 640 && t.h === 448 && t.hot === 0 && Array.isArray(t.th) && t.th.length >= 1 && t.th[0][0] === 'main', 'not a PlayStation 2\'s 60 frames a second, with each thread\'s load: ' + JSON.stringify(t));
                    console.log('     (' + t.fps + ' of ' + t.want + ' a second, all threads ' + t.cpu + ' hundredths of one of this computer\'s processors, which is no head unit; ' + Math.round(t.kb / 1024) + ' MB)');
                    await g.stop(true);
                    assert.deepStrictEqual(seen.ends, [null]);
                    await until('its place in the library, packed and named as this game\'s', () => fs.existsSync(state) && G.lastOf(realLib) === 'Pad Test' && service.status().game.on === false, 600);
                    const packed = fs.statSync(state).size, whole = zlib.gunzipSync(fs.readFileSync(state)).length;
                    assert(whole > 40e6 && packed < whole / 3 && G.lastOf(realLib) === 'Pad Test', 'where it was left: ' + packed + ' of ' + whole);
                    assert(!fs.readdirSync(path.join(realLib, 'saves')).some((f) => /\.ps2\.gz$/.test(f)), 'a memory card nothing was saved on was kept');
                    g = await played('own/Pad_Test.elf', { resume: true, gpu: false }, 'Pad Test again');
                    assert.strictEqual(seen.info.resumed, true, 'not where it was left: ' + JSON.stringify(seen.info));
                    await until('pictures again', () => seen.pics.length >= 30, 600);
                    await g.stop(false);
                });
                await check('emulator (' + how + '): a disc on a USB stick is played as a game comes: listed with the disc\'s own id, and started by the console\'s BIOS from the disc\'s SYSTEM.CNF', async () => {
                    const list = await new Promise((resolve) => ask(sock('real'), { cmd: 'games' }, (e, m) => resolve(m || { error: e })));
                    assert.deepStrictEqual(list.games.map((g) => [g.id, g.name, g.disc, g.where]), [['usb/STICK/ps2/Pad Disc.iso', 'Pad Disc', 'TEST-00001', 'usb'], ['own/Pad_Test.elf', 'Pad Test', '', 'own']], JSON.stringify(list));
                    const g = await played('usb/STICK/ps2/Pad Disc.iso', { resume: true, gpu: false }, 'Pad Disc');
                    assert.strictEqual(seen.info.resumed, false, 'another game\'s place is not this one\'s');
                    await until('the test program\'s pictures, from the disc', () => seen.pics.length >= 300 && said.some((l) => /Detected PS2 Disc = cdrom0:\\TEST_000\.01;1/.test(l)), 1200);
                    assert(said.some((l) => /^game: Pad Disc \(usb, TEST-00001\), drawn by the processor/.test(l)), said.filter((l) => /^game: /.test(l)).join(' | '));
                    await g.stop(false);
                    await until('the loader knowing it ended', () => service.status().game.on === false, 400);
                    assert.strictEqual(G.lastOf(realLib), 'Pad Test', 'a game left without keeping its place took the place kept');
                });
                // The GPU: where this computer has one the emulator's GPU program can use (through the graphics library, with
                // no device named: a PC has no head unit's render node), the same game with the GPU drawing.
                const gl = core.presentGl() ? core.ask(['--gl-probe'], 60000, { gl: true }) : { ok: false, out: '', err: 'no ps2-core-gl' };
                if (!gl.ok) console.log('skip the GPU drawing: this computer gives the emulator no GPU context (' + String(gl.err || gl.out).trim().split('\n').pop().slice(0, 120) + ')');
                else await check('emulator (' + how + '): the GPU is asked what it gives before it draws anything; then Pad Test with the GPU drawing gives the same picture size and pace (this computer\'s GPU or its stand-in, not the head unit\'s)', async () => {
                    let a = await new Promise((resolve) => ask(sock('real'), { cmd: 'gpu' }, (e, m) => resolve(m || { error: e })));
                    assert.deepStrictEqual([a.ok, a.gpu.there, a.gpu.asked, a.gpu.ok], [true, true, false, false], JSON.stringify(a));
                    const lib2 = new Library({ socket: sock('real'), log });
                    await new Promise((resolve, reject) => lib2.askGpu((e) => (e ? reject(e) : resolve())));
                    assert(lib2.gpu.asked && lib2.gpu.ok && (lib2.gpu.kind === 'core' || lib2.gpu.kind === 'es') && lib2.gpu.says.some((l) => /^EGL: /.test(l)), JSON.stringify(lib2.gpu));
                    assert(fs.existsSync(path.join(realLib, 'gpu.json')) && said.some((l) => /^gpu: enough for the emulator/.test(l)));
                    const g = await played('own/Pad_Test.elf', { resume: false, gpu: true }, 'Pad Test with the GPU');
                    await until('pictures', () => seen.pics.length >= 120 && seen.figures.length >= 2, 1200);
                    const p = seen.pics[seen.pics.length - 1], t = seen.figures[seen.figures.length - 1];
                    assert.deepStrictEqual([p.w, p.h, t.run], [640, 448, 1]);
                    assert(said.some((l) => /^game: Pad Test \(own\), drawn by the GPU \((core|es)\)/.test(l)) && said.some((l) => /^core: ps2-core: GPU: /.test(l)), said.filter((l) => /GPU/.test(l)).join(' | '));
                    console.log('     (' + (said.filter((l) => /^core: ps2-core: GPU: /.test(l)).pop() || '').slice(21, 120) + ': ' + t.fps + ' of ' + t.want + ' a second, all threads ' + t.cpu + ')');
                    await g.stop(false);
                });
            } finally { service.stop(0); await sleep(1500); tcore.drop(sys); }
        }
    }
    process.env.PS2_CORE = STAND_IN;

    /* ---------- the MGU Store: mgu-repo.json and store/ (the Store's docs/PUBLISHING.md, "Repo tree") ---------- */
    const json = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const SEMVER = /^\d+\.\d+\.\d+$/, relPath = (p) => typeof p === 'string' && !!p && !path.isAbsolute(p) && p.split('/').indexOf('..') < 0;
    const spec = json('app/app.json');
    const GAME_FILE = /\.(cue|bin|chd|pbp|iso|img|mdf|mds|ccd|sub|m3u|zip|mcd|state|rom)$/i;
    let entry = null, output = null, members = [];
    await check('play: what a loader that is gone left in memory (a game\'s place, its memory card) is taken away before the first game; what belongs to a loader that still runs, or to nobody, is left', async () => {
        const lib2 = path.join(tmp, 'swept-library'), shm2 = path.join(tmp, 'swept-shm'), mem = path.join(shm2, 'clucraft-ps2'), said2 = [];
        put(path.join(mem, 'state-4000001-3'), Buffer.alloc(1000, 1));
        put(path.join(mem, 'cards-4000001-3', 'Old Game.ps2'), 'card'); put(path.join(mem, 'cards-4000001-3', 'Old Game.ps2.sum'), 'sum');
        put(path.join(mem, 'state-4000002-1'), 'of a loader that runs');
        put(path.join(mem, 'something else'), 'not the loader\'s');
        const service = loader.service.createService({ listen: sock('swept'), library: lib2, media: path.join(tmp, 'no-media'), builtIn: BUILT_IN, nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null,
            systemSeen: 'stand-in', shm: shm2, frames: false, gpuNode: null, alive: (pid) => pid !== 4000001, log: (s) => said2.push(s) });
        try {
            const g = new Game({ socket: sock('swept'), log });
            g.start('own/Pad_Test.elf', { resume: false });
            await until('the game', () => g.step === 'ready' || g.step === 'ended', 400);
            assert.strictEqual(g.step, 'ready', said2.slice(-4).join(' | '));
            await until('what was left to be gone', () => !fs.existsSync(path.join(mem, 'state-4000001-3')) && !fs.existsSync(path.join(mem, 'cards-4000001-3')), 200);
            assert.deepStrictEqual([fs.existsSync(path.join(mem, 'state-4000002-1')), fs.existsSync(path.join(mem, 'something else'))], [true, true]);
            assert.strictEqual(said2.filter((l) => /left in memory by a loader that is gone/.test(l)).length, 2, said2.join(' | '));
            await g.stop(false);
        } finally { service.stop(0); await sleep(300); }
    });
    await check('store: mgu-repo.json lists the app with a build script and a committed output', () => {
        const repo = json('mgu-repo.json');
        assert(repo.schema === 1 && Array.isArray(repo.components) && repo.components.length === 1, 'schema 1 with one component');
        entry = repo.components[0];
        assert.strictEqual(entry.id, spec.id);
        assert(/^[a-z0-9]+_[a-z0-9_]+$/.test(entry.id), 'the id has a prefix of its own: ' + entry.id);
        assert(entry.kind === 'app' && relPath(entry.path), 'kind app and a path in the repository');
        const b = entry.build;
        assert(b && relPath(b.node) && b.python === undefined && fs.existsSync(path.join(ROOT, b.node)), 'build.node names a script in the repository');
        assert(Array.isArray(b.args) && b.args.every((a) => typeof a === 'string') && !b.network && !b.sdk, 'args are strings; no network, no SDK folder');
        // (with "shared", an install downloads the app's folder, these and the script, not the whole repository)
        assert(Array.isArray(b.shared) && b.shared.length && b.shared.every((f) => relPath(f) && fs.existsSync(path.join(ROOT, f))), 'build.shared names files in the repository');
        assert(Array.isArray(entry.mguHmi) && entry.mguHmi.length && entry.mguHmi.every((h) => h === 'ID7' || h === 'ID8'), 'mguHmi');
        assert(Array.isArray(entry.needs) && entry.needs.every((n) => /^[a-z][a-z0-9-]*$/.test(n)), 'needs: capabilities');
        assert(Object.keys(entry.requires).every((k) => k !== entry.id && SEMVER.test(entry.requires[k])), 'requires: ids to x.y.z versions');
    });
    await check('store: store/app.json is this version of the app, with a title, a description and an icon', () => {
        const m = json(path.join(entry.path, 'app.json'));
        assert.strictEqual(m.id, entry.id);
        assert.strictEqual(m.version, spec.version, 'store/ is version ' + m.version + ', app/app.json ' + spec.version + ': run "npm run build:store"');
        assert(SEMVER.test(m.version) && m.title === spec.title && m.description === spec.description && m.description.length > 20);
        const icon = fs.readFileSync(path.join(ROOT, entry.path, 'icon.png'));
        assert(icon.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && icon.length <= 128 << 10, 'icon.png: a PNG of at most 128 KiB');
        assert(icon.readUInt32BE(16) === 140 && icon.readUInt32BE(20) === 140, 'icon.png is 140 x 140');
        assert(icon.equals(fs.readFileSync(path.join(ROOT, 'app/icon.png'))), 'it is the app\'s own icon');
        const fill = (t) => t.replace(/\{id\}/g, entry.id).replace(/\{version\}/g, m.version).replace(/\{dir\}/g, entry.path);
        output = fill(entry.build.output);
        assert(relPath(output) && fs.existsSync(path.join(ROOT, output)), 'the build\'s output ' + output + ' is in the repository');
        assert.deepStrictEqual(fs.readdirSync(path.join(ROOT, entry.path)).filter((f) => /\.tgz$/.test(f)), [path.basename(output)], 'one package in store/');
    });
    await check('store: the package is an OAP package of that id and version, without an SDK, a game, a BIOS or an emulator', () => {
        members = unpack(fs.readFileSync(path.join(ROOT, output)));
        assert(members.length > 50 && members.every((m) => m.name.indexOf('package/') === 0 && m.name.indexOf('..') < 0), 'its files are under package/');
        const bad = members.filter((m) => /node_modules|oap-sdk\/|ps2-core/i.test(m.name) || GAME_FILE.test(m.name) || /\.exe$/i.test(m.name)).map((m) => m.name);
        assert(!bad.length, 'must not be published: ' + bad.join(' '));
        assert(members.every((m) => m.data.length < 2 << 20), 'a file of more than 2 MB in an app without games');
        const pkg = JSON.parse(members.find((m) => m.name === 'package/package.json').data.toString());
        assert(pkg.name === entry.id && pkg.version === spec.version && pkg.main === 'javascript/app.js', pkg.name + '@' + pkg.version);
        assert.deepStrictEqual(pkg.mguHmi, entry.mguHmi);
        assert.strictEqual(pkg.license, 'MIT', 'the app has no emulator in it: what it holds is under one licence');
        const text = (n) => members.find((m) => m.name === 'package/javascript/' + n).data.toString().replace(/\r\n/g, '\n');
        const norm = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
        assert(text('LICENSE') === norm('LICENSE') && text('NOTICE') === norm('NOTICE') && /GNU General Public License/.test(text('NOTICE')) && /LRPS2/.test(text('NOTICE')), 'LICENSE and NOTICE are the repository\'s');
        assert.strictEqual(spawnSync(process.execPath, [path.join(ROOT, 'tools/licenses.js'), '--check']).status, 0, 'a licence text in app/ or loader/ is not what tools/licenses.js writes');
        ['package/rhmiData/application.json', 'package/manifest.json', 'package/permissions.json', 'package/javascript/kit/mgu.js'].forEach((n) => assert(members.some((m) => m.name === n), n + ' is missing'));
        // the head unit generates the oap-sdk module for a package whose javascript asks for it and ships none
        assert(/require\(['"]oap-sdk['"]\)/.test(members.find((m) => m.name === 'package/javascript/kit/mgu.js').data.toString()));
    });
    await check('store: the package holds this app/ (else: npm run build:store)', () => {
        const inPkg = (n) => { const m = members.find((x) => x.name === 'package/javascript/' + n); assert(m, n + ' is not in the package'); return m.data; };
        const mine = fs.readdirSync(path.join(ROOT, 'app')).filter((f) => /\.js$/.test(f) || f === 'LICENSE' || f === 'NOTICE');
        assert(mine.length >= 18 && ['tabs.js', 'covers.js', 'png.js', 'cards.js', 'addpage.js'].every((f) => mine.indexOf(f) >= 0), 'app/ has only ' + mine.join(' '));
        mine.forEach((f) => assert(inPkg(f === 'main.js' ? 'app.js' : f).equals(fs.readFileSync(path.join(ROOT, 'app', f))), 'app/' + f + ' changed since the package was built'));
        const rt = JSON.parse(inPkg('kit/app-spec.json').toString());
        ['id', 'title', 'version', 'screens', 'settings', 'config'].forEach((k) => assert.deepStrictEqual(rt[k], spec[k], 'app/app.json "' + k + '" changed since the package was built'));
    });
    await check('store: the PS2 game loader is listed as a tool the Store can pack: its files and units are there, the emulator and its licences among them', () => {
        const repo = json('mgu-repo.json');
        assert(Array.isArray(repo.tools) && repo.tools.length === 1, 'one tool');
        const tool = repo.tools[0], c = json(path.join(tool.path, 'component.json'));
        assert(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(tool.id) && tool.id !== spec.id && relPath(tool.path) && tool.build === undefined, 'its entry');
        assert(c.id === tool.id && c.kind === 'tool' && SEMVER.test(c.version) && c.build === undefined, 'component.json names ' + tool.id + ', a tool with a version and no build step');
        assert.strictEqual(c.version, loader.service.VERSION, 'the service says another version than component.json');
        assert(tool.optional === true && tool.uninstallable === true && Array.isArray(tool.mguHmi), 'optional, removable, for named head units');
        assert(Object.keys(c.requires).every((k) => k !== c.id && SEMVER.test(c.requires[k])) && c.requires['mgu-deploy'], 'requires the deploy tool its "deactivate" needs');
        const inFolder = (rel) => relPath(rel) && fs.existsSync(path.join(ROOT, tool.path, rel));
        c.files.forEach((f) => assert(relPath(f.path) && /^[0-7]{3,4}$/.test(f.mode) && inFolder(f.from || f.path), 'file ' + JSON.stringify(f)));
        c.units.forEach((u) => assert(/^[A-Za-z0-9@_.-]+\.(service|socket)$/.test(u.name) && inFolder(u.from || u.name), 'unit ' + JSON.stringify(u)));
        const paths = c.files.map((f) => f.path), units = c.units.map((u) => u.name);
        // every .js the service loads is installed with it, and every licence text beside it
        fs.readdirSync(path.join(ROOT, tool.path)).filter((f) => /\.js$/.test(f) || /^(LICENSE|COPYING|NOTICE)/.test(f)).forEach((f) => assert(paths.indexOf(f) >= 0, f + ' is not among the files'));
        assert(paths.indexOf(c.check[0]) >= 0 && c.deactivate[0] === 'node' && paths.indexOf(c.deactivate[1]) >= 0, 'check and deactivate are files of the tool');
        c.enable.forEach((e) => assert(units.indexOf(e.unit) >= 0, 'enabled: ' + e.unit));
        c.restart.forEach((u) => assert(units.indexOf(u) >= 0, 'restarted: ' + u));
        // a program of the tool's that crashes must not take the head unit with it: each is named
        ['ps2-core', 'ps2-core-gl', 'ps2-usbpipe', 'ps2-sound'].forEach((p) => { assert(c.crashNames.indexOf(p) >= 0, p + ' is not among crashNames'); assert(c.files.some((f) => f.path === p && f.mode === '0755'), p + ' is not installed as a program'); });
        // the units run what the Store installs, where it installs it
        const unitText = (n) => fs.readFileSync(path.join(ROOT, tool.path, c.units.find((u) => u.name === n).from), 'utf8');
        const svc = unitText(tool.id + '.service'), sockUnit = unitText(tool.id + '.socket');
        ['service.js', 'cleanup.js'].forEach((f) => assert(svc.indexOf('/var/opt/' + tool.id + '/current/' + f) >= 0, 'the service unit runs ' + f));
        assert(/^LimitCORE=1$/m.test(svc) && !/^WantedBy=/m.test(svc), 'the service: no core files, and not started at boot');
        const SOCKET = require(path.join(ROOT, 'app/phone')).SOCKET;
        assert(sockUnit.indexOf('ListenStream=' + SOCKET) >= 0 && /^SocketMode=0600$/m.test(sockUnit), 'the socket is the one the app asks at, root\'s alone until sockgroup.js opens it to the app');
        ['app/library', 'app/game', 'app/pad', 'app/sound'].forEach((m) => assert.strictEqual(require(path.join(ROOT, m)).SOCKET, SOCKET, m + ' asks at another socket'));
        assert.strictEqual(spec.config.loaderSocket, SOCKET);
        assert.strictEqual(G.APP, spec.id, 'the loader looks for another app');
        // the four programs: for the head unit's processor, and the two that need no library of the head unit's need none
        const elf = (name) => { const b = fs.readFileSync(path.join(ROOT, tool.path, name));
            assert(b.slice(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && b[4] === 2 && b[5] === 1 && b.readUInt16LE(18) === 0x3e, name + ' is not a 64-bit x86 Linux program');
            const heads = b.readUInt32LE(32), headSize = b.readUInt16LE(54), headCount = b.readUInt16LE(56), kinds = [];
            for (let i = 0; i < headCount; i++) kinds.push(b.readUInt32LE(heads + i * headSize));
            return { size: b.length, needsLoader: kinds.indexOf(3) >= 0 }; };
        assert.strictEqual(elf('ps2-core').needsLoader, false, 'ps2-core needs libraries of the head unit\'s: build it with core/build.js (static, musl)');
        // (the emulator with the GPU's renderer uses the head unit's own C library and graphics libraries, through the
        // one loader the head unit has: /lib/ld-linux-x86-64.so.2, there being no /lib64 on it)
        const gl = fs.readFileSync(path.join(ROOT, tool.path, 'ps2-core-gl'));
        assert.strictEqual(elf('ps2-core-gl').needsLoader, true, 'ps2-core-gl: build it with core/build.js --gl');
        assert(gl.indexOf('/lib/ld-linux-x86-64.so.2\0') > 0 && gl.indexOf('/lib64/ld-linux') < 0 && gl.indexOf('libEGL.so.1\0') > 0 && gl.indexOf('libgbm.so.1\0') > 0, 'ps2-core-gl: its loader, and the libraries it opens by name');
        assert.strictEqual(elf('ps2-usbpipe').needsLoader, false, 'ps2-usbpipe needs libraries: build it with tools/build-usbpipe.js');
        assert.strictEqual(elf('ps2-sound').needsLoader, true, 'ps2-sound reaches the head unit\'s sound library through the C library\'s loader');
        // the test program is one, and nothing else is in the loader's games folder
        assert.deepStrictEqual(fs.readdirSync(BUILT_IN), ['Pad_Test.elf']);
        const padTest = fs.readFileSync(path.join(BUILT_IN, 'Pad_Test.elf'));
        // (a PlayStation 2 program: a 32-bit MIPS ELF, little-endian)
        assert(padTest.slice(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && padTest[4] === 1 && padTest[5] === 1 && padTest.readUInt16LE(18) === 8 && padTest.length < 1 << 20 && G.refuse('Pad_Test.elf', padTest.slice(0, 64), false) === null &&
            paths.indexOf('games/Pad_Test.elf') >= 0, 'Pad_Test.elf: build it with tools/build-padtest.js');
        // the emulator's licences, as its source carries them
        assert(/GNU GENERAL PUBLIC LICENSE\s+Version 3/.test(fs.readFileSync(path.join(ROOT, tool.path, 'COPYING.GPL-3'), 'utf8')) && /Version 2, June 1991/.test(fs.readFileSync(path.join(ROOT, tool.path, 'COPYING.GPL-2'), 'utf8')) &&
            /LESSER GENERAL PUBLIC LICENSE\s+Version 3/.test(fs.readFileSync(path.join(ROOT, tool.path, 'COPYING.LGPL-3'), 'utf8')) && /Academic Free License/.test(fs.readFileSync(path.join(ROOT, tool.path, 'LICENSE.AFL-2.0'), 'utf8')));
        assert(!fs.existsSync(path.join(ROOT, tool.path, 'COPYING.LGPL-2.1')) && !fs.existsSync(path.join(ROOT, tool.path, 'LICENSE.libchdr')), 'a licence text of the PS1 emulator\'s parts, which are not in this one');
        assert.strictEqual(c.license, 'GPL-3.0-or-later');
    });
    await check('store: the on-unit build passes with only the files an install downloads, and says what is wrong without the package', () => {
        const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'ps2-store-'));
        const copyIn = (rel) => {
            const from = path.join(ROOT, rel), to = path.join(copy, rel);
            if (fs.statSync(from).isDirectory()) { mkdirs(to); fs.readdirSync(from).forEach((f) => copyIn(rel + '/' + f)); return; }
            mkdirs(path.dirname(to));
            fs.writeFileSync(to, fs.readFileSync(from));
        };
        [entry.path].concat(entry.build.shared, [entry.build.node]).forEach(copyIn);
        const args = entry.build.args.map((a) => a.replace(/\{id\}/g, entry.id).replace(/\{version\}/g, spec.version).replace(/\{dir\}/g, entry.path));
        const run = () => spawnSync(process.execPath, [entry.build.node].concat(args), { cwd: copy, encoding: 'utf8' });
        let r = run();
        assert(r.status === 0 && fs.statSync(path.join(copy, output)).isFile(), 'the build failed: ' + r.stdout + r.stderr);
        fs.unlinkSync(path.join(copy, output));
        r = run();
        assert(r.status === 1 && /build:store/.test(r.stderr), 'no clear failure without the package: ' + r.status + ' ' + r.stderr);
        rmrf(copy);
    });
    await check('repository: no game, no BIOS, no memory card and no SDK is among the files git would take', () => {
        const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
        if (r.status !== 0) { console.log('     (no git here: not checked)'); return; }
        const files = r.stdout.split('\n').filter(Boolean);
        assert(files.length > 60, 'only ' + files.length + ' files');
        const bad = files.filter((f) => (GAME_FILE.test(f) && !/^store\/[a-z0-9_]+@[0-9.]+\.tgz$/.test(f)) || /oap-sdk|node_modules|\.mgu$/.test(f) || (/\.exe$/i.test(f) && f !== 'loader/games/Pad_Test.elf'));
        assert(!bad.length, 'must not be in the repository: ' + bad.join(' '));
    });
    await check('app: one drawn screen, the game\'s, and every picture goes to it; a menu of four rows before it; every setting the app asks for is one it has', () => {
        assert.deepStrictEqual(spec.screens.filter((s) => s.kind === 'canvas').map((s) => s.name), ['GAME']);
        const main = fs.readFileSync(path.join(ROOT, 'app/main.js'), 'utf8');
        const to = (main.match(/ui\.image\('[A-Z_]+'/g) || []).filter((v, i, all) => all.indexOf(v) === i);
        assert.deepStrictEqual(to, ['ui.image(\'GAME_GFX\''], 'a picture for another screen');
        assert(!/ui\.open\('(?!MAIN'|GAME'|SETTINGS')/.test(main), 'a screen opened that is not the menu, the game\'s, or the HMI\'s own of the settings');
        assert.deepStrictEqual(spec.screens[0].items.map((it) => it[1]), ['BTN_PLAY', 'BTN_GAMES', 'BTN_ADD', 'BTN_SET', 'MENU_INFO'], 'the menu\'s rows');
        spec.screens[0].items.filter((it) => it[0] === 'button').forEach((it) => assert(main.indexOf('ui.onClick(\'' + it[1] + '\'') >= 0, it[1] + ' does nothing'));
        const bar = spec.screens.find((s) => s.name === 'GAME').buttons.map((b) => b[0]);
        assert.deepStrictEqual(bar, ['BTN_START', 'BTN_CIRCLE', 'BTN_CROSS', 'BTN_SELECT']);
        assert(main.indexOf('const BAR = [' + bar.map((b) => '\'' + b + '\'').join(', ') + '];') >= 0, 'main.js draws the touch buttons in another order than app.json has them');
        bar.forEach((b) => assert(require(path.join(ROOT, 'app/controls')).BAR[b] && require(path.join(ROOT, 'app/controls')).BAR_NAV[b], b + ' is no button of controls.js'));
        const keys = spec.settings.map((s) => s.key);
        const asked = (main.match(/settings\.get\('([A-Za-z]+)'\)/g) || []).map((m) => m.slice(14, -2)).filter((k, i, all) => all.indexOf(k) === i);
        asked.forEach((k) => assert(keys.indexOf(k) >= 0, 'main.js asks for the setting "' + k + '", which app.json does not have'));
        keys.forEach((k) => assert(asked.indexOf(k) >= 0, 'app.json has the setting "' + k + '", which main.js never asks for'));
        const dflt = {}; spec.settings.forEach((s) => { dflt[s.key] = s.default; });
        assert.deepStrictEqual([dflt.width, dflt.pad, dflt.padKind, dflt.press, dflt.turnR, dflt.turnL, dflt.parkedOnly, dflt.sound, dflt.resume], ['tv', true, 'dualshock', 'cross', 'circle', 'start', true, true, true]);
        spec.settings.filter((s) => s.type === 'choice').forEach((s) => assert(s.options.some((o) => o[0] === s.default), s.key + ': its first value is none of its choices'));
        // "Picture width": the three widths picture.js knows, in its order
        assert.deepStrictEqual(spec.settings.find((s) => s.key === 'width').options.map((o) => o[0]), picture.MODES);
        assert(/picture\.size\(/.test(main) && /picture\.across\(/.test(main), 'main.js does not go by picture.js');
        // every option of the emulator's the app sets is one the loader lets through
        const vars = (main.match(/\b(pcsx2_[a-z0-9_]+|ps2_shape)\b/g) || []).filter((v, i, all) => all.indexOf(v) === i);
        assert(vars.length >= 7 && vars.every((v) => loader.service.VAR_KEY.test(v)), vars.join(' '));
        // ...and one the emulator has, by that name, with the values the app gives it (core/options.txt is the emulator's own list)
        const known = {};
        fs.readFileSync(path.join(ROOT, 'core/options.txt'), 'utf8').split('\n').forEach((l) => { const q = l.split('\t'); if (q.length >= 3) known[q[0]] = q[2].split('|'); });
        vars.filter((v) => v !== 'ps2_shape').forEach((v) => assert(known[v], 'the emulator has no option "' + v + '"'));
        const given = (main.match(/'(Nearest|Bilinear \(PS2\)|Minimum|Basic|enabled|disabled|\d+% \([A-Za-z ]+\)|[A-Za-z]+ Underclock)'/g) || []).map((q) => q.slice(1, -1));
        const every = Object.keys(known).reduce((all, k) => all.concat(known[k]), []);
        given.forEach((v) => assert(every.indexOf(v) >= 0, 'no option of the emulator\'s takes the value "' + v + '"'));
        // the video layer is the game's picture where the renderer shows video, and the app says so to the loader
        assert(/createVideoView\(/.test(main) && /video: vv\.can\(\) && fullSeen/.test(main) && /vv\.tick\(\)/.test(main), 'the frame file is not shown');
        assert.strictEqual(spec.loggingId, 'OACC', 'the logging id is this app\'s own (OAA6 is the NES app\'s, OACA the SNES app\'s)');
        // the tabs' own drawing says what the four touch buttons do there; the covers are pictures of the game's screen
        // like the game's own: their ids are apart from it, and no more than the renderer keeps (64)
        assert(/tabs\.drawBar\(/.test(main), 'the touch buttons say nothing on the tabs');
        assert(/\bIMG = 1\b/.test(main), 'the game\'s own picture is not image 1');
        assert(FIRST > 1 && FIRST + SLOTS <= 64, 'covers are images ' + FIRST + ' to ' + (FIRST + SLOTS - 1));
        assert(dflt.covers === true && /read: \(what, max\) => lib\.picture\(what, max\)/.test(main), 'the covers are not asked of the loader');
        assert(spec.settings.every((q) => typeof q.group === 'string' && q.group), 'a setting in no group');
    });
    await check('code: every file of the app, the loader and the tools is code this Node reads (the head unit\'s is Node 8), and has this project\'s names in it, not its predecessors\'', () => {
        const files = ['app', 'loader', 'tools', 'core', 'test'].reduce((all, d) => all.concat(fs.readdirSync(path.join(ROOT, d)).filter((f) => /\.js$/.test(f)).map((f) => path.join(ROOT, d, f))), []);
        assert(files.length > 40, 'only ' + files.length + ' files found');
        files.forEach((f) => { const r = spawnSync(process.execPath, ['--check', f]); assert.strictEqual(r.status, 0, path.relative(ROOT, f) + ': ' + String(r.stderr).split('\n').slice(0, 5).join(' ')); });
        // ...and every file of the project one of them asks for is there (a tool taken over from a predecessor asked
        // for one that is not, and nothing said so). The app's "./kit/..." is the kit's, put beside it when it is built.
        const there = (p) => [p, p + '.js', p + '.json'].some((q) => fs.existsSync(q) && fs.statSync(q).isFile());
        let asked = 0;
        files.forEach((f) => {
            const t = fs.readFileSync(f, 'utf8'), wants = [];
            t.replace(/require\('(\.\.?\/[^']+)'\)/g, (m, rel) => { if (!/^\.\/kit\//.test(rel)) wants.push(path.resolve(path.dirname(f), rel)); return m; });
            t.replace(/require\(path\.join\(ROOT, ((?:'[^']+'(?:, )?)+)\)\)/g, (m, parts) => { wants.push(path.join.apply(path, [ROOT].concat(parts.split(/, /).map((s) => s.slice(1, -1))))); return m; });
            wants.forEach((p) => assert(there(p), path.relative(ROOT, f) + ' asks for ' + path.relative(ROOT, p) + ', which is not there'));
            asked += wants.length;
        });
        assert(asked > 50, 'only ' + asked + ' such files were looked for');
        const texts = files.filter((f) => f !== __filename).concat(['app/app.json', 'loader/component.json', 'mgu-repo.json', 'package.json', 'store/app.json', 'NOTICE', 'README.md', 'loader/README.md', '.gitignore', '.gitattributes', '.gitmodules',
            'loader/systemd/clucraft-ps2-loader.socket', 'loader/systemd/clucraft-ps2-loader.service', 'core/ps2_core.c'].map((f) => path.join(ROOT, f)));
        texts.forEach((f) => { const t = fs.readFileSync(f, 'utf8'); ['clucraft_nes', 'clucraft_snes', 'clucraft-nes-loader', 'clucraft-snes-loader', 'NES_LOADER_SOCK', '"OAA6"', '"OACA"', 'ps19x', 'Ps19x', 'snes9x', '.sfc', 'Super Famicom', 'snes-core', 'nes-usbpipe', 'snes-usbpipe', 'snes-sound'].forEach((w) => assert(t.replace(/SNES_LOADER_SOCK/g, '').indexOf(w) < 0, path.relative(ROOT, f) + ' has "' + w + '" in it')); });
    });

    rmrf(tmp);
    console.log(failed ? failed + ' failed' : 'ps2: all ok');
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
