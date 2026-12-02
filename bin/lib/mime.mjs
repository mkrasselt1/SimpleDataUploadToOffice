/**
 * SimpleDataUploadToOffice - minimal MIME parser for the mail import
 *
 * Extracts sender, subject, text body and attachments of an RFC 5322 message.
 * No dependencies, handles multipart nesting, base64, quoted-printable,
 * RFC 2047 encoded words and RFC 2231 parameters.
 *
 * @license https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

function decodeBytes (bytes, charset = 'utf-8') {
    try {
        return new TextDecoder(charset.trim().toLowerCase() || 'utf-8').decode(bytes);
    } catch (e) {
        return new TextDecoder('windows-1252').decode(bytes);
    }
}

function decodeQuotedPrintable (text, header = false) {
    if (header) {
        text = text.replace(/_/g, ' ');
    }
    text = text.replace(/=\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < text.length; ++i) {
        if (text[i] === '=' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
            bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            bytes.push(text.charCodeAt(i) & 0xff);
        }
    }
    return Buffer.from(bytes);
}

/**
 * decode RFC 2047 encoded words, e.g. =?UTF-8?B?...?=
 */
export function decodeWords (value) {
    return String(value || '')
        .replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?)/g, '$1')
        .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([bBqQ])\?([^?]*)\?=/g, (match, charset, encoding, data) => {
            const bytes = encoding.toUpperCase() === 'B'
                ? Buffer.from(data, 'base64')
                : decodeQuotedPrintable(data, true);
            return decodeBytes(bytes, charset);
        });
}

function parseHeaders (text) {
    const headers = new Map();
    const unfolded = text.replace(/\r?\n[ \t]+/g, ' ');
    for (const line of unfolded.split(/\r?\n/)) {
        const colon = line.indexOf(':');
        if (colon > 0) {
            const name = line.slice(0, colon).trim().toLowerCase();
            if (!headers.has(name)) {
                headers.set(name, []);
            }
            headers.get(name).push(line.slice(colon + 1).trim());
        }
    }
    return headers;
}

function header (headers, name) {
    return (headers.get(name) || [''])[0];
}

/**
 * "type/subtype; a=b; c*=utf-8''x" -> { value, params }
 */
export function parseParams (value) {
    const parts = [];
    let current = '';
    let quoted = false;
    for (const char of String(value || '')) {
        if (char === '"') {
            quoted = !quoted;
        }
        if (char === ';' && !quoted) {
            parts.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    parts.push(current);

    const params = {};
    const continued = {};
    for (const part of parts.slice(1)) {
        const eq = part.indexOf('=');
        if (eq < 0) {
            continue;
        }
        let key = part.slice(0, eq).trim().toLowerCase();
        let val = part.slice(eq + 1).trim();
        if (val.startsWith('"') && val.endsWith('"')) {
            val = val.slice(1, -1).replace(/\\(.)/g, '$1');
        }
        const match = key.match(/^([^*]+)\*(\d+)?(\*)?$/);
        if (match) {
            // RFC 2231: name*=charset'lang'value, name*0*=..., name*1=...
            key = match[1];
            const index = match[2] === undefined ? 0 : Number(match[2]);
            const encoded = match[3] !== undefined || match[2] === undefined;
            (continued[key] = continued[key] || []).push({ index, val, encoded });
            continue;
        }
        params[key] = decodeWords(val);
    }
    for (const [key, pieces] of Object.entries(continued)) {
        pieces.sort((a, b) => a.index - b.index);
        let charset = 'utf-8';
        const bytes = [];
        pieces.forEach((piece, i) => {
            let val = piece.val;
            if (i === 0 && piece.encoded && /^[^']*'[^']*'/.test(val)) {
                charset = val.slice(0, val.indexOf('\'')) || charset;
                val = val.slice(val.indexOf('\'', val.indexOf('\'') + 1) + 1);
            }
            if (piece.encoded) {
                for (let j = 0; j < val.length; ++j) {
                    if (val[j] === '%' && /^[0-9a-fA-F]{2}$/.test(val.slice(j + 1, j + 3))) {
                        bytes.push(parseInt(val.slice(j + 1, j + 3), 16));
                        j += 2;
                    } else {
                        bytes.push(val.charCodeAt(j) & 0xff);
                    }
                }
            } else {
                bytes.push(...Buffer.from(val, 'latin1'));
            }
        });
        params[key] = decodeBytes(Buffer.from(bytes), charset);
    }
    return { value: parts[0].trim().toLowerCase(), params };
}

function splitHeaderBody (buffer) {
    const text = buffer.toString('latin1');
    const match = /\r?\n\r?\n/.exec(text);
    if (!match) {
        return { head: text, body: Buffer.alloc(0) };
    }
    return { head: text.slice(0, match.index), body: buffer.subarray(match.index + match[0].length) };
}

function decodeBody (body, encoding) {
    switch ((encoding || '').trim().toLowerCase()) {
        case 'base64':
            return Buffer.from(body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
        case 'quoted-printable':
            return decodeQuotedPrintable(body.toString('latin1'));
        default:
            return body;
    }
}

function splitMultipart (body, boundary) {
    const text = body.toString('latin1');
    const delimiter = '--' + boundary;
    const parts = [];
    let position = text.indexOf(delimiter);
    while (position >= 0) {
        let start = position + delimiter.length;
        if (text.startsWith('--', start)) {
            break;
        }
        start = text.indexOf('\n', start) + 1;
        if (start === 0) {
            break;
        }
        const next = text.indexOf('\n' + delimiter, start);
        const end = next < 0 ? text.length : next;
        const partEnd = end > start && text[end - 1] === '\r' ? end - 1 : end;
        parts.push(body.subarray(start, partEnd));
        position = next < 0 ? -1 : next + 1;
    }
    return parts;
}

function htmlToText (html) {
    return html
        .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
        .replace(/&amp;/g, '&')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n\s*\n+/g, '\n\n')
        .trim();
}

function walk (buffer, result, depth = 0) {
    const { head, body } = splitHeaderBody(buffer);
    const headers = parseHeaders(head);
    const type = parseParams(header(headers, 'content-type') || 'text/plain');
    const disposition = parseParams(header(headers, 'content-disposition'));
    const filename = disposition.params.filename || type.params.name || '';

    if (type.value.startsWith('multipart/') && type.params.boundary && depth < 20) {
        for (const part of splitMultipart(body, type.params.boundary)) {
            walk(part, result, depth + 1);
        }
        return;
    }
    const data = decodeBody(body, header(headers, 'content-transfer-encoding'));
    const isAttachment = disposition.value === 'attachment' || Boolean(filename) || type.value === 'message/rfc822';
    if (!isAttachment && type.value === 'text/plain' && result.text === null) {
        result.text = decodeBytes(data, type.params.charset);
    } else if (!isAttachment && type.value === 'text/html' && result.html === null) {
        result.html = decodeBytes(data, type.params.charset);
    } else if (isAttachment && type.value !== 'application/ms-tnef') {
        result.attachments.push({
            filename: filename || (type.value === 'message/rfc822' ? 'nachricht.eml' : ''),
            contentType: type.value,
            data
        });
    }
}

/**
 * "Name <a@b.c>" -> { name, address }
 */
export function parseAddress (value) {
    const decoded = decodeWords(value).trim();
    const match = decoded.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
    if (match) {
        return { name: match[1].trim(), address: match[2].trim().toLowerCase() };
    }
    const address = (decoded.match(/[^\s<>",;]+@[^\s<>",;]+/) || [''])[0].toLowerCase();
    return { name: '', address };
}

export function parseMessage (raw) {
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const { head } = splitHeaderBody(buffer);
    const headers = parseHeaders(head);
    const result = { text: null, html: null, attachments: [] };
    walk(buffer, result);
    return {
        headers,
        from: parseAddress(header(headers, 'from')),
        replyTo: parseAddress(header(headers, 'reply-to')),
        subject: decodeWords(header(headers, 'subject')).trim(),
        date: header(headers, 'date'),
        messageId: header(headers, 'message-id'),
        text: (result.text !== null ? result.text : htmlToText(result.html || '')).trim(),
        attachments: result.attachments
    };
}
