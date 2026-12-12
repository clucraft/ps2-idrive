'use strict';
/**
 * page.js - the page a phone opens to send PlayStation 2 games to the car.
 *
 * The service starts this as its own process, as the user "nobody" and not as root: what the page can do is
 * write into the loader's library (games.js has its folders). It serves, under an address only the QR code on the
 * car's screen tells (http://<car Wi-Fi address>:<port>/<token>/):
 *
 *   GET    /<token>/                          the page
 *   GET    /<token>/games                     the games the page has saved, the BIOS files, the memory cards, the
 *                                             names of all the games the loader lists, the room left
 *   POST   /<token>/games?name=F&game=G       a file of the game G (the file as the request's body). A .zip is
 *                                             kept until it has all arrived, unpacked into the game, and deleted.
 *                                             A .bin of 4 MB that carries a PlayStation 2 BIOS's mark is the BIOS:
 *                                             it goes where the emulator looks for it, in place of the one before.
 *   DELETE /<token>/games?name=G              takes a game out again, and its cover (its memory card stays)
 *   GET    /<token>/cards?name=G              the game G's memory card, as a file PCSX2 reads (.ps2)
 *   POST   /<token>/cards?name=G              a memory card for the game G (a .ps2 file as the request's body), in
 *                                             place of the one it has
 *   DELETE /<token>/cards?name=G              takes a game's memory card out
 *   GET    /<token>/covers?name=G             a game's cover, a PNG (the page shows it beside the game)
 *   POST   /<token>/covers?name=G             a game's cover (a PNG as the request's body: covers.js says which are
 *                                             taken); with &found=0 and no body: the phone looked for one and found none
 *   DELETE /<token>/covers?name=G             takes a game's cover out again
 *
 * The covers are the phone's work: it looks a game's box art up by its name in a collection on the internet (the
 * libretro thumbnails, on GitHub), over its own connection, or takes a picture picked on the phone, makes it as
 * small as the app shows it and sends that. The car fetches nothing.
 *
 * Games are big: a file is written to the disk as it arrives, never held in memory, and nothing is begun that
 * would leave the disk with less than games.RESERVE free, or go past what the disk lets the games' user hold
 * (games.roomFor: a head unit has such a limit, and it is less than most PlayStation 2 games: the page says so,
 * and that a USB stick is the way for those).
 *
 * It talks to the service over the channel fork() gives a child:
 *   from it   { op: 'listen', addresses: [...] }     the car Wi-Fi's addresses to serve on, whenever they change
 *   to it     { event: 'listening', addresses }, { event: 'receiving', name, got, size } (once a second, while a file
 *             arrives or a zip is unpacked), { event: 'saved', name, size, files, replaced }, { event: 'removed', name },
 *             { event: 'refused', name, why }, { event: 'cover', name, found } (a game's cover came, or none was found),
 *             { event: 'strangers' } (many requests without the token),
 *             { event: 'folder', error } (at its start: it cannot write the library)
 *
 *   node page.js '{"token": "...", "port": 8496, "dir": "<the library>"}'
 *
 * Part of the PS2 game loader (ps2-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const zlib = require('zlib');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const querystring = require('querystring');
const games = require('./games');
const covers = require('./covers');
const unzip = require('./unzip');
const core = require('./core');

const STRANGERS = 100;              // requests without the token before the page is closed
const HEAD = 40960;                 // this much of a file is looked at before it is believed
const UPLOAD_IDLE_MS = 15 * 60000;  // a connection that sends a game may be silent this long (a zip being unpacked)
// what the page says of this app, and where its games' box art is looked up
const WORDS = { APP: 'PlayStation 2', NAME: 'PS2', ACCENT: '#2a5bd7', ART: 'Sony_-_PlayStation_2', SIDE: String(covers.SIDE), DISCS: '1' };
const ART_HOST = 'https://raw.githubusercontent.com';

const HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%APP% games for the car</title>
<style>
  body { font: 17px/1.4 -apple-system, system-ui, sans-serif; margin: 0; padding: 20px; background: #111418; color: #e8eaed; }
  h1 { font-size: 24px; margin: 0 0 6px; color: #fff; }
  h2 { font-size: 16px; margin: 26px 0 4px; color: #aab1ba; }
  p { margin: 6px 0 16px; color: #aab1ba; }
  .pick { display: block; background: %ACCENT%; color: #fff; text-align: center; padding: 15px; border-radius: 12px; font-weight: 600; }
  input[type=file] { display: none; }
  .auto { display: flex; align-items: center; gap: 14px; margin: 16px 0 0; border: 1px solid #2a3038; border-radius: 12px; padding: 12px 14px; }
  .auto span { flex: 1; } .auto b { display: block; color: #fff; font-size: 16px; } .auto small { color: #aab1ba; font-size: 13px; line-height: 1.35; display: block; }
  .auto input { width: 26px; height: 26px; accent-color: %ACCENT%; }
  ul { list-style: none; margin: 12px 0 0; padding: 0; }
  li { padding: 10px 0; border-bottom: 1px solid #2a3038; word-break: break-word; }
  #room { margin-top: 14px; }
  li.ok { color: #7ddc8a; } li.bad { color: #ff8f8f; }
  .top { display: flex; align-items: center; gap: 14px; }
  .art { width: 64px; height: 64px; flex: none; background: #1a1e24; object-fit: contain; display: flex; align-items: center; justify-content: center; color: #8c939c; font-size: 26px; font-weight: 700; }
  .what { flex: 1; min-width: 0; } .what b { display: block; color: #fff; font-size: 16px; } .what small { color: #aab1ba; font-size: 14px; }
  .acts { display: flex; gap: 10px; margin-top: 10px; }
  .acts button, .acts label { font: inherit; font-size: 15px; font-weight: 600; flex: 1; min-height: 44px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; text-align: center; background: none; color: #e8eaed; border: 1px solid #4a525c; border-radius: 10px; padding: 4px 10px; }
  .acts button.del { flex: none; color: #ff8f8f; border-color: #7a3a44; padding: 4px 16px; }
  .acts a { font: inherit; font-size: 15px; font-weight: 600; flex: 1; min-height: 44px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; text-align: center; background: none; color: #e8eaed; border: 1px solid #3a4250; border-radius: 10px; padding: 4px 8px; text-decoration: none; }
  select { font: inherit; font-size: 15px; flex: 1; min-height: 44px; min-width: 0; background: #1a1e24; color: #e8eaed; border: 1px solid #3a4250; border-radius: 10px; padding: 4px 8px; }
  #note { font-size: 13px; color: #8c939c; margin-top: 18px; }
</style>
</head>
<body>
<h1>%APP% games for the car</h1>
<p>A %APP% game is big, a few gigabytes mostly, and the car keeps only a little room for games (how much is told below). <b>A USB stick is the better way:</b> a folder "ps2" on it, the games in that. Format the stick as exFAT: FAT32 cannot hold a file over 4 GB.</p>
<p>For a small game, pick its files on this phone: one .iso, .chd, .cso or .zip, or a .cue together with all its .bin files. A zip is unpacked in the car. Keep this page open until it says the game is in the car.</p>
<label class="pick">Choose a game's files<input id="files" type="file" multiple></label>
<label class="auto"><span><b>Find covers by name</b><small>Box art is looked up on this phone's connection and sent after the game. The car needs no internet.</small></span><input id="auto" type="checkbox" checked></label>
<ul id="sent"></ul>
<h2 id="count">In the car</h2>
<ul id="games"></ul>
<p id="room"></p>
<h2>The BIOS</h2>
<p id="bios"></p>
<h2>Memory cards</h2>
<p>One card a game, 8 MB, as PCSX2 reads it (.ps2). Take one out to keep it, or put one in from this phone.</p>
<ul id="cards"></ul>
<div class="acts"><select id="cardgame"></select><label>Put a card in<input id="cardfile" type="file"></label></div>
<p id="cardsaid"></p>
<p id="note">This page works while "Add games" is open on the car's screen. A USB stick with a folder "ps2" works too, without this page.</p>
<script>
(function () {
  var base = location.pathname.replace(/\/+$/, '') + '/';
  var ART = '%ARTHOST%/libretro-thumbnails/%ART%/master/Named_Boxarts/', SIDE = %SIDE%, DISCS = %DISCS%;
  var byId = function (id) { return document.getElementById(id); };
  var sent = byId('sent'), list = byId('games'), note = byId('note'), auto = byId('auto'), count = byId('count'), room = byId('room');
  var said = {};                      // what was last said of a game's cover, by the game's name
  var free = -1;                      // the room left for games in the car, in bytes; -1 while it is not known
  var biosP = byId('bios'), cards = byId('cards'), cardGame = byId('cardgame'), cardSaid = byId('cardsaid');
  function time(s) { return s < 90 ? 'about a minute' : s < 5400 ? 'about ' + Math.round(s / 60) + ' minutes' : 'about ' + (s / 3600).toFixed(1) + ' hours'; }
  try { auto.checked = localStorage.getItem('covers') !== 'off'; } catch (e) { /* not kept */ }
  auto.onchange = function () { try { localStorage.setItem('covers', auto.checked ? 'on' : 'off'); } catch (e) { /* not kept */ } };
  function size(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB'; }
  function make(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function item(parent, text, cls) { var li = make('li', text, cls); parent.appendChild(li); return li; }
  function answer(x) { try { return JSON.parse(x.responseText) || {}; } catch (e) { return {}; } }
  function gone() { note.textContent = 'The page is closed. Open "Add games" in the %NAME% app again and scan the new code.'; }
  // done(the request, or null when nothing answered); sending(part done, 0 to 1) while the body goes out
  function ask(method, url, body, done, type, sending) {
    var x = new XMLHttpRequest();
    x.open(method, url);
    if (type) x.responseType = type;
    if (sending) x.upload.onprogress = function (e) { if (e.lengthComputable) sending(e.loaded / e.total); };
    x.onload = function () { done(x); };
    x.onerror = function () { done(null); };
    x.send(body || null);
  }

  /* ---------- covers ---------- */
  // the names a game's box art may have in the collection: its own, and its title with one of the usual regions
  // (a game that comes on discs is named as it is, without a file's ending, and is there under its first disc's name)
  function artNames(file) {
    var name = DISCS ? file : file.replace(/\.[A-Za-z0-9]+$/, ''), safe = function (s) { return s.replace(/[&*\/:\x60<>?\\|"]/g, '_'); };
    var bare = name.replace(/\s*[(\[][^)\]]*[)\]]/g, '').replace(/\s+/g, ' ').trim(), out = [];
    var add = function (n) { n = safe(n); if (n && out.indexOf(n) < 0) out.push(n); };
    var regions = ['(USA)', '(World)', '(Europe)', '(Japan)', '(USA, Europe)'];
    add(name);
    if (DISCS && !/\(Disc \d+\)/i.test(name)) add(name + ' (Disc 1)');
    if (bare) regions.forEach(function (r) { add(bare + ' ' + r); });
    if (bare && DISCS) regions.slice(0, 3).forEach(function (r) { add(bare + ' ' + r + ' (Disc 1)'); });
    return out;
  }
  // done(the picture, or null; true when the collection could not be reached at all)
  function findArt(file, done) {
    var names = artNames(file), i = 0;
    (function next() {
      if (i >= names.length) return done(null, false);
      ask('GET', ART + encodeURIComponent(names[i++]) + '.png', null, function (x) {
        if (!x) return done(null, true);
        if (x.status === 200 && x.response && x.response.size) return done(x.response, false);
        next();
      }, 'blob');
    })();
  }
  // a picture as a cover: as big as fits SIDE each way, its colours a little coarser (it packs smaller), a PNG
  function toCover(blob, done) {
    var url = URL.createObjectURL(blob), img = new Image();
    img.onerror = function () { URL.revokeObjectURL(url); done(null); };
    img.onload = function () {
      var w = img.naturalWidth, h = img.naturalHeight, src = img;
      URL.revokeObjectURL(url);
      if (!w || !h) return done(null);
      var k = Math.min(1, SIDE / w, SIDE / h), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
      // by halves first: made much smaller in one step a picture comes out rough
      while (w / 2 >= cw * 1.5 && h / 2 >= ch * 1.5) {
        var half = document.createElement('canvas');
        half.width = w = Math.round(w / 2); half.height = h = Math.round(h / 2);
        half.getContext('2d').drawImage(src, 0, 0, w, h);
        src = half;
      }
      var c = document.createElement('canvas'), g = c.getContext('2d');
      c.width = cw; c.height = ch;
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, cw, ch);
      try {
        var d = g.getImageData(0, 0, cw, ch), p = d.data;
        for (var i = 0; i < p.length; i += 4) { p[i] = (p[i] & 248) | (p[i] >> 5); p[i + 1] = (p[i + 1] & 248) | (p[i + 1] >> 5); p[i + 2] = (p[i + 2] & 248) | (p[i + 2] >> 5); }
        g.putImageData(d, 0, 0);
      } catch (e) { /* as it is */ }
      if (!c.toBlob) return done(null);
      c.toBlob(function (b) { done(b); }, 'image/png');
    };
    img.src = url;
  }
  // a picture for a game, to the car: done(true), or done(false, why)
  function sendCover(game, picture, done) {
    toCover(picture, function (png) {
      if (!png) return done(false, 'not a picture this phone can read');
      ask('POST', base + 'covers?name=' + encodeURIComponent(game), png, function (x) {
        if (!x) { gone(); return done(false, 'the car did not answer'); }
        var a = answer(x);
        done(!!a.ok, a.error || 'not taken');
      });
    });
  }
  // a game's cover looked up by its name and sent; what came of it is said beside the game
  function lookUp(game, done) {
    said[game] = 'looking for its cover...';
    findArt(game, function (picture, offline) {
      if (!picture) {
        said[game] = offline ? 'no cover: this phone has no way to the internet now' : 'no cover found by its name';
        if (!offline) ask('POST', base + 'covers?name=' + encodeURIComponent(game) + '&found=0', null, function () {});
        return done();
      }
      sendCover(game, picture, function (ok, why) { said[game] = ok ? 'cover found by its name' : 'cover: ' + why; done(); });
    });
  }
  // one after the other, as long as the switch is on; each(n) before the n-th
  function lookUpAll(names, i, done, each) {
    if (i >= names.length || !auto.checked) return done();
    if (each) each(i);
    lookUp(names[i], function () { refresh(); lookUpAll(names, i + 1, done, each); });
  }

  /* ---------- the games in the car ---------- */
  function row(g) {
    var li = make('li'), top = make('div', null, 'top'), what = make('div', null, 'what'), acts = make('div', null, 'acts'), art;
    if (g.cover) { art = make('img', null, 'art'); art.alt = ''; art.src = base + 'covers?name=' + encodeURIComponent(g.name) + '&at=' + Date.now(); }
    else art = make('div', g.name.charAt(0).toUpperCase(), 'art');
    what.appendChild(make('b', g.name));
    what.appendChild(make('small', size(g.size) + ' · ' + (said[g.name] || (g.cover ? 'has a cover' : 'no cover yet'))));
    top.appendChild(art); top.appendChild(what);
    if (!g.cover) {
      var find = make('button', 'Find cover');
      find.onclick = function () { find.disabled = true; find.textContent = 'Looking...'; lookUp(g.name, refresh); };
      acts.appendChild(find);
    }
    var pick = make('label', g.cover ? 'Change cover' : 'Pick a picture'), file = make('input');
    file.type = 'file'; file.accept = 'image/*';
    file.onchange = function () {
      var f = file.files && file.files[0];
      if (!f) return;
      said[g.name] = 'sending your picture...';
      sendCover(g.name, f, function (ok, why) { said[g.name] = ok ? 'your own picture' : 'cover: ' + why; refresh(); });
    };
    pick.appendChild(file);
    acts.appendChild(pick);
    if (g.cover) {
      var none = make('button', 'No cover');
      none.onclick = function () { ask('DELETE', base + 'covers?name=' + encodeURIComponent(g.name), null, function (x) { if (!x) return gone(); said[g.name] = 'no cover'; refresh(); }); };
      acts.appendChild(none);
    }
    var del = make('button', 'Remove', 'del');
    del.onclick = function () {
      if (!confirm('Remove ' + g.name + ' from the car? Its memory card stays.')) return;
      ask('DELETE', base + 'games?name=' + encodeURIComponent(g.name), null, function (x) { if (!x) return gone(); delete said[g.name]; refresh(); });
    };
    acts.appendChild(del);
    li.appendChild(top); li.appendChild(acts);
    return li;
  }
  function refresh() {
    ask('GET', base + 'games', null, function (x) {
      if (!x) return gone();
      var a = answer(x), all = a.games || [];
      if (x.status !== 200 && !a.error) return gone();
      list.textContent = '';
      if (a.error) return item(list, a.error, 'bad');
      count.textContent = 'In the car' + (all.length ? ' · ' + all.length + (all.length === 1 ? ' game' : ' games') : '');
      all.forEach(function (g) { list.appendChild(row(g)); });
      if (!all.length) item(list, 'None of your own yet.');
      free = a.free >= 0 ? Math.max(0, a.free) : -1;
      room.textContent = free >= 0 ? size(free) + ' of room left for games in the car. A bigger game plays from a USB stick.' : '';
      biosP.textContent = (a.bios || []).length ? 'The car has it: ' + a.bios.map(function (f) { return f.name; }).join(', ') + '. Another one sent takes its place.'
        : 'None in the car yet, and no game starts without one. It is your own console\'s: one file of 4 MB (such as scph39001.bin). Pick it above like a game, or put it in a folder "ps2/bios" on the USB stick.';
      cards.textContent = '';
      (a.cards || []).forEach(function (c) { cards.appendChild(cardRow(c)); });
      if (!(a.cards || []).length) item(cards, 'No game has saved on one yet.');
      var was = cardGame.value;
      cardGame.textContent = '';
      (a.names || []).forEach(function (n) { var o = make('option', n); o.value = n; cardGame.appendChild(o); });
      if (was) cardGame.value = was;
    });
  }
  /* ---------- memory cards ---------- */
  function cardRow(c) {
    var li = make('li'), what = make('div', null, 'what'), acts = make('div', null, 'acts'), get = make('a', 'Take it out to this phone'), del = make('button', 'Delete', 'del');
    what.appendChild(make('b', c.name));
    what.appendChild(make('small', 'memory card · ' + size(c.size) + ' in the car'));
    get.href = base + 'cards?name=' + encodeURIComponent(c.name); get.download = c.name + '.ps2';
    del.onclick = function () {
      if (!confirm('Delete the memory card of ' + c.name + '? What the game saved is gone then.')) return;
      ask('DELETE', base + 'cards?name=' + encodeURIComponent(c.name), null, function (x) { if (!x) return gone(); refresh(); });
    };
    acts.appendChild(get); acts.appendChild(del);
    li.appendChild(what); li.appendChild(acts);
    return li;
  }
  byId('cardfile').onchange = function () {
    var f = this.files && this.files[0], game = cardGame.value;
    this.value = '';
    if (!f) return;
    if (!game) { cardSaid.textContent = 'There is no game to give the card to yet.'; return; }
    if (!confirm('Give ' + game + ' the memory card ' + f.name + '? The card it has in the car is replaced.')) return;
    cardSaid.textContent = 'Sending ' + f.name + ' ...';
    ask('POST', base + 'cards?name=' + encodeURIComponent(game), f, function (x) {
      if (!x) { cardSaid.textContent = 'The car did not answer.'; return gone(); }
      var a = answer(x);
      cardSaid.textContent = a.ok ? f.name + ' is the memory card of ' + game + ' now.' : f.name + ': ' + (a.error || 'not taken');
      refresh();
    });
  };

  // the files one after the other; then, for each game that came of them, its cover (the switch above)
  function send(files, i, names) {
    if (i >= files.length) {
      refresh();
      if (!names.length || !auto.checked) return;
      var li = item(sent, '');
      return lookUpAll(names, 0, function () { li.parentNode.removeChild(li); }, function (n) { li.textContent = 'Looking for ' + (names.length > 1 ? 'cover ' + (n + 1) + ' of ' + names.length : 'the cover of ' + names[0]) + '...'; });
    }
    var f = files[i].file, li = item(sent, f.name + ' ...'), began = Date.now();
    // what cannot fit is not begun: said at once, with the way that works (a zip lies beside what comes out of it for a while)
    if (free >= 0 && f.size > 4194304 && (/\.zip$/i.test(f.name) ? 2 : 1) * f.size > free) {
      li.className = 'bad';
      li.textContent = f.name + ' is ' + size(f.size) + ': more than the ' + size(free) + ' of room the car has for games. Put it on a USB stick, in a folder "ps2".';
      return send(files, i + 1, names);
    }
    ask('POST', base + 'games?name=' + encodeURIComponent(f.name) + '&game=' + encodeURIComponent(files[i].game), f, function (x) {
      if (!x) { li.className = 'bad'; li.textContent = f.name + ': the car did not answer'; return gone(); }
      var a = answer(x);
      li.className = a.ok ? 'ok' : 'bad';
      li.textContent = a.ok ? (a.bios ? f.name + ' is the car\'s PlayStation 2 BIOS now' : f.name + ' is in the car, in ' + a.name + (a.files > 1 ? ' (' + a.files + ' files)' : '')) : f.name + ': ' + (a.error || 'not taken');
      if (a.ok && !a.bios && a.name && names.indexOf(a.name) < 0) names.push(a.name);
      send(files, i + 1, names);
    }, null, function (part) {
      // (how long it will take is a guess from how it has gone so far, once there is something to go by)
      var gone = (Date.now() - began) / 1000, left = part > 0.02 && gone > 3 ? gone * (1 - part) / part : -1;
      li.textContent = f.name + ' ... ' + (part >= 1 ? 'the car is putting it away' : Math.round(100 * part) + ' % of ' + size(f.size) + (left >= 0 ? ' · ' + time(left) + ' to go' : ''));
    });
  }
  byId('files').onchange = function () {
    var picked = Array.prototype.slice.call(this.files || []);
    this.value = '';
    // files picked together with one sheet (.cue and the like) are one game, named after the sheet; the sheet goes first
    var sheet = /\.(cue|m3u|ccd|mds|toc)$/i, sheets = picked.filter(function (f) { return sheet.test(f.name); });
    var game = sheets.length === 1 ? sheets[0].name.replace(/\.[^.]+$/, '') : null;
    picked.sort(function (a, b) { return (sheet.test(b.name) ? 1 : 0) - (sheet.test(a.name) ? 1 : 0); });
    send(picked.map(function (f) { return { file: f, game: game || f.name.replace(/\.[^.]+$/, '') }; }), 0, []);
  };
  refresh();
})();
</script>
</body>
</html>
`.replace(/%ARTHOST%/g, ART_HOST).replace(/%([A-Z]+)%/g, (m, k) => (WORDS[k] != null ? WORDS[k] : m));

const CLOSED = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PS2</title></head>' +
    '<body style="font: 17px sans-serif; padding: 20px">Nothing here. Open "Add games" in the PS2 app on the car\'s screen and scan the code it shows.</body></html>\n';

// (the page may ask the car, and the one place its games' box art is looked up; a picture it shows is the car's, or one the phone holds)
const HEADERS = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' " + ART_HOST + "; img-src 'self' blob:; base-uri 'none'; form-action 'none'",
};

/** opts: { token, port, dir: the library, media: where USB sticks are, tell(message), free(dir): the room in the library as core.room() says it, { free, left }, or its free bytes alone } -> { handle(req, res), listen(addresses), close() } */
function createPage(opts) {
    const tell = opts.tell || (() => {});
    const token = Buffer.from(String(opts.token));
    const lib = opts.dir, freeOf = opts.free || core.room;
    const servers = new Map();          // address -> http.Server
    let strangers = 0, serial = 0;
    const first1 = (v) => (Array.isArray(v) ? v[0] : v);

    const send = (res, code, type, body) => {
        if (res.headersSent) return;
        const data = Buffer.from(body);
        res.writeHead(code, Object.assign({ 'Content-Type': type, 'Content-Length': data.length }, HEADERS));
        res.end(data);
    };
    const json = (res, code, o) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(o) + '\n');

    /** what follows /<token> in the path, or null without the token */
    function inside(pathname) {
        const given = Buffer.from(pathname.slice(1, 1 + token.length));
        if (pathname[0] !== '/' || given.length !== token.length || !crypto.timingSafeEqual(given, token)) return null;
        const rest = pathname.slice(1 + token.length);
        return rest === '' || rest[0] === '/' ? rest : null;
    }

    /** why a file could not be saved, and the answer's number: a disk that takes no more is said plainly, not by its error's name */
    const notSaved = (e) => (games.isFull(e) ? games.fullWhy(e) : 'the car could not save it (' + ((e && e.code) || 'error') + ')');
    const codeOf = (e) => (games.isFull(e) ? 507 : 500);

    /** the room there is for `bytes` more: null, or why not */
    function noRoom(bytes) {
        const room = games.roomFor(freeOf(lib));
        if (room < 0) return null;                               // cannot be told here: the disk says so itself when it takes no more
        return room >= bytes ? null : 'no room in the car: ' + Math.floor(room / 1048576) + ' MB left for games';
    }

    let lastTold = 0;
    const receiving = (name, got, size, force) => {
        const now = Date.now();
        if (!force && now - lastTold < 1000) return;
        lastTold = now;
        tell({ event: 'receiving', name, got, size });
    };

    /** the file `tmp` becomes the file `name` of the folder `dir`; one file a name, whatever its letters' case */
    function settle(tmp, dir, name) {
        let replaced = false;
        games.filesIn(dir).filter((f) => f.name.toLowerCase() === name.toLowerCase()).forEach((f) => { replaced = true; try { fs.unlinkSync(path.join(dir, f.name)); } catch (e) { /* gone */ } });
        fs.renameSync(tmp, path.join(dir, name));
        return replaced;
    }

    /** a BIOS is about to be put in place: the one before it goes (the console's own settings beside it stay) */
    function oneBios(name) {
        games.biosList(lib).filter((f) => f.name.toLowerCase() !== name.toLowerCase()).forEach((f) => { try { fs.unlinkSync(path.join(games.biosDir(lib), f.name)); } catch (e) { /* gone */ } });
    }

    /** a zip that has arrived: its files into the game's folder. A Promise of { name, size, files, bios }. */
    function unpack(zipFile, gameName, label) {
        let list = unzip.entries(zipFile).filter((e) => !e.dir);
        const named = list.map((e) => ({ e, name: games.safeFile(e.name) })).filter((x) => x.name);
        if (!named.length) return Promise.reject(games.refused('no PlayStation 2 game in the zip'));
        if (named.length > games.IN_GAME) return Promise.reject(games.refused('more than ' + games.IN_GAME + ' files in the zip'));
        const sheet = named.some((x) => /\.(cue|ccd|mds|toc)$/i.test(x.name));
        const bios = named.filter((x) => !sheet && games.isBios(x.name, x.e.size));
        const mine = named.filter((x) => bios.indexOf(x) < 0);
        const size = named.reduce((n, x) => n + x.e.size, 0);
        const why = noRoom(size);
        if (why) return Promise.reject(games.refused(why));
        const l = games.prepare(lib);
        const dir = path.join(l.games, gameName);
        if (mine.length) games.mkdirs(dir);
        let done = 0, replaced = false;
        const made = [];                                 // what this zip has put in place so far: taken out again if the rest fails
        const one = (x) => {
            const into = bios.indexOf(x) >= 0 ? l.bios : dir, tmp = path.join(into, '.' + (++serial) + '.' + process.pid + '.part');
            return unzip.extract(zipFile, x.e, tmp, (n) => receiving(label, done + n, size)).then((n) => {
                // (what is in a zip is looked at as what the phone sends is: the first bytes say what it is)
                const fd = fs.openSync(tmp, 'r'), head = Buffer.alloc(Math.min(HEAD, n));
                fs.readSync(fd, head, 0, head.length, 0);
                fs.closeSync(fd);
                const no = into === l.bios ? (games.biosFile(tmp, n) ? null : 'four megabytes, but not a PlayStation 2 BIOS') : games.refuse(x.name, head, sheet);
                if (no) { fs.unlinkSync(tmp); throw games.refused(x.name + ': ' + no); }
                // (a BIOS under a name in small letters, as one that is sent by itself)
                const as = into === l.bios ? x.name.toLowerCase() : x.name;
                if (into === l.bios) oneBios(as);
                if (settle(tmp, into, as)) replaced = true;
                made.push(path.join(into, as));
                done += n;
            });
        };
        return named.reduce((p, x) => p.then(() => one(x)), Promise.resolve()).then(() => ({ name: gameName, size, files: mine.length, replaced, bios: bios.length > 0 && !mine.length }))
            .catch((e) => { made.forEach((f) => { try { fs.unlinkSync(f); } catch (e2) { /* gone */ } }); games.sweep(lib); throw e; });
    }

    function receive(req, res, rawName, rawGame) {
        const zip = games.IS_ZIP.test(String(rawName || '')), label = games.shown(rawName);
        const name = zip ? null : games.safeFile(rawName), gameName = games.safeGame(rawGame || rawName);
        const total = Number(req.headers['content-length']);
        const say = (code, why) => { tell({ event: 'refused', name: label, why }); json(res, code, { ok: false, error: why }); };
        // A file refused before any of it was read is still on its way. Answered at once, the connection closes under
        // what the phone is sending, and the phone may see a broken connection and never the reason. So a little one
        // is read to its end and thrown away first; a big one is answered and cut off, as it always was.
        let began = false;
        const no = (code, why) => {
            const left = Number(req.headers['content-length']);
            if (began || !(left > 0) || req.complete) return say(code, why);
            began = true;
            if (left > 16 * 1024 * 1024) { say(code, why); setTimeout(() => req.destroy(), 300); return; }
            let told = false;
            const end = () => { if (told) return; told = true; clearTimeout(timer); say(code, why); };
            const timer = setTimeout(end, 5000);
            req.on('end', end);
            req.on('error', end);
            req.on('close', end);
            req.resume();
        };
        if (!zip && !name) return no(400, 'not a file of a PlayStation 2 game (.iso, .chd, .cso, .zip, or a .cue with its .bin files)');
        if (!gameName) return no(400, 'a name with no letters in it');
        if (!(total > 0)) return no(411, 'the phone did not say how big the file is');
        if (total > games.MAX_FILE) return no(413, 'bigger than ' + Math.floor(games.MAX_FILE / 1073741824) + ' GB');
        const room = noRoom(zip ? total * 2 : total);            // (a zip lies beside what comes out of it for a while)
        if (room) return no(507, room);
        let l;
        try {
            l = games.prepare(lib);
            if (games.carGames(lib).length >= games.MAX_GAMES) return no(507, 'there are ' + games.MAX_GAMES + ' games already');
        } catch (e) { return no(500, 'the car cannot use its games folder (' + (e.code || 'error') + ')'); }
        began = true;                                           // (from here the file is read as it comes: fail() below sees to what is left of it)
        const bios = !zip && games.isBios(name, total);
        const dir = zip ? l.root : bios ? l.bios : path.join(l.games, gameName);
        const tmp = path.join(dir, '.' + (++serial) + '.' + process.pid + '.part');
        let out = null, got = 0, over = false, heads = [], headLen = 0, checked = zip || bios;
        const drop = () => { try { fs.unlinkSync(tmp); } catch (e) { /* never made */ } if (!zip && !bios) { try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch (e) { /* in use */ } } };
        const fail = (code, why) => {
            if (over) return;
            over = true;
            // (the half file goes once it is closed - on some systems it cannot be deleted before - and the phone is answered then)
            let told = false;
            const end = () => { if (told) return; told = true; drop(); no(code, why); };
            if (out) { out.once('close', end); out.destroy(); setTimeout(end, 2000); } else end();
            // what is still on its way is read and thrown away when it is little, so the phone gets to read the answer
            if (total - got > 16 * 1024 * 1024) setTimeout(() => req.destroy(), 300); else req.resume();
        };
        try {
            if (!zip && !bios) games.mkdirs(dir);
            out = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o644 });
        } catch (e) { return no(codeOf(e), notSaved(e)); }
        if (req.socket) req.socket.setTimeout(UPLOAD_IDLE_MS);
        const check = () => {
            if (checked) return true;
            checked = true;
            const sheet = games.filesIn(dir).some((f) => /\.(cue|ccd|mds|toc)$/i.test(f.name));
            const why = games.refuse(name, Buffer.concat(heads, headLen), sheet);
            heads = [];
            if (why) { fail(400, why); return false; }
            return true;
        };
        out.on('error', (e) => fail(codeOf(e), notSaved(e)));
        req.on('data', (d) => {
            if (over) return;
            got += d.length;
            if (got > total) return fail(400, 'more arrived than was announced');
            if (!checked) { heads.push(d); headLen += d.length; if (headLen >= HEAD && !check()) return; }
            if (!out.write(d)) { req.pause(); out.once('drain', () => req.resume()); }
            receiving(label, got, total);
        });
        req.on('error', () => fail(400, 'the phone stopped sending'));
        req.on('aborted', () => fail(400, 'the phone stopped sending'));
        req.on('end', () => {
            if (over) return;
            if (got !== total) return fail(400, 'the phone stopped sending');
            if (!check()) return;
            over = true;
            out.end(() => {
                try { const fd = fs.openSync(tmp, 'r+'); fs.fsyncSync(fd); fs.closeSync(fd); } catch (e) { /* the rename below says so */ }
                if (!zip) {
                    try {
                        if (bios && !games.biosFile(tmp, total)) { drop(); return no(400, 'four megabytes, but not a PlayStation 2 BIOS'); }
                        if (bios) oneBios(name.toLowerCase());
                        const replaced = settle(tmp, dir, bios ? name.toLowerCase() : name);
                        const g = bios ? { name, size: total, files: 1, replaced, bios: true } : { name: gameName, size: total, files: games.filesIn(dir).length, replaced, bios: false };
                        tell(Object.assign({ event: 'saved' }, g));
                        return json(res, 200, Object.assign({ ok: true }, g));
                    } catch (e) { drop(); return no(codeOf(e), notSaved(e)); }
                }
                receiving(label, 0, total, true);
                let p;
                try { p = unpack(tmp, gameName, label); } catch (e) { p = Promise.reject(e); }
                p.then((g) => {
                    try { fs.unlinkSync(tmp); } catch (e) { /* gone */ }
                    tell(Object.assign({ event: 'saved' }, g));
                    json(res, 200, Object.assign({ ok: true }, g));
                }).catch((e) => {
                    try { fs.unlinkSync(tmp); } catch (e2) { /* gone */ }
                    const said = e && (e.refused || e.zip);
                    if (!said) console.error('ps2 loader page: unpacking ' + label + ': ' + (e && e.message));
                    no(said ? 400 : codeOf(e), said ? e.message : games.isFull(e) ? games.fullWhy(e) : 'the zip could not be unpacked');
                });
            });
        });
    }

    /** a game's cover: shown, taken, told to be none, or taken out again */
    function cover(req, res, rawGame, query) {
        const game = games.clean(rawGame, 80);
        if (!game) return json(res, 400, { ok: false, error: 'not a game\'s name' });
        if (req.method === 'GET') {
            const b = covers.read(lib, game);
            if (!b) return send(res, 404, 'text/plain; charset=utf-8', 'no cover\n');
            res.writeHead(200, Object.assign({ 'Content-Type': 'image/png', 'Content-Length': b.length }, HEADERS));
            return res.end(b);
        }
        if (req.method === 'POST' && first1(query.found) === '0') { tell({ event: 'cover', name: game, found: false }); return json(res, 200, { ok: true }); }
        if (req.method === 'POST') {
            const max = covers.MAX_COVER, big = () => json(res, 413, { ok: false, error: 'bigger than ' + (max >> 10) + ' KB' });
            if (Number(req.headers['content-length']) > max) return big();
            const parts = [];
            let size = 0, over = false;
            req.on('data', (d) => {
                if (over) return;
                size += d.length;
                if (size > max) { over = true; parts.length = 0; big(); req.destroy(); return; }
                parts.push(d);
            });
            req.on('error', () => { over = true; });
            req.on('end', () => {
                if (over) return;
                try {
                    const saved = covers.save(lib, game, Buffer.concat(parts, size));
                    tell({ event: 'cover', name: saved.name, found: true });
                    json(res, 200, Object.assign({ ok: true }, saved));
                } catch (e) {
                    if (!e.refused) console.error('ps2 loader page: saving the cover of ' + game + ': ' + e.message);
                    json(res, e.refused ? 400 : codeOf(e), { ok: false, error: e.refused ? e.message : notSaved(e) });
                }
            });
            return null;
        }
        if (req.method === 'DELETE') { const removed = covers.remove(lib, game); return json(res, removed ? 200 : 404, { ok: removed }); }
        res.writeHead(405, Object.assign({ Allow: 'GET, POST, DELETE', 'Content-Length': 0 }, HEADERS));
        return res.end();
    }

    /** a game's memory card: out to the phone as PCSX2 reads it, in from the phone, or deleted */
    function card(req, res, rawGame) {
        const game = games.clean(rawGame, 80);
        if (!game) return json(res, 400, { ok: false, error: 'not a game\'s name' });
        const file = games.cardFile(lib, game);
        if (req.method === 'GET') {
            let b = null;
            try { b = zlib.gunzipSync(fs.readFileSync(file)); } catch (e) { return send(res, 404, 'text/plain; charset=utf-8', 'no memory card\n'); }
            res.writeHead(200, Object.assign({ 'Content-Type': 'application/octet-stream', 'Content-Length': b.length,
                'Content-Disposition': 'attachment; filename="' + game.replace(/[^A-Za-z0-9 ._()-]/g, '_') + '.ps2"' }, HEADERS));
            return res.end(b);
        }
        if (req.method === 'DELETE') {
            let removed = true;
            try { fs.unlinkSync(file); } catch (e) { removed = false; }
            if (removed) tell({ event: 'card', name: game, removed: true });
            return json(res, removed ? 200 : 404, { ok: removed });
        }
        if (req.method === 'POST') {
            const total = Number(req.headers['content-length']), no = (code, why) => json(res, code, { ok: false, error: why });
            if (games.CARD_SIZES.indexOf(total) < 0) { req.resume(); return no(400, 'not a memory card as PCSX2 keeps one (a .ps2 file of 8, 16, 32 or 64 MB)'); }
            const parts = [];
            let size = 0, over = false;
            req.on('data', (d) => { if (over) return; size += d.length; if (size > total) { over = true; parts.length = 0; no(400, 'more arrived than was announced'); req.destroy(); return; } parts.push(d); });
            req.on('error', () => { over = true; });
            req.on('end', () => {
                if (over) return;
                const b = Buffer.concat(parts, size);
                if (size !== total) return no(400, 'the phone stopped sending');
                if (!games.isCard(b, size)) return no(400, 'not a memory card a game has saved on');
                try {
                    const packed = zlib.gzipSync(b, { level: 1 }), why = noRoom(packed.length);
                    if (why) return no(507, why);
                    games.prepare(lib);
                    fs.writeFileSync(file + '.part', packed, { mode: 0o600 });
                    fs.renameSync(file + '.part', file);
                    tell({ event: 'card', name: game });
                    return json(res, 200, { ok: true, name: game, size: packed.length });
                } catch (e) { try { fs.unlinkSync(file + '.part'); } catch (e2) { /* none */ } return no(codeOf(e), notSaved(e)); }
            });
            return null;
        }
        res.writeHead(405, Object.assign({ Allow: 'GET, POST, DELETE', 'Content-Length': 0 }, HEADERS));
        return res.end();
    }

    /** the names of all the games the loader lists (the car's and a stick's), and of those a card is kept for: whom a card can be given to */
    function names() {
        const out = [];
        const add = (n) => { if (n && out.indexOf(n) < 0) out.push(n); };
        try { games.list({ library: lib, media: opts.media, builtIn: null }).forEach((g) => add(games.saveName(g))); } catch (e) { /* the cards' names then */ }
        games.cardList(lib).forEach((c) => add(c.name));
        return out.sort(games.natural).slice(0, 400);
    }

    function handle(req, res) {
        const url = String(req.url || ''), q = url.indexOf('?');
        const rest = inside(q < 0 ? url : url.slice(0, q));
        if (rest === null) {
            if (++strangers === STRANGERS) tell({ event: 'strangers' });
            return send(res, 404, 'text/html; charset=utf-8', CLOSED);
        }
        const query = q < 0 ? {} : querystring.parse(url.slice(q + 1));
        const first = (v) => (Array.isArray(v) ? v[0] : v);
        if (rest === '' && req.method === 'GET') { res.writeHead(302, Object.assign({ Location: '/' + opts.token + '/', 'Content-Length': 0 }, HEADERS)); return res.end(); }
        if (rest === '/' && req.method === 'GET') return send(res, 200, 'text/html; charset=utf-8', HTML);
        if (rest === '/covers') return cover(req, res, first(query.name), query);
        if (rest === '/cards') return card(req, res, first(query.name));
        if (rest !== '/games') return send(res, 404, 'text/html; charset=utf-8', CLOSED);
        if (req.method === 'GET') {
            try { return json(res, 200, { games: covers.mark(games.carGames(lib), lib), bios: games.biosList(lib), cards: games.cardList(lib), names: names(), free: games.roomFor(freeOf(lib)) }); }
            catch (e) { return json(res, 500, { ok: false, error: 'The car cannot read its games folder (' + (e.code || 'error') + ')' }); }
        }
        if (req.method === 'POST') return receive(req, res, first(query.name), first(query.game));
        if (req.method === 'DELETE') {
            let removed = false;
            try { removed = games.removeGame(lib, first(query.name)); } catch (e) { return json(res, 500, { ok: false, error: 'the car could not remove it (' + (e.code || 'error') + ')' }); }
            if (removed) { covers.remove(lib, first(query.name)); tell({ event: 'removed', name: games.clean(first(query.name), 80) }); }
            return json(res, removed ? 200 : 404, { ok: removed });
        }
        res.writeHead(405, Object.assign({ Allow: 'GET, POST, DELETE', 'Content-Length': 0 }, HEADERS));
        res.end();
    }

    /** serves on these addresses, and on no others any more */
    function listen(addresses) {
        const want = (addresses || []).filter((a, i, all) => typeof a === 'string' && all.indexOf(a) === i);
        Array.from(servers.keys()).filter((a) => want.indexOf(a) < 0).forEach((a) => { servers.get(a).close(); servers.delete(a); });
        want.filter((a) => !servers.has(a)).forEach((a) => {
            const server = http.createServer(handle);
            server.maxConnections = 16;
            server.setTimeout(60000);
            server.on('error', (e) => {
                if (servers.get(a) === server) servers.delete(a);
                console.error('ps2 loader page: ' + a + ':' + opts.port + ': ' + e.message);
                tell({ event: 'listening', addresses: Array.from(servers.keys()).filter((x) => servers.get(x).listening), error: a + ': ' + (e.code || e.message) });
            });
            server.listen(opts.port, a, () => tell({ event: 'listening', addresses: Array.from(servers.keys()).filter((x) => servers.get(x).listening) }));
            servers.set(a, server);
        });
    }

    function close() { servers.forEach((s) => s.close()); servers.clear(); }

    covers.sweep(lib);
    try { games.sweep(lib); fs.readdirSync(lib).filter((f) => /\.part$/.test(f)).forEach((f) => fs.unlinkSync(path.join(lib, f))); } catch (e) { /* no library yet */ }
    return { handle, listen, close };
}

if (require.main === module) {
    let config = null;
    try { config = JSON.parse(process.argv[2]); } catch (e) { /* below */ }
    if (!config || !/^[0-9a-f]{16,64}$/.test(config.token || '') || !(config.port > 0) || typeof config.dir !== 'string') {
        console.error('ps2 loader page: started without its token, port and folder');
        process.exit(2);
    }
    const tell = (m) => { if (process.connected) process.send(m); };
    const page = createPage({ token: config.token, port: config.port, dir: config.dir, media: config.media, tell });
    try { games.prepare(config.dir); fs.accessSync(path.join(config.dir, 'games'), fs.constants.W_OK | fs.constants.X_OK); }
    catch (e) { console.error('ps2 loader page: the library ' + config.dir + ': ' + (e.code || e.message)); tell({ event: 'folder', error: e.code || e.message }); }
    process.on('message', (m) => { if (m && m.op === 'listen') page.listen(m.addresses); });
    // the service is gone: so is the page
    process.on('disconnect', () => { page.close(); process.exit(0); });
    process.on('SIGTERM', () => { page.close(); process.exit(0); });
}

module.exports = { createPage, HTML, WORDS, ART_HOST };
