/**
 * helpers for the end-to-end tests: a PHP built-in server with its own
 * configuration and data directory
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');

export function freePort () {
    return new Promise((done, fail) => {
        const server = net.createServer().listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => done(port));
        }).on('error', fail);
    });
}

function ini (sections) {
    const value = v => typeof v === 'string' ? JSON.stringify(v) : String(v);
    return Object.entries(sections).map(([name, keys]) =>
        '[' + name + ']\n' + Object.entries(keys).map(([k, v]) => k + ' = ' + value(v)).join('\n')
    ).join('\n') + '\n';
}

/**
 * start a server, sections are merged into a minimal configuration
 */
export async function startServer (sections = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'transfer-test-'));
    const data = join(dir, 'data').split('\\').join('/');
    mkdirSync(join(dir, 'cfg'));
    const config = {
        main: { name: 'Test' },
        model: { class: 'Filesystem' },
        model_options: { dir: data },
        traffic: { limit: 0 },
        ...sections,
        transfer: { dir: data + '/blobs', chunksize: 65536, ...(sections.transfer || {}) }
    };
    writeFileSync(join(dir, 'cfg', 'conf.php'), ini(config));

    const port = await freePort();
    const url = 'http://127.0.0.1:' + port + '/';
    const php = spawn('php', ['-S', '127.0.0.1:' + port], {
        cwd: ROOT,
        env: { ...process.env, CONFIG_PATH: join(dir, 'cfg') },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let log = '';
    php.stderr.on('data', chunk => { log += chunk; });

    for (let attempt = 0; ; ++attempt) {
        try {
            const response = await fetch(url + '?api=info');
            if (response.ok) {
                break;
            }
        } catch {
            // not listening yet
        }
        if (attempt > 100 || php.exitCode !== null) {
            php.kill();
            throw new Error('PHP server did not start:\n' + log);
        }
        await new Promise(done => setTimeout(done, 100));
    }

    return {
        url,
        dir,
        log: () => log,
        stop: async () => {
            php.kill();
            await new Promise(done => php.exitCode !== null ? done() : php.once('exit', done));
            rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
        }
    };
}

export function bytes (length, seed = 1) {
    const out = new Uint8Array(length);
    let x = seed;
    for (let i = 0; i < length; ++i) {
        x = (x * 1103515245 + 12345) >>> 0;
        out[i] = x >>> 24;
    }
    return out;
}

export async function collect (iterable) {
    const parts = [];
    for await (const part of iterable) {
        parts.push(part);
    }
    return Buffer.concat(parts);
}

/* minimal files of each type, recognised by their content */
export const SAMPLES = {
    pdf: () => new TextEncoder().encode('%PDF-1.4\n1 0 obj << >> endobj\ntrailer\n%%EOF\n'),
    png: () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
    jpeg: () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]),
    exe: () => new TextEncoder().encode('MZ\x90\x00\x03 this program cannot be run in DOS mode'),
    ooxml: part => {
        // local header + central directory naming the part, enough for the detection
        const name = new TextEncoder().encode(part);
        const out = new Uint8Array(30 + name.length + 46 + name.length + 22);
        const view = new DataView(out.buffer);
        view.setUint32(0, 0x04034b50, true);
        view.setUint16(26, name.length, true);
        out.set(name, 30);
        const central = 30 + name.length;
        view.setUint32(central, 0x02014b50, true);
        view.setUint16(central + 28, name.length, true);
        out.set(name, central + 46);
        view.setUint32(central + 46 + name.length, 0x06054b50, true);
        return out;
    }
};
