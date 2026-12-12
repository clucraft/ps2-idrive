'use strict';
/** scene.js - plays a game to a place with nobody at the gamepad, and keeps that place for the timed runs.
 *
 *   node tools/scene.js --bios FILE --game FILE --frames N --to out/scenes/NAME.state
 *                       [--from out/scenes/OTHER.state] [--pad "300:start,304:,900:cross+up"] [--png FILE]
 *                       [--var key=value]...
 *
 *   node tools/scene.js --bios FILE --game FILE --recipe tools/scenes/GAME.json [--out out/scenes]
 *
 * Runs N frames of the game as fast as they go, from its start or from a place kept before (--from), with the
 * gamepad doing what --pad says, then writes where it stands (--to) and a picture of it (--png, or beside --to).
 *
 * --recipe  a whole way into a game, written down once: its steps one after another from the game's start, the
 *        places worth keeping by name, and the scenes to time from them. Leaves <out>/<name>-<place>.state with
 *        a picture each, and <out>/<name>.scenes.json, which tools/bench.js takes (--scenes). A recipe holds
 *        button presses and frame counts, nothing of the game; it fits one edition of one game.
 *
 * --pad  "frame:buttons" or "frame:buttons:lx:ly:rx:ry", joined by commas. Frames count from the start of THIS
 *        run. Buttons are names joined by "+": cross circle square triangle start select up down left right
 *        l1 r1 l2 r2 l3 r3; nothing after the colon lets go of everything. The sticks go from -32768 to 32767
 *        (left and up are negative). Each step holds until the next.
 *
 * A place is 50 MB of the console's memory with the game in it: it belongs in out/ (not in git), never in the
 * repository. The BIOS and the game are read where they are.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const core = require('./core');

const BTN = { cross: 1 << 0, square: 1 << 1, select: 1 << 2, start: 1 << 3, up: 1 << 4, down: 1 << 5, left: 1 << 6, right: 1 << 7,
    circle: 1 << 8, triangle: 1 << 9, l1: 1 << 10, r1: 1 << 11, l2: 1 << 12, r2: 1 << 13, l3: 1 << 14, r3: 1 << 15 };

/** "300:start,304:,900:cross+up:0:-32768:0:0" as ps2-core takes it: "300:8,304:0,900:17:0:-32768:0:0" */
function pad(script) {
    if (!script) return '';
    return String(script).split(',').map((step) => {
        const f = step.trim().split(':');
        if (f.length !== 2 && f.length !== 6) throw new Error('--pad: "' + step + '" is not frame:buttons or frame:buttons:lx:ly:rx:ry');
        if (!/^\d+$/.test(f[0])) throw new Error('--pad: "' + f[0] + '" is not a frame');
        let bits = 0;
        f[1].split('+').forEach((n) => {
            const name = n.trim().toLowerCase();
            if (!name) return;
            if (!BTN[name]) throw new Error('--pad: no button called "' + n + '"');
            bits |= BTN[name];
        });
        return [f[0], String(bits)].concat(f.slice(2).map((v) => String(parseInt(v, 10)))).join(':');
    }).join(',');
}

const CRC = (() => {
    const t = [];
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t.push(c >>> 0); }
    return t;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
/** the picture ps2-core writes (a binary PPM) as a PNG */
function png(ppm) {
    let at = 0;
    const word = () => { let s = ''; while (ppm[at] > 32) s += String.fromCharCode(ppm[at++]); at++; return s; };
    if (word() !== 'P6') throw new Error('not a picture of ps2-core');
    const w = Number(word()), h = Number(word());
    word();
    const raw = Buffer.alloc(h * (1 + w * 3));
    for (let y = 0; y < h; y++) ppm.copy(raw, y * (1 + w * 3) + 1, at + y * w * 3, at + (y + 1) * w * 3);
    const chunk = (type, body) => {
        const b = Buffer.alloc(12 + body.length);
        b.writeUInt32BE(body.length, 0);
        b.write(type, 4, 'latin1');
        body.copy(b, 8);
        b.writeUInt32BE(crc32(b.slice(4, 8 + body.length)), 8 + body.length);
        return b;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** one stretch of play: o = { bios, game, frames, to, from, pad, png, vars, cpus }; what ps2-core said, as an object */
function play(o) {
    const scratch = core.scratch(o.bios);
    const shot = o.to + '.ppm';
    try {
        core.mkdirs(path.dirname(path.resolve(o.to)));
        const args = ['--bench', '0', '--skip', String(o.frames), '--system', scratch, '--saves', scratch + '/saves',
            '--keep', { path: o.to }, '--shot', { path: shot }];
        if (o.game) args.push('--game', { path: o.game });
        if (o.from) args.push('--state', { path: o.from }, '--resume');
        if (o.pad) args.push('--pad', pad(o.pad));
        if (o.clock) args.push('--clock', String(o.clock));
        (o.vars || []).forEach((v) => args.push('--var', v));
        const r = core.ask(args, o.timeout || 30 * 60000, { cpus: o.cpus });
        const line = r.out.split('\n').filter((l) => l[0] === '{').pop();
        let j = null;
        try { j = line ? JSON.parse(line) : null; } catch (e) { j = null; }
        if (!j) j = { ok: false, error: 'exit ' + r.status + ': ' + r.err.split('\n').slice(-2).join(' | ') };
        if (j.ok && o.from && !j.resumed) { j.ok = false; j.error = 'the place ' + o.from + ' did not load'; }
        if (j.ok && fs.existsSync(shot)) {
            j.png = o.png || o.to.replace(/\.state$/, '') + '.png';
            fs.writeFileSync(j.png, png(fs.readFileSync(shot)));
        }
        return j;
    } finally {
        try { fs.unlinkSync(shot); } catch (e) { /* none was written */ }
        core.drop(scratch);
    }
}

/** a recipe, played from the game's start: the places it names are kept, and the scenes file is written */
function recipe(file, o, say) {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    const out = path.resolve(o.out || path.join(core.ROOT, 'out', 'scenes'));
    const tmp = [path.join(out, r.name + '-step-a.state'), path.join(out, r.name + '-step-b.state')];
    const kept = {};
    let from = null, at = 0;
    try {
        r.steps.forEach((st, i) => {
            const to = st.keep ? path.join(out, r.name + '-' + st.keep + '.state') : tmp[i % 2];
            // the console's clock is set once, when the game starts, and is part of every kept place after that
            const j = play({ bios: o.bios, game: o.game, frames: st.frames, pad: st.pad || '', from, to, cpus: o.cpus, vars: o.vars, clock: from ? 0 : r.clock });
            if (!j.ok) throw new Error('step ' + (i + 1) + ': ' + j.error);
            at += st.frames + 2;                    // (ps2-core runs two frames more, for the picture)
            say('step ' + (i + 1) + ' of ' + r.steps.length + ', frame ' + at + (st.what ? ': ' + st.what : '') + (st.keep ? '  -> ' + path.relative(core.ROOT, to) : ''));
            if (st.keep) kept[st.keep] = to; else { try { fs.unlinkSync(j.png); } catch (e) { /* none */ } }
            from = to;
        });
    } finally {
        tmp.forEach((t) => { try { fs.unlinkSync(t); } catch (e) { /* not made */ } });
    }
    const scenes = r.scenes.map((sc) => {
        if (!kept[sc.from]) throw new Error('scene "' + sc.name + '": the recipe keeps no place called ' + sc.from);
        return { name: r.title + ': ' + sc.name, game: path.resolve(o.game), state: kept[sc.from], pad: sc.pad || '', skip: sc.skip || 0, frames: sc.frames };
    });
    const list = path.join(out, r.name + '.scenes.json');
    fs.writeFileSync(list, JSON.stringify(scenes, null, 1) + '\n');
    return list;
}

function main(argv) {
    const o = { vars: [], cpus: '' };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i], v = argv[i + 1];
        if (a === '--bios') o.bios = v;
        else if (a === '--game') o.game = v;
        else if (a === '--frames') o.frames = Number(v);
        else if (a === '--to') o.to = v;
        else if (a === '--from') o.from = v;
        else if (a === '--pad') o.pad = v;
        else if (a === '--clock') o.clock = Number(v);
        else if (a === '--png') o.png = v;
        else if (a === '--cpus') o.cpus = v;
        else if (a === '--recipe') o.recipe = v;
        else if (a === '--out') o.out = v;
        else if (a === '--var') o.vars.push(v);
        else { console.error('scene: do not know ' + a + ' (the top of tools/scene.js says what there is)'); return 2; }
        i++;
    }
    if (o.recipe) {
        if (!o.bios || !o.game) { console.error('scene: --bios FILE --game FILE --recipe FILE'); return 2; }
        if (!core.canRun()) { console.error('scene: loader/ps2-core is a program for x86-64 Linux and this computer cannot run it'); return 1; }
        const list = recipe(o.recipe, o, (l) => console.log(l));
        console.log('the scenes, for tools/bench.js --scenes: ' + path.relative(core.ROOT, list));
        return 0;
    }
    if (!o.bios || !o.to || !(o.frames >= 0)) { console.error('scene: --bios FILE --game FILE --frames N --to FILE.state, at least'); return 2; }
    if (!core.canRun()) { console.error('scene: loader/ps2-core is a program for x86-64 Linux and this computer cannot run it'); return 1; }
    const j = play(o);
    if (!j.ok) { console.error('scene: ' + j.error); return 1; }
    console.log(o.frames + ' frames' + (o.from ? ' on from ' + o.from : ' from the start') + ': ' + o.to + ' (' + fs.statSync(o.to).size + ' bytes), picture ' + j.png);
    return 0;
}

module.exports = { pad, png, play, recipe, BTN };

if (require.main === module) {
    try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error('scene: ' + e.message); process.exitCode = 1; }
}
