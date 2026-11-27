(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PokerEngine = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const STREETS = ["IDLE", "PREFLOP", "FLOP", "TURN", "RIVER", "SHOWDOWN"];
  const MAX_PLAYERS = 10;
  const MAX_UNDO = 10;
  const MAX_LOG = 50;

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function formatChips(n, unitLabel) {
    const val = Number.isFinite(n) ? Math.round(n) : 0;
    const formatted = val.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    return unitLabel ? formatted + " " + unitLabel : formatted;
  }

  function getTotalPot(state) {
    return state.players.reduce((sum, p) => sum + (p.handCommitted || 0), 0);
  }

  function createInitialState(opts) {
    const o = opts || {};
    const settings = Object.assign(
      {
        startingStack: 1000,
        smallBlind: 10,
        bigBlind: 20,
        unitLabel: "",
        allowAnyPlayerControls: false,
      },
      o.settings || {}
    );
    return {
      roomCode: (o.roomCode || "POKER").toUpperCase(),
      seq: 1,
      updatedAt: o.ts || Date.now(),
      settings,
      hostId: o.hostId || null,
      handNumber: 0,
      street: "IDLE",
      allInRunout: false,
      dealerSeat: -1,
      sbSeat: -1,
      bbSeat: -1,
      activeSeat: -1,
      currentBet: 0,
      lastFullRaiseSize: settings.bigBlind,
      pots: [],
      lastResult: null,
      log: [],
      undoStack: [],
      players: [],
    };
  }

  function pushLog(state, text) {
    state.log.push(text);
    if (state.log.length > MAX_LOG) {
      state.log = state.log.slice(state.log.length - MAX_LOG);
    }
  }

  function pushUndo(state) {
    const snap = clone(state);
    snap.undoStack = [];
    state.undoStack.push(snap);
    if (state.undoStack.length > MAX_UNDO) {
      state.undoStack = state.undoStack.slice(state.undoStack.length - MAX_UNDO);
    }
  }

  function sortedPlayers(players) {
    return players.slice().sort((a, b) => a.seat - b.seat);
  }

  function findNextSeatPlayer(list, afterSeat, predicate) {
    const sorted = sortedPlayers(list);
    if (sorted.length === 0) return null;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].seat > afterSeat && (!predicate || predicate(sorted[i]))) {
        return sorted[i];
      }
    }
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].seat <= afterSeat && (!predicate || predicate(sorted[i]))) {
        return sorted[i];
      }
    }
    return null;
  }

  function findPlayerBySeat(state, seat) {
    return state.players.find((p) => p.seat === seat) || null;
  }

  function findPlayerById(state, id) {
    return state.players.find((p) => p.id === id) || null;
  }

  function buildPotsAndRefundUncalled(state) {
    const unit = state.settings.unitLabel;
    const positiveLevelsSet = new Set();
    for (const p of state.players) {
      if (p.handCommitted > 0) {
        positiveLevelsSet.add(p.handCommitted);
      }
    }
    const levels = Array.from(positiveLevelsSet).sort((a, b) => a - b);
    const rawPots = [];
    let prev = 0;

    for (const level of levels) {
      let sliceAmount = 0;
      for (const p of state.players) {
        if (p.handCommitted > prev) {
          sliceAmount += Math.min(p.handCommitted, level) - prev;
        }
      }
      if (sliceAmount <= 0) {
        prev = level;
        continue;
      }

      const eligible = sortedPlayers(
        state.players.filter(
          (p) => p.inHand && !p.folded && p.handCommitted >= level
        )
      );

      if (eligible.length === 1) {
        // Uncalled bet / overbet refund
        const recipient = eligible[0];
        recipient.stack += sliceAmount;
        recipient.handCommitted -= sliceAmount;
        pushLog(
          state,
          "↩ Возврат неуравненной ставки: +" +
            formatChips(sliceAmount, unit) +
            " → " +
            recipient.name
        );
      } else if (eligible.length >= 2) {
        const eligibleIds = eligible.map((p) => p.id);
        const lastPot = rawPots[rawPots.length - 1];
        if (
          lastPot &&
          lastPot.eligibleIds.length === eligibleIds.length &&
          lastPot.eligibleIds.every((id, idx) => id === eligibleIds[idx])
        ) {
          lastPot.amount += sliceAmount;
        } else {
          rawPots.push({
            id: "pot_" + (rawPots.length + 1),
            name: "",
            amount: sliceAmount,
            eligibleIds,
            winnerIds: [],
          });
        }
      }
      prev = level;
    }

    rawPots.forEach((pot, idx) => {
      pot.name = idx === 0 ? "Главный банк" : "Побочный банк #" + idx;
    });
    return rawPots;
  }

  function enterShowdown(state) {
    state.street = "SHOWDOWN";
    state.activeSeat = -1;
    state.currentBet = 0;
    for (const p of state.players) {
      p.streetBet = 0;
      p.actedOnStreet = false;
    }

    const pots = buildPotsAndRefundUncalled(state);
    state.pots = pots;

    if (pots.length === 0) {
      // Degenerate safety fallback: return to IDLE
      for (const p of state.players) {
        p.handCommitted = 0;
        p.inHand = false;
      }
      state.street = "IDLE";
      return;
    }

    const total = pots.reduce((s, pot) => s + pot.amount, 0);
    pushLog(
      state,
      (state.allInRunout ? "🔥 Все ва-банк! Вскрытие — банк " : "🃏 Вскрытие — банк ") +
        formatChips(total, state.settings.unitLabel)
    );
  }

  function advanceTurnOrStreet(state, lastActorSeat, isInitialBlindCheck) {
    const unit = state.settings.unitLabel;
    const contenders = state.players.filter((p) => p.inHand && !p.folded);

    // 1. Everyone else folded -> instant award
    if (contenders.length === 1) {
      const winner = contenders[0];
      const wonAmount = getTotalPot(state);
      winner.stack += wonAmount;
      for (const p of state.players) {
        p.streetBet = 0;
        p.handCommitted = 0;
        p.inHand = false;
        p.actedOnStreet = false;
      }
      state.street = "IDLE";
      state.activeSeat = -1;
      state.currentBet = 0;
      state.pots = [];
      const summary =
        "🏆 " + winner.name + " забирает " + formatChips(wonAmount, unit) + " (все пас)";
      state.lastResult = {
        handNumber: state.handNumber,
        summary,
        winners: [{ id: winner.id, name: winner.name, amount: wonAmount }],
      };
      pushLog(state, summary);
      return;
    }

    if (contenders.length === 0) {
      state.street = "IDLE";
      state.activeSeat = -1;
      return;
    }

    const canAct = contenders.filter((p) => !p.allIn && p.stack > 0);
    const maxContenderStreetBet = Math.max(
      ...contenders.map((p) => p.streetBet || 0)
    );

    // 2. No more betting possible across the rest of the hand
    const singleCanActCovered =
      canAct.length === 1 && canAct[0].streetBet >= maxContenderStreetBet;
    if (canAct.length === 0 || singleCanActCovered) {
      state.allInRunout = state.street !== "RIVER";
      enterShowdown(state);
      return;
    }

    // 3. Check if all active contenders have acted and matched currentBet
    const allMatched = canAct.every(
      (p) => p.actedOnStreet && p.streetBet === state.currentBet
    );

    if (allMatched && !isInitialBlindCheck) {
      if (state.street === "RIVER") {
        state.allInRunout = false;
        enterShowdown(state);
        return;
      }

      const nextStreetMap = {
        PREFLOP: "FLOP",
        FLOP: "TURN",
        TURN: "RIVER",
      };
      const streetLabels = {
        FLOP: "Флоп",
        TURN: "Тёрн",
        RIVER: "Ривер",
      };
      state.street = nextStreetMap[state.street] || "SHOWDOWN";
      state.currentBet = 0;
      state.lastFullRaiseSize = state.settings.bigBlind;
      for (const p of state.players) {
        p.streetBet = 0;
        p.actedOnStreet = false;
        if (!p.folded && !p.allIn) {
          p.lastActionLabel = "";
        }
      }
      const firstPostflop = findNextSeatPlayer(
        canAct,
        state.dealerSeat,
        () => true
      );
      state.activeSeat = firstPostflop ? firstPostflop.seat : -1;
      pushLog(
        state,
        "——— " +
          (streetLabels[state.street] || state.street) +
          " (Банк: " +
          formatChips(getTotalPot(state), unit) +
          ") ———"
      );
      return;
    }

    // 4. Continue current street -> next player who can act and needs to act
    const nextActor = findNextSeatPlayer(
      canAct,
      lastActorSeat,
      (p) => !p.actedOnStreet || p.streetBet < state.currentBet
    );
    if (nextActor) {
      state.activeSeat = nextActor.seat;
    } else {
      // Safety fallback
      enterShowdown(state);
    }
  }

  function validateActorTurn(state, actorId) {
    if (
      state.street === "IDLE" ||
      state.street === "SHOWDOWN" ||
      state.activeSeat < 0
    ) {
      return { error: "Сейчас нет активного хода" };
    }
    const active = findPlayerBySeat(state, state.activeSeat);
    if (!active) {
      return { error: "Активный игрок не найден" };
    }
    if (actorId && actorId !== active.id) {
      return { error: "Сейчас ход другого игрока: " + active.name };
    }
    return { player: active };
  }

  function applyAction(prevState, action) {
    if (!action || !action.type) {
      return { state: prevState, error: "Пустое действие" };
    }

    const state = clone(prevState);
    const ts = action.ts || Date.now();
    const unit = state.settings.unitLabel;

    switch (action.type) {
      case "JOIN": {
        const id = String(action.id || "").trim();
        const name = String(action.name || "").trim().slice(0, 20);
        const avatar = action.avatar || "🃏";
        if (!id || !name) {
          return { state: prevState, error: "Укажите имя игрока" };
        }
        const existing = findPlayerById(state, id);
        if (existing) {
          existing.name = name;
          existing.avatar = avatar;
          if (!state.hostId) state.hostId = id;
          state.seq += 1;
          state.updatedAt = ts;
          return { state };
        }
        if (state.players.length >= MAX_PLAYERS) {
          return { state: prevState, error: "Стол заполнен (макс. 10 игроков)" };
        }
        const usedSeats = new Set(state.players.map((p) => p.seat));
        let seat = 0;
        while (usedSeats.has(seat) && seat < MAX_PLAYERS) seat++;

        state.players.push({
          id,
          name,
          avatar,
          seat,
          stack: state.settings.startingStack,
          buyInTotal: state.settings.startingStack,
          inHand: false,
          folded: false,
          allIn: false,
          sittingOut: false,
          isOfflineGuest: !!action.isOfflineGuest,
          streetBet: 0,
          handCommitted: 0,
          actedOnStreet: false,
          lastActionLabel: "",
        });
        state.players = sortedPlayers(state.players);
        if (!state.hostId) state.hostId = id;
        pushLog(
          state,
          (action.isOfflineGuest ? "👤 Добавлен гость " : "👋 ") +
            avatar +
            " " +
            name +
            " за столом"
        );
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "REMOVE_PLAYER": {
        const p = findPlayerById(state, action.playerId);
        if (!p) return { state: prevState, error: "Игрок не найден" };
        if (
          state.street !== "IDLE" &&
          p.inHand &&
          (!p.folded || p.handCommitted > 0)
        ) {
          return {
            state: prevState,
            error: "Нельзя удалить игрока, пока он участвует в раздаче",
          };
        }
        state.players = state.players.filter((pl) => pl.id !== p.id);
        if (state.hostId === p.id) {
          const onlinePlayer = state.players.find((pl) => !pl.isOfflineGuest);
          state.hostId = onlinePlayer
            ? onlinePlayer.id
            : state.players[0]
            ? state.players[0].id
            : null;
        }
        if (state.dealerSeat === p.seat) {
          state.dealerSeat = state.players[0] ? state.players[0].seat : -1;
        }
        pushLog(state, "🚪 " + p.name + " покинул стол");
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "TOGGLE_SIT_OUT": {
        const p = findPlayerById(state, action.playerId);
        if (!p) return { state: prevState, error: "Игрок не найден" };
        p.sittingOut = !p.sittingOut;
        pushLog(
          state,
          p.sittingOut
            ? "⏸ " + p.name + " пропускает раздачи"
            : "▶ " + p.name + " вернулся в игру"
        );
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "UPDATE_SETTINGS": {
        const s = action.settings || {};
        const sb = Math.max(1, Math.round(Number(s.smallBlind) || state.settings.smallBlind));
        const bb = Math.max(sb, Math.round(Number(s.bigBlind) || state.settings.bigBlind));
        const stack = Math.max(
          bb,
          Math.round(Number(s.startingStack) || state.settings.startingStack)
        );
        state.settings.smallBlind = sb;
        state.settings.bigBlind = bb;
        state.settings.startingStack = stack;
        if (typeof s.unitLabel === "string") {
          state.settings.unitLabel = s.unitLabel.slice(0, 4);
        }
        if (typeof s.allowAnyPlayerControls === "boolean") {
          state.settings.allowAnyPlayerControls = s.allowAnyPlayerControls;
        }
        if (state.street === "IDLE") {
          state.lastFullRaiseSize = bb;
        }
        pushLog(
          state,
          "⚙️ Настройки: блайнды " + sb + "/" + bb + ", стек " + stack
        );
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "MOVE_DEALER": {
        if (state.street !== "IDLE") {
          return { state: prevState, error: "Дилера можно сменить между раздачами" };
        }
        const target = findPlayerBySeat(state, Number(action.seat));
        if (!target) return { state: prevState, error: "Место не найдено" };
        state.dealerSeat = target.seat;
        pushLog(state, "🔘 Баттон дилера переставлен к " + target.name);
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "REBUY": {
        const p = findPlayerById(state, action.playerId);
        const amount = Math.round(Number(action.amount) || 0);
        if (!p) return { state: prevState, error: "Игрок не найден" };
        if (amount <= 0) return { state: prevState, error: "Сумма должна быть > 0" };
        if (
          state.street !== "IDLE" &&
          state.street !== "SHOWDOWN" &&
          p.inHand &&
          !p.folded
        ) {
          return {
            state: prevState,
            error: "Нельзя докупиться посреди активной раздачи",
          };
        }
        pushUndo(state);
        p.stack += amount;
        p.buyInTotal += amount;
        p.sittingOut = false;
        pushLog(
          state,
          "💰 " + p.name + " докупил +" + formatChips(amount, unit)
        );
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "SET_STACK": {
        if (state.street !== "IDLE") {
          return { state: prevState, error: "Редактируйте стек между раздачами" };
        }
        const p = findPlayerById(state, action.playerId);
        const newStack = Math.max(0, Math.round(Number(action.newStack) || 0));
        if (!p) return { state: prevState, error: "Игрок не найден" };
        pushUndo(state);
        const diff = newStack - p.stack;
        p.stack = newStack;
        if (action.adjustBuyIn !== false) {
          p.buyInTotal += diff;
        }
        pushLog(
          state,
          "✏️ Стек " + p.name + " изменён на " + formatChips(newStack, unit)
        );
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "START_HAND": {
        if (state.street !== "IDLE") {
          return { state: prevState, error: "Текущая раздача ещё не завершена" };
        }
        const eligible = sortedPlayers(
          state.players.filter((p) => !p.sittingOut && p.stack > 0)
        );
        if (eligible.length < 2) {
          return {
            state: prevState,
            error: "Нужно минимум 2 игрока с фишками",
          };
        }

        pushUndo(state);

        state.handNumber += 1;
        state.street = "PREFLOP";
        state.allInRunout = false;
        state.pots = [];
        state.lastResult = null;

        const eligibleIds = new Set(eligible.map((p) => p.id));
        for (const p of state.players) {
          p.inHand = eligibleIds.has(p.id);
          p.folded = false;
          p.allIn = false;
          p.streetBet = 0;
          p.handCommitted = 0;
          p.actedOnStreet = false;
          p.lastActionLabel = "";
        }

        // Advance dealer button
        let dealer = null;
        if (state.dealerSeat < 0) {
          dealer = eligible[0];
        } else {
          dealer = findNextSeatPlayer(eligible, state.dealerSeat, () => true);
        }
        state.dealerSeat = dealer.seat;

        let sbPlayer;
        let bbPlayer;
        if (eligible.length === 2) {
          // Heads-up: Dealer is Small Blind
          sbPlayer = dealer;
          bbPlayer = findNextSeatPlayer(eligible, sbPlayer.seat, () => true);
        } else {
          sbPlayer = findNextSeatPlayer(eligible, dealer.seat, () => true);
          bbPlayer = findNextSeatPlayer(eligible, sbPlayer.seat, () => true);
        }

        state.sbSeat = sbPlayer.seat;
        state.bbSeat = bbPlayer.seat;

        const sbPost = Math.min(sbPlayer.stack, state.settings.smallBlind);
        sbPlayer.stack -= sbPost;
        sbPlayer.streetBet = sbPost;
        sbPlayer.handCommitted = sbPost;
        if (sbPlayer.stack === 0) sbPlayer.allIn = true;
        sbPlayer.lastActionLabel =
          (sbPlayer.allIn ? "МБ Ва-банк " : "МБ ") + formatChips(sbPost, unit);

        const bbPost = Math.min(bbPlayer.stack, state.settings.bigBlind);
        bbPlayer.stack -= bbPost;
        bbPlayer.streetBet = bbPost;
        bbPlayer.handCommitted = bbPost;
        if (bbPlayer.stack === 0) bbPlayer.allIn = true;
        bbPlayer.lastActionLabel =
          (bbPlayer.allIn ? "ББ Ва-банк " : "ББ ") + formatChips(bbPost, unit);

        state.currentBet = Math.max(sbPost, bbPost);
        state.lastFullRaiseSize = state.settings.bigBlind;

        pushLog(
          state,
          "🃏 Раздача #" +
            state.handNumber +
            " • Дилер: " +
            dealer.name +
            " • Блайнды " +
            state.settings.smallBlind +
            "/" +
            state.settings.bigBlind
        );

        advanceTurnOrStreet(state, bbPlayer.seat, true);

        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "FOLD": {
        const check = validateActorTurn(state, action.actorId);
        if (check.error) return { state: prevState, error: check.error };
        const p = check.player;
        pushUndo(state);
        p.folded = true;
        p.actedOnStreet = true;
        p.lastActionLabel = "Пас";
        pushLog(state, "✖ " + p.name + " пасует");
        advanceTurnOrStreet(state, p.seat, false);
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "CHECK_CALL": {
        const check = validateActorTurn(state, action.actorId);
        if (check.error) return { state: prevState, error: check.error };
        const p = check.player;
        const toCall = Math.max(0, state.currentBet - p.streetBet);
        pushUndo(state);
        if (toCall === 0) {
          p.actedOnStreet = true;
          p.lastActionLabel = "Чек";
          pushLog(state, "✊ " + p.name + " чек");
        } else {
          const paid = Math.min(p.stack, toCall);
          p.stack -= paid;
          p.streetBet += paid;
          p.handCommitted += paid;
          p.actedOnStreet = true;
          if (p.stack === 0) {
            p.allIn = true;
            p.lastActionLabel = "Ва-банк " + formatChips(p.streetBet, unit);
            pushLog(
              state,
              "🔥 " + p.name + " колл ва-банк " + formatChips(p.streetBet, unit)
            );
          } else {
            p.lastActionLabel = "Колл " + formatChips(p.streetBet, unit);
            pushLog(
              state,
              "🪙 " +
                p.name +
                " коллирует " +
                formatChips(p.streetBet, unit) +
                " (+" +
                formatChips(paid, unit) +
                ")"
            );
          }
        }
        advanceTurnOrStreet(state, p.seat, false);
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "BET_RAISE": {
        const check = validateActorTurn(state, action.actorId);
        if (check.error) return { state: prevState, error: check.error };
        const p = check.player;
        const maxTotal = p.streetBet + p.stack;
        if (maxTotal <= state.currentBet) {
          return {
            state: prevState,
            error: "Недостаточно фишек для рейза — используйте Колл",
          };
        }

        const rawTarget = Math.round(Number(action.targetStreetBet) || 0);
        const minFullTotal =
          state.currentBet === 0
            ? state.settings.bigBlind
            : state.currentBet + state.lastFullRaiseSize;
        const effectiveMin = Math.min(minFullTotal, maxTotal);

        if (rawTarget < effectiveMin || rawTarget > maxTotal || rawTarget <= state.currentBet) {
          return {
            state: prevState,
            error:
              "Ставка должна быть от " +
              effectiveMin +
              " до " +
              maxTotal,
          };
        }

        pushUndo(state);
        const added = rawTarget - p.streetBet;
        const wasZeroBet = state.currentBet === 0;
        const raiseDiff = rawTarget - state.currentBet;

        p.stack -= added;
        p.streetBet = rawTarget;
        p.handCommitted += added;
        p.actedOnStreet = true;

        if (raiseDiff >= state.lastFullRaiseSize) {
          state.lastFullRaiseSize = raiseDiff;
        }
        state.currentBet = rawTarget;

        if (p.stack === 0) {
          p.allIn = true;
          p.lastActionLabel = "Ва-банк " + formatChips(rawTarget, unit);
          pushLog(
            state,
            "🔥 " + p.name + " ВА-БАНК " + formatChips(rawTarget, unit)
          );
        } else {
          const verb = wasZeroBet ? "Бет " : "Рейз ";
          p.lastActionLabel = verb + formatChips(rawTarget, unit);
          pushLog(
            state,
            "⬆ " +
              p.name +
              (wasZeroBet ? " ставит " : " повышает до ") +
              formatChips(rawTarget, unit) +
              " (+" +
              formatChips(added, unit) +
              ")"
          );
        }

        // Other active contenders must respond to the new bet
        for (const other of state.players) {
          if (
            other.id !== p.id &&
            other.inHand &&
            !other.folded &&
            !other.allIn
          ) {
            if (other.streetBet < state.currentBet) {
              other.actedOnStreet = false;
            }
          }
        }

        advanceTurnOrStreet(state, p.seat, false);
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "FORCE_SHOWDOWN": {
        if (state.street === "IDLE" || state.street === "SHOWDOWN") {
          return { state: prevState, error: "Сейчас нельзя перейти к вскрытию" };
        }
        pushUndo(state);
        state.allInRunout = false;
        enterShowdown(state);
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "ABORT_HAND": {
        if (state.street === "IDLE") {
          return { state: prevState, error: "Нет активной раздачи" };
        }
        pushUndo(state);
        for (const p of state.players) {
          if (p.handCommitted > 0) {
            p.stack += p.handCommitted;
          }
          p.handCommitted = 0;
          p.streetBet = 0;
          p.inHand = false;
          p.folded = false;
          p.allIn = false;
          p.actedOnStreet = false;
          p.lastActionLabel = "";
        }
        state.street = "IDLE";
        state.activeSeat = -1;
        state.currentBet = 0;
        state.pots = [];
        state.allInRunout = false;
        pushLog(state, "⚠️ Раздача #" + state.handNumber + " отменена, ставки возвращены");
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "AWARD_POTS": {
        if (state.street !== "SHOWDOWN") {
          return { state: prevState, error: "Банк можно раздать только на вскрытии" };
        }
        const potWinners = action.potWinners || {};
        for (const pot of state.pots) {
          const wIds = potWinners[pot.id];
          if (!Array.isArray(wIds) || wIds.length === 0) {
            return {
              state: prevState,
              error: "Выберите победителя для: " + pot.name,
            };
          }
          for (const wid of wIds) {
            if (!pot.eligibleIds.includes(wid)) {
              return {
                state: prevState,
                error: "Выбранный игрок не претендует на " + pot.name,
              };
            }
          }
        }

        pushUndo(state);
        const totalAwardedById = {};
        const summaryParts = [];

        for (const pot of state.pots) {
          const winnerIds = Array.from(new Set(potWinners[pot.id]));
          const winnerPlayers = winnerIds
            .map((id) => findPlayerById(state, id))
            .filter(Boolean);

          // Sort clockwise from left of dealer so odd chips follow standard poker rule
          const orderedWinners = [];
          let cursorSeat = state.dealerSeat;
          for (let i = 0; i < winnerPlayers.length; i++) {
            const next = findNextSeatPlayer(
              winnerPlayers.filter((w) => !orderedWinners.includes(w)),
              cursorSeat,
              () => true
            );
            if (next) {
              orderedWinners.push(next);
              cursorSeat = next.seat;
            }
          }

          const share = Math.floor(pot.amount / orderedWinners.length);
          const remainder = pot.amount % orderedWinners.length;

          orderedWinners.forEach((w, idx) => {
            const gain = share + (idx < remainder ? 1 : 0);
            w.stack += gain;
            totalAwardedById[w.id] = (totalAwardedById[w.id] || 0) + gain;
          });

          const names = orderedWinners.map((w) => w.name).join(" и ");
          summaryParts.push(
            pot.name +
              " (" +
              formatChips(pot.amount, unit) +
              ") → " +
              names
          );
        }

        for (const p of state.players) {
          p.handCommitted = 0;
          p.streetBet = 0;
          p.inHand = false;
          p.actedOnStreet = false;
        }

        const winnersArr = Object.keys(totalAwardedById).map((id) => {
          const p = findPlayerById(state, id);
          return {
            id,
            name: p ? p.name : id,
            amount: totalAwardedById[id],
          };
        });

        const summary = "🏆 " + summaryParts.join(" • ");
        state.street = "IDLE";
        state.activeSeat = -1;
        state.currentBet = 0;
        state.pots = [];
        state.allInRunout = false;
        state.lastResult = {
          handNumber: state.handNumber,
          summary,
          winners: winnersArr,
        };
        pushLog(state, summary);
        state.seq += 1;
        state.updatedAt = ts;
        return { state };
      }

      case "UNDO": {
        if (!state.undoStack || state.undoStack.length === 0) {
          return { state: prevState, error: "Нечего отменять" };
        }
        const remainingUndo = state.undoStack.slice(0, -1);
        const restored = clone(state.undoStack[state.undoStack.length - 1]);
        restored.undoStack = remainingUndo;
        restored.seq = state.seq + 1;
        restored.updatedAt = ts;
        pushLog(restored, "↩ Последнее действие отменено");
        return { state: restored };
      }

      case "RESET_TABLE": {
        const fresh = createInitialState({
          roomCode: state.roomCode,
          hostId: state.hostId,
          settings: state.settings,
          ts,
        });
        fresh.players = sortedPlayers(state.players).map((p) => ({
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          seat: p.seat,
          stack: state.settings.startingStack,
          buyInTotal: state.settings.startingStack,
          inHand: false,
          folded: false,
          allIn: false,
          sittingOut: false,
          isOfflineGuest: p.isOfflineGuest,
          streetBet: 0,
          handCommitted: 0,
          actedOnStreet: false,
          lastActionLabel: "",
        }));
        fresh.seq = state.seq + 1;
        pushLog(fresh, "🔄 Стол сброшен, стеки обновлены");
        return { state: fresh };
      }

      default:
        return { state: prevState, error: "Неизвестное действие: " + action.type };
    }
  }

  function getBetBounds(state, player) {
    if (!player) return null;
    const toCall = Math.max(0, state.currentBet - player.streetBet);
    const maxTotal = player.streetBet + player.stack;
    const canRaise = maxTotal > state.currentBet && player.stack > toCall;
    const minFullTotal =
      state.currentBet === 0
        ? state.settings.bigBlind
        : state.currentBet + state.lastFullRaiseSize;
    const minRaiseTotal = Math.min(minFullTotal, maxTotal);
    return {
      toCall,
      canCheck: toCall === 0,
      canCallAllIn: toCall >= player.stack && player.stack > 0,
      callCost: Math.min(toCall, player.stack),
      canRaise,
      minRaiseTotal,
      maxTotal,
    };
  }

  function calculateSettlements(players) {
    const ledger = sortedPlayers(players).map((p) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      buyInTotal: p.buyInTotal,
      stack: p.stack + (p.handCommitted || 0),
      net: p.stack + (p.handCommitted || 0) - p.buyInTotal,
    }));

    const debtors = ledger
      .filter((x) => x.net < 0)
      .map((x) => ({ name: x.name, avatar: x.avatar, amount: -x.net }))
      .sort((a, b) => b.amount - a.amount);

    const creditors = ledger
      .filter((x) => x.net > 0)
      .map((x) => ({ name: x.name, avatar: x.avatar, amount: x.net }))
      .sort((a, b) => b.amount - a.amount);

    const transfers = [];
    let i = 0;
    let j = 0;
    while (i < debtors.length && j < creditors.length) {
      const pay = Math.min(debtors[i].amount, creditors[j].amount);
      if (pay > 0) {
        transfers.push({
          fromName: debtors[i].name,
          fromAvatar: debtors[i].avatar,
          toName: creditors[j].name,
          toAvatar: creditors[j].avatar,
          amount: pay,
        });
      }
      debtors[i].amount -= pay;
      creditors[j].amount -= pay;
      if (debtors[i].amount === 0) i++;
      if (creditors[j].amount === 0) j++;
    }

    const totalNet = ledger.reduce((s, x) => s + x.net, 0);
    return { ledger, transfers, totalNet };
  }

  return {
    STREETS,
    MAX_PLAYERS,
    createInitialState,
    applyAction,
    getTotalPot,
    getBetBounds,
    calculateSettlements,
    formatChips,
    sortedPlayers,
  };
});
