/**
 * SimpleDataUploadToOffice (fork of PrivateBin) - crypto and API client
 *
 * No DOM access in here, so it can be used from the browser and from Node.
 *
 * Transfers to the owner ("inbox"):
 *   The uploader creates an ephemeral ECDH P-256 key pair, derives a shared
 *   secret with the owner's public key and runs it through HKDF-SHA-256 to get
 *   a non-extractable AES-256-GCM key. The ephemeral private key is never
 *   exported and thrown away after the upload, so the uploading browser can't
 *   decrypt the files afterwards - only the owner's private key can.
 *
 * Download links ("link"):
 *   A random AES-256-GCM key is generated and only put into the URL fragment,
 *   which browsers never send to the server.
 *
 * Every file is encrypted in chunks of `cs` bytes. The 12 byte IV of a chunk is
 * file index (4 bytes) | chunk index (4 bytes) | last-chunk flag (1 byte) | 0 0 0,
 * so chunks can't be reordered, swapped between files or cut off. The manifest
 * (file names, types, sizes, message) uses the file index 0xffffffff.
 *
 * @license https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const HKDF_INFO = encoder.encode('simple-data-upload/v1');

export const TAG_LENGTH = 16;
export const META_INDEX = 0xffffffff;

export class TransferError extends Error {
    constructor (message, status = 0) {
        super(message);
        this.status = status;
    }
}

export const base64 = {
    encode (bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return btoa(binary);
    },
    decode (text) {
        const binary = atob(text);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; ++i) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }
};

export const base64url = {
    encode (bytes) {
        return base64.encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    decode (text) {
        const padded = text.replace(/-/g, '+').replace(/_/g, '/');
        return base64.decode(padded + '==='.slice((padded.length + 3) % 4));
    }
};

/**
 * file type categories that can be allowed via [transfer] allowed_types
 */
export const TYPE_CATEGORIES = ['image', 'pdf', 'docx', 'xlsx', 'pptx', 'doc', 'eml'];

/**
 * detect the category of a file by its content (magic bytes), not by its name
 *
 * Returns one of TYPE_CATEGORIES, 'zip' for other ZIP archives or null.
 */
export async function detectType (blob) {
    const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
    const text = (offset, length) => String.fromCharCode.apply(null, head.subarray(offset, offset + length));
    const starts = (signature, offset = 0) => signature.every((byte, i) => head[offset + i] === byte);

    if (starts([0xff, 0xd8, 0xff]) || // JPEG
        starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) || // PNG
        text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a' ||
        (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') ||
        starts([0x49, 0x49, 0x2a, 0x00]) || starts([0x4d, 0x4d, 0x00, 0x2a]) || // TIFF
        (text(4, 4) === 'ftyp' && ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1', 'avif'].includes(text(8, 4)))
    ) {
        return 'image';
    }
    if (text(0, head.length).includes('%PDF-')) {
        return 'pdf';
    }
    if (starts([0x50, 0x4b, 0x03, 0x04])) {
        // OOXML documents are ZIP files, their parts are listed in the central directory at the end
        const tail = new Uint8Array(await blob.slice(Math.max(0, blob.size - 1048576)).arrayBuffer());
        const names = new TextDecoder('latin1').decode(tail);
        if (names.includes('word/document.xml')) {
            return 'docx';
        }
        if (names.includes('xl/workbook.xml')) {
            return 'xlsx';
        }
        if (names.includes('ppt/presentation.xml')) {
            return 'pptx';
        }
        return 'zip';
    }
    if (starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
        return 'doc'; // legacy Office (.doc, .xls, .ppt)
    }
    if (/^(Return-Path|Received|Delivered-To|From|Date|Message-ID|MIME-Version|X-[\w-]+):[ \t]/i.test(text(0, 200))) {
        return 'eml';
    }
    return null;
}

/**
 * check files against the allowed categories, returns the rejected files
 */
export async function rejectedFiles (files, allowed) {
    if (!allowed || !allowed.length) {
        return [];
    }
    const rejected = [];
    for (const file of files) {
        if (!allowed.includes(await detectType(file))) {
            rejected.push(file);
        }
    }
    return rejected;
}

export function randomBytes (length) {
    return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

export function chunkIv (file, chunk, last) {
    const iv = new Uint8Array(12);
    const view = new DataView(iv.buffer);
    view.setUint32(0, file);
    view.setUint32(4, chunk);
    iv[8] = last ? 1 : 0;
    return iv;
}

export async function encrypt (key, iv, data) {
    return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
}

export async function decrypt (key, iv, data) {
    try {
        return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv }, key, data));
    } catch (e) {
        throw new TransferError('decrypt');
    }
}

async function sealJson (key, iv, value) {
    return { iv: base64.encode(iv), ct: base64.encode(await encrypt(key, iv, encoder.encode(JSON.stringify(value)))) };
}

async function openJson (key, sealed, iv) {
    if (base64.encode(iv) !== sealed.iv) {
        throw new TransferError('decrypt');
    }
    return JSON.parse(decoder.decode(await decrypt(key, iv, base64.decode(sealed.ct))));
}

export async function sha256Hex (bytes) {
    const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
    return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

export async function keyId (publicKeyB64) {
    return (await sha256Hex(base64.decode(publicKeyB64))).slice(0, 16);
}

/**
 * ECDH + HKDF -> non-extractable AES-GCM key, bound to both public keys
 */
async function agree (privateKey, publicKey, ephemeralRaw, recipientRaw) {
    const bits = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256));
    const ikm = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    bits.fill(0);
    const salt = new Uint8Array(ephemeralRaw.length + recipientRaw.length);
    salt.set(ephemeralRaw);
    salt.set(recipientRaw, ephemeralRaw.length);
    return subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt, info: HKDF_INFO },
        ikm,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
    );
}

/**
 * sender side: key that only the owner can re-derive
 */
export async function sealForOwner (ownerPublicB64) {
    const ownerRaw = base64.decode(ownerPublicB64);
    const ownerKey = await subtle.importKey('raw', ownerRaw, CURVE, true, []);
    const ephemeral = await subtle.generateKey(CURVE, false, ['deriveBits']);
    const ephemeralRaw = new Uint8Array(await subtle.exportKey('raw', ephemeral.publicKey));
    const key = await agree(ephemeral.privateKey, ownerKey, ephemeralRaw, ownerRaw);
    return { key, epk: base64.encode(ephemeralRaw) };
}

/**
 * owner side: re-derive the key of a transfer
 */
export async function openAsOwner (owner, epkB64) {
    const ephemeralRaw = base64.decode(epkB64);
    const ephemeralKey = await subtle.importKey('raw', ephemeralRaw, CURVE, true, []);
    return agree(owner.privateKey, ephemeralKey, ephemeralRaw, base64.decode(owner.publicKey));
}

export async function importLinkKey (raw) {
    return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * create a new owner identity
 *
 * Returns the key file content (to be saved by the owner) and the two values
 * that go into the server configuration.
 */
export async function generateOwner (password = '') {
    const pair = await subtle.generateKey(CURVE, true, ['deriveBits']);
    const publicKey = base64.encode(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
    const privateKey = await subtle.exportKey('jwk', pair.privateKey);
    const token = base64url.encode(randomBytes(32));
    const secret = { privateKey, token };
    const file = {
        type: 'simple-data-upload-key',
        v: 1,
        created: new Date().toISOString(),
        publicKey,
        kid: await keyId(publicKey)
    };
    if (password) {
        file.protected = await protect(secret, password);
    } else {
        file.secret = secret;
    }
    return {
        file,
        config: {
            owner_public_key: publicKey,
            owner_token_hash: await sha256Hex(encoder.encode(token))
        }
    };
}

const PBKDF2_ITERATIONS = 600000;

async function passwordKey (password, salt, iterations) {
    const base = await subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
        base,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
    );
}

async function protect (secret, password) {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = await passwordKey(password, salt, PBKDF2_ITERATIONS);
    return {
        kdf: 'PBKDF2-SHA256',
        iterations: PBKDF2_ITERATIONS,
        salt: base64.encode(salt),
        ...(await sealJson(key, iv, secret))
    };
}

export function keyFileNeedsPassword (file) {
    return Boolean(file && file.protected);
}

/**
 * load a key file into a non-extractable owner identity
 */
export async function loadOwner (file, password = '') {
    if (!file || file.type !== 'simple-data-upload-key' || typeof file.publicKey !== 'string') {
        throw new TransferError('keyfile');
    }
    let secret = file.secret;
    if (file.protected) {
        const p = file.protected;
        const key = await passwordKey(password, base64.decode(p.salt), p.iterations);
        try {
            secret = await openJson(key, p, base64.decode(p.iv));
        } catch (e) {
            throw new TransferError('password');
        }
    }
    const privateKey = await subtle.importKey('jwk', secret.privateKey, CURVE, false, ['deriveBits']);
    return { privateKey, publicKey: file.publicKey, token: secret.token, kid: await keyId(file.publicKey) };
}

/**
 * minimal client for the transfer API
 */
export class Api {
    constructor (base = '', ownerToken = '') {
        this.base = base;
        this.ownerToken = ownerToken;
    }

    url (action, params = {}) {
        return this.base + '?' + new URLSearchParams({ api: action, ...params }).toString();
    }

    async request (action, { params = {}, body, json, headers = {}, binary = false, signal } = {}) {
        const init = { method: body || json ? 'POST' : 'GET', headers: { ...headers }, signal, credentials: 'omit' };
        if (this.ownerToken) {
            init.headers['X-Owner-Token'] = this.ownerToken;
        }
        if (json) {
            init.headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(json);
        } else if (body) {
            init.headers['Content-Type'] = 'application/octet-stream';
            init.body = body;
        }
        let response;
        try {
            response = await fetch(this.url(action, params), init);
        } catch (e) {
            if (e.name === 'AbortError') {
                throw e;
            }
            throw new TransferError('network');
        }
        if (!response.ok) {
            let message = 'HTTP ' + response.status;
            try {
                message = (await response.json()).message || message;
            } catch (e) {
                // keep generic message
            }
            throw new TransferError(message, response.status);
        }
        return binary ? new Uint8Array(await response.arrayBuffer()) : response.json();
    }
}

async function retry (fn, signal, attempts = 6) {
    for (let attempt = 1; ; ++attempt) {
        try {
            return await fn();
        } catch (e) {
            const transient = e.status === 0 || e.status === 429 || e.status >= 500;
            if (e.name === 'AbortError' || !transient || attempt >= attempts || (signal && signal.aborted)) {
                throw e;
            }
            await new Promise(resolve => setTimeout(resolve, Math.min(30000, 1000 * 2 ** attempt)));
        }
    }
}

/**
 * encrypt and upload files
 *
 * options:
 *   mode         'inbox' (only the owner can decrypt) or 'link'
 *   ownerKey     owner public key (base64), required for inbox and owner copies of links
 *   keyId        owner key id as announced by the server
 *   wrapForOwner store the link key encrypted for the owner, so the owner client can show the link again
 *   note         optional message
 *   sender       optional { name, email } of the sender
 *   source       optional label of how the files arrived, e.g. 'email'
 *   expire       expiry key for links
 *   onProgress   (doneBytes, totalBytes)
 *   signal       AbortSignal
 */
export async function upload (api, fileList, options) {
    const files = Array.from(fileList);
    const { mode, onProgress, signal } = options;
    const total = files.reduce((sum, file) => sum + file.size, 0);

    let key, linkRaw;
    const extra = {};
    if (mode === 'inbox') {
        const sealed = await sealForOwner(options.ownerKey);
        key = sealed.key;
        extra.epk = sealed.epk;
        extra.kid = options.keyId;
    } else {
        linkRaw = randomBytes(32);
        key = await importLinkKey(linkRaw);
        extra.expire = options.expire;
        if (options.wrapForOwner && options.ownerKey) {
            const sealed = await sealForOwner(options.ownerKey);
            const iv = chunkIv(META_INDEX, 1, true);
            extra.owner = {
                epk: sealed.epk,
                key: { iv: base64.encode(iv), ct: base64.encode(await encrypt(sealed.key, iv, linkRaw)) }
            };
        }
    }

    const init = await api.request('init', { json: { mode, files: files.length, total }, signal });
    const tokenHeader = { 'X-Upload-Token': init.token };
    const cs = init.chunksize;

    // flat list of chunks, the next one is encrypted while the current one uploads
    const chunks = [];
    files.forEach((file, index) => {
        const count = Math.max(1, Math.ceil(file.size / cs));
        for (let chunk = 0; chunk < count; ++chunk) {
            chunks.push({ file, index, chunk, last: chunk === count - 1 });
        }
    });
    const prepare = async item => {
        const end = Math.min(item.file.size, (item.chunk + 1) * cs);
        const plain = new Uint8Array(await item.file.slice(item.chunk * cs, end).arrayBuffer());
        return { ...item, plainLength: plain.length, data: await encrypt(key, chunkIv(item.index, item.chunk, item.last), plain) };
    };

    const sizes = files.map(() => 0);
    let done = 0;
    let next = chunks.length ? prepare(chunks[0]) : null;
    for (let i = 0; i < chunks.length; ++i) {
        const current = await next;
        next = i + 1 < chunks.length ? prepare(chunks[i + 1]) : null;
        if (next) {
            next.catch(() => {}); // awaited in the next round, avoid unhandled rejection warnings on abort
        }
        await retry(() => api.request('chunk', {
            params: { id: init.id, f: current.index, c: current.chunk },
            body: current.data,
            headers: tokenHeader,
            signal
        }), signal);
        sizes[current.index] += current.data.length;
        done += current.plainLength;
        if (onProgress) {
            onProgress(done, total);
        }
    }

    const manifest = {
        v: 1,
        files: files.map(file => ({
            name: file.name,
            type: file.type || 'application/octet-stream',
            size: file.size,
            modified: file.lastModified || Date.now()
        })),
        note: options.note || '',
        created: Date.now()
    };
    if (options.sender && (options.sender.name || options.sender.email)) {
        manifest.sender = { name: String(options.sender.name || ''), email: String(options.sender.email || '') };
    }
    if (options.source) {
        manifest.source = String(options.source);
    }
    const result = await retry(async () => api.request('finish', {
        params: { id: init.id },
        json: { mode, manifest: await sealJson(key, chunkIv(META_INDEX, 0, true), manifest), sizes, ...extra },
        headers: tokenHeader,
        signal
    }), signal);
    return {
        id: result.id,
        deleteToken: result.deletetoken,
        linkKey: linkRaw ? base64url.encode(linkRaw) : null
    };
}

/**
 * key of a transfer record: from the link fragment or via the owner identity
 */
export async function transferKey (record, { linkKey, owner } = {}) {
    if (linkKey) {
        return importLinkKey(base64url.decode(linkKey));
    }
    if (!owner) {
        throw new TransferError('nokey');
    }
    if (record.mode === 'inbox') {
        return openAsOwner(owner, record.epk);
    }
    if (record.owner) {
        const wrapKey = await openAsOwner(owner, record.owner.epk);
        const raw = await decrypt(wrapKey, chunkIv(META_INDEX, 1, true), base64.decode(record.owner.key.ct));
        return importLinkKey(raw);
    }
    throw new TransferError('nokey');
}

/**
 * link key of a link transfer, for the owner to copy the link again
 */
export async function recoverLinkKey (record, owner) {
    const wrapKey = await openAsOwner(owner, record.owner.epk);
    return base64url.encode(await decrypt(wrapKey, chunkIv(META_INDEX, 1, true), base64.decode(record.owner.key.ct)));
}

export async function openManifest (record, key) {
    const manifest = await openJson(key, record.manifest, chunkIv(META_INDEX, 0, true));
    if (!Array.isArray(manifest.files) || manifest.files.length !== record.sizes.length) {
        throw new TransferError('decrypt');
    }
    return manifest;
}

/**
 * download and decrypt one file chunk by chunk
 */
export async function * decryptFile (api, record, key, index, signal) {
    const chunkLength = record.cs + TAG_LENGTH;
    const count = Math.ceil(record.sizes[index] / chunkLength);
    const fetchChunk = chunk => retry(() => api.request('blob', {
        params: { id: record.id, f: index, c: chunk },
        binary: true,
        signal
    }), signal);
    let next = fetchChunk(0);
    for (let chunk = 0; chunk < count; ++chunk) {
        const data = await next;
        next = chunk + 1 < count ? fetchChunk(chunk + 1) : null;
        if (next) {
            next.catch(() => {});
        }
        yield await decrypt(key, chunkIv(index, chunk, chunk === count - 1), data);
    }
}
