(function () {
  "use strict";

  const Engine = window.PokerEngine;
  const Sync = window.PokerSync;

  const AVATARS = ["🦈", "🦁", "🐺", "🦊", "🦅", "🐻", "👑", "💎", "🔥", "🎩", "🃏", "🐉"];
  const STORAGE_PROFILE_KEY = "sk_poker_profile_v1";
  const STORAGE_ROOM_PREFIX = "sk_poker_room_v1_";
  const STORAGE_RECENTS_KEY = "sk_poker_recents_v1";

  let profile = null;
  profile = loadProfile();
  let currentRoomCode = null;
  let state = null;
  let syncConn = null;
  let soundEnabled = profile.sound !== false;
  let audioCtx = null;
  let raiseTarget = 0;
  let selectedPotWinners = {};
  let pendingSelfJoin = null;
  let prevTurnWasMine = false;
  let lobbySyncPreview = null;

  // DOM refs
  const lobbyScreen = document.getElementById("lobby-screen");
  const tableScreen = document.getElementById("table-screen");
  const lobbyTabs = document.getElementById("lobby-tabs");
  const lobbyForm = document.getElementById("lobby-form");
  const joinRoomGroup = document.getElementById("join-room-group");
  const createSettingsGroup = document.getElementById("create-settings-group");
  const inputRoomCode = document.getElementById("input-room-code");
  const inputPlayerName = document.getElementById("input-player-name");
  const avatarPicker = document.getElementById("avatar-picker");
  const inputSb = document.getElementById("input-sb");
  const inputBb = document.getElementById("input-bb");
  const inputStack = document.getElementById("input-stack");
  const inputUnit = document.getElementById("input-unit");
  const lobbySubmitBtn = document.getElementById("lobby-submit-btn");
  const roomPreviewHint = document.getElementById("room-preview-hint");
  const recentRoomsBox = document.getElementById("recent-rooms-box");

  const hdrRoomCode = document.getElementById("hdr-room-code");
  const syncStatusPill = document.getElementById("sync-status-pill");
  const btnInvite = document.getElementById("btn-invite");
  const btnSound = document.getElementById("btn-sound");
  const btnLedger = document.getElementById("btn-ledger");
  const btnMenu = document.getElementById("btn-menu");

  const streetBadge = document.getElementById("street-badge");
  const boardCardsGuide = document.getElementById("board-cards-guide");
  const potAmount = document.getElementById("pot-amount");
  const sidePotsPills = document.getElementById("side-pots-pills");
  const lastActionToast = document.getElementById("last-action-toast");
  const seatsGrid = document.getElementById("seats-grid");
  const controlsPanel = document.getElementById("controls-panel");

  const modalBackdrop = document.getElementById("modal-backdrop");
  const modalTitle = document.getElementById("modal-title");
  const modalBody = document.getElementById("modal-body");
  const modalClose = document.getElementById("modal-close");
  const toastBanner = document.getElementById("toast-banner");

  let lobbyMode = "create";
  let toastTimer = null;

  function loadProfile() {
    try {
      const raw = localStorage.getItem(STORAGE_PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && p.id) return p;
      }
    } catch (_) {}
    const fresh = {
      id: "p_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
      name: "",
      avatar: "🦈",
      sound: true,
    };
    try {
      localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(fresh));
    } catch (_) {}
    return fresh;
  }

  function saveProfile(p) {
    profile = p;
    try {
      localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(p));
    } catch (_) {}
  }

  function generateRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 5; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  function showToast(msg) {
    toastBanner.textContent = msg;
    toastBanner.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastBanner.classList.add("hidden");
    }, 2800);
  }

  function playTone(type) {
    if (!soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtx) audioCtx = new AudioCtx();
      if (audioCtx.state === "suspended") audioCtx.resume();

      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (type === "chip") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(1400, now);
        osc.frequency.exponentialRampToValueAtTime(900, now + 0.06);
        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.start(now);
        osc.stop(now + 0.09);
      } else if (type === "turn") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(660, now);
        osc.frequency.setValueAtTime(880, now + 0.08);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
        osc.start(now);
        osc.stop(now + 0.21);
      } else if (type === "win") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.09);
        osc.frequency.setValueAtTime(783.99, now + 0.18);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
        osc.start(now);
        osc.stop(now + 0.36);
      } else {
        osc.type = "sine";
        osc.frequency.setValueAtTime(340, now);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
        osc.start(now);
        osc.stop(now + 0.08);
      }
    } catch (_) {}
  }

  function haptic(ms) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(ms || 15);
      } catch (_) {}
    }
  }

  function loadSavedRoomState(code) {
    try {
      const raw = localStorage.getItem(STORAGE_ROOM_PREFIX + code);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveRoomStateLocal(st) {
    if (!st || !st.roomCode) return;
    try {
      localStorage.setItem(STORAGE_ROOM_PREFIX + st.roomCode, JSON.stringify(st));
      const recents = loadRecents().filter((r) => r.code !== st.roomCode);
      recents.unshift({
        code: st.roomCode,
        players: st.players.length,
        updatedAt: Date.now(),
      });
      localStorage.setItem(STORAGE_RECENTS_KEY, JSON.stringify(recents.slice(0, 4)));
    } catch (_) {}
  }

  function loadRecents() {
    try {
      const raw = localStorage.getItem(STORAGE_RECENTS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  function renderAvatarPicker() {
    avatarPicker.innerHTML = "";
    AVATARS.forEach((av) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "avatar-opt" + (profile.avatar === av ? " active" : "");
      btn.textContent = av;
      btn.onclick = () => {
        profile.avatar = av;
        saveProfile(profile);
        renderAvatarPicker();
      };
      avatarPicker.appendChild(btn);
    });
  }

  function setLobbyMode(mode) {
    lobbyMode = mode;
    lobbyTabs.querySelectorAll(".mode-tab").forEach((el) => {
      el.classList.toggle("active", el.dataset.mode === mode);
    });
    if (mode === "join") {
      joinRoomGroup.classList.remove("hidden");
      createSettingsGroup.classList.add("hidden");
      lobbySubmitBtn.textContent = "Сесть за стол";
    } else {
      joinRoomGroup.classList.add("hidden");
      createSettingsGroup.classList.remove("hidden");
      lobbySubmitBtn.textContent = "Создать стол и сесть";
    }
  }

  function renderRecentRooms() {
    const recents = loadRecents();
    if (!recents.length) {
      recentRoomsBox.classList.add("hidden");
      return;
    }
    recentRoomsBox.classList.remove("hidden");
    recentRoomsBox.innerHTML = '<div class="recent-title">Недавние столы</div>';
    recents.forEach((r) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "recent-btn";
      btn.innerHTML = `<span>Стол <strong>#${escapeHtml(r.code)}</strong> (${r.players} игр.)</span><span>Вернуться →</span>`;
      btn.onclick = () => {
        if (!inputPlayerName.value.trim() && !profile.name) {
          setLobbyMode("join");
          inputRoomCode.value = r.code;
          inputPlayerName.focus();
          return;
        }
        profile.name = inputPlayerName.value.trim() || profile.name;
        saveProfile(profile);
        enterRoom(r.code, false);
      };
      recentRoomsBox.appendChild(btn);
    });
  }

  function prefillJoinPreview(code) {
    if (lobbySyncPreview) {
      lobbySyncPreview.destroy();
      lobbySyncPreview = null;
    }
    const clean = (code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (clean.length < 4) {
      roomPreviewHint.textContent = "";
      return;
    }
    roomPreviewHint.textContent = "Поиск стола #" + clean + "...";
    lobbySyncPreview = Sync.createRoomSync({
      roomCode: clean,
      clientId: profile.id,
      onState: (remoteState) => {
        if (remoteState && remoteState.roomCode === clean) {
          saveRoomStateLocal(remoteState);
          roomPreviewHint.textContent =
            "✓ Стол найден (" +
            remoteState.players.length +
            " игр., блайнды " +
            remoteState.settings.smallBlind +
            "/" +
            remoteState.settings.bigBlind +
            ")";
        }
      },
    });
  }

  function enterRoom(code, isNewRoom, initialSettings) {
    if (lobbySyncPreview) {
      lobbySyncPreview.destroy();
      lobbySyncPreview = null;
    }
    if (syncConn) {
      syncConn.destroy();
      syncConn = null;
    }

    currentRoomCode = code.toUpperCase();
    updateBrowserUrl(currentRoomCode);

    const localSaved = loadSavedRoomState(currentRoomCode);
    const hadLocalTable =
      !isNewRoom && !!localSaved && Array.isArray(localSaved.players) && localSaved.players.length > 0;
    if (isNewRoom || !localSaved) {
      state = Engine.createInitialState({
        roomCode: currentRoomCode,
        hostId: isNewRoom ? profile.id : null,
        settings: initialSettings || {
          startingStack: Number(inputStack.value) || 1000,
          smallBlind: Number(inputSb.value) || 10,
          bigBlind: Number(inputBb.value) || 20,
          unitLabel: (inputUnit.value || "").trim(),
        },
      });
    } else {
      state = localSaved;
    }

    pendingSelfJoin = {
      type: "JOIN",
      id: profile.id,
      name: profile.name,
      avatar: profile.avatar,
      isOfflineGuest: false,
      ts: Date.now(),
    };

    // If new room, join immediately; if joining existing room, still join optimistically
    // and auto-reconcile if retained state arrives with a higher seq!
    const res = Engine.applyAction(state, pendingSelfJoin);
    if (!res.error) {
      state = res.state;
      saveRoomStateLocal(state);
    }

    lobbyScreen.classList.add("hidden");
    tableScreen.classList.remove("hidden");
    hdrRoomCode.textContent = currentRoomCode;
    btnSound.textContent = soundEnabled ? "🔊" : "🔇";

    syncConn = Sync.createRoomSync({
      roomCode: currentRoomCode,
      clientId: profile.id,
      onStatus: (status) => {
        syncStatusPill.classList.toggle("online", status === "online");
        syncStatusPill.classList.toggle("connecting", status !== "online");
        syncStatusPill.querySelector(".sync-label").textContent =
          status === "online" ? "Онлайн" : "Сеть...";
        if (status === "online") {
          if (isNewRoom || hadLocalTable) {
            if (!isNewRoom) syncConn.publishAction(pendingSelfJoin);
            syncConn.publishState(state);
          } else {
            syncConn.publishAction(pendingSelfJoin);
            syncConn.requestSync();
            setTimeout(() => {
              if (state && !state.hostId && syncConn && syncConn.isConnected()) {
                state.hostId = profile.id;
                saveRoomStateLocal(state);
                syncConn.publishState(state);
              }
            }, 1500);
          }
        }
      },
      onState: (remoteState) => {
        handleRemoteState(remoteState);
      },
      onAction: (action) => {
        handleRemoteAction(action);
      },
      onSyncRequest: () => {
        if (state && syncConn) {
          syncConn.publishState(state);
        }
      },
    });

    renderTable();
  }

  function handleRemoteState(remoteState) {
    if (!remoteState || remoteState.roomCode !== currentRoomCode) return;

    const localHasMe = state && state.players.some((p) => p.id === profile.id);
    const remoteHasMe = remoteState.players.some((p) => p.id === profile.id);

    // Adopt remote state if it has higher seq, OR if we were a brand new empty joiner (seq <= 2 and remote has more players or handNumber > 0)
    const shouldAdopt =
      !state ||
      remoteState.seq > state.seq ||
      (remoteState.seq === state.seq &&
        (remoteState.players.length > state.players.length ||
          (remoteState.hostId && state.hostId === profile.id && remoteState.hostId !== profile.id) ||
          remoteState.updatedAt > state.updatedAt)) ||
      (!remoteHasMe && remoteState.handNumber > state.handNumber);

    if (shouldAdopt) {
      let next = remoteState;
      // Self-healing merge: if we already joined locally but remote state arrived without us, re-apply our JOIN!
      if ((localHasMe || pendingSelfJoin) && !remoteHasMe && pendingSelfJoin) {
        const res = Engine.applyAction(next, pendingSelfJoin);
        if (!res.error) {
          next = res.state;
          if (syncConn) syncConn.publishState(next);
        }
      }
      state = next;
      saveRoomStateLocal(state);
      selectedPotWinners = {};
      renderTable();
    }
  }

  function handleRemoteAction(action) {
    if (!state || !action) return;
    const prevStreet = state.street;
    const res = Engine.applyAction(state, action);
    if (!res.error) {
      state = res.state;
      saveRoomStateLocal(state);
      if (state.street === "IDLE" && prevStreet !== "IDLE" && state.lastResult) {
        playTone("win");
      } else {
        playTone("chip");
      }
      renderTable();
    }
  }

  function dispatchAction(action) {
    if (!state) return;
    const prevStreet = state.street;
    const res = Engine.applyAction(state, Object.assign({ ts: Date.now() }, action));
    if (res.error) {
      showToast("⚠️ " + res.error);
      return false;
    }
    state = res.state;
    saveRoomStateLocal(state);

    if (action.type === "BET_RAISE" || action.type === "CHECK_CALL") {
      playTone("chip");
      haptic(15);
    } else if (action.type === "FOLD") {
      playTone("fold");
      haptic(10);
    } else if (action.type === "AWARD_POTS") {
      playTone("win");
      haptic(25);
    } else if (state.street === "IDLE" && prevStreet !== "IDLE" && state.lastResult) {
      playTone("win");
    }

    if (syncConn) {
      syncConn.publishAction(action);
      syncConn.publishState(state);
    }
    if (action.type !== "BET_RAISE") {
      raiseTarget = 0;
    }
    selectedPotWinners = {};
    renderTable();
    return true;
  }

  function updateBrowserUrl(code) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("room", code);
      window.history.replaceState({}, "", url.toString());
    } catch (_) {}
  }

  function getInviteUrl() {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", currentRoomCode);
    return url.toString();
  }

  function renderTable() {
    if (!state) return;
    const unit = state.settings.unitLabel;
    const totalPot = Engine.getTotalPot(state);

    // Street label & community card guide
    const streetNames = {
      IDLE: state.handNumber > 0 ? "РАУНД ЗАВЕРШЁН" : "ОЖИДАНИЕ ИГРОКОВ",
      PREFLOP: "ПРЕФЛОП • 0 КАРТ",
      FLOP: "ФЛОП • 3 КАРТЫ",
      TURN: "ТЁРН • 4 КАРТЫ",
      RIVER: "РИВЕР • 5 КАРТ",
      SHOWDOWN: "ВСКРЫТИЕ КАРТ",
    };
    streetBadge.textContent =
      (state.handNumber > 0 ? "#" + state.handNumber + " • " : "") +
      (streetNames[state.street] || state.street);

    const dealtCount =
      state.street === "FLOP"
        ? 3
        : state.street === "TURN"
        ? 4
        : state.street === "RIVER" || state.street === "SHOWDOWN"
        ? 5
        : 0;
    let cardsHtml = "";
    for (let i = 0; i < 5; i++) {
      cardsHtml += `<div class="card-slot ${i < dealtCount ? "dealt" : ""}">${
        i < dealtCount ? "♠" : ""
      }</div>`;
    }
    boardCardsGuide.innerHTML = cardsHtml;

    potAmount.textContent = Engine.formatChips(totalPot, unit);

    // Side pots pills on SHOWDOWN
    if (state.pots && state.pots.length > 0) {
      sidePotsPills.innerHTML = state.pots
        .map(
          (pot) =>
            `<span class="side-pot-pill">${escapeHtml(pot.name)}: ${Engine.formatChips(
              pot.amount,
              unit
            )}</span>`
        )
        .join("");
    } else {
      sidePotsPills.innerHTML = "";
    }

    lastActionToast.textContent =
      state.log.length > 0
        ? state.log[state.log.length - 1]
        : "Блайнды " + state.settings.smallBlind + "/" + state.settings.bigBlind;

    // Seats
    const sorted = Engine.sortedPlayers(state.players);
    seatsGrid.innerHTML = "";
    sorted.forEach((p) => {
      const isMe = p.id === profile.id;
      const isActive =
        state.street !== "IDLE" &&
        state.street !== "SHOWDOWN" &&
        state.activeSeat === p.seat;
      const card = document.createElement("div");
      card.className =
        "seat-card" +
        (isMe ? " is-me" : "") +
        (isActive ? " is-active" : "") +
        (p.folded || p.sittingOut ? " is-folded" : "") +
        (p.allIn ? " is-allin" : "");

      let badges = "";
      if (p.seat === state.dealerSeat) {
        badges += '<span class="pos-badge dealer" title="Дилер">D</span>';
      }
      if (state.street !== "IDLE" && p.seat === state.sbSeat) {
        badges += '<span class="pos-badge sb">МБ</span>';
      }
      if (state.street !== "IDLE" && p.seat === state.bbSeat) {
        badges += '<span class="pos-badge bb">ББ</span>';
      }

      let pillHtml = "";
      if (p.sittingOut) {
        pillHtml = '<span class="seat-action-pill fold">Пауза</span>';
      } else if (p.lastActionLabel) {
        const cls = p.folded ? "fold" : p.allIn ? "allin" : "";
        pillHtml = `<span class="seat-action-pill ${cls}">${escapeHtml(
          p.lastActionLabel
        )}</span>`;
      } else if (state.street !== "IDLE" && p.streetBet > 0) {
        pillHtml = `<span class="seat-action-pill">${Engine.formatChips(
          p.streetBet,
          unit
        )}</span>`;
      }

      card.innerHTML = `
        <div class="seat-top">
          <div class="seat-identity">
            <span class="seat-avatar">${escapeHtml(p.avatar || "🃏")}</span>
            <span class="seat-name">${escapeHtml(p.name)}</span>
            ${isMe ? '<span class="me-tag">ВЫ</span>' : ""}
            ${p.isOfflineGuest ? '<span class="me-tag">ГОСТЬ</span>' : ""}
          </div>
          <div class="seat-badges">${badges}</div>
        </div>
        <div class="seat-bottom">
          <span class="seat-stack">${Engine.formatChips(p.stack, unit)}</span>
          ${pillHtml}
        </div>
      `;
      seatsGrid.appendChild(card);
    });

    renderControls();
  }

  function renderControls() {
    const unit = state.settings.unitLabel;
    const me = state.players.find((p) => p.id === profile.id);
    const activePlayer = state.players.find((p) => p.seat === state.activeSeat);

    // Notify sound/vibration when turn switches to me
    const isMyTurnNow =
      activePlayer && activePlayer.id === profile.id && state.street !== "IDLE" && state.street !== "SHOWDOWN";
    if (isMyTurnNow && !prevTurnWasMine) {
      playTone("turn");
      haptic([25, 40, 25]);
    }
    prevTurnWasMine = !!isMyTurnNow;

    // 1. IDLE
    if (state.street === "IDLE") {
      const eligibleCount = state.players.filter((p) => !p.sittingOut && p.stack > 0).length;
      const needsRebuy = me && me.stack <= 0;
      let html = '<div class="idle-actions">';
      if (state.lastResult && state.lastResult.summary) {
        html += `<div class="result-banner">${escapeHtml(state.lastResult.summary)}</div>`;
      }
      if (needsRebuy) {
        html += `<button type="button" id="btn-quick-rebuy" class="btn-secondary">💰 У вас 0 фишек — Докупить +${Engine.formatChips(
          state.settings.startingStack,
          unit
        )}</button>`;
      }
      html += '<div class="idle-row">';
      if (state.undoStack && state.undoStack.length > 0) {
        html += '<button type="button" id="btn-undo" class="btn-secondary">↩ Отмена</button>';
      }
      if (eligibleCount < 2) {
        html += '<button type="button" id="btn-idle-invite" class="btn-primary">📲 Пригласить (QR)</button>';
        html += '<button type="button" id="btn-idle-guest" class="btn-secondary">👤 + Гость</button>';
      } else {
        html += `<button type="button" id="btn-start-hand" class="btn-primary">🃏 Раздать карты (#${
          state.handNumber + 1
        })</button>`;
      }
      html += "</div>";
      if (eligibleCount < 2) {
        html +=
          '<div style="text-align:center;font-size:12px;color:var(--text-muted);">Для старта нужно минимум 2 игрока с фишками</div>';
      }
      html += "</div>";
      controlsPanel.innerHTML = html;

      const btnStart = document.getElementById("btn-start-hand");
      if (btnStart) {
        btnStart.onclick = () => dispatchAction({ type: "START_HAND" });
      }
      const btnIdleInvite = document.getElementById("btn-idle-invite");
      if (btnIdleInvite) {
        btnIdleInvite.onclick = openInviteModal;
      }
      const btnIdleGuest = document.getElementById("btn-idle-guest");
      if (btnIdleGuest) {
        btnIdleGuest.onclick = () => {
          openMenuModal();
          const guestInp = document.getElementById("guest-name-input");
          if (guestInp) guestInp.focus();
        };
      }
      const btnUndo = document.getElementById("btn-undo");
      if (btnUndo) {
        btnUndo.onclick = () => dispatchAction({ type: "UNDO" });
      }
      const btnQuickRebuy = document.getElementById("btn-quick-rebuy");
      if (btnQuickRebuy && me) {
        btnQuickRebuy.onclick = () =>
          dispatchAction({
            type: "REBUY",
            playerId: me.id,
            amount: state.settings.startingStack,
          });
      }
      return;
    }

    // 2. SHOWDOWN
    if (state.street === "SHOWDOWN") {
      // Pre-init selectedPotWinners cleanly
      state.pots.forEach((pot) => {
        if (!selectedPotWinners[pot.id]) {
          selectedPotWinners[pot.id] = [];
        }
      });

      let html = '<div class="showdown-box">';
      html +=
        '<div class="turn-banner"><span>🏆 Выберите победителя (или нескольких для делёжки)</span></div>';

      state.pots.forEach((pot) => {
        const selected = selectedPotWinners[pot.id] || [];
        html += `<div class="pot-winner-card">
          <div class="pot-winner-title">
            <span>${escapeHtml(pot.name)}</span>
            <span>${Engine.formatChips(pot.amount, unit)}</span>
          </div>
          <div class="winner-chips-list">`;
        pot.eligibleIds.forEach((pid) => {
          const pl = state.players.find((x) => x.id === pid);
          if (!pl) return;
          const isSel = selected.includes(pid);
          html += `<button type="button" class="winner-chip-btn ${
            isSel ? "selected" : ""
          }" data-pot="${pot.id}" data-pid="${pid}">${escapeHtml(
            pl.avatar + " " + pl.name
          )}</button>`;
        });
        html += "</div></div>";
      });
      html += "</div>";

      const allSelected = state.pots.every(
        (pot) => (selectedPotWinners[pot.id] || []).length > 0
      );
      html += '<div class="idle-row">';
      if (state.undoStack && state.undoStack.length > 0) {
        html += '<button type="button" id="btn-undo" class="btn-secondary">↩ Назад</button>';
      }
      html += `<button type="button" id="btn-award-pots" class="btn-primary ${
        allSelected ? "" : "btn-muted"
      }">🏆 Отдать банк</button></div>`;

      controlsPanel.innerHTML = html;

      controlsPanel.querySelectorAll(".winner-chip-btn").forEach((btn) => {
        btn.onclick = () => {
          const potId = btn.dataset.pot;
          const pid = btn.dataset.pid;
          const cur = selectedPotWinners[potId] || [];
          if (cur.includes(pid)) {
            selectedPotWinners[potId] = cur.filter((x) => x !== pid);
          } else {
            selectedPotWinners[potId] = cur.concat(pid);
          }
          renderControls();
        };
      });

      const btnAward = document.getElementById("btn-award-pots");
      if (btnAward) {
        btnAward.onclick = () => {
          if (!allSelected) {
            showToast("👆 Сначала нажмите на имя победителя выше!");
            return;
          }
          dispatchAction({ type: "AWARD_POTS", potWinners: selectedPotWinners });
        };
      }
      const btnUndo = document.getElementById("btn-undo");
      if (btnUndo) {
        btnUndo.onclick = () => dispatchAction({ type: "UNDO" });
      }
      return;
    }

    // 3. ACTIVE TURN
    const canControlActive =
      activePlayer &&
      (activePlayer.id === profile.id ||
        activePlayer.isOfflineGuest ||
        state.settings.allowAnyPlayerControls);

    if (!canControlActive || !activePlayer) {
      const waitName = activePlayer
        ? activePlayer.avatar + " " + activePlayer.name
        : "...";
      controlsPanel.innerHTML = `
        <div class="waiting-bar">
          <div class="waiting-info">⏳ Сейчас ходит: <strong>${escapeHtml(waitName)}</strong></div>
          ${
            state.undoStack && state.undoStack.length > 0
              ? '<button type="button" id="btn-undo" class="btn-secondary">↩ Отменить</button>'
              : ""
          }
        </div>
      `;
      const btnUndo = document.getElementById("btn-undo");
      if (btnUndo) {
        btnUndo.onclick = () => dispatchAction({ type: "UNDO" });
      }
      return;
    }

    // Active betting controls
    const bounds = Engine.getBetBounds(state, activePlayer);
    const totalPot = Engine.getTotalPot(state);
    const stepSize = Math.max(1, state.settings.smallBlind);

    if (
      !raiseTarget ||
      raiseTarget < bounds.minRaiseTotal ||
      raiseTarget > bounds.maxTotal
    ) {
      raiseTarget = bounds.minRaiseTotal;
    }

    const addedForRaise = Math.max(0, raiseTarget - activePlayer.streetBet);
    const isBet = state.currentBet === 0;
    const isAllInRaise = raiseTarget >= bounds.maxTotal;
    const raiseVerb = isAllInRaise ? "Ва-банк" : isBet ? "Бет" : "Рейз до";

    // Smart presets
    const p1 = bounds.minRaiseTotal;
    const p2 = Math.min(
      bounds.maxTotal,
      Math.max(
        bounds.minRaiseTotal,
        state.street === "PREFLOP" && state.currentBet <= state.settings.bigBlind
          ? state.settings.bigBlind * 2
          : Math.round((totalPot / 2) / stepSize) * stepSize + state.currentBet
      )
    );
    const p3 = Math.min(
      bounds.maxTotal,
      Math.max(
        bounds.minRaiseTotal,
        state.street === "PREFLOP" && state.currentBet <= state.settings.bigBlind
          ? state.settings.bigBlind * 3
          : totalPot + bounds.toCall + activePlayer.streetBet
      )
    );
    const p2Label =
      state.street === "PREFLOP" && state.currentBet <= state.settings.bigBlind
        ? "2× ББ"
        : "½ Банка";
    const p3Label =
      state.street === "PREFLOP" && state.currentBet <= state.settings.bigBlind
        ? "3× ББ"
        : "Банк";

    const bannerText =
      activePlayer.id === profile.id
        ? "⚡ ВАШ ХОД"
        : "🎮 Ход за игрока: " + activePlayer.avatar + " " + activePlayer.name;

    let html = `
      <div class="turn-banner">
        <span>${escapeHtml(bannerText)}</span>
        <span>Стек: ${Engine.formatChips(activePlayer.stack, unit)}</span>
      </div>
    `;

    if (bounds.canRaise) {
      html += `
        <div class="bet-sizing-box">
          <div class="sizing-presets">
            <button type="button" class="preset-chip" data-val="${p1}">Мин (${p1})</button>
            <button type="button" class="preset-chip" data-val="${p2}">${p2Label}</button>
            <button type="button" class="preset-chip" data-val="${p3}">${p3Label}</button>
            <button type="button" class="preset-chip" data-val="${bounds.maxTotal}">Ва-банк</button>
          </div>
          <div class="slider-row">
            <button type="button" id="btn-step-minus" class="step-btn">−</button>
            <input type="range" id="raise-slider" class="raise-slider"
              min="${bounds.minRaiseTotal}" max="${bounds.maxTotal}" step="1" value="${raiseTarget}" />
            <button type="button" id="btn-step-plus" class="step-btn">+</button>
            <input type="number" id="exact-bet-input" class="exact-bet-input"
              min="${bounds.minRaiseTotal}" max="${bounds.maxTotal}" value="${raiseTarget}" inputmode="numeric" />
          </div>
        </div>
      `;
    }

    const callLabel = bounds.canCheck
      ? "Чек"
      : bounds.canCallAllIn
      ? "Ва-банк"
      : "Колл";
    const callSub = bounds.canCheck
      ? "бесплатно"
      : "+" + Engine.formatChips(bounds.callCost, unit);

    html += `
      <div class="action-buttons-row">
        <button type="button" id="btn-fold" class="act-btn act-fold">
          <span>Пас</span>
          <small>сброс</small>
        </button>
        <button type="button" id="btn-call" class="act-btn act-call">
          <span>${callLabel}</span>
          <small>${callSub}</small>
        </button>
        ${
          bounds.canRaise
            ? `<button type="button" id="btn-raise" class="act-btn act-raise">
                <span id="raise-btn-title">${raiseVerb} ${Engine.formatChips(raiseTarget, unit)}</span>
                <small id="raise-btn-sub">докинуть +${Engine.formatChips(addedForRaise, unit)}</small>
              </button>`
            : `<button type="button" class="act-btn act-raise" disabled style="opacity:0.4">
                <span>Рейз</span>
                <small>недоступен</small>
              </button>`
        }
      </div>
    `;

    controlsPanel.innerHTML = html;

    function syncRaiseUi(val) {
      const clamped = Math.max(
        bounds.minRaiseTotal,
        Math.min(bounds.maxTotal, Math.round(Number(val) || bounds.minRaiseTotal))
      );
      raiseTarget = clamped;
      const slider = document.getElementById("raise-slider");
      const numInp = document.getElementById("exact-bet-input");
      const titleEl = document.getElementById("raise-btn-title");
      const subEl = document.getElementById("raise-btn-sub");
      if (slider) slider.value = clamped;
      if (numInp && document.activeElement !== numInp) numInp.value = clamped;
      if (titleEl && subEl) {
        const allIn = clamped >= bounds.maxTotal;
        const verb = allIn ? "Ва-банк" : state.currentBet === 0 ? "Бет" : "Рейз до";
        titleEl.textContent = verb + " " + Engine.formatChips(clamped, unit);
        subEl.textContent =
          "докинуть +" + Engine.formatChips(Math.max(0, clamped - activePlayer.streetBet), unit);
      }
    }

    controlsPanel.querySelectorAll(".preset-chip").forEach((b) => {
      b.onclick = () => syncRaiseUi(Number(b.dataset.val));
    });

    const slider = document.getElementById("raise-slider");
    if (slider) {
      slider.oninput = () => syncRaiseUi(slider.value);
    }
    const numInp = document.getElementById("exact-bet-input");
    if (numInp) {
      numInp.onchange = () => syncRaiseUi(numInp.value);
      numInp.oninput = () => {
        const v = Number(numInp.value);
        if (v >= bounds.minRaiseTotal && v <= bounds.maxTotal) {
          syncRaiseUi(v);
        }
      };
    }
    const minusBtn = document.getElementById("btn-step-minus");
    if (minusBtn) minusBtn.onclick = () => syncRaiseUi(raiseTarget - stepSize);
    const plusBtn = document.getElementById("btn-step-plus");
    if (plusBtn) plusBtn.onclick = () => syncRaiseUi(raiseTarget + stepSize);

    document.getElementById("btn-fold").onclick = () =>
      dispatchAction({ type: "FOLD", actorId: activePlayer.id });
    document.getElementById("btn-call").onclick = () =>
      dispatchAction({ type: "CHECK_CALL", actorId: activePlayer.id });
    const raiseBtn = document.getElementById("btn-raise");
    if (raiseBtn) {
      raiseBtn.onclick = () =>
        dispatchAction({
          type: "BET_RAISE",
          actorId: activePlayer.id,
          targetStreetBet: raiseTarget,
        });
    }
  }

  // ========== MODALS ==========
  function openModal(title, renderFn) {
    modalTitle.textContent = title;
    modalBody.innerHTML = "";
    renderFn(modalBody);
    modalBackdrop.classList.remove("hidden");
  }

  function closeModal() {
    modalBackdrop.classList.add("hidden");
  }

  function openInviteModal() {
    openModal("📲 Пригласить за стол", (body) => {
      const inviteUrl = getInviteUrl();
      let qrHtml = '<div style="color:#111;font-size:13px;">QR недоступен</div>';
      if (typeof window.qrcode === "function") {
        try {
          const qr = window.qrcode(0, "M");
          qr.addData(inviteUrl);
          qr.make();
          qrHtml = qr.createSvgTag({ scalable: true, margin: 0 });
        } catch (_) {}
      }

      body.innerHTML = `
        <div class="qr-box">${qrHtml}</div>
        <div class="invite-code-big">${escapeHtml(currentRoomCode)}</div>
        <div style="text-align:center;font-size:13px;color:var(--text-muted);">
          Друзья могут отсканировать QR камерой телефона или открыть ссылку — имя вводится за 2 секунды!
        </div>
        <button type="button" id="btn-copy-link" class="btn-primary">📋 Скопировать ссылку</button>
        ${
          navigator.share
            ? '<button type="button" id="btn-native-share" class="btn-secondary">📤 Поделиться в Telegram / WhatsApp</button>'
            : ""
        }
      `;

      document.getElementById("btn-copy-link").onclick = async () => {
        try {
          await navigator.clipboard.writeText(inviteUrl);
          showToast("✓ Ссылка скопирована!");
        } catch (_) {
          prompt("Скопируйте ссылку:", inviteUrl);
        }
      };

      const shareBtn = document.getElementById("btn-native-share");
      if (shareBtn) {
        shareBtn.onclick = async () => {
          try {
            await navigator.share({
              title: "Покер стол #" + currentRoomCode,
              text: "Заходи за покерный стол #" + currentRoomCode + "!",
              url: inviteUrl,
            });
          } catch (_) {}
        };
      }
    });
  }

  function openLedgerModal() {
    openModal("📊 Касса, докуп и расчёт", (body) => {
      const unit = state.settings.unitLabel;
      const { ledger, transfers } = Engine.calculateSettlements(state.players);

      let rowsHtml = "";
      ledger.forEach((row) => {
        const netSign = row.net > 0 ? "+" : "";
        const netCls = row.net > 0 ? "pos" : row.net < 0 ? "neg" : "zero";
        rowsHtml += `
          <div class="ledger-row">
            <div>
              <div style="font-weight:700;font-size:14px;">${escapeHtml(
                row.avatar + " " + row.name
              )}</div>
              <div style="font-size:11px;color:var(--text-muted);">
                Вход: ${Engine.formatChips(row.buyInTotal, unit)} • Стек: ${Engine.formatChips(
                  row.stack,
                  unit
                )}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="ledger-net ${netCls}">${netSign}${Engine.formatChips(
                row.net,
                unit
              )}</span>
              <button type="button" class="btn-secondary btn-rebuy-player" data-pid="${
                row.id
              }" style="padding:6px 9px;font-size:12px;">+${
          state.settings.startingStack
        }</button>
            </div>
          </div>
        `;
      });

      let transfersHtml = "";
      if (transfers.length === 0) {
        transfersHtml =
          '<div style="font-size:13px;color:var(--text-muted);">Все при своих — переводов нет.</div>';
      } else {
        transfersHtml = transfers
          .map(
            (t) =>
              `<div class="ledger-row">
                <span>${escapeHtml(t.fromAvatar + " " + t.fromName)} → ${escapeHtml(
                t.toAvatar + " " + t.toName
              )}</span>
                <strong style="font-family:var(--font-mono);color:var(--gold);">${Engine.formatChips(
                  t.amount,
                  unit
                )}</strong>
              </div>`
          )
          .join("");
      }

      body.innerHTML = `
        <div style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">Игроки и докупы</div>
        ${rowsHtml}
        <div style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;margin-top:4px;">Кто кому переводит в конце игры</div>
        ${transfersHtml}
      `;

      body.querySelectorAll(".btn-rebuy-player").forEach((b) => {
        b.onclick = () => {
          const ok = dispatchAction({
            type: "REBUY",
            playerId: b.dataset.pid,
            amount: state.settings.startingStack,
          });
          if (ok) {
            closeModal();
            openLedgerModal();
          }
        };
      });
    });
  }

  function openMenuModal() {
    openModal("⚙️ Управление столом", (body) => {
      const sorted = Engine.sortedPlayers(state.players);
      const dealerOpts = sorted
        .map(
          (p) =>
            `<option value="${p.seat}" ${
              p.seat === state.dealerSeat ? "selected" : ""
            }>${escapeHtml(p.avatar + " " + p.name)}</option>`
        )
        .join("");

      const logHtml =
        state.log.length > 0
          ? state.log
              .slice()
              .reverse()
              .map((l) => `<div>${escapeHtml(l)}</div>`)
              .join("")
          : "<div>История пока пуста</div>";

      body.innerHTML = `
        <div class="field-group">
          <label>Добавить игрока без телефона</label>
          <div style="display:flex;gap:8px;">
            <input id="guest-name-input" type="text" maxlength="20" placeholder="Имя друга" />
            <button type="button" id="btn-add-guest" class="btn-secondary" style="white-space:nowrap;">+ Добавить</button>
          </div>
        </div>

        <div class="field-group">
          <label>Блайнды и стартовый стек</label>
          <div class="inline-two">
            <div class="mini-input"><span>МБ</span><input id="set-sb" type="number" min="1" value="${
              state.settings.smallBlind
            }" /></div>
            <div class="mini-input"><span>ББ</span><input id="set-bb" type="number" min="2" value="${
              state.settings.bigBlind
            }" /></div>
          </div>
          <div class="inline-two">
            <div class="mini-input"><span>Стек</span><input id="set-stack" type="number" min="20" value="${
              state.settings.startingStack
            }" /></div>
            <div class="mini-input"><span>Валюта</span><input id="set-unit" type="text" maxlength="4" value="${escapeHtml(
              state.settings.unitLabel
            )}" /></div>
          </div>
          <label style="display:flex;align-items:center;gap:8px;text-transform:none;font-size:13px;color:var(--text-main);margin-top:4px;">
            <input type="checkbox" id="set-any-controls" ${
              state.settings.allowAnyPlayerControls ? "checked" : ""
            } />
            Разрешить любому нажимать за активного игрока
          </label>
          <button type="button" id="btn-save-settings" class="btn-secondary">Сохранить настройки</button>
        </div>

        ${
          state.street === "IDLE" && sorted.length > 0
            ? `<div class="field-group">
                <label>Баттон дилера (D)</label>
                <div style="display:flex;gap:8px;">
                  <select id="select-dealer" style="flex:1;background:#0b1118;color:#fff;border:1px solid var(--border-subtle);border-radius:10px;padding:10px;">${dealerOpts}</select>
                  <button type="button" id="btn-move-dealer" class="btn-secondary">Применить</button>
                </div>
              </div>`
            : ""
        }

        <div class="field-group">
          <label>Управление раздачей</label>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${
              state.street !== "IDLE" && state.street !== "SHOWDOWN"
                ? '<button type="button" id="btn-force-showdown" class="btn-secondary">🃏 Вскрыться сейчас</button>'
                : ""
            }
            ${
              state.street !== "IDLE"
                ? '<button type="button" id="btn-abort-hand" class="btn-danger">⚠️ Отменить раздачу</button>'
                : ""
            }
            <button type="button" id="btn-reset-table" class="btn-danger">🔄 Сбросить все стеки</button>
            <button type="button" id="btn-leave-table" class="btn-secondary">🚪 Выйти в меню</button>
          </div>
        </div>

        <div class="field-group">
          <label>Игроки за столом</label>
          ${sorted
            .map(
              (p) => `<div class="ledger-row">
                <span>${escapeHtml(p.avatar + " " + p.name)}</span>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn-secondary btn-sit-out" data-pid="${
                    p.id
                  }" style="padding:5px 8px;font-size:12px;">${
                p.sittingOut ? "Вернуть" : "Пауза"
              }</button>
                  <button type="button" class="btn-danger btn-kick-player" data-pid="${
                    p.id
                  }" style="padding:5px 8px;font-size:12px;">✕</button>
                </div>
              </div>`
            )
            .join("")}
        </div>

        <div class="field-group">
          <label>Лог раздач</label>
          <div class="log-list">${logHtml}</div>
        </div>
      `;

      document.getElementById("btn-add-guest").onclick = () => {
        const name = document.getElementById("guest-name-input").value.trim();
        if (!name) return showToast("Введите имя гостя");
        const guestId = "guest_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 5);
        const av = AVATARS[(state.players.length + 3) % AVATARS.length];
        if (
          dispatchAction({
            type: "JOIN",
            id: guestId,
            name,
            avatar: av,
            isOfflineGuest: true,
          })
        ) {
          closeModal();
          showToast("✓ Гость " + name + " добавлен");
        }
      };

      document.getElementById("btn-save-settings").onclick = () => {
        dispatchAction({
          type: "UPDATE_SETTINGS",
          settings: {
            smallBlind: Number(document.getElementById("set-sb").value),
            bigBlind: Number(document.getElementById("set-bb").value),
            startingStack: Number(document.getElementById("set-stack").value),
            unitLabel: document.getElementById("set-unit").value.trim(),
            allowAnyPlayerControls: document.getElementById("set-any-controls").checked,
          },
        });
        closeModal();
      };

      const btnDealer = document.getElementById("btn-move-dealer");
      if (btnDealer) {
        btnDealer.onclick = () => {
          const seat = Number(document.getElementById("select-dealer").value);
          dispatchAction({ type: "MOVE_DEALER", seat });
          closeModal();
        };
      }

      const btnForce = document.getElementById("btn-force-showdown");
      if (btnForce) {
        btnForce.onclick = () => {
          dispatchAction({ type: "FORCE_SHOWDOWN" });
          closeModal();
        };
      }

      const btnAbort = document.getElementById("btn-abort-hand");
      if (btnAbort) {
        btnAbort.onclick = () => {
          dispatchAction({ type: "ABORT_HAND" });
          closeModal();
        };
      }

      document.getElementById("btn-reset-table").onclick = () => {
        if (confirm("Сбросить все стеки и начать заново?")) {
          dispatchAction({ type: "RESET_TABLE" });
          closeModal();
        }
      };

      document.getElementById("btn-leave-table").onclick = () => {
        closeModal();
        if (syncConn) syncConn.destroy();
        syncConn = null;
        currentRoomCode = null;
        tableScreen.classList.add("hidden");
        lobbyScreen.classList.remove("hidden");
        const url = new URL(window.location.href);
        url.searchParams.delete("room");
        window.history.replaceState({}, "", url.toString());
        renderRecentRooms();
      };

      body.querySelectorAll(".btn-sit-out").forEach((b) => {
        b.onclick = () => {
          dispatchAction({ type: "TOGGLE_SIT_OUT", playerId: b.dataset.pid });
          closeModal();
        };
      });
      body.querySelectorAll(".btn-kick-player").forEach((b) => {
        b.onclick = () => {
          if (dispatchAction({ type: "REMOVE_PLAYER", playerId: b.dataset.pid })) {
            closeModal();
            openMenuModal();
          }
        };
      });
    });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ========== INIT EVENT WIRING ==========
  lobbyTabs.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.onclick = () => setLobbyMode(tab.dataset.mode);
  });

  document.getElementById("blinds-presets").querySelectorAll(".pill-btn").forEach((b) => {
    b.onclick = () => {
      document
        .getElementById("blinds-presets")
        .querySelectorAll(".pill-btn")
        .forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      inputSb.value = b.dataset.sb;
      inputBb.value = b.dataset.bb;
    };
  });

  document.getElementById("stack-presets").querySelectorAll(".pill-btn").forEach((b) => {
    b.onclick = () => {
      document
        .getElementById("stack-presets")
        .querySelectorAll(".pill-btn")
        .forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      inputStack.value = b.dataset.stack;
    };
  });

  inputRoomCode.addEventListener("input", () => {
    inputRoomCode.value = inputRoomCode.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    prefillJoinPreview(inputRoomCode.value);
  });

  lobbyForm.onsubmit = (e) => {
    e.preventDefault();
    const name = inputPlayerName.value.trim();
    if (!name) {
      showToast("Введите ваше имя");
      inputPlayerName.focus();
      return;
    }
    profile.name = name;
    saveProfile(profile);

    if (lobbyMode === "join") {
      const code = inputRoomCode.value.trim().toUpperCase();
      if (code.length < 3) {
        showToast("Введите код стола");
        inputRoomCode.focus();
        return;
      }
      enterRoom(code, false);
    } else {
      const code = generateRoomCode();
      enterRoom(code, true, {
        startingStack: Math.max(20, Number(inputStack.value) || 1000),
        smallBlind: Math.max(1, Number(inputSb.value) || 10),
        bigBlind: Math.max(2, Number(inputBb.value) || 20),
        unitLabel: (inputUnit.value || "").trim(),
        allowAnyPlayerControls: false,
      });
    }
  };

  btnInvite.onclick = openInviteModal;
  btnLedger.onclick = openLedgerModal;
  btnMenu.onclick = openMenuModal;
  btnSound.onclick = () => {
    soundEnabled = !soundEnabled;
    profile.sound = soundEnabled;
    saveProfile(profile);
    btnSound.textContent = soundEnabled ? "🔊" : "🔇";
  };

  modalClose.onclick = closeModal;
  modalBackdrop.onclick = (e) => {
    if (e.target === modalBackdrop) closeModal();
  };

  // Boot
  inputPlayerName.value = profile.name || "";
  renderAvatarPicker();
  renderRecentRooms();

  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get("room") || window.location.hash.replace("#", "") || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

  if (urlRoom.length >= 3) {
    setLobbyMode("join");
    inputRoomCode.value = urlRoom;
    prefillJoinPreview(urlRoom);
    // If we already know the player's saved name AND they already visited this room locally, auto-rejoin!
    const savedLocal = loadSavedRoomState(urlRoom);
    if (
      savedLocal &&
      profile.name &&
      savedLocal.players.some((p) => p.id === profile.id)
    ) {
      enterRoom(urlRoom, false);
    }
  } else {
    setLobbyMode("create");
  }
})();
