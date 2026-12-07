import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import {
  buildConversationRelayTwiml,
  createChronoQuestServer,
} from "../src/server.mjs";
import {
  NPC_PERSONAS,
  createCallQuestState,
  deterministicD20,
  generateNpcReply,
  recordInterruption,
  switchPersonaByDtmf,
} from "../src/npcWorldEngine.mjs";
import {
  buildUpgradeResponseHeaders,
  computeWebSocketAcceptKey,
  decodeClientFrames,
  encodeCloseFrame,
  encodeTextFrame,
  verifyTwilioSignature,
} from "../src/wsProtocol.mjs";

function encodeMaskedClientTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  let header;
  if (payload.length <= 125) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, mask, masked]);
}

test("1. All 3 NPC personas define distinct Twilio Neural voices and DTMF keys", () => {
  const keys = Object.values(NPC_PERSONAS).map((p) => p.dtmfKey).sort();
  const voices = new Set(Object.values(NPC_PERSONAS).map((p) => p.voice));
  assert.deepEqual(keys, ["1", "2", "3"]);
  assert.equal(voices.size, 3);
});

test("2. TwiML webhook output configures ConversationRelay with DTMF and barge-in", () => {
  const xml = buildConversationRelayTwiml({
    wsUrl: "wss://chrono.example.com/ws",
    personaId: "oracle-nyx",
  });
  assert.match(xml, /<ConversationRelay/);
  assert.match(xml, /dtmfDetection="true"/);
  assert.match(xml, /interruptible="true"/);
  assert.match(xml, /voice="Joanna-Neural"/);
});

test("3. DTMF switching hot-swaps active persona or rejects bad digit cleanly", () => {
  const st = createCallQuestState("CA-1");
  const sw2 = switchPersonaByDtmf(st, "2");
  assert.equal(sw2.switched, true);
  assert.equal(st.activePersonaId, "oracle-nyx");

  const bad = switchPersonaByDtmf(st, "9");
  assert.equal(bad.switched, false);
  assert.equal(st.activePersonaId, "oracle-nyx");
});

test("4. Deterministic d20 engine stays in [1..20] and preserves reproducibility", () => {
  const r1 = deterministicD20("seed-alpha", 2);
  const r2 = deterministicD20("seed-alpha", 2);
  assert.deepEqual(r1, r2);
  assert.ok(r1.raw >= 1 && r1.raw <= 20);
  assert.equal(r1.total, r1.raw + 2);
});

test("5. Trading with Broker Vex deducts 50 credits and awards Cryo-Cell", async () => {
  const st = createCallQuestState("CA-TRADE");
  switchPersonaByDtmf(st, "3");
  const out = await generateNpcReply(st, "I want to buy fuel cryo with credits");
  assert.equal(out.action, "ITEM_ACQUIRED");
  assert.equal(st.credits, 70);
  assert.ok(st.inventory.includes("Cryo-Cell"));
});

test("6. Insufficient credits prevents negative credit exploit", async () => {
  const st = createCallQuestState("CA-BROKE");
  st.credits = 20;
  switchPersonaByDtmf(st, "3");
  const out = await generateNpcReply(st, "Trade credits for cryo");
  assert.equal(out.action, "INSUFFICIENT_CREDITS");
  assert.equal(st.credits, 20);
  assert.ok(!st.inventory.includes("Cryo-Cell"));
});

test("7. Interruption memory triggers realistic mid-sentence NPC reaction on next turn", async () => {
  const st = createCallQuestState("CA-BARGE");
  recordInterruption(st, "State your ship transponder");
  assert.equal(st.interruptionCount, 1);
  const out = await generateNpcReply(st, "Check my inventory");
  assert.match(out.reply, /don't cut my comm-channel/i);
  assert.equal(st.interruptedLastTurn, false);
});

test("8. Full Cryo-Cell quest loop reaches QUEST_VICTORY state", async () => {
  const st = createCallQuestState("CA-VICTORY");
  switchPersonaByDtmf(st, "3");
  await generateNpcReply(st, "Buy cryo fuel with credits");
  switchPersonaByDtmf(st, "2");
  const win = await generateNpcReply(st, "Ignite the Void Beacon anomaly");
  assert.equal(win.action, "QUEST_COMPLETE");
  assert.equal(st.questStage, "QUEST_VICTORY");
});

test("9. RFC 6455 accept key and Twilio HMAC signature validation work accurately", () => {
  const accept = computeWebSocketAcceptKey("dGhlIHNhbXBsZSBub25jZQ==");
  assert.equal(accept, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");

  const token = "twilio-secret-token";
  const url = "https://example.com/twiml";
  const params = { CallSid: "CA123", From: "+15550001111" };
  const hmac = crypto
    .createHmac("sha1", token)
    .update(`${url}CallSidCA123From+15550001111`)
    .digest("base64");
  assert.equal(verifyTwilioSignature(token, url, params, hmac), true);
  assert.equal(verifyTwilioSignature(token, url, params, "bad-sig=="), false);
});

test("10. Live HTTP TwiML webhook + RFC 6455 WebSocket E2E ConversationRelay exchange", async () => {
  const srv = createChronoQuestServer({ geminiApiKey: "" });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();

  try {
    const twimlRes = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/twiml", method: "POST", agent: false },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode, body }));
        }
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(twimlRes.status, 200);
    const xml = twimlRes.body;
    assert.match(xml, /<ConversationRelay/);

    // Live raw TCP WebSocket handshake + masked prompt & dtmf exchange
    const received = await new Promise((resolve, reject) => {
      const sock = net.createConnection(port, "127.0.0.1", () => {
        sock.write(
          [
            "GET /ws HTTP/1.1",
            `Host: 127.0.0.1:${port}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Version: 13",
            "",
            "",
          ].join("\r\n")
        );
      });
      let handshakeDone = false;
      let buf = Buffer.alloc(0);
      const msgs = [];
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error("WebSocket E2E timeout"));
      }, 4000);

      sock.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (!handshakeDone) {
          const idx = buf.indexOf("\r\n\r\n");
          if (idx !== -1) {
            handshakeDone = true;
            buf = buf.subarray(idx + 4);
            sock.write(encodeMaskedClientTextFrame(JSON.stringify({ type: "setup", callSid: "CA-E2E" })));
            sock.write(encodeMaskedClientTextFrame(JSON.stringify({ type: "dtmf", digit: "3" })));
            sock.write(encodeMaskedClientTextFrame(JSON.stringify({ type: "prompt", voicePrompt: "Buy fuel cryo with credits" })));
          }
        }
        if (handshakeDone && buf.length > 0) {
          const dec = decodeClientFrames(buf);
          buf = dec.remaining;
          for (const f of dec.frames) {
            if (f.opcode === 0x01) {
              msgs.push(JSON.parse(f.text));
            }
          }
          const doneCryo = msgs.some((m) => m.action === "ITEM_ACQUIRED" && m.last === true);
          if (doneCryo) {
            clearTimeout(timer);
            const closeMask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
            sock.end(Buffer.from([0x88, 0x80, ...closeMask]));
            resolve(msgs);
          }
        }
      });
      sock.on("error", reject);
    });

    assert.ok(received.some((m) => m.type === "quest_state"));
    assert.ok(received.some((m) => m.persona === "broker-vex"));
    assert.ok(received.some((m) => m.action === "ITEM_ACQUIRED" && m.credits === 70));
  } finally {
    if (typeof srv.closeAllConnections === "function") srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
  }
});
