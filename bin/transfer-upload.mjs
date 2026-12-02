#!/usr/bin/env node
/**
 * SimpleDataUploadToOffice - upload files to the owner from scripts
 *
 * Encrypts exactly like the upload page: only the owner's private key can
 * decrypt, this script can't read the upload afterwards. Needs Node.js >= 20,
 * no dependencies.
 *
 *   node bin/transfer-upload.mjs --server https://transfer.example.com/ \
 *        --name "Max Muster" --email max@example.com --note "Text" datei1.pdf datei2.jpg
 *
 * Options:
 *   --server URL       base URL of the installation (or env TRANSFER_URL)
 *   --name NAME        sender name
 *   --email ADDRESS    sender e-mail address
 *   --note TEXT        message, or --note-file PATH to read it from a file ("-" = stdin)
 *   --source LABEL     how the files arrived, "email" shows a badge in the owner client
 *   --key BASE64       expected owner public key; aborts if the server announces another one
 *   --skip-disallowed  leave out files whose type the server doesn't allow (default: abort)
 *   --quiet            no progress on stderr
 *
 * Prints {"id": "...", "files": n, "bytes": n} on stdout, exit code 0 on success,
 * 1 on errors (message on stderr), 2 on wrong usage.
 *
 * @license https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

import { openAsBlob } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import * as core from '../js/transfer-core.js';

const TYPES = {
    '.pdf': 'application/pdf',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.heic': 'image/heic',
    '.webp': 'image/webp',
    '.txt': 'text/plain',
    '.csv': 'text/csv',
    '.eml': 'message/rfc822',
    '.zip': 'application/zip',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime'
};

function usage (message) {
    process.stderr.write((message ? message + '\n\n' : '') +
        'usage: transfer-upload.mjs --server URL [--name NAME] [--email ADDRESS] [--note TEXT | --note-file PATH]\n' +
        '                           [--source LABEL] [--key BASE64] [--skip-disallowed] [--quiet] FILE...\n');
    process.exit(2);
}

function parseArgs (argv) {
    const options = { files: [] };
    const valued = ['server', 'name', 'email', 'note', 'note-file', 'source', 'key'];
    for (let i = 0; i < argv.length; ++i) {
        const arg = argv[i];
        if (arg === '--') {
            options.files.push(...argv.slice(i + 1));
            break;
        } else if (arg === '--quiet') {
            options.quiet = true;
        } else if (arg === '--skip-disallowed') {
            options.skipDisallowed = true;
        } else if (arg === '--help' || arg === '-h') {
            usage();
        } else if (arg.startsWith('--')) {
            const [flag, inline] = arg.slice(2).split(/=(.*)/s);
            if (!valued.includes(flag)) {
                usage('unknown option --' + flag);
            }
            const value = inline !== undefined ? inline : argv[++i];
            if (value === undefined) {
                usage('missing value for --' + flag);
            }
            options[flag] = value;
        } else {
            options.files.push(arg);
        }
    }
    return options;
}

async function readStdin () {
    const chunks = [];
    for await (const chunk of process.stdin) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

async function main () {
    const options = parseArgs(process.argv.slice(2));
    let server = options.server || process.env.TRANSFER_URL;
    if (!server) {
        usage('--server is required');
    }
    if (!options.files.length) {
        usage('no files given');
    }
    server = server.replace(/[?#].*$/, '');
    if (!server.endsWith('/') && !/\.php$/.test(server)) {
        server += '/';
    }

    const api = new core.Api(server);
    const info = await api.request('info');
    if (!info.ownerKey) {
        throw new Error('the server has no recipient key configured');
    }
    if (options.key && options.key !== info.ownerKey) {
        throw new Error('the server announces a different recipient key than --key, aborting');
    }
    const name = (options.name || '').trim();
    const email = (options.email || '').trim();
    if (info.sender === 'required' && (!name || !email)) {
        throw new Error('this server requires --name and --email');
    }

    const files = [];
    for (const path of options.files) {
        const details = await stat(path);
        if (!details.isFile()) {
            throw new Error(path + ' is not a file');
        }
        const blob = await openAsBlob(path);
        files.push(new File([blob], basename(path), {
            type: TYPES[extname(path).toLowerCase()] || 'application/octet-stream',
            lastModified: details.mtimeMs
        }));
    }

    const rejected = await core.rejectedFiles(files, info.allowedTypes);
    if (rejected.length && !options.skipDisallowed) {
        throw new Error('file type not allowed: ' + rejected.map(file => file.name).join(', '));
    }
    const accepted = files.filter(file => !rejected.includes(file));
    if (!accepted.length) {
        throw new Error('no file of an allowed type left');
    }

    let note = options.note || '';
    if (options['note-file']) {
        note = options['note-file'] === '-' ? await readStdin() : await readFile(options['note-file'], 'utf8');
    }

    let lastPercent = -1;
    const result = await core.upload(api, accepted, {
        mode: 'inbox',
        ownerKey: info.ownerKey,
        keyId: await core.keyId(info.ownerKey),
        note,
        sender: { name, email },
        source: options.source || '',
        onProgress: (done, total) => {
            const percent = total ? Math.floor(100 * done / total) : 100;
            if (!options.quiet && percent !== lastPercent) {
                lastPercent = percent;
                process.stderr.write('\r' + percent + ' %');
            }
        }
    });
    if (!options.quiet) {
        process.stderr.write('\n');
    }
    process.stdout.write(JSON.stringify({
        id: result.id,
        files: accepted.length,
        bytes: accepted.reduce((sum, file) => sum + file.size, 0),
        skipped: rejected.map(file => file.name)
    }) + '\n');
}

main().catch(error => {
    process.stderr.write('error: ' + (error && error.message ? error.message : error) + '\n');
    process.exit(1);
});
