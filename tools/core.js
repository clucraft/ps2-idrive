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
const WIN = process.platform === 'win32';

function wslPath(p) {
    const m = /^([A-Za-z]):[\\/]?(.*)$/.exec(path.resolve(p));
    return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/') : String(p).replace(/\\/g, '/');
}
/** a path as the program will see it */
const seen = (p) => (WIN ? wslPath(p) : p);

/** opt.cpus: the processors it may use, as taskset takes them ("0,2,4,6"); opt.env: { NAME: value } */
function command(args, opt) {
    opt = opt || {};
    const flat = args.map((a) => (a && typeof a === 'object' ? seen(a.path) : String(a)));
    const env = Object.keys(opt.env || {}).map((k) => k + '=' + opt.env[k]);
    const pre = (env.length ? ['env'].concat(env) : []).concat(opt.cpus ? ['taskset', '-c', String(opt.cpus)] : []);
    const all = pre.concat([seen(BIN)], flat);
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

module.exports = { BIN, ROOT, command, present, canRun, ask, wslPath, seen };
