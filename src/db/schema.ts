import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../../data/poker.db");

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!_db) {
    _db = new Database(DB_PATH);
    _db.pragma("journal_mode = WAL");
    _db.pragma("foreign_keys = ON");
    runMigrations(_db);
  }
  return _db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    -- Players table: keyed by PokerNow ID, name stored separately
    CREATE TABLE IF NOT EXISTS players (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pokernow_id TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      canonical_id INTEGER REFERENCES players(id) ON DELETE SET NULL,
      notes TEXT,
      is_hero INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Sessions (one per imported CSV)
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      imported_at TEXT NOT NULL DEFAULT (datetime('now')),
      total_hands INTEGER NOT NULL DEFAULT 0,
      game_type TEXT NOT NULL DEFAULT 'NL Holdem'
    );

    -- Hands
    CREATE TABLE IF NOT EXISTS hands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      hand_number TEXT NOT NULL,
      timestamp TEXT,
      table_size INTEGER NOT NULL,
      dealer_player_id INTEGER REFERENCES players(id),
      small_blind REAL NOT NULL,
      big_blind REAL NOT NULL,
      ante REAL NOT NULL DEFAULT 0,
      pot REAL NOT NULL DEFAULT 0,
      flop_cards TEXT,
      turn_card TEXT,
      river_card TEXT
    );

    -- Players in each hand (with position, stack, cards, result)
    CREATE TABLE IF NOT EXISTS hand_players (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hand_id INTEGER NOT NULL REFERENCES hands(id) ON DELETE CASCADE,
      player_id INTEGER NOT NULL REFERENCES players(id),
      position TEXT NOT NULL,
      stack REAL NOT NULL DEFAULT 0,
      hole_cards TEXT,
      net_result_bb REAL NOT NULL DEFAULT 0
    );

    -- Actions within each hand
    CREATE TABLE IF NOT EXISTS hand_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hand_id INTEGER NOT NULL REFERENCES hands(id) ON DELETE CASCADE,
      player_id INTEGER NOT NULL REFERENCES players(id),
      street TEXT NOT NULL CHECK(street IN ('preflop','flop','turn','river')),
      action TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      amount_bb REAL NOT NULL DEFAULT 0,
      is_all_in INTEGER NOT NULL DEFAULT 0,
      sequence INTEGER NOT NULL DEFAULT 0
    );

    -- Player notes (separate from the notes column on players, for timestamped observations)
    CREATE TABLE IF NOT EXISTS player_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Indexes for common queries
    CREATE INDEX IF NOT EXISTS idx_hand_actions_hand ON hand_actions(hand_id);
    CREATE INDEX IF NOT EXISTS idx_hand_actions_player ON hand_actions(player_id);
    CREATE INDEX IF NOT EXISTS idx_hand_players_hand ON hand_players(hand_id);
    CREATE INDEX IF NOT EXISTS idx_hand_players_player ON hand_players(player_id);
    CREATE INDEX IF NOT EXISTS idx_hands_session ON hands(session_id);
    CREATE INDEX IF NOT EXISTS idx_players_canonical ON players(canonical_id);
    CREATE INDEX IF NOT EXISTS idx_players_pokernow ON players(pokernow_id);
  `);
}
