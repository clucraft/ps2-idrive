'use strict';
/**
 * games.js - the PlayStation 2 games the loader knows, where they are kept, and what it takes from a phone.
 *
 * A PlayStation 2 game is a disc, and most are a DVD: gigabytes, in one file (.iso, or packed as .chd, .cso or
 * .zso), or a CD as a .cue sheet with its .bin. The head unit lets the games' user keep about 390 MB in all, so
 * a game is played from a USB stick where it is; what the loader keeps itself is small:
 *
 *   /media/<stick>/ps2/                  a USB stick's games (or PS2, playstation2): files, or one folder a game.
 *                                        Read where they are; a stick is never written to.
 *   /media/<stick>/ps2/bios/             the owner's own BIOS, taken into the library the first time it is seen
 *   <library>/games/<Game>/...           what the phone page saved (a small game only: the room is small)
 *   <library>/saves/<Game>.ps2.gz        the game's memory card: 8 MB as PCSX2 reads it, kept packed. While the game
 *                                        runs the card is in memory, and a changed one is packed anew, beside the
 *                                        old one and then in its place, a few seconds after the game saved
 *   <library>/saves/last.state.gz        where the game played last was left, packed; last.json says which game.
 *                                        One in all: a PlayStation 2's state is 50 MB, 16 MB packed
 *   <library>/lists/<Game>.m3u           the discs of a game of several, in order, when the game brought no such list
 *   <library>/system/pcsx2/bios/         the BIOS (4 MB): the emulator starts nothing without one
 *   <library>/covers/<Game>.png          the game's cover, as the phone page sent it (covers.js)
 *   <this folder>/games/                 what came with the loader: Pad Test
 *
 * <library> is /var/opt/clucraft-ps2-loader/library on the head unit and belongs to the user "nobody", as whom
 * the page and the emulator run. Nothing here takes a path from a request: a game is named by an id out of the
 * list, and the list is made here.
 *
 * Taken from ps1-idrive's loader/games.js. What is different: what a game is (below), the BIOS (4 MB, needed, and
 * known by its contents), a PlayStation disc told from a PlayStation 2 disc by the disc's own SYSTEM.CNF, the
 * memory cards (the emulator's own files, a folder a game), and one saved place in all.
 *
 * Part of the PS2 game loader (ps2-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const path = require('path');

const APP = 'clucraft_ps2';
const OAP_DIR = '/var/opt/public/oap';
const LIBRARY = '/var/opt/clucraft-ps2-loader/library';
const MEDIA = '/media';
const BUILT_IN = path.join(__dirname, 'games');
const USB_FOLDER = /^(ps2|playstation2)$/i;
const TAKEN = /\.(iso|chd|cso|zso|ciso|cue|bin|m3u|elf)$/i;   // a file of a game (what the emulator reads, and a sheet's .bin)
const IS_ZIP = /\.zip$/i;
const MAX_FILE = 3 * 1024 * 1024 * 1024;    // one file from a phone (the room in the car is far less: roomFor)
const RESERVE = 512 * 1024 * 1024;          // the disk keeps this much free, whatever is sent
const KEEP = 48 * 1024 * 1024;              // of what the car lets the games' user store, this much stays for what games save
const MAX_GAMES = 500;
const IN_GAME = 150;                        // files of one game (a disc of many music tracks has a .bin for each)
const BIOS_SIZE = 4 * 1024 * 1024;
const CARD_SIZE = 8 * 1024 * 1024 + 8 * 1024 * 32;      // 8 MB and its spare bytes, as the emulator makes one
const RUN_AS = 'nobody';

const ext = (n) => { const m = /\.[^.]+$/.exec(n); return m ? m[0].toLowerCase() : ''; };
const base = (n) => n.replace(/\.[^.]+$/, '');
const refused = (message) => { const e = new Error(message); e.refused = true; return e; };

/** "Disc 2" before "Disc 10" */
function natural(a, b) {
    const ax = String(a).toLowerCase().match(/\d+|\D+/g) || [], bx = String(b).toLowerCase().match(/\d+|\D+/g) || [];
    for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
        if (ax[i] === bx[i]) continue;
        if (/^\d/.test(ax[i]) && /^\d/.test(bx[i])) { const d = Number(ax[i]) - Number(bx[i]); if (d) return d; continue; }
        return ax[i] < bx[i] ? -1 : 1;
    }
    return ax.length - bx.length;
}

/**
 * Where the app `name` lives: { root, data, uid, gid }, or null while it is not installed. uid is the app's own
 * user, the number in its folder's name; gid the folder's group, which is the app's. (The loader's socket is
 * opened to that group, sockgroup.js.)
 */
function findApp(oapDir, name) {
    const dir = oapDir || OAP_DIR;
    let entries = [];
    try { entries = fs.readdirSync(dir).filter((d) => /^oap_\d+$/.test(d)); } catch (e) { return null; }
    for (let i = 0; i < entries.length; i++) {
        const root = path.join(dir, entries[i]);
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(root, 'source', 'package.json'), 'utf8'));
            if (!pkg || pkg.name !== (name || APP)) continue;
            return { root, data: path.join(root, 'data'), uid: Number(entries[i].slice(4)), gid: fs.statSync(root).gid };
        } catch (e) { /* not an app's folder, or not ours to read */ }
    }
    return null;
}

/** the user the page and the emulator run as: { uid, gid } out of <etc>/passwd. Throws when there is none. */
function runAs(etc) {
    const text = fs.readFileSync(path.join(etc || '/etc', 'passwd'), 'utf8');
    const line = text.split('\n').map((l) => l.split(':')).filter((f) => f[0] === RUN_AS)[0];
    const uid = line ? Number(line[2]) : NaN, gid = line ? Number(line[3]) : NaN;
    if (!(uid > 0 && gid > 0)) throw new Error('This head unit has no user "' + RUN_AS + '" to run the emulator as');
    return { uid, gid };
}

function mkdirs(dir) {
    if (fs.existsSync(dir)) return;
    mkdirs(path.dirname(dir));
    try { fs.mkdirSync(dir, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

/**
 * Has the helper pack.js do one of its three small things (put FILE, folders MODE DIR..., clear DIR): as the user
 * `as` { uid, gid } in a process of its own when the caller is not that user (the service is root on the head
 * unit, the library is "nobody"'s), else in this process. Root writes and removes nothing by a name in a folder
 * that is not its own: a link left there would lead it anywhere. Waits for it; throws what went wrong.
 */
function asOwner(args, as, input) {
    if (!as) return require('./pack').does(args, input);
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pack.js')].concat(args),
        { input: input === undefined || input === null ? '' : input, uid: as.uid, gid: as.gid, timeout: 20000, windowsHide: true, env: { PATH: process.env.PATH || '/usr/bin:/bin' } });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(String(r.stderr || '').trim().split('\n').pop().slice(0, 200) || 'the helper ended with ' + (r.signal || r.status));
    return 'done';
}

/** `data` as the file `file` of the library (asOwner: put) */
function put(file, data, as) { return asOwner(['put', file], as, data); }

/**
 * The library's folders. `as` { uid, gid }: the library is theirs (the service is root, the page and the emulator
 * are not). The library's own folder lies in the loader's, where nobody else can put anything: root makes it and
 * hands it over. What is in it, its owner makes: root neither makes nor hands over anything in there, because a
 * link in a folder's place would send that to another folder altogether.
 */
function prepare(lib, as) {
    const system = path.join(lib, 'system');
    const l = { root: lib, games: path.join(lib, 'games'), saves: path.join(lib, 'saves'), lists: path.join(lib, 'lists'), system, bios: biosDir(lib), covers: path.join(lib, 'covers') };
    const real = (d) => { try { return fs.lstatSync(d).isDirectory(); } catch (e) { return false; } };
    if (!as) mkdirs(lib);
    else {
        if (!real(lib)) { mkdirs(path.dirname(lib)); try { fs.mkdirSync(lib, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
        const st = fs.lstatSync(lib);
        if (!st.isDirectory()) throw new Error(lib + ' is not a folder');
        if (st.uid !== as.uid || st.gid !== as.gid) fs.chownSync(lib, as.uid, as.gid);
    }
    const inside = [l.games, l.saves, l.lists, system, path.join(system, 'pcsx2'), l.bios, l.covers];
    if (!inside.every(real)) asOwner(['folders', '755'].concat(inside), as);
    return l;
}

/**
 * The bytes a game may still take in the car, or -1 when it cannot be told. r is what core.room() says
 * ({ free, left }), or the disk's free bytes alone. Two things bound it:
 *  - the disk keeps RESERVE free;
 *  - a head unit limits what a user may store on its data disk at all: 400000 KiB for "nobody" on an MGU (read on
 *    a car, 2026-12-11), which the NES, the SNES and the PS2 loader share, and one game from a CD nearly fills.
 *    Of what is left of that, KEEP stays for what the games save: a memory card is 8 MB, and where a game was left
 *    16 MB, written beside the one before it; a game that could not save would be worse than one that was not taken.
 */
function roomFor(r) {
    const q = typeof r === 'number' ? { free: r, left: -1 } : r || { free: -1, left: -1 };
    const disk = q.free >= 0 ? Math.max(0, q.free - RESERVE) : -1, own = q.left >= 0 ? Math.max(0, q.left - KEEP) : -1;
    return disk < 0 ? own : own < 0 ? disk : Math.min(disk, own);
}

/**
 * A disk that takes no more: it is full (ENOSPC), or its limit for the user is reached (EDQUOT - which Node 8 has
 * no name for: there the code is "Unknown system error -122").
 */
const isFull = (e) => !!e && (e.code === 'ENOSPC' || e.code === 'EDQUOT' || e.errno === -122 || / -122$/.test(String(e.code || '')));
/** ...and what to say of it */
const fullWhy = (e) => (e && e.code === 'ENOSPC' ? 'the car\'s disk is full' : 'no room in the car: its limit for games is reached');

/** a name fit to be a file's or a folder's: no path, no odd letters, not hidden. '' when nothing is left. */
function clean(raw, max) {
    let n = String(raw == null ? '' : raw).replace(/\\/g, '/').split('/').pop();
    n = n.replace(/[^A-Za-z0-9 ._()[\]!&'+,#@~=-]/g, '_').replace(/\s+/g, ' ').replace(/^[ .]+/, '').replace(/[ .]+$/, '');
    if (n.length > max) n = n.slice(0, max).replace(/[ .]+$/, '');
    return /[A-Za-z0-9]/.test(n) ? n : '';
}
/** the name a file sent as `raw` is kept under, or null when it is no file of a game */
function safeFile(raw) {
    const n = clean(raw, 120);
    if (!n || !TAKEN.test(n)) return null;
    const b = clean(base(n), 110);
    return b ? b + ext(n) : null;
}
/** the name of a game's folder, from what was sent: a file's name without its ending, or a name as it is */
function safeGame(raw) {
    const n = clean(raw, 120);
    return clean(TAKEN.test(n) || IS_ZIP.test(n) ? base(n) : n, 80) || null;
}
/** a name as it was sent, made fit to be shown and logged */
const shown = (raw) => String(raw == null ? '' : raw).replace(/\\/g, '/').split('/').pop().replace(/[^\x20-\x7e]/g, '_').trim().slice(0, 80);

/** the regular files of a folder, [{ name, size }], hidden ones left out. [] when it cannot be read. */
function filesIn(dir) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return []; }
    const out = [];
    names.filter((n) => n[0] !== '.').forEach((n) => {
        try { const st = fs.statSync(path.join(dir, n)); if (st.isFile()) out.push({ name: n, size: st.size }); } catch (e) { /* gone */ }
    });
    return out.sort((a, b) => natural(a.name, b.name));
}
function foldersIn(dir) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return []; }
    return names.filter((n) => n[0] !== '.').filter((n) => { try { return fs.statSync(path.join(dir, n)).isDirectory(); } catch (e) { return false; } }).sort(natural);
}

/** the discs an .m3u names, as written in it */
function listed(file) {
    try {
        return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l[0] !== '#');
    } catch (e) { return []; }
}

/**
 * What a game made of these files is started from: { start: a name or null, discs: [names] }.
 * A list of discs (.m3u) wins; then the sheets (.cue), each a disc; then the discs that are one file; a program
 * (.elf) last. A bare .bin starts nothing: the emulator wants its sheet. More than one and no list: `discs` has
 * them in order and `start` is null - a list is to be written (resolve does).
 */
function pick(files) {
    const of = (re) => files.map((f) => f.name).filter((n) => re.test(n)).sort(natural);
    const m3u = of(/\.m3u$/i);
    if (m3u.length) return { start: m3u[0], discs: null };
    const order = [/\.cue$/i, /\.(chd|cso|zso|ciso)$/i, /\.iso$/i, /\.elf$/i];
    for (let i = 0; i < order.length; i++) {
        const hit = of(order[i]);
        if (hit.length === 1) return { start: hit[0], discs: hit };
        if (hit.length > 1) return { start: null, discs: hit };
    }
    return { start: null, discs: [] };
}

const total = (files) => files.reduce((n, f) => n + f.size, 0);

/** the first file a .cue sheet names (its data track), as written in it; null when it names none */
function cueBin(file) {
    const m = /FILE\s+"?([^"\r\n]+?)"?\s+BINARY/i.exec(headOf(file, 4096).toString('latin1'));
    return m ? m[1].replace(/\\/g, '/').split('/').pop() : null;
}

/** one folder as one game, or null when nothing in it starts */
function folderGame(where, id, name, dir) {
    const files = filesIn(dir).filter((f) => TAKEN.test(f.name));
    const p = pick(files);
    if (!p.start && !(p.discs && p.discs.length)) return null;
    const discs = p.discs ? p.discs.length : Math.max(1, listed(path.join(dir, p.start)).length);
    return { id, name, where, dir, start: p.start, list: p.start ? null : p.discs, discs, size: total(files), files: files.length };
}

/** a folder of loose files (a USB stick's): every file a game is started from, as a game */
function looseGames(where, idBase, dir) {
    const files = filesIn(dir).filter((f) => TAKEN.test(f.name)), names = files.map((f) => f.name);
    const inLists = [];
    names.filter((n) => /\.m3u$/i.test(n)).forEach((n) => listed(path.join(dir, n)).forEach((l) => inLists.push(l.replace(/\\/g, '/').split('/').pop().toLowerCase())));
    const out = [];
    files.forEach((f) => {
        const n = f.name, e = ext(n), b = base(n);
        if (inLists.indexOf(n.toLowerCase()) >= 0) return;            // a disc of a game of several: the list is the game
        let size = f.size, discs = 1;
        if (e === '.m3u') {
            const d = listed(path.join(dir, n));
            discs = Math.max(1, d.length);
            size = d.reduce((s, l) => { try { return s + fs.statSync(path.join(dir, l)).size; } catch (e2) { return s; } }, 0);
        } else if (e === '.cue') {
            // what the sheet names, as far as it is here (a guess by name is enough for a size)
            size = files.filter((x) => /\.bin$/i.test(x.name) && x.name.toLowerCase().indexOf(b.toLowerCase()) === 0).reduce((s, x) => s + x.size, 0) || f.size;
        } else if (e === '.chd' || e === '.cso' || e === '.zso' || e === '.ciso' || e === '.iso' || e === '.elf') { /* a game as it is */ }
        else return;                                                  // a .bin goes with its sheet
        out.push({ id: idBase + '/' + n, name: b, where, dir, start: n, list: null, discs, size, files: 1, loose: true });
    });
    return out;
}

/**
 * Every game there is: [{ id, name, where: 'own' | 'car' | 'usb', dir, start, list, discs, size, files, stick, loose }]
 * (loose: a file among others in its folder, not a folder of its own).
 * o: { library, media, builtIn } (the folders, when they are not the head unit's).
 */
function list(o) {
    const lib = (o && o.library) || LIBRARY, media = (o && o.media) || MEDIA, own = o && o.builtIn !== undefined ? o.builtIn : BUILT_IN;
    let out = [];
    if (own) out = out.concat(looseGames('own', 'own', own));
    foldersIn(path.join(lib, 'games')).forEach((n) => { const g = folderGame('car', 'car/' + n, n, path.join(lib, 'games', n)); if (g) out.push(g); });
    foldersIn(media).forEach((stick) => {
        foldersIn(path.join(media, stick)).filter((n) => USB_FOLDER.test(n)).forEach((folder) => {
            const dir = path.join(media, stick, folder), idBase = 'usb/' + stick + '/' + folder;
            const found = looseGames('usb', idBase, dir);
            foldersIn(dir).forEach((n) => { const g = folderGame('usb', idBase + '/' + n + '/', n, path.join(dir, n)); if (g) found.push(g); });
            found.forEach((g) => { g.stick = stick; });
            out = out.concat(found);
        });
    });
    out.forEach((g) => {
        g.name = g.name.replace(/_/g, ' ').replace(/\s+/g, ' ').trim() || g.name;
        // the disc's own id beside its name; a PlayStation disc is listed with the reason it will not start
        const first = g.start && /\.(iso|bin)$/i.test(g.start) ? g.start : g.start && /\.cue$/i.test(g.start) ? cueBin(path.join(g.dir, g.start)) : null;
        const d = first ? discInfo(path.join(g.dir, first)) : { kind: null, id: '' };
        g.disc = d.id;
        if (d.kind === 'ps1') g.refused = 'A PlayStation disc, not a PlayStation 2 one: the PS1 app plays it';
    });
    const rank = { car: 0, usb: 1, own: 2 };
    return out.sort((a, b) => rank[a.where] - rank[b.where] || natural(a.name, b.name)).slice(0, MAX_GAMES * 2);
}

/** the name a game's memory card and state are kept under: the same game from the car and from a stick share them */
const saveName = (game) => clean(game.name, 80) || 'game';

/** the game whose place is kept (one in all): its save name, or '' */
function lastOf(lib) {
    try { return String(JSON.parse(fs.readFileSync(path.join(lib || LIBRARY, 'saves', 'last.json'), 'utf8')).game || ''); } catch (e) { return ''; }
}

/** what is kept of a game: { card: the bytes of its memory cards or 0, state: the bytes of where it was left or 0 } */
function saves(lib, game) {
    const size = (f) => { try { return fs.statSync(f).size; } catch (e) { return 0; } };
    const dir = path.join(lib || LIBRARY, 'saves'), name = saveName(game);
    return { card: size(path.join(dir, name + '.ps2.gz')), state: lastOf(lib) === name ? size(path.join(dir, 'last.state.gz')) : 0 };
}

/**
 * Everything the emulator is started with for the game `id`: { game, start, name, card, content, state, last,
 * system }. `card` is the game's memory card in the library, packed; `content` the name the emulator gives the
 * card it works on (the started file's, without its ending); `last`: is this the game whose place is kept?
 * Writes the list of discs when the game needs one (whole paths, as the emulator sees them: o.seen, for a PC that
 * runs it through WSL). Throws (refused) for an id that is not in the list.
 */
function resolve(o, id) {
    const lib = (o && o.library) || LIBRARY;
    const game = list(o).filter((g) => g.id === id)[0];
    if (!game) throw refused('That game is no longer there');
    const l = prepare(lib, o && o.as), name = saveName(game);
    let start = game.start ? path.join(game.dir, game.start) : null;
    if (!start) {
        start = path.join(l.lists, name + '.m3u');
        const seen = (o && o.seen) || ((p) => p);
        const text = game.list.map((n) => seen(path.join(game.dir, n))).join('\n') + '\n';
        let have = null;
        try { have = fs.readFileSync(start, 'utf8'); } catch (e) { /* none yet */ }
        if (have !== text) put(start, text, o && o.as);
    }
    return { game, start, name, card: path.join(l.saves, name + '.ps2.gz'), content: base(path.basename(start)), state: path.join(l.saves, 'last.state.gz'),
        last: lastOf(lib) === name, system: l.system };
}

/** forgets where a game was left (its state); the memory cards stay. true when there was one. */
function forget(o, id) {
    const lib = (o && o.library) || LIBRARY, game = list(o).filter((g) => g.id === id)[0];
    if (!game || lastOf(lib) !== saveName(game)) return false;
    const state = path.join(lib, 'saves', 'last.state.gz');
    let was = false;
    try { was = fs.lstatSync(state).isFile(); } catch (e) { /* none */ }
    // (the note first; removed by the library's owner, o.as, as everything in the library is)
    try { asOwner(['drop', path.join(lib, 'saves', 'last.json'), state], o && o.as); } catch (e) { return false; }
    return was;
}

/* ---------- the BIOS ---------- */

/** where the emulator looks for the BIOS: <system>/pcsx2/bios */
function biosDir(lib) { return path.join(lib || LIBRARY, 'system', 'pcsx2', 'bios'); }

/**
 * Is this the beginning of a PlayStation 2 BIOS? Such a file carries a list of its own parts (the "ROMDIR"), which
 * begins with the entry RESET and has ROMDIR as its second, each sixteen bytes: that is what the emulator itself
 * looks for. `head`: the beginning of the file, half a megabyte or more.
 */
function biosIn(head) {
    for (let i = 0; i + 32 <= head.length && i < 512 * 1024; i += 16) {
        if (head[i] === 0x52 && head.slice(i, i + 6).toString('latin1') === 'RESET\u0000' && head.slice(i + 16, i + 23).toString('latin1') === 'ROMDIR\u0000') return true;
    }
    return false;
}

/** the first `n` bytes of a file, or an empty Buffer */
function headOf(file, n) {
    let fd = -1;
    try {
        fd = fs.openSync(file, 'r');
        const b = Buffer.alloc(n), got = fs.readSync(fd, b, 0, n, 0);
        return b.slice(0, got);
    } catch (e) { return Buffer.alloc(0); } finally { if (fd >= 0) { try { fs.closeSync(fd); } catch (e) { /* closed */ } } }
}

/** is this file a PlayStation 2 BIOS: 4 MB, and its contents say so */
const biosFile = (file, size) => size === BIOS_SIZE && biosIn(headOf(file, 512 * 1024));

/** the BIOS files that are there: [{ name, size }] */
const biosList = (lib) => filesIn(biosDir(lib)).filter((f) => biosFile(path.join(biosDir(lib), f.name), f.size));

/**
 * A BIOS on a USB stick (ps2/bios/ on it) that the library has not yet: taken into the library, as the file it is,
 * 4 MB, once. Nothing else is ever copied from a stick. Returns the names taken. `as`: whose the copy is made.
 */
function takeBios(o) {
    const lib = (o && o.library) || LIBRARY, media = (o && o.media) || MEDIA, taken = [];
    if (biosList(lib).length) return taken;
    foldersIn(media).forEach((stick) => {
        foldersIn(path.join(media, stick)).filter((n) => USB_FOLDER.test(n)).forEach((folder) => {
            foldersIn(path.join(media, stick, folder)).filter((n) => /^bios$/i.test(n)).forEach((b) => {
                const dir = path.join(media, stick, folder, b);
                filesIn(dir).forEach((f) => {
                    if (taken.length || !biosFile(path.join(dir, f.name), f.size)) return;
                    const name = clean(f.name, 60) || 'bios.bin', to = path.join(prepare(lib, o && o.as).bios, name);
                    // (the stick is read by whoever this is; the library is written by its owner)
                    try { put(to, fs.readFileSync(path.join(dir, f.name)), o && o.as); taken.push(name); } catch (e) { /* not this time: asked again with the next list */ }
                });
            });
        });
    });
    return taken;
}

/* ---------- memory cards ---------- */

/** the sizes of a memory card as PCSX2 keeps one: 8, 16, 32 or 64 MB, each page with its spare bytes */
const CARD_SIZES = [1, 2, 4, 8].map((n) => n * CARD_SIZE);
/** is this the beginning of a memory card a game has saved on (a formatted one), of a size there is */
const isCard = (head, size) => CARD_SIZES.indexOf(size) >= 0 && head.length >= 28 && head.slice(0, 28).toString('latin1') === 'Sony PS2 Memory Card Format ';
/** where a game's memory card is kept, packed; the game by its name */
const cardFile = (lib, name) => path.join(lib || LIBRARY, 'saves', (clean(name, 80) || 'game') + '.ps2.gz');
/** the memory cards that are kept: [{ name: the game's, size: packed }] */
const cardList = (lib) => filesIn(path.join(lib || LIBRARY, 'saves')).filter((f) => /\.ps2\.gz$/.test(f.name)).map((f) => ({ name: f.name.replace(/\.ps2\.gz$/, ''), size: f.size }));

/* ---------- what a disc says of itself ---------- */

const discSeen = {};

/**
 * A disc image's own word on what it is: { kind: 'ps2' | 'ps1' | null, id: 'SLUS-20062' or '' }. A PlayStation 2
 * disc carries a file SYSTEM.CNF with a line "BOOT2 = cdrom0:\\SLUS_200.62;1"; a PlayStation disc's says BOOT.
 * Read from the image: the disc's first description, its top folder, that file. Works for a plain image (.iso:
 * sectors of 2048 bytes) and a raw one (a sheet's .bin: 2352). A packed image (.chd, .cso, .zso) is not opened:
 * kind is null, which is not a no.
 */
function discInfo(file) {
    let st = null, fd = -1;
    try { st = fs.statSync(file); } catch (e) { return { kind: null, id: '' }; }
    const key = file + '|' + st.size + '|' + st.mtime.getTime();
    if (discSeen[key]) return discSeen[key];
    const out = { kind: null, id: '' };
    try {
        fd = fs.openSync(file, 'r');
        const read = (pos, n) => { const b = Buffer.alloc(n); const got = fs.readSync(fd, b, 0, n, pos); return b.slice(0, got); };
        const shapes = [[2048, 0], [2352, 24], [2352, 16]];
        for (let k = 0; k < shapes.length && out.kind === null; k++) {
            const size = shapes[k][0], off = shapes[k][1], sector = (n, len) => read(n * size + off, len);
            const pvd = sector(16, 2048);
            if (pvd.length < 190 || pvd.slice(1, 6).toString('latin1') !== 'CD001') continue;
            const root = pvd.readUInt32LE(158), rootLen = Math.min(pvd.readUInt32LE(166), 16 * 2048);
            for (let s2 = 0; s2 * 2048 < rootLen && out.kind === null; s2++) {
                const dir = sector(root + s2, 2048);
                for (let i = 0; i + 34 <= dir.length && dir[i] > 0; i += dir[i]) {
                    const name = dir.slice(i + 33, i + 33 + dir[i + 32]).toString('latin1');
                    if (!/^SYSTEM\.CNF(;1)?$/i.test(name)) continue;
                    const text = sector(dir.readUInt32LE(i + 2), Math.min(dir.readUInt32LE(i + 10), 2048)).toString('latin1');
                    const m2 = /BOOT2\s*=\s*cdrom0?:\\*([A-Za-z]{4})[_-](\d{3})\.?(\d{2})/i.exec(text);
                    const m1 = /BOOT\s*=\s*cdrom:\\*([A-Za-z]{4})[_-](\d{3})\.?(\d{2})/i.exec(text);
                    if (m2) { out.kind = 'ps2'; out.id = m2[1].toUpperCase() + '-' + m2[2] + m2[3]; }
                    else if (m1 || /^\s*BOOT\s*=/im.test(text)) { out.kind = 'ps1'; out.id = m1 ? m1[1].toUpperCase() + '-' + m1[2] + m1[3] : ''; }
                    break;
                }
            }
        }
    } catch (e) { /* not a disc this can read */ } finally { if (fd >= 0) { try { fs.closeSync(fd); } catch (e) { /* closed */ } } }
    discSeen[key] = out;
    return out;
}

/* ---------- what the phone page does ---------- */

/** the games the page saved: [{ name, size, files }] */
function carGames(lib) {
    return foldersIn(path.join(lib, 'games')).map((n) => { const f = filesIn(path.join(lib, 'games', n)); return { name: n, size: total(f), files: f.length }; });
}

/**
 * Why a file of this name, beginning with these bytes, is not taken; null when it is. `withSheet`: it comes with
 * a sheet that describes it (a .cue's .bin tracks are music as often as not, and have no mark at all).
 */
function refuse(name, head, withSheet) {
    const e = ext(name), at = (t, o) => head.length >= o + t.length && head.slice(o, o + t.length).toString('latin1') === t;
    const text = () => head.slice(0, 2048).toString('latin1');
    if (e === '.chd') return at('MComprHD', 0) ? null : 'not a CHD file';
    if (e === '.cso' || e === '.ciso') return at('CISO', 0) ? null : 'not a CSO file';
    if (e === '.zso') return at('ZISO', 0) ? null : 'not a ZSO file';
    if (e === '.elf') return at('\u007fELF', 0) && head.length > 19 && head[18] === 8 && head[4] === 1 ? null : 'not a PlayStation 2 program';
    if (e === '.cue') return /FILE\s+.+\s+(BINARY|WAVE|MOTOROLA|MP3)/i.test(text()) || /TRACK\s+\d+/i.test(text()) ? null : 'not a cue sheet';
    if (e === '.m3u') return null;
    if (e === '.iso') return at('CD001', 0x8001) ? null : 'not a disc image as far as can be told';
    if (e === '.bin') {
        if (withSheet) return null;
        return 'a .bin needs its .cue sheet: send both, or all of the game as one .zip';
    }
    return 'not a file of a PlayStation 2 game';
}

/** a 4 MB .bin is a BIOS, never a disc (the page then looks at its contents: biosIn) */
const isBios = (name, size) => size === BIOS_SIZE && /\.(bin|rom)$/i.test(String(name));

/** removes a game the page saved, and where it was left; its memory card stays. false when there is none. */
function removeGame(lib, raw) {
    const name = clean(raw, 80);
    const hit = foldersIn(path.join(lib, 'games')).filter((n) => n.toLowerCase() === String(name).toLowerCase());
    hit.forEach((n) => {
        const dir = path.join(lib, 'games', n);
        let names = [];
        try { names = fs.readdirSync(dir); } catch (e) { /* gone */ }
        names.forEach((f) => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* a folder: never made here */ } });
        fs.rmdirSync(dir);
        const kept = clean(n.replace(/_/g, ' ').replace(/\s+/g, ' ').trim(), 80);
        try { fs.unlinkSync(path.join(lib, 'lists', kept + '.m3u')); } catch (e) { /* none */ }
        if (lastOf(lib) === kept) ['last.json', 'last.state.gz'].forEach((x) => { try { fs.unlinkSync(path.join(lib, 'saves', x)); } catch (e) { /* none */ } });
    });
    return hit.length > 0;
}

/** what a save that was cut short left behind: half files, and folders with nothing in them */
function sweep(lib) {
    foldersIn(path.join(lib, 'games')).forEach((n) => {
        const dir = path.join(lib, 'games', n);
        let names = [];
        try { names = fs.readdirSync(dir); } catch (e) { return; }
        names.filter((f) => /\.part$/.test(f)).forEach((f) => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* gone */ } });
        try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch (e) { /* in use */ }
    });
    try { fs.readdirSync(biosDir(lib)).filter((f) => /\.part$/.test(f)).forEach((f) => fs.unlinkSync(path.join(biosDir(lib), f))); } catch (e) { /* none */ }
    try { fs.readdirSync(path.join(lib, 'saves')).filter((f) => /\.part$/.test(f)).forEach((f) => fs.unlinkSync(path.join(lib, 'saves', f))); } catch (e) { /* none */ }
}

module.exports = {
    APP, OAP_DIR, LIBRARY, MEDIA, BUILT_IN, TAKEN, IS_ZIP, MAX_FILE, RESERVE, KEEP, MAX_GAMES, IN_GAME, BIOS_SIZE, CARD_SIZE, RUN_AS,
    natural, findApp, runAs, mkdirs, prepare, put, asOwner, clean, safeFile, safeGame, shown, filesIn, foldersIn, listed, pick, list, saveName, saves,
    resolve, forget, saveName, CARD_SIZES, isCard, cardFile, cardList, biosList, biosDir, biosIn, biosFile, takeBios, headOf, discInfo, cueBin, lastOf, carGames, refuse, isBios, removeGame, sweep, refused, ext, base,
    roomFor, isFull, fullWhy,
};
