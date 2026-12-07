/**
 * Zero-dependency RFC 6455 WebSocket handshake & framing + Twilio signature helper.
 */
import crypto from "node:crypto";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export function computeWebSocketAcceptKey(secWebSocketKey) {
  return crypto
    .createHash("sha1")
    .update(String(secWebSocketKey || "").trim() + WS_MAGIC_GUID)
    .digest("base64");
}

export function buildUpgradeResponseHeaders(secWebSocketKey) {
  const acceptKey = computeWebSocketAcceptKey(secWebSocketKey);
  return [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey}`,
    "",
    "",
  ].join("\r\n");
}

export function encodeTextFrame(text) {
  const payload = Buffer.from(String(text), "utf8");
  const len = payload.length;
  let header;
  if (len <= 125) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len <= 65535) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function encodeCloseFrame(code = 1000) {
  const buf = Buffer.alloc(4);
  buf[0] = 0x88;
  buf[1] = 0x02;
  buf.writeUInt16BE(code, 2);
  return buf;
}

export function encodePongFrame(payload = Buffer.alloc(0)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = Math.min(data.length, 125);
  const header = Buffer.from([0x8a, len]);
  return Buffer.concat([header, data.subarray(0, len)]);
}

export function decodeClientFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset];
    const byte2 = buffer[offset + 1];
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;
    let payloadLen = byte2 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(1048576)) {
        throw new Error("WebSocket frame exceeds 1MB ceiling");
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    const maskOffset = cursor;
    if (masked) {
      cursor += 4;
    }
    if (cursor + payloadLen > buffer.length) break;

    const payload = Buffer.alloc(payloadLen);
    for (let i = 0; i < payloadLen; i++) {
      payload[i] = masked
        ? buffer[cursor + i] ^ buffer[maskOffset + (i % 4)]
        : buffer[cursor + i];
    }

    frames.push({
      fin: (byte1 & 0x80) !== 0,
      opcode,
      payload,
      text: opcode === 0x01 ? payload.toString("utf8") : "",
    });
    offset = cursor + payloadLen;
  }

  return {
    frames,
    remaining: buffer.subarray(offset),
  };
}

export function verifyTwilioSignature(authToken, fullUrl, params = {}, expectedHeader = "") {
  if (!authToken || !expectedHeader) return false;
  const sortedKeys = Object.keys(params).sort();
  let signingBase = fullUrl;
  for (const key of sortedKeys) {
    signingBase += key + String(params[key] ?? "");
  }
  const digest = crypto
    .createHmac("sha1", authToken)
    .update(signingBase, "utf8")
    .digest("base64");
  const a = Buffer.from(digest);
  const b = Buffer.from(String(expectedHeader));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
