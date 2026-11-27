const assert = require("assert");
const Engine = require("./poker-engine.js");

function assertChipConservation(state, label) {
  const totalBuyIns = state.players.reduce((s, p) => s + p.buyInTotal, 0);
  const totalOnTable = state.players.reduce(
    (s, p) => s + p.stack + p.handCommitted,
    0
  );
  assert.strictEqual(
    totalOnTable,
    totalBuyIns,
    `Chip conservation violated (${label}): table=${totalOnTable}, buyIns=${totalBuyIns}`
  );
}

function step(state, action, label) {
  const res = Engine.applyAction(state, action);
  assert(!res.error, `Unexpected error on ${action.type} (${label}): ${res.error}`);
  assertChipConservation(res.state, label || action.type);
  return res.state;
}

function runTests() {
  // 1. Heads-Up test: Dealer === SB, acts first preflop, BB acts first postflop
  let st = Engine.createInitialState({
    roomCode: "HU01",
    hostId: "p1",
    settings: { startingStack: 1000, smallBlind: 10, bigBlind: 20, unitLabel: "" },
  });
  st = step(st, { type: "JOIN", id: "p1", name: "Асхат", avatar: "🦈" });
  st = step(st, { type: "JOIN", id: "p2", name: "Тимур", avatar: "🦁" });
  st = step(st, { type: "START_HAND" }, "HU start");

  assert.strictEqual(st.dealerSeat, 0);
  assert.strictEqual(st.sbSeat, 0);
  assert.strictEqual(st.bbSeat, 1);
  assert.strictEqual(st.activeSeat, 0, "Heads-up SB/Dealer must act first preflop");
  assert.strictEqual(Engine.getTotalPot(st), 30);

  // SB limps (calls 10 -> 20)
  st = step(st, { type: "CHECK_CALL", actorId: "p1" }, "HU SB limp");
  assert.strictEqual(st.street, "PREFLOP");
  assert.strictEqual(st.activeSeat, 1, "BB must get option after SB limp");

  // BB checks -> Flop, BB must act first postflop
  st = step(st, { type: "CHECK_CALL", actorId: "p2" }, "HU BB check");
  assert.strictEqual(st.street, "FLOP");
  assert.strictEqual(st.activeSeat, 1, "BB acts first postflop in heads-up");
  assert.strictEqual(Engine.getTotalPot(st), 40);

  // BB bets 40, SB folds -> BB wins 40
  st = step(st, { type: "BET_RAISE", actorId: "p2", targetStreetBet: 40 }, "HU BB bet");
  st = step(st, { type: "FOLD", actorId: "p1" }, "HU SB fold");
  assert.strictEqual(st.street, "IDLE");
  assert.strictEqual(st.players[0].stack, 980);
  assert.strictEqual(st.players[1].stack, 1020);

  // 2. 4-Player Ring: uncalled overbet refund + Main Pot + Side Pot + Split Pot odd chip
  let s4 = Engine.createInitialState({
    roomCode: "RING4",
    hostId: "a",
    settings: { startingStack: 1000, smallBlind: 10, bigBlind: 20, unitLabel: "" },
  });
  s4 = step(s4, { type: "JOIN", id: "a", name: "Али", avatar: "🐺" });
  s4 = step(s4, { type: "JOIN", id: "b", name: "Болат", avatar: "🦊" });
  s4 = step(s4, { type: "JOIN", id: "c", name: "Саша", avatar: "🐻" });
  s4 = step(s4, { type: "JOIN", id: "d", name: "Дима", avatar: "🦅" });

  // Give custom stacks: a=1000, b=100 (short), c=300 (mid), d=600 (deep-ish)
  s4 = step(s4, { type: "SET_STACK", playerId: "b", newStack: 100 });
  s4 = step(s4, { type: "SET_STACK", playerId: "c", newStack: 300 });
  s4 = step(s4, { type: "SET_STACK", playerId: "d", newStack: 600 });

  s4 = step(s4, { type: "START_HAND" }, "4p start");
  // dealerSeat=0 (a), sbSeat=1 (b), bbSeat=2 (c), activeSeat=3 (d = UTG)
  assert.strictEqual(s4.dealerSeat, 0);
  assert.strictEqual(s4.sbSeat, 1);
  assert.strictEqual(s4.bbSeat, 2);
  assert.strictEqual(s4.activeSeat, 3);

  // d raises to 60
  s4 = step(s4, { type: "BET_RAISE", actorId: "d", targetStreetBet: 60 }, "d raise 60");
  // a calls 60
  s4 = step(s4, { type: "CHECK_CALL", actorId: "a" }, "a call 60");
  // b (SB, stack remaining 90, total 100) goes all-in for 100
  s4 = step(s4, { type: "BET_RAISE", actorId: "b", targetStreetBet: 100 }, "b all-in 100");
  // c (BB, total 300) goes all-in for 300
  s4 = step(s4, { type: "BET_RAISE", actorId: "c", targetStreetBet: 300 }, "c all-in 300");
  // d calls 300
  s4 = step(s4, { type: "CHECK_CALL", actorId: "d" }, "d call 300");
  // a goes all-in for 1000! (Overbet: 700 uncalled)
  s4 = step(s4, { type: "BET_RAISE", actorId: "a", targetStreetBet: 1000 }, "a all-in 1000");
  // d folds! (d already put 300 in, folds 300 dead money)
  s4 = step(s4, { type: "FOLD", actorId: "d" }, "d fold");

  // All remaining contenders (b=100, c=300, a=1000) have no more betting -> SHOWDOWN!
  assert.strictEqual(s4.street, "SHOWDOWN");
  // Check uncalled refund to a: a put 1000, max other is 300 -> 700 refunded immediately!
  const playerA = s4.players.find((p) => p.id === "a");
  assert.strictEqual(playerA.stack, 700, "Uncalled 700 must be refunded to A");

  // Check pots:
  // Level 100: a(100)+b(100)+c(100)+d(100) = 400 (eligible: a, b, c)
  // Level 300: a(200)+c(200)+d(200) = 600 (eligible: a, c)
  assert.strictEqual(s4.pots.length, 2);
  assert.strictEqual(s4.pots[0].amount, 400);
  assert.deepStrictEqual(s4.pots[0].eligibleIds.sort(), ["a", "b", "c"]);
  assert.strictEqual(s4.pots[1].amount, 600);
  assert.deepStrictEqual(s4.pots[1].eligibleIds.sort(), ["a", "c"]);

  // Award Main Pot to b, Side Pot split between a and c
  s4 = step(
    s4,
    {
      type: "AWARD_POTS",
      potWinners: {
        [s4.pots[0].id]: ["b"],
        [s4.pots[1].id]: ["a", "c"],
      },
    },
    "Award 4p pots"
  );
  assert.strictEqual(s4.street, "IDLE");
  assert.strictEqual(s4.players.find((p) => p.id === "b").stack, 400);
  assert.strictEqual(s4.players.find((p) => p.id === "a").stack, 1000);
  assert.strictEqual(s4.players.find((p) => p.id === "c").stack, 300);
  assert.strictEqual(s4.players.find((p) => p.id === "d").stack, 300);

  // 3. Test Undo & Rebuy & Settlement calculator
  const beforeRebuy = s4.players.find((p) => p.id === "d").stack;
  s4 = step(s4, { type: "REBUY", playerId: "d", amount: 500 }, "d rebuy");
  assert.strictEqual(s4.players.find((p) => p.id === "d").stack, beforeRebuy + 500);
  assert.strictEqual(s4.players.find((p) => p.id === "d").buyInTotal, 1100);

  s4 = step(s4, { type: "UNDO" }, "undo rebuy");
  assert.strictEqual(s4.players.find((p) => p.id === "d").stack, beforeRebuy);
  assert.strictEqual(s4.players.find((p) => p.id === "d").buyInTotal, 600);

  const settle = Engine.calculateSettlements(s4.players);
  assert.strictEqual(settle.totalNet, 0, "Total net must equal 0");
  // b net = +300, d net = -300 -> 1 transfer d -> b for 300
  assert.strictEqual(settle.transfers.length, 1);
  assert.strictEqual(settle.transfers[0].fromName, "Дима");
  assert.strictEqual(settle.transfers[0].toName, "Болат");
  assert.strictEqual(settle.transfers[0].amount, 300);

  console.log("ALL POKER ENGINE TESTS PASSED!");
}

runTests();
