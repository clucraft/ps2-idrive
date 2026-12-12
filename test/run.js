'use strict';

// PS2 for iDrive 7, as far as it is built: the emulator's build (what goes into ps2-core and with which
// switches), the two committed programs (ps2-core and the test program Pad Test), the benchmark's settings, and
// what keeps games out of git. Then the emulator itself, where this computer can run it (Linux, or Windows with
// WSL): what it says it is, its two checks, and how it ends without a BIOS.
// No head unit, game or BIOS needed. With no BIOS on this computer no PlayStation 2 program can be started, so
// nothing here plays Pad Test: that waits for the owner's BIOS dump (tools/bench.js).
// Runs on Node 8 (the head unit's) as on a current one:
//   node test/run.js        (npm test; npm run test:node8 for Node 8)

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');

const build = require(path.join(ROOT, 'core/build'));
const core = require(path.join(ROOT, 'tools/core'));
const bench = require(path.join(ROOT, 'tools/bench'));
const scene = require(path.join(ROOT, 'tools/scene'));
const zlib = require('zlib');

let failed = 0;
const check = (name, fn) => {
    try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (process.env.TEST_VERBOSE ? String(e && e.stack) : String(e && e.message).split('\n')[0])); }
};

/** the parts of an ELF file's header that say what it is */
function elf(file) {
    const b = fs.readFileSync(file);
    assert.strictEqual(b.readUInt32BE(0), 0x7f454c46, file + ' is not an ELF file');
    const wide = b[4] === 2, types = [];
    const phoff = wide ? Number(b.readUInt32LE(0x20)) : b.readUInt32LE(0x1c);
    const phsize = b.readUInt16LE(wide ? 0x36 : 0x2a), phnum = b.readUInt16LE(wide ? 0x38 : 0x2c);
    for (let i = 0; i < phnum; i++) types.push(b.readUInt32LE(phoff + i * phsize));
    return { bits: wide ? 64 : 32, type: b.readUInt16LE(16), machine: b.readUInt16LE(18), entry: b.readUInt32LE(0x18), segments: types, bytes: b };
}

const haveCore = fs.existsSync(path.join(ROOT, 'vendor/lrps2/Makefile.common'));
if (!haveCore) console.log('skip the build\'s plan: vendor/lrps2 is not checked out (git submodule update --init)');
else {
    check('build: the emulator\'s own list of files is read from its Makefile.common, for the software renderer only', () => {
        const p = build.plan(), names = p.sources.map((s) => s.src);
        assert(names.length > 300 && names.length < 360, names.length + ' files');
        assert.strictEqual(new Set(names).size, names.length, 'a file is listed twice');
        ['libretro/main.c', 'pcsx2/GS/Renderers/SW/GSRendererSW.c', 'libretro/libretro-common/features/features_cpu.c'].forEach((f) => assert(names.indexOf(f) >= 0, f + ' is missing'));
        names.forEach((f) => assert(fs.existsSync(path.join(ROOT, 'vendor/lrps2', f)) || f === 'pcsx2/GameDatabaseBuiltin.c', f + ' is not in the source'));
        assert(!p.flags.some((f) => /HAVE_HW|HAVE_OPENGL|HAVE_VULKAN|HAVE_PARALLEL_GS/.test(f)), 'a hardware renderer is switched on: ' + p.flags.join(' '));
        assert(!names.some((f) => /vulkan|glad|GSDeviceOGL/i.test(f)), 'a hardware renderer\'s file is in the list');
        assert(p.sources.filter((s) => s.lang === 'c++').length <= 2, 'more C++ than there was');
    });
    check('build: the static emulator has nothing of the GPU in it, and the GPU one opens only a render node, plainly', () => {
        // every line of the frontend that touches the GPU stands between #ifdef PS2_CORE_GL and its #endif
        let inside = 0;
        fs.readFileSync(path.join(ROOT, 'core/ps2_core.c'), 'utf8').split('\n').forEach((l, i) => {
            if (/^#ifdef PS2_CORE_GL/.test(l)) inside++;
            else if (inside && /^#(else|endif)/.test(l)) inside--;
            else if (!inside && !/^\s*(\/\*|\*)/.test(l)) assert(!/\bgl_[a-z]+\(|\bg_[A-Z][A-Za-z]+\(|gpu\.h/.test(l), 'line ' + (i + 1) + ' reaches the GPU outside the switch: ' + l.trim());
        });
        const gpu = fs.readFileSync(path.join(ROOT, 'core/gpu.h'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        assert(!/card0|priority|0x3100|0x3101|0x3102|0x3103/i.test(gpu), 'the GPU code names a card node or a context priority');
        assert(/stat\(gl_device, &st\)[\s\S]*minor\(st\.st_rdev\) < 128[\s\S]*open\(gl_device/.test(gpu), 'the device is not looked at before it is opened');
        const attrs = (gpu.match(/attr\[n\+\+\] = (0x[0-9A-Fa-f]+)/g) || []).map((a) => a.slice(-6));
        assert.deepStrictEqual(attrs.sort(), ['0x3098', '0x30FB', '0x30FD'], 'a context is asked for with more than its version and profile: ' + attrs);
    });
    check('build: nothing in the program may choose code the head unit\'s processor has not', () => {
        const p = build.plan(), by = {};
        p.sources.forEach((s) => { by[s.src] = s.flags.join(' '); });
        // every file asks the frontend about the processor, except the one that answers
        Object.keys(by).forEach((f) => assert.strictEqual(/-Dcpu_features_get=mgu_cpu_features/.test(by[f]), f !== 'libretro/libretro-common/features/features_cpu.c', f));
        ['xxh3', 'deflate', 'crc32'].forEach((n) => assert(/-D__SCE__/.test(by['libretro/libretro-common/encodings/encoding_' + n + '.c']), n + ' may build its AVX versions'));
        assert(/-DRZSTD_NO_BMI2/.test(by['libretro/libretro-common/encodings/encoding_rzstd.c']), 'the Zstandard decoder may build its BMI2 versions');
        assert(/-ffp-contract=off/.test(by['pcsx2/GS/Renderers/SW/GSRendererSW.c']));
        const all = build.COMMON.concat(build.CFLAGS, build.CXXFLAGS, p.flags).join(' ');
        assert(!/-mavx|-mbmi|-mfma|-march=(native|haswell|skylake|x86-64-v3)/.test(all), all);
        assert.strictEqual(build.MARCH, 'silvermont');
        assert.strictEqual(build.TARGET, 'x86_64-linux-musl');
        const front = fs.readFileSync(path.join(ROOT, 'core/ps2_core.c'), 'utf8');
        ['RETRO_SIMD_AVX', 'RETRO_SIMD_AVX2', 'RETRO_SIMD_AVX512', 'RETRO_SIMD_LZCNT', 'RETRO_SIMD_FMA3'].forEach((n) => assert(front.indexOf(n) > 0, 'the frontend no longer hides ' + n));
    });
}

check('programs: ps2-core is one static file for x86-64 Linux, and Pad Test a PlayStation 2 program that uses the console\'s own modules', () => {
    const c = elf(path.join(ROOT, 'loader/ps2-core'));
    assert.deepStrictEqual([c.bits, c.type, c.machine], [64, 2, 62], 'ps2-core: not a plain x86-64 program');
    assert(c.segments.indexOf(3) < 0 && c.segments.indexOf(2) < 0, 'ps2-core asks for a loader or for libraries');   // PT_INTERP, PT_DYNAMIC
    assert(c.bytes.length < 16 << 20, 'ps2-core is ' + c.bytes.length + ' bytes');
    const p = elf(path.join(ROOT, 'loader/games/Pad_Test.elf'));
    assert.deepStrictEqual([p.bits, p.type, p.machine], [32, 2, 8], 'Pad Test: not a MIPS program');
    assert(p.entry >= 0x100000 && p.entry < 0x200000, 'Pad Test starts at ' + p.entry.toString(16));
    const text = p.bytes.toString('latin1');
    ['rom0:SIO2MAN', 'rom0:PADMAN', 'rom0:LIBSD', 'audsrv'].forEach((s) => assert(text.indexOf(s) >= 0, 'Pad Test does not name ' + s));
    assert(p.bytes.length < 1 << 20);
});

check('benchmark: its settings have one name each, and the baseline changes nothing', () => {
    const names = bench.SETTINGS.map((s) => s.name);
    assert.strictEqual(new Set(names).size, names.length);
    assert.deepStrictEqual(bench.SETTINGS[0], { name: 'baseline', vars: {}, what: bench.SETTINGS[0].what });
    bench.SETTINGS.forEach((s) => Object.keys(s.vars).forEach((k) => assert(/^pcsx2_[a-z0-9_]+$/.test(k), k)));
    assert(bench.games([]).every((g) => /Pad_Test\.elf$/.test(g)), 'with no folder given, only Pad Test runs');
});

check('git: games, BIOS files and what a probe printed stay out; Pad Test is the one program let in', () => {
    const ignored = (f) => spawnSync('git', ['check-ignore', '-q', f], { cwd: ROOT }).status === 0;
    if (spawnSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT }).status !== 0) { console.log('     (not a git checkout: not looked at)'); return; }
    ['game.iso', 'games/x.chd', 'bios/scph39001.bin', 'a.elf', 'loader/games/other.elf', 'x.ps2', 'out/probe.txt', 'id_rsa', 'connect.txt', 'x.zip'].forEach((f) => assert(ignored(f), f + ' could be committed'));
    ['loader/games/Pad_Test.elf', 'loader/ps2-core', 'core/ps2_core.c'].forEach((f) => assert(!ignored(f), f + ' is ignored'));
});

/* ---------- a game played by script to a place (tools/scene.js) ---------- */
/** a picture of tools/scene.js, opened again: { w, h, dot(x, y) -> [r, g, b] } */
function picture(png) {
    let at = 8, w = 0, h = 0;
    const idat = [];
    while (at < png.length) {
        const n = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8);
        if (type === 'IHDR') { w = png.readUInt32BE(at + 8); h = png.readUInt32BE(at + 12); }
        if (type === 'IDAT') idat.push(png.slice(at + 8, at + 8 + n));
        at += 12 + n;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    return { w, h, dot: (x, y) => { const o = y * (1 + w * 3) + 1 + x * 3; return [raw[o], raw[o + 1], raw[o + 2]]; } };
}
check('scenes: a gamepad script is turned into what ps2-core takes, and a wrong one is refused', () => {
    assert.strictEqual(scene.pad('300:start,304:,900:Cross+up:0:-32768:0:0'), '300:8,304:0,900:17:0:-32768:0:0');
    assert.strictEqual(scene.pad(''), '');
    assert.throws(() => scene.pad('10:fire'), /no button called/);
    assert.throws(() => scene.pad('10:cross:1:2'), /not frame:buttons/);
    assert.throws(() => scene.pad('soon:cross'), /not a frame/);
});
check('scenes: a picture of ps2-core becomes a PNG with the same dots', () => {
    const ppm = Buffer.concat([Buffer.from('P6\n3 2\n255\n'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])]);
    const png = scene.png(ppm);
    assert.strictEqual(png.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
    const p = picture(png);
    assert.deepStrictEqual([p.w, p.h, p.dot(0, 0), p.dot(2, 1)], [3, 2, [1, 2, 3], [16, 17, 18]]);
});
check('scenes: every recipe in tools/scenes can be read, its scripts are sound, and its scenes start at places it keeps', () => {
    const dir = path.join(ROOT, 'tools/scenes');
    const files = fs.readdirSync(dir).filter((n) => /\.json$/.test(n));
    assert(files.length >= 1);
    files.forEach((n) => {
        const r = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        assert(/^[a-z0-9-]+$/.test(r.name) && r.title && r.about && r.steps.length && r.scenes.length, n);
        // a game may take its chance from the console's clock: without a fixed one, the same presses end elsewhere
        assert(Number.isInteger(r.clock) && r.clock > 946684800 && r.clock < 4102444800, n + ': a recipe says what time the console\'s clock shows at the start');
        const kept = {};
        r.steps.forEach((st) => {
            assert(st.frames > 0, n);
            scene.pad(st.pad || '').split(',').forEach((step) => { if (step) assert(Number(step.split(':')[0]) < st.frames, n + ': a press after the end of its step: ' + step); });
            if (st.keep) kept[st.keep] = true;
        });
        r.scenes.forEach((sc) => { assert(kept[sc.from] && sc.frames > 0 && sc.name, n + ': ' + sc.name); scene.pad(sc.pad || ''); });
    });
});

/* ---------- the emulator itself, where this computer can run it ---------- */
if (!core.canRun()) console.log('skip the emulator itself: loader/ps2-core is a program for x86-64 Linux (this is ' + process.platform + ' ' + process.arch + (process.platform === 'win32' ? ' without WSL' : '') + ')');
else {
    const how = core.ask(['--version'], 30000).how;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps2-test-'));
    const rev = haveCore ? build.revision() : '[0-9a-f]{7}';
    try {
        check('emulator (' + how + '): it says what it is, and its light check needs no BIOS and leaves nothing behind', () => {
            let r = core.ask(['--version'], 30000);
            assert(r.ok && new RegExp('^ps2-core 1 LRPS2 ' + rev + '$').test(r.out), r.out + r.err);
            r = core.ask(['--check'], 30000, { cwd: tmp });
            assert(r.ok && new RegExp('^ok ps2-core 1 LRPS2 ' + rev + '$').test(r.out), r.out + ' ' + r.err);
            assert.deepStrictEqual(fs.readdirSync(tmp), [], 'the check left files behind');
        });
        check('emulator (' + how + '): the memory check: code written and run, the console\'s memory mapped twice, 4 GB of addresses, a fault handed back, a real fault ending it plainly, and the emulator\'s own start up to the missing BIOS', () => {
            const r = core.ask(['--check', 'memory'], 60000, { cwd: tmp });
            assert(r.ok && /: memory ok$/.test(r.out), r.out + ' ' + r.err.split('\n').slice(-3).join(' | '));
            const steps = r.err.split('\n').filter((l) => /^ps2-core: memory: /.test(l));
            assert.strictEqual(steps.length, 6, steps.join(' | '));
            steps.forEach((l) => assert(/: ok$/.test(l), l));
            assert(/Could not find any valid PS2 BIOS/.test(r.err), 'the emulator did not get as far as looking for a BIOS');
            assert.deepStrictEqual(fs.readdirSync(tmp), [], 'the check left files behind');
        });
        check('emulator (' + how + '): it knows every setting the benchmark wants to try, and the software renderer', () => {
            const known = bench.options();
            assert(Object.keys(known).length > 60, Object.keys(known).length + ' options');
            assert(known.pcsx2_renderer.values.indexOf('Software (SW)') >= 0, known.pcsx2_renderer.values.join('|'));
            assert.deepStrictEqual(bench.unknown(known), []);
            // the pads this project reads have no ANALOG button: the emulator's pads start with their sticks on
            assert.deepStrictEqual([known.pcsx2_analog_mode1.def, known.pcsx2_analog_mode2.def], ['enabled', 'enabled']);
        });
        check('emulator (' + how + '): a gamepad script that is not one is refused before anything starts', () => {
            ['5:1,3:1', '5', '5:1:2', 'x:1', '5:1:0:0:0:99999'].forEach((bad) => {
                const r = core.ask(['--bench', '1', '--system', { path: tmp }, '--pad', bad], 30000);
                assert(r.status === 64 && /--pad/.test(r.err), bad + ': exit ' + r.status + ' ' + r.err);
            });
            // and a clock with no time given
            const r = core.ask(['--bench', '1', '--system', { path: tmp }, '--clock'], 30000);
            assert.strictEqual(r.status, 64, 'exit ' + r.status + ' ' + r.err);
            assert.deepStrictEqual(fs.readdirSync(tmp), []);
        });
        check('emulator (' + how + '): without a BIOS a timed run and a game both end with a plain message, not a crash', () => {
            const sys = path.join(tmp, 'sys'), saves = path.join(tmp, 'saves'), game = path.join(ROOT, 'loader/games/Pad_Test.elf');
            fs.mkdirSync(sys); fs.mkdirSync(saves);
            const env = { PS2_CORE_ALLOW_ROOT: '1' };
            let r = core.ask(['--bench', '10', '--system', { path: sys }, '--saves', { path: saves }, '--game', { path: game }], 60000, { env });
            assert.strictEqual(r.status, 3, 'exit ' + r.status + ' ' + r.err.split('\n').pop());
            const j = JSON.parse(r.out.split('\n').pop());
            assert(j.ok === false && /BIOS/.test(j.error), r.out);
            // as the loader will start it: packets on standard output. 'h' says what it is, 'l' is a line of the
            // emulator's log, 'g' says that the game did not load
            r = core.ask(['--system', { path: sys }, '--saves', { path: saves }, '--game', { path: game }], 60000, { env, raw: true, input: Buffer.alloc(0) });
            const b = r.out, packets = [];
            for (let o = 0; o + 5 <= b.length;) { const n = b.readUInt32LE(o + 1); packets.push({ type: String.fromCharCode(b[o]), text: b.slice(o + 5, o + 5 + n).toString('utf8') }); o += 5 + n; }
            assert(/^hl*g$/.test(packets.map((p) => p.type).join('')), packets.map((p) => p.type).join(''));
            assert.deepStrictEqual(JSON.parse(packets[0].text), { proto: 1, core: 'LRPS2', rev: JSON.parse(packets[0].text).rev, cpu: 'recompiler' });
            assert(packets.some((p) => p.type === 'l' && /BIOS/.test(p.text)), 'the log does not say what was missing');
            const last = JSON.parse(packets[packets.length - 1].text);
            assert(last.ok === false && /BIOS/.test(last.error), packets[packets.length - 1].text);
            assert.strictEqual(r.status, 3);
        });
        check('emulator (' + how + '): the room in a folder', () => {
            let r = core.ask(['--free', { path: tmp }], 30000);
            assert(r.ok && /^\d+ (-1|\d+)$/.test(r.out) && Number(r.out.split(' ')[0]) > 0, r.out + r.err);
            r = core.ask(['--free', { path: path.join(tmp, 'no-such-folder') }], 30000);
            assert(!r.ok, 'a folder that is not there');
        });
        const sh = (args) => (process.platform === 'win32' ? spawnSync('wsl.exe', ['-e'].concat(args), { encoding: 'utf8', windowsHide: true, cwd: ROOT }) : spawnSync(args[0], args.slice(1), { encoding: 'utf8', cwd: ROOT }));
        if (sh(['sh', '-c', 'command -v objdump && command -v readelf']).status !== 0) console.log('skip the look at every instruction in ps2-core: no objdump here');
        else check('emulator: no instruction in the file is one the head unit\'s Atom lacks (tools/check-elf.sh)', () => {
            const r = sh(['bash', 'tools/check-elf.sh', 'loader/ps2-core']);
            assert(r.status === 0 && /^ok   loader\/ps2-core /.test(r.stdout), String(r.stdout) + String(r.stderr));
            const g = sh(['bash', 'tools/check-elf.sh', '--dynamic', 'loader/ps2-core-gl']);
            assert(g.status === 0 && /^ok   loader\/ps2-core-gl /.test(g.stdout), String(g.stdout) + String(g.stderr));
        });
        check('emulator with the GPU renderer (' + how + '): it says what it is, and a device that is no render node is left alone', () => {
            const v = core.ask(['--version'], 20000, { gl: true });
            assert(v.ok && /^ps2-core \d+ LRPS2 [0-9a-f]{7}$/.test(v.out), v.out + v.err);
            const p = core.ask(['--gl-probe', '--gl-device', '/dev/null'], 20000, { gl: true });
            assert(p.status === 1 && /not a GPU's render node/.test(p.err) && /^no display/.test(p.out), p.status + ' ' + p.out + ' ' + p.err);
        });
    } finally {
        try { (function rm(d) { fs.readdirSync(d).forEach((n) => { const f = path.join(d, n); if (fs.lstatSync(f).isDirectory()) rm(f); else fs.unlinkSync(f); }); fs.rmdirSync(d); })(tmp); } catch (e) { /* the system's temporary folder is cleared by itself */ }
    }
}

/* ---------- with a BIOS: Pad Test played ---------- */
// PS2_BIOS=<the owner's BIOS file> switches this part on. The file is linked into a scratch folder, never copied.
const acheck = async (name, fn) => {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (process.env.TEST_VERBOSE ? String(e && e.stack) : String(e && e.message).split('\n')[0])); }
};
const near = (got, want, slack) => got.every((v, i) => Math.abs(v - want[i]) <= (slack || 10));

async function played() {
    const bios = process.env.PS2_BIOS;
    if (!core.canRun()) return;
    if (!bios) { console.log('skip Pad Test played: no BIOS named (PS2_BIOS=<file>, the owner\'s own; it is linked, never copied)'); return; }
    const { session, BTN } = require('./play');
    const game = { path: path.join(ROOT, 'loader/games/Pad_Test.elf') };
    const dir = core.scratch(bios), env = { PS2_CORE_ALLOW_ROOT: '1' };
    const base = ['--system', dir, '--saves', dir + '/saves', '--game', game];
    const GREY = [0x50, 0x50, 0x50], WHITE = [0xf0, 0xf0, 0xf0], AMBER = [0xf0, 0xc0, 0x00], WELL = [0x10, 0x20, 0x30];
    try {
        await acheck('played: the self-check with a BIOS: two seconds of Pad Test as fast as they go, and pictures come of it', () => {
            const r = core.ask(['--check', '--system', dir, '--game', game], 120000, { env });
            const m = /^ok ps2-core 1 LRPS2 [0-9a-f]+: 120 frames in (\d+) ms, (\d+) pictures of 640x448$/.exec(r.out.split('\n').pop());
            // (the first of those frames are the console starting: not every one of them has a picture)
            assert(r.ok && m && Number(m[2]) >= 60, r.out + ' ' + r.err.split('\n').pop());
            console.log('     (' + m[1] + ' ms for 2 s of the test program here: ' + Math.round(2000 / Math.max(1, Number(m[1]))) + ' times a PlayStation 2\'s speed on this computer, which is no head unit)');
        });
        await acheck('played: 60 pictures a second of 640 x 448, sound at 48000 Hz, a button, a stick and a trigger\'s pressure reach the game, and a tone comes back', async () => {
            const g = session(base.concat(['--state', dir + '/pad.state']), { env });
            try {
                await g.until('the game', () => g.game || g.exit !== null, 30000);
                assert(g.game && g.game.ok, JSON.stringify(g.game) + ' ' + g.err.split('\n').pop());
                assert.deepStrictEqual([g.hello.core, g.game.rate, g.game.w, g.game.h, g.game.pal, g.game.resumed, g.game.rgb32], ['LRPS2', 48000, 640, 448, false, false, true], JSON.stringify(g.game));
                assert(Math.abs(g.game.fps - 59.94) < 0.1, 'fps ' + g.game.fps);
                g.pad(0, 0, 0, 0, 0, 0, 0);
                g.sound(true);
                g.run(true);
                // the program needs a moment: the second processor is started afresh, the gamepad found and switched to its sticks
                await g.until('the gamepad on the screen', () => g.last && near(g.dot(504, 232), GREY) && near(g.dot(256, 244), WHITE), 20000);
                assert.deepStrictEqual([g.last.w, g.last.h, g.last.px.length], [640, 448, 640 * 448 * 4]);
                const p0 = g.pictures, a0 = g.soundBytes, t0 = Date.now();
                await g.wait(2000);
                const secs = (Date.now() - t0) / 1000, pps = (g.pictures - p0) / secs, bps = (g.soundBytes - a0) / secs;
                assert(pps > 54 && pps < 63, pps.toFixed(1) + ' pictures a second');
                assert(bps > 0.9 * 192000 && bps < 1.1 * 192000, Math.round(bps) + ' bytes of sound a second');
                assert(g.loud < 200, 'sound while no button is held: ' + g.loud);
                // cross: its key lights up blue and a tone plays
                g.pad(BTN.CROSS, 0, 0, 0, 0, 0, 0);
                await g.until('the cross key to light', () => near(g.dot(504, 232), [0x60, 0xa0, 0xf0]), 3000);
                g.loud = 0;
                await g.until('the tone', () => g.loud > 1000, 3000);
                // the left stick pushed right: its dot moves to the right edge of its well
                g.pad(0, 32767, 0, 0, 0, 0, 0);
                await g.until('the stick\'s dot', () => near(g.dot(296, 244), WHITE) && near(g.dot(256, 244), WELL, 24) && near(g.dot(504, 232), GREY), 3000);
                // L2 half pressed: half of the bar under its key
                g.pad(BTN.L2, 0, 0, 0, 0, 128, 0);
                await g.until('L2 half pressed', () => near(g.dot(150, 118), AMBER) && !near(g.dot(210, 118), AMBER), 3000);
                g.pad(BTN.L2, 0, 0, 0, 0, 255, 0);
                await g.until('L2 fully pressed', () => near(g.dot(150, 118), AMBER) && near(g.dot(210, 118), AMBER), 3000);
                g.pad(0, 0, 0, 0, 0, 0, 0);
                await g.until('figures', () => g.figures.length >= 2, 5000);
                const f = g.figures[g.figures.length - 1];
                assert(f.fps > 57 && f.fps < 62, JSON.stringify(f));
                console.log('     (at the console\'s pace here: ' + f.cpu + ' % of one processor over all threads, ' + Math.round(f.kb / 1024) + ' MB held)');
                // where it was left: written when asked, and when it is told to go
                g.send('S');
                await g.until('the saved place', () => g.saved.length >= 1, 20000);
                assert(g.saved[0].ok && g.saved[0].bytes > 30 << 20 && g.saved[0].bytes < 80 << 20, JSON.stringify(g.saved[0]));
                g.send('Q', Buffer.from([1]));
                await g.until('the end', () => g.exit !== null, 20000);
                assert.strictEqual(g.exit, 0, 'exit ' + g.exit + ' ' + g.err.split('\n').pop());
            } finally { g.stop(); }
        });
        await acheck('played: it goes on from where it was left, and the pictures can go into the renderer\'s frame file instead', async () => {
            const ff = '/dev/shm/mgu-video-ps2-test-' + process.pid;
            const g = session(base.concat(['--state', dir + '/pad.state', '--resume', '--frames', ff]), { env });
            try {
                await g.until('the game', () => g.game || g.exit !== null, 30000);
                assert(g.game && g.game.ok && g.game.resumed === true && g.game.frames === ff, JSON.stringify(g.game) + ' ' + g.err.split('\n').pop());
                g.pad(0, 0, 0, 0, 0, 0, 0);
                g.run(true);
                await g.wait(1500);
                assert.strictEqual(g.pictures, 0, 'pictures still came through the connection');
                const head = (hex) => { const b = Buffer.from(hex, 'hex'); return { magic: b.readUInt32LE(0), version: b.readUInt32LE(4), w: b.readUInt32LE(8), h: b.readUInt32LE(12), seq: b.readUInt32LE(16), slot: b.readUInt32LE(20), nslot: b.readUInt32LE(24) }; };
                const h1 = head(core.sh('head -c 64 ' + core.q(ff) + ' | od -An -v -tx1 | tr -d " \\n"'));
                await g.wait(500);
                const h2 = head(core.sh('head -c 64 ' + core.q(ff) + ' | od -An -v -tx1 | tr -d " \\n"'));
                assert.deepStrictEqual([h1.magic, h1.version, h1.w, h1.h, h1.nslot], [0x4656474d, 1, 640, 448, 3], JSON.stringify(h1));
                assert(h1.seq > 30 && h2.seq - h1.seq > 15 && h2.seq - h1.seq < 60 && h2.slot < 3, JSON.stringify([h1, h2]));
                assert.strictEqual(Number(core.sh('stat -c %s ' + core.q(ff))), 64 + 3 * (640 * 448 * 3 / 2));
                // the picture in it: the brightness of the left stick's dot and of the well beside it
                const slot = Number(core.sh('dd if=' + core.q(ff) + ' bs=1 skip=' + (64 + h2.slot * 430080 + 244 * 640 + 256) + ' count=1 2>/dev/null | od -An -tu1'));
                assert(slot > 200, 'the dot in the frame file is ' + slot);
                // The renderer keeps a picture's shape, so the picture is made in the shape of its place on the screen:
                // a TV's four to three is 640 x 480 (higher, nothing lost), 16 to 9 is 796 x 448 (wider). A new size
                // is a new file, which the app names to the renderer again.
                const ino = () => core.sh('stat -c %i ' + core.q(ff));
                const i1 = ino();
                g.send('V', Buffer.from('ps2_shape=960x720'));
                await g.wait(700);
                const h3 = head(core.sh('head -c 64 ' + core.q(ff) + ' | od -An -v -tx1 | tr -d " \\n"'));
                assert.deepStrictEqual([h3.magic, h3.w, h3.h, h3.nslot], [0x4656474d, 640, 480, 3], JSON.stringify(h3));
                assert(h3.seq > 10 && ino() !== i1 && Number(core.sh('stat -c %s ' + core.q(ff))) === 64 + 3 * (640 * 480 * 3 / 2), 'not a new file of the new size: ' + JSON.stringify(h3));
                // (the dot is where it was, a little lower: line 244 of 448 is line 261 of 480)
                const dot = Number(core.sh('dd if=' + core.q(ff) + ' bs=1 skip=' + (64 + h3.slot * 460800 + 261 * 640 + 256) + ' count=1 2>/dev/null | od -An -tu1'));
                assert(dot > 200, 'the dot in the higher picture is ' + dot);
                g.send('V', Buffer.from('ps2_shape=1280x720'));
                await g.wait(700);
                const h4 = head(core.sh('head -c 64 ' + core.q(ff) + ' | od -An -v -tx1 | tr -d " \\n"'));
                assert.deepStrictEqual([h4.magic, h4.w, h4.h], [0x4656474d, 796, 448], JSON.stringify(h4));
                const dot2 = Number(core.sh('dd if=' + core.q(ff) + ' bs=1 skip=' + (64 + h4.slot * (796 * 448 * 3 / 2) + 244 * 796 + Math.round(256 * 795 / 639)) + ' count=1 2>/dev/null | od -An -tu1'));
                assert(dot2 > 200, 'the dot in the wider picture is ' + dot2);
                g.send('V', Buffer.from('ps2_shape=1836x720'));
                await g.wait(700);
                const h5 = head(core.sh('head -c 64 ' + core.q(ff) + ' | od -An -v -tx1 | tr -d " \\n"'));
                assert.deepStrictEqual([h5.w, h5.h], [1142, 448], JSON.stringify(h5));
                await g.until('figures', () => g.figures.length >= 4, 5000);
                assert(g.figures[g.figures.length - 1].fps > 57, 'the widest picture costs the game its pace here: ' + JSON.stringify(g.figures[g.figures.length - 1]));
                g.send('Q', Buffer.from([0]));
                await g.until('the end', () => g.exit !== null, 20000);
                assert.strictEqual(g.exit, 0);
                assert.strictEqual(core.sh('ls ' + core.q(ff) + ' 2>/dev/null || true'), '', 'the frame file was left behind');
            } finally { g.stop(); core.sh('rm -f ' + core.q(ff)); }
        });
        await acheck('played: a timed run with nobody at the gamepad: a script presses cross, the place is kept, and a later run goes on from it', () => {
            const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ps2-scene-'));
            const at = path.join(out, 'held.state'), on = path.join(out, 'let-go.state');
            try {
                let j = scene.play({ bios, game: game.path, frames: 900, pad: '600:cross', to: at, clock: 1100000000 });
                assert(j.ok && j.resumed === false && j.skipped === 900, JSON.stringify(j));
                let p = picture(fs.readFileSync(j.png));
                assert.deepStrictEqual([p.w, p.h], [640, 448]);
                assert(near(p.dot(504, 232), [0x60, 0xa0, 0xf0]), 'the cross key is ' + p.dot(504, 232));
                assert(fs.statSync(at).size > 30 << 20, 'the kept place is ' + fs.statSync(at).size + ' bytes');
                j = scene.play({ bios, game: game.path, frames: 120, from: at, to: on });
                assert(j.ok && j.resumed === true, JSON.stringify(j));
                p = picture(fs.readFileSync(j.png));
                assert(near(p.dot(504, 232), GREY) && near(p.dot(256, 244), WHITE), 'after going on with no button held: ' + p.dot(504, 232));
                // and the timed run's own figures: every frame of Pad Test is a new picture
                const r = core.ask(['--bench', '120', '--skip', '30', '--system', dir, '--saves', dir + '/saves', '--game', game, '--state', { path: at }, '--resume'], 120000, { env });
                j = JSON.parse(r.out.split('\n').pop());
                assert(j.ok && j.resumed && j.frames === 120 && j.new >= 118 && j.new <= 120 && j.ms_frame_p99 >= j.ms_frame && j.ms_frame_max >= j.ms_frame_p99, r.out);
            } finally { fs.readdirSync(out).forEach((n) => fs.unlinkSync(path.join(out, n))); fs.rmdirSync(out); }
        });
        await acheck('played: nothing was written where the owner keeps the BIOS', () => {
            const kept = fs.readdirSync(path.dirname(bios)).length;
            assert.strictEqual(kept, Number(process.env.PS2_BIOS_FILES || kept));
            assert(/scph|SCPH|bios/i.test(core.sh('ls ' + core.q(dir + '/pcsx2/bios'))));
        });
    } finally { core.drop(dir); }
}

played().then(() => {
    console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed');
    process.exit(failed ? 1 : 0);
}, (e) => { console.log('FAIL ' + (e && e.stack)); process.exit(1); });
