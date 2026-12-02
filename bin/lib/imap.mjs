/**
 * SimpleDataUploadToOffice - minimal IMAP client for the mail import
 *
 * Just what the import needs: LOGIN, SELECT, UID SEARCH, UID FETCH,
 * UID MOVE (with COPY/STORE/EXPUNGE fallback), CREATE, UNSUBSCRIBE.
 * Folder names must be ASCII (no modified UTF-7 encoding).
 *
 * @license https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

import net from 'node:net';
import tls from 'node:tls';

export class ImapError extends Error {}

function quote (value) {
    const text = String(value);
    if (/[\r\n\0]/.test(text)) {
        throw new ImapError('invalid characters');
    }
    return '"' + text.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export class Imap {
    constructor ({ host, port = 993, secure = 'ssl', user, pass, timeout = 60000, log = null }) {
        Object.assign(this, { host, port, secure, user, pass, timeout, log });
        this.buffer = Buffer.alloc(0);
        this.waiting = null;
        this.counter = 0;
        this.capabilities = new Set();
    }

    async connect () {
        const options = { host: this.host, port: this.port, servername: this.host };
        this.socket = this.secure === 'ssl' ? tls.connect(options) : net.connect(options);
        this.socket.setTimeout(this.timeout, () => this.socket.destroy(new ImapError('timeout')));
        this._attach();
        await new Promise((resolve, reject) => {
            this.socket.once(this.secure === 'ssl' ? 'secureConnect' : 'connect', resolve);
            this.socket.once('error', reject);
        });
        const greeting = await this._read();
        if (!/^\* (OK|PREAUTH)/i.test(greeting.line)) {
            throw new ImapError('unexpected greeting: ' + greeting.line);
        }
        if (this.secure === 'starttls') {
            await this.command('STARTTLS');
            this.socket.removeAllListeners('data');
            this.socket = tls.connect({ socket: this.socket, servername: this.host });
            await new Promise((resolve, reject) => {
                this.socket.once('secureConnect', resolve);
                this.socket.once('error', reject);
            });
            this._attach();
        }
        await this.command('LOGIN ' + quote(this.user) + ' ' + quote(this.pass), true);
        const capability = await this.command('CAPABILITY');
        for (const response of capability.untagged) {
            if (/^\* CAPABILITY /i.test(response.line)) {
                response.line.slice(13).toUpperCase().split(' ').forEach(cap => this.capabilities.add(cap));
            }
        }
    }

    _attach () {
        this.socket.on('data', data => {
            this.buffer = Buffer.concat([this.buffer, data]);
            this._wake();
        });
        this.socket.on('error', error => {
            this.failure = error;
            this._wake();
        });
        this.socket.on('close', () => {
            this.failure = this.failure || new ImapError('connection closed');
            this._wake();
        });
    }

    _wake () {
        if (this.waiting) {
            const resolve = this.waiting;
            this.waiting = null;
            resolve();
        }
    }

    /**
     * read one complete response: a line, possibly with literals {n}
     */
    async _read () {
        let line = '';
        const literals = [];
        for (;;) {
            const end = this.buffer.indexOf('\r\n');
            if (end < 0) {
                if (this.failure) {
                    throw this.failure;
                }
                await new Promise(resolve => {
                    this.waiting = resolve;
                });
                continue;
            }
            const part = this.buffer.subarray(0, end).toString('utf8');
            const literal = part.match(/\{(\d+)\+?\}$/);
            if (!literal) {
                this.buffer = this.buffer.subarray(end + 2);
                line += part;
                return { line, literals };
            }
            const size = Number(literal[1]);
            while (this.buffer.length < end + 2 + size) {
                if (this.failure) {
                    throw this.failure;
                }
                await new Promise(resolve => {
                    this.waiting = resolve;
                });
            }
            literals.push(Buffer.from(this.buffer.subarray(end + 2, end + 2 + size)));
            line += part + ' ';
            this.buffer = this.buffer.subarray(end + 2 + size);
        }
    }

    /**
     * send a command, returns { untagged, status, text }, throws unless OK
     */
    async command (text, secret = false) {
        const tag = 'T' + (++this.counter);
        if (this.log) {
            this.log('> ' + tag + ' ' + (secret ? text.split(' ')[0] + ' ***' : text));
        }
        this.socket.write(tag + ' ' + text + '\r\n');
        const untagged = [];
        for (;;) {
            const response = await this._read();
            if (response.line.startsWith(tag + ' ')) {
                const [, status, rest] = response.line.match(/^\S+ (\S+) ?(.*)$/);
                if (status.toUpperCase() !== 'OK') {
                    throw new ImapError(text.split(' ')[0] + ' failed: ' + response.line);
                }
                return { untagged, status, text: rest };
            }
            untagged.push(response);
        }
    }

    async select (folder) {
        const result = await this.command('SELECT ' + quote(folder));
        let uidValidity = '';
        for (const response of result.untagged) {
            const match = response.line.match(/UIDVALIDITY (\d+)/i);
            if (match) {
                uidValidity = match[1];
            }
        }
        return { uidValidity };
    }

    async search (criteria) {
        const result = await this.command('UID SEARCH ' + criteria);
        const uids = [];
        for (const response of result.untagged) {
            const match = response.line.match(/^\* SEARCH(.*)$/i);
            if (match) {
                uids.push(...match[1].trim().split(/\s+/).filter(Boolean).map(Number));
            }
        }
        return uids.sort((a, b) => a - b);
    }

    /**
     * complete raw message, without setting \Seen
     */
    async fetch (uid) {
        const result = await this.command('UID FETCH ' + Number(uid) + ' (BODY.PEEK[])');
        for (const response of result.untagged) {
            if (/FETCH/i.test(response.line) && response.literals.length) {
                return response.literals[0];
            }
        }
        return null;
    }

    async createFolder (folder) {
        try {
            await this.command('CREATE ' + quote(folder));
        } catch (e) {
            // exists already
        }
    }

    async unsubscribe (folder) {
        try {
            await this.command('UNSUBSCRIBE ' + quote(folder));
        } catch (e) {
            // not subscribed
        }
    }

    async move (uid, folder) {
        if (this.capabilities.has('MOVE')) {
            await this.command('UID MOVE ' + Number(uid) + ' ' + quote(folder));
            return;
        }
        await this.command('UID COPY ' + Number(uid) + ' ' + quote(folder));
        await this.remove(uid);
    }

    async remove (uid) {
        await this.command('UID STORE ' + Number(uid) + ' +FLAGS.SILENT (\\Deleted)');
        await this.command(this.capabilities.has('UIDPLUS') ? 'UID EXPUNGE ' + Number(uid) : 'EXPUNGE');
    }

    async flag (uid, flag) {
        await this.command('UID STORE ' + Number(uid) + ' +FLAGS.SILENT (' + flag + ')');
    }

    async logout () {
        try {
            await this.command('LOGOUT');
        } catch (e) {
            // closing anyway
        }
        this.socket.destroy();
    }
}
