import { crc32, inflateRawSync } from 'node:zlib';
// The artifacts of a run come as zip archives. The one that holds an endpoint has a single small JSON file, so this reads
// a file from a zip in memory, from its central directory, which has the sizes even when the archive was written as a
// stream. It reads files that are stored or deflated, which are the two methods that archivers use, and checks the CRC.
const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
// A zip file that is bigger than this is not what the host publishes.
const MAX_BYTES = 1024 * 1024;
export function readZipFile(zip, name) {
    let end = -1;
    for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
        if (zip.readUInt32LE(at) === END) {
            end = at;
            break;
        }
    }
    if (end < 0)
        throw new Error('The artifact is not a zip archive.');
    const count = zip.readUInt16LE(end + 10);
    let at = zip.readUInt32LE(end + 16);
    if (count === 0xffff || at === 0xffffffff)
        throw new Error('The artifact is a zip64 archive, which is not supported.');
    for (let index = 0; index < count; index++) {
        if (at + 46 > zip.length || zip.readUInt32LE(at) !== ENTRY)
            throw new Error('The artifact is not a zip archive.');
        const method = zip.readUInt16LE(at + 10);
        const crc = zip.readUInt32LE(at + 16);
        const compressed = zip.readUInt32LE(at + 20);
        const size = zip.readUInt32LE(at + 24);
        const nameLength = zip.readUInt16LE(at + 28);
        const next = at + 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
        const local = zip.readUInt32LE(at + 42);
        if (zip.subarray(at + 46, at + 46 + nameLength).toString() === name) {
            if (local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL)
                throw new Error('The artifact is not a zip archive.');
            const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
            const data = zip.subarray(start, start + compressed);
            if (size > MAX_BYTES)
                throw new Error(`The file ${name} in the artifact is too big.`);
            if (method !== 0 && method !== 8)
                throw new Error(`The file ${name} in the artifact uses a compression that is not supported.`);
            const file = method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_BYTES });
            if (file.length !== size || crc32(file) !== crc)
                throw new Error(`The file ${name} in the artifact is damaged.`);
            return file;
        }
        at = next;
    }
    throw new Error(`The artifact has no file named ${name}.`);
}
