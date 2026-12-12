'use strict';
/**
 * service.js - the PS2 game loader: everything the PS2 app cannot do itself on the head unit.
 *
 * It keeps the games (games.js: its own library, and USB sticks), runs the emulator for the app (ps2-core, a
 * program of its own: a PlayStation 2 is too much for the app's Node 8), lets the app open a page on the car
 * Wi-Fi that takes games from a phone, reads a USB gamepad and plays the sound.
 *
 * This service runs as root for these things only: the rule for the page's port in the firewall while the page
 * is open (nft.js), and starting its helpers as somebody lesser - the page (page.js) and the emulator as
 * "nobody", who owns the library, and the one that reads a game's cover for the app (pictures.js) as nobody too;
 * the program that reads a USB gamepad as the PS2 app's user; the program that plays sound as nobody in the sound
 * devices' group. Nothing that listens on the Wi-Fi, reads a game or runs
 * one is root.
 *
 *   {"cmd":"games"}    -> {"ok":true,"games":[{"id","name","where":"car"|"usb"|"own","stick","discs","size",
 *                         "state":true|false,"card":true|false,"cover":true|false,"art":true|false}],
 *                         "bios":["..."],"free":<bytes or -1>,"core":true}
 *                         (cover: the game has a cover in the library, as small as the app shows it; art: it has
 *                         none, but brought a picture of its own on its USB stick, which may be bigger)
 *   {"cmd":"cover","id":"..."}    -> {"ok":true,"id":"...","art":true|false,"png":"<the picture's bytes, base64>"},
 *                         or {"ok":false,"id":"...","error":"..."}: a game's cover, or else the picture it brought.
 *                         Read by a helper that is "nobody" (pictures.js), not by this service.
 *   {"cmd":"forget","id":"..."}   the place a game was left at is forgotten (its memory card stays)
 *   {"cmd":"play","id":"...","resume":true,"vars":{"pcsx2_...":"..."},"gpu":true,"video":true}
 *                      -> {"ok":true,"play":{"id","name","resume"}} and from then on that connection is the
 *                         emulator's: packets both ways (core/ps2_core.c), no more lines. On the head unit the
 *                         emulator is handed the connection itself, so the pictures do not pass through here.
 *                         One game at a time; it ends with its connection.
 *
 * Started by the app's connection to /run/clucraft-ps2-loader.sock (systemd socket activation, never at
 * boot); that socket is open to the PS2 app's group alone (sockgroup.js). A JSON object a line:
 *
 *   {"cmd":"status"}   -> {"ok":true,"version":"...","app":true,"page":{...}}
 *   {"cmd":"open"}     -> the same, with the page open: {"open":true,"url":"http://172.16.222.97:8496/<token>/",
 *                         "urls":[...],"nets":[{"kind":"car","name":"wlan_bridge","url":"..."}],"until":<ms>,
 *                         "firewall":"...","saved":[{"name","size","replaced","removed","refused","cover"}],"note":"..."}
 *                         (cover: true once the game's cover came from the phone too, false when the phone found
 *                         none for its name; "coverOnly": the line is about a cover alone, of a game sent before)
 *                         and {"event":"page","page":{...}} to that connection whenever the page changes
 *   {"cmd":"open","joined":true}   the same, on a Wi-Fi the head unit has joined too (a home network, a
 *                         phone's hotspot: kind "joined"), which is then the first of "nets" and the "url".
 *                         Without it the page is on the head unit's own Wi-Fi alone.
 *   {"cmd":"close"}    -> closes the page
 *
 * The page belongs to the connection that opened it: when the app closes it or goes, the page and its
 * firewall rules go too; after PAGE_MINUTES without a game they go as well. With no connection and no page
 * for a while the service ends, until the app's next connection.
 *
 * A third thing an app cannot do: read a USB gamepad. The head unit's kernel has no driver for one, and its
 * USB devices are not an app's to open (pad.js). While its drawn screen shows (a game, or the list of them) the app may ask for one:
 *
 *   {"cmd":"pad"}              -> the same answer, with "pad":{"on":true,"name":"Controller" or null,"buttons":<bits>}
 *                                 and {"event":"pad","pad":{...}} to that connection whenever a pad is plugged in
 *                                 or pulled out, and whenever its buttons change (the bits: pad.js, PAD_FULL)
 *   {"cmd":"pad","on":false}   -> no more of it
 *
 * The pad is read for the connection that asked, and no longer. The program that reads it (ps2-usbpipe) runs as
 * the PS2 app's user in the group the head unit gives its USB devices to, not as root, and no port and no
 * firewall rule comes with it.
 *
 * And a fourth: play a sound. An app has no sound device (sound.js). While a game runs the app may send its sound:
 *
 *   {"cmd":"sound","rate":48000}   -> the same answer, with "sound":{"on":true,"state":"starting"}. From then on
 *                                 what the app sends on that connection is no longer lines but the game's sound,
 *                                 signed 16-bit little-endian, left and right, `rate` samples a second, as it
 *                                 is made; {"event":"sound","sound":{"on":true,"state":"playing"|"waiting"|
 *                                 "busy"|"error","error":...}} comes back whenever that changes. The sound ends
 *                                 with the connection.
 *
 * The program that plays it (ps2-sound) runs as nobody in the group of the head unit's sound devices, not as
 * root. That it is heard is the app's doing: it asks the head unit's audio manager for the speakers.
 *
 * Part of ps2-idrive (MIT). Runs on the head unit's Node 8.
 */
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { fork, spawn, execFile } = require('child_process');
const games = require('./games');
const covers = require('./covers');
const firewall = require('./nft');
const pads = require('./pad');
const sounds = require('./sound');
const core = require('./core');

const VERSION = '0.1.0';
const PAD_STATE_MS = 4;             // the sticks are told at most this often
const CORE_LINES = 150;             // lines of the emulator's own talk that go to the log, a game
const VAR_KEY = /^(pcsx2_[a-z0-9_]{1,48}|ps2_shape)$/, VAR_VALUE = /^[A-Za-z0-9 ._+()%-]{1,40}$/;
const PORT = 8496;                  // (the MGU Store's own page is 8470; other apps' pages 8490 to 8492; the NES game loader's 8493, the SNES one's 8494)
const FREE_MS = 10000;              // how much room the library has is asked at most this often
const CHECK_MS = 30000;             // the emulator's self-check may take this long
const PAGE_MINUTES = 15;
const REFRESH_MS = 5000;            // the car Wi-Fi's addresses and the firewall rules are looked at this often
const IDLE_MS = 2 * 60 * 1000;
const KEPT = 30;                    // games named in the page's status
const PICTURE_MS = 5000;            // a game's picture is read within this, or there is none
const PICTURES_IDLE_MS = 60000;     // the helper that reads them goes this long after the last one
const PAD_SCAN_MS = 2000;           // a gamepad plugged in while the app asks is found within this
const PAD_SHORT_MS = 3000;          // a gamepad's helper that ends sooner than this did not work...
const PAD_TRIES = 5;                // ...and after this many in a row it is not started again for this game
const SOUND_SHORT_MS = 3000, SOUND_TRIES = 5;   // the same for the program that plays a game's sound
const SOUND_AGAIN_MS = 1000;        // it is started again this long after it ended, while the app still sends

/**
 * The Wi-Fi a phone reaches the head unit on: its interfaces, [{ name, address, kind }].
 *   kind "car"     the head unit's own Wi-Fi: the hotspot's bridge (wlan_bridge, 172.16.222.x), which wireless
 *                  CarPlay's phone is on too, and an access point of the head unit's own.
 *   kind "joined"  a Wi-Fi the head unit has joined (wlan0, wlan1): a home network, a phone's hotspot. There it
 *                  is a guest among whoever else is on that network, so these are here only when `joined` is
 *                  asked for (the app's setting). They come first then: a car that has joined a Wi-Fi is, as
 *                  a rule, reached on it, and its own Wi-Fi has nobody on it.
 * Never the car's own networks beside those (vlan*, socnet0).
 * `only` names the interfaces instead (a test; "*" is every one, a PC's own network: the emulator).
 * `all`: the interfaces, in place of this computer's (a test).
 */
function carWifi(only, joined, all) {
    const list = all || os.networkInterfaces(), out = [], every = !!only && only.indexOf('*') >= 0;
    Object.keys(list).forEach((name) => (list[name] || []).forEach((a) => {
        if (a.family !== 'IPv4' && a.family !== 4) return;
        let kind = null;
        if (only) { if (every || only.indexOf(name) >= 0) kind = joined ? 'joined' : 'car'; }
        else if (a.internal) kind = null;
        else if (name === 'wlan_bridge' || /^(uap|ap)\d/.test(name) || /^172\.16\.222\./.test(a.address)) kind = 'car';
        else if (joined && /^wlan\d+$/.test(name) && !/^169\.254\./.test(a.address)) kind = 'joined';
        if (kind) out.push({ name, address: a.address, internal: !!a.internal, kind });
    }));
    return out.sort((a, b) => (b.kind === 'joined') - (a.kind === 'joined') || (b.name === 'wlan_bridge') - (a.name === 'wlan_bridge') || a.internal - b.internal);
}

/**
 * opts: { listen: a path or { fd }, oapDir, port, interfaces: [names] (else the car Wi-Fi's), nft: the program
 *         (null: the firewall is left alone), asSelf: the page and the gamepad's helper run as this process's
 *         user, pageMinutes, idleMs, refreshMs, exit: false to stay (tests), log,
 *         padPipe: [the gamepad's helper program, arguments...], padFind(): the pads plugged in, padScanMs,
 *         padEnv: the helper's environment,
 *         soundPipe: [the program that plays sound, arguments before its own...] (null: no sound here),
 *         soundDevice, soundEnv, etc: the folder of passwd and group (a test) }
 */
function createService(opts) {
    const o = Object.assign({ port: PORT, nft: 'nft', pageMinutes: PAGE_MINUTES, idleMs: IDLE_MS, refreshMs: REFRESH_MS,
        padPipe: [path.join(__dirname, 'ps2-usbpipe')], padFind: pads.find, padScanMs: PAD_SCAN_MS,
        soundPipe: [path.join(__dirname, 'ps2-sound')], soundDevice: sounds.DEVICE, library: games.LIBRARY,
        relay: process.platform === 'win32' }, opts || {});
    const log = o.log || ((s) => console.log(s));
    const connections = new Set();
    const where = (as) => ({ library: o.library, media: o.media, builtIn: o.builtIn, as: as || null, seen: core.seen });
    let page = null, pad = null, sound = null, game = null, lastUse = Date.now(), stopping = false, whyClosed = null;

    const view = () => (page
        ? { open: true, url: page.urls[0] || null, urls: page.urls, nets: page.nets, until: page.until, firewall: page.firewall, saved: page.saved, note: page.note, receiving: page.receiving }
        : { open: false, why: whyClosed });
    const padView = () => (pad ? { on: true, name: pad.dev ? pad.dev.name : null, kind: pad.dev ? pad.dev.kind : null, buttons: pad.buttons, state: pad.state, error: pad.error } : { on: false });
    const soundView = () => (sound ? { on: true, state: sound.state, error: sound.error } : { on: false });
    const gameView = () => (game ? { on: true, id: game.id, name: game.name } : { on: false });
    const status = () => ({ ok: true, version: VERSION, app: !!games.findApp(o.oapDir), core: core.present(), page: view(), pad: padView(), sound: soundView(), game: gameView() });
    /** who the page and the emulator run as: null as this process (a PC), else { uid, gid }; throws when there is no such user */
    const lesser = () => (o.asSelf ? null : games.runAs(o.etc));
    const say = (c, obj) => { if (c && !c.destroyed) { try { c.write(JSON.stringify(obj) + '\n'); } catch (e) { /* gone */ } } };
    const changed = () => { if (page) say(page.owner, { event: 'page', page: view() }); };
    const padChanged = () => { if (pad) say(pad.owner, { event: 'pad', pad: padView() }); };

    /** the Wi-Fi as it is now: the port open on it, the page listening on it, its address for the code */
    function refresh() {
        if (!page) return;
        const wifi = carWifi(o.interfaces, page.joined);
        // (an interface with two addresses is one interface to the firewall)
        const names = wifi.map((i) => i.name).filter((n, i, all) => all.indexOf(n) === i);
        const before = JSON.stringify([page.nets, page.firewall, page.note]);
        if (o.nft) {
            const r = firewall.open(names, o.port, { program: o.nft, last: page.signature });
            page.signature = r.errors.length ? null : r.signature;
            page.firewall = r.errors.length ? 'failed: ' + r.errors[0] : names.length ? 'open on ' + names.join(', ') : 'nothing to open';
            if (r.changed || r.errors.length) log('firewall: ' + page.firewall);
        } else page.firewall = 'left alone';
        try { page.child.send({ op: 'listen', addresses: wifi.map((i) => i.address) }); } catch (e) { /* it is going */ }
        // (the first is the one for the code: the app shows it, and says which Wi-Fi it is by its kind)
        page.nets = wifi.map((i) => ({ kind: i.kind, name: i.name, url: 'http://' + i.address + ':' + o.port + '/' + page.token + '/' }));
        page.urls = page.nets.map((n) => n.url);
        page.note = wifi.length ? null : page.joined ? 'No Wi-Fi a phone could be on: connect the car to the Wi-Fi the phone is on, or the phone to the car for wireless CarPlay'
            : 'The car\'s Wi-Fi is off: switch on its hotspot, or connect the phone for wireless CarPlay';
        // (for whoever reads the journal: what the head unit has, when none of it is a Wi-Fi to open the page on)
        const seen = wifi.length ? '' : carWifi(['*']).map((i) => i.name + ' ' + i.address).join(', ');
        if (seen !== page.seen) { page.seen = seen; if (seen) log('no Wi-Fi for the page among the interfaces: ' + seen); }
        if (JSON.stringify([page.nets, page.firewall, page.note]) !== before) changed();
    }

    /** joined: on a Wi-Fi the head unit has joined too, not its own alone (the app asks, by its setting) */
    function openPage(owner, joined) {
        if (page) {                                  // open already: it is this connection's now, for its full time
            page.owner = owner;
            page.until = Date.now() + o.pageMinutes * 60000;
            if (page.joined !== joined) { page.joined = joined; refresh(); }
            return status();
        }
        // The page is not root: it runs as "nobody", inside the library, which is made nobody's here.
        let as = null;
        try {
            as = lesser();
            games.prepare(o.library, as);
        } catch (e) {
            log('no page: ' + e.message);
            return { ok: false, error: 'The games folder cannot be used: ' + (e.code || e.message) };
        }
        const token = crypto.randomBytes(10).toString('hex');
        let child;
        try {
            child = fork(path.join(__dirname, 'page.js'), [JSON.stringify({ token, port: o.port, dir: o.library, media: o.media })],
                Object.assign({ cwd: o.library, env: Object.assign({ PATH: process.env.PATH || '/usr/bin:/bin' }, process.env.PS2_CORE ? { PS2_CORE: process.env.PS2_CORE } : {}),
                    stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: [] }, as || {}));
        } catch (e) {
            log('the page did not start: ' + e.message);
            return { ok: false, error: 'The page did not start: ' + (e.code || e.message) };
        }
        const mine = page = { token, child, owner, joined, until: Date.now() + o.pageMinutes * 60000, urls: [], nets: [], firewall: null, saved: [], note: null, signature: null, timer: null, receiving: null };
        child.on('message', (m) => {
            if (page !== mine || !m) return;
            if (m.event === 'folder') return log('the page cannot use the library: ' + String(m.error).slice(0, 80));
            if (m.event === 'receiving') {
                // a game takes minutes to arrive: the page stays open for it, and the car's screen says how far it is
                lastUse = Date.now();
                mine.until = Date.now() + o.pageMinutes * 60000;
                mine.receiving = { name: String(m.name || '').slice(0, 80), got: Number(m.got) || 0, size: Number(m.size) || 0 };
                changed();
            } else if (m.event === 'saved' || m.event === 'removed' || m.event === 'refused') {
                lastUse = Date.now();
                mine.until = Date.now() + o.pageMinutes * 60000;
                mine.receiving = null;
                mine.saved = mine.saved.concat([{ name: String(m.name || '').slice(0, 80), size: Number(m.size) || 0, files: m.files | 0, bios: !!m.bios, replaced: !!m.replaced, removed: m.event === 'removed', refused: m.event === 'refused' ? String(m.why || 'not taken').slice(0, 120) : null }]).slice(-KEPT);
                log(m.event === 'saved' ? 'saved ' + m.name + ' (' + m.size + ' bytes)' : m.event === 'removed' ? 'removed ' + m.name : 'refused ' + m.name + ': ' + m.why);
                changed();
            } else if (m.event === 'cover') {
                // a game's cover came after it, or the phone found none: said with the game, when that is still in the list
                lastUse = Date.now();
                mine.until = Date.now() + o.pageMinutes * 60000;
                const name = String(m.name || '').slice(0, 80), found = m.found === true;
                const of = mine.saved.filter((g) => g.name === name && !g.removed && !g.refused && !g.bios).pop();
                if (of) of.cover = found; else mine.saved = mine.saved.concat([{ name, size: 0, files: 0, bios: false, replaced: false, removed: false, refused: null, coverOnly: true, cover: found }]).slice(-KEPT);
                log(found ? 'the cover of ' + name + ' saved' : 'no cover found for ' + name);
                changed();
            } else if (m.event === 'listening') {
                if (m.error) log('the page cannot listen on ' + m.error);
            } else if (m.event === 'strangers') closePage('too many requests without the code');
        });
        // (a page that could not be started says so here, and never ends: it is closed as one that ended)
        child.on('error', (e) => { log('the page: ' + e.message); if (page === mine && /^spawn/.test(e.syscall || '')) { mine.child = null; closePage('the page did not start (' + (e.code || e.message) + ')'); } });
        child.on('exit', (code, signal) => { if (page === mine) { mine.child = null; closePage('the page ended (' + (signal || code) + ')'); } });
        mine.timer = setInterval(() => {
            if (page !== mine) return;
            if (Date.now() > mine.until) return closePage(o.pageMinutes + ' minutes without a game');
            refresh();
        }, o.refreshMs);
        log('page open for ' + o.library + (as ? ', as user ' + as.uid : '') + (joined ? ', on a Wi-Fi the head unit has joined too' : ', on the car\'s own Wi-Fi alone'));
        refresh();
        return status();
    }

    function closePage(why) {
        if (!page) return;
        const was = page;
        page = null;
        whyClosed = why || null;
        clearInterval(was.timer);
        if (was.child) { try { was.child.kill('SIGTERM'); } catch (e) { /* gone */ } }
        if (o.nft) { const n = firewall.shut({ program: o.nft }); if (n) log('firewall: ' + n + ' rule(s) taken out'); }
        log('page closed' + (why ? ': ' + why : ''));
        say(was.owner, { event: 'page', page: view() });
        lastUse = Date.now();
    }

    /* ---------- a USB gamepad, for as long as the app asks ---------- */
    /** the pad that is plugged in, when one is and none is read yet: its buttons to the app from now on */
    function padScan() {
        if (!pad || pad.reader || pad.error) return;
        const mine = pad;
        let dev = null, as = {};
        try { dev = (o.padFind() || [])[0] || null; } catch (e) { log('gamepad: ' + e.message); }
        if (!dev) return;
        if (!o.asSelf) {
            // its helper is not root: the PS2 app's user, in the group that may open the head unit's USB devices
            try { as = { uid: mine.app.uid, gid: fs.statSync(dev.node).gid }; } catch (e) { log('gamepad: ' + dev.node + ': ' + (e.code || e.message)); return; }
        }
        const startT = Date.now();
        mine.dev = dev;
        log('gamepad: ' + dev.name + ' (' + ('000' + dev.vid.toString(16)).slice(-4) + ':' + ('000' + dev.pid.toString(16)).slice(-4) + ') at ' + dev.node);
        mine.reader = pads.open(dev, {
            pipe: o.padPipe, as, env: o.padEnv, log: (s) => log('gamepad: ' + s),
            onButtons: (b) => { if (pad === mine && mine.buttons !== b) { mine.buttons = b; padChanged(); } },
            // The whole pad, for the game: the D-pad as it is pressed, the sticks and triggers as 8 bits each
            // (a PlayStation 2 pad tells no more). Told when it changes, and the sticks not more often than every
            // few milliseconds.
            onState: (s) => {
                if (pad !== mine) return;
                const st = { b: s.buttons, lx: s.lx >> 8, ly: s.ly >> 8, rx: s.rx >> 8, ry: s.ry >> 8, lt: s.lt >> 2, rt: s.rt >> 2 };
                const was = mine.state;
                if (was && was.b === st.b && was.lx === st.lx && was.ly === st.ly && was.rx === st.rx && was.ry === st.ry && was.lt === st.lt && was.rt === st.rt) return;
                const buttons = !was || was.b !== st.b;
                mine.state = st;
                if (buttons) return padChanged();
                if (!mine.stateTimer) mine.stateTimer = setTimeout(() => { mine.stateTimer = null; if (pad === mine) padChanged(); }, PAD_STATE_MS);
            },
            onClose: (why, unplugged) => {
                if (pad !== mine) return;
                mine.reader = null; mine.dev = null; mine.buttons = 0; mine.state = null;
                mine.fails = !unplugged && Date.now() - startT < PAD_SHORT_MS ? mine.fails + 1 : 0;
                if (mine.fails >= PAD_TRIES) mine.error = 'The gamepad cannot be read: ' + why;
                log('gamepad: ' + why + (mine.error ? ' (' + PAD_TRIES + ' times: not tried again for this game)' : ''));
                padChanged();
            },
        });
        padChanged();
    }

    function padOn(owner) {
        const app = o.asSelf ? null : games.findApp(o.oapDir);
        if (!o.asSelf && !(app && app.uid > 0)) return { ok: false, error: 'The PS2 app is not installed' };
        if (pad) { pad.owner = owner; return status(); }        // asked already: it is this connection's now
        const mine = pad = { owner, app, reader: null, dev: null, buttons: 0, state: null, stateTimer: null, fails: 0, error: null, timer: null };
        mine.timer = setInterval(padScan, o.padScanMs);
        log('gamepad: the app asks for one');
        padScan();
        return status();
    }

    function padOff(why) {
        if (!pad) return;
        const was = pad;
        pad = null;
        clearInterval(was.timer);
        clearTimeout(was.stateTimer);
        if (was.reader) was.reader.close();
        log('gamepad: no longer read' + (why ? ': ' + why : ''));
        lastUse = Date.now();
    }

    /* ---------- the games, and the emulator that runs one ---------- */
    // Whether the emulator runs on this machine, and how fast: asked of it once, when the games are first asked
    // for (ps2-core --check, with the test program that comes with it: two seconds of it as fast as they go). It
    // runs as the games do, not as root. What it says goes to the journal, and to the app with the list of games.
    let coreCheck = null, room = { at: 0, free: -1 };
    // (the emulator knows nothing of this service's surroundings; on a Windows PC, where it runs through WSL, that needs them)
    const coreEnv = () => Object.assign({}, process.platform === 'win32' ? process.env : { PATH: process.env.PATH || '/usr/bin:/bin' }, o.coreEnv || {});
    function checkCore() {
        if (coreCheck || !core.present()) return;
        const mine = coreCheck = { ok: null, says: null };
        let as = null, test = null;
        try { as = lesser(); } catch (e) { /* as this user, then */ }
        try { test = path.join(o.builtIn !== undefined ? o.builtIn : games.BUILT_IN, 'Pad_Test.elf'); if (!fs.existsSync(test)) test = null; } catch (e) { test = null; }
        // with a BIOS there: two seconds of the test program. Without one the emulator starts nothing, and is only asked whether it loads.
        let bios = false;
        try { bios = games.biosList(o.library).length > 0; } catch (e) { /* none */ }
        const cmd = core.command(bios && test ? ['--check', '--system', { path: path.join(o.library, 'system') }, '--game', { path: test }] : ['--check']);
        const last = (t) => String(t || '').trim().split('\n').pop().replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 200);
        try {
            execFile(cmd.file, cmd.args, Object.assign({ timeout: CHECK_MS, windowsHide: true, env: coreEnv() }, as || {}), (e, out, err) => {
                mine.ok = !e && /^ok /.test(last(out));
                mine.says = mine.ok ? last(out) : (last(err) || (e && (e.killed ? 'it took too long' : e.message)) || 'no answer').slice(0, 200);
                log('core: self-check ' + (mine.ok ? '' : 'FAILED: ') + mine.says);
            });
        } catch (e) { mine.ok = false; mine.says = String(e.code || e.message); log('core: self-check did not start: ' + mine.says); }
    }

    function gameList() {
        let list = [], bios = [];
        try {
            const seen = new Map();
            // the owner's BIOS on a stick (ps2/bios/) is taken into the library the first time it is seen
            try { let as = null; try { as = lesser(); } catch (e) { /* as this user */ } games.takeBios(where(as)).forEach((n) => log('bios: ' + n + ' taken from a USB stick')); } catch (e) { log('bios: ' + (e.code || e.message)); }
            list = games.list(where()).map((g) => {
                const s = games.saves(o.library, g), pic = covers.find(o.library, g, seen);
                return { id: g.id, name: g.name, disc: g.disc || '', refused: g.refused || null, where: g.where, stick: g.stick || null, discs: g.discs, size: g.size,
                    state: s.state > 0, card: s.card > 0, cover: !!pic.cover, art: !pic.cover && !!pic.art };
            });
            bios = games.biosList(o.library).map((f) => f.name);
            // (a PC's tests and its dev loader, which read the owner's BIOS where it lies: the app is not to say there is none)
            if (!bios.length && o.systemSeen) bios = ['(named to this loader)'];
        } catch (e) { log('games: ' + e.message); return { ok: false, error: 'The games cannot be listed: ' + (e.code || e.message) }; }
        checkCore();
        if (Date.now() - room.at > FREE_MS) room = { at: Date.now(), free: games.roomFor(core.room(o.library)) };
        // (check: null while the emulator is still being asked; else what it said, "failed: ..." when it does not run here)
        return { ok: true, games: list, bios, free: room.free, core: core.present(), gpu: gpuView(),
            check: coreCheck && coreCheck.ok !== null ? (coreCheck.ok ? '' : 'failed: ') + coreCheck.says : null };
    }

    /* ---------- a game's picture, for the app: read by a helper that is "nobody" (pictures.js) ---------- */
    let pictures = null;             // { child, waiting: Map(n -> done), n, timer }
    function picturesOff() {
        if (!pictures) return;
        const was = pictures;
        pictures = null;
        clearTimeout(was.timer);
        was.waiting.forEach((done) => done(null));
        try { was.child.kill(); } catch (e) { /* gone */ }
    }
    /** done(the file's bytes in base64, or null) */
    function picture(file, max, done) {
        if (!pictures) {
            let child, as;
            try {
                as = lesser();
                child = fork(path.join(__dirname, 'pictures.js'), [], Object.assign({ env: { PATH: process.env.PATH || '/usr/bin:/bin' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: [] }, as || {}));
            } catch (e) { log('covers: the reader did not start: ' + (e.code || e.message)); return done(null); }
            const mine = pictures = { child, waiting: new Map(), n: 0, timer: null };
            child.on('message', (m) => { const cb = m && mine.waiting.get(m.n); if (!cb) return; mine.waiting.delete(m.n); cb(typeof m.png === 'string' ? m.png : null); });
            child.on('error', (e) => { log('covers: the reader: ' + e.message); if (pictures === mine) picturesOff(); });
            child.on('exit', () => { if (pictures === mine) picturesOff(); });
        }
        const mine = pictures, n = ++mine.n;
        let over = false;
        const end = (png) => { if (over) return; over = true; clearTimeout(t); mine.waiting.delete(n); done(png); };
        const t = setTimeout(() => end(null), PICTURE_MS);
        mine.waiting.set(n, end);
        clearTimeout(mine.timer);
        mine.timer = setTimeout(() => { if (pictures === mine) picturesOff(); }, PICTURES_IDLE_MS);
        try { mine.child.send({ n, file, max }); } catch (e) { end(null); }
    }
    /** the app asks for a game's cover: its own in the library, or else the picture it brought on its stick */
    function coverFor(c, id) {
        const no = (why) => say(c, { ok: false, id, error: why });
        let pic = null;
        try {
            const g = games.list(where()).filter((q) => q.id === id)[0];
            if (!g) return no('That game is no longer there');
            pic = covers.find(o.library, g);
        } catch (e) { return no('The games cannot be listed: ' + (e.code || e.message)); }
        const file = pic.cover || pic.art;
        if (!file) return no('no cover');
        lastUse = Date.now();
        return picture(file, pic.cover ? covers.MAX_COVER : covers.MAX_ART, (png) => (png ? say(c, { ok: true, id, art: !pic.cover, png }) : no('its cover cannot be read')));
    }

    /* ---------- the GPU: asked what it gives before the emulator ever draws with it ---------- */
    // The emulator with the GPU renderer (ps2-core-gl) is started only after the GPU has been asked, plainly, which
    // contexts it gives (ps2-core-gl --gl-probe: a context made, asked what it is, given back; nothing drawn), and
    // only when the answer was enough. The asking happens when the app's user says so, never by itself: a GPU that
    // hangs takes the head unit's own screen with it. What it said is kept (gpu.json) and is in the journal.
    const GPU_NODE = o.gpuNode !== undefined ? o.gpuNode : '/dev/dri/renderD128';     // null: the graphics library picks (a PC)
    let gpu = null, gpuAsking = false;
    function gpuKnown() {
        if (gpu) return gpu;
        try {
            const j = JSON.parse(fs.readFileSync(path.join(o.library, 'gpu.json'), 'utf8'));
            if (j && typeof j.ok === 'boolean') gpu = { ok: j.ok, kind: j.kind === 'es' || j.kind === 'core' ? j.kind : null, says: [].concat(j.says || []).map(String).slice(0, 20) };
        } catch (e) { /* never asked */ }
        return gpu;
    }
    const gpuView = () => { const g = gpuKnown(); return { there: core.presentGl(), asked: !!g, ok: !!(g && g.ok), kind: g ? g.kind : null, says: g ? g.says : [] }; };
    /** who the emulator runs as when it uses the GPU: the same user, in the group the render node belongs to */
    const gpuAs = (as) => (as && GPU_NODE ? { uid: as.uid, gid: fs.statSync(GPU_NODE).gid } : as);
    function gpuProbe(c) {
        if (!core.presentGl()) return say(c, { ok: false, error: 'This loader has no emulator for the GPU in it (ps2-core-gl)' });
        if (game) return say(c, { ok: false, error: 'Not while a game runs' });
        if (gpuAsking) return say(c, { ok: false, error: 'The GPU is being asked' });
        let as = null, owner = null;
        try { owner = lesser(); as = gpuAs(owner); } catch (e) { return say(c, { ok: false, error: 'The GPU cannot be asked: ' + (e.code || e.message) }); }
        const cmd = core.command(['--gl-probe'].concat(GPU_NODE ? ['--gl-device', GPU_NODE] : []), { gl: true });
        const tidy = (t) => String(t || '').split('\n').map((l) => l.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 400)).filter(Boolean).slice(0, 24);
        gpuAsking = true;
        log('gpu: asking ' + (GPU_NODE || 'the graphics library') + ' which contexts it gives');
        try {
            execFile(cmd.file, cmd.args, Object.assign({ timeout: 30000, windowsHide: true, env: coreEnv() }, as || {}), (e, out, err) => {
                gpuAsking = false;
                const lines = tidy(out), yes = (k) => lines.some((l) => l.indexOf(k + ': yes') === 0), lacks = (k, x) => lines.some((l) => l.indexOf(k + ': lacks') === 0 && l.indexOf(x) > 0);
                // the emulator's own order: desktop OpenGL 3.3 (with its one must-have), else OpenGL ES 3.2, else 3.1 with what 3.2 would bring
                const kind = yes('OpenGL 3.3 core') && !lacks('OpenGL 3.3 core', 'ARB_shading_language_420pack') ? 'core' : yes('OpenGL ES 3.2') ? 'es'
                    : yes('OpenGL ES 3.1') && !['EXT_shader_io_blocks', 'OES_draw_elements_base_vertex', 'OES_draw_buffers_indexed'].some((x) => lacks('OpenGL ES 3.1', x)) ? 'es' : null;
                gpu = { ok: !!kind, kind, says: lines.length ? lines : tidy(err).slice(-4).concat(e ? [e.killed ? 'it took too long' : 'it ended with ' + (e.code || e.signal || e.message)] : []) };
                tidy(err).concat(lines).forEach((l) => log('gpu: ' + l));
                log('gpu: ' + (gpu.ok ? 'enough for the emulator (' + (kind === 'es' ? 'OpenGL ES' : 'desktop OpenGL') + ')' : 'NOT enough for the emulator: the processor draws'));
                try { games.prepare(o.library, owner); games.put(path.join(o.library, 'gpu.json'), JSON.stringify(gpu) + '\n', owner); } catch (e2) { log('gpu: not kept: ' + (e2.code || e2.message)); }
                say(c, { ok: true, gpu: gpuView() });
            });
        } catch (e) { gpuAsking = false; say(c, { ok: false, error: 'The GPU cannot be asked: ' + (e.code || e.message) }); }
    }

    /* ---------- where a game was left: in memory while it runs, packed on the disk when it is left ---------- */
    // A PlayStation 2's state is 50 MB. The emulator writes it into memory (/dev/shm); when the game has ended a
    // helper that is "nobody" packs it (16 MB) into the library, beside the one before it and then in its place.
    // One in all: the game played last. The packing is waited for when the service ends.
    const SHM = o.shm || '/dev/shm';
    let packs = Promise.resolve(), packing = 0, runs = 0;
    function scratch(as) {
        const dir = path.join(SHM, 'clucraft-ps2');
        try { fs.mkdirSync(dir, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        const st = fs.lstatSync(dir);
        if (!st.isDirectory()) throw new Error(dir + ' is not a folder');
        // /dev/shm is everybody's: a folder of this name that somebody else made is not used
        if (st.uid !== 0 && st.uid !== (process.getuid ? process.getuid() : st.uid) && !(as && st.uid === as.uid)) throw new Error(dir + ' is somebody else\'s');
        if (as && st.uid !== as.uid) fs.chownSync(dir, as.uid, as.gid);
        return dir;
    }
    // (the helper is "nobody", and so is everything that is written to or taken out of a folder of nobody's: this
    // service is root on the head unit, and a link left in such a folder would lead root anywhere - pack.js)
    function pack(how, from, to, as, done) { helper([how, from, to], as, done); }
    /** files of a game in memory or in the library, removed by their owner; waited for (a game is not running then) */
    function drop(files, as) { try { games.asOwner(['drop'].concat(files), as); } catch (e) { log('state: ' + (e.code || e.message)); return false; } return true; }
    // A loader that ended in mid-game (a crash, the power) never took away what that game had in memory: 50 MB of
    // where it was, and its memory card. Before the first game of this loader, its owner takes away what belongs
    // to a loader that is no longer running. (Told by /proc: where there is none, nothing is taken away.)
    const alive = o.alive || (fs.existsSync('/proc/self') ? (pid) => fs.existsSync('/proc/' + pid) : null);
    let swept = false;
    function sweep(dir, as) {
        if (swept || !alive) return;
        swept = true;
        let names = [];
        try { names = fs.readdirSync(dir); } catch (e) { return; }
        names.forEach((n) => {
            const m = /^(state|cards)-(\d+)-\d+$/.exec(n);
            if (!m || Number(m[2]) === process.pid || alive(Number(m[2]))) return;
            log('state: ' + n + ' was left in memory by a loader that is gone: taken away');
            helper(m[1] === 'cards' ? ['clear', path.join(dir, n)] : ['drop', path.join(dir, n)], as, (e) => { if (e) log('state: ' + e.message); });
        });
    }
    function helper(args, as, done) {
        packing++;
        packs = packs.then(() => new Promise((res) => {
            const end = (e, said) => { packing--; try { done(e, said); } catch (e2) { log('state: ' + e2.message); } res(); };
            try {
                execFile(process.execPath, [path.join(__dirname, 'pack.js')].concat(args), Object.assign({ timeout: 60000, windowsHide: true, env: { PATH: process.env.PATH || '/usr/bin:/bin' } }, as || {}),
                    (e, out, err) => end(e ? new Error(String(err || e.message).trim().split('\n').pop().slice(0, 200)) : null, String(out || '').trim()));
            } catch (e) { end(e); }
        }));
    }

    /* ---------- a game's memory card: in memory while the game runs, packed into the library when it has changed ---------- */
    // The emulator works on the card as a plain file of 8 MB and writes what a game saves into it piece by piece.
    // That file is in memory. This looks at it every few seconds: a card that has changed and then been left alone
    // for two seconds is packed into the library by the helper, beside the old one and then in its place - so
    // what a game saved is on the head unit's storage a few seconds later, and a save costs one small file written.
    const CARD_LOOK_MS = o.cardLookMs || 4000, CARD_CALM_MS = o.cardCalmMs === undefined ? 2000 : o.cardCalmMs;
    /** the card the emulator works on in `dir`: { file, at } or null (root only looks: the helper reads) */
    function cardIn(dir) {
        try {
            const n = fs.readdirSync(dir).filter((f) => /\.ps2$/i.test(f))[0];
            if (!n) return null;
            const st = fs.lstatSync(path.join(dir, n));
            return st.isFile() ? { file: path.join(dir, n), at: st.mtime.getTime() } : null;
        } catch (e) { return null; }
    }
    function cardKeep(run, last) {
        const c = cardIn(run.cards);
        if (!c || run.cardBusy) return;
        if (c.at === run.cardAt && !last) return;
        if (!last && Date.now() - c.at < CARD_CALM_MS) return;
        run.cardBusy = true;
        pack('card', c.file, run.card, run.user, (e, said) => {
            run.cardBusy = false;
            if (e) return log('card: ' + run.name + '\'s memory card could not be kept: ' + e.message);
            run.cardAt = c.at;
            if (said === 'kept') log('card: ' + run.name + '\'s memory card is kept');
        });
    }
    /** what a game left in memory is taken away (after all that was to be packed has been) */
    function tidy(run) { helper(['clear', run.cards], run.user, (e) => { if (e) log('card: ' + e.message); }); }

    /* ---------- the heat: read every fifteen seconds of a game, and the game held when it is too much ---------- */
    // The head unit has no fan, and its only sensor is the processor's own (110 C is its limit). The game is held
    // at HOT_C and goes on at COOL_C; the emulator tells the app. Each reading goes to the log beside the pace
    // the emulator reported last.
    const HOT_C = o.hotC || 95, COOL_C = o.coolC || HOT_C - 10, HEAT_MS = o.heatMs || 15000;
    function temperature() {
        const temps = [], take = (file) => { try { const v = Number(fs.readFileSync(file, 'utf8')); if (isFinite(v) && v > 0) temps.push(v); } catch (e) { /* not readable */ } };
        const thermal = o.thermal || '/sys/class/thermal', hwmon = o.hwmon || '/sys/class/hwmon';
        try { fs.readdirSync(thermal).filter((n) => /^thermal_zone\d+$/.test(n)).forEach((n) => take(path.join(thermal, n, 'temp'))); } catch (e) { /* no thermal zones here */ }
        try {
            fs.readdirSync(hwmon).filter((n) => /^hwmon\d+$/.test(n)).forEach((n) => {
                const d = path.join(hwmon, n);
                try { fs.readdirSync(d).filter((f) => /^temp\d+_input$/.test(f)).forEach((f) => take(path.join(d, f))); } catch (e) { /* not a sensor */ }
            });
        } catch (e) { /* no sensors here */ }
        return temps.length ? Math.round(Math.max.apply(null, temps) / 1000) : null;
    }
    function heat(run) {
        const c = temperature();
        log('game: ' + (c === null ? 'no temperature to read' : c + ' C') + (run.held ? ', held' : '') + (run.pace ? '; ' + run.pace : ''));
        run.pace = null;
        if (c === null) return;
        if (!run.held && c >= HOT_C) { run.held = true; log('game: ' + c + ' C is too hot: ' + run.name + ' is held until it is ' + COOL_C + ' C'); try { run.child.kill('SIGUSR1'); } catch (e) { /* gone */ } }
        else if (run.held && c <= COOL_C) { run.held = false; log('game: cooled to ' + c + ' C: ' + run.name + ' goes on'); try { run.child.kill('SIGUSR2'); } catch (e) { /* gone */ } }
    }
    /** the emulator has ended: what it left in memory is packed into the library, and named as this game's */
    function keep(run) {
        let size = 0;
        try { const st = fs.lstatSync(run.raw); if (!st.isFile()) return; size = st.size; } catch (e) { return; }
        if (!size) { drop([run.raw], run.user); return; }
        // One place is kept in all, and a note says whose. The note goes first: from here until the new place is in
        // the library and named, the place kept is nobody's, and never one game's taken for another's.
        const last = path.join(path.dirname(run.state), 'last.json');
        // (a note that cannot be taken away would go on naming the game before: then nothing is packed over its place)
        if (!drop([last], run.user)) { drop([run.raw], run.user); return; }
        pack('pack', run.raw, run.state, run.user, (e) => {
            drop([run.raw], run.user);
            if (e) return log('state: where ' + run.name + ' was left could not be kept: ' + e.message);
            try {
                games.put(last, JSON.stringify({ game: run.save }) + '\n', run.user);
                log('state: where ' + run.name + ' was left is kept (' + Math.round(size / 1048576) + ' MB, packed)');
            } catch (e4) { log('state: ' + (e4.code || e4.message)); }
        });
    }

    function endGame(why) {
        if (!game) return;
        const was = game;
        game = null;
        log('game: ' + was.name + ' is ended' + (why ? ': ' + why : ''));
        // (asked to end, the emulator closes the memory cards, writes where the game was left, and goes)
        try { was.child.kill('SIGTERM'); } catch (e) { /* gone */ }
        const t = setTimeout(() => { try { was.child.kill('SIGKILL'); } catch (e) { /* gone */ } }, 6000);
        was.child.on('exit', () => clearTimeout(t));
        lastUse = Date.now();
    }

    /** starts the emulator on the connection `c`, which is the emulator's from then on */
    function play(c, m) {
        if (!core.present()) return say(c, { ok: false, error: 'This loader has no emulator in it (ps2-core)' });
        let as = null, r = null, user = null, dir = null;
        // the GPU draws when the app wants it, the GPU was asked what it gives, and it gave enough
        const g = gpuKnown(), useGpu = m.gpu === true && core.presentGl() && !!g && g.ok;
        const kind = useGpu ? (m.gpuKind === 'es' || m.gpuKind === 'core' ? m.gpuKind : g.kind) : null;
        try {
            as = lesser();
            r = games.resolve(where(as), String(m.id || ''));
            if (r.game.refused) throw games.refused(r.game.refused);
            if (!o.systemSeen && !games.biosList(o.library).length) throw games.refused('No PlayStation 2 BIOS is here yet. Put your own console\'s BIOS file in a folder "ps2/bios" on the USB stick, or send it from a phone');
            user = useGpu ? gpuAs(as) : as;
            dir = scratch(user);
            sweep(dir, as);
        } catch (e) {
            if (!e.refused) log('game: ' + e.message);
            return say(c, { ok: false, error: e.refused ? e.message : 'The game cannot be started: ' + (e.code || e.message) });
        }
        const vars = {};
        Object.keys(m.vars && typeof m.vars === 'object' ? m.vars : {}).slice(0, 40).forEach((k) => { if (VAR_KEY.test(k) && VAR_VALUE.test(String(m.vars[k]))) vars[k] = String(m.vars[k]); });
        const raw = path.join(dir, 'state-' + process.pid + '-' + (++runs)), cards = path.join(dir, 'cards-' + process.pid + '-' + runs);
        try { games.asOwner(['folders', '700', cards], user); } catch (e) { log('card: ' + (e.code || e.message)); }
        // (one memory card a game, named by the emulator after the file it starts)
        vars.pcsx2_shared_memory_cards = 'disabled';
        // (into the renderer's frame file only for an app that says its renderer shows one: else the pictures go through the app)
        const frames = m.video !== true || o.frames === false ? null : o.frames || path.join(SHM, 'mgu-video-clucraft-ps2');
        const wanted = m.resume !== false && r.last && fs.existsSync(r.state);
        if (game) endGame('another game is started');
        c.pause();                                   // nothing more of this connection is read here until it is known whose it is
        const begin = (resume) => {
            if (c.destroyed || stopping) return;
            const cmd = core.command(core.gameArgs({ system: r.system, systemSeen: o.systemSeen, game: r.start, saves: cards, state: raw, resume, frames, vars, gl: kind, device: GPU_NODE }), { gl: useGpu });
            c.write(JSON.stringify({ ok: true, play: { id: r.game.id, name: r.game.name, resume, gpu: kind, frames } }) + '\n', () => {
                if (c.destroyed || stopping) return;
                let child;
                try {
                    child = spawn(cmd.file, cmd.args, Object.assign({ cwd: o.library, env: coreEnv(),
                        stdio: o.relay ? ['pipe', 'pipe', 'pipe'] : [c, c, 'pipe'], windowsHide: true }, user || {}));
                } catch (e) {
                    log('game: the emulator did not start: ' + e.message);
                    return c.destroy();
                }
                const mine = game = { child, id: r.game.id, name: r.game.name, save: r.name, raw, state: r.state, cards, card: r.card, user: as, gpu: !!kind, began: Date.now(), lines: 0 };
                const first = cardIn(cards);
                mine.cardAt = first ? first.at : 0;
                mine.cardTimer = setInterval(() => cardKeep(mine, false), CARD_LOOK_MS);
                mine.heatTimer = setInterval(() => heat(mine), HEAT_MS);
                log('game: ' + r.game.name + ' (' + r.game.where + (r.game.disc ? ', ' + r.game.disc : '') + (resume ? ', where it was left' : '') + '), drawn by ' + (kind ? 'the GPU (' + kind + ')' : 'the processor')
                    + ', the emulator as ' + (user ? 'user ' + user.uid + ' in group ' + user.gid : 'this user') + (o.relay ? ', through this service' : ', on the app\'s connection'));
                let text = '';
                child.stderr.setEncoding('utf8');
                child.stderr.on('data', (t) => {
                    text = (text + t).slice(-8192);
                    for (let nl = text.indexOf('\n'); nl >= 0; nl = text.indexOf('\n')) {
                        const line = text.slice(0, nl).replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 300);
                        text = text.slice(nl + 1);
                        if (line.indexOf('ps2-core: pace ') === 0) mine.pace = line.slice(10);       // (said with the next temperature)
                        else if (line && mine.lines++ < CORE_LINES) log('core: ' + line);
                    }
                });
                child.on('error', (e) => { log('game: the emulator: ' + e.message); if (o.relay) c.destroy(); if (game === mine) game = null; });
                child.on('exit', (code, signal) => {
                    if (game === mine) { game = null; log('game: ' + mine.name + ': the emulator ended (' + (signal || code) + ')'); }
                    clearInterval(mine.cardTimer);
                    clearInterval(mine.heatTimer);
                    // a GPU that gave the emulator nothing when a game began is not asked a second time
                    if (code === 4 && mine.gpu) {
                        gpu = { ok: false, kind: null, says: ['It gave the emulator no context when a game was started'] };
                        log('gpu: no context for a game: the processor draws from now on');
                        try { games.put(path.join(o.library, 'gpu.json'), JSON.stringify(gpu) + '\n', mine.user); } catch (e) { /* asked again next time */ }
                    }
                    cardKeep(mine, true);
                    keep(mine);
                    tidy(mine);
                    if (o.relay && !c.destroyed) c.end();
                    lastUse = Date.now();
                });
                if (o.relay) {
                    // a PC: the packets pass through here, each way, and neither side is sent more than it takes
                    child.stdin.on('error', () => {});
                    c.pcm = (d) => { if (!child.stdin.destroyed && !child.stdin.write(d)) { c.pause(); child.stdin.once('drain', () => c.resume()); } };
                    child.stdout.on('data', (d) => { if (c.destroyed) return; if (!c.write(d)) { child.stdout.pause(); c.once('drain', () => child.stdout.resume()); } });
                    c.on('close', () => { try { child.stdin.end(); } catch (e) { /* gone */ } setTimeout(() => { if (game === mine) endGame('the app left'); }, 3000); });
                    c.resume();
                } else {
                    // the head unit: the emulator has the connection itself now. This process lets go of its own hold
                    // on it (which closes nothing for the two that talk) and hears of the game again when it ends.
                    c.removeAllListeners('data');
                    c.destroy();
                }
            });
        };
        // the game's memory card out of the library first, and where it was left (after whatever is still being packed)
        const then = () => {
            if (!wanted) return begin(false);
            pack('unpack', r.state, raw, as, (e) => {
                if (e) log('state: where ' + r.game.name + ' was left cannot be read (' + e.message + '): it starts from its beginning');
                begin(!e);
                // once the emulator has read it, those 50 MB of memory are given back (unless it has written a newer one by then)
                let at = 0;
                try { at = fs.lstatSync(raw).mtime.getTime(); } catch (e2) { return; }
                // (by its owner, and only if it is still the one that was read: the helper looks again as it removes it.
                // Not waited for: a game runs, and its sound passes through this process)
                setTimeout(() => helper(['dropat', raw, String(at)], as, () => {}), o.stateReadMs || 45000);
            });
        };
        if (!fs.existsSync(r.card)) return then();
        pack('uncard', r.card, path.join(cards, r.content + '.ps2'), user, (e) => {
            // a card that cannot be read is not played over: the game would save on a blank one and that would take its place
            if (e) { log('card: ' + r.game.name + '\'s memory card cannot be read: ' + e.message); try { c.write(JSON.stringify({ ok: false, error: 'This game\'s memory card cannot be read: ' + e.message }) + '\n'); } catch (e2) { /* gone */ } return c.destroy(); }
            then();
        });
    }

    /* ---------- a game's sound, for as long as the app sends it ---------- */
    function soundStart(mine) {
        const startT = Date.now();
        mine.player = sounds.open({
            pipe: o.soundPipe, device: o.soundDevice, rate: mine.rate, as: mine.as, env: o.soundEnv, log: (s) => log('sound: ' + s),
            onState: (st) => {
                if (sound !== mine) return;
                if (st.state === 'ended') {
                    mine.player = null;
                    // a player that ends at once cannot play here (no sound library, no such device): not for ever again
                    mine.fails = Date.now() - startT < SOUND_SHORT_MS ? mine.fails + 1 : 0;
                    if (st.error) mine.error = st.error;
                    if (mine.fails >= SOUND_TRIES) { mine.state = 'error'; mine.error = mine.error || 'the sound cannot be played'; }
                    else mine.timer = setTimeout(() => { if (sound === mine) soundStart(mine); }, o.soundAgainMs || SOUND_AGAIN_MS);
                } else {
                    mine.state = st.state;
                    if (st.error) mine.error = st.error; else if (st.state === 'playing' || st.state === 'open') mine.error = null;
                }
                const now = mine.state + (mine.error ? ': ' + mine.error : '');
                if (now !== mine.said) { mine.said = now; log('sound: ' + now + (mine.state === 'error' ? ' (' + SOUND_TRIES + ' times: not tried again for this game)' : '')); }
                say(mine.owner, { event: 'sound', sound: soundView() });
            },
        });
    }

    function soundOn(owner, rate) {
        if (!o.soundPipe) return { ok: false, error: 'No sound on this computer' };
        const r = Math.round(Number(rate));
        if (!(r >= 8000 && r <= 192000)) return { ok: false, error: 'sound: "rate" is the samples a second, 8000 to 192000' };
        let as = {};
        if (!o.asSelf) { try { as = sounds.ids(o.etc); } catch (e) { log('sound: ' + e.message); return { ok: false, error: e.message }; } }
        if (sound) soundOff('asked again');
        const mine = sound = { owner, rate: r, as, player: null, fails: 0, state: 'starting', error: null, said: null, timer: null };
        // from here on this connection's bytes are the sound
        owner.pcm = (d) => { if (sound === mine && mine.player) mine.player.write(d); };
        log('sound: the app sends a game\'s, ' + r + ' samples a second');
        soundStart(mine);
        return status();
    }

    function soundOff(why) {
        if (!sound) return;
        const was = sound;
        sound = null;
        clearTimeout(was.timer);
        if (was.player) was.player.close();
        log('sound: no longer played' + (why ? ': ' + why : ''));
        lastUse = Date.now();
    }

    function onLine(c, line) {
        let m = null;
        try { m = JSON.parse(line); } catch (e) { /* below */ }
        lastUse = Date.now();
        if (!m || typeof m.cmd !== 'string') return say(c, { ok: false, error: 'a JSON object with "cmd" a line' });
        if (m.cmd === 'status') return say(c, status());
        if (m.cmd === 'open') return say(c, openPage(c, m.joined === true));
        if (m.cmd === 'close') { if (page && page.owner === c) closePage('closed by the app'); return say(c, status()); }
        if (m.cmd === 'pad') {
            if (m.on !== false) return say(c, padOn(c));
            if (pad && pad.owner === c) padOff('the app says so');
            return say(c, status());
        }
        if (m.cmd === 'sound') return say(c, soundOn(c, m.rate));
        if (m.cmd === 'games') return say(c, gameList());
        if (m.cmd === 'cover') return coverFor(c, String(m.id || '').slice(0, 400));
        if (m.cmd === 'forget') { let as = null; try { as = lesser(); } catch (e) { return say(c, { ok: false, error: e.message }); } return say(c, { ok: true, forgotten: games.forget(where(as), String(m.id || '')) }); }
        if (m.cmd === 'play') return play(c, m);
        if (m.cmd === 'gpu') return m.ask === true ? gpuProbe(c) : say(c, { ok: true, gpu: gpuView() });
        say(c, { ok: false, error: 'unknown: ' + m.cmd.slice(0, 20) });
    }

    const server = net.createServer((c) => {
        connections.add(c);
        lastUse = Date.now();
        // lines of JSON, until the connection is one that sends a game's sound (c.pcm, set by "sound"): bytes then
        let held = Buffer.alloc(0);
        c.on('data', (d) => {
            if (c.pcm) return c.pcm(d);
            held = held.length ? Buffer.concat([held, d]) : d;
            for (let nl = held.indexOf(10); nl >= 0 && !c.pcm; nl = held.indexOf(10)) {
                const line = held.slice(0, nl).toString('utf8');
                held = held.slice(nl + 1);
                if (line.trim()) onLine(c, line);
            }
            if (c.pcm) { const rest = held; held = Buffer.alloc(0); if (rest.length) c.pcm(rest); return; }
            if (held.length > 4096) c.destroy();
        });
        c.on('error', () => {});
        c.on('close', () => {
            connections.delete(c);
            lastUse = Date.now();
            if (page && page.owner === c) closePage('the app left');
            if (pad && pad.owner === c) padOff('the app left');
            if (sound && sound.owner === c) soundOff('the app left');
        });
    });
    server.on('error', (e) => { log('socket: ' + e.message); stop(1); });

    const idle = setInterval(() => {
        if (!page && !pad && !sound && !game && !connections.size && Date.now() - lastUse > o.idleMs) { log('nothing to do: ending until the app asks again'); stop(0); }
    }, Math.min(10000, Math.max(50, o.idleMs / 2)));

    function stop(code) {
        if (stopping) return;
        stopping = true;
        clearInterval(idle);
        closePage('the service ends');
        padOff('the service ends');
        soundOff('the service ends');
        picturesOff();
        const running = game && game.child;
        endGame('the service ends');
        connections.forEach((c) => c.destroy());
        try { server.close(); } catch (e) { /* not listening */ }
        if (o.exit === false) return;
        // the emulator is given the time to write where the game was left: this process is the last to go
        // ...and after it, where the game was left is packed into the library (a few seconds)
        let left = false;
        const leave = () => { if (left) return; left = true; setTimeout(() => process.exit(code || 0), 100); };
        const packed = () => { const t2 = setTimeout(leave, 12000); packs.then(() => { clearTimeout(t2); leave(); }); };
        if (!running) return packed();
        const t = setTimeout(packed, 6500);
        running.on('exit', () => { clearTimeout(t); setTimeout(packed, 50); });
    }

    if (o.listen) server.listen(o.listen);
    return { server, stop, status, closePage, carWifi: () => carWifi(o.interfaces) };
}

if (require.main === module) {
    const env = process.env;
    const systemd = Number(env.LISTEN_FDS) >= 1;
    const socket = env.PS2_LOADER_SOCK || '/run/clucraft-ps2-loader.sock';
    if (!systemd) { try { fs.unlinkSync(socket); } catch (e) { /* none */ } }
    const service = createService({
        listen: systemd ? { fd: 3 } : socket,
        oapDir: env.PS2_LOADER_OAP,
        port: Number(env.PS2_LOADER_PORT) || PORT,
        interfaces: env.PS2_LOADER_IFACES ? env.PS2_LOADER_IFACES.split(',') : null,
        nft: env.PS2_LOADER_NFT === 'none' ? null : env.PS2_LOADER_NFT || 'nft',
        asSelf: env.PS2_LOADER_AS_SELF === '1',
        library: env.PS2_LOADER_LIBRARY || games.LIBRARY,
        media: env.PS2_LOADER_MEDIA || undefined,
        log: (s) => console.log('clucraft-ps2-loader: ' + s),
    });
    console.log('clucraft-ps2-loader ' + VERSION + ': listening for the PS2 app');
    // the PS2 app may have been installed after the socket was made: the socket is its group's from now
    if (systemd) { try { require('./sockgroup').give(socket, env.PS2_LOADER_OAP); } catch (e) { console.log('clucraft-ps2-loader: socket: ' + e.message); } }
    process.on('SIGTERM', () => service.stop(0));
    process.on('SIGINT', () => service.stop(0));
    process.on('uncaughtException', (e) => {
        console.error('clucraft-ps2-loader: ' + ((e && e.stack) || e));
        try { service.closePage('an error'); } catch (e2) { /* the unit's ExecStopPost clears the firewall */ }
        process.exit(1);
    });
}

module.exports = { createService, carWifi, VERSION, PORT, VAR_KEY };
