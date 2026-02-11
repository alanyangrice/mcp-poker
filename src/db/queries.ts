import { getDb } from "./schema.js";
import type {
  ParsedPokerNowSession,
  ParsedHand,
  PlayerStats,
} from "../types.js";

// ── Player Operations ───────────────────────────────────────────────

export function upsertPlayer(pokernowId: string, displayName: string): number {
  const db = getDb();
  const existing = db
    .prepare("SELECT id, display_name FROM players WHERE pokernow_id = ?")
    .get(pokernowId) as { id: number; display_name: string } | undefined;

  if (existing) {
    // Update name if changed
    if (existing.display_name !== displayName) {
      db.prepare("UPDATE players SET display_name = ? WHERE id = ?").run(
        displayName,
        existing.id
      );
    }
    return existing.id;
  }

  const result = db
    .prepare(
      "INSERT INTO players (pokernow_id, display_name) VALUES (?, ?)"
    )
    .run(pokernowId, displayName);
  return result.lastInsertRowid as number;
}

export function setHero(pokernowId: string): void {
  const db = getDb();
  db.prepare("UPDATE players SET is_hero = 0").run();
  db.prepare("UPDATE players SET is_hero = 1 WHERE pokernow_id = ?").run(
    pokernowId
  );
}

export function getHero(): { id: number; pokernow_id: string; display_name: string } | undefined {
  const db = getDb();
  return db
    .prepare("SELECT id, pokernow_id, display_name FROM players WHERE is_hero = 1")
    .get() as { id: number; pokernow_id: string; display_name: string } | undefined;
}

export function mergePlayerAlias(sourceId: string, targetId: string): void {
  const db = getDb();
  const target = db
    .prepare("SELECT id FROM players WHERE pokernow_id = ?")
    .get(targetId) as { id: number } | undefined;
  if (!target) throw new Error(`Target player ${targetId} not found`);

  db.prepare(
    "UPDATE players SET canonical_id = ? WHERE pokernow_id = ?"
  ).run(target.id, sourceId);
}

export function addPlayerNote(pokernowId: string, note: string): void {
  const db = getDb();
  const player = db
    .prepare("SELECT id FROM players WHERE pokernow_id = ?")
    .get(pokernowId) as { id: number } | undefined;
  if (!player) throw new Error(`Player ${pokernowId} not found`);

  db.prepare(
    "INSERT INTO player_notes (player_id, note) VALUES (?, ?)"
  ).run(player.id, note);
}

export function getPlayerNotes(pokernowId: string): { note: string; created_at: string }[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT pn.note, pn.created_at 
       FROM player_notes pn 
       JOIN players p ON p.id = pn.player_id 
       WHERE p.pokernow_id = ? 
       ORDER BY pn.created_at DESC`
    )
    .all(pokernowId) as { note: string; created_at: string }[];
}

export function getAllPlayers(): {
  id: number;
  pokernow_id: string;
  display_name: string;
  is_hero: number;
  canonical_id: number | null;
  notes: string | null;
}[] {
  const db = getDb();
  return db
    .prepare(
      "SELECT id, pokernow_id, display_name, is_hero, canonical_id, notes FROM players ORDER BY display_name"
    )
    .all() as any[];
}

// ── Resolve canonical player ID (for alias support) ─────────────────

function resolvePlayerId(playerId: number): number {
  const db = getDb();
  const player = db
    .prepare("SELECT canonical_id FROM players WHERE id = ?")
    .get(playerId) as { canonical_id: number | null } | undefined;
  return player?.canonical_id ?? playerId;
}

function getPlayerIdsForCanonical(canonicalId: number): number[] {
  const db = getDb();
  const aliases = db
    .prepare(
      "SELECT id FROM players WHERE id = ? OR canonical_id = ?"
    )
    .all(canonicalId, canonicalId) as { id: number }[];
  return aliases.map((a) => a.id);
}

// ── Session & Hand Import ───────────────────────────────────────────

export function importSession(data: ParsedPokerNowSession): {
  sessionId: number;
  handsImported: number;
  playersUpserted: number;
} {
  const db = getDb();

  // Upsert all players first
  const playerIdMap = new Map<string, number>(); // pokernow_id -> db id
  for (const p of data.session.players_seen) {
    const dbId = upsertPlayer(p.pokernow_id, p.name);
    playerIdMap.set(p.pokernow_id, dbId);
  }

  // Create session
  const sessionResult = db
    .prepare(
      "INSERT INTO sessions (filename, total_hands) VALUES (?, ?)"
    )
    .run(data.session.filename, data.session.total_hands);
  const sessionId = sessionResult.lastInsertRowid as number;

  // Import hands in a transaction
  const importHand = db.transaction((hand: ParsedHand) => {
    const dealerDbId = playerIdMap.get(hand.dealer_id) ?? null;

    const handResult = db
      .prepare(
        `INSERT INTO hands (session_id, hand_number, timestamp, table_size, 
         dealer_player_id, small_blind, big_blind, ante, pot,
         flop_cards, turn_card, river_card)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        hand.hand_number,
        hand.timestamp,
        hand.table_size,
        dealerDbId,
        hand.small_blind,
        hand.big_blind,
        hand.ante,
        hand.pot,
        hand.community_cards.flop.length > 0
          ? JSON.stringify(hand.community_cards.flop)
          : null,
        hand.community_cards.turn.length > 0
          ? hand.community_cards.turn[0]
          : null,
        hand.community_cards.river.length > 0
          ? hand.community_cards.river[0]
          : null
      );
    const handId = handResult.lastInsertRowid as number;

    // Calculate net results per player
    const netResults = new Map<string, number>();
    // Track all money put in
    for (const action of hand.actions) {
      if (
        ["small_blind", "big_blind", "straddle", "ante", "call", "bet", "raise"].includes(
          action.action
        )
      ) {
        const current = netResults.get(action.player_id) ?? 0;
        netResults.set(action.player_id, current - action.amount);
      }
    }
    // Add winnings
    for (const result of hand.results) {
      const current = netResults.get(result.player_id) ?? 0;
      netResults.set(result.player_id, current + result.won);
    }

    // Insert hand_players
    for (const p of hand.players) {
      const dbPlayerId = playerIdMap.get(p.pokernow_id);
      if (!dbPlayerId) continue;

      // Check if this player is hero or showed cards
      let holeCards: string | null = null;
      if (hand.hero_cards.length > 0) {
        // Check if this player is the hero
        const hero = getHero();
        if (hero && hero.pokernow_id === p.pokernow_id) {
          holeCards = JSON.stringify(hand.hero_cards);
        }
      }
      // Check shown cards from results
      const result = hand.results.find(
        (r) => r.player_id === p.pokernow_id && r.showed_cards.length > 0
      );
      if (result) {
        holeCards = JSON.stringify(result.showed_cards);
      }

      const netBB =
        hand.big_blind > 0
          ? (netResults.get(p.pokernow_id) ?? 0) / hand.big_blind
          : 0;

      db.prepare(
        `INSERT INTO hand_players (hand_id, player_id, position, stack, hole_cards, net_result_bb)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(handId, dbPlayerId, p.position, p.stack, holeCards, netBB);
    }

    // Insert actions
    for (const action of hand.actions) {
      const dbPlayerId = playerIdMap.get(action.player_id);
      if (!dbPlayerId) continue;

      const amountBB =
        hand.big_blind > 0 ? action.amount / hand.big_blind : 0;

      db.prepare(
        `INSERT INTO hand_actions (hand_id, player_id, street, action, amount, amount_bb, is_all_in, sequence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        handId,
        dbPlayerId,
        action.street,
        action.action,
        action.amount,
        amountBB,
        action.is_all_in ? 1 : 0,
        action.sequence
      );
    }
  });

  let handsImported = 0;
  for (const hand of data.hands) {
    try {
      importHand(hand);
      handsImported++;
    } catch (err) {
      // Skip individual hands that fail (e.g., missing data)
      console.error(`Failed to import hand ${hand.hand_number}:`, err);
    }
  }

  return {
    sessionId,
    handsImported,
    playersUpserted: playerIdMap.size,
  };
}

// ── Player Stats Calculation ────────────────────────────────────────

export function getPlayerStats(
  pokernowId: string,
  lastNHands?: number
): PlayerStats | null {
  const db = getDb();

  const player = db
    .prepare("SELECT id, display_name FROM players WHERE pokernow_id = ?")
    .get(pokernowId) as { id: number; display_name: string } | undefined;
  if (!player) return null;

  // Resolve canonical for alias support
  const resolvedId = resolvePlayerId(player.id);
  const playerIds = getPlayerIdsForCanonical(resolvedId);
  const placeholders = playerIds.map(() => "?").join(",");

  // Get hands this player participated in
  let handsQuery = `
    SELECT DISTINCT hp.hand_id, h.big_blind, h.small_blind, hp.net_result_bb, hp.position
    FROM hand_players hp
    JOIN hands h ON h.id = hp.hand_id
    WHERE hp.player_id IN (${placeholders})
    ORDER BY h.timestamp DESC
  `;
  let handRows = db.prepare(handsQuery).all(...playerIds) as {
    hand_id: number;
    big_blind: number;
    small_blind: number;
    net_result_bb: number;
    position: string;
  }[];

  if (lastNHands && lastNHands > 0) {
    handRows = handRows.slice(0, lastNHands);
  }

  const totalHands = handRows.length;
  if (totalHands === 0) {
    return {
      player_id: player.id,
      display_name: player.display_name,
      total_hands: 0,
      vpip: 0, pfr: 0, three_bet: 0, four_bet: 0,
      fold_to_three_bet: 0, fold_to_pfr: 0,
      c_bet: 0, fold_to_c_bet: 0,
      double_barrel: 0, fold_to_double_barrel: 0,
      triple_barrel: 0, fold_to_triple_barrel: 0,
      aggression_factor: 0, wtsd: 0, wsd: 0,
      check_raise: 0, avg_pot_won_bb: 0, avg_pot_lost_bb: 0,
      total_profit_bb: 0,
    };
  }

  const handIds = handRows.map((h) => h.hand_id);
  const handIdsPlaceholders = handIds.map(() => "?").join(",");

  // Get all actions for these hands
  const allActions = db
    .prepare(
      `SELECT ha.hand_id, ha.player_id, ha.street, ha.action, ha.amount_bb, ha.is_all_in, ha.sequence
       FROM hand_actions ha
       WHERE ha.hand_id IN (${handIdsPlaceholders})
       ORDER BY ha.hand_id, ha.sequence`
    )
    .all(...handIds) as {
    hand_id: number;
    player_id: number;
    street: string;
    action: string;
    amount_bb: number;
    is_all_in: number;
    sequence: number;
  }[];

  // Group actions by hand
  const actionsByHand = new Map<number, typeof allActions>();
  for (const a of allActions) {
    const list = actionsByHand.get(a.hand_id) ?? [];
    list.push(a);
    actionsByHand.set(a.hand_id, list);
  }

  // Calculate stats
  let vpipCount = 0;
  let pfrCount = 0;
  let threeBetOpps = 0, threeBetCount = 0;
  let fourBetOpps = 0, fourBetCount = 0;
  let foldToPfrOpps = 0, foldToPfrCount = 0;
  let foldTo3betOpps = 0, foldTo3betCount = 0;
  let cBetOpps = 0, cBetCount = 0;
  let foldToCbetOpps = 0, foldToCbetCount = 0;
  let doubleBOpps = 0, doubleBCount = 0;
  let foldToDoubleBOpps = 0, foldToDoubleBCount = 0;
  let tripleBOpps = 0, tripleBCount = 0;
  let foldToTripleBOpps = 0, foldToTripleBCount = 0;
  let betsAndRaises = 0, calls = 0;
  let sawFlop = 0;
  let reachedShowdown = 0, wonAtShowdown = 0;
  let checkRaiseOpps = 0, checkRaiseCount = 0;
  let totalProfitBB = 0;
  let potsWonBB = 0, potsWonCount = 0;
  let potsLostBB = 0, potsLostCount = 0;

  const isPlayerAction = (a: { player_id: number }) =>
    playerIds.includes(a.player_id);

  for (const handRow of handRows) {
    const actions = actionsByHand.get(handRow.hand_id) ?? [];
    const preflopActions = actions.filter((a) => a.street === "preflop");
    const flopActions = actions.filter((a) => a.street === "flop");
    const turnActions = actions.filter((a) => a.street === "turn");
    const riverActions = actions.filter((a) => a.street === "river");

    const heroPreflop = preflopActions.filter(isPlayerAction);
    const heroFlop = flopActions.filter(isPlayerAction);
    const heroTurn = turnActions.filter(isPlayerAction);
    const heroRiver = riverActions.filter(isPlayerAction);

    totalProfitBB += handRow.net_result_bb;
    if (handRow.net_result_bb > 0) {
      potsWonBB += handRow.net_result_bb;
      potsWonCount++;
    } else if (handRow.net_result_bb < 0) {
      potsLostBB += handRow.net_result_bb;
      potsLostCount++;
    }

    // VPIP: voluntarily put money in preflop (excludes blinds/antes)
    const voluntaryActions = heroPreflop.filter(
      (a) =>
        !["small_blind", "big_blind", "ante", "fold", "check"].includes(a.action)
    );
    if (voluntaryActions.length > 0) vpipCount++;

    // PFR: preflop raise
    const preflopRaises = heroPreflop.filter(
      (a) => a.action === "raise" || (a.action === "bet" && a.street === "preflop")
    );
    if (preflopRaises.length > 0) pfrCount++;

    // Preflop raise analysis
    const allPreflopRaises = preflopActions.filter(
      (a) => a.action === "raise" || (a.action === "bet" && a.street === "preflop")
    );

    // 3-bet: if there was already a raise, and we raised again
    if (allPreflopRaises.length >= 1) {
      // Did our player face a raise (PFR)?
      const firstRaiseIdx = preflopActions.findIndex(
        (a) => a.action === "raise" && !isPlayerAction(a)
      );
      if (firstRaiseIdx >= 0) {
        // Player had opportunity to 3-bet
        const actionsAfterRaise = preflopActions.filter(
          (a) => a.sequence > preflopActions[firstRaiseIdx].sequence && isPlayerAction(a)
        );
        if (actionsAfterRaise.length > 0) {
          foldToPfrOpps++;
          if (actionsAfterRaise[0].action === "fold") foldToPfrCount++;
          if (actionsAfterRaise[0].action === "raise") {
            threeBetOpps++;
            threeBetCount++;
          } else {
            threeBetOpps++;
          }
        }
      }
    }

    // Fold to 3-bet: if we raised and someone re-raised
    if (preflopRaises.length > 0 && allPreflopRaises.length >= 2) {
      const our3betCheck = preflopActions.filter(
        (a) =>
          a.sequence > preflopRaises[0].sequence &&
          a.action === "raise" &&
          !isPlayerAction(a)
      );
      if (our3betCheck.length > 0) {
        foldTo3betOpps++;
        const responseActions = preflopActions.filter(
          (a) =>
            a.sequence > our3betCheck[0].sequence && isPlayerAction(a)
        );
        if (responseActions.length > 0 && responseActions[0].action === "fold") {
          foldTo3betCount++;
        }
        if (responseActions.length > 0 && responseActions[0].action === "raise") {
          fourBetOpps++;
          fourBetCount++;
        }
      }
    }

    // Saw flop
    const heroSawFlop = flopActions.length > 0 && heroFlop.length > 0;
    if (heroSawFlop) sawFlop++;

    // C-bet: if we were preflop aggressor and bet on flop
    if (preflopRaises.length > 0 && flopActions.length > 0) {
      cBetOpps++;
      const heroFlopBets = heroFlop.filter(
        (a) => a.action === "bet" || a.action === "raise"
      );
      if (heroFlopBets.length > 0) cBetCount++;
    }

    // Fold to c-bet: if someone else was aggressor and bet flop, did we fold?
    const otherPreflopRaises = preflopActions.filter(
      (a) => a.action === "raise" && !isPlayerAction(a)
    );
    if (otherPreflopRaises.length > 0 && flopActions.length > 0) {
      const otherFlopBets = flopActions.filter(
        (a) =>
          (a.action === "bet" || a.action === "raise") && !isPlayerAction(a)
      );
      if (otherFlopBets.length > 0 && heroFlop.length > 0) {
        foldToCbetOpps++;
        const response = heroFlop.filter(
          (a) => a.sequence > otherFlopBets[0].sequence
        );
        if (response.length > 0 && response[0].action === "fold") foldToCbetCount++;
      }
    }

    // Double barrel
    if (cBetCount > 0 && turnActions.length > 0) {
      doubleBOpps++;
      const heroTurnBets = heroTurn.filter(
        (a) => a.action === "bet" || a.action === "raise"
      );
      if (heroTurnBets.length > 0) doubleBCount++;
    }

    // Triple barrel
    if (doubleBCount > 0 && riverActions.length > 0) {
      tripleBOpps++;
      const heroRiverBets = heroRiver.filter(
        (a) => a.action === "bet" || a.action === "raise"
      );
      if (heroRiverBets.length > 0) tripleBCount++;
    }

    // Aggression factor (postflop)
    for (const a of [...heroFlop, ...heroTurn, ...heroRiver]) {
      if (a.action === "bet" || a.action === "raise") betsAndRaises++;
      if (a.action === "call") calls++;
    }

    // WTSD: went to showdown (reached river with action)
    if (heroSawFlop && riverActions.length > 0) {
      const heroInRiver = heroRiver.length > 0 || handRow.net_result_bb !== 0;
      if (heroInRiver && !heroRiver.some((a) => a.action === "fold")) {
        reachedShowdown++;
        if (handRow.net_result_bb > 0) wonAtShowdown++;
      }
    }

    // Check-raise detection (postflop)
    for (const streetActions of [flopActions, turnActions, riverActions]) {
      const heroChecked = streetActions.find(
        (a) => isPlayerAction(a) && a.action === "check"
      );
      if (heroChecked) {
        const betAfterCheck = streetActions.find(
          (a) =>
            a.sequence > heroChecked.sequence &&
            !isPlayerAction(a) &&
            (a.action === "bet" || a.action === "raise")
        );
        if (betAfterCheck) {
          checkRaiseOpps++;
          const heroRaiseAfter = streetActions.find(
            (a) =>
              a.sequence > betAfterCheck.sequence &&
              isPlayerAction(a) &&
              a.action === "raise"
          );
          if (heroRaiseAfter) checkRaiseCount++;
        }
      }
    }
  }

  const pct = (num: number, den: number) =>
    den > 0 ? Math.round((num / den) * 1000) / 10 : 0;

  return {
    player_id: player.id,
    display_name: player.display_name,
    total_hands: totalHands,
    vpip: pct(vpipCount, totalHands),
    pfr: pct(pfrCount, totalHands),
    three_bet: pct(threeBetCount, threeBetOpps),
    four_bet: pct(fourBetCount, fourBetOpps),
    fold_to_three_bet: pct(foldTo3betCount, foldTo3betOpps),
    fold_to_pfr: pct(foldToPfrCount, foldToPfrOpps),
    c_bet: pct(cBetCount, cBetOpps),
    fold_to_c_bet: pct(foldToCbetCount, foldToCbetOpps),
    double_barrel: pct(doubleBCount, doubleBOpps),
    fold_to_double_barrel: pct(foldToDoubleBCount, foldToDoubleBOpps),
    triple_barrel: pct(tripleBCount, tripleBOpps),
    fold_to_triple_barrel: pct(foldToTripleBCount, foldToTripleBOpps),
    aggression_factor:
      calls > 0 ? Math.round((betsAndRaises / calls) * 100) / 100 : betsAndRaises > 0 ? 999 : 0,
    wtsd: pct(reachedShowdown, sawFlop),
    wsd: pct(wonAtShowdown, reachedShowdown),
    check_raise: pct(checkRaiseCount, checkRaiseOpps),
    avg_pot_won_bb:
      potsWonCount > 0
        ? Math.round((potsWonBB / potsWonCount) * 100) / 100
        : 0,
    avg_pot_lost_bb:
      potsLostCount > 0
        ? Math.round((potsLostBB / potsLostCount) * 100) / 100
        : 0,
    total_profit_bb: Math.round(totalProfitBB * 100) / 100,
  };
}

// ── Hand Search ─────────────────────────────────────────────────────

export function searchHands(params: {
  player_pokernow_id?: string;
  session_id?: number;
  min_pot_bb?: number;
  street_reached?: string;
  position?: string;
  limit?: number;
}): {
  hand_id: number;
  hand_number: string;
  timestamp: string;
  table_size: number;
  pot: number;
  big_blind: number;
  flop_cards: string | null;
  turn_card: string | null;
  river_card: string | null;
}[] {
  const db = getDb();
  let query = `
    SELECT DISTINCT h.id as hand_id, h.hand_number, h.timestamp, h.table_size,
           h.pot, h.big_blind, h.flop_cards, h.turn_card, h.river_card
    FROM hands h
  `;
  const conditions: string[] = [];
  const params_list: any[] = [];

  if (params.player_pokernow_id) {
    query += ` JOIN hand_players hp ON hp.hand_id = h.id JOIN players p ON p.id = hp.player_id`;
    conditions.push("p.pokernow_id = ?");
    params_list.push(params.player_pokernow_id);

    if (params.position) {
      conditions.push("hp.position = ?");
      params_list.push(params.position);
    }
  }

  if (params.session_id) {
    conditions.push("h.session_id = ?");
    params_list.push(params.session_id);
  }

  if (params.min_pot_bb) {
    conditions.push("(h.pot / h.big_blind) >= ?");
    params_list.push(params.min_pot_bb);
  }

  if (params.street_reached) {
    if (params.street_reached === "flop") conditions.push("h.flop_cards IS NOT NULL");
    else if (params.street_reached === "turn") conditions.push("h.turn_card IS NOT NULL");
    else if (params.street_reached === "river") conditions.push("h.river_card IS NOT NULL");
  }

  if (conditions.length > 0) {
    query += " WHERE " + conditions.join(" AND ");
  }

  query += " ORDER BY h.timestamp DESC";
  query += ` LIMIT ?`;
  params_list.push(params.limit ?? 50);

  return db.prepare(query).all(...params_list) as any[];
}

// ── Hand Details ────────────────────────────────────────────────────

export function getHandDetails(handId: number): {
  hand: any;
  players: any[];
  actions: any[];
} | null {
  const db = getDb();

  const hand = db.prepare("SELECT * FROM hands WHERE id = ?").get(handId) as any;
  if (!hand) return null;

  const players = db
    .prepare(
      `SELECT hp.*, p.display_name, p.pokernow_id
       FROM hand_players hp
       JOIN players p ON p.id = hp.player_id
       WHERE hp.hand_id = ?
       ORDER BY hp.position`
    )
    .all(handId) as any[];

  const actions = db
    .prepare(
      `SELECT ha.*, p.display_name, p.pokernow_id
       FROM hand_actions ha
       JOIN players p ON p.id = ha.player_id
       WHERE ha.hand_id = ?
       ORDER BY ha.sequence`
    )
    .all(handId) as any[];

  return { hand, players, actions };
}

// ── Session Summary ─────────────────────────────────────────────────

export function getSessionSummary(sessionId: number): {
  session: any;
  player_results: any[];
  biggest_pots: any[];
} | null {
  const db = getDb();

  const session = db
    .prepare("SELECT * FROM sessions WHERE id = ?")
    .get(sessionId) as any;
  if (!session) return null;

  const playerResults = db
    .prepare(
      `SELECT p.display_name, p.pokernow_id,
              COUNT(DISTINCT hp.hand_id) as hands_played,
              ROUND(SUM(hp.net_result_bb), 2) as total_profit_bb,
              ROUND(AVG(hp.net_result_bb), 2) as avg_profit_bb
       FROM hand_players hp
       JOIN players p ON p.id = hp.player_id
       JOIN hands h ON h.id = hp.hand_id
       WHERE h.session_id = ?
       GROUP BY p.id
       ORDER BY total_profit_bb DESC`
    )
    .all(sessionId) as any[];

  const biggestPots = db
    .prepare(
      `SELECT h.id, h.hand_number, h.pot, h.big_blind,
              ROUND(h.pot / h.big_blind, 1) as pot_bb,
              h.flop_cards, h.turn_card, h.river_card
       FROM hands h
       WHERE h.session_id = ?
       ORDER BY (h.pot / h.big_blind) DESC
       LIMIT 10`
    )
    .all(sessionId) as any[];

  return { session, player_results: playerResults, biggest_pots: biggestPots };
}

export function getRecentSessions(limit: number = 10): any[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT s.*, 
              COUNT(DISTINCT h.id) as actual_hands
       FROM sessions s
       LEFT JOIN hands h ON h.session_id = s.id
       GROUP BY s.id
       ORDER BY s.imported_at DESC
       LIMIT ?`
    )
    .all(limit) as any[];
}

// ── Situational Stats (position, board texture, multi-way, trends) ──

export interface PositionalStats {
  position: string;
  hands: number;
  vpip: number;
  pfr: number;
  profit_bb: number;
}

/**
 * Get stats broken down by position for a player
 */
export function getStatsByPosition(pokernowId: string): PositionalStats[] {
  const db = getDb();
  const player = db
    .prepare("SELECT id FROM players WHERE pokernow_id = ?")
    .get(pokernowId) as { id: number } | undefined;
  if (!player) return [];

  const resolvedId = resolvePlayerId(player.id);
  const playerIds = getPlayerIdsForCanonical(resolvedId);
  const placeholders = playerIds.map(() => "?").join(",");

  const rows = db
    .prepare(
      `SELECT hp.position,
              COUNT(*) as hands,
              ROUND(SUM(hp.net_result_bb), 2) as profit_bb
       FROM hand_players hp
       WHERE hp.player_id IN (${placeholders})
       GROUP BY hp.position
       ORDER BY hands DESC`
    )
    .all(...playerIds) as { position: string; hands: number; profit_bb: number }[];

  // For each position, calculate VPIP/PFR
  const results: PositionalStats[] = [];
  for (const row of rows) {
    if (row.hands === 0) continue;

    const handIds = db
      .prepare(
        `SELECT hp.hand_id FROM hand_players hp
         WHERE hp.player_id IN (${placeholders}) AND hp.position = ?`
      )
      .all(...playerIds, row.position) as { hand_id: number }[];

    const hids = handIds.map((h) => h.hand_id);
    if (hids.length === 0) {
      results.push({ ...row, vpip: 0, pfr: 0 });
      continue;
    }

    const hidPlaceholders = hids.map(() => "?").join(",");
    const pidPlaceholders = playerIds.map(() => "?").join(",");

    // VPIP: hands where player voluntarily put money in preflop
    const vpipResult = db
      .prepare(
        `SELECT COUNT(DISTINCT ha.hand_id) as cnt
         FROM hand_actions ha
         WHERE ha.hand_id IN (${hidPlaceholders})
           AND ha.player_id IN (${pidPlaceholders})
           AND ha.street = 'preflop'
           AND ha.action NOT IN ('small_blind','big_blind','ante','fold','check')`
      )
      .get(...hids, ...playerIds) as { cnt: number };

    // PFR: hands where player raised preflop
    const pfrResult = db
      .prepare(
        `SELECT COUNT(DISTINCT ha.hand_id) as cnt
         FROM hand_actions ha
         WHERE ha.hand_id IN (${hidPlaceholders})
           AND ha.player_id IN (${pidPlaceholders})
           AND ha.street = 'preflop'
           AND ha.action = 'raise'`
      )
      .get(...hids, ...playerIds) as { cnt: number };

    const pct = (n: number, d: number) => d > 0 ? Math.round((n / d) * 1000) / 10 : 0;
    results.push({
      position: row.position,
      hands: row.hands,
      vpip: pct(vpipResult.cnt, row.hands),
      pfr: pct(pfrResult.cnt, row.hands),
      profit_bb: row.profit_bb,
    });
  }

  return results;
}

/**
 * Get stats for hands where multiple players saw the flop (multi-way pots)
 */
export function getMultiWayStats(pokernowId: string): {
  multiway_hands: number;
  headsup_hands: number;
  multiway_profit_bb: number;
  headsup_profit_bb: number;
  multiway_vpip: number;
  headsup_vpip: number;
  multiway_wtsd: number;
  headsup_wtsd: number;
} | null {
  const db = getDb();
  const player = db
    .prepare("SELECT id FROM players WHERE pokernow_id = ?")
    .get(pokernowId) as { id: number } | undefined;
  if (!player) return null;

  const resolvedId = resolvePlayerId(player.id);
  const playerIds = getPlayerIdsForCanonical(resolvedId);
  const placeholders = playerIds.map(() => "?").join(",");

  // For each hand this player was in, count how many players saw the flop
  const handData = db
    .prepare(
      `SELECT hp.hand_id, hp.net_result_bb, h.flop_cards,
              (SELECT COUNT(DISTINCT ha2.player_id)
               FROM hand_actions ha2
               WHERE ha2.hand_id = hp.hand_id AND ha2.street = 'flop') as flop_players,
              (SELECT COUNT(DISTINCT ha3.player_id)
               FROM hand_actions ha3
               WHERE ha3.hand_id = hp.hand_id AND ha3.street = 'river'
                 AND ha3.action != 'fold') as river_players
       FROM hand_players hp
       JOIN hands h ON h.id = hp.hand_id
       WHERE hp.player_id IN (${placeholders}) AND h.flop_cards IS NOT NULL`
    )
    .all(...playerIds) as {
    hand_id: number;
    net_result_bb: number;
    flop_cards: string | null;
    flop_players: number;
    river_players: number;
  }[];

  let mwHands = 0, huHands = 0;
  let mwProfit = 0, huProfit = 0;
  let mwShowdown = 0, huShowdown = 0;
  let mwTotal = 0, huTotal = 0;

  for (const h of handData) {
    if (h.flop_players > 2) {
      mwHands++;
      mwProfit += h.net_result_bb;
      mwTotal++;
      if (h.river_players > 0) mwShowdown++;
    } else {
      huHands++;
      huProfit += h.net_result_bb;
      huTotal++;
      if (h.river_players > 0) huShowdown++;
    }
  }

  const pct = (n: number, d: number) => d > 0 ? Math.round((n / d) * 1000) / 10 : 0;

  return {
    multiway_hands: mwHands,
    headsup_hands: huHands,
    multiway_profit_bb: Math.round(mwProfit * 100) / 100,
    headsup_profit_bb: Math.round(huProfit * 100) / 100,
    multiway_vpip: 0, // computed via aggregate
    headsup_vpip: 0,
    multiway_wtsd: pct(mwShowdown, mwTotal),
    headsup_wtsd: pct(huShowdown, huTotal),
  };
}

/**
 * Get recent trend stats — compares last N hands to overall to detect changes in play style.
 */
export function getPlayerTrends(
  pokernowId: string,
  recentN: number = 50
): {
  overall: PlayerStats;
  recent: PlayerStats;
  trend_description: string;
} | null {
  const overall = getPlayerStats(pokernowId);
  if (!overall || overall.total_hands < recentN) return null;

  const recent = getPlayerStats(pokernowId, recentN);
  if (!recent) return null;

  // Compare and describe trends
  const trends: string[] = [];

  const diff = (label: string, recentVal: number, overallVal: number, threshold: number = 5) => {
    const delta = recentVal - overallVal;
    if (Math.abs(delta) >= threshold) {
      const dir = delta > 0 ? "UP" : "DOWN";
      trends.push(`${label}: ${dir} ${Math.abs(Math.round(delta))}% (${overallVal}% → ${recentVal}%)`);
    }
  };

  diff("VPIP", recent.vpip, overall.vpip);
  diff("PFR", recent.pfr, overall.pfr);
  diff("3-Bet", recent.three_bet, overall.three_bet, 3);
  diff("C-Bet", recent.c_bet, overall.c_bet);
  diff("Fold to C-Bet", recent.fold_to_c_bet, overall.fold_to_c_bet);
  diff("WTSD", recent.wtsd, overall.wtsd);
  diff("Aggression", recent.aggression_factor, overall.aggression_factor, 0.5);

  const profitTrend = recent.total_profit_bb > 0 ? "winning" : "losing";
  trends.push(`Recent ${recentN} hands: ${profitTrend} (${recent.total_profit_bb > 0 ? "+" : ""}${recent.total_profit_bb} BB)`);

  return {
    overall,
    recent,
    trend_description: trends.length > 0
      ? trends.join("\n")
      : `No significant changes in last ${recentN} hands vs overall.`,
  };
}

// ── Comprehensive Player Profile ────────────────────────────────────

export interface PlayerProfile {
  display_name: string;
  pokernow_id: string;
  total_hands: number;
  total_sessions: number;
  overall_stats: PlayerStats;
  positional_stats: PositionalStats[];
  multiway_stats: {
    multiway_hands: number;
    headsup_hands: number;
    multiway_profit_bb: number;
    headsup_profit_bb: number;
    multiway_wtsd: number;
    headsup_wtsd: number;
  } | null;
  trends: {
    overall: PlayerStats;
    recent: PlayerStats;
    trend_description: string;
  } | null;
  notes: { note: string; created_at: string }[];
  showdown_hands: {
    hand_id: number;
    hand_number: string;
    hole_cards: string;
    net_result_bb: number;
    position: string;
  }[];
  biggest_wins: {
    hand_id: number;
    hand_number: string;
    net_result_bb: number;
    position: string;
    pot_bb: number;
  }[];
  biggest_losses: {
    hand_id: number;
    hand_number: string;
    net_result_bb: number;
    position: string;
    pot_bb: number;
  }[];
}

/**
 * Build a comprehensive player profile with all available behavioral data.
 */
export function getPlayerProfile(pokernowId: string): PlayerProfile | null {
  const db = getDb();

  const player = db
    .prepare("SELECT id, pokernow_id, display_name FROM players WHERE pokernow_id = ?")
    .get(pokernowId) as { id: number; pokernow_id: string; display_name: string } | undefined;
  if (!player) return null;

  const resolvedId = resolvePlayerId(player.id);
  const playerIds = getPlayerIdsForCanonical(resolvedId);
  const placeholders = playerIds.map(() => "?").join(",");

  // Overall stats
  const overallStats = getPlayerStats(pokernowId);
  if (!overallStats) return null;

  // Total sessions
  const sessionCount = db
    .prepare(
      `SELECT COUNT(DISTINCT h.session_id) as cnt
       FROM hand_players hp
       JOIN hands h ON h.id = hp.hand_id
       WHERE hp.player_id IN (${placeholders})`
    )
    .get(...playerIds) as { cnt: number };

  // Positional stats
  const positionalStats = getStatsByPosition(pokernowId);

  // Multi-way stats
  const multiWayStats = getMultiWayStats(pokernowId);

  // Trends (last 50 hands)
  const trends = overallStats.total_hands >= 50
    ? getPlayerTrends(pokernowId, 50)
    : null;

  // Notes
  const notes = getPlayerNotes(pokernowId);

  // Showdown hands (where we know their cards)
  const showdownHands = db
    .prepare(
      `SELECT hp.hand_id, h.hand_number, hp.hole_cards, hp.net_result_bb, hp.position
       FROM hand_players hp
       JOIN hands h ON h.id = hp.hand_id
       WHERE hp.player_id IN (${placeholders}) AND hp.hole_cards IS NOT NULL
       ORDER BY h.timestamp DESC
       LIMIT 20`
    )
    .all(...playerIds) as {
    hand_id: number;
    hand_number: string;
    hole_cards: string;
    net_result_bb: number;
    position: string;
  }[];

  // Biggest wins
  const biggestWins = db
    .prepare(
      `SELECT hp.hand_id, h.hand_number, hp.net_result_bb, hp.position,
              ROUND(h.pot / h.big_blind, 1) as pot_bb
       FROM hand_players hp
       JOIN hands h ON h.id = hp.hand_id
       WHERE hp.player_id IN (${placeholders}) AND hp.net_result_bb > 0
       ORDER BY hp.net_result_bb DESC
       LIMIT 10`
    )
    .all(...playerIds) as any[];

  // Biggest losses
  const biggestLosses = db
    .prepare(
      `SELECT hp.hand_id, h.hand_number, hp.net_result_bb, hp.position,
              ROUND(h.pot / h.big_blind, 1) as pot_bb
       FROM hand_players hp
       JOIN hands h ON h.id = hp.hand_id
       WHERE hp.player_id IN (${placeholders}) AND hp.net_result_bb < 0
       ORDER BY hp.net_result_bb ASC
       LIMIT 10`
    )
    .all(...playerIds) as any[];

  return {
    display_name: player.display_name,
    pokernow_id: player.pokernow_id,
    total_hands: overallStats.total_hands,
    total_sessions: sessionCount.cnt,
    overall_stats: overallStats,
    positional_stats: positionalStats,
    multiway_stats: multiWayStats,
    trends,
    notes,
    showdown_hands: showdownHands,
    biggest_wins: biggestWins,
    biggest_losses: biggestLosses,
  };
}
