/**
 * Tools for real-time coaching: action recommendations with real equity + exploit adjustments.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import * as queries from "../db/queries.js";
import * as preflop from "../gto/preflop-ranges.js";
import * as postflop from "../gto/postflop.js";
import * as exploit from "../gto/exploit.js";
import type { Position, Street } from "../types.js";

export function registerRecommendTools(server: McpServer): void {

  server.tool(
    "recommend_action",
    "Get a poker action recommendation using real Monte Carlo equity calculations, adjusted for villain tendencies. Describe the current game state. Works for both preflop and postflop, heads-up and multi-way.",
    {
      hero_cards: z.string().describe('Your hole cards, e.g. "AhKd" or "AsKs"'),
      hero_position: z.string().describe("Your position: UTG, UTG1, UTG2, MP, MP1, HJ, CO, BTN, SB, BB"),
      table_size: z.number().describe("Number of players at the table (2-10)"),
      street: z.string().describe("Current street: preflop, flop, turn, or river"),
      community_cards: z.string().optional().describe('Board cards, e.g. "Ah Kd 7c" (space-separated)'),
      pot_bb: z.number().optional().describe("Current pot size in big blinds"),
      facing_bet_bb: z.number().optional().describe("Size of bet you're facing in big blinds (0 if no bet)"),
      facing_raise: z.boolean().optional().describe("Whether you are facing a raise preflop"),
      raiser_position: z.string().optional().describe("Position of the raiser/opener, if applicable"),
      villain_pokernow_id: z.string().optional().describe("PokerNow ID of the main villain for exploit adjustments"),
      is_in_position: z.boolean().optional().describe("Whether you will act last on future streets"),
      is_aggressor: z.boolean().optional().describe("Whether you were the preflop aggressor"),
      action_description: z.string().optional().describe('Natural language description of what happened so far, e.g. "UTG opened 3x, HJ called"'),
      hero_stack_bb: z.number().optional().describe("Your stack size in big blinds"),
      num_players_in_hand: z.number().optional().describe("Number of players currently in the hand (including you). Critical for multi-way pots."),
      villain_range_tightness: z.number().optional().describe("Estimated villain range tightness (0.0 = any two cards, 1.0 = top 5%). Auto-estimated from stats if available."),
    },
    async (params) => {
      try {
        const heroCards = params.hero_cards.replace(/\s+/g, "");
        const heroPosition = params.hero_position.toUpperCase() as Position;
        const street = params.street.toLowerCase() as Street;

        const parts: string[] = [];

        // Get villain stats for exploit if available
        const villainStats = params.villain_pokernow_id
          ? queries.getPlayerStats(params.villain_pokernow_id)
          : null;

        // Estimate villain range tightness from their VPIP
        let villainTightness = params.villain_range_tightness ?? 0.0;
        if (villainTightness === 0.0 && villainStats && villainStats.total_hands >= 20) {
          villainTightness = Math.max(0, Math.min(1, 1 - (villainStats.vpip / 60)));
        }

        const numPlayersInHand = params.num_players_in_hand ?? 2;

        // ── Preflop ──
        if (street === "preflop") {
          const holeCards = preflop.parseHoleCards(heroCards);
          const normalized = preflop.normalizeHandNotation(heroCards);

          // Calculate real preflop equity
          const equityResult = await postflop.calculateEquity(
            holeCards, [], Math.max(1, numPlayersInHand - 1), 10000, [], villainTightness
          );

          if (!params.facing_raise) {
            const rfiAdvice = await preflop.getRFIAdvice(heroCards, heroPosition, params.table_size);

            parts.push(`## Preflop Analysis`);
            parts.push(`**Hand:** ${normalized} (${rfiAdvice.handStrength})`);
            parts.push(`**Equity:** ${pct(equityResult.equity)} vs ${numPlayersInHand - 1} opponent(s)`);
            parts.push(`**Position Threshold:** ${pct(rfiAdvice.equityThreshold)}`);
            parts.push(``);
            parts.push(`## Recommendation`);
            parts.push(`**Action:** ${rfiAdvice.action.toUpperCase()}`);
            parts.push(`**Reason:** ${rfiAdvice.reason}`);

            if (villainStats) {
              const adj = exploit.getPreflopExploit(rfiAdvice.action, villainStats, "rfi");
              if (adj) appendExploit(parts, adj);
            }
          } else {
            const raiserPos = (params.raiser_position?.toUpperCase() ?? "UTG") as Position;
            const advice = await preflop.getThreeBetAdvice(heroCards, heroPosition, raiserPos, params.table_size, villainTightness > 0 ? villainTightness : undefined);

            parts.push(`## Preflop Analysis`);
            parts.push(`**Hand:** ${normalized} (${advice.handStrength})`);
            parts.push(`**Equity vs ${raiserPos}'s range:** ${pct(advice.equity)}`);
            parts.push(`**3-Bet Threshold:** ${pct(advice.equityThreshold)}`);
            parts.push(``);
            parts.push(`## Recommendation`);
            parts.push(`**Action:** ${advice.action.toUpperCase()}`);
            parts.push(`**Reason:** ${advice.reason}`);

            if (numPlayersInHand > 2) {
              parts.push(``);
              parts.push(`### Multi-Way Note`);
              parts.push(`${numPlayersInHand} players in the hand. Tighten ranges — call more with speculative hands, 3-bet less as a bluff.`);
            }

            if (villainStats) {
              const adj = exploit.getPreflopExploit(advice.action, villainStats, "facing_open");
              if (adj) appendExploit(parts, adj);
            }
          }
        }

        // ── Postflop (real equity, multi-way aware) ──
        else {
          const communityCards = params.community_cards
            ? params.community_cards.split(/[\s,]+/).filter(Boolean)
            : [];
          const potBB = params.pot_bb ?? 6;
          const facingBetBB = params.facing_bet_bb ?? 0;
          const isInPosition = params.is_in_position ?? true;
          const isAggressor = params.is_aggressor ?? false;
          const holeCards = preflop.parseHoleCards(heroCards);

          const advice = await postflop.getPostflopAdvice(
            holeCards, communityCards, street, potBB, facingBetBB,
            numPlayersInHand, isInPosition, isAggressor, villainTightness
          );

          parts.push(`## Board Analysis`);
          parts.push(`**Board:** ${advice.boardTexture.description}`);
          parts.push(`**Players in Hand:** ${numPlayersInHand}${advice.isMultiWay ? " (MULTI-WAY)" : " (heads-up)"}`);
          parts.push(``);
          parts.push(`## Equity (Monte Carlo — ${advice.equity.simulations_run} simulations)`);
          parts.push(`**Your Equity:** ${pct(advice.equity.equity)} vs ${numPlayersInHand - 1} opponent(s)`);
          parts.push(`**Win Rate:** ${pct(advice.equity.win_rate)} | **Tie Rate:** ${pct(advice.equity.tie_rate)}`);
          if (Object.keys(advice.equity.hand_distribution).length > 0) {
            const dist = Object.entries(advice.equity.hand_distribution)
              .sort((a, b) => b[1] - a[1])
              .map(([hand, p]) => `${hand.replace(/_/g, " ")}: ${Math.round(p * 100)}%`)
              .join(", ");
            parts.push(`**Hand Distribution:** ${dist}`);
          }
          parts.push(``);
          parts.push(`## Recommendation`);
          parts.push(`**Action:** ${advice.action.toUpperCase()}${advice.sizing ? ` (${advice.sizing})` : ""}`);
          parts.push(`**Reason:** ${advice.reason}`);

          if (facingBetBB > 0) {
            const potOdds = facingBetBB / (potBB + facingBetBB);
            parts.push(`**Pot Odds:** ${pct(potOdds)} (need to call ${facingBetBB.toFixed(1)}BB into ${potBB.toFixed(1)}BB pot)`);
          }

          if (villainStats) {
            const adj = exploit.getPostflopExploit(advice.action, villainStats, street, facingBetBB > 0, isAggressor);
            if (adj) appendExploit(parts, adj);
          }
        }

        if (params.action_description) {
          parts.push(``);
          parts.push(`---`);
          parts.push(`*Context: ${params.action_description}*`);
        }

        return { content: [{ type: "text" as const, text: parts.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );
}

function pct(decimal: number): string {
  return `${Math.round(decimal * 1000) / 10}%`;
}

function appendExploit(parts: string[], adj: any): void {
  parts.push(``);
  parts.push(`## Exploit Adjustment`);
  parts.push(`**Adjusted Action:** ${adj.adjustedAction.toUpperCase()}`);
  parts.push(`**Reason:** ${adj.reason}`);
  parts.push(`**Leak:** ${adj.leak}`);
  parts.push(`**Confidence:** ${adj.confidence}`);
}
