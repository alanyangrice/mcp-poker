/**
 * Tools for searching and reviewing hand history and sessions.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import * as queries from "../db/queries.js";
import * as postflop from "../gto/postflop.js";

export function registerHistoryTools(server: McpServer): void {

  server.tool(
    "search_hands",
    "Search through hand history with filters like player, position, pot size, etc.",
    {
      player_pokernow_id: z.string().optional().describe("Filter by player PokerNow ID"),
      session_id: z.number().optional().describe("Filter by session ID"),
      min_pot_bb: z.number().optional().describe("Minimum pot size in big blinds"),
      street_reached: z.string().optional().describe("Minimum street reached: flop, turn, or river"),
      position: z.string().optional().describe("Filter by position (e.g., BTN, CO)"),
      limit: z.number().optional().describe("Max results (default 50)"),
    },
    async (params) => {
      try {
        const hands = queries.searchHands(params);
        if (hands.length === 0) {
          return { content: [{ type: "text" as const, text: "No hands found matching criteria." }] };
        }

        const lines = [`## Found ${hands.length} hands\n`];
        for (const h of hands) {
          const potBB = h.big_blind > 0 ? Math.round(h.pot / h.big_blind) : h.pot;
          const board = [
            h.flop_cards ? JSON.parse(h.flop_cards).join(" ") : "",
            h.turn_card ?? "",
            h.river_card ?? "",
          ].filter(Boolean).join(" | ");
          lines.push(`- **Hand #${h.hand_number}** (ID: ${h.hand_id}) — ${h.table_size} players, pot: ${potBB}BB${board ? `, board: ${board}` : ""}`);
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "analyze_hand",
    "Deep analysis of a specific hand from history. Shows all actions, board textures, and evaluates decisions.",
    {
      hand_id: z.number().describe("The database hand ID (from search_hands results)"),
    },
    async ({ hand_id }) => {
      try {
        const details = queries.getHandDetails(hand_id);
        if (!details) {
          return { content: [{ type: "text" as const, text: `Hand ${hand_id} not found.` }] };
        }

        const { hand, players, actions } = details;
        const lines: string[] = [];

        lines.push(`## Hand #${hand.hand_number}`);
        lines.push(`Table Size: ${hand.table_size} | Blinds: ${hand.small_blind}/${hand.big_blind} | Pot: ${hand.pot}`);
        lines.push(``);

        lines.push(`### Players`);
        for (const p of players) {
          const cards = p.hole_cards ? JSON.parse(p.hole_cards).join("") : "unknown";
          const result = p.net_result_bb > 0 ? `+${p.net_result_bb}BB` : `${p.net_result_bb}BB`;
          lines.push(`- **${p.display_name}** (${p.position}) — Stack: ${p.stack}, Cards: ${cards}, Result: ${result}`);
        }

        lines.push(``);
        lines.push(`### Board`);
        const boardCards: string[] = [];
        if (hand.flop_cards) {
          const flop = JSON.parse(hand.flop_cards);
          boardCards.push(...flop);
          lines.push(`Flop: ${flop.join(" ")}`);
        }
        if (hand.turn_card) {
          boardCards.push(hand.turn_card);
          lines.push(`Turn: ${hand.turn_card}`);
        }
        if (hand.river_card) {
          boardCards.push(hand.river_card);
          lines.push(`River: ${hand.river_card}`);
        }

        if (boardCards.length >= 3) {
          const texture = postflop.analyzeBoardTexture(boardCards);
          lines.push(`Texture: ${texture.description}`);
        }

        lines.push(``);
        lines.push(`### Action`);
        let currentStreet = "";
        for (const a of actions) {
          if (a.street !== currentStreet) {
            currentStreet = a.street;
            lines.push(`\n**${currentStreet.charAt(0).toUpperCase() + currentStreet.slice(1)}**`);
          }
          const amountStr = a.amount > 0 ? ` ${a.amount} (${a.amount_bb.toFixed(1)}BB)` : "";
          const allIn = a.is_all_in ? " **ALL IN**" : "";
          lines.push(`  ${a.display_name}: ${a.action}${amountStr}${allIn}`);
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "get_session_summary",
    "Get a summary of a poker session including player results and biggest pots.",
    {
      session_id: z.number().optional().describe("Session ID to summarize. If not provided, shows the most recent session."),
    },
    async ({ session_id }) => {
      try {
        let targetSessionId = session_id;

        if (!targetSessionId) {
          const recent = queries.getRecentSessions(1);
          if (recent.length === 0) {
            return { content: [{ type: "text" as const, text: "No sessions found. Import a PokerNow log first." }] };
          }
          targetSessionId = recent[0].id;
        }

        const summary = queries.getSessionSummary(targetSessionId!);
        if (!summary) {
          return { content: [{ type: "text" as const, text: `Session ${targetSessionId} not found.` }] };
        }

        const lines: string[] = [];
        lines.push(`## Session Summary`);
        lines.push(`File: ${summary.session.filename}`);
        lines.push(`Imported: ${summary.session.imported_at}`);
        lines.push(`Total Hands: ${summary.session.total_hands}`);
        lines.push(``);

        lines.push(`### Player Results`);
        for (const p of summary.player_results) {
          const profit = p.total_profit_bb > 0 ? `+${p.total_profit_bb}` : `${p.total_profit_bb}`;
          lines.push(`- **${p.display_name}**: ${profit} BB (${p.hands_played} hands, avg ${p.avg_profit_bb} BB/hand)`);
        }

        lines.push(``);
        lines.push(`### Biggest Pots`);
        for (const h of summary.biggest_pots) {
          const board = [
            h.flop_cards ? JSON.parse(h.flop_cards).join(" ") : "",
            h.turn_card ?? "",
            h.river_card ?? "",
          ].filter(Boolean).join(" | ");
          lines.push(`- Hand #${h.hand_number}: ${h.pot_bb}BB pot${board ? ` — Board: ${board}` : ""}`);
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "list_sessions",
    "List all imported poker sessions.",
    { limit: z.number().optional().describe("Max sessions to show (default 10)") },
    async ({ limit }) => {
      try {
        const sessions = queries.getRecentSessions(limit ?? 10);
        if (sessions.length === 0) {
          return { content: [{ type: "text" as const, text: "No sessions found. Import a PokerNow log first." }] };
        }

        const lines = [`## Recent Sessions\n`];
        for (const s of sessions) {
          lines.push(`- **Session #${s.id}** — ${s.filename} (${s.actual_hands} hands, imported ${s.imported_at})`);
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );
}
