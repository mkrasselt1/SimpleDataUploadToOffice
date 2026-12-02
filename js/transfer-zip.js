/**
 * SimpleDataUploadToOffice - minimal ZIP writer (stored, no compression, no ZIP64)
 *
 * Files are mostly already compressed (photos, PDFs, videos), so storing them
 * keeps this small and fast. Limited to 4 GiB in total.
 *
 * @license https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

export const ZIP_LIMIT = 0xffffffff - 0x100000;

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; ++n) {
        let c = n;
        for (let k = 0; k < 8; ++k) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32 (bytes, crc = 0) {
    crc = ~crc >>> 0;
    for (let i = 0; i < bytes.length; ++i) {
        crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return ~crc >>> 0;
}

function dosDateTime (timestamp) {
    const d = new Date(timestamp);
    const year = Math.max(1980, d.getFullYear());
    return {
        time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
        date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
}

export class ZipWriter {
    constructor () {
        this.parts = [];
        this.central = [];
        this.offset = 0;
        this.names = new Set();
    }

    uniqueName (name) {
        let clean = String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_') || 'datei';  // eslint-disable-line no-control-regex
        if (this.names.has(clean.toLowerCase())) {
            const dot = clean.lastIndexOf('.');
            const stem = dot > 0 ? clean.slice(0, dot) : clean;
            const ext = dot > 0 ? clean.slice(dot) : '';
            let n = 2;
            while (this.names.has((stem + ' (' + n + ')' + ext).toLowerCase())) {
                ++n;
            }
            clean = stem + ' (' + n + ')' + ext;
        }
        this.names.add(clean.toLowerCase());
        return clean;
    }

    /**
     * add a file from an async iterable of Uint8Array chunks
     */
    async add (name, modified, chunks) {
        const nameBytes = new TextEncoder().encode(this.uniqueName(name));
        const data = [];
        let crc = 0;
        let size = 0;
        for await (const chunk of chunks) {
            crc = crc32(chunk, crc);
            size += chunk.length;
            data.push(chunk);
        }
        const { time, date } = dosDateTime(modified || Date.now());

        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true);
        local.setUint16(4, 20, true);
        local.setUint16(6, 0x0800, true); // UTF-8 names
        local.setUint16(8, 0, true); // stored
        local.setUint16(10, time, true);
        local.setUint16(12, date, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, size, true);
        local.setUint32(22, size, true);
        local.setUint16(26, nameBytes.length, true);
        local.setUint16(28, 0, true);

        const entry = new DataView(new ArrayBuffer(46));
        entry.setUint32(0, 0x02014b50, true);
        entry.setUint16(4, 20, true);
        entry.setUint16(6, 20, true);
        entry.setUint16(8, 0x0800, true);
        entry.setUint16(10, 0, true);
        entry.setUint16(12, time, true);
        entry.setUint16(14, date, true);
        entry.setUint32(16, crc, true);
        entry.setUint32(20, size, true);
        entry.setUint32(24, size, true);
        entry.setUint16(28, nameBytes.length, true);
        entry.setUint32(42, this.offset, true);

        this.parts.push(local, nameBytes, ...data);
        this.central.push(entry, nameBytes);
        this.offset += 30 + nameBytes.length + size;
    }

    blob () {
        const centralSize = this.central.reduce((sum, part) => sum + part.byteLength, 0);
        const end = new DataView(new ArrayBuffer(22));
        const count = this.central.length / 2;
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, count, true);
        end.setUint16(10, count, true);
        end.setUint32(12, centralSize, true);
        end.setUint32(16, this.offset, true);
        return new Blob([...this.parts, ...this.central, end], { type: 'application/zip' });
    }
}
