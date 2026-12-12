'use strict';
/**
 * build.js - LRPS2 (vendor/lrps2, unchanged) + ps2_core.c -> the emulator, a program of its own:
 *
 *   node core/build.js          (npm run build:core)        loader/ps2-core, for the head unit (and any x86-64 Linux)
 *   node core/build.js --check  builds into a temporary folder and says whether loader/ps2-core is what this source gives
 *   node core/build.js --list   prints the sources and the flags, and builds nothing
 *   node core/build.js --gl --out DIR   A TRIAL FOR THE PC, never the file the Store installs: the same, with the
 *                               emulator's OpenGL renderer built in, as a glibc program that opens the machine's
 *                               own libEGL (core/gl_trial.h). Refuses to write into loader/
 *
 * Taken from ps1-idrive's core/build.js. What is different here, and why:
 *   - The file list is read from the core's own Makefile.common, not written out here. LRPS2 has some 370 files
 *     and its tree changes daily; a list kept by hand would be wrong at the next pin. The small reader below
 *     knows the handful of make's forms that file uses, and stops at one it does not know.
 *   - Two of the files are C++ (the hardware renderer's, which the core links whatever renderer is chosen), so
 *     the link is by zig c++, which brings its own C++ library and links it in.
 *   - The core's game database (GameIndex.yaml, the per-game fixes) is made into a C file as the core's own
 *     tools/gen_gamedb_builtin.sh does, but here and into the temporary folder: the submodule stays untouched,
 *     and a Windows PC needs no shell for it.
 *
 * The recipe:
 *   - zig as the compiler for x86_64-linux-musl: one statically linked file that asks the head unit for no
 *     library at all. -march=silvermont asks for nothing the head unit's Atom A3960 lacks.
 *   - The flags are the core's Makefile for "platform=unix" on x86-64 with HAVE_OPENGL=0, HAVE_VULKAN=0 and
 *     ENABLE_MULTI_ISA=0: the software renderer only, with nothing that opens a GPU, and one build of the
 *     vector code at SSE4.1 instead of three (SSE4.1, AVX, AVX2) chosen from when it starts. So no AVX code is
 *     in the file at all, and the PC runs the same code the head unit would.
 *   - core/ps2_core.c is the frontend: libretro on one side, a stream of packets for the app on the other.
 *
 * Needs zig 0.14.1 (`pip install --target .cache/py14 ziglang==0.14.1`; or ZIG="path to zig"). Two builds give
 * the same bytes.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CORE = path.join(ROOT, 'vendor', 'lrps2');
const WIN = process.platform === 'win32';
/* --gl: a trial for the PC only, never the file the Store installs. The emulator's OpenGL renderer is built in,
 * and the program is no longer one static file: it opens the machine's own libEGL when it runs, so it is a glibc
 * program (nothing newer than glibc 2.27, which is what the head unit has), with its C++ runtime linked in.
 * main() refuses to write such a build into loader/. core/gl_trial.h says what it is for. */
const GL = process.argv.indexOf('--gl') >= 0;
const TARGET = process.env.CORE_TARGET || (GL ? 'x86_64-linux-gnu.2.27' : 'x86_64-linux-musl');
const MARCH = process.env.CORE_MARCH || 'silvermont';
const OPT = process.env.OPT || '-O3';
const OUT = 'ps2-core';

/* ------------------------------------------------------------------ the core's own list of files */

/* What the core's Makefile would have set before it includes Makefile.common, for this build. */
const MAKE_VARS = {
    CORE_DIR: '.', platform: 'unix', arch: '',
    HAVE_OPENGL: '0', HAVE_VULKAN: '0', GLES: '0', GLES3: '0', HAVE_PCAP: '0', PROFILER: '0',
    NEED_THREADING: '1', FRONTEND_SUPPORTS_RGB565: '1', C89_EMITTER: '1', STATIC_LINKING: '0',
    IS_ARM64: '', IS_WINDOWS: '',
    SOURCES_C: '', SOURCES_CXX: '', SOURCES_ASM: '', FLAGS: '', CFLAGS: '', CXXFLAGS: '', INCFLAGS: ''
};

/** $(NAME) and $(findstring a,b), as far as Makefile.common uses them */
function expand(text, vars) {
    let out = '', i = 0;
    while (i < text.length) {
        if (text[i] !== '$' || text[i + 1] !== '(') { out += text[i++]; continue; }
        let depth = 1, j = i + 2;
        while (j < text.length && depth) { if (text[j] === '(') depth++; else if (text[j] === ')') depth--; j++; }
        if (depth) throw new Error('Makefile.common: an unclosed $( in: ' + text);
        const inner = text.slice(i + 2, j - 1);
        const fn = /^findstring\s+([^,]*),(.*)$/.exec(inner);
        if (fn) out += expand(fn[2], vars).indexOf(expand(fn[1], vars)) >= 0 ? expand(fn[1], vars) : '';
        else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(inner)) {
            if (!(inner in vars)) throw new Error('Makefile.common asks for $(' + inner + '), which this build does not set');
            out += vars[inner];
        } else throw new Error('Makefile.common: a form this reader does not know: $(' + inner + ')');
        i = j;
    }
    return out;
}

function readMakefileCommon(file, given) {
    const vars = Object.assign({}, given);
    const lines = fs.readFileSync(file, 'utf8').replace(/\r/g, '').replace(/\\\n/g, ' ').split('\n');
    const stack = [];                                   // { on: this branch is live, taken: a branch of it was, outer: the one around it is live }
    const live = () => stack.every((s) => s.on);
    const cond = (kind, rest) => {
        const m = /^\(\s*(.*?)\s*,\s*(.*?)\s*\)\s*$/.exec(rest);
        if (!m) throw new Error('Makefile.common: a condition this reader does not know: ' + kind + ' ' + rest);
        const same = expand(m[1], vars).trim() === expand(m[2], vars).trim();
        return kind === 'ifeq' ? same : !same;
    };
    lines.forEach((raw) => {
        const line = raw.replace(/#.*$/, '').trim();
        let m;
        if (!line) return;
        if ((m = /^(ifeq|ifneq)\s+(.*)$/.exec(line))) {
            const outer = live();
            const on = outer && cond(m[1], m[2]);
            stack.push({ on, taken: on, outer });
        } else if ((m = /^else\s+(ifeq|ifneq)\s+(.*)$/.exec(line))) {
            const s = stack[stack.length - 1];
            s.on = s.outer && !s.taken && cond(m[1], m[2]);
            s.taken = s.taken || s.on;
        } else if (line === 'else') {
            const s = stack[stack.length - 1];
            s.on = s.outer && !s.taken;
            s.taken = true;
        } else if (line === 'endif') {
            stack.pop();
        } else if ((m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(:=|\+=|=)\s*(.*)$/.exec(line))) {
            if (!live()) return;
            const value = expand(m[3], vars).replace(/\s+/g, ' ').trim();
            vars[m[1]] = m[2] === '+=' ? ((vars[m[1]] || '') + ' ' + value).trim() : value;
        } else throw new Error('Makefile.common: a line this reader does not know: ' + line);
    });
    if (stack.length) throw new Error('Makefile.common: an ifeq without its endif');
    return vars;
}

const words = (s) => (s || '').split(/\s+/).filter(Boolean);
const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i);
const rel = (p) => p.replace(/^\.\//, '');

/* The Makefile gives these two groups one more flag (line 777: the software renderer's arithmetic has to come
 * out the same whatever the compiler would like to fuse). */
const FP_STRICT = /^pcsx2\/GS\/Renderers\/(SW\/|Common\/GSVertexTrace)/;

/* libretro-common's decoders build faster versions of their inner loops beside the plain one, each marked for
 * the compiler with a processor of its own, and choose between them when the program starts. This build wants
 * none of them: the head unit has neither AVX nor BMI2, and the PC should run what the head unit runs. Each file
 * has a switch of its own for that:
 *   - __SCE__ in three of them (AVX2, AVX-512): "build only what the whole build enables". It is the PlayStation
 *     compiler's name, and nothing else in the tree reads it. It also gets around zig 0.14.1's clang 19, which
 *     refuses the AVX-512 versions as they are written.
 *   - RZSTD_NO_BMI2 in the Zstandard decoder (BMI2).
 * What stays is one LZCNT instruction in the FLAC decoder, written out by hand and used only where the processor
 * says it has it. tools/check-elf.sh looks at the built file for all of this. */
const BASELINE_ONLY = [
    [/^libretro\/libretro-common\/encodings\/encoding_(xxh3|deflate|crc32)\.c$/, '-D__SCE__'],
    [/^libretro\/libretro-common\/encodings\/encoding_rzstd\.c$/, '-DRZSTD_NO_BMI2']
];

/* Everything in the emulator that chooses code by the processor asks libretro-common's cpu_features_get()
 * (common/CpuFeatures.h). Every file but the one that answers is compiled with that name spelled as the
 * frontend's function, which asks the real one and leaves AVX out (core/ps2_core.c). So nothing in the program
 * can choose AVX, on any processor. (The linker's --wrap would do the same; zig's linker has none.) */
const FEATURES = 'libretro/libretro-common/features/features_cpu.c';
const ASK_FRONTEND = 'mgu_cpu_features';

/* The one place where the emulator asks this computer what time it is: to set the console's clock when a game
 * starts. It is compiled as a call to the frontend's mgu_time(), which can give a fixed answer (--clock), so that
 * a game which takes its chance from the clock can be played the same way twice (core/ps2_core.c). */
const CLOCK = 'pcsx2/CDVD/CDVD.c';

function plan() {
    const v = readMakefileCommon(path.join(CORE, 'Makefile.common'), GL ? Object.assign({}, MAKE_VARS, { HAVE_OPENGL: '1' }) : MAKE_VARS);
    if (words(v.SOURCES_ASM).length) throw new Error('Makefile.common now lists assembler files: the build has to learn them');
    if (words(v.SOURCES_C).map(rel).indexOf(CLOCK) < 0) throw new Error('Makefile.common no longer lists ' + CLOCK + ', where the console\'s clock is set');
    const one = (lang) => (src) => ({ src: rel(src), lang,
        flags: [].concat(FP_STRICT.test(rel(src)) ? ['-ffp-contract=off'] : [], BASELINE_ONLY.filter((b) => b[0].test(rel(src))).map((b) => b[1]),
            rel(src) === FEATURES ? [] : ['-Dcpu_features_get=' + ASK_FRONTEND], rel(src) === CLOCK ? ['-Dtime=mgu_time'] : []) });
    return {
        sources: uniq(words(v.SOURCES_C)).map(one('c')).concat(uniq(words(v.SOURCES_CXX)).map(one('c++'))),
        // Makefile.common's own: the include folders, and the defines it adds for this choice of parts
        flags: words(v.INCFLAGS).map((f) => f.replace(/^-I\.\//, '-I').replace(/^-I\.$/, '-I.')).concat(words(v.FLAGS))
    };
}

/* The core's Makefile, for platform=unix on x86-64, not a debug build; the line each comes from:
 *   95, 97     -DHAVE_MMAP -D_GNU_SOURCE
 *   830        -DNDEBUG -fno-strict-aliasing (and -O3, which is OPT above)
 *   854        -ffunction-sections -fdata-sections
 *   869, 870   -msse -msse2 -msse4.1 -mfxsr, and -msse3 for C++ (all within -march=silvermont)
 *   931-939    -DSTDC_HEADERS -D__STDC_LIMIT_MACROS -D__LIBRETRO__ -D_FILE_OFFSET_BITS=64 -D__STDC_CONSTANT_MACROS
 *   914, 957   C++: -DPCSX2_C89_EMITTER -std=c++17 -fno-rtti -fno-exceptions
 *   958        C: -std=gnu99
 * Left out: -fPIC and what goes with it (this is a program, not a library a frontend loads), the warnings, and
 * -MMD -MP (make's own bookkeeping). */
const COMMON = ['-DHAVE_MMAP', '-D_GNU_SOURCE', '-DNDEBUG', '-fno-strict-aliasing', '-ffunction-sections', '-fdata-sections',
    '-msse', '-msse2', '-msse4.1', '-mfxsr',
    '-DSTDC_HEADERS', '-D__STDC_LIMIT_MACROS', '-D__LIBRETRO__', '-D_FILE_OFFSET_BITS=64', '-D__STDC_CONSTANT_MACROS',
    '-Wno-everything', '-fno-ident',
    // the emulator prints when it was built; a fixed answer keeps two builds of the same source the same file
    '-D__DATE__="-"', '-D__TIME__="-"'];
const CFLAGS = ['-std=gnu99'];
const CXXFLAGS = ['-msse3', '-DPCSX2_C89_EMITTER', '-std=c++17', '-fno-rtti', '-fno-exceptions'];

function zig() {
    if (process.env.ZIG) return process.env.ZIG.split(' ');
    const local = path.join(ROOT, '.cache', 'py14', 'ziglang', WIN ? 'zig.exe' : 'zig');
    return fs.existsSync(local) ? [local] : [WIN ? 'python' : 'python3', '-m', 'ziglang'];
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const slash = (p) => p.replace(/\\/g, '/');
/** the core's commit: its first seven digits, whatever length this copy of git would shorten it to */
function revision() {
    const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: CORE, encoding: 'utf8' });
    return r.status === 0 && /^[0-9a-f]{40}/.test(r.stdout) ? r.stdout.slice(0, 7) : 'unknown';
}

/** bin/resources/GameIndex.yaml as a C file, with what tools/gen_gamedb_builtin.sh writes around the bytes */
function gameDatabase(out) {
    const yaml = fs.readFileSync(path.join(CORE, 'bin', 'resources', 'GameIndex.yaml'));
    const parts = ['/* Made by core/build.js from bin/resources/GameIndex.yaml, as tools/gen_gamedb_builtin.sh makes it. */\n',
        '#include <stddef.h>\n\nextern const unsigned char g_gameDatabaseBuiltin[];\nextern const size_t g_gameDatabaseBuiltinSize;\n\n',
        'const unsigned char g_gameDatabaseBuiltin[] = {\n'];
    for (let i = 0; i < yaml.length; i += 20) {
        let line = '';
        for (let j = i; j < yaml.length && j < i + 20; j++) line += yaml[j] + ',';
        parts.push(line + '\n');
    }
    parts.push('};\n\nconst size_t g_gameDatabaseBuiltinSize = sizeof(g_gameDatabaseBuiltin);\n');
    fs.writeFileSync(out, parts.join(''));
}

/** compile every source to an object in objDir, `jobs` at a time: a Promise of the objects' paths */
function compile(sources, objDir, common, jobs) {
    const z = zig();
    let next = 0, failed = null, running = 0;
    const objs = sources.map((s) => path.join(objDir, (path.isAbsolute(s.src) ? 'front_' + path.basename(s.src) : s.src.replace(/[\\/]/g, '_')).replace(/\.(c|cpp)$/, '.o')));
    return new Promise((resolve, reject) => {
        const pump = () => {
            if (failed) { if (!running) reject(failed); return; }
            if (next >= sources.length) { if (!running) resolve(objs); return; }
            const i = next++, s = sources[i];
            // (an absolute source stays as it is: the frontend is not in the core's folder)
            const args = [s.lang === 'c++' ? 'c++' : 'cc', '-target', TARGET, '-march=' + MARCH, OPT]
                .concat(common, s.lang === 'c++' ? CXXFLAGS : CFLAGS, s.flags, ['-c', slash(s.src), '-o', slash(objs[i])]);
            running++;
            const p = spawn(z[0], z.slice(1).concat(args), { cwd: CORE, stdio: ['ignore', 'inherit', 'inherit'] });
            p.on('error', (e) => { failed = failed || e; });
            p.on('exit', (code) => {
                running--;
                if (code !== 0) failed = failed || new Error('zig failed on ' + s.src + ' (' + code + ')');
                pump();
            });
            if (running < jobs) pump();
        };
        pump();
    });
}

async function build(outDir, tmp, opts) {
    const rev = revision();
    const p = plan();
    const inc = path.join(tmp, 'inc');
    fs.mkdirSync(inc);
    fs.writeFileSync(path.join(inc, 'revision.h'), '#define REV "' + rev + '"\n');
    const db = path.join(tmp, 'GameDatabaseBuiltin.c');
    gameDatabase(db);
    const common = ['-DGIT_VERSION=" ' + rev + '"'].concat(p.flags, COMMON, ['-idirafter', slash(path.join(__dirname, 'compat'))]);
    // the core lists its database as pcsx2/GameDatabaseBuiltin.c, which its Makefile makes; here it is the one above
    const sources = p.sources.map((s) => (s.src === 'pcsx2/GameDatabaseBuiltin.c' ? { src: slash(db), lang: 'c', flags: [] } : s));
    if (!sources.some((s) => s.src === slash(db))) throw new Error('Makefile.common no longer lists pcsx2/GameDatabaseBuiltin.c');
    const mine = ['-I' + slash(inc), '-I' + slash(__dirname), '-Wall', '-Wno-unused-function'].concat(GL ? ['-DPS2_CORE_GL'] : []);
    const front = (opts.front || [slash(path.join(__dirname, 'ps2_core.c'))]).map((src) => ({ src, lang: 'c', flags: mine }));
    const own = [{ src: slash(path.join(__dirname, 'cpu_model.c')), lang: 'c', flags: [] }];
    const objs = await compile(sources.concat(own, front), tmp, common, Math.max(2, os.cpus().length));
    const out = path.join(outDir, OUT);
    const rsp = path.join(tmp, 'link.rsp');
    fs.writeFileSync(rsp, ['-target', TARGET, '-march=' + MARCH].concat(GL ? [] : ['-static'], ['-s', '-Wl,--gc-sections', '-Wl,--build-id=none', '-o', slash(out)])
        .concat(objs.map(slash), ['-lm', '-lpthread'], GL ? ['-ldl'] : []).map((a) => '"' + a.replace(/"/g, '\\"') + '"').join('\n'));
    const z = zig();
    const r = spawnSync(z[0], z.slice(1).concat(['c++', '@' + rsp]), { cwd: CORE, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('zig failed to link (' + (r.status === null ? r.signal || r.error : r.status) + ')');
    return out;
}

function rmrf(d) {
    fs.readdirSync(d).forEach((f) => {
        const p = path.join(d, f);
        try { if (fs.statSync(p).isDirectory()) rmrf(p); else fs.unlinkSync(p); } catch (e) { /* left */ }
    });
    try { fs.rmdirSync(d); } catch (e) { /* left */ }
}

async function main(argv) {
    if (!fs.existsSync(path.join(CORE, 'pcsx2', 'R5900.c'))) throw new Error('vendor/lrps2 is empty - run: git submodule update --init');
    if (argv.indexOf('--list') >= 0) {
        const p = plan();
        p.sources.forEach((s) => console.log(s.src + (s.flags.length ? '  ' + s.flags.join(' ') : '')));
        console.log('\n' + p.sources.length + ' files (' + p.sources.filter((s) => s.lang === 'c++').length + ' of them C++)\n' + p.flags.concat(COMMON).join(' '));
        return 0;
    }
    const check = argv.indexOf('--check') >= 0;
    const o = argv.indexOf('--out');
    if (GL && (check || o < 0 || path.resolve(argv[o + 1]) === path.join(ROOT, 'loader'))) {
        throw new Error('--gl is a trial for the PC and never the file the Store installs: give it --out with a folder of its own, such as .cache/trial-gl');
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps2-core-'));
    const outDir = check ? tmp : o >= 0 ? path.resolve(argv[o + 1]) : path.join(ROOT, 'loader');
    const f = argv.indexOf('--front');
    let differ = 0;
    try {
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);
        const out = await build(outDir, tmp, { front: f >= 0 ? [slash(path.resolve(argv[f + 1]))] : null });
        const own = path.join(ROOT, 'loader', OUT);
        if (check) {
            const same = fs.existsSync(own) && sha(own) === sha(out);
            if (!same) differ++;
            console.log('build: loader/' + OUT + (same ? ' is what this source gives' : ' is NOT what this source gives') + ' (SHA-256 ' + sha(out).slice(0, 16) + '...)');
        } else console.log('build: ' + path.relative(ROOT, out) + ', ' + fs.statSync(out).size + ' bytes, SHA-256 ' + sha(out) + ' (' + TARGET + ', ' + MARCH + ', ' + OPT + ', core ' + revision() + ')');
    } finally { if (!process.env.KEEP_TMP) rmrf(tmp); else console.log('build: left ' + tmp); }
    return differ;
}

if (require.main === module) {
    main(process.argv.slice(2)).then((d) => process.exit(d ? 1 : 0), (e) => { console.error('build: ' + e.message); process.exit(1); });
}
module.exports = { plan, readMakefileCommon, expand, revision, COMMON, CFLAGS, CXXFLAGS, TARGET, MARCH, zig };
