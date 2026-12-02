/**
 * Minimal ISO-BMFF (MP4) fixture with ftyp + moov/mvhd + trak/tkhd, for tests.
 */
function box(type, payload) {
  const buf = Buffer.alloc(8 + payload.length);
  buf.writeUInt32BE(8 + payload.length, 0);
  buf.write(type, 4, 4, "latin1");
  payload.copy(buf, 8);
  return buf;
}

function mvhd({ timescale = 1000, duration = 15000 }) {
  const buf = Buffer.alloc(20);
  buf.writeUInt32BE(timescale, 12);
  buf.writeUInt32BE(duration, 16);
  return buf;
}

function tkhd({ width = 1080, height = 1920 }) {
  const buf = Buffer.alloc(84);
  buf.writeUInt32BE((width * 65536) >>> 0, 76);
  buf.writeUInt32BE((height * 65536) >>> 0, 80);
  return buf;
}

function ftyp() {
  const payload = Buffer.alloc(12);
  payload.write("isom", 0, 4, "latin1");
  payload.write("isom", 8, 4, "latin1");
  return box("ftyp", payload);
}

export function buildMp4({ width = 1080, height = 1920, durationMs = 15000 } = {}) {
  const moov = box(
    "moov",
    Buffer.concat([
      box("mvhd", mvhd({ timescale: 1000, duration: durationMs })),
      box("trak", box("tkhd", tkhd({ width, height }))),
    ]),
  );
  return Buffer.concat([ftyp(), moov]);
}
