// ── Core Types ──────────────────────────────────────────────────────

export interface Player {
  id: number;
  pokernow_id: string;
  display_name: string;
  canonical_id: number | null; // for future alias merging
  notes: string | null;
  created_at: string;
}

export interface Session {
  id: number;
  filename: string;
  imported_at: string;
  total_hands: number;
  game_type: string;
}

export interface Hand {
  id: number;
  session_id: number;
  hand_number: string;
  timestamp: string;
  table_size: number;
  dealer_player_id: number;
  small_blind: number;
  big_blind: number;
  ante: number;
  pot: number;
  flop_cards: string | null; // JSON array
  turn_card: string | null;
  river_card: string | null;
}

export interface HandPlayer {
  id: number;
  hand_id: number;
  player_id: number;
  position: string;
  stack: number;
  hole_cards: string | null; // JSON array
  net_result_bb: number;
}

export interface HandAction {
  id: number;
  hand_id: number;
  player_id: number;
  street: Street;
  action: ActionType;
  amount: number;
  amount_bb: number;
  is_all_in: boolean;
  sequence: number;
}

export type Street = "preflop" | "flop" | "turn" | "river";

export type ActionType =
  | "small_blind"
  | "big_blind"
  | "straddle"
  | "ante"
  | "fold"
  | "check"
  | "call"
  | "bet"
  | "raise";

// ── Stats Types ─────────────────────────────────────────────────────

export interface PlayerStats {
  player_id: number;
  display_name: string;
  total_hands: number;
  vpip: number; // %
  pfr: number; // %
  three_bet: number; // %
  four_bet: number; // %
  fold_to_three_bet: number; // %
  fold_to_pfr: number; // %
  c_bet: number; // %
  fold_to_c_bet: number; // %
  double_barrel: number; // %
  fold_to_double_barrel: number; // %
  triple_barrel: number; // %
  fold_to_triple_barrel: number; // %
  aggression_factor: number;
  wtsd: number; // % went to showdown
  wsd: number; // % won at showdown
  check_raise: number; // %
  avg_pot_won_bb: number;
  avg_pot_lost_bb: number;
  total_profit_bb: number;
}

// ── Parsed PokerNow Data (from Python parser) ───────────────────────

export interface ParsedPokerNowSession {
  hands: ParsedHand[];
  session: {
    filename: string;
    total_hands: number;
    players_seen: { pokernow_id: string; name: string }[];
  };
}

export interface ParsedHand {
  hand_number: string;
  timestamp: string;
  table_size: number;
  dealer_id: string;
  dealer_name: string;
  small_blind: number;
  big_blind: number;
  ante: number;
  players: ParsedPlayer[];
  hero_cards: string[];
  community_cards: {
    flop: string[];
    turn: string[];
    river: string[];
  };
  actions: ParsedAction[];
  results: ParsedResult[];
  pot: number;
  rabbit_cards: string[];
}

export interface ParsedPlayer {
  pokernow_id: string;
  name: string;
  stack: number;
  position: string;
}

export interface ParsedAction {
  street: string;
  player_name: string;
  player_id: string;
  action: string;
  amount: number;
  is_all_in: boolean;
  sequence: number;
}

export interface ParsedResult {
  player_name: string;
  player_id: string;
  won: number;
  showed_cards: string[];
}

// ── GTO Types ───────────────────────────────────────────────────────

export type Position =
  | "UTG" | "UTG1" | "UTG2"
  | "MP" | "MP1"
  | "HJ" | "CO" | "BTN"
  | "SB" | "BB";

export type HandCategory = "premium" | "strong" | "playable" | "marginal" | "trash";

export type RangeAction = "raise" | "call" | "fold" | "3bet" | "4bet";

export interface GTORecommendation {
  gto_action: RangeAction;
  gto_reason: string;
  exploit_action: RangeAction | null;
  exploit_reason: string | null;
  hand_strength: HandCategory;
  equity_estimate: number | null;
}

// ── Game State (for live coaching) ──────────────────────────────────

export interface GameState {
  hero_cards: string[];
  hero_position: Position;
  table_size: number;
  small_blind: number;
  big_blind: number;
  pot: number;
  street: Street;
  community_cards: string[];
  actions_so_far: {
    player_name: string;
    position: Position;
    action: ActionType;
    amount: number;
  }[];
  villain_ids?: string[]; // PokerNow IDs for exploit lookups
  hero_stack?: number;
}
