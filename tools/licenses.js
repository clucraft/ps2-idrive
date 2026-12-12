'use strict';
/**
 * The licence texts that go out with the app and with the loader, from the repository's own and the emulator's:
 *
 *   node tools/licenses.js          writes them
 *   node tools/licenses.js --check  says whether they are what it would write (the tests ask this)
 *
 * The kit packs two files of an app's folder that are not code: LICENSE and NOTICE, by those names. The MGU Store
 * installs the files loader/component.json lists. So each folder carries its own copies:
 *
 *   app/LICENSE, app/NOTICE          the repository's (MIT; NOTICE says what is whose)
 *   loader/LICENSE, loader/NOTICE    the same two
 *   loader/COPYING.GPL-3             the licence the emulator (ps2-core, ps2-core-gl) is passed on under: LRPS2's
 *                                    own file, read from the submodule vendor/lrps2
 *
 * Three more are in loader/ as they are, and are only looked at here: COPYING.GPL-2 and COPYING.LGPL-3 (licences
 * of parts of the emulator: NOTICE names them), LICENSE.AFL-2.0 (the PS2SDK and gsKit inside the test program) and
 * LICENSE.purego (the library inside ps2-sound).
 *
 * Without the submodule (a checkout that never built the emulator) loader/COPYING.GPL-3 is left as it is.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VENDOR = 'vendor/lrps2/';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const FROM_VENDOR = {
    'loader/COPYING.GPL-3': 'COPYING.GPLv3',
};
/** kept as they are: each must be there, and begin as the licence it is named for */
const KEPT = {
    'loader/COPYING.GPL-2': /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/,
    'loader/COPYING.LGPL-3': /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/,
    'loader/LICENSE.AFL-2.0': /Academic Free License/,
    'loader/LICENSE.purego': /Apache License\s+Version 2\.0/,
};

function texts() {
    const t = { 'app/LICENSE': read('LICENSE'), 'app/NOTICE': read('NOTICE'), 'loader/LICENSE': read('LICENSE'), 'loader/NOTICE': read('NOTICE') };
    if (fs.existsSync(path.join(ROOT, VENDOR, 'COPYING.GPLv3'))) Object.keys(FROM_VENDOR).forEach((f) => { t[f] = read(VENDOR + FROM_VENDOR[f]); });
    return t;
}

function main(check) {
    const t = texts();
    let differ = 0;
    Object.keys(t).forEach((f) => {
        const file = path.join(ROOT, f);
        const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
        if (have === t[f]) return;
        differ++;
        if (check) console.log('licenses: ' + f + ' is not what tools/licenses.js writes');
        else { fs.writeFileSync(file, t[f]); console.log('licenses: wrote ' + f); }
    });
    // (a loader without the emulator's licences is not to be passed on, whether or not the submodule is here)
    Object.keys(FROM_VENDOR).forEach((f) => { if (!fs.existsSync(path.join(ROOT, f))) { differ++; console.log('licenses: ' + f + ' is missing (git submodule update --init vendor/lrps2, then run this again)'); } });
    Object.keys(KEPT).forEach((f) => {
        const have = fs.existsSync(path.join(ROOT, f)) ? read(f).slice(0, 4000) : null;
        if (have === null || !KEPT[f].test(have)) { differ++; console.log('licenses: ' + f + (have === null ? ' is missing' : ' is not the licence it is named for')); }
    });
    return differ;
}

module.exports = { texts, FROM_VENDOR, KEPT };

if (require.main === module) {
    const check = process.argv.indexOf('--check') >= 0;
    const n = main(check);
    process.exit(n && check ? 1 : 0);
}
