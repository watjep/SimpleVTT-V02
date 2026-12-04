// Ported from SimpleVTT V01.
// Minimal zero-dependency WebSocket (RFC 6455) server: text frames, ping/pong, close.
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** How long a client has to finish closing, in ms, before its connection is cut. */
const CLOSE_WAIT = 2000;

export function acceptUpgrade(req, socket, onConnect) {
  const key = req.headers['sec-websocket-key'];
  if (!key || req.headers.upgrade?.toLowerCase() !== 'websocket') {
    socket.destroy();
    return;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const handlers = { message: [], close: [] };
  let buf = Buffer.alloc(0);
  let closed = false;
  let cutOff = null;

  const conn = {
    /** Whether messages can still be sent. It can be closed up to CLOSE_WAIT before its close event. */
    get open() { return !closed; },
    send(text) {
      if (closed) return;
      const payload = Buffer.from(text);
      const n = payload.length;
      let header;
      if (n < 126) header = Buffer.from([0x81, n]);
      else if (n < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(n, 2); }
      else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(n), 2); }
      socket.write(Buffer.concat([header, payload]));
    },
    /** Sends what's waiting, then a close frame. Nothing received from now on counts, even if the client ignores this. */
    close() {
      if (closed) return;
      closed = true;
      socket.end(Buffer.from([0x88, 0]));
      cutOff = setTimeout(() => socket.destroy(), CLOSE_WAIT);
      cutOff.unref();
    },
    on(evt, fn) { handlers[evt].push(fn); },
  };

  const finish = () => { if (!closed) closed = true; handlers.close.forEach((f) => f()); handlers.close = []; };
  socket.on('close', () => { clearTimeout(cutOff); finish(); });
  socket.on('error', finish);

  socket.on('data', (chunk) => {
    if (closed) return; // it's still read, so that the client's end of the connection is noticed
    buf = Buffer.concat([buf, chunk]);
    while (!closed && buf.length >= 2) { // a message can close it too
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 1_000_000) { socket.destroy(); return; }
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      const mask = masked ? buf.subarray(off, off + 4) : null;
      const data = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      buf = buf.subarray(off + maskLen + len);

      if (opcode === 0x1) handlers.message.forEach((f) => f(data.toString('utf8')));
      else if (opcode === 0x8) { conn.close(); return; }
      else if (opcode === 0x9) socket.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); // pong
    }
  });

  onConnect(conn);
}
