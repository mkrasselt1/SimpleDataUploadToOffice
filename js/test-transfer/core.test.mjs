/**
 * client side building blocks without a server
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../transfer-core.js';
import { ZipWriter } from '../transfer-zip.js';
import { bytes, SAMPLES } from './helpers.mjs';

test('base64 and base64url round trip all byte values', () => {
    for (const length of [0, 1, 2, 3, 31, 32, 33, 256]) {
        const data = bytes(length, length + 7);
        assert.deepEqual(core.base64.decode(core.base64.encode(data)), data);
        const url = core.base64url.encode(data);
        assert.match(url, /^[A-Za-z0-9_-]*$/, 'url safe, no padding');
        assert.deepEqual(core.base64url.decode(url), data);
    }
});

test('file types are detected by content, not by name', async () => {
    const detect = (data, name) => core.detectType(new File([data], name));
    assert.equal(await detect(SAMPLES.pdf(), 'x.bin'), 'pdf');
    assert.equal(await detect(SAMPLES.png(), 'x.pdf'), 'image');
    assert.equal(await detect(SAMPLES.jpeg(), 'x'), 'image');
    assert.equal(await detect(SAMPLES.ooxml('word/document.xml'), 'x.zip'), 'docx');
    assert.equal(await detect(SAMPLES.ooxml('xl/workbook.xml'), 'x'), 'xlsx');
    assert.equal(await detect(SAMPLES.ooxml('ppt/presentation.xml'), 'x'), 'pptx');
    assert.equal(await detect(SAMPLES.ooxml('other.txt'), 'x.docx'), 'zip');
    assert.equal(await detect(SAMPLES.exe(), 'rechnung.pdf.exe'), null);
    assert.equal(await detect(SAMPLES.exe(), 'rechnung.pdf'), null, 'renamed executable');
    assert.equal(await detect(new TextEncoder().encode('From: a@b.c\r\nSubject: x\r\n\r\nHi'), 'x'), 'eml');
    assert.equal(await detect(new Uint8Array(0), 'empty.pdf'), null);
});

test('rejectedFiles only keeps allowed categories', async () => {
    const pdf = new File([SAMPLES.pdf()], 'a.pdf');
    const exe = new File([SAMPLES.exe()], 'b.pdf');
    assert.deepEqual(await core.rejectedFiles([pdf, exe], ['pdf', 'image']), [exe]);
    assert.deepEqual(await core.rejectedFiles([pdf, exe], []), [], 'empty list allows everything');
});

test('chunk IVs differ by file, chunk and last flag', () => {
    const ivs = [core.chunkIv(0, 0, false), core.chunkIv(0, 0, true), core.chunkIv(0, 1, false), core.chunkIv(1, 0, false)]
        .map(iv => core.base64.encode(iv));
    assert.equal(new Set(ivs).size, ivs.length);
    assert.equal(core.chunkIv(core.META_INDEX, 0, true).length, 12);
});

test('key file round trip, with and without password', async () => {
    const plain = await core.generateOwner('');
    assert.equal(core.keyFileNeedsPassword(plain.file), false);
    const owner = await core.loadOwner(plain.file);
    assert.equal(owner.publicKey, plain.config.owner_public_key);
    assert.equal(await core.sha256Hex(new TextEncoder().encode(owner.token)), plain.config.owner_token_hash);
    assert.equal(owner.privateKey.extractable, false, 'private key is not extractable');

    const protectedFile = (await core.generateOwner('geheim')).file;
    assert.equal(core.keyFileNeedsPassword(protectedFile), true);
    assert.equal(protectedFile.secret, undefined, 'no plain secret in a protected file');
    await assert.rejects(core.loadOwner(protectedFile, 'falsch'), { message: 'password' });
    assert.ok((await core.loadOwner(protectedFile, 'geheim')).privateKey);
    await assert.rejects(core.loadOwner({ type: 'other' }), { message: 'keyfile' });
});

test('only the owner can open what was sealed for them', async () => {
    const owner = await core.loadOwner((await core.generateOwner('')).file);
    const stranger = await core.loadOwner((await core.generateOwner('')).file);
    const { key, epk } = await core.sealForOwner(owner.publicKey);
    const iv = core.chunkIv(0, 0, true);
    const secret = await core.encrypt(key, iv, new TextEncoder().encode('vertraulich'));
    const opened = await core.openAsOwner(owner, epk);
    assert.equal(new TextDecoder().decode(await core.decrypt(opened, iv, secret)), 'vertraulich');
    const wrong = await core.openAsOwner(stranger, epk);
    await assert.rejects(core.decrypt(wrong, iv, secret));
    assert.equal(key.extractable, false, 'uploader cannot export the key');
});

test('ZIP writer produces a valid stored archive', async () => {
    const zip = new ZipWriter();
    const one = bytes(1000, 3);
    async function * chunks (...parts) { yield * parts; }
    await zip.add('a.txt', Date.UTC(2026, 0, 2), chunks(one.subarray(0, 400), one.subarray(400)));
    await zip.add('a.txt', 0, chunks(new Uint8Array(0)));
    await zip.add('../evil/name.pdf', 0, chunks(bytes(5)));
    const data = new Uint8Array(await zip.blob().arrayBuffer());
    const view = new DataView(data.buffer);

    const end = data.length - 22;
    assert.equal(view.getUint32(end, true), 0x06054b50, 'end of central directory');
    assert.equal(view.getUint16(end + 10, true), 3, 'three entries');
    let offset = view.getUint32(end + 16, true);
    const names = [];
    for (let i = 0; i < 3; ++i) {
        assert.equal(view.getUint32(offset, true), 0x02014b50);
        const length = view.getUint16(offset + 28, true);
        names.push(new TextDecoder().decode(data.subarray(offset + 46, offset + 46 + length)));
        offset += 46 + length;
    }
    assert.deepEqual(names, ['a.txt', 'a (2).txt', '.._evil_name.pdf'.replace(/^\.+/, '_')]);
    assert.deepEqual(data.subarray(30 + 5, 30 + 5 + 1000), one, 'first file stored unchanged');
});
