#!/usr/bin/env node
/**
 * MCP Poker Server
 *
 * Entry point — initializes the MCP server and registers all tools.
 * Tool implementations live in src/tools/*.ts
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { getDb } from "./db/schema.js";
import { registerImportTools } from "./tools/import.js";
import { registerPlayerTools } from "./tools/player.js";
import { registerRecommendTools } from "./tools/recommend.js";
import { registerHistoryTools } from "./tools/history.js";
import { registerGuideTool } from "./tools/guide.js";

// ── Initialize ──────────────────────────────────────────────────────

const server = new McpServer({
  name: "mcp-poker",
  version: "1.0.0",
});

// Ensure DB is initialized
getDb();

// ── Register Tools ──────────────────────────────────────────────────

registerImportTools(server);      // import_pokernow_log, set_hero, set_player_alias, add_player_note
registerPlayerTools(server);      // get_player_stats, get_player_tendencies, get_player_profile, list_players
registerRecommendTools(server);   // recommend_action
registerHistoryTools(server);     // search_hands, analyze_hand, get_session_summary, list_sessions
registerGuideTool(server);        // get_tool_guide

// ── Start Server ────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("MCP Poker server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
