/**
 * Tool guide — returns comprehensive documentation for the LLM on all
 * available tools, their inputs, outputs, and how to use them together.
 * Includes concrete examples with realistic parameter values.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const TOOL_GUIDE = `
# MCP Poker Server — Tool Guide

You are connected to an MCP poker coaching server. You have 14 tools for
importing hand histories, analyzing player behavior, and making real-time
poker recommendations using Monte Carlo equity calculations.

All equity calculations use phevaluator + Monte Carlo simulation with real
card suits (flushes, flush draws, suited vs offsuit are all accounted for).

---

## DATA INPUT TOOLS

### import_pokernow_log
Import a PokerNow CSV hand history file into the database.
- **Input:** \`file_path\` (string, required) — absolute path to the CSV file
- **Output:** Session ID, hands imported count, list of players with IDs
- **When to use:** User provides a CSV file path or says "import my game log"

**Example call:**
\`\`\`
file_path: "/Users/alan/Downloads/poker_night_jan15.csv"
\`\`\`

**Example response:**
> Session ID: 3, Hands imported: 127, Players: Mike (abc123), Sarah (def456), Bob (ghi789)

---

### set_hero
Set which player is the user (hero).
- **Input:** \`pokernow_id\` (string, required)
- **When to use:** After importing, ask the user which player they are

**Example call:**
\`\`\`
pokernow_id: "abc123"
\`\`\`

---

### set_player_alias
Link two PokerNow IDs as the same person.
- **Input:** \`source_pokernow_id\` (string, required), \`target_pokernow_id\` (string, required)
- **When to use:** User says "Mike and BigMike are the same person"

**Example call:**
\`\`\`
source_pokernow_id: "xyz999"
target_pokernow_id: "abc123"
\`\`\`

---

### add_player_note
Save a free-text note about a player.
- **Input:** \`pokernow_id\` (string, required), \`note\` (string, required)

**Example call:**
\`\`\`
pokernow_id: "abc123"
note: "Tilts after losing big pots. Starts overbetting when frustrated."
\`\`\`

---

## PLAYER ANALYSIS TOOLS

### get_player_stats
Get full statistical breakdown for a player.
- **Input:** \`pokernow_id\` (string, required), \`last_n_hands\` (number, optional)
- **Output:** VPIP, PFR, 3-bet%, fold-to-3bet%, c-bet%, fold-to-cbet%, double barrel%, AF, WTSD%, W$SD%, check-raise%, total profit BB
- **When to use:** "What are Mike's stats?" or "How tight is Sarah?"

**Example call:**
\`\`\`
pokernow_id: "abc123"
last_n_hands: 100
\`\`\`

---

### get_player_tendencies
Natural-language analysis of a player's style, leaks, and how to exploit them.
- **Input:** \`pokernow_id\` (string, required), \`last_n_hands\` (number, optional)
- **Output:** Player type (TAG/LAG/Fish/Nit/Maniac), leak analysis, exploit recommendations, saved notes
- **When to use:** "How does Mike play?" or "What are his weaknesses?"

**Example call:**
\`\`\`
pokernow_id: "abc123"
\`\`\`

---

### get_player_profile
The most comprehensive player analysis. Use this for full scouting reports.
- **Input:** \`pokernow_id\` (string, required)
- **Output:** Everything from stats + tendencies, PLUS:
  - Stats by position (VPIP/PFR/profit for each seat)
  - Multi-way vs heads-up performance
  - Recent trends (last 50 hands vs overall)
  - Known showdown hands (cards they've revealed)
  - Biggest wins and losses
  - All saved notes
- **When to use:** "Tell me everything about Mike" or "Give me a full read on Sarah"

**Example call:**
\`\`\`
pokernow_id: "def456"
\`\`\`

---

### list_players
List all players in the database with their IDs.
- **Input:** none
- **Output:** Player names, PokerNow IDs, hero status, alias info
- **When to use:** Need to look up a player's ID before calling other tools

---

## LIVE COACHING TOOL

### recommend_action
The main coaching tool. Real Monte Carlo equity + exploit adjustments.

**Required inputs:**
- \`hero_cards\` (string) — your hole cards with suits, e.g. "AhKd"
- \`hero_position\` (string) — one of: UTG, UTG1, UTG2, MP, MP1, HJ, CO, BTN, SB, BB
- \`table_size\` (number) — players at the table, 2 to 10
- \`street\` (string) — "preflop", "flop", "turn", or "river"

**Optional inputs (provide as many as known for better advice):**
- \`community_cards\` (string) — board cards space-separated: "Ah Kd 7c"
- \`pot_bb\` (number) — pot size in big blinds
- \`facing_bet_bb\` (number) — bet facing in big blinds, 0 if none
- \`facing_raise\` (boolean) — true if facing a preflop raise
- \`raiser_position\` (string) — position of the raiser/opener
- \`villain_pokernow_id\` (string) — villain's ID for exploit adjustments
- \`is_in_position\` (boolean) — true if you act last postflop
- \`is_aggressor\` (boolean) — true if you were the preflop raiser
- \`num_players_in_hand\` (number) — CRITICAL for multi-way pots (3+)
- \`villain_range_tightness\` (number) — 0.0 = any two cards, 1.0 = top 5%
- \`action_description\` (string) — extra context in natural language
- \`hero_stack_bb\` (number) — your stack size in big blinds

**Output includes:** real equity %, win/tie rates, hand distribution, recommended action with sizing, exploit adjustments if villain data exists

---

**Example 1 — Preflop RFI (no one has entered the pot):**

User says: "I have pocket jacks on the button, 6-max table"

\`\`\`
hero_cards: "JhJd"
hero_position: "BTN"
table_size: 6
street: "preflop"
\`\`\`

---

**Example 2 — Preflop facing a raise:**

User says: "I have AK suited on the CO, UTG opened to 3bb, 8 players"

\`\`\`
hero_cards: "AhKh"
hero_position: "CO"
table_size: 8
street: "preflop"
facing_raise: true
raiser_position: "UTG"
action_description: "UTG opened to 3bb"
\`\`\`

---

**Example 3 — Postflop, heads-up, with exploit data:**

User says: "I have AhKd on a Qh 7d 2c flop, I opened preflop from CO, BB called, pot is 7bb. BB is Mike."

First call \`list_players\` to get Mike's ID, then:

\`\`\`
hero_cards: "AhKd"
hero_position: "CO"
table_size: 6
street: "flop"
community_cards: "Qh 7d 2c"
pot_bb: 7
facing_bet_bb: 0
is_in_position: true
is_aggressor: true
num_players_in_hand: 2
villain_pokernow_id: "abc123"
action_description: "I opened CO, BB called. Heads-up to flop."
\`\`\`

---

**Example 4 — Multi-way pot facing a bet:**

User says: "3 players to the flop, I have JTs on 9h 8d 2c, I'm on BTN, pot is 12bb, UTG bet 8bb"

\`\`\`
hero_cards: "JhTh"
hero_position: "BTN"
table_size: 6
street: "flop"
community_cards: "9h 8d 2c"
pot_bb: 12
facing_bet_bb: 8
is_in_position: true
is_aggressor: false
num_players_in_hand: 3
action_description: "UTG opened, MP called, I called on BTN. UTG bet 8bb on flop."
\`\`\`

---

**Example 5 — River decision:**

User says: "River is Qh, board is Ah Kd 7c 5s Qh, I have two pair AK, pot is 30bb, villain bets 22bb"

\`\`\`
hero_cards: "AdKc"
hero_position: "BTN"
table_size: 6
street: "river"
community_cards: "Ah Kd 7c 5s Qh"
pot_bb: 30
facing_bet_bb: 22
is_in_position: true
num_players_in_hand: 2
\`\`\`

---

## HAND HISTORY TOOLS

### search_hands
Search stored hand history with filters.
- **Inputs (all optional):** \`player_pokernow_id\`, \`session_id\`, \`min_pot_bb\`, \`street_reached\`, \`position\`, \`limit\`
- **Output:** List of hands with IDs, pot sizes, board cards

**Example — find big pots from last session:**
\`\`\`
session_id: 3
min_pot_bb: 20
\`\`\`

**Example — find hands where a player was on the button:**
\`\`\`
player_pokernow_id: "abc123"
position: "BTN"
limit: 10
\`\`\`

---

### analyze_hand
Deep replay of a specific hand.
- **Input:** \`hand_id\` (number, required) — get this from search_hands results
- **Output:** Full action replay by street, positions, stacks, hole cards, board texture

**Example call:**
\`\`\`
hand_id: 47
\`\`\`

---

### get_session_summary
Session results and highlights.
- **Input:** \`session_id\` (number, optional — defaults to most recent)
- **Output:** Player profit/loss leaderboard, biggest pots, hand count

**Example call:**
\`\`\`
session_id: 3
\`\`\`

---

### list_sessions
List all imported sessions.
- **Input:** \`limit\` (number, optional, default 10)

---

## TOOL GUIDE

### get_tool_guide
Returns this documentation.
- **Input:** none
- **When to use:** When you need to remember what tools are available

---

## COMMON WORKFLOWS

### Post-Session Review
1. \`import_pokernow_log\` with the CSV path
2. \`set_hero\` with the user's PokerNow ID
3. \`get_session_summary\` to see how everyone did
4. \`get_player_profile\` for a deep dive on any villain
5. \`search_hands\` + \`analyze_hand\` to review specific interesting hands

### Live Coaching
1. User describes a situation naturally
2. Extract from their description: hero cards, position, table size, street, board, pot, bets, players in hand
3. If they mention a villain by name, call \`list_players\` first to get the ID
4. Call \`recommend_action\` with as many parameters as possible
5. Present the equity, recommendation, and exploit adjustment

### Player Scouting
1. \`list_players\` to find the player's ID
2. \`get_player_profile\` for the comprehensive report
3. Summarize: player type, key stats, biggest leaks, and how to exploit them
`.trim();

export function registerGuideTool(server: McpServer): void {
  server.tool(
    "get_tool_guide",
    "Returns comprehensive documentation on all available tools — their inputs, outputs, example calls with realistic values, and common workflows. Call this if you need to understand what tools are available or how to call them.",
    {},
    async () => {
      return { content: [{ type: "text" as const, text: TOOL_GUIDE }] };
    }
  );
}
