(function (root) {
  "use strict";

  const BROKER_URLS = [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt",
  ];

  function uid() {
    return (
      Date.now().toString(36) +
      "_" +
      Math.random().toString(36).slice(2, 9)
    );
  }

  function createRoomSync(opts) {
    const roomCode = String(opts.roomCode || "").toUpperCase();
    const clientId = opts.clientId || "c_" + uid();
    const onState = opts.onState || function () {};
    const onAction = opts.onAction || function () {};
    const onSyncRequest = opts.onSyncRequest || function () {};
    const onStatus = opts.onStatus || function () {};

    const prefix = "sk-poker-v1/" + roomCode;
    const topicState = prefix + "/state";
    const topicAction = prefix + "/action";
    const topicSyncReq = prefix + "/sync_req";

    const seenIds = [];
    const seenSet = new Set();
    let destroyed = false;
    const clients = [];
    const connectedBrokers = new Set();
    let bc = null;

    function rememberMsgId(id) {
      if (!id) return false;
      if (seenSet.has(id)) return true;
      seenSet.add(id);
      seenIds.push(id);
      if (seenIds.length > 400) {
        const old = seenIds.shift();
        seenSet.delete(old);
      }
      return false;
    }

    function updateStatus() {
      if (destroyed) return;
      if (connectedBrokers.size > 0) {
        onStatus("online", connectedBrokers.size);
      } else {
        onStatus("connecting", 0);
      }
    }

    function handlePayload(topic, rawText) {
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch (_) {
        return;
      }
      if (!parsed) return;

      if (topic === topicState) {
        if (parsed.senderId === clientId && parsed.echoSelf !== true) {
          // Even if echoed back from broker, still pass to onState which compares seq
        }
        if (parsed.state) {
          onState(parsed.state, parsed.senderId);
        }
      } else if (topic === topicAction) {
        if (parsed.senderId === clientId) return;
        if (rememberMsgId(parsed.msgId)) return;
        if (parsed.action) {
          onAction(parsed.action, parsed.senderId);
        }
      } else if (topic === topicSyncReq) {
        if (parsed.senderId === clientId) return;
        if (rememberMsgId(parsed.msgId)) return;
        onSyncRequest(parsed.senderId);
      }
    }

    // 1. BroadcastChannel for instant same-device multi-tab sync
    if (typeof BroadcastChannel !== "undefined") {
      try {
        bc = new BroadcastChannel("poker-chips-" + roomCode);
        bc.onmessage = function (ev) {
          if (!ev || !ev.data) return;
          handlePayload(ev.data.topic, JSON.stringify(ev.data.payload));
        };
      } catch (_) {
        bc = null;
      }
    }

    // 2. Connect to redundant MQTT-over-WSS brokers
    function startBrokers() {
      if (typeof root.mqtt === "undefined" || !root.mqtt.connect) {
        onStatus("offline", 0);
        return;
      }
      updateStatus();

      BROKER_URLS.forEach(function (url, idx) {
        try {
          const mqttClient = root.mqtt.connect(url, {
            clientId: "pk_" + roomCode + "_" + clientId + "_" + idx + "_" + Math.random().toString(36).slice(2, 5),
            clean: true,
            connectTimeout: 8000,
            reconnectPeriod: 2500,
            keepalive: 25,
          });

          mqttClient.on("connect", function () {
            if (destroyed) {
              mqttClient.end(true);
              return;
            }
            connectedBrokers.add(url);
            updateStatus();
            mqttClient.subscribe([topicState, topicAction, topicSyncReq], { qos: 1 });
          });

          mqttClient.on("message", function (topic, message) {
            if (destroyed) return;
            handlePayload(topic, message.toString());
          });

          mqttClient.on("close", function () {
            connectedBrokers.delete(url);
            updateStatus();
          });

          mqttClient.on("offline", function () {
            connectedBrokers.delete(url);
            updateStatus();
          });

          mqttClient.on("error", function () {
            connectedBrokers.delete(url);
            updateStatus();
          });

          clients.push(mqttClient);
        } catch (_) {
          // Ignore single broker init error
        }
      });
    }

    function publishRaw(topic, payloadObj, optsPub) {
      const json = JSON.stringify(payloadObj);
      if (bc) {
        try {
          bc.postMessage({ topic, payload: payloadObj });
        } catch (_) {}
      }
      clients.forEach(function (c) {
        if (c && c.connected) {
          try {
            c.publish(topic, json, optsPub || { qos: 1, retain: false });
          } catch (_) {}
        }
      });
    }

    function publishState(state) {
      // Trim undoStack in network payload slightly if huge, keep up to 6
      const netState = Object.assign({}, state, {
        undoStack: Array.isArray(state.undoStack)
          ? state.undoStack.slice(-6)
          : [],
      });
      publishRaw(
        topicState,
        {
          msgId: uid(),
          senderId: clientId,
          ts: Date.now(),
          state: netState,
        },
        { qos: 1, retain: true }
      );
    }

    function publishAction(action) {
      const msgId = uid();
      rememberMsgId(msgId);
      publishRaw(
        topicAction,
        {
          msgId,
          senderId: clientId,
          ts: Date.now(),
          action,
        },
        { qos: 1, retain: false }
      );
    }

    function requestSync() {
      const msgId = uid();
      rememberMsgId(msgId);
      publishRaw(
        topicSyncReq,
        {
          msgId,
          senderId: clientId,
          ts: Date.now(),
        },
        { qos: 0, retain: false }
      );
    }

    function onVisibilityOrOnline() {
      if (destroyed) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      clients.forEach(function (c) {
        if (c && !c.connected && c.reconnect) {
          try {
            c.reconnect();
          } catch (_) {}
        }
      });
      requestSync();
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityOrOnline);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", onVisibilityOrOnline);
    }

    startBrokers();

    return {
      publishState,
      publishAction,
      requestSync,
      isConnected: function () {
        return connectedBrokers.size > 0;
      },
      destroy: function () {
        destroyed = true;
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibilityOrOnline);
        }
        if (typeof window !== "undefined") {
          window.removeEventListener("online", onVisibilityOrOnline);
        }
        if (bc) {
          try {
            bc.close();
          } catch (_) {}
        }
        clients.forEach(function (c) {
          try {
            c.end(true);
          } catch (_) {}
        });
      },
    };
  }

  root.PokerSync = {
    createRoomSync,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
