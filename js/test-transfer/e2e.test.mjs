/**
 * end to end: browser code against the PHP server, incl. the upload CLI
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as core from '../transfer-core.js';
import { bytes, collect, ROOT, SAMPLES, startServer } from './helpers.mjs';

const run = promisify(execFile);
let server, owner, ownerFile;

before(async () => {
    const generated = await core.generateOwner('');
    ownerFile = generated.file;
    owner = await core.loadOwner(ownerFile);
    server = await startServer({
        transfer: { ...generated.config, allowed_types: 'image,pdf,docx', sender: 'required' }
    });
});

after(async () => {
    await server?.stop();
});

const ownerApi = () => new core.Api(server.url, owner.token);
const options = extra => ({ ownerKey: owner.publicKey, keyId: owner.kid, ...extra });

async function openTransfer (api, id, keys) {
    const record = { id, ...(await api.request('get', { params: { id } })) };
    const key = await core.transferKey(record, keys);
    return { record, key, manifest: await core.openManifest(record, key) };
}

test('upload to the owner, only the owner can decrypt', async () => {
    const big = bytes(3 * 65536 + 123, 42); // four chunks
    const small = bytes(10, 7);
    const result = await core.upload(new core.Api(server.url), [
        new File([big], 'Steuerbescheid für 2025.pdf', { type: 'application/pdf' }),
        new File([small], 'foto.jpg')
    ], options({
        mode: 'inbox',
        note: 'Grüße',
        sender: { name: 'Jürgen Müller', email: 'jm@example.com' }
    }));
    assert.match(result.id, /^[0-9a-f]{16}$/);
    assert.equal(result.linkKey, null, 'no link key for inbox uploads');

    await assert.rejects(new core.Api(server.url).request('get', { params: { id: result.id } }), { status: 404 });

    const { record, key, manifest } = await openTransfer(ownerApi(), result.id, { owner });
    assert.equal(manifest.note, 'Grüße');
    assert.deepEqual(manifest.sender, { name: 'Jürgen Müller', email: 'jm@example.com' });
    assert.deepEqual(manifest.files.map(f => f.name), ['Steuerbescheid für 2025.pdf', 'foto.jpg']);
    assert.deepEqual(await collect(core.decryptFile(ownerApi(), record, key, 0)), Buffer.from(big));
    assert.deepEqual(await collect(core.decryptFile(ownerApi(), record, key, 1)), Buffer.from(small));

    const stranger = await core.loadOwner((await core.generateOwner('')).file);
    await assert.rejects(core.transferKey(record, { owner: stranger }).then(k => core.openManifest(record, k)));

    const list = await ownerApi().request('list');
    assert.ok(list.transfers.some(t => t.id === result.id), 'listed for the owner');
});

test('tampered, reordered or truncated chunks are rejected', async () => {
    const data = bytes(2 * 65536 + 5, 9); // three chunks
    const { id } = await core.upload(new core.Api(server.url), [new File([data], 'a.pdf')], options({ mode: 'inbox' }));
    const { record, key } = await openTransfer(ownerApi(), id, { owner });

    class Evil extends core.Api {
        constructor (change) {
            super(server.url, owner.token);
            this.change = change;
        }

        async request (action, init = {}) {
            if (action !== 'blob') {
                return super.request(action, init);
            }
            return this.change(init.params.c, params => super.request(action, { ...init, params: { ...init.params, ...params } }));
        }
    }
    const flip = new Evil(async (c, get) => {
        const chunk = await get({});
        if (c === 1) {
            chunk[100] ^= 1;
        }
        return chunk;
    });
    await assert.rejects(collect(core.decryptFile(flip, record, key, 0)), { message: 'decrypt' }, 'modified byte');
    const swap = new Evil((c, get) => get({ c: c === 0 ? 1 : c === 1 ? 0 : c }));
    await assert.rejects(collect(core.decryptFile(swap, record, key, 0)), { message: 'decrypt' }, 'swapped chunks');
    const truncated = { ...record, sizes: [2 * (65536 + 16)] };
    await assert.rejects(collect(core.decryptFile(ownerApi(), truncated, key, 0)), { message: 'decrypt' }, 'missing last chunk');
});

test('download links: anyone with the link, owner via the wrapped key', async () => {
    const data = bytes(70000, 5);
    const result = await core.upload(new core.Api(server.url), [new File([data], 'plan.pdf')], options({
        mode: 'link', expire: '1day', wrapForOwner: true
    }));
    assert.match(result.linkKey, /^[A-Za-z0-9_-]{43}$/);

    const visitor = new core.Api(server.url);
    const viaLink = await openTransfer(visitor, result.id, { linkKey: result.linkKey });
    assert.deepEqual(await collect(core.decryptFile(visitor, viaLink.record, viaLink.key, 0)), Buffer.from(data));

    const viaOwner = await openTransfer(ownerApi(), result.id, { owner });
    assert.equal(viaOwner.manifest.files[0].name, 'plan.pdf');
    assert.equal(await core.recoverLinkKey(viaOwner.record, owner), result.linkKey);

    const wrongKey = core.base64url.encode(core.randomBytes(32));
    await assert.rejects(openTransfer(visitor, result.id, { linkKey: wrongKey }), { message: 'decrypt' });

    await visitor.request('delete', { params: { id: result.id }, json: {}, headers: { 'X-Delete-Token': result.deleteToken } });
    await assert.rejects(visitor.request('get', { params: { id: result.id } }), { status: 404 });
});

test('upload page and info endpoint', async () => {
    const html = await (await fetch(server.url)).text();
    assert.match(html, /<script type="module" src="js\/transfer\.js\?/);
    const info = await (await fetch(server.url + '?api=info')).json();
    assert.equal(info.ownerKey, owner.publicKey);
    assert.deepEqual(info.allowedTypes, ['image', 'pdf', 'docx']);
    for (const file of ['js/transfer.js', 'js/transfer-core.js', 'js/transfer-zip.js', 'css/transfer.css']) {
        const response = await fetch(server.url + file);
        await response.arrayBuffer();
        assert.equal(response.status, 200, file + ' is served');
    }
});

test('upload CLI checks sender and file types', async () => {
    const pdf = join(server.dir, 'a.pdf');
    const exe = join(server.dir, 'x.exe');
    writeFileSync(pdf, SAMPLES.pdf());
    writeFileSync(exe, SAMPLES.exe());
    const cli = async (...args) => {
        try {
            const { stdout } = await run('node', [join(ROOT, 'bin', 'transfer-upload.mjs'), '--server', server.url, '--quiet', ...args]);
            return { code: 0, out: stdout };
        } catch (e) {
            return { code: e.code, out: e.stdout + e.stderr };
        }
    };
    assert.match((await cli(pdf)).out, /requires --name and --email/);
    const rejected = await cli('--name', 'A', '--email', 'a@b.c', exe, pdf);
    assert.notEqual(rejected.code, 0);
    assert.match(rejected.out, /not allowed: x\.exe/);
    const ok = await cli('--name', 'A', '--email', 'a@b.c', '--key', owner.publicKey, '--skip-disallowed', exe, pdf);
    assert.equal(ok.code, 0, ok.out);
    const result = JSON.parse(ok.out);
    assert.equal(result.files, 1);
    assert.deepEqual(result.skipped, ['x.exe']);
    const { manifest } = await openTransfer(ownerApi(), result.id, { owner });
    assert.deepEqual(manifest.sender, { name: 'A', email: 'a@b.c' });
    const otherKey = (await core.generateOwner('')).config.owner_public_key;
    assert.notEqual((await cli('--name', 'A', '--email', 'a@b.c', '--key', otherKey, pdf)).code, 0, 'refuses a different server key');
});
