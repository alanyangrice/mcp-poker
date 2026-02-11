/**
 * GTO Preflop Engine
 *
 * Uses real Monte Carlo equity calculations for preflop decisions.
 * Position and table-size adjustments are equity thresholds, not hardcoded hand lists.
 *
 * The key insight: whether to open, 3-bet, or fold is a function of
 * your hand's equity vs expected opponent ranges, adjusted by position.
 */

import type { Position, RangeAction, HandCategory } from "../types.js";
import { calculateEquity } from "./postflop.js";

// ── Constants ───────────────────────────────────────────────────────

const RANKS = ["A", "K", "Q", "J", "T", "9", "8", "7", "6", "5", "4", "3", "2"];

/**
 * Minimum equity thresholds for actions, by position and table format.
 * These are the equity vs a random hand that a starting hand needs to
 * justify the action. Derived from solver outputs and pot-odds math.
 *
 * Earlier position = tighter threshold (more players behind to act).
 * Later position = looser threshold (fewer players, more positional advantage).
 */
const RFI_EQUITY_THRESHOLDS: Record<string, Record<string, number>> = {
  // 2 players: heads-up
  heads_up: {
    BTN: 0.46,  // Open ~80% of hands
    BB: 0.52,   // Only defend strong vs open
  },
  // 3-6 players
  "6max": {
    UTG: 0.57,
    HJ: 0.54,
    CO: 0.52,
    BTN: 0.49,
    SB: 0.54,
  },
  // 7-10 players
  full_ring: {
    UTG: 0.60,
    UTG1: 0.59,
    UTG2: 0.57,
    MP: 0.56,
    MP1: 0.55,
    HJ: 0.54,
    CO: 0.52,
    BTN: 0.49,
    SB: 0.54,
  },
};

/**
 * Equity thresholds for 3-betting vs an open from different positions.
 * Higher threshold = need a stronger hand to 3-bet.
 */
const THREE_BET_EQUITY_THRESHOLDS: Record<string, number> = {
  UTG: 0.58,   // vs UTG open, need very strong to 3-bet
  UTG1: 0.57,
  UTG2: 0.56,
  MP: 0.55,
  MP1: 0.54,
  HJ: 0.53,
  CO: 0.52,
  BTN: 0.51,
  SB: 0.53,   // vs SB open, 3-bet wider from BB
};

/**
 * Equity threshold for calling (below 3-bet threshold, above fold threshold).
 * If equity is between call and 3-bet thresholds, flatting is the play.
 */
const CALL_EQUITY_THRESHOLDS: Record<string, number> = {
  UTG: 0.52,
  UTG1: 0.51,
  UTG2: 0.50,
  MP: 0.49,
  MP1: 0.48,
  HJ: 0.47,
  CO: 0.46,
  BTN: 0.44,
  SB: 0.47,
  BB: 0.40,   // BB gets a discount (already have money in)
};

// ── Hand Notation Helpers ───────────────────────────────────────────

/**
 * Normalize a hand like "AhKd" to "AKo" or "AhKh" to "AKs" or "AhAd" to "AA"
 */
export function normalizeHandNotation(hand: string): string {
  if (hand.length <= 3 && !hand.match(/[shdc]/)) return hand;

  const cards = hand.replace(/\s+/g, "").match(/([AKQJT2-9])([shdc])/gi);
  if (!cards || cards.length !== 2) return hand;

  let rank1 = cards[0][0].toUpperCase();
  let suit1 = cards[0][1].toLowerCase();
  let rank2 = cards[1][0].toUpperCase();
  let suit2 = cards[1][1].toLowerCase();

  const r1idx = RANKS.indexOf(rank1);
  const r2idx = RANKS.indexOf(rank2);

  if (r1idx > r2idx) {
    [rank1, rank2] = [rank2, rank1];
    [suit1, suit2] = [suit2, suit1];
  }

  if (rank1 === rank2) return `${rank1}${rank2}`;
  if (suit1 === suit2) return `${rank1}${rank2}s`;
  return `${rank1}${rank2}o`;
}

/**
 * Parse a hand string into two individual cards.
 * Handles: "AhKd", "Ah Kd", "AKo" (generates representative cards), "AKs"
 */
export function parseHoleCards(hand: string): [string, string] {
  const cleaned = hand.replace(/\s+/g, "");

  // Already has suits: "AhKd"
  const withSuits = cleaned.match(/([AKQJT2-9])([shdc])/gi);
  if (withSuits && withSuits.length === 2) {
    return [withSuits[0], withSuits[1]];
  }

  // Canonical notation: "AKo", "AKs", "AA"
  if (cleaned.length === 2) {
    // Pair: "AA" -> "Ah", "Ad"
    return [`${cleaned[0]}h`, `${cleaned[0]}d`];
  }
  if (cleaned.length === 3) {
    const r1 = cleaned[0];
    const r2 = cleaned[1];
    const suitedness = cleaned[2];
    if (suitedness === "s") {
      return [`${r1}h`, `${r2}h`]; // suited -> both hearts
    } else {
      return [`${r1}h`, `${r2}d`]; // offsuit -> hearts/diamonds
    }
  }

  // Fallback
  return [cleaned.slice(0, 2), cleaned.slice(2, 4)];
}

/**
 * Categorize hand strength by equity bucket.
 * Equity is calculated via Monte Carlo simulation — no hardcoded hand lists.
 */
export function categorizeHand(equity: number): HandCategory {
  if (equity >= 0.65) return "premium";
  if (equity >= 0.58) return "strong";
  if (equity >= 0.52) return "playable";
  if (equity >= 0.47) return "marginal";
  return "trash";
}

// ── Equity-Based Preflop Advice ─────────────────────────────────────

function getTableFormat(tableSize: number): string {
  if (tableSize <= 2) return "heads_up";
  if (tableSize <= 6) return "6max";
  return "full_ring";
}

export interface PreflopAdvice {
  action: RangeAction;
  reason: string;
  equity: number;
  equityThreshold: number;
  handStrength: HandCategory;
}

/**
 * Get RFI (Raise First In) advice using real equity calculations.
 * Compares hand equity vs the equity threshold for the position.
 */
export async function getRFIAdvice(
  hand: string,
  position: Position,
  tableSize: number
): Promise<PreflopAdvice> {
  const holeCards = parseHoleCards(hand);
  const normalized = normalizeHandNotation(hand);
  const format = getTableFormat(tableSize);

  // Calculate real equity vs 1 random opponent
  const equityResult = await calculateEquity(holeCards, [], 1, 5000);
  const eq = equityResult.equity;
  const handStrength = categorizeHand(eq);

  // Get threshold for this position
  const thresholds = RFI_EQUITY_THRESHOLDS[format] ?? {};
  const threshold = thresholds[position] ?? 0.55;

  if (eq >= threshold) {
    return {
      action: "raise",
      reason: `${normalized} has ${pct(eq)} equity (threshold for ${position} in ${formatName(format)}: ${pct(threshold)}). Open-raise to ~2.5-3x BB.`,
      equity: eq,
      equityThreshold: threshold,
      handStrength,
    };
  }

  // Close to threshold — marginal
  if (eq >= threshold - 0.03) {
    return {
      action: "fold",
      reason: `${normalized} has ${pct(eq)} equity — just below the ${pct(threshold)} threshold for ${position}. Marginal fold; could open in loose games.`,
      equity: eq,
      equityThreshold: threshold,
      handStrength,
    };
  }

  return {
    action: "fold",
    reason: `${normalized} has ${pct(eq)} equity — below the ${pct(threshold)} threshold for ${position} in ${formatName(format)}. Fold.`,
    equity: eq,
    equityThreshold: threshold,
    handStrength,
  };
}

/**
 * Get 3-bet advice using real equity vs the opener's estimated range.
 */
export async function getThreeBetAdvice(
  hand: string,
  heroPosition: Position,
  openerPosition: Position,
  tableSize: number,
  openerRangeTightness?: number
): Promise<PreflopAdvice> {
  const holeCards = parseHoleCards(hand);
  const normalized = normalizeHandNotation(hand);

  // Estimate opener's range tightness from their position
  // Earlier position = tighter range = higher tightness value
  const positionTightness: Record<string, number> = {
    UTG: 0.75, UTG1: 0.70, UTG2: 0.65,
    MP: 0.55, MP1: 0.50,
    HJ: 0.45, CO: 0.35, BTN: 0.25, SB: 0.40,
  };
  const tightness = openerRangeTightness ?? positionTightness[openerPosition] ?? 0.4;

  // Calculate equity vs the opener's estimated range
  const equityResult = await calculateEquity(holeCards, [], 1, 8000, [], tightness);
  const eq = equityResult.equity;
  const handStrength = categorizeHand(eq);

  const threeBetThreshold = THREE_BET_EQUITY_THRESHOLDS[openerPosition] ?? 0.54;
  const callThreshold = CALL_EQUITY_THRESHOLDS[heroPosition] ?? 0.46;

  if (eq >= threeBetThreshold) {
    return {
      action: "3bet",
      reason: `${normalized} has ${pct(eq)} equity vs ${openerPosition}'s range (est. top ${Math.round((1 - tightness) * 100)}%). Above the ${pct(threeBetThreshold)} 3-bet threshold. 3-bet to ~3x the open.`,
      equity: eq,
      equityThreshold: threeBetThreshold,
      handStrength,
    };
  }

  if (eq >= callThreshold) {
    return {
      action: "call",
      reason: `${normalized} has ${pct(eq)} equity vs ${openerPosition}'s range. Between call (${pct(callThreshold)}) and 3-bet (${pct(threeBetThreshold)}) thresholds. Call.`,
      equity: eq,
      equityThreshold: callThreshold,
      handStrength,
    };
  }

  return {
    action: "fold",
    reason: `${normalized} has ${pct(eq)} equity vs ${openerPosition}'s range — below the ${pct(callThreshold)} call threshold from ${heroPosition}. Fold.`,
    equity: eq,
    equityThreshold: callThreshold,
    handStrength,
  };
}

/**
 * Get 4-bet advice using real equity.
 */
export async function getFourBetAdvice(
  hand: string,
  heroPosition: Position,
  threeBetterPosition: Position
): Promise<PreflopAdvice> {
  const holeCards = parseHoleCards(hand);
  const normalized = normalizeHandNotation(hand);

  // 3-bettor has a tight range — calculate equity against that
  const equityResult = await calculateEquity(holeCards, [], 1, 8000, [], 0.75);
  const eq = equityResult.equity;
  const handStrength = categorizeHand(eq);

  // 4-bet threshold is high — you need strong equity vs a 3-bet range
  const fourBetThreshold = 0.55;
  const callThreshold = 0.48;

  if (eq >= fourBetThreshold) {
    return {
      action: "4bet",
      reason: `${normalized} has ${pct(eq)} equity vs ${threeBetterPosition}'s 3-bet range. ${eq >= 0.60 ? "4-bet for value." : "4-bet — strong enough to continue aggressively."}`,
      equity: eq,
      equityThreshold: fourBetThreshold,
      handStrength,
    };
  }

  if (eq >= callThreshold) {
    return {
      action: "call",
      reason: `${normalized} has ${pct(eq)} equity vs the 3-bet range. Call — strong enough to continue but 4-betting is marginal.`,
      equity: eq,
      equityThreshold: callThreshold,
      handStrength,
    };
  }

  return {
    action: "fold",
    reason: `${normalized} has ${pct(eq)} equity vs a 3-bet range — not enough to continue. Fold.`,
    equity: eq,
    equityThreshold: callThreshold,
    handStrength,
  };
}

// ── Helpers ─────────────────────────────────────────────────────────

function pct(decimal: number): string {
  return `${Math.round(decimal * 1000) / 10}%`;
}

function formatName(format: string): string {
  if (format === "heads_up") return "heads-up";
  if (format === "6max") return "6-max";
  return "full ring";
}
