# ChronoQuest NPC — Voice-First Multi-Persona RPG Character Engine (`Twilio Voice AI Hackathon`)

Built for **Twilio Voice AI Hackathon** (`https://twilio.devpost.com/`, **$30,000 USD cash**, Track: **Track 2: The Voice-First NPC**).

- **Live Browser Voice NPC Simulator (GitHub Pages):** https://briantrivo.github.io/chronoquest-npc-twilio/
- **Public 1080p Demo Video (YouTube):** https://youtu.be/FR4VwOy0CPc
- **GitHub Repository:** https://github.com/briantrivo/chronoquest-npc-twilio
- **License:** MIT

## Architecture (`0` External Dependencies)
1. **Multi-Persona `<ConversationRelay>` Server (`POST/GET /twiml`, `WS /ws`):** Speaks natively with Twilio's `<Connect><ConversationRelay>` XML & RFC 6455 WebSocket streaming protocol (`text`, `last`, `dtmf`, `interrupt`, `setup`), plus `X-Twilio-Signature` HMAC validation (`src/wsProtocol.mjs`).
2. **Three Distinct Live-Switchable NPCs (`src/npcWorldEngine.mjs`):**
   - `1` — **Captain Kael** (`Matthew-Neural`, Dockyard Security Chief)
   - `2` — **Oracle Nyx** (`Joanna-Neural`, Void Beacon Mystic)
   - `3` — **Broker Vex** (`Justin-Neural`, Freeport Salvage Dealer)
   Hot-swap personas mid-call via keypad DTMF (`1`/`2`/`3`) or natural speech.
3. **Interactive Quest State, Barge-In & d20 Engine:** Tracks persistent call credits, shield integrity, clues, Cryo-Cell inventory, deterministic d20 skill rolls, mid-sentence caller interruption reactions (`interrupt`), and optional live **Gemini 2.5 Flash** improvisation when `GEMINI_API_KEY` is provided.

## Verification
```bash
npm test    # 10/10 unit, TwiML, HMAC & live RFC 6455 WebSocket E2E tests PASS
npm run demo
npm start
```
