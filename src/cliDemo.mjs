/**
 * Deterministic multi-turn Voice-First NPC quest playthrough demo.
 */
import {
  createCallQuestState,
  generateNpcReply,
  recordInterruption,
  switchPersonaByDtmf,
} from "./npcWorldEngine.mjs";

async function runCliWalkthrough() {
  const state = createCallQuestState("CA-CHRONO-DEMO-77");
  console.log("=== ChronoQuest NPC: Twilio ConversationRelay Multi-Persona Quest Demo ===");

  const t1 = await generateNpcReply(state, "Requesting transponder clearance at Dock 9");
  console.log(`[1] (${t1.persona.name}) -> ${t1.reply}`);

  const dtmf3 = switchPersonaByDtmf(state, "3");
  console.log(`[2] DTMF 3 -> ${dtmf3.reply}`);

  const t2 = await generateNpcReply(state, "I want to buy fuel cryo with credits");
  console.log(`[3] (${t2.persona.name}) -> ${t2.reply}`);

  recordInterruption(state, "Fifty credits locked in—");
  const dtmf2 = switchPersonaByDtmf(state, "2");
  console.log(`[4] Interrupted + DTMF 2 -> ${dtmf2.reply}`);

  const t3 = await generateNpcReply(state, "Channel the cryo beacon and seal the anomaly!");
  console.log(`[5] (${t3.persona.name}) -> ${t3.reply}`);
  console.log("=== FINAL QUEST STATE ===", JSON.stringify({
    stage: state.questStage,
    credits: state.credits,
    inventory: state.inventory,
    interruptions: state.interruptionCount,
    reputation: state.reputation,
  }));
}

runCliWalkthrough();
