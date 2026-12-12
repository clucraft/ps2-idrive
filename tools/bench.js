'use strict';
/** bench.js - timed runs of ps2-core on this computer: every game given, under every setting worth knowing.
 *
 *   node tools/bench.js --bios FILE [--games DIR-or-FILE]... [--scenes FILE]... [--frames 1800] [--skip 600]
 *                       [--cpus 0,2,4,6] [--only baseline,mtvu] [--slow] [--no-pad-test]
 *                       [--gl core|es] [--env NAME=VALUE]...
 *   node tools/bench.js --list        the settings, and whether the emulator knows each of them
 *
 * --bios   the owner's BIOS dump. It is never copied: a link to it is put into a scratch folder outside the
 *          repository, because the emulator writes beside its BIOS (the console's settings) and beside its games'
 *          saves (memory cards). The scratch folder is removed at the end.
 * --games  folders or files, read where they are. Pad Test (loader/games/Pad_Test.elf) always runs first.
 * --scenes a list of places in games, kept by tools/scene.js (out/scenes/<name>.scenes.json): each is timed from
 *          its place, with the gamepad doing what the scene says. This is how a game is timed where it counts,
 *          and not on its makers' signs.
 * --bios-screen  also the BIOS with no game in the console, which needs nothing but the BIOS and is real work for
 *          the emulator: its start-up animation (frames 100 to 700), and the screen it then waits on (a console
 *          that has never been set up asks for its language; frames 900 to 2700).
 * --skip   frames run before the clock starts (the console's start-up); --frames, the frames timed.
 * --cpus   the processors the emulator may use, as taskset takes them. The head unit has four slow ones and its
 *          own software keeps about one and a half of them busy.
 * --slow   also the settings that are only there to show how slow they are (the interpreter).
 * --gl     a GPU does the drawing: desktop OpenGL ("core") or OpenGL ES ("es"). The emulator is then
 *          loader/ps2-core-gl (node core/build.js --gl), which is the one with the GPU renderer;
 *          loader/ps2-core has no such thing in it. Here it is this computer's GPU that draws (core/gpu.h).
 * --env    something for the emulator's environment, such as GALLIUM_DRIVER=d3d12, which under WSL has Mesa use
 *          the PC's GPU and not draw with the processor.
 *
 * Prints a table, and writes every run's full line to out/bench-<time>.jsonl (out/ is not in git).
 * EVERY FIGURE THIS PRINTS IS OF THIS COMPUTER. It says nothing about the head unit beyond which settings help
 * and by how much they help here.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('./core');
const scene = require('./scene');

const ROOT = core.ROOT;
const PAD_TEST = path.join(ROOT, 'loader', 'games', 'Pad_Test.elf');
const GAME = /\.(iso|chd|cso|zso|elf|cue|gz)$/i;

/* The levers PROMPT.md names, as LRPS2 29d310e spells them. Frame skipping is not among them: this core has no
 * such option. */
const SETTINGS = [
    { name: 'baseline', vars: {}, what: 'software renderer, 2 renderer threads, everything else as the core ships it' },
    { name: 'renderer 0 threads', vars: { pcsx2_sw_renderer_threads: '0' } },
    { name: 'renderer 1 thread', vars: { pcsx2_sw_renderer_threads: '1' } },
    { name: 'renderer 3 threads', vars: { pcsx2_sw_renderer_threads: '3' } },
    { name: 'nearest textures', vars: { pcsx2_texture_filtering: 'Nearest' }, what: 'the software renderer without the smoothing of textures' },
    { name: 'mtvu', vars: { pcsx2_mtvu: 'enabled' }, what: 'the second vector unit on a thread of its own' },
    { name: 'no instant vu1', vars: { pcsx2_instant_vu1: 'disabled' } },
    { name: 'ee 75%', vars: { pcsx2_ee_cycle_rate: '75% (Underclock)' }, what: 'a slower clock for the console\'s processor' },
    { name: 'ee 60%', vars: { pcsx2_ee_cycle_rate: '60% (Underclock)' } },
    { name: 'ee 50%', vars: { pcsx2_ee_cycle_rate: '50% (Underclock)' } },
    { name: 'skip mild', vars: { pcsx2_ee_cycle_skip: 'Mild Underclock' }, what: 'cycle skipping' },
    { name: 'skip moderate', vars: { pcsx2_ee_cycle_skip: 'Moderate Underclock' } },
    { name: 'skip maximum', vars: { pcsx2_ee_cycle_skip: 'Maximum Underclock' } },
    { name: 'hle', vars: { pcsx2_hle_emulation: 'enabled' }, what: 'the second processor\'s modules done by the host where the core can' },
    { name: 'fast cdvd', vars: { pcsx2_fastcdvd: 'enabled' } },
    { name: 'loose fpu', vars: { pcsx2_ee_accurate_fpu: 'disabled' } },
    { name: 'no fastmem', vars: { pcsx2_fastmem: 'disabled' }, what: 'what it costs if the head unit cannot give the 4 GB of addresses' },
    { name: 'all the cheap ones', vars: { pcsx2_mtvu: 'enabled', pcsx2_ee_cycle_rate: '60% (Underclock)', pcsx2_ee_cycle_skip: 'Moderate Underclock',
        pcsx2_hle_emulation: 'enabled', pcsx2_fastcdvd: 'enabled' } },
    { name: 'interpreter', vars: { pcsx2_ee_cpu: 'Interpreter' }, slow: true, what: 'no recompiler for the console\'s processor' }
];

/* With a GPU doing the drawing (--gl, a trial build only): the settings that are about the processor's side, and
 * the two of the hardware renderer that cost the processor most. */
const GL_SETTINGS = [
    { name: 'baseline', vars: {}, what: 'the OpenGL renderer at the console\'s own resolution, everything else as the core ships it' },
    { name: 'mtvu', vars: { pcsx2_mtvu: 'enabled' }, what: 'the second vector unit on a thread of its own' },
    { name: 'least blending', vars: { pcsx2_blending_accuracy: 'Minimum' }, what: 'the cheapest way to mix colours, right less often' },
    { name: 'no read-backs', vars: { pcsx2_hw_download_mode: 'Disable Readbacks' }, what: 'never fetch a picture back from the GPU for the game' },
    { name: 'skip maximum', vars: { pcsx2_ee_cycle_skip: 'Maximum Underclock' } },
    { name: 'mtvu and the two cheap ones', vars: { pcsx2_mtvu: 'enabled', pcsx2_blending_accuracy: 'Minimum', pcsx2_hw_download_mode: 'Disable Readbacks' } }
];

/** what `ps2-core --options` prints: key, default, values separated by "|" (tabs between) */
function options() {
    const r = core.ask(['--options'], 60000);
    const known = {};
    if (!r.ok) throw new Error('ps2-core --options: ' + (r.err || 'exit ' + r.status));
    r.out.split('\n').forEach((l) => {
        const f = l.split('\t');
        if (f.length >= 3) known[f[0]] = { def: f[1], values: f[2].split('|') };
    });
    return known;
}

/** the settings the emulator does not know, as "name: key=value" */
function unknown(known, list) {
    const bad = [];
    (list || SETTINGS).forEach((s) => Object.keys(s.vars).forEach((k) => {
        if (!known[k] || known[k].values.indexOf(s.vars[k]) < 0) bad.push(s.name + ': ' + k + '=' + s.vars[k]);
    }));
    return bad;
}

/** the BIOS with no game in the console: two stretches of it */
const BIOS_SCREEN = [
    { name: '(BIOS) start-up animation', game: null, skip: 100, frames: 600, vars: { pcsx2_fastboot: 'disabled' } },
    { name: '(BIOS) first screen', game: null, skip: 900, frames: 1800, vars: { pcsx2_fastboot: 'disabled' } }
];

function games(given) {
    const list = [];
    const add = (f) => { if (list.indexOf(f) < 0) list.push(f); };
    if (fs.existsSync(PAD_TEST)) add(PAD_TEST);
    given.forEach((g) => {
        const st = fs.statSync(g);
        if (!st.isDirectory()) { add(path.resolve(g)); return; }
        fs.readdirSync(g).sort().forEach((n) => { if (GAME.test(n)) add(path.join(path.resolve(g), n)); });
    });
    return list;
}

const sh = core.sh, q = core.q;

/** one run: the line ps2-core prints, as an object */
const scenePad = scene.pad;

function run(scratch, scene, setting, o) {
    const saves = scratch + '/saves';
    // a fresh memory card every time, and a console that has never been set up
    sh('rm -rf ' + q(saves) + ' && mkdir -p ' + q(saves) + ' && rm -f ' + q(scratch) + '/pcsx2/bios/*.nvm ' + q(scratch) + '/pcsx2/bios/*.mec');
    const args = ['--bench', String(scene.frames || o.frames), '--skip', String(scene.skip === undefined ? o.skip : scene.skip), '--system', scratch, '--saves', saves];
    if (scene.game) args.push('--game', { path: scene.game });
    if (scene.state) args.push('--state', { path: scene.state }, '--resume');
    if (scene.pad) args.push('--pad', scenePad(scene.pad));
    const vars = Object.assign({}, scene.vars || {}, setting.vars);
    Object.keys(vars).forEach((k) => args.push('--var', k + '=' + vars[k]));
    if (o.gl) args.push('--gl', o.gl);
    const r = core.ask(args, o.timeout, { cpus: o.cpus, env: o.env, gl: !!o.gl });
    const line = r.out.split('\n').filter((l) => l[0] === '{').pop();
    let j = null;
    try { j = line ? JSON.parse(line) : null; } catch (e) { j = null; }
    if (!j) j = { ok: false, error: r.status === null ? 'not done after ' + Math.round(o.timeout / 60000) + ' minutes' : 'exit ' + r.status + ': ' + r.err.split('\n').pop() };
    if (j.ok && scene.state && !j.resumed) j = { ok: false, error: 'the place ' + scene.state + ' did not load' };
    return j;
}

function main(argv) {
    const o = { frames: 1800, skip: 600, cpus: '', bios: '', games: [], scenes: [], only: null, slow: false, timeout: 15 * 60000, gl: '', env: {} };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i], v = argv[i + 1];
        if (a === '--list') o.list = true;
        else if (a === '--slow') o.slow = true;
        else if (a === '--bios-screen') o.biosScreen = true;
        else if (a === '--bios') { o.bios = v; i++; }
        else if (a === '--games') { o.games.push(v); i++; }
        else if (a === '--scenes') { o.scenes.push(v); i++; }
        else if (a === '--no-pad-test') o.noPadTest = true;
        else if (a === '--frames') { o.frames = Number(v); i++; }
        else if (a === '--skip') { o.skip = Number(v); i++; }
        else if (a === '--cpus') { o.cpus = v; i++; }
        else if (a === '--only') { o.only = v.split(','); i++; }
        else if (a === '--gl' && (v === 'core' || v === 'es')) { o.gl = v; i++; }
        else if (a === '--env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(v || '')) { o.env[v.slice(0, v.indexOf('='))] = v.slice(v.indexOf('=') + 1); i++; }
        else { console.error('bench: do not know ' + a + ' (the top of tools/bench.js says what there is)'); return 2; }
    }
    if (!core.canRun()) { console.error('bench: loader/ps2-core is a program for x86-64 Linux and this computer cannot run it (Linux, or Windows with WSL)'); return 1; }
    const all = o.gl ? GL_SETTINGS : SETTINGS;
    const bad = unknown(options(), all);
    if (o.list) {
        all.forEach((s) => console.log((s.name + '                    ').slice(0, 20) + Object.keys(s.vars).map((k) => k + '=' + s.vars[k]).join(', ') + (s.what ? '   (' + s.what + ')' : '')));
        console.log(bad.length ? 'NOT KNOWN TO THIS ps2-core: ' + bad.join('; ') : 'ps2-core knows every one of them.');
        return bad.length ? 1 : 0;
    }
    if (bad.length) { console.error('bench: this ps2-core does not know: ' + bad.join('; ')); return 1; }
    if (!o.bios || !fs.existsSync(o.bios)) { console.error('bench: --bios FILE, the BIOS dump of your own console (it is linked, never copied)'); return 2; }

    const settings = all.filter((s) => (o.only ? o.only.indexOf(s.name) >= 0 : o.slow || !s.slow));
    let list = games(o.games).filter((g) => !(o.noPadTest && g === PAD_TEST)).map((g) => ({ name: path.basename(g), game: g })).concat(o.biosScreen ? BIOS_SCREEN : []);
    o.scenes.forEach((f) => { list = list.concat(JSON.parse(fs.readFileSync(f, 'utf8'))); });
    list.forEach((sc) => {
        if (sc.game && !fs.existsSync(sc.game)) throw new Error('no game at ' + sc.game);
        if (sc.state && !fs.existsSync(sc.state)) throw new Error('no kept place at ' + sc.state + ' (tools/scene.js makes it)');
    });
    const scratch = core.scratch(o.bios);
    const cpu = sh('grep -m1 "model name" /proc/cpuinfo | cut -d: -f2').trim();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outFile = path.join(ROOT, 'out', 'bench-' + stamp + '.jsonl');
    core.mkdirs(path.dirname(outFile));
    let failed = 0;
    try {
        if (o.gl) console.log('The drawing done by THIS COMPUTER\'S GPU (' + o.gl + ', loader/ps2-core-gl). It says nothing about the head unit\'s GPU.');
        console.log('On THIS COMPUTER (' + cpu + (o.cpus ? ', processors ' + o.cpus : ', every processor') + '), not the head unit. '
            + 'A game: ' + o.frames + ' frames timed after ' + o.skip + ' of start-up.\n');
        console.log('| game | setting | frames a second | of the console\'s own | the game\'s own new pictures, of 60 | 99 frames in 100 within | processor time a frame, all threads | busiest thread | memory at most |');
        console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|');
        list.forEach((scene) => settings.forEach((s) => {
            const j = run(scratch, scene, s, o);
            j.game = scene.name; j.setting = s.name; j.vars = s.vars; j.cpus = o.cpus || 'all'; j.host = cpu;
            if (o.gl) j.drawn_by = 'gpu, ' + o.gl;
            fs.appendFileSync(outFile, JSON.stringify(j) + '\n');
            if (!j.ok) { failed++; console.log('| ' + j.game + ' | ' + s.name + ' | ' + String(j.error).slice(0, 80) + ' | | | | | | |'); return; }
            const top = (j.threads || []).reduce((m, t) => Math.max(m, t.ms_frame), 0);
            console.log('| ' + j.game + ' | ' + s.name + ' | ' + j.fps.toFixed(1) + ' | ' + (j.console_fps ? Math.round(100 * j.fps / j.console_fps) + ' %' : '?')
                + ' | ' + (o.gl ? 'not counted' : j.frames ? (60 * j.new / j.frames).toFixed(1) : '?') + ' | ' + j.ms_frame_p99.toFixed(2) + ' ms'
                + ' | ' + j.cpu_ms_frame.toFixed(2) + ' ms | ' + top.toFixed(2) + ' ms | ' + Math.round(j.peak_kb / 1024) + ' MB |');
        }));
    } finally {
        core.drop(scratch);
    }
    console.log('\nEvery run in full: ' + path.relative(ROOT, outFile));
    return failed ? 1 : 0;
}

module.exports = { SETTINGS, GL_SETTINGS, BIOS_SCREEN, options, unknown, games };

if (require.main === module) {
    try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error('bench: ' + e.message); process.exitCode = 1; }
}
