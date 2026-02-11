/**
 * Tools for importing data: PokerNow CSV logs, hero setup, player aliases/notes.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

import * as queries from "../db/queries.js";
import type { ParsedPokerNowSession } from "../types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);

export function registerImportTools(server: McpServer): void {

  server.tool(
    "import_pokernow_log",
    "Import a PokerNow CSV hand history file. Parses all hands, players, and actions into the database.",
    {
      file_path: z.string().describe("Absolute path to the PokerNow CSV log file"),
    },
    async ({ file_path }) => {
      try {
        const resolvedPath = path.resolve(file_path);
        if (!fs.existsSync(resolvedPath)) {
          return { content: [{ type: "text" as const, text: `File not found: ${resolvedPath}` }] };
        }

        const pythonPath = path.resolve(__dirname, "../../.venv/bin/python");
        const pythonScript = path.resolve(__dirname, "../../python/parse_pokernow.py");

        const { stdout, stderr } = await execFileAsync(pythonPath, [pythonScript, resolvedPath]);
        if (stderr) console.error("Python parser stderr:", stderr);

        const parsed: ParsedPokerNowSession = JSON.parse(stdout);
        if ("error" in parsed) {
          return { content: [{ type: "text" as const, text: `Parser error: ${(parsed as any).error}` }] };
        }

        const result = queries.importSession(parsed);

        return {
          content: [{
            type: "text" as const,
            text: [
              `Successfully imported PokerNow log.`,
              `Session ID: ${result.sessionId}`,
              `Hands imported: ${result.handsImported}`,
              `Players found: ${result.playersUpserted}`,
              ``,
              `Players seen:`,
              ...parsed.session.players_seen.map((p) => `  - ${p.name} (ID: ${p.pokernow_id})`),
            ].join("\n"),
          }],
        };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Import failed: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "set_hero",
    "Set which player is 'you' (the hero) for hand analysis. Use the PokerNow ID.",
    { pokernow_id: z.string().describe("The PokerNow ID of the hero player") },
    async ({ pokernow_id }) => {
      try {
        queries.setHero(pokernow_id);
        const hero = queries.getHero();
        return { content: [{ type: "text" as const, text: `Hero set to: ${hero?.display_name} (ID: ${hero?.pokernow_id})` }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "set_player_alias",
    "Link two PokerNow player IDs as the same person. All stats will be merged under the target player.",
    {
      source_pokernow_id: z.string().describe("The PokerNow ID to merge FROM (the alias)"),
      target_pokernow_id: z.string().describe("The PokerNow ID to merge INTO (the canonical player)"),
    },
    async ({ source_pokernow_id, target_pokernow_id }) => {
      try {
        queries.mergePlayerAlias(source_pokernow_id, target_pokernow_id);
        return { content: [{ type: "text" as const, text: `Linked ${source_pokernow_id} as alias of ${target_pokernow_id}. Stats will now be merged.` }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "add_player_note",
    "Save a note about a player's tendencies, behavior, or tells.",
    {
      pokernow_id: z.string().describe("The PokerNow ID of the player"),
      note: z.string().describe('Free-text note, e.g. "Tilts after losing big pots"'),
    },
    async ({ pokernow_id, note }) => {
      try {
        queries.addPlayerNote(pokernow_id, note);
        return { content: [{ type: "text" as const, text: `Note saved for player ${pokernow_id}.` }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
    }
  );
}
