/**
 * Tools for querying player data: stats, tendencies, full profiles.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import * as queries from "../db/queries.js";
import * as exploit from "../gto/exploit.js";

export function registerPlayerTools(server: McpServer): void {

  server.tool(
    "get_player_stats",
    "Get comprehensive statistics for a player including VPIP, PFR, 3-bet, c-bet, aggression, WTSD, and more.",
    {
      pokernow_id: z.string().describe("The PokerNow ID of the player"),
      last_n_hands: z.number().optional().describe("Only consider the last N hands (optional, default: all hands)"),
    },
    async ({ pokernow_id, last_n_hands }) => {
      try {
        const stats = queries.getPlayerStats(pokernow_id, last_n_hands);
        if (!stats) {
          return { content: [{ type: "text" as const, text: `Player ${pokernow_id} not found.` }] };
        }

        const lines = [
          `## Player Stats: ${stats.display_name}`,
          `Total Hands: ${stats.total_hands}`,
          ``,
          `### Preflop`,
          `VPIP: ${stats.vpip}% | PFR: ${stats.pfr}% | 3-Bet: ${stats.three_bet}% | 4-Bet: ${stats.four_bet}%`,
          `Fold to PFR: ${stats.fold_to_pfr}% | Fold to 3-Bet: ${stats.fold_to_three_bet}%`,
          ``,
          `### Postflop`,
          `C-Bet: ${stats.c_bet}% | Fold to C-Bet: ${stats.fold_to_c_bet}%`,
          `Double Barrel: ${stats.double_barrel}% | Fold to Double Barrel: ${stats.fold_to_double_barrel}%`,
          `Triple Barrel: ${stats.triple_barrel}% | Fold to Triple Barrel: ${stats.fold_to_triple_barrel}%`,
          `Aggression Factor: ${stats.aggression_factor} | Check-Raise: ${stats.check_raise}%`,
          ``,
          `### Showdown`,
          `WTSD: ${stats.wtsd}% | W$SD: ${stats.wsd}%`,
          ``,
          `### Profitability`,
          `Total Profit: ${stats.total_profit_bb} BB | Avg Won: ${stats.avg_pot_won_bb} BB | Avg Lost: ${stats.avg_pot_lost_bb} BB`,
        ];

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "get_player_tendencies",
    "Get a natural-language analysis of a player's style, leaks, and how to exploit them.",
    {
      pokernow_id: z.string().describe("The PokerNow ID of the player"),
      last_n_hands: z.number().optional().describe("Only consider the last N hands"),
    },
    async ({ pokernow_id, last_n_hands }) => {
      try {
        const stats = queries.getPlayerStats(pokernow_id, last_n_hands);
        if (!stats) {
          return { content: [{ type: "text" as const, text: `Player ${pokernow_id} not found.` }] };
        }

        const notes = queries.getPlayerNotes(pokernow_id);
        let analysis = exploit.describeTendencies(stats);

        if (notes.length > 0) {
          analysis += "\n\n### Notes\n";
          analysis += notes.map((n) => `- ${n.note} (${n.created_at})`).join("\n");
        }

        return { content: [{ type: "text" as const, text: analysis }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "get_player_profile",
    "Get a comprehensive behavioral profile for a player. Includes overall stats, positional breakdowns, multi-way vs heads-up performance, recent trends, showdown hands, biggest wins/losses, and notes. Use this to give the user a full picture of how a player behaves.",
    {
      pokernow_id: z.string().describe("The PokerNow ID of the player"),
    },
    async ({ pokernow_id }) => {
      try {
        const profile = queries.getPlayerProfile(pokernow_id);
        if (!profile) {
          return { content: [{ type: "text" as const, text: `Player ${pokernow_id} not found.` }] };
        }

        const s = profile.overall_stats;
        const lines: string[] = [];

        lines.push(`# Player Profile: ${profile.display_name}`);
        lines.push(`**PokerNow ID:** \`${profile.pokernow_id}\``);
        lines.push(`**Total Hands:** ${profile.total_hands} across ${profile.total_sessions} sessions`);
        lines.push(`**Total Profit:** ${s.total_profit_bb > 0 ? "+" : ""}${s.total_profit_bb} BB`);
        lines.push(``);

        // Player type + tendencies
        lines.push(`## Player Type & Tendencies`);
        lines.push(exploit.describeTendencies(s));
        lines.push(``);

        // Overall stats table
        lines.push(`## Overall Stats`);
        lines.push(`| Stat | Value | Stat | Value |`);
        lines.push(`|------|-------|------|-------|`);
        lines.push(`| VPIP | ${s.vpip}% | PFR | ${s.pfr}% |`);
        lines.push(`| 3-Bet | ${s.three_bet}% | Fold to 3-Bet | ${s.fold_to_three_bet}% |`);
        lines.push(`| C-Bet | ${s.c_bet}% | Fold to C-Bet | ${s.fold_to_c_bet}% |`);
        lines.push(`| Double Barrel | ${s.double_barrel}% | Aggression | ${s.aggression_factor} |`);
        lines.push(`| WTSD | ${s.wtsd}% | W$SD | ${s.wsd}% |`);
        lines.push(`| Check-Raise | ${s.check_raise}% | | |`);
        lines.push(``);

        // Positional breakdown
        if (profile.positional_stats.length > 0) {
          lines.push(`## Stats by Position`);
          lines.push(`| Position | Hands | VPIP | PFR | Profit (BB) |`);
          lines.push(`|----------|-------|------|-----|-------------|`);
          for (const ps of profile.positional_stats) {
            lines.push(`| ${ps.position} | ${ps.hands} | ${ps.vpip}% | ${ps.pfr}% | ${ps.profit_bb > 0 ? "+" : ""}${ps.profit_bb} |`);
          }
          lines.push(``);
        }

        // Multi-way vs heads-up
        if (profile.multiway_stats) {
          const mw = profile.multiway_stats;
          lines.push(`## Multi-Way vs Heads-Up`);
          lines.push(`| Metric | Multi-Way (3+) | Heads-Up |`);
          lines.push(`|--------|---------------|----------|`);
          lines.push(`| Hands | ${mw.multiway_hands} | ${mw.headsup_hands} |`);
          lines.push(`| Profit | ${mw.multiway_profit_bb > 0 ? "+" : ""}${mw.multiway_profit_bb} BB | ${mw.headsup_profit_bb > 0 ? "+" : ""}${mw.headsup_profit_bb} BB |`);
          lines.push(`| WTSD | ${mw.multiway_wtsd}% | ${mw.headsup_wtsd}% |`);
          lines.push(``);
        }

        // Trends
        if (profile.trends) {
          lines.push(`## Recent Trends (Last 50 Hands vs Overall)`);
          lines.push(profile.trends.trend_description);
          lines.push(``);
        }

        // Showdown hands
        if (profile.showdown_hands.length > 0) {
          lines.push(`## Known Holdings at Showdown`);
          for (const sh of profile.showdown_hands.slice(0, 10)) {
            const cards = JSON.parse(sh.hole_cards).join("");
            const result = sh.net_result_bb > 0 ? `+${sh.net_result_bb}BB` : `${sh.net_result_bb}BB`;
            lines.push(`- Hand #${sh.hand_number} (${sh.position}): **${cards}** → ${result}`);
          }
          lines.push(``);
        }

        // Biggest wins/losses
        if (profile.biggest_wins.length > 0) {
          lines.push(`## Biggest Wins`);
          for (const w of profile.biggest_wins.slice(0, 5)) {
            lines.push(`- Hand #${w.hand_number} (${w.position}): +${w.net_result_bb}BB in a ${w.pot_bb}BB pot`);
          }
          lines.push(``);
        }
        if (profile.biggest_losses.length > 0) {
          lines.push(`## Biggest Losses`);
          for (const l of profile.biggest_losses.slice(0, 5)) {
            lines.push(`- Hand #${l.hand_number} (${l.position}): ${l.net_result_bb}BB in a ${l.pot_bb}BB pot`);
          }
          lines.push(``);
        }

        // Notes
        if (profile.notes.length > 0) {
          lines.push(`## Notes`);
          for (const n of profile.notes) {
            lines.push(`- "${n.note}" *(${n.created_at})*`);
          }
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "list_players",
    "List all players in the database with their IDs and basic info.",
    {},
    async () => {
      try {
        const players = queries.getAllPlayers();
        if (players.length === 0) {
          return { content: [{ type: "text" as const, text: "No players in database. Import a PokerNow log first." }] };
        }

        const lines = [`## Players (${players.length} total)\n`];
        for (const p of players) {
          const heroTag = p.is_hero ? " ⭐ HERO" : "";
          const aliasTag = p.canonical_id ? ` (alias of #${p.canonical_id})` : "";
          lines.push(`- **${p.display_name}** — ID: \`${p.pokernow_id}\`${heroTag}${aliasTag}`);
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );
}
