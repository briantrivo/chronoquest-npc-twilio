/**
 * ChronoQuest NPC — Twilio <ConversationRelay> TwiML + RFC 6455 WebSocket RPG Server.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildUpgradeResponseHeaders,
  decodeClientFrames,
  encodeCloseFrame,
  encodePongFrame,
  encodeTextFrame,
  verifyTwilioSignature,
} from "./wsProtocol.mjs";
import {
  NPC_PERSONAS,
  createCallQuestState,
  generateNpcReply,
  recordInterruption,
  switchPersonaByDtmf,
} from "./npcWorldEngine.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

export function buildConversationRelayTwiml({ wsUrl, personaId = "captain-kael" } = {}) {
  const persona = NPC_PERSONAS[personaId] || NPC_PERSONAS["captain-kael"];
  const welcome = persona.greeting
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const safeWs = String(wsUrl || "wss://localhost:8090/ws")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Response>`,
    `  <Connect>`,
    `    <ConversationRelay url="${safeWs}" ttsProvider="Amazon" voice="${persona.voice}" dtmfDetection="true" interruptible="true" turnDetection="true" welcomeGreeting="${welcome}" />`,
    `  </Connect>`,
    `</Response>`,
  ].join("\n");
}

function splitSpeechTokens(text, chunkSize = 28) {
  const clean = String(text || "").trim();
  if (!clean) return [""];
  const words = clean.split(" ");
  const chunks = [];
  let current = "";
  for (const w of words) {
    if ((current + " " + w).trim().length > chunkSize && current) {
      chunks.push(current + " ");
      current = w;
    } else {
      current = current ? `${current} ${w}` : w;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function createChronoQuestServer({
  twilioAuthToken = process.env.TWILIO_AUTH_TOKEN || "",
  geminiApiKey = process.env.GEMINI_API_KEY || "",
  publicWsUrl = "",
} = {}) {
  const sessions = new Map();

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (req.method === "GET" && urlObj.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          service: "chronoquest-npc-twilio",
          personas: Object.keys(NPC_PERSONAS),
          activeSessions: sessions.size,
        })
      );
      return;
    }

    if (req.method === "GET" && (urlObj.pathname === "/" || urlObj.pathname === "/index.html")) {
      const htmlPath = path.join(ROOT_DIR, "web", "index.html");
      const html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, "utf8") : "<h1>ChronoQuest NPC</h1>";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if ((req.method === "POST" || req.method === "GET") && urlObj.pathname === "/twiml") {
      if (twilioAuthToken) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const params = Object.fromEntries(new URLSearchParams(rawBody));
        const proto = req.headers["x-forwarded-proto"] || "http";
        const fullUrl = `${proto}://${req.headers.host}${req.url}`;
        const sig = req.headers["x-twilio-signature"] || "";
        if (!verifyTwilioSignature(twilioAuthToken, fullUrl, params, sig)) {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Invalid Twilio signature");
          return;
        }
      }

      const host = req.headers.host || "localhost:8090";
      const wsProto = req.headers["x-forwarded-proto"] === "https" ? "wss" : "ws";
      const wsUrl = publicWsUrl || `${wsProto}://${host}/ws`;
      const personaId = urlObj.searchParams.get("persona") || "captain-kael";
      const xml = buildConversationRelayTwiml({ wsUrl, personaId });
      res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8" });
      res.end(xml);
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  server.on("upgrade", (req, socket) => {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (urlObj.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    socket.write(buildUpgradeResponseHeaders(key));

    let rxBuf = Buffer.alloc(0);
    let sessionState = createCallQuestState("WS-LOCAL");
    sessions.set(sessionState.callSid, sessionState);

    const sendJson = (payload) => {
      if (!socket.destroyed) {
        socket.write(encodeTextFrame(JSON.stringify(payload)));
      }
    };

    const streamNpcSpeech = (text, extra = {}) => {
      const tokens = splitSpeechTokens(text);
      tokens.forEach((tok, idx) => {
        sendJson({
          type: "text",
          token: tok,
          last: idx === tokens.length - 1,
          ...extra,
        });
      });
    };

    socket.on("data", async (chunk) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      let decoded;
      try {
        decoded = decodeClientFrames(rxBuf);
      } catch {
        socket.write(encodeCloseFrame(1009));
        socket.destroy();
        return;
      }
      rxBuf = decoded.remaining;

      for (const frame of decoded.frames) {
        if (frame.opcode === 0x08) {
          socket.write(encodeCloseFrame(1000));
          socket.end();
          return;
        }
        if (frame.opcode === 0x09) {
          socket.write(encodePongFrame(frame.payload));
          continue;
        }
        if (frame.opcode !== 0x01) continue;

        let msg;
        try {
          msg = JSON.parse(frame.text);
        } catch {
          sendJson({ type: "error", message: "Invalid JSON payload" });
          continue;
        }

        if (msg.type === "setup") {
          sessions.delete(sessionState.callSid);
          sessionState = createCallQuestState(msg.callSid || "CA-VOICE-NPC");
          sessions.set(sessionState.callSid, sessionState);
          const p = NPC_PERSONAS[sessionState.activePersonaId];
          sendJson({
            type: "quest_state",
            persona: p.id,
            voice: p.voice,
            stage: sessionState.questStage,
            credits: sessionState.credits,
          });
        } else if (msg.type === "dtmf") {
          const sw = switchPersonaByDtmf(sessionState, msg.digit);
          streamNpcSpeech(sw.reply, {
            persona: sw.persona.id,
            voice: sw.persona.voice,
            stage: sessionState.questStage,
          });
        } else if (msg.type === "interrupt") {
          recordInterruption(sessionState, msg.utteranceUntilInterrupt || "");
          sendJson({
            type: "interrupt_ack",
            interruptionCount: sessionState.interruptionCount,
            persona: sessionState.activePersonaId,
          });
        } else if (msg.type === "prompt") {
          const out = await generateNpcReply(sessionState, msg.voicePrompt || "", {
            apiKey: geminiApiKey,
          });
          streamNpcSpeech(out.reply, {
            persona: out.persona.id,
            voice: out.persona.voice,
            action: out.action,
            stage: out.state.questStage,
            credits: out.state.credits,
          });
        }
      }
    });

    socket.on("close", () => {
      sessions.delete(sessionState.callSid);
    });
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT || 8090);
  const srv = createChronoQuestServer();
  srv.listen(port, "127.0.0.1", () => {
    console.log(`ChronoQuest NPC Twilio server listening on http://127.0.0.1:${port}`);
  });
}
