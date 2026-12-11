'use strict';
/** build-padtest.js - padtest/padtest.c -> loader/games/Pad_Test.elf, the one game the project carries.
 *
 *   node tools/build-padtest.js          (npm run build:padtest)
 *   node tools/build-padtest.js --check  build it again and say whether loader/games/Pad_Test.elf is that file
 *   node tools/build-padtest.js --out DIR
 *
 * A PlayStation 2 program needs the console's own libraries around it, so this one is built with the PS2SDK, in
 * the ps2dev project's container (compiler, PS2SDK and gsKit in one image). The image is named by its digest, not
 * by a tag, so the same bytes come out next year. The source goes in on standard input and the program comes back
 * on standard output: nothing of this repository is mounted into the container and it writes nothing here.
 *
 * Needs Docker. On Windows it is asked for inside WSL ("wsl -e docker"); DOCKER="..." names another command.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'padtest', 'padtest.c');
const OUT = path.join(ROOT, 'loader', 'games', 'Pad_Test.elf');
/* ps2dev/ps2dev:latest for linux/amd64 as it was on 2026-12-11: GCC 15.2.0, gsKit 8ef73d0 */
const IMAGE = 'ps2dev/ps2dev@sha256:640d5e54037378735ba8831a6b3cda332c346df953f23928f44af4fac912a318';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/* What runs in the container. The flags are the PS2SDK's own for a program (samples/Makefile.eeglobal) without
 * its debugging information; -s leaves the symbols out. The last line of standard error is the program's
 * SHA-256 as the container saw it, so a byte lost on the way out would be noticed. */
const SCRIPT = [
    'set -e',
    'mkdir /tmp/padtest && cd /tmp/padtest',
    'cat > padtest.c',
    '$PS2SDK/bin/bin2c $PS2SDK/iop/irx/audsrv.irx audsrv_irx.c audsrv_irx',
    'CC="mips64r5900el-ps2-elf-gcc -D_EE -G0 -O2 -Wall -I$PS2SDK/ee/include -I$PS2SDK/common/include -I$GSKIT/include"',
    '$CC -Werror -c padtest.c -o padtest.o',
    '$CC -c audsrv_irx.c -o audsrv_irx.o',
    '$CC -T$PS2SDK/ee/startup/linkfile -s -o padtest.elf padtest.o audsrv_irx.o -L$PS2SDK/ee/lib -Wl,-zmax-page-size=128'
        + ' -L$GSKIT/lib -lgskit -ldmakit -lpad -laudsrv -lpatches',
    'sha256sum padtest.elf | cut -c1-64 >&2',
    'cat padtest.elf'
].join('\n');

function docker() {
    if (process.env.DOCKER) return process.env.DOCKER.split(' ');
    return process.platform === 'win32' ? ['wsl', '-e', 'docker'] : ['docker'];
}

function build() {
    const d = docker();
    const r = spawnSync(d[0], d.slice(1).concat(['run', '--rm', '-i', '--network', 'none', IMAGE, 'sh', '-c', SCRIPT]),
        { input: fs.readFileSync(SRC), maxBuffer: 64 << 20 });
    if (r.error) throw new Error('could not run ' + d.join(' ') + ': ' + r.error.message);
    const err = String(r.stderr || '').trim().split('\n');
    if (r.status !== 0) throw new Error('the build in the container failed (' + r.status + '):\n' + err.join('\n'));
    const elf = r.stdout;
    if (elf.length < 52 || elf.readUInt32BE(0) !== 0x7f454c46) throw new Error('what came back is not an ELF file');
    if (sha(elf) !== err[err.length - 1].trim()) throw new Error('the program changed on its way out of the container');
    if (err.length > 1) process.stderr.write(err.slice(0, -1).join('\n') + '\n');
    return elf;
}

function main(argv) {
    const check = argv.indexOf('--check') >= 0;
    const o = argv.indexOf('--out');
    const out = o >= 0 ? path.join(path.resolve(argv[o + 1]), 'Pad_Test.elf') : OUT;
    const elf = build();
    if (check) {
        const have = fs.existsSync(out) ? fs.readFileSync(out) : null;
        const same = !!have && have.equals(elf);
        console.log('padtest: ' + path.relative(ROOT, out) + (same ? ' is what the source gives' : have ? ' is NOT what the source gives' : ' is not there')
            + ' (' + elf.length + ' bytes, SHA-256 ' + sha(elf) + ')');
        return same ? 0 : 1;
    }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, elf);
    console.log('padtest: ' + path.relative(ROOT, out) + ', ' + elf.length + ' bytes, SHA-256 ' + sha(elf));
    return 0;
}

module.exports = { build, IMAGE, OUT };

if (require.main === module) {
    try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error('padtest: ' + e.message); process.exitCode = 1; }
}
