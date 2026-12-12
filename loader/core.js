'use strict';
/** core.js - where the emulator program (ps2-core) is, and how it is started on this machine.
 *
 * On the head unit, and on any x86-64 Linux, it is the file next to this one. There is no Windows build of it: on a
 * Windows PC the same Linux file is run through WSL (development only), with the paths rewritten for it.
 * PS2_CORE=<file.js> puts a stand-in in its place (test/fake-core.js), which is how the tests run on Windows.
 */
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const BIN = path.join(__dirname, 'ps2-core');
/* The same emulator with its OpenGL renderer, for the head unit's GPU: a program of its own, because it has to open
 * the head unit's graphics library and so cannot be one static file. ps2-core itself opens no GPU. */
const GL_BIN = path.join(__dirname, 'ps2-core-gl');
/* ps2-core-gl names the program loader where the head unit has it. A PC's Linux keeps it elsewhere. */
const PC_LD = '/lib64/ld-linux-x86-64.so.2';
const WIN = process.platform === 'win32';

/** C:\a\b -> /mnt/c/a/b */
function wslPath(p) {
    const a = path.resolve(p);
    const m = /^([A-Za-z]):[\\/](.*)$/.exec(a);
    return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/') : a.replace(/\\/g, '/');
}

/** a path as the emulator sees it: the same on a head unit; another where a PC runs the emulator through WSL (what a list of discs is written with) */
const seen = (p) => (WIN && !process.env.PS2_CORE ? wslPath(p) : p);

/** {file, args, how} for running ps2-core with `args`; entries of the form {path: p} are paths, rewritten where needed.
 * opt.gl: the emulator with the GPU renderer (ps2-core-gl) */
function command(args, opt) {
    const standIn = process.env.PS2_CORE, gl = !!(opt && opt.gl);
    const flat = (conv) => args.map((a) => (a && typeof a === 'object' ? conv(a.path) : String(a)));
    if (standIn) return { file: process.execPath, args: [path.resolve(standIn)].concat(flat((p) => p)), how: 'stand-in' };
    if (WIN) return { file: 'wsl.exe', args: ['-e', 'env', 'PS2_CORE_ALLOW_ROOT=1'].concat(gl ? [PC_LD, wslPath(GL_BIN)] : [wslPath(BIN)], flat(wslPath)), how: 'wsl' };
    if (gl && !fs.existsSync('/lib/ld-linux-x86-64.so.2') && fs.existsSync(PC_LD)) return { file: PC_LD, args: [GL_BIN].concat(flat((p) => p)), how: 'native' };
    return { file: gl ? GL_BIN : BIN, args: flat((p) => p), how: 'native' };
}

/** the arguments for one game: o = {system, game, saves, state, resume, frames, vars: {key: value}, gl, device}
 * (saves: the folder of its memory cards; frames: the renderer's frame file, where the pictures go; gl: 'es' or
 * 'core' when the GPU draws, and device: its render node, or none where the graphics library picks one) */
function gameArgs(o) {
    // (systemSeen: a system folder named as the emulator sees it - a PC's tests, which read the owner's BIOS where it lies)
    const a = ['--system', o.systemSeen ? String(o.systemSeen) : { path: o.system }, '--game', { path: o.game }];
    if (o.saves) a.push('--saves', { path: o.saves });
    if (o.state) a.push('--state', { path: o.state });
    if (o.resume) a.push('--resume');
    if (o.frames) a.push('--frames', String(o.frames));      // (in memory, /dev/shm: the same name for the emulator wherever it runs)
    if (o.gl) { a.push('--gl', o.gl); if (o.device) a.push('--gl-device', o.device); }
    Object.keys(o.vars || {}).forEach((k) => a.push('--var', k + '=' + o.vars[k]));
    return a;
}

const present = () => !!process.env.PS2_CORE || fs.existsSync(BIN);
const presentGl = () => !!process.env.PS2_CORE || fs.existsSync(GL_BIN);

/** run it to the end with a few arguments (--version, --check, --free): {ok, out, err} */
function ask(args, ms, opt) {
    if (!present()) return { ok: false, out: '', err: 'ps2-core is not here' };
    const c = command(args, opt);
    const r = spawnSync(c.file, c.args, { encoding: 'utf8', timeout: ms || 15000, windowsHide: true });
    return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || (r.error && r.error.message) || '').trim() };
}

/**
 * The room in a folder: { free: the bytes free on its disk, left: the bytes its owner may still store there }.
 * A head unit's data disk has a limit for each user, which the free bytes know nothing of; left is -1 where the
 * disk sets none. Each is -1 when it cannot be told. (ps2-core --free says both, in that order, on one line.)
 */
function room(dir) {
    if (WIN && !process.env.PS2_CORE) return { free: -1, left: -1 };       // (through WSL the question takes seconds: not asked)
    const r = ask(['--free', { path: dir }], 5000);
    const said = r.ok ? r.out.split('\n').pop().trim().split(/\s+/).map(Number) : [];
    const bytes = (n) => (typeof n === 'number' && isFinite(n) && n >= 0 ? n : -1);
    return { free: bytes(said[0]), left: bytes(said[1]) };
}

/** free bytes in a folder, or -1 when it cannot be told */
const free = (dir) => room(dir).free;

module.exports = { BIN, GL_BIN, command, gameArgs, present, presentGl, ask, room, free, wslPath, seen };
