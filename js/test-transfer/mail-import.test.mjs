/**
 * mail import against a fake IMAP server, notification against a fake SMTP server
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as core from '../transfer-core.js';
import { parseMessage } from '../../bin/lib/mime.mjs';
import { collect, freePort, ROOT, SAMPLES, startServer } from './helpers.mjs';

const run = promisify(execFile);
const pdf = Buffer.from(SAMPLES.pdf());
const exe = Buffer.from(SAMPLES.exe());
const b64 = data => data.toString('base64').replace(/(.{76})/g, '$1\r\n');

const external = [
    'From: =?UTF-8?Q?J=C3=BCrgen_M=C3=BCller?= <Juergen@Extern.example>',
    'To: info@office.example',
    'Subject: =?UTF-8?B?' + Buffer.from('Unterlagen für die Prüfung').toString('base64') + '?=',
    'Date: Tue, 27 Oct 2026 10:00:00 +0100',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="XYZ"',
    '',
    '--XYZ',
    'Content-Type: multipart/alternative; boundary="ALT"',
    '',
    '--ALT',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Sehr geehrte Damen und Herren,=0D=0Aanbei meine Unterlagen. Gr=C3=BC=C3=9Fe',
    '--ALT',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>HTML version</p>',
    '--ALT--',
    '--XYZ',
    'Content-Type: application/pdf',
    'Content-Disposition: attachment; filename*=utf-8\'\'Steuerbescheid%20f%C3%BCr%202025.pdf',
    'Content-Transfer-Encoding: base64',
    '',
    b64(pdf),
    '--XYZ',
    'Content-Type: application/octet-stream; name="rechnung.pdf.exe"',
    'Content-Disposition: attachment',
    'Content-Transfer-Encoding: base64',
    '',
    b64(exe),
    '--XYZ--',
    ''
].join('\r\n');
const internal = 'From: Kollege <a@office.example>\r\nSubject: intern\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n' +
    '--B\r\nContent-Type: application/pdf; name=x.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(pdf) + '\r\n--B--\r\n';
const plain = 'From: someone@else.example\r\nSubject: nur Text\r\n\r\nHallo\r\n';

/* line based fake servers, just enough of the protocols */
function lineServer (greeting, onLine) {
    return net.createServer(socket => {
        socket.write(greeting);
        let buffer = '';
        const state = {};
        socket.on('data', data => {
            buffer += data.toString('latin1');
            let index;
            while ((index = buffer.indexOf('\r\n')) >= 0) {
                const line = buffer.slice(0, index);
                buffer = buffer.slice(index + 2);
                onLine(line, socket, state);
            }
        });
    });
}

const mails = [];
const smtp = lineServer('220 fake\r\n', (line, socket, state) => {
    if (state.data) {
        if (line === '.') {
            state.data = false;
            socket.write('250 queued\r\n');
        } else {
            mails[mails.length - 1] += line + '\n';
        }
    } else if (/^EHLO/i.test(line)) {
        socket.write('250-fake\r\n250 OK\r\n');
    } else if (/^DATA/i.test(line)) {
        state.data = true;
        mails.push('');
        socket.write('354 go\r\n');
    } else if (/^QUIT/i.test(line)) {
        socket.write('221 bye\r\n');
        socket.end();
    } else {
        socket.write('250 OK\r\n');
    }
});

const mailbox = new Map([[5, external], [6, internal], [7, plain]]);
const moved = [];
const imap = lineServer('* OK fake imap\r\n', (line, socket) => {
    const [tag, ...rest] = line.split(' ');
    const command = rest.join(' ');
    const ok = () => socket.write(tag + ' OK done\r\n');
    if (/^LOGIN "info" "pa\\"ss"$/.test(command)) {
        ok();
    } else if (/^LOGIN/.test(command)) {
        socket.write(tag + ' NO bad login\r\n');
    } else if (command === 'CAPABILITY') {
        socket.write('* CAPABILITY IMAP4rev1 MOVE UIDPLUS\r\n');
        ok();
    } else if (/^SELECT/.test(command)) {
        socket.write('* ' + mailbox.size + ' EXISTS\r\n* OK [UIDVALIDITY 42] x\r\n');
        ok();
    } else if (/^UID SEARCH/.test(command)) {
        const from = command.match(/UID (\d+):\*/);
        const uids = [...mailbox.keys()].filter(uid => !from || uid >= Number(from[1]));
        if (from && !uids.length && mailbox.size) {
            uids.push(Math.max(...mailbox.keys())); // n:* always matches the highest uid
        }
        socket.write('* SEARCH ' + uids.join(' ') + '\r\n');
        ok();
    } else if (/^UID FETCH/.test(command)) {
        const uid = Number(command.split(' ')[2]);
        if (mailbox.has(uid)) {
            const message = Buffer.from(mailbox.get(uid), 'utf8');
            socket.write('* 1 FETCH (UID ' + uid + ' BODY[] {' + message.length + '}\r\n');
            socket.write(message);
            socket.write(')\r\n');
        }
        ok();
    } else if (/^UID MOVE/.test(command)) {
        const parts = command.split(' ');
        mailbox.delete(Number(parts[2]));
        moved.push([Number(parts[2]), parts.slice(3).join(' ')]);
        ok();
    } else if (/^LOGOUT/.test(command)) {
        socket.write('* BYE\r\n');
        ok();
        socket.end();
    } else {
        ok();
    }
});

let server, owner, configFile;

before(async () => {
    const smtpPort = await freePort();
    const imapPort = await freePort();
    smtp.listen(smtpPort, '127.0.0.1');
    imap.listen(imapPort, '127.0.0.1');
    const generated = await core.generateOwner('');
    owner = await core.loadOwner(generated.file);
    server = await startServer({
        transfer: { ...generated.config, allowed_types: 'image,pdf,docx' },
        notify: {
            to: 'office@example.com',
            from: 'transfer@example.com',
            smtp_host: '127.0.0.1',
            smtp_port: smtpPort,
            smtp_secure: 'none'
        }
    });
    configFile = join(server.dir, 'mail-import.json');
    writeFileSync(configFile, JSON.stringify({
        server: server.url,
        key: owner.publicKey,
        stateFile: join(server.dir, 'state.json').split('\\').join('/'),
        mailboxes: [{
            host: '127.0.0.1',
            port: imapPort,
            secure: 'none',
            user: 'info',
            pass: 'pa"ss',
            initial: 'all',
            internalDomains: ['office.example'],
            after: 'move',
            archiveFolder: 'Transfer-Archiv'
        }]
    }));
});

after(async () => {
    smtp.close();
    imap.close();
    await server?.stop();
});

const importMails = async () => {
    try {
        return (await run('node', [join(ROOT, 'bin', 'mail-import.mjs'), '--config', configFile])).stdout;
    } catch (e) {
        throw new Error('mail import failed: ' + e.stdout + e.stderr);
    }
};

test('MIME parser decodes headers, text and attachments', () => {
    const parsed = parseMessage(Buffer.from(external));
    assert.equal(parsed.from.name, 'Jürgen Müller');
    assert.equal(parsed.from.address, 'juergen@extern.example');
    assert.equal(parsed.subject, 'Unterlagen für die Prüfung');
    assert.ok(parsed.text.includes('Grüße') && !parsed.text.includes('HTML'), 'prefers the plain text part');
    assert.equal(parsed.attachments.length, 2);
    assert.equal(parsed.attachments[0].filename, 'Steuerbescheid für 2025.pdf', 'RFC 2231 file name');
    assert.deepEqual(parsed.attachments[0].data, pdf);
});

test('mail import uploads external mails and moves them to the archive', async () => {
    const output = await importMails();
    assert.match(output, /uid 5 uploaded/);
    assert.match(output, /uid 6 skip: internal/);
    assert.match(output, /uid 7 skip: no attachments/);
    assert.deepEqual(moved, [[5, '"Transfer-Archiv"']], 'only the imported mail is moved, nothing deleted');
    assert.doesNotMatch(await importMails(), /uploaded|skip/, 'second run does not process anything again');

    const api = new core.Api(server.url, owner.token);
    const record = (await api.request('list')).transfers[0];
    const key = await core.transferKey(record, { owner });
    const manifest = await core.openManifest(record, key);
    assert.equal(manifest.source, 'email');
    assert.deepEqual(manifest.sender, { name: 'Jürgen Müller', email: 'juergen@extern.example' });
    assert.deepEqual(manifest.files.map(f => f.name), ['Steuerbescheid für 2025.pdf'], 'only the allowed attachment');
    assert.ok(manifest.note.includes('Betreff: Unterlagen für die Prüfung'));
    assert.ok(manifest.note.includes('rechnung.pdf.exe'), 'rejected attachment is mentioned');
    assert.deepEqual(await collect(core.decryptFile(api, record, key, 0)), pdf);
});

test('notification mail contains no confidential details', async () => {
    for (let i = 0; i < 50 && !mails.length; ++i) {
        await new Promise(done => setTimeout(done, 100));
    }
    assert.equal(mails.length, 1);
    assert.ok(mails[0].includes('1 Datei'));
    assert.ok(mails[0].includes('?owner'));
    assert.ok(!mails[0].includes('Steuerbescheid') && !mails[0].includes('Müller') && !mails[0].includes('M=C3=BCller'));
});
