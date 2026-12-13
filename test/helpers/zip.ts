import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipOptions {
  // How each file is compressed.
  method?: 'stored' | 'deflate';
  // Writes the sizes after the data, as a streaming archiver does, so that the local headers have none.
  descriptor?: boolean;
}

const short = (value: number): Buffer => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
};
const long = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};

// Makes a zip archive of files, in memory, the way that archivers do: local headers, the data, and a central directory.
export function makeZip(files: Record<string, string | Buffer>, options: ZipOptions = {}): Buffer {
  const { method = 'deflate', descriptor = true } = options;
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const packed = method === 'deflate' ? deflateRawSync(data) : data;
    const flags = descriptor ? 0x08 : 0;
    const code = method === 'deflate' ? 8 : 0;
    const sizes = descriptor ? [0, 0, 0] : [crc32(data), packed.length, data.length];
    const local = Buffer.concat([
      long(0x04034b50),
      short(20),
      short(flags),
      short(code),
      short(0),
      short(0x21),
      long(sizes[0]!),
      long(sizes[1]!),
      long(sizes[2]!),
      short(Buffer.byteLength(name)),
      short(0),
      Buffer.from(name),
    ]);
    const trailer = descriptor
      ? Buffer.concat([long(0x08074b50), long(crc32(data)), long(packed.length), long(data.length)])
      : Buffer.alloc(0);
    central.push(
      Buffer.concat([
        long(0x02014b50),
        short(20),
        short(20),
        short(flags),
        short(code),
        short(0),
        short(0x21),
        long(crc32(data)),
        long(packed.length),
        long(data.length),
        short(Buffer.byteLength(name)),
        short(0),
        short(0),
        short(0),
        short(0),
        long(0),
        long(offset),
        Buffer.from(name),
      ]),
    );
    parts.push(local, packed, trailer);
    offset += local.length + packed.length + trailer.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.concat([
    long(0x06054b50),
    short(0),
    short(0),
    short(central.length),
    short(central.length),
    long(directory.length),
    long(offset),
    short(0),
  ]);
  return Buffer.concat([...parts, directory, end]);
}
