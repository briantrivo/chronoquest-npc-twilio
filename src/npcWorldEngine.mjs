/**
 * ChronoQuest NPC — Multi-Persona Voice-First RPG State & Dialogue Engine.
 * Supports Twilio ConversationRelay voice lines, DTMF persona hot-swapping,
 * deterministic d20 skill rolls, quest inventory/reputation tracking,
 * interruption reaction memory, and optional live Gemini 2.5 Flash improv.
 */

export const NPC_PERSONAS = {
  "captain-kael": {
    id: "captain-kael",
    dtmfKey: "1",
    name: "Captain Kael",
    role: "Dockyard Security Chief",
    voice: "Matthew-Neural",
    mood: "Gruff, watchful, protective of Orbital Dock 9",
    greeting:
      "Dock 9 Airlock. State your ship transponder, spacer, or I seal the bulkhead in five seconds.",
  },
  "oracle-nyx": {
    id: "oracle-nyx",
    dtmfKey: "2",
    name: "Oracle Nyx",
    role: "Void Beacon Mystic",
    voice: "Joanna-Neural",
    mood: "Cryptic, rhythmic, senses temporal anomalies",
    greeting:
      "I heard your signal tear across the cryo-relay before you dialed. Which thread of fate do you pull?",
  },
  "broker-vex": {
    id: "broker-vex",
    dtmfKey: "3",
    name: "Broker Vex",
    role: "Freeport Salvage Dealer",
    voice: "Justin-Neural",
    mood: "Fast-talking, mercenary, loves rare fuel cells and stealth bribes",
    greeting:
      "Keep your voice low, traveler. Credits talk on this frequency—what are you buying or fencing tonight?",
  },
};

export function createCallQuestState(callSid = "CA-CHRONO-0001") {
  return {
    callSid,
    activePersonaId: "captain-kael",
    turnCount: 0,
    credits: 120,
    hullIntegrity: 100,
    reputation: {
      "captain-kael": 0,
      "oracle-nyx": 0,
      "broker-vex": 0,
    },
    inventory: ["Transponder-Key", "Plasma-Ration"],
    discoveredClues: [],
    questStage: "AIRLOCK_ARRIVAL",
    interruptedLastTurn: false,
    interruptionCount: 0,
    history: [],
  };
}

export function deterministicD20(seedText, bonus = 0) {
  let hash = 2166136261;
  const s = String(seedText || "chrono");
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const raw = (Math.abs(hash) % 20) + 1;
  return {
    raw,
    bonus,
    total: raw + bonus,
    critical: raw === 20,
    fumble: raw === 1,
  };
}

export function switchPersonaByDtmf(state, digit) {
  const d = String(digit || "").trim();
  const match = Object.values(NPC_PERSONAS).find((p) => p.dtmfKey === d);
  if (!match) {
    return {
      switched: false,
      persona: NPC_PERSONAS[state.activePersonaId],
      reply: `Invalid channel digit ${d || "?"}. Press 1 for Captain Kael, 2 for Oracle Nyx, or 3 for Broker Vex.`,
    };
  }
  state.activePersonaId = match.id;
  return {
    switched: true,
    persona: match,
    reply: `[Channel synced to ${match.name} — ${match.role}] ${match.greeting}`,
  };
}

export function recordInterruption(state, utteranceUntilInterrupt = "") {
  state.interruptedLastTurn = true;
  state.interruptionCount += 1;
  state.history.push({
    type: "interrupt",
    persona: state.activePersonaId,
    cutAt: String(utteranceUntilInterrupt || "").slice(0, 120),
  });
  return state;
}

export function sanitizeSpokenReply(text) {
  return String(text || "")
    .replace(/[*_`#<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function generateNpcReply(state, rawTranscript, { apiKey = "", fetchImpl = fetch } = {}) {
  const input = String(rawTranscript || "").trim();
  const lower = input.toLowerCase();
  const persona = NPC_PERSONAS[state.activePersonaId] || NPC_PERSONAS["captain-kael"];
  state.turnCount += 1;

  // Handle mid-sentence interruption acknowledgment cleanly
  const interruptPrefix = state.interruptedLastTurn
    ? "Whoa—easy, don't cut my comm-channel mid-breath! "
    : "";
  state.interruptedLastTurn = false;

  // Allow verbal character switching too
  if (lower.includes("switch to nyx") || lower.includes("talk to oracle") || lower.includes("oracle nyx")) {
    state.activePersonaId = "oracle-nyx";
    const np = NPC_PERSONAS["oracle-nyx"];
    const reply = `${interruptPrefix}${np.greeting}`;
    state.history.push({ type: "turn", persona: np.id, user: input, npc: reply });
    return { persona: np, reply, roll: null, action: "SWITCH_PERSONA", state };
  }
  if (lower.includes("switch to vex") || lower.includes("broker vex")) {
    state.activePersonaId = "broker-vex";
    const np = NPC_PERSONAS["broker-vex"];
    const reply = `${interruptPrefix}${np.greeting}`;
    state.history.push({ type: "turn", persona: np.id, user: input, npc: reply });
    return { persona: np, reply, roll: null, action: "SWITCH_PERSONA", state };
  }
  if (lower.includes("switch to kael") || lower.includes("captain kael")) {
    state.activePersonaId = "captain-kael";
    const np = NPC_PERSONAS["captain-kael"];
    const reply = `${interruptPrefix}${np.greeting}`;
    state.history.push({ type: "turn", persona: np.id, user: input, npc: reply });
    return { persona: np, reply, roll: null, action: "SWITCH_PERSONA", state };
  }

  let roll = null;
  let action = "DIALOGUE";
  let reply = "";

  // Optional live Gemini 2.5 Flash improvising for Track 2 open-ended speech
  if (apiKey && typeof fetchImpl === "function") {
    try {
      const prompt = [
        `You are ${persona.name}, ${persona.role}. Personality: ${persona.mood}.`,
        `Current game state: credits=${state.credits}, stage=${state.questStage}, inventory=${state.inventory.join(", ")}.`,
        `Reply in <= 45 spoken words with vivid voice-first NPC flair and clear next choice. No markdown.`,
        `Caller said: "${input}"`,
      ].join("\n");
      const resp = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
        }
      );
      if (resp.ok) {
        const json = await resp.json();
        const candidate = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (candidate) {
          reply = sanitizeSpokenReply(interruptPrefix + candidate);
        }
      }
    } catch {
      // Fall through cleanly to deterministic voice RPG engine
    }
  }

  if (!reply) {
    const repBonus = Math.floor((state.reputation[persona.id] || 0) / 2);
    if (lower.includes("transponder") || lower.includes("clearance") || lower.includes("persuade") || lower.includes("code")) {
      roll = deterministicD20(`${state.callSid}:${state.turnCount}:${input}`, repBonus);
      if (roll.total >= 10) {
        state.reputation[persona.id] += 2;
        state.questStage = "BEACON_BAY_UNLOCKED";
        if (!state.discoveredClues.includes("Reactor-Frequency-77")) {
          state.discoveredClues.push("Reactor-Frequency-77");
        }
        action = "SKILL_CHECK_PASS";
        reply = `${interruptPrefix}Roll ${roll.total} against clearance lock! ${persona.name} drops the blast shield: Bay 7 is open. Tune your relay to Reactor Frequency 77, and press 2 if you dare wake Oracle Nyx.`;
      } else {
        state.hullIntegrity = Math.max(20, state.hullIntegrity - 10);
        action = "SKILL_CHECK_FAIL";
        reply = `${interruptPrefix}Roll ${roll.total}—too low! ${persona.name} triggers a warning pulse, trimming your shield to ${state.hullIntegrity}%. Offer credits, show your Transponder Key, or press 3 for Broker Vex.`;
      }
    } else if (lower.includes("buy") || lower.includes("fuel") || lower.includes("trade") || lower.includes("bribe") || lower.includes("credit")) {
      if (state.credits >= 50) {
        state.credits -= 50;
        if (!state.inventory.includes("Cryo-Cell")) {
          state.inventory.push("Cryo-Cell");
        }
        state.reputation["broker-vex"] += 2;
        action = "ITEM_ACQUIRED";
        reply = `${interruptPrefix}Fifty credits locked in. I slipped a military Cryo-Cell into your satchel—you have ${state.credits} credits left. Take it to Oracle Nyx on channel 2 before patrol sweeps back.`;
      } else {
        action = "INSUFFICIENT_CREDITS";
        reply = `${interruptPrefix}You're short on coin—only ${state.credits} credits left. Run a scan at Dock 9 or talk to Captain Kael on channel 1 for salvage clearance.`;
      }
    } else if (lower.includes("anomaly") || lower.includes("fate") || lower.includes("beacon") || lower.includes("cryo") || lower.includes("crystal")) {
      if (state.inventory.includes("Cryo-Cell")) {
        state.questStage = "QUEST_VICTORY";
        state.reputation["oracle-nyx"] += 5;
        action = "QUEST_COMPLETE";
        reply = `${interruptPrefix}The Cryo-Cell ignites the Void Beacon! Time stabilizes across Orbital Dock 9. Mission complete—all three factions salute your callsign.`;
      } else {
        roll = deterministicD20(`${state.callSid}:lore:${state.turnCount}`, 1);
        if (!state.discoveredClues.includes("Void-Rift-Signature")) {
          state.discoveredClues.push("Void-Rift-Signature");
        }
        action = "CLUE_REVEALED";
        reply = `${interruptPrefix}Dice echo ${roll.total}. The beacon is starving for a Cryo-Cell. Press 3 to bargain with Broker Vex while you still hold ${state.credits} credits.`;
      }
    } else if (lower.includes("inventory") || lower.includes("status") || lower.includes("pack")) {
      action = "STATUS_REPORT";
      reply = `${interruptPrefix}Manifest check: ${state.credits} credits, ${state.hullIntegrity}% shield, stage ${state.questStage}, carrying ${state.inventory.join(", ")}.`;
    } else {
      action = "ROLEPLAY_HINT";
      reply = `${interruptPrefix}${persona.name} leans closer to the mic: Make your move—ask about transponder clearance, trade credits for a Cryo-Cell, or press 1, 2, or 3 to switch characters.`;
    }
  }

  state.history.push({ type: "turn", persona: persona.id, action, user: input, npc: reply, roll });
  return { persona, reply, roll, action, state };
}
