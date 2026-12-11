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
            assert(r.status === 0 && /^ok   loader\/ps2-core/.test(r.stdout), String(r.stdout) + String(r.stderr));
        });
    } finally {
        try { (function rm(d) { fs.readdirSync(d).forEach((n) => { const f = path.join(d, n); if (fs.lstatSync(f).isDirectory()) rm(f); else fs.unlinkSync(f); }); fs.rmdirSync(d); })(tmp); } catch (e) { /* the system's temporary folder is cleared by itself */ }
    }
}

console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed');
process.exit(failed ? 1 : 0);
