'use strict';
/** core.js - runs loader/ps2-core on this computer, for the tests and the timed runs.
 *
 * ps2-core is a program for x86-64 Linux. On Linux it is started as it is; on Windows through WSL, with every
 * path turned into WSL's view of it (C:\x -> /mnt/c/x). An argument that is a path is given as { path: '...' }.
 * (ps1-idrive has the same in loader/core.js; here the loader does not exist yet.)
 * Runs on Node 8 as on a current one.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BIN = process.env.PS2_CORE || path.join(ROOT, 'loader', 'ps2-core');
/* the emulator with the GPU renderer: a glibc program that names the head unit's program loader */
const GL_BIN = process.env.PS2_CORE_GL || path.join(ROOT, 'loader', 'ps2-core-gl');
const CAR_LD = '/lib/ld-linux-x86-64.so.2';
const WIN = process.platform === 'win32';

function wslPath(p) {
    const m = /^([A-Za-z]):[\\/]?(.*)$/.exec(path.resolve(p));
    return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/') : String(p).replace(/\\/g, '/');
}
/** a path as the program will see it */
const seen = (p) => (WIN ? wslPath(p) : p);

let ld = null;
/** ps2-core-gl names the program loader where the head unit has it (/lib). Most PCs' Linux keeps it in /lib64, so
 * there the program is started through the PC's own loader: '' where the head unit's path works as it is. */
function glLoader() {
    if (ld === null) {
        ld = '';
        try { ld = sh('for p in ' + CAR_LD + ' /lib64/ld-linux-x86-64.so.2 /lib/x86_64-linux-gnu/ld-linux-x86-64.so.2; do if [ -e $p ]; then echo $p; break; fi; done'); } catch (e) { /* as it is */ }
        if (ld === CAR_LD) ld = '';
    }
    return ld;
}

/** opt.cpus: the processors it may use, as taskset takes them ("0,2,4,6"); opt.env: { NAME: value };
 * opt.gl: the emulator with the GPU renderer (loader/ps2-core-gl) in place of the static one */
function command(args, opt) {
    opt = opt || {};
    const flat = args.map((a) => (a && typeof a === 'object' ? seen(a.path) : String(a)));
    const env = Object.keys(opt.env || {}).map((k) => k + '=' + opt.env[k]);
    const pre = (env.length ? ['env'].concat(env) : []).concat(opt.cpus ? ['taskset', '-c', String(opt.cpus)] : []);
    const all = pre.concat(opt.gl && glLoader() ? [glLoader()] : [], [seen(opt.gl ? GL_BIN : BIN)], flat);
    if (WIN) return { file: 'wsl.exe', args: ['-e'].concat(all), how: 'wsl' };
    return { file: all[0], args: all.slice(1), how: 'linux' };
}

const present = () => fs.existsSync(BIN);

let can = null;
/** can this computer run it? */
function canRun() {
    if (can === null) {
        can = present() && ((process.platform === 'linux' && process.arch === 'x64')
            || (WIN && spawnSync('wsl.exe', ['-e', 'true'], { timeout: 30000, windowsHide: true }).status === 0));
    }
    return can;
}

/** run it to its end: { ok, status, out, err } with out trimmed; opt.raw keeps out as a Buffer */
function ask(args, timeout, opt) {
    opt = opt || {};
    const c = command(args, opt);
    const r = spawnSync(c.file, c.args, { timeout: timeout || 60000, windowsHide: true, maxBuffer: 64 << 20, cwd: opt.cwd, input: opt.input });
    return { ok: r.status === 0, status: r.status, out: opt.raw ? r.stdout : String(r.stdout || '').trim(), err: String(r.stderr || '').trim(), how: c.how };
}

/** run a shell line where ps2-core runs (inside WSL on Windows); its output, trimmed */
function sh(script) {
    const r = WIN ? spawnSync('wsl.exe', ['-e', 'sh', '-c', script], { encoding: 'utf8', windowsHide: true })
        : spawnSync('sh', ['-c', script], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(script + ': ' + String(r.stderr || '').trim());
    return String(r.stdout || '').trim();
}
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

/** A scratch folder for one run with a BIOS, outside the repository: <it>/pcsx2/bios/<name> is a LINK to the
 * owner's BIOS file, which is never copied, and <it>/saves is empty. The emulator writes beside its BIOS (the
 * console's settings) and into saves (memory cards); with the link, all of that lands here and nothing is written
 * where the owner keeps his file. Returns the folder as ps2-core sees it. */
function scratch(bios) {
    if (!fs.existsSync(bios) || !fs.statSync(bios).isFile()) throw new Error('no BIOS file at ' + bios);
    const dir = sh('mktemp -d /tmp/ps2-scratch.XXXXXX');
    sh('mkdir -p ' + q(dir + '/pcsx2/bios') + ' ' + q(dir + '/saves') + ' && ln -s ' + q(seen(path.resolve(bios))) + ' ' + q(dir + '/pcsx2/bios/' + path.basename(bios)));
    return dir;
}
/** remove a scratch folder (and nothing that does not look like one) */
function drop(dir) {
    if (/^\/tmp\/ps2-scratch\.[A-Za-z0-9]{6}$/.test(dir)) sh('rm -rf ' + q(dir));
}

/** On Windows: keeps WSL awake until the returned function is called. WSL shuts down when nothing has run in it
 * for a minute, and its next start empties /tmp: a scratch folder made before would be gone. */
function hold() {
    if (!WIN) return () => {};
    const child = require('child_process').spawn('wsl.exe', ['-e', 'sleep', '86400'], { stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    return () => { try { child.kill(); } catch (e) { /* gone */ } };
}

/** make a folder and those above it (Node 8 has no { recursive: true }) */
function mkdirs(dir) {
    const d = path.resolve(dir);
    if (fs.existsSync(d)) return;
    mkdirs(path.dirname(d));
    try { fs.mkdirSync(d); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

module.exports = { BIN, GL_BIN, ROOT, command, present, canRun, ask, wslPath, seen, sh, q, scratch, drop, hold, mkdirs };
