#!/usr/bin/env node
/**
 * SimpleDataUploadToOffice - move incoming e-mails with attachments into the encrypted inbox
 *
 * Checks the configured IMAP mailboxes (run it via cron, e.g. every 5 minutes).
 * Every new mail from outside that has attachments of an allowed type is
 * encrypted for the owner and uploaded - exactly like the upload page does it,
 * with sender, subject and text as message. Afterwards the mail is moved to a
 * hidden archive folder (default), deleted, or left in place.
 *
 *   node bin/mail-import.mjs [--config cfg/mail-import.json] [--dry-run] [--verbose]
 *   node bin/mail-import.mjs --eml mail.eml      import a single .eml file ("-" = stdin)
 *
 * Needs Node.js >= 20, no dependencies. See cfg/mail-import.sample.json.
 *
 * @license https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

import { readFile, writeFile, rename, unlink, open, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../js/transfer-core.js';
import { Imap } from './lib/imap.mjs';
import { parseMessage } from './lib/mime.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_RETRIES = 5;

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = name => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
};
const dryRun = flag('--dry-run');
const verbose = flag('--verbose');

function log (...parts) {
    process.stdout.write(new Date().toISOString() + ' ' + parts.join(' ') + '\n');
}

function safeName (name, fallback) {
    const clean = String(name || '').split(/[\\/]/).pop()
        .replace(/[:*?"<>|\x00-\x1f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
    return clean.slice(0, 180) || fallback;
}

async function readStdin () {
    const chunks = [];
    for await (const chunk of process.stdin) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

/**
 * connection to the transfer server, settings as announced by the server
 */
async function connectServer (config) {
    const api = new core.Api(config.server.replace(/[?#].*$/, '').replace(/([^/])$/, '$1/'));
    const info = await api.request('info');
    if (!info.ownerKey) {
        throw new Error('the server has no recipient key configured');
    }
    if (config.key && config.key !== info.ownerKey) {
        throw new Error('the server announces a different recipient key than configured in "key", aborting');
    }
    return { api, info, keyId: await core.keyId(info.ownerKey) };
}

/**
 * decide what to do with a mail and upload it, returns a short result text
 * or throws. "skip:" results leave the mail untouched.
 */
async function importMessage (server, rules, raw) {
    const message = parseMessage(raw);
    const sender = message.from;
    const domain = sender.address.split('@')[1] || '';
    const internal = (rules.internalDomains || []).map(d => d.toLowerCase());
    if (rules.onlyExternal !== false && internal.some(d => domain === d || domain.endsWith('.' + d))) {
        return 'skip: internal sender ' + sender.address;
    }

    const files = message.attachments.map((attachment, i) => new File([attachment.data],
        safeName(attachment.filename, 'anhang-' + (i + 1)),
        { type: attachment.contentType || 'application/octet-stream' }));
    const rejected = await core.rejectedFiles(files, server.info.allowedTypes);
    const accepted = files.filter(file => !rejected.includes(file));
    if (!accepted.length && rules.requireAttachments !== false) {
        return 'skip: ' + (files.length ? 'no attachment of an allowed type (' + rejected.map(f => f.name).join(', ') + ')' : 'no attachments');
    }

    const allowed = server.info.allowedTypes;
    if (rules.includeEml && (!allowed.length || allowed.includes('eml'))) {
        accepted.push(new File([raw], safeName(message.subject, 'e-mail') + '.eml', { type: 'message/rfc822' }));
    }
    const total = accepted.reduce((sum, file) => sum + file.size, 0);
    if (accepted.length > server.info.maxFiles || total > server.info.maxSize) {
        return 'skip: too many or too large attachments';
    }

    const lines = [];
    if (message.subject) {
        lines.push('Betreff: ' + message.subject);
    }
    lines.push('Von: ' + (sender.name ? sender.name + ' <' + sender.address + '>' : sender.address));
    if (message.date) {
        lines.push('Datum: ' + message.date);
    }
    if (rejected.length) {
        lines.push('Nicht übernommen (Dateityp nicht erlaubt): ' + rejected.map(f => f.name).join(', '));
    }
    const note = lines.join('\n') + '\n\n' + message.text.slice(0, 20000);

    if (dryRun) {
        return 'dry-run: would upload ' + accepted.map(f => f.name).join(', ') + ' from ' + sender.address;
    }
    const result = await core.upload(server.api, accepted, {
        mode: 'inbox',
        ownerKey: server.info.ownerKey,
        keyId: server.keyId,
        note,
        sender: { name: sender.name || sender.address, email: sender.address },
        source: 'email'
    });
    return 'uploaded ' + result.id + ' (' + accepted.length + ' files) from ' + sender.address;
}

async function loadJson (path, fallback) {
    try {
        return JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
        if (e.code === 'ENOENT' && fallback !== undefined) {
            return fallback;
        }
        throw new Error('cannot read ' + path + ': ' + e.message);
    }
}

async function saveJson (path, value) {
    await writeFile(path + '.tmp', JSON.stringify(value, null, 2));
    await rename(path + '.tmp', path);
}

async function processMailbox (server, box, state) {
    const label = box.user + '@' + box.host + '/' + (box.folder || 'INBOX');
    const imap = new Imap({ ...box, log: verbose ? text => log('[imap]', text) : null });
    await imap.connect();
    try {
        const { uidValidity } = await imap.select(box.folder || 'INBOX');
        let entry = state[label];
        if (!entry || entry.uidValidity !== uidValidity) {
            // first run: only mails arriving from now on, unless "initial": "all"
            const existing = box.initial === 'all' ? [] : await imap.search('ALL');
            entry = state[label] = { uidValidity, lastUid: existing.length ? existing[existing.length - 1] : 0, retry: {} };
            log(label, 'initialised, starting after uid', entry.lastUid);
        }
        const fresh = (await imap.search('UID ' + (entry.lastUid + 1) + ':*')).filter(uid => uid > entry.lastUid);
        const uids = [...new Set([...Object.keys(entry.retry).map(Number), ...fresh])].sort((a, b) => a - b);

        let archiveReady = false;
        for (const uid of uids) {
            entry.lastUid = Math.max(entry.lastUid, uid);
            const raw = await imap.fetch(uid);
            if (!raw) {
                delete entry.retry[uid];
                continue;
            }
            let result;
            try {
                result = await importMessage(server, box, raw);
            } catch (error) {
                entry.retry[uid] = (entry.retry[uid] || 0) + 1;
                log(label, 'uid', uid, 'failed (' + entry.retry[uid] + '/' + MAX_RETRIES + '):', error.message);
                if (entry.retry[uid] >= MAX_RETRIES) {
                    delete entry.retry[uid];
                    await imap.flag(uid, '\\Flagged');
                }
                continue;
            }
            delete entry.retry[uid];
            log(label, 'uid', uid, result);
            if (result.startsWith('uploaded')) {
                const after = box.after || 'move';
                if (after === 'move') {
                    const folder = box.archiveFolder || 'Transfer-Archiv';
                    if (!archiveReady) {
                        await imap.createFolder(folder);
                        if (box.hideArchive !== false) {
                            await imap.unsubscribe(folder);
                        }
                        archiveReady = true;
                    }
                    await imap.flag(uid, '\\Seen');
                    await imap.move(uid, folder);
                } else if (after === 'delete') {
                    await imap.remove(uid);
                } else {
                    await imap.flag(uid, '\\Seen');
                }
            }
        }
    } finally {
        await imap.logout();
    }
}

async function main () {
    const configPath = resolve(option('--config') || join(ROOT, 'cfg', 'mail-import.json'));
    const config = await loadJson(configPath);
    if (!config.server) {
        throw new Error('"server" missing in ' + configPath);
    }
    const server = await connectServer(config);

    const eml = option('--eml');
    if (eml) {
        const raw = eml === '-' ? await readStdin() : await readFile(eml);
        log(await importMessage(server, config.mailboxes?.[0] || {}, raw));
        return;
    }

    const statePath = resolve(ROOT, config.stateFile || 'data/mail-import-state.json');
    const lockPath = statePath + '.lock';
    let lock;
    try {
        lock = await open(lockPath, 'wx');
    } catch (e) {
        // a crashed run leaves its lock behind, ignore locks older than 2 hours
        const age = Date.now() - (await stat(lockPath).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs;
        if (age < 7200000) {
            throw new Error('another import is running (remove ' + lockPath + ' if not)');
        }
        await unlink(lockPath);
        lock = await open(lockPath, 'wx');
    }
    try {
        const state = await loadJson(statePath, {});
        let failed = false;
        for (const box of config.mailboxes || []) {
            try {
                await processMailbox(server, box, state);
            } catch (error) {
                failed = true;
                log(box.user + '@' + box.host, 'error:', error.message);
            }
            if (!dryRun) {
                await saveJson(statePath, state);
            }
        }
        process.exitCode = failed ? 1 : 0;
    } finally {
        await lock.close();
        await unlink(lockPath);
    }
}

main().catch(error => {
    process.stderr.write('error: ' + error.message + '\n');
    process.exit(1);
});
