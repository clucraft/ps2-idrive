'use strict';
/**
 * disc.js - a small PlayStation 2 disc image with one program on it, for the tests and for trying things on a PC.
 *
 *   node tools/disc.js <program.elf> <out.iso> [ID]        ID as on a disc's spine, such as TEST-00001
 *
 * A game comes as a disc: a disc image is what the loader lists, reads the id of, and hands the emulator. This
 * makes the smallest one that is laid out as a real disc is (ISO 9660: a description at sector 16, a top folder,
 * and in it SYSTEM.CNF, whose BOOT2 line names the program to start), with this project's own test program on it.
 * No game and nothing of a game is in it.
 *
 * Part of ps2-idrive (MIT). Runs on Node 8 as on a current one.
 */
const fs = require('fs');

const SECTOR = 2048;

/** the image as a Buffer: `program` (an ELF file's bytes) as the file `id` names (TEST-00001 -> TEST_000.01) */
function image(program, id) {
    const m = /^([A-Z]{4})-(\d{3})(\d{2})$/.exec(String(id || 'TEST-00001'));
    if (!m) throw new Error('an id is four capital letters, a dash and five digits');
    if (!program || program.length < 52 || program.slice(0, 4).toString('latin1') !== '\u007fELF') throw new Error('not a program file (ELF)');
    const name = m[1] + '_' + m[2] + '.' + m[3];
    const cnf = Buffer.from('BOOT2 = cdrom0:\\' + name + ';1\r\nVER = 1.00\r\nVMODE = NTSC\r\n', 'latin1');
    const at = { pvd: 16, end: 17, ltable: 18, mtable: 19, root: 20, cnf: 21, elf: 22 };
    const elfSectors = Math.ceil(program.length / SECTOR), total = Math.max(at.elf + elfSectors + 150, 400);
    const b = Buffer.alloc(total * SECTOR);
    const both32 = (v, o) => { b.writeUInt32LE(v, o); b.writeUInt32BE(v, o + 4); };
    const both16 = (v, o) => { b.writeUInt16LE(v, o); b.writeUInt16BE(v, o + 2); };
    const text = (s, o, len) => { b.fill(0x20, o, o + len); b.write(s, o, Math.min(len, s.length), 'latin1'); };
    const record = (o, ident, sector, size, dir) => {
        const n = Buffer.from(ident, 'latin1'), len = 33 + n.length + ((33 + n.length) & 1);
        b[o] = len;
        both32(sector, o + 2); both32(size, o + 10);
        // (recorded on the first of January 2000)
        b[o + 18] = 100; b[o + 19] = 1; b[o + 20] = 1;
        b[o + 25] = dir ? 2 : 0;
        both16(1, o + 28);
        b[o + 32] = n.length;
        n.copy(b, o + 33);
        return o + len;
    };
    // the disc's description
    let o = at.pvd * SECTOR;
    b[o] = 1; b.write('CD001', o + 1, 'latin1'); b[o + 6] = 1;
    text('PLAYSTATION', o + 8, 32);
    text(m[1] + '_' + m[2] + m[3], o + 40, 32);
    both32(total, o + 80);
    both16(1, o + 120); both16(1, o + 124); both16(SECTOR, o + 128);
    both32(10, o + 132);
    b.writeUInt32LE(at.ltable, o + 140); b.writeUInt32BE(at.mtable, o + 148);
    record(o + 156, '\u0000', at.root, SECTOR, true);
    text('', o + 190, 623);
    text('PLAYSTATION', o + 574, 128);
    ['2000010100000000', '2000010100000000', '0000000000000000', '0000000000000000'].forEach((d, i) => { b.write(d, o + 813 + i * 17, 'latin1'); b[o + 813 + i * 17 + 16] = 0; });
    b[o + 881] = 1;
    o = at.end * SECTOR;
    b[o] = 255; b.write('CD001', o + 1, 'latin1'); b[o + 6] = 1;
    // the path tables: the top folder alone
    o = at.ltable * SECTOR; b[o] = 1; b.writeUInt32LE(at.root, o + 2); b.writeUInt16LE(1, o + 6);
    o = at.mtable * SECTOR; b[o] = 1; b.writeUInt32BE(at.root, o + 2); b.writeUInt16BE(1, o + 6);
    // the top folder: itself, the one above it, and the two files in the order of their names
    o = record(at.root * SECTOR, '\u0000', at.root, SECTOR, true);
    o = record(o, '\u0001', at.root, SECTOR, true);
    const files = [['SYSTEM.CNF;1', at.cnf, cnf.length], [name + ';1', at.elf, program.length]].sort((x, y) => (x[0] < y[0] ? -1 : 1));
    files.forEach((f) => { o = record(o, f[0], f[1], f[2], false); });
    cnf.copy(b, at.cnf * SECTOR);
    program.copy(b, at.elf * SECTOR);
    return b;
}

if (require.main === module) {
    const a = process.argv.slice(2);
    if (a.length < 2) { console.error('disc: PROGRAM.elf OUT.iso [ID]'); process.exit(2); }
    const b = image(fs.readFileSync(a[0]), a[2]);
    fs.writeFileSync(a[1], b);
    console.log('disc: ' + a[1] + ', ' + b.length + ' bytes');
}
module.exports = { image, SECTOR };
