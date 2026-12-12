#!/usr/bin/env node
'use strict';
/*
 * root-try.js - the loader as root, on a PC that has a Linux to be root in.
 *
 * On the head unit the loader's service is root, and everything that listens on the Wi-Fi, reads a game or runs
 * one is "nobody": the page, the emulator, the helper that writes into the library. A PC's tests run all of it as
 * one user (asSelf). This starts the service as root with nothing told to stay as it is, asks it what the app
 * asks, and looks at what came of it: who each process was, and whose each file is.
 *
 *   npm run try:root      from Windows: starts this again inside WSL, as root there, on a Linux build of Node 8
 *   <a Linux Node 8> tools/root-try.js      as root on a Linux
 *   PS2_BIOS=<the owner's own BIOS file>    a game is played too. The file is linked, never copied.
 *   ROOT_TRY_LOG=1                          the loader's own lines as they come
 *
 * What it writes, and removes again: one folder in /tmp (the stand-in for /var/opt/clucraft-ps2-loader and for a
 * USB stick), and /dev/shm/clucraft-ps2 (memory), which is the loader's own on a head unit too. The firewall is
 * left alone, no sound device and no gamepad is opened, and the GPU is asked only where this Linux has a render
 * node (/dev/dri/renderD128; on WSL that is the kernel's stand-in vgem, when somebody has loaded it).
 *
 * It says that the changes of user work, on this Linux. It says nothing of a head unit's kernel, its systemd,
 * its limits or its GPU.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
if (process.platform === 'win32') {
    // From Windows: the same file again, inside WSL, as root there, on a Linux build of Node 8 that is on this PC
    // already (ps1-idrive's tools fetch and verify one into its .cache; nothing is fetched here).
    const { spawnSync } = require('child_process'), tcore = require(path.join(ROOT, 'tools/core'));
    const nodes = [path.join(ROOT, '.cache'), path.join(ROOT, '..', 'ps1-idrive', '.cache')].map((d) => path.join(d, 'node-v8.17.0-linux-x64', 'bin', 'node')).filter((f) => fs.existsSync(f));
    if (!nodes.length) { console.log('root-try: no Linux build of Node 8 on this PC (looked for node-v8.17.0-linux-x64 in .cache here and in ../ps1-idrive)'); process.exit(2); }
    const env = ['PS2_BIOS', 'ROOT_TRY_LOG'].filter((k) => process.env[k]).map((k) => k + '=' + (k === 'PS2_BIOS' ? tcore.wslPath(path.resolve(process.env[k])) : process.env[k]));
    const r = spawnSync('wsl.exe', ['-u', 'root', '--cd', ROOT, '-e', 'env'].concat(env, [tcore.wslPath(nodes[0]), 'tools/root-try.js']), { stdio: 'inherit', windowsHide: true });
    process.exit(r.status === null ? 1 : r.status);
}
if (process.platform !== 'linux' || !process.getuid || process.getuid() !== 0) {
    console.log('root-try: this wants a Linux, and root on it. From Windows: npm run try:root');
    process.exit(2);
}

const G = require(path.join(ROOT, 'loader/games'));
const core = require(path.join(ROOT, 'loader/core'));
const { createService } = require(path.join(ROOT, 'loader/service'));
const { Game } = require(path.join(ROOT, 'app/game'));
const { ask } = require(path.join(ROOT, 'app/library'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, tries) => { for (let i = 0; i < (tries || 200); i++) { if (fn()) return; await sleep(50); } throw new Error('never: ' + what); };
let passed = 0, failed = 0;
const check = async (name, fn) => {
    try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String((e && e.message) || e).split('\n').slice(0, 12).join('\n     ')); }
};

/** every process this one started, and theirs: [{ pid, cmd: [words], uid: [real, effective, saved, fs], gid, groups }] */
function started() {
    const all = [];
    fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).forEach((pid) => {
        try {
            const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
            const f = (k) => { const m = new RegExp('^' + k + ':[ \\t]*(.*)$', 'm').exec(status); return m ? m[1].trim().split(/\s+/).filter(Boolean).map(Number) : []; };
            all.push({ pid: Number(pid), parent: f('PPid')[0], cmd: fs.readFileSync('/proc/' + pid + '/cmdline', 'latin1').split('\0').filter(Boolean), uid: f('Uid'), gid: f('Gid'), groups: f('Groups') });
        } catch (e) { /* it has gone */ }
    });
    const mine = [], take = (parent) => all.filter((p) => p.parent === parent).forEach((p) => { mine.push(p); take(p.pid); });
    take(process.pid);
    return mine;
}
const running = (word) => started().filter((p) => p.cmd.some((a) => path.basename(a) === word))[0] || null;
const who = (p) => (p ? 'user ' + p.uid.join(',') + ' group ' + p.gid.join(',') + ' other groups [' + p.groups.join(',') + ']' : 'not running');
/** is this process `as` and nothing else: every one of its four user and group numbers, and no group besides */
const is = (p, as) => !!p && p.uid.every((u) => u === as.uid) && p.gid.every((g) => g === as.gid) && p.groups.filter((g) => g !== as.gid).length === 0;

function tree(dir, out) {
    out = out || [];
    fs.readdirSync(dir).forEach((n) => { const p = path.join(dir, n), st = fs.lstatSync(p); out.push({ path: p, st }); if (st.isDirectory()) tree(p, out); });
    return out;
}
const notOf = (dir, as) => tree(dir).filter((e) => e.st.uid !== as.uid).map((e) => e.path + ' is user ' + e.st.uid + '\'s');

const request = (method, address, body) => new Promise((resolve, reject) => {
    const u = require('url').parse(address);
    const req = http.request({ method, host: u.hostname, port: u.port, path: u.path, headers: body ? { 'content-length': body.length } : {} }, (m) => {
        const parts = [];
        m.on('data', (d) => parts.push(d));
        m.on('end', () => resolve({ status: m.statusCode, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end(body || undefined);
});

(async () => {
    const nobody = G.runAs();
    const top = fs.mkdtempSync('/tmp/ps2-root-try-');
    fs.chmodSync(top, 0o755);                       // (as /var/opt/clucraft-ps2-loader is: root's, and anybody may look in)
    const lib = path.join(top, 'loader', 'library'), media = path.join(top, 'media'), sock = path.join(top, 'loader.sock');
    const shm = '/dev/shm/clucraft-ps2', shmWasThere = fs.existsSync(shm);
    const padTest = path.join(ROOT, 'loader', 'games', 'Pad_Test.elf');
    const put = (file, data) => { G.mkdirs(path.dirname(file)); fs.writeFileSync(file, data); return file; };

    // a USB stick, as the car mounts one: root's, and everybody may read it. A disc made of this project's own test
    // program, and 4 MB that begin as a BIOS does and are none (what the tests use too)
    put(path.join(media, 'STICK', 'ps2', 'Pad Disc.iso'), require(path.join(ROOT, 'tools/disc')).image(fs.readFileSync(padTest), 'TEST-00001'));
    const standIn = Buffer.alloc(G.BIOS_SIZE, 0x5a);
    standIn.fill(0, 0x2700, 0x2740); standIn.write('RESET', 0x2700, 'latin1'); standIn.write('ROMDIR', 0x2710, 'latin1'); standIn.write('EXTINFO', 0x2720, 'latin1');
    put(path.join(media, 'STICK', 'ps2', 'bios', 'standin.bin'), standIn);

    // the owner's BIOS, for a game: a link to it in a folder that is nobody's, because the emulator writes the
    // console's settings beside its BIOS. The file itself is read where it lies.
    let systemSeen = null;
    const bios = process.env.PS2_BIOS;
    if (bios) {
        if (!fs.existsSync(bios) || !fs.statSync(bios).isFile()) { console.log('root-try: no BIOS file at ' + bios); process.exit(2); }
        systemSeen = path.join(top, 'system');
        const dirs = [systemSeen, path.join(systemSeen, 'pcsx2'), path.join(systemSeen, 'pcsx2', 'bios')];
        dirs.forEach((d) => fs.mkdirSync(d, 0o755));
        fs.symlinkSync(path.resolve(bios), path.join(dirs[2], path.basename(bios)));
        dirs.forEach((d) => fs.chownSync(d, nobody.uid, nobody.gid));
    }

    const said = [];
    const gpuNode = fs.existsSync('/dev/dri/renderD128') ? '/dev/dri/renderD128' : null;
    const service = createService({ listen: sock, oapDir: path.join(top, 'oap'), library: lib, media, builtIn: path.join(ROOT, 'loader', 'games'), nft: null, exit: false, idleMs: 1e9,
        soundPipe: null, padFind: () => [], interfaces: ['lo'], port: 18496, systemSeen, frames: false, gpuNode, cardLookMs: 500,
        log: (l) => { said.push(l); if (process.env.ROOT_TRY_LOG) console.log('     | ' + l); } });
    const asked = (q) => new Promise((resolve) => ask(sock, q, (e, m) => resolve(m || { ok: false, error: String((e && e.message) || e) })));
    const lately = () => said.slice(-8).join(' | ');

    console.log('root-try: the loader ' + require(path.join(ROOT, 'loader/service')).VERSION + ' as root (user ' + process.getuid() + '), "nobody" is user ' + nobody.uid + ' in group ' + nobody.gid
        + ', Node ' + process.version + ', ' + (bios ? 'with a BIOS named' : 'no BIOS named: no game is played') + ', ' + (gpuNode ? 'a render node is here' : 'no render node here'));

    try {
        await check('the library: root makes its folder and hands it over, nobody makes what is in it; a BIOS on a stick is taken in by nobody', async () => {
            const list = await asked({ cmd: 'games' });
            assert(list.ok, JSON.stringify(list) + ' | ' + lately());
            const ids = list.games.map((g) => g.id);
            assert(ids.indexOf('own/Pad_Test.elf') >= 0 && ids.indexOf('usb/STICK/ps2/Pad Disc.iso') >= 0, ids.join(', '));
            assert.strictEqual(fs.lstatSync(path.dirname(lib)).uid, 0, 'the folder the library lies in is root\'s');
            const st = fs.lstatSync(lib);
            assert(st.isDirectory() && st.uid === nobody.uid && st.gid === nobody.gid, 'the library is user ' + st.uid + '\'s');
            ['games', 'saves', 'lists', 'system', 'system/pcsx2', 'system/pcsx2/bios', 'covers'].forEach((d) => {
                const s = fs.lstatSync(path.join(lib, d));
                assert(s.isDirectory() && s.uid === nobody.uid && s.gid === nobody.gid && (s.mode & 0o777) === 0o755, d + ' is user ' + s.uid + '\'s, mode ' + (s.mode & 0o777).toString(8));
            });
            const kept = path.join(lib, 'system', 'pcsx2', 'bios', 'standin.bin'), ks = fs.lstatSync(kept);
            assert(ks.isFile() && ks.uid === nobody.uid && fs.readFileSync(kept).equals(standIn), 'the BIOS taken from the stick is user ' + ks.uid + '\'s');
            assert(said.some((l) => /^bios: standin\.bin taken from a USB stick/.test(l)), lately());
            assert.deepStrictEqual(notOf(lib, nobody), []);
        });

        await check('the page for a phone is nobody, in no group besides; a memory card sent to it is nobody\'s file in the library and comes out again', async () => {
            const conn = require('net').connect(sock);
            let text = '';
            conn.setEncoding('utf8');
            conn.on('data', (d) => { text += d; });
            conn.on('error', () => {});
            await new Promise((resolve) => conn.on('connect', resolve));
            conn.write(JSON.stringify({ cmd: 'open' }) + '\n');
            let base = null;
            await until('the page\'s address', () => {
                text.split('\n').forEach((l) => { try { const m = JSON.parse(l), p = m.page || (m.event === 'page' && m.page); if (p && p.url) base = p.url; } catch (e) { /* half a line */ } });
                return !!base;
            }, 300);
            try {
                const page = started().filter((p) => p.cmd.some((a) => path.basename(a) === 'page.js'))[0];
                assert(is(page, nobody), 'the page: ' + who(page));
                let r = null;
                for (let i = 0; i < 60 && !(r && r.status === 200); i++) { try { r = await request('GET', base); } catch (e) { await sleep(100); } }
                assert(r && r.status === 200 && /<html/i.test(r.body.toString('utf8')), 'the page at ' + base.replace(/\/[0-9a-f]{20}\//, '/<token>/') + ': ' + (r ? r.status : 'no answer'));
                const card = Buffer.alloc(G.CARD_SIZE, 0xff);
                card.write('Sony PS2 Memory Card Format 1.2.0.0', 0, 'latin1'); card[70000] = 7;
                const at = base + 'cards?name=' + encodeURIComponent('Sent Card');
                r = await request('POST', at, card);
                assert.strictEqual(r.status, 200, r.body.toString('utf8').slice(0, 200));
                const kept = path.join(lib, 'saves', 'Sent Card.ps2.gz'), ks = fs.lstatSync(kept);
                assert(ks.isFile() && ks.uid === nobody.uid && zlib.gunzipSync(fs.readFileSync(kept)).equals(card), 'the card kept is user ' + ks.uid + '\'s');
                r = await request('GET', at);
                assert(r.status === 200 && r.body.equals(card), 'the card as it goes out: ' + r.status);
                assert.strictEqual((await request('DELETE', at)).status, 200);
                assert(!fs.existsSync(kept));
            } finally { conn.write(JSON.stringify({ cmd: 'close' }) + '\n'); await sleep(300); conn.destroy(); }
            await until('the page gone', () => !started().some((p) => p.cmd.some((a) => path.basename(a) === 'page.js')), 200);
            assert.deepStrictEqual(notOf(lib, nobody), []);
        });

        if (!bios) console.log('skip a game played by the emulator as nobody: no BIOS named (PS2_BIOS=<file>, the owner\'s own; it is linked, never copied)');
        else {
            const seen = { pics: 0, w: 0, h: 0, info: null, figures: [], ends: [] };
            const played = async (id, opts, title) => {
                await until('the loader free', () => service.status().game.on === false, 400);
                seen.pics = 0; seen.figures.length = 0; seen.ends.length = 0; seen.info = null;
                const g = new Game({ socket: sock, log: { log: () => {}, info: () => {}, error: () => {}, warn: () => {} }, onGame: (i) => { seen.info = i; }, onFigures: (t) => seen.figures.push(t), onEnd: (why) => seen.ends.push(why),
                    onPicture: (w, h) => { seen.pics++; seen.w = w; seen.h = h; } });
                g.start(id, opts);
                await until('the game', () => g.step === 'ready' || g.step === 'ended', 1200);
                assert.strictEqual(g.step, 'ready', title + ' ended: ' + seen.ends.join(' ') + ' | ' + lately());
                g.pad(2, 0, 0, 0, 0, 0);
                g.sound(true);
                g.run(true);
                return g;
            };
            const state = path.join(lib, 'saves', 'last.state.gz'), note = path.join(lib, 'saves', 'last.json');
            // what a loader that ended in mid-game leaves in memory: nobody's, under the number of a process that is gone
            let dead = 3999999;
            while (fs.existsSync('/proc/' + dead)) dead--;
            const left = [path.join(shm, 'state-' + dead + '-1'), path.join(shm, 'cards-' + dead + '-1')];
            if (!shmWasThere) {
                fs.mkdirSync(shm, 0o700);
                fs.writeFileSync(left[0], Buffer.alloc(100000, 1));
                fs.mkdirSync(left[1], 0o700);
                fs.writeFileSync(path.join(left[1], 'Old Game.ps2'), 'card');
                [shm, left[0], left[1], path.join(left[1], 'Old Game.ps2')].forEach((f) => fs.chownSync(f, nobody.uid, nobody.gid));
            }

            await check('Pad Test: the emulator is nobody, in no group besides, and has the app\'s connection itself; its working folder in memory is nobody\'s, and what a dead loader left there is taken away; where it was left is packed by nobody, and it goes on from there', async () => {
                let g = await played('own/Pad_Test.elf', { resume: true, gpu: false }, 'Pad Test');
                await until('pictures', () => seen.pics >= 120 && seen.figures.length >= 2, 800);
                const emu = running('ps2-core');
                assert(is(emu, nobody), 'the emulator: ' + who(emu));
                assert(said.some((l) => /^game: Pad Test \(own\), drawn by the processor, the emulator as user \d+ in group \d+, on the app's connection/.test(l)), said.filter((l) => /^game: /.test(l)).join(' | '));
                const ss = fs.lstatSync(shm);
                assert(ss.isDirectory() && ss.uid === nobody.uid && (ss.mode & 0o777) === 0o700, shm + ' is user ' + ss.uid + '\'s, mode ' + (ss.mode & 0o777).toString(8));
                if (!shmWasThere) assert(!left.some((f) => fs.existsSync(f)) && said.filter((l) => /left in memory by a loader that is gone/.test(l)).length === 2, 'what a dead loader left in memory is still there: ' + fs.readdirSync(shm).join(', '));
                assert.deepStrictEqual(notOf(shm, nobody), []);
                const t = seen.figures[seen.figures.length - 1];
                assert([seen.w, seen.h].join('x') === '640x448' && t.run === 1 && t.fps > 50 && t.fps < 70, 'not 60 pictures a second of 640 x 448: ' + seen.w + 'x' + seen.h + ' ' + JSON.stringify(t));
                console.log('     (' + t.fps + ' of ' + t.want + ' a second, all threads ' + t.cpu + ' hundredths of one of this computer\'s processors, which is no head unit)');
                await g.stop(true);
                await until('its place in the library, packed and named as this game\'s', () => fs.existsSync(state) && G.lastOf(lib) === 'Pad Test' && service.status().game.on === false, 800);
                [state, note].forEach((f) => { const s = fs.lstatSync(f); assert(s.isFile() && s.uid === nobody.uid, f + ' is user ' + s.uid + '\'s'); });
                assert(zlib.gunzipSync(fs.readFileSync(state)).length > 40e6);
                assert.deepStrictEqual(notOf(lib, nobody), []);
                g = await played('own/Pad_Test.elf', { resume: true, gpu: false }, 'Pad Test again');
                assert.strictEqual(seen.info.resumed, true, 'not where it was left: ' + JSON.stringify(seen.info) + ' | ' + lately());
                await until('pictures again', () => seen.pics >= 30, 800);
                await g.stop(false);
                await until('the loader free', () => service.status().game.on === false, 400);
            });

            await check('a disc on the stick, which is root\'s and readable by everybody, is played by the emulator as nobody', async () => {
                const g = await played('usb/STICK/ps2/Pad Disc.iso', { resume: true, gpu: false }, 'Pad Disc');
                await until('the test program\'s pictures, from the disc', () => seen.pics >= 200 && said.some((l) => /Detected PS2 Disc = cdrom0:\\TEST_000\.01;1/.test(l)), 1600);
                assert(is(running('ps2-core'), nobody), 'the emulator: ' + who(running('ps2-core')));
                await g.stop(false);
                await until('the loader free', () => service.status().game.on === false, 400);
                assert.deepStrictEqual(notOf(lib, nobody), []);
            });

            if (!core.presentGl()) console.log('skip the GPU: no ps2-core-gl here');
            else await check('the GPU is asked by nobody ' + (gpuNode ? 'in the render node\'s group' : '(no render node here: the graphics library picks)') + ', and the answer is nobody\'s file; a game is then drawn that way by the emulator as that user', async () => {
                const a = await new Promise((resolve) => {
                    // (the answer takes longer than the app's library waits for a line: asked on a connection of its own)
                    const c = require('net').connect(sock);
                    let text = '';
                    c.setEncoding('utf8');
                    c.on('connect', () => c.write(JSON.stringify({ cmd: 'gpu', ask: true }) + '\n'));
                    c.on('data', (d) => { text += d; const nl = text.indexOf('\n'); if (nl >= 0) { c.destroy(); try { resolve(JSON.parse(text.slice(0, nl))); } catch (e) { resolve({ ok: false, error: 'not an answer' }); } } });
                    c.on('error', (e) => resolve({ ok: false, error: e.message }));
                    setTimeout(() => { c.destroy(); resolve({ ok: false, error: 'no answer in 60 seconds' }); }, 60000);
                });
                assert(a.ok && a.gpu && a.gpu.asked, JSON.stringify(a) + ' | ' + lately());
                const kept = path.join(lib, 'gpu.json'), ks = fs.lstatSync(kept);
                assert(ks.isFile() && ks.uid === nobody.uid, 'gpu.json is user ' + ks.uid + '\'s');
                console.log('     (the GPU said: ' + (a.gpu.says.filter((l) => /^(EGL|OpenGL)/.test(l)).slice(0, 4).join('; ') || a.gpu.says.join('; ')).slice(0, 300) + ')');
                assert(a.gpu.ok, 'this computer\'s graphics gave the emulator no context as nobody: ' + a.gpu.says.join('; ').slice(0, 300));
                const g = await played('own/Pad_Test.elf', { resume: false, gpu: true }, 'Pad Test with the GPU');
                await until('pictures', () => seen.pics >= 120 && seen.figures.length >= 2, 1600);
                const emu = running('ps2-core-gl'), want = { uid: nobody.uid, gid: gpuNode ? fs.statSync(gpuNode).gid : nobody.gid };
                assert(is(emu, want), 'the emulator for the GPU: ' + who(emu) + ', wanted user ' + want.uid + ' group ' + want.gid);
                assert(said.some((l) => /^game: Pad Test \(own\), drawn by the GPU \((core|es)\)/.test(l)), said.filter((l) => /^game: /.test(l)).join(' | '));
                await g.stop(true);
                await until('its place kept, by nobody again', () => service.status().game.on === false && fs.existsSync(note) && G.lastOf(lib) === 'Pad Test', 800);
                assert.deepStrictEqual(notOf(lib, nobody), []);
                assert.deepStrictEqual(notOf(shm, nobody), []);
            });
        }

        if (bios) await check('where a game was left is forgotten when the app asks: removed by nobody, the note first', async () => {
            const state = path.join(lib, 'saves', 'last.state.gz'), note = path.join(lib, 'saves', 'last.json');
            assert(fs.existsSync(state) && fs.existsSync(note), 'no place kept to forget');
            assert.deepStrictEqual([(await asked({ cmd: 'forget', id: 'usb/STICK/ps2/Pad Disc.iso' })).forgotten, fs.existsSync(state)], [false, true], 'another game\'s place is not this one\'s to forget');
            assert.deepStrictEqual([(await asked({ cmd: 'forget', id: 'own/Pad_Test.elf' })).forgotten, fs.existsSync(state), fs.existsSync(note)], [true, false, false]);
            assert.strictEqual((await asked({ cmd: 'forget', id: 'own/Pad_Test.elf' })).forgotten, false);
        });

        await check('when the service ends nothing it started is left, nothing of a game is left in memory, and everything in the library is nobody\'s', async () => {
            service.stop(0);
            await until('its processes gone', () => started().length === 0, 400);
            await sleep(500);
            const left = fs.existsSync(shm) ? fs.readdirSync(shm) : [];
            assert.deepStrictEqual(left, [], shm + ' still holds ' + left.join(', '));
            assert.deepStrictEqual(notOf(lib, nobody), []);
            const all = tree(lib);
            assert(!all.some((e) => e.st.isSymbolicLink()) && !all.some((e) => /\.part$/.test(e.path)), 'a link or a half-written file in the library');
            console.log('     (the library at the end: ' + all.filter((e) => e.st.isFile()).map((e) => path.relative(lib, e.path) + ' ' + e.st.size).join(', ') + ')');
        });
    } finally {
        try { service.stop(0); } catch (e) { /* stopped */ }
        await sleep(300);
        // this trial's own folder, and the loader's folder in memory if this made it and it is empty
        try { require('child_process').execFileSync('rm', ['-rf', '--', top]); } catch (e) { console.log('root-try: ' + top + ' is still there: ' + e.message); }
        if (!shmWasThere) { try { fs.rmdirSync(shm); } catch (e) { /* not empty, or never made */ } }
    }
    console.log(failed ? '\n' + failed + ' FAILED, ' + passed + ' ok' : '\nall ' + passed + ' ok, as root on this Linux (not on a head unit)');
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('root-try: ' + ((e && e.stack) || e)); process.exit(1); });
