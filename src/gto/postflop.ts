/**
 * Postflop Engine
 *
 * Uses real Monte Carlo equity calculations (via Python phevaluator)
 * combined with board texture analysis for postflop advice.
 * Handles multi-way pots — adjusts strategy when 3+ players are in the hand.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import { fileURLToPath } from "url";
import type { Street } from "../types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);

// ── Equity Calculator (calls Python) ────────────────────────────────

export interface EquityResult {
  equity: number;
  win_rate: number;
  tie_rate: number;
  simulations_run: number;
  hand_distribution: Record<string, number>;
}

/**
 * Calculate real equity using Monte Carlo simulation via Python.
 */
export async function calculateEquity(
  heroCards: string[],
  communityCards: string[],
  numOpponents: number,
  numSimulations: number = 10000,
  deadCards: string[] = [],
  villainRangeTightness: number = 0.0
): Promise<EquityResult> {
  const pythonPath = path.resolve(__dirname, "../../.venv/bin/python");
  const scriptPath = path.resolve(__dirname, "../../python/equity_calculator.py");

  const input = JSON.stringify({
    hero_cards: heroCards,
    community_cards: communityCards,
    num_opponents: numOpponents,
    num_simulations: numSimulations,
    dead_cards: deadCards,
    villain_range_tightness: villainRangeTightness,
  });

  try {
    const { stdout } = await execFileAsync(pythonPath, [scriptPath, input]);
    return JSON.parse(stdout);
  } catch (err: any) {
    console.error("Equity calculation failed:", err.message);
    // Return a fallback estimate
    return {
      equity: estimateFallbackEquity(heroCards, communityCards, numOpponents),
      win_rate: 0,
      tie_rate: 0,
      simulations_run: 0,
      hand_distribution: {},
    };
  }
}

/**
 * Very rough fallback equity when Python is unavailable.
 */
function estimateFallbackEquity(
  _heroCards: string[],
  _communityCards: string[],
  numOpponents: number
): number {
  // Against random hands, base equity is ~1/(numOpponents+1)
  return 1 / (numOpponents + 1);
}

// ── Board Texture Analysis ──────────────────────────────────────────

export interface BoardTexture {
  wetness: "dry" | "medium" | "wet";
  isMonotone: boolean;
  isTwoTone: boolean;
  isRainbow: boolean;
  isPaired: boolean;
  isTrips: boolean;
  hasHighCards: boolean;
  isConnected: boolean;
  hasStraightDraw: boolean;
  hasFlushDraw: boolean;
  highCard: string;
  description: string;
}

const RANK_VALUES: Record<string, number> = {
  A: 14, K: 13, Q: 12, J: 11, T: 10,
  "9": 9, "8": 8, "7": 7, "6": 6, "5": 5, "4": 4, "3": 3, "2": 2,
};

function parseCard(card: string): { rank: string; suit: string; value: number } {
  const rank = card[0];
  const suit = card[1];
  return { rank, suit, value: RANK_VALUES[rank] ?? 0 };
}

export function analyzeBoardTexture(communityCards: string[]): BoardTexture {
  if (communityCards.length === 0) {
    return {
      wetness: "dry", isMonotone: false, isTwoTone: false, isRainbow: true,
      isPaired: false, isTrips: false, hasHighCards: false, isConnected: false,
      hasStraightDraw: false, hasFlushDraw: false, highCard: "", description: "No board yet",
    };
  }

  const cards = communityCards.map(parseCard);
  const suits = cards.map((c) => c.suit);
  const values = cards.map((c) => c.value).sort((a, b) => b - a);
  const ranks = cards.map((c) => c.rank);

  const suitCounts = new Map<string, number>();
  for (const s of suits) suitCounts.set(s, (suitCounts.get(s) ?? 0) + 1);
  const maxSuitCount = Math.max(...suitCounts.values());

  const isMonotone = maxSuitCount >= 3 && communityCards.length >= 3;
  const isTwoTone = maxSuitCount === 2 && communityCards.length >= 3;
  const isRainbow = !isMonotone && !isTwoTone;
  const hasFlushDraw = maxSuitCount >= 2;

  const rankCounts = new Map<string, number>();
  for (const r of ranks) rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
  const maxRankCount = Math.max(...rankCounts.values());
  const isPaired = maxRankCount >= 2;
  const isTrips = maxRankCount >= 3;

  const uniqueValues = [...new Set(values)].sort((a, b) => a - b);
  let maxGapRun = 1, currentRun = 1;
  for (let i = 1; i < uniqueValues.length; i++) {
    if (uniqueValues[i] - uniqueValues[i - 1] <= 2) {
      currentRun++;
      maxGapRun = Math.max(maxGapRun, currentRun);
    } else {
      currentRun = 1;
    }
  }
  const isConnected = maxGapRun >= 3 || (uniqueValues.length >= 3 && uniqueValues[uniqueValues.length - 1] - uniqueValues[0] <= 4);
  const hasStraightDraw = maxGapRun >= 2;
  const hasHighCards = values.some((v) => v >= 12);

  let wetnessScore = 0;
  if (isMonotone) wetnessScore += 3;
  else if (isTwoTone) wetnessScore += 1;
  if (isConnected) wetnessScore += 2;
  else if (hasStraightDraw) wetnessScore += 1;
  if (!isPaired) wetnessScore += 1;

  const wetness: "dry" | "medium" | "wet" =
    wetnessScore <= 1 ? "dry" : wetnessScore <= 3 ? "medium" : "wet";

  const parts: string[] = [];
  if (isMonotone) parts.push("monotone");
  else if (isTwoTone) parts.push("two-tone");
  else parts.push("rainbow");
  if (isPaired) parts.push("paired");
  if (isConnected) parts.push("connected");
  if (hasHighCards) parts.push("high-card");
  parts.push(`(${wetness})`);

  const highCard = ranks[values.indexOf(Math.max(...values))];

  return {
    wetness, isMonotone, isTwoTone, isRainbow,
    isPaired, isTrips, hasHighCards, isConnected,
    hasStraightDraw, hasFlushDraw, highCard,
    description: communityCards.join(" ") + " — " + parts.join(", "),
  };
}

// ── Postflop Advice (equity-driven, multi-way aware) ────────────────

export interface PostflopAdvice {
  action: "bet" | "check" | "call" | "raise" | "fold";
  sizing?: string;
  reason: string;
  equity: EquityResult;
  boardTexture: BoardTexture;
  isMultiWay: boolean;
}

/**
 * Get postflop advice using REAL equity calculations.
 * Adjusts strategy for multi-way pots (3+ players).
 */
export async function getPostflopAdvice(
  holeCards: string[],
  communityCards: string[],
  street: Street,
  potBB: number,
  facingBetBB: number,
  numPlayersInHand: number,
  isInPosition: boolean,
  isAggressor: boolean,
  villainRangeTightness: number = 0.0
): Promise<PostflopAdvice> {
  const boardTexture = analyzeBoardTexture(communityCards);
  const numOpponents = Math.max(1, numPlayersInHand - 1);
  const isMultiWay = numPlayersInHand >= 3;

  // Calculate REAL equity via Monte Carlo
  const equity = await calculateEquity(
    holeCards,
    communityCards,
    numOpponents,
    10000, // simulations
    [],    // dead cards
    villainRangeTightness
  );

  // Facing a bet
  if (facingBetBB > 0) {
    return getFacingBetAdvice(equity, boardTexture, street, potBB, facingBetBB, numPlayersInHand, isInPosition, isMultiWay);
  }

  // We act first or checked to us
  return getActionAdvice(equity, boardTexture, street, potBB, numPlayersInHand, isInPosition, isAggressor, isMultiWay);
}

function getActionAdvice(
  equity: EquityResult,
  boardTexture: BoardTexture,
  street: Street,
  potBB: number,
  numPlayers: number,
  isInPosition: boolean,
  isAggressor: boolean,
  isMultiWay: boolean
): PostflopAdvice {
  const eq = equity.equity;

  // ── Multi-way adjustments ──
  // In multi-way pots: tighten up, don't bluff, value bet stronger
  if (isMultiWay) {
    // Strong equity in multi-way (>60% vs multiple opponents is very strong)
    if (eq >= 0.60) {
      const sizing = boardTexture.wetness === "wet" ? "66-80% pot" : "50-66% pot";
      return {
        action: "bet", sizing,
        reason: `Strong equity (${pctStr(eq)}) in a ${numPlayers}-way pot. Value bet — ${sizing}. Charge draws, build pot.`,
        equity, boardTexture, isMultiWay,
      };
    }

    // Decent equity multi-way (40-60%)
    if (eq >= 0.40) {
      if (isAggressor && street === "flop" && boardTexture.wetness === "dry") {
        return {
          action: "bet", sizing: "25-33% pot",
          reason: `Moderate equity (${pctStr(eq)}) as aggressor on dry board in ${numPlayers}-way pot. Small c-bet to take it down.`,
          equity, boardTexture, isMultiWay,
        };
      }
      return {
        action: "check",
        reason: `Moderate equity (${pctStr(eq)}) in ${numPlayers}-way pot. Check to control pot — too many opponents to bet thin.`,
        equity, boardTexture, isMultiWay,
      };
    }

    // Weak equity multi-way — never bluff
    if (eq >= 0.25) {
      return {
        action: "check",
        reason: `Below-average equity (${pctStr(eq)}) in ${numPlayers}-way pot. Check — bluffing into multiple players is -EV.`,
        equity, boardTexture, isMultiWay,
      };
    }

    return {
      action: "check",
      reason: `Weak equity (${pctStr(eq)}) multi-way. Check/fold. Do not bluff into ${numPlayers} players.`,
      equity, boardTexture, isMultiWay,
    };
  }

  // ── Heads-up logic ──
  // Very strong equity (>70%)
  if (eq >= 0.70) {
    const sizing = street === "river" ? "66-100% pot" : "50-75% pot";
    return {
      action: "bet", sizing,
      reason: `Strong equity (${pctStr(eq)}). Value bet — ${sizing}.`,
      equity, boardTexture, isMultiWay,
    };
  }

  // Good equity (55-70%)
  if (eq >= 0.55) {
    const sizing = boardTexture.wetness === "wet" ? "50-66% pot" : "33-50% pot";
    if (isAggressor || isInPosition) {
      return {
        action: "bet", sizing,
        reason: `Good equity (${pctStr(eq)})${isAggressor ? " as aggressor" : ""}${isInPosition ? " in position" : ""}. Bet ${sizing} for value and protection.`,
        equity, boardTexture, isMultiWay,
      };
    }
    return {
      action: "check",
      reason: `Good equity (${pctStr(eq)}) but out of position without initiative. Check to protect range; can call or check-raise.`,
      equity, boardTexture, isMultiWay,
    };
  }

  // Marginal equity (40-55%)
  if (eq >= 0.40) {
    if (isAggressor && street === "flop") {
      const sizing = boardTexture.wetness === "dry" ? "25-33% pot" : "50% pot";
      return {
        action: "bet", sizing,
        reason: `Marginal equity (${pctStr(eq)}) as aggressor. C-bet ${sizing} — ${boardTexture.wetness === "dry" ? "small on dry board" : "standard sizing"}.`,
        equity, boardTexture, isMultiWay,
      };
    }
    if (isInPosition) {
      return {
        action: "bet", sizing: "33% pot",
        reason: `Marginal equity (${pctStr(eq)}) in position. Small bet to get thin value or take it down.`,
        equity, boardTexture, isMultiWay,
      };
    }
    return {
      action: "check",
      reason: `Marginal equity (${pctStr(eq)}) out of position. Check to control pot.`,
      equity, boardTexture, isMultiWay,
    };
  }

  // Semi-bluff territory (25-40%)
  if (eq >= 0.25 && street !== "river") {
    if (isAggressor || isInPosition) {
      return {
        action: "bet", sizing: "50-66% pot",
        reason: `Semi-bluff territory (${pctStr(eq)}). Bet to apply pressure — still have equity to improve.`,
        equity, boardTexture, isMultiWay,
      };
    }
    return {
      action: "check",
      reason: `Drawing hand (${pctStr(eq)}). Check to see cheap cards; could check-raise as semi-bluff.`,
      equity, boardTexture, isMultiWay,
    };
  }

  // Weak / river with no equity
  if (isAggressor && street === "flop" && boardTexture.wetness === "dry" && boardTexture.hasHighCards) {
    return {
      action: "bet", sizing: "25-33% pot",
      reason: `Low equity (${pctStr(eq)}) but favorable bluff spot on dry high-card board as aggressor. Small c-bet.`,
      equity, boardTexture, isMultiWay,
    };
  }

  return {
    action: "check",
    reason: `Weak equity (${pctStr(eq)}). Check and give up.`,
    equity, boardTexture, isMultiWay,
  };
}

function getFacingBetAdvice(
  equity: EquityResult,
  boardTexture: BoardTexture,
  street: Street,
  potBB: number,
  facingBetBB: number,
  numPlayers: number,
  isInPosition: boolean,
  isMultiWay: boolean
): PostflopAdvice {
  const eq = equity.equity;
  const potOdds = facingBetBB / (potBB + facingBetBB);
  const relBetSize = facingBetBB / potBB;

  // ── Core decision: equity vs pot odds ──
  // If equity > pot odds, calling is +EV
  // But in multi-way, someone behind might raise, so need more margin

  const effectivePotOdds = isMultiWay
    ? potOdds * 1.15 // Need ~15% more equity multi-way (squeeze risk)
    : potOdds;

  // Very strong equity — raise for value
  if (eq >= 0.70) {
    return {
      action: "raise", sizing: "2.5-3x the bet",
      reason: `Strong equity (${pctStr(eq)}) facing a bet of ${facingBetBB.toFixed(1)}BB into ${potBB.toFixed(1)}BB pot. Raise for value.${isMultiWay ? ` (${numPlayers}-way pot — raise to isolate or build pot)` : ""}`,
      equity, boardTexture, isMultiWay,
    };
  }

  // Good equity and profitable call
  if (eq >= effectivePotOdds + 0.05) {
    // Consider raising as semi-bluff with good equity
    if (eq >= 0.50 && !isMultiWay && street !== "river") {
      return {
        action: "raise", sizing: "2.5-3x",
        reason: `Good equity (${pctStr(eq)}) vs pot odds (${pctStr(potOdds)}). Semi-bluff raise — strong equity + fold equity.`,
        equity, boardTexture, isMultiWay,
      };
    }
    return {
      action: "call",
      reason: `Equity (${pctStr(eq)}) exceeds pot odds (${pctStr(potOdds)}). Profitable call.${isMultiWay ? ` Careful in ${numPlayers}-way pot — someone may be stronger.` : ""}`,
      equity, boardTexture, isMultiWay,
    };
  }

  // Close to break-even — consider implied odds
  if (eq >= effectivePotOdds - 0.05 && street !== "river") {
    if (isInPosition) {
      return {
        action: "call",
        reason: `Equity (${pctStr(eq)}) is close to pot odds (${pctStr(potOdds)}). Call for implied odds — in position to extract value if you improve.`,
        equity, boardTexture, isMultiWay,
      };
    }
    return {
      action: "call",
      reason: `Equity (${pctStr(eq)}) is borderline vs pot odds (${pctStr(potOdds)}). Marginal call. ${isMultiWay ? "Tighter multi-way — lean toward fold." : "Implied odds might make this profitable."}`,
      equity, boardTexture, isMultiWay,
    };
  }

  // Not enough equity
  return {
    action: "fold",
    reason: `Equity (${pctStr(eq)}) is below pot odds (${pctStr(potOdds)}). ${facingBetBB.toFixed(1)}BB into ${potBB.toFixed(1)}BB — fold.${isMultiWay ? " Multi-way pot makes this even clearer." : ""}`,
    equity, boardTexture, isMultiWay,
  };
}

function pctStr(decimal: number): string {
  return `${Math.round(decimal * 1000) / 10}%`;
}
