'use strict';
/**
 * pack.js - packs where a game was left, and unpacks it again. A helper of the loader, run as "nobody".
 *
 *   node pack.js pack   <raw> <packed>     gzip, the fastest setting: 50 MB of a PlayStation 2's memory become 16 MB.
 *                                          Written beside the one before it and then put in its place, so a head
 *                                          unit that goes off in the middle leaves the old one whole.
 *   node pack.js unpack <packed> <raw>
 *   node pack.js card   <raw> <packed>     a memory card (8 MB), packed likewise - but only when it is not the card
 *                                          packed last (<raw>.sum keeps its sum, in memory beside it) and not a
 *                                          blank one nothing was ever saved on. Says which: "kept", "same", "blank"
 *   node pack.js uncard <packed> <raw>     ...and unpacked, with its sum beside it
 *   node pack.js put <file>                what comes on its input becomes <file>: written to a new file beside it
 *                                          that then takes its place, and never through a link left there
 *   node pack.js folders <mode> <dir>...   makes the folders that are not there (the mode in octal: 755, 700)
 *   node pack.js clear <dir>               takes the plain files out of the folder <dir>, and then the folder
 *
 * The last three are why the service, which is root on the head unit, writes and removes nothing by a name in a
 * folder that belongs to "nobody": whoever runs a game there (the emulator makes code from a game's data) could
 * leave a link in such a folder, and root would follow it to any file on the head unit. This helper is "nobody"
 * itself, so a link gets it nowhere "nobody" could not go already.
 *
 * The raw file lives in memory (/dev/shm) only while a game runs; what stays on the head unit's own storage is the
 * packed one, written once when a game is left. Exit code 0 when done, 1 with a line when not.
 *
 * Part of the PS2 game loader (ps2-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const zlib = require('zlib');

function run(how, from, to, done) {
    const part = to + '.part';
    let over = false;
    const end = (e) => {
        if (over) return;
        over = true;
        if (e) { try { fs.unlinkSync(part); } catch (e2) { /* none */ } return done(e); }
        try { fs.renameSync(part, to); } catch (e3) { return done(e3); }
        done(null);
    };
    const src = fs.createReadStream(from), dst = fs.createWriteStream(part, { mode: 0o600 });
    const z = how === 'pack' ? zlib.createGzip({ level: 1 }) : zlib.createGunzip();
    src.on('error', end);
    z.on('error', end);
    dst.on('error', end);
    dst.on('finish', () => end(null));
    src.pipe(z).pipe(dst);
}

const CARD_MAX = 80 * 1024 * 1024;          // no memory card is larger (the largest the emulator knows is 64 MB)
const sum = (b) => require('crypto').createHash('sha1').update(b).digest('hex');

/** a memory card into the library, when it has changed: 'kept', 'same' or 'blank' */
function card(raw, packed) {
    const st = fs.lstatSync(raw);
    if (!st.isFile() || st.size > CARD_MAX) throw new Error('not a memory card');
    const b = fs.readFileSync(raw);
    let blank = true;
    for (let i = 0; i < b.length; i++) if (b[i] !== 0xff) { blank = false; break; }
    if (blank) return 'blank';
    const now = sum(b);
    let was = '';
    try { was = fs.readFileSync(raw + '.sum', 'utf8').trim(); } catch (e) { /* never packed */ }
    if (was === now) return 'same';
    fs.writeFileSync(packed + '.part', zlib.gzipSync(b, { level: 1 }), { mode: 0o600 });
    fs.renameSync(packed + '.part', packed);
    fs.writeFileSync(raw + '.sum', now + '\n', { mode: 0o600 });
    return 'kept';
}

/** a memory card out of the library, as the emulator reads it */
function uncard(packed, raw) {
    const st = fs.statSync(packed);
    if (st.size > CARD_MAX) throw new Error('not a memory card');
    const b = zlib.gunzipSync(fs.readFileSync(packed));
    if (b.length > CARD_MAX) throw new Error('not a memory card');
    fs.writeFileSync(raw, b, { mode: 0o600 });
    fs.writeFileSync(raw + '.sum', sum(b) + '\n', { mode: 0o600 });
    return 'unpacked';
}

/** `data` as the file `file`: a new file beside it that then takes its place; a link left under either name is not followed */
function put(file, data) {
    const part = file + '.part', c = fs.constants;
    try { fs.unlinkSync(part); } catch (e) { /* none */ }
    const fd = fs.openSync(part, c.O_WRONLY | c.O_CREAT | c.O_EXCL | (c.O_NOFOLLOW || 0), 0o644);
    try {
        const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
        for (let at = 0; at < b.length;) at += fs.writeSync(fd, b, at, b.length - at);
    } catch (e) { try { fs.closeSync(fd); fs.unlinkSync(part); } catch (e2) { /* gone */ } throw e; }
    fs.closeSync(fd);
    fs.renameSync(part, file);          // (takes the place of a link of that name; does not go through it)
    return 'put';
}

/** the folders `dirs`, those above them first; one that is there as something else than a folder is an error */
function folders(mode, dirs) {
    const m = parseInt(mode, 8);
    if (!(m > 0 && m <= 0o777)) throw new Error('not a mode: ' + mode);
    const make = (d) => {
        let st = null;
        try { st = fs.lstatSync(d); } catch (e) { /* not there */ }
        if (st) { if (!st.isDirectory()) throw new Error(d + ' is not a folder'); return; }
        const up = require('path').dirname(d);
        if (up !== d) { let above = false; try { above = fs.statSync(up).isDirectory(); } catch (e) { /* not there */ } if (!above) make(up); }
        try { fs.mkdirSync(d, m); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    };
    dirs.forEach(make);
    return 'made';
}

/** the plain files of the folder `dir` are removed, and then the folder; a link in its place is left alone */
function clear(dir) {
    let st = null;
    try { st = fs.lstatSync(dir); } catch (e) { return 'gone'; }
    if (!st.isDirectory()) throw new Error(dir + ' is not a folder');
    fs.readdirSync(dir).forEach((f) => { try { fs.unlinkSync(require('path').join(dir, f)); } catch (e) { /* a folder, or gone */ } });
    try { fs.rmdirSync(dir); } catch (e) { /* something is left in it */ }
    return 'cleared';
}

/** the files `files` are removed: plain files, and links as the links they are. A folder is left alone; one that is not there is no error */
function drop(files) {
    files.forEach((f) => {
        let st = null;
        try { st = fs.lstatSync(f); } catch (e) { return; }
        if (st.isDirectory()) throw new Error(f + ' is a folder');
        try { fs.unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    });
    return 'dropped';
}

/** the file `file` is removed if it was last written at `at` (milliseconds): not one that has been written anew since it was looked at */
function dropat(file, at) {
    let st = null;
    try { st = fs.lstatSync(file); } catch (e) { return 'gone'; }
    if (!st.isFile() || String(st.mtime.getTime()) !== String(at)) return 'left';
    fs.unlinkSync(file);
    return 'dropped';
}

/** one of the small things, in this process: for a loader that is the library's owner already (a PC, the tests) */
function does(args, input) {
    if (args[0] === 'put' && args.length === 2) return put(args[1], input || '');
    if (args[0] === 'folders' && args.length >= 3) return folders(args[1], args.slice(2));
    if (args[0] === 'clear' && args.length === 2) return clear(args[1]);
    if (args[0] === 'drop' && args.length >= 2) return drop(args.slice(1));
    if (args[0] === 'dropat' && args.length === 3) return dropat(args[1], args[2]);
    throw new Error('pack: put FILE | folders MODE DIR... | clear DIR | drop FILE... | dropat FILE TIME');
}

if (require.main === module) {
    const a = process.argv.slice(2);
    if (['put', 'folders', 'clear', 'drop', 'dropat'].indexOf(a[0]) >= 0) {
        const go = (input) => { try { does(a, input); } catch (e) { console.error('pack: ' + (e.code ? e.code + ' ' : '') + (e.message || '')); process.exitCode = 1; } };
        if (a[0] !== 'put') go(null);
        else {
            const got = [];
            process.stdin.on('data', (d) => got.push(d));
            process.stdin.on('error', () => { console.error('pack: nothing to put'); process.exitCode = 1; });
            process.stdin.on('end', () => go(Buffer.concat(got)));
        }
    } else if (a.length !== 3 || ['pack', 'unpack', 'card', 'uncard'].indexOf(a[0]) < 0) { console.error('pack: pack|unpack|card|uncard FROM TO'); process.exit(2); }
    else if (a[0] === 'card' || a[0] === 'uncard') {
        // (no process.exit here: on some systems it would cut off what was just said)
        try { console.log(a[0] === 'card' ? card(a[1], a[2]) : uncard(a[1], a[2])); } catch (e) { console.error('pack: ' + (e.code || e.message)); process.exitCode = 1; }
    } else run(a[0], a[1], a[2], (e) => { if (e) { console.error('pack: ' + (e.code || e.message)); process.exitCode = 1; } });
}
module.exports = { run, card, uncard, put, folders, clear, drop, dropat, does };
