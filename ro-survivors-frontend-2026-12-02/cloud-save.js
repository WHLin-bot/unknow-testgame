/*
 * RO Survivors 雲端存檔外掛（成品檔版，不需原始碼）
 * 用法：在 index.html 主程式 <script type="module"> 之前載入本檔。
 * 原理：攔截 localStorage 中存檔相關鍵的變更，登入後同步到 Firestore。
 */
(function () {
  "use strict";
  if (window.__roCloudSaveLoaded) return;
  window.__roCloudSaveLoaded = true;

  /* ============================================================
   * Firebase 專案設定（已填入）
   * （Firebase 主控台 → 專案設定 → 你的應用程式 → 網頁應用程式）
   * 不要用午餐系統那個專案，遊戲另外開一個，互不影響。
   * ============================================================ */
  var FIREBASE_CONFIG = {
    apiKey: "AIzaSyBXzIFNG-sQIP73u2UQ_LxUYe24zJuMA4Y",
    authDomain: "ro-survivors-used.firebaseapp.com",
    projectId: "ro-survivors-used",
    storageBucket: "ro-survivors-used.firebasestorage.app",
    messagingSenderId: "699261957955",
    appId: "1:699261957955:web:7261d99f1c3963254d61f6"
  };

  var SYNC_KEYS = [
    "ro-survivors.characters.v1",
    "ro-survivors.account.v1",
    "ro-survivors.achievements.v1",
    "ro-survivors.pets.v1",
    "ro-survivors.profile.v1"
  ];
  var META_KEY = "ro-cloud-save.meta.v1"; // 本機同步紀錄，不上傳
  var MAX_BYTES = 900 * 1024;
  var DEBOUNCE_MS = 3000;

  function isConfigured() {
    return FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.apiKey.indexOf("TODO") !== 0 &&
      FIREBASE_CONFIG.projectId && FIREBASE_CONFIG.projectId.indexOf("TODO") !== 0;
  }

  /* ---------- localStorage 攔截（必須在主程式載入前完成） ---------- */
  var origSet = null, origRemove = null, origGet = null;
  try {
    origSet = localStorage.setItem.bind(localStorage);
    origRemove = localStorage.removeItem.bind(localStorage);
    origGet = localStorage.getItem.bind(localStorage);
  } catch (e) { /* localStorage 不可用時外掛停用，不影響遊戲 */ }
  if (!origSet) return;

  var applyingRemote = false;

  function snapshot() {
    var keys = {};
    for (var i = 0; i < SYNC_KEYS.length; i++) {
      var v = null;
      try { v = origGet(SYNC_KEYS[i]); } catch (e) {}
      keys[SYNC_KEYS[i]] = v; // null 表示本機沒有這個鍵
    }
    return keys;
  }
  function snapshotJSON(keys) {
    var ordered = {};
    for (var i = 0; i < SYNC_KEYS.length; i++) ordered[SYNC_KEYS[i]] = keys[SYNC_KEYS[i]] == null ? null : keys[SYNC_KEYS[i]];
    return JSON.stringify(ordered);
  }
  function hashOf(str) {
    var h = 5381;
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h.toString(36) + ":" + str.length;
  }
  function byteSize(str) {
    try { return new TextEncoder().encode(str).length; } catch (e) { return str.length * 2; }
  }
  function readMeta() {
    try { return JSON.parse(origGet(META_KEY) || "null"); } catch (e) { return null; }
  }
  function writeMeta(meta) {
    try { origSet(META_KEY, JSON.stringify(meta)); } catch (e) {}
  }

  /* ---------- 狀態 ---------- */
  var fb = null;              // { auth, db, A: auth模組, F: firestore模組 }
  var fbLoading = null;
  var currentUser = null;     // Firebase user
  var currentUsername = "";
  var lastRev = null;         // 已知雲端版本號
  var conflict = false;
  var syncing = false;
  var dirty = false;
  var debounceTimer = null;
  var reconciledUid = null;
  var lastSyncAt = null;
  var statusText = isConfigured() ? "尚未登入" : "尚未設定 Firebase（見 README）";

  function setStatus(text) {
    statusText = text;
    renderStatus();
  }
  function fmtTime(d) {
    if (!d) return "—";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  /* ---------- Firebase 載入 ---------- */
  function loadFirebase() {
    if (fb) return Promise.resolve(fb);
    if (fbLoading) return fbLoading;
    var bases = [
      "https://www.gstatic.com/firebasejs/10.14.1/",
      "https://cdn.jsdelivr.net/npm/firebase@10.14.1/",
      "https://unpkg.com/firebase@10.14.1/"
    ];
    function tryBase(i) {
      var base = bases[i];
      return Promise.all([
        import(base + "firebase-app.js"),
        import(base + "firebase-auth.js"),
        import(base + "firebase-firestore.js")
      ]).catch(function (e) {
        if (i + 1 < bases.length) return tryBase(i + 1);
        throw e;
      });
    }
    fbLoading = tryBase(0).then(function (mods) {
      var app = mods[0].initializeApp(FIREBASE_CONFIG);
      fb = { auth: mods[1].getAuth(app), db: mods[2].getFirestore(app), A: mods[1], F: mods[2] };
      fb.A.onAuthStateChanged(fb.auth, function (user) {
        if (user) {
          if (!currentUser || currentUser.uid !== user.uid) {
            currentUser = user;
            currentUsername = (user.email || "").split("@")[0];
            if (reconciledUid !== user.uid) reconcile(false);
            renderAll();
          }
        } else {
          currentUser = null; currentUsername = ""; lastRev = null; conflict = false;
          reconciledUid = null;
          setStatus(isConfigured() ? "尚未登入" : statusText);
          renderAll();
        }
      });
      return fb;
    }).catch(function (e) {
      fbLoading = null;
      throw e;
    });
    return fbLoading;
  }

  function saveDocRef() {
    return fb.F.doc(fb.db, "saves", currentUser.uid);
  }

  /* ---------- 上傳（交易 + 版本檢查，避免默默覆蓋別台進度） ---------- */
  function upload(reason) {
    if (!currentUser || !fb || conflict) return Promise.resolve(false);
    if (syncing) { dirty = true; return Promise.resolve(false); }
    var keys = snapshot();
    var json = snapshotJSON(keys);
    if (byteSize(json) > MAX_BYTES) {
      setStatus("⚠ 存檔超過 900KB，已暫停上傳，請聯絡管理員");
      return Promise.resolve(false);
    }
    syncing = true; dirty = false;
    setStatus("同步中…");
    var expectedRev = lastRev;
    return fb.F.runTransaction(fb.db, function (tx) {
      return tx.get(saveDocRef()).then(function (snap) {
        var cloudRev = snap.exists() ? (snap.data().rev || 0) : 0;
        if (expectedRev !== null && cloudRev !== expectedRev) {
          var err = new Error("conflict"); err.code = "cloud-conflict"; throw err;
        }
        var newRev = cloudRev + 1;
        tx.set(saveDocRef(), {
          keys: keys,
          rev: newRev,
          username: currentUsername,
          updatedAt: fb.F.serverTimestamp()
        });
        return newRev;
      });
    }).then(function (newRev) {
      lastRev = newRev;
      lastSyncAt = new Date();
      writeMeta({ uid: currentUser.uid, rev: newRev, hash: hashOf(json), at: lastSyncAt.getTime() });
      setStatus("已同步 ✓ " + fmtTime(lastSyncAt));
      return true;
    }).catch(function (e) {
      if (e && e.code === "cloud-conflict") {
        conflict = true;
        setStatus("⚠ 另一台裝置有較新的進度，已停止自動同步。請開「雲端存檔」選擇要保留哪一份。");
        renderAll();
      } else {
        setStatus("同步失敗，稍後會再試（" + ((e && e.message) || e) + "）");
        dirty = true;
      }
      return false;
    }).then(function (ok) {
      syncing = false;
      if (dirty && !conflict) scheduleSync();
      renderStatus();
      return ok;
    });
  }

  function scheduleSync() {
    if (!currentUser || conflict) return;
    dirty = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () { upload("auto"); }, DEBOUNCE_MS);
  }
  function flushSync() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (dirty && currentUser && !conflict) upload("flush");
  }

  /* ---------- 套用雲端存檔到本機 ---------- */
  function applyCloud(keys, rev) {
    applyingRemote = true;
    try {
      for (var i = 0; i < SYNC_KEYS.length; i++) {
        var v = keys ? keys[SYNC_KEYS[i]] : null;
        if (v == null) origRemove(SYNC_KEYS[i]); else origSet(SYNC_KEYS[i], v);
      }
    } finally { applyingRemote = false; }
    writeMeta({ uid: currentUser.uid, rev: rev, hash: hashOf(snapshotJSON(snapshot())), at: Date.now() });
    alert("已載入雲端存檔，遊戲將重新整理。");
    location.reload();
  }

  /* ---------- 登入後對帳：決定用本機還是雲端 ---------- */
  function reconcile(isRegister) {
    if (!currentUser || !fb) return Promise.resolve();
    var uid = currentUser.uid;
    reconciledUid = uid;
    setStatus("檢查雲端存檔…");
    return fb.F.getDoc(saveDocRef()).then(function (snap) {
      var localKeys = snapshot();
      var localJSON = snapshotJSON(localKeys);
      var meta = readMeta();
      var metaMine = meta && meta.uid === uid;

      if (!snap.exists()) {
        lastRev = 0;
        return upload(isRegister ? "register" : "first"); // 上傳本機（訪客）進度
      }
      var data = snap.data();
      var cloudRev = data.rev || 0;
      var cloudJSON = snapshotJSON(data.keys || {});
      lastRev = cloudRev;

      if (cloudJSON === localJSON) {
        lastSyncAt = new Date();
        writeMeta({ uid: uid, rev: cloudRev, hash: hashOf(localJSON), at: Date.now() });
        setStatus("已同步 ✓ " + fmtTime(lastSyncAt));
        renderAll();
        return;
      }
      // 本機自上次同步後有改、雲端沒被別台改過 → 直接上傳
      if (metaMine && meta.rev === cloudRev && meta.hash !== hashOf(localJSON)) {
        return upload("local-newer");
      }
      // 本機自上次同步後沒改、雲端是別台更新的 → 直接載入雲端
      if (metaMine && meta.hash === hashOf(localJSON) && cloudRev !== meta.rev) {
        applyCloud(data.keys || {}, cloudRev);
        return;
      }
      // 兩邊都改過 / 第一次在這台登入且兩邊不同 → 問玩家
      var useCloud = confirm(
        "偵測到兩份不同的進度：\n\n" +
        "按「確定」：使用雲端存檔（覆蓋這台裝置的進度）\n" +
        "按「取消」：使用這台裝置的進度（覆蓋雲端存檔）"
      );
      if (useCloud) { applyCloud(data.keys || {}, cloudRev); return; }
      return upload("keep-local");
    }).catch(function (e) {
      setStatus("讀取雲端存檔失敗：" + ((e && e.message) || e));
      reconciledUid = null;
    }).then(renderAll);
  }

  function resolveConflict(useCloud) {
    if (!currentUser || !fb) return;
    fb.F.getDoc(saveDocRef()).then(function (snap) {
      if (!snap.exists()) { conflict = false; lastRev = 0; return upload("resolve"); }
      var data = snap.data();
      if (useCloud) { applyCloud(data.keys || {}, data.rev || 0); return; }
      conflict = false;
      lastRev = data.rev || 0; // 以目前雲端版本為基準，用本機覆蓋
      return upload("resolve-local");
    }).then(renderAll).catch(function (e) {
      setStatus("處理衝突失敗：" + ((e && e.message) || e));
    });
  }

  /* ---------- 攔截存檔變更 ---------- */
  try {
    localStorage.setItem = function (k, v) {
      origSet(k, v);
      if (!applyingRemote && SYNC_KEYS.indexOf(k) !== -1) scheduleSync();
    };
    localStorage.removeItem = function (k) {
      origRemove(k);
      if (!applyingRemote && SYNC_KEYS.indexOf(k) !== -1) scheduleSync();
    };
  } catch (e) { /* 攔截失敗不影響遊戲 */ }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) flushSync();
  });
  window.addEventListener("beforeunload", flushSync);

  /* ---------- 登入 / 註冊 ---------- */
  function normalizeUsername(u) { return String(u || "").trim().toLowerCase(); }
  function validate(u, p) {
    if (!/^[a-z0-9_]{3,16}$/.test(u)) return "使用者名稱需 3–16 個字元，只能用英文小寫、數字和底線 _";
    if (!p || p.length < 8) return "密碼至少 8 個字元";
    return null;
  }
  function authErrorText(e) {
    var c = (e && e.code) || "";
    if (c.indexOf("email-already-in-use") !== -1) return "這個使用者名稱已被註冊，請換一個或直接登入";
    if (c.indexOf("invalid-credential") !== -1 || c.indexOf("wrong-password") !== -1 || c.indexOf("user-not-found") !== -1)
      return "使用者名稱或密碼不正確";
    if (c.indexOf("weak-password") !== -1) return "密碼太弱，至少 8 個字元";
    if (c.indexOf("too-many-requests") !== -1) return "嘗試太多次，請稍後再試";
    if (c.indexOf("network") !== -1) return "網路連不上，請檢查連線";
    if (c.indexOf("operation-not-allowed") !== -1) return "Firebase 尚未啟用 Email/Password 登入（見 README）";
    return "失敗：" + ((e && e.message) || e);
  }
  function doAuth(isRegister) {
    var u = normalizeUsername(el.username.value);
    var p = el.password.value;
    var err = validate(u, p);
    if (err) { setStatus("⚠ " + err); return; }
    setBusy(true);
    setStatus(isRegister ? "建立帳號中…" : "登入中…");
    loadFirebase().then(function () {
      var email = u + "@save.example.com"; // 合成信箱，玩家只看到使用者名稱
      return isRegister
        ? fb.A.createUserWithEmailAndPassword(fb.auth, email, p)
        : fb.A.signInWithEmailAndPassword(fb.auth, email, p);
    }).then(function (cred) {
      currentUser = cred.user;
      currentUsername = u;
      el.password.value = "";
      return reconcile(isRegister);
    }).catch(function (e) {
      setStatus("⚠ " + authErrorText(e));
    }).then(function () { setBusy(false); renderAll(); });
  }
  function doLogout() {
    flushSync();
    var done = function () {
      currentUser = null; currentUsername = ""; lastRev = null; conflict = false; reconciledUid = null;
      setStatus("已登出（本機進度保留）");
      renderAll();
    };
    if (fb) fb.A.signOut(fb.auth).then(done, done); else done();
  }

  /* ---------- UI ---------- */
  var el = {};
  var btnStyle = "padding:8px 14px;border:0;border-radius:8px;background:#4a6fa5;color:#fff;" +
    "font-size:14px;cursor:pointer;font-family:inherit";
  var inputStyle = "width:100%;box-sizing:border-box;padding:9px 10px;margin:4px 0 10px;" +
    "border:1px solid #bbb;border-radius:8px;font-size:15px;font-family:inherit";

  function buildUI() {
    if (el.button) return;
    var btn = document.createElement("button");
    btn.textContent = "☁ 雲端存檔";
    btn.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:99998;" + btnStyle +
      ";box-shadow:0 2px 8px rgba(0,0,0,.35);opacity:.92";
    btn.onclick = function () { el.overlay.style.display = "flex"; renderAll(); };
    document.body.appendChild(btn);
    el.button = btn;

    var overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;z-index:99999;display:none;align-items:center;" +
      "justify-content:center;background:rgba(0,0,0,.55);font-family:system-ui,'Microsoft JhengHei',sans-serif";
    overlay.innerHTML =
      '<div style="background:#fff;color:#222;width:min(92vw,360px);border-radius:14px;padding:20px;box-shadow:0 8px 30px rgba(0,0,0,.4)">' +
      '<div style="font-size:18px;font-weight:700;margin-bottom:6px">☁ 雲端存檔</div>' +
      '<div id="rocs-status" style="font-size:13px;color:#555;margin-bottom:14px;word-break:break-word"></div>' +
      '<div id="rocs-setup" style="display:none;font-size:14px;line-height:1.6;background:#fff7e0;border:1px solid #e6c65c;border-radius:8px;padding:10px;margin-bottom:12px">' +
      '雲端存檔尚未設定完成。請管理員依照 README 建立 Firebase 專案，並把設定填入 cloud-save.js 最上方。遊戲本身可正常遊玩，進度先存在這台裝置。</div>' +
      '<div id="rocs-form">' +
      '<label style="font-size:13px">使用者名稱（3–16 字元，英文小寫／數字／_）</label>' +
      '<input id="rocs-username" autocomplete="username" style="' + inputStyle + '">' +
      '<label style="font-size:13px">密碼（至少 8 字元）</label>' +
      '<input id="rocs-password" type="password" autocomplete="current-password" style="' + inputStyle + '">' +
      '<div style="display:flex;gap:8px">' +
      '<button id="rocs-login" style="flex:1;' + btnStyle + '">登入</button>' +
      '<button id="rocs-register" style="flex:1;' + btnStyle + ';background:#5a9367">建立帳號</button>' +
      '</div>' +
      '<div style="font-size:12px;color:#777;margin-top:10px;line-height:1.5">建立帳號會把這台裝置目前的訪客進度上傳到帳號。忘記密碼請聯絡管理員重設。</div>' +
      '</div>' +
      '<div id="rocs-account" style="display:none">' +
      '<div id="rocs-who" style="font-size:14px;margin-bottom:10px"></div>' +
      '<div id="rocs-conflict" style="display:none;margin-bottom:10px">' +
      '<button id="rocs-use-cloud" style="width:100%;margin-bottom:8px;' + btnStyle + '">使用雲端存檔（覆蓋本機）</button>' +
      '<button id="rocs-use-local" style="width:100%;' + btnStyle + ';background:#b0563f">使用本機存檔（覆蓋雲端）</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px">' +
      '<button id="rocs-sync" style="flex:1;' + btnStyle + '">立即同步</button>' +
      '<button id="rocs-logout" style="flex:1;' + btnStyle + ';background:#888">登出</button>' +
      '</div></div>' +
      '<button id="rocs-close" style="width:100%;margin-top:12px;' + btnStyle + ';background:#ddd;color:#333">關閉</button>' +
      '</div>';
    overlay.addEventListener("click", function (e) { if (e.target === overlay) overlay.style.display = "none"; });
    document.body.appendChild(overlay);
    el.overlay = overlay;
    el.status = overlay.querySelector("#rocs-status");
    el.setup = overlay.querySelector("#rocs-setup");
    el.form = overlay.querySelector("#rocs-form");
    el.account = overlay.querySelector("#rocs-account");
    el.who = overlay.querySelector("#rocs-who");
    el.conflictBox = overlay.querySelector("#rocs-conflict");
    el.username = overlay.querySelector("#rocs-username");
    el.password = overlay.querySelector("#rocs-password");
    el.loginBtn = overlay.querySelector("#rocs-login");
    el.registerBtn = overlay.querySelector("#rocs-register");
    el.loginBtn.onclick = function () { doAuth(false); };
    el.registerBtn.onclick = function () { doAuth(true); };
    overlay.querySelector("#rocs-logout").onclick = doLogout;
    overlay.querySelector("#rocs-sync").onclick = function () { dirty = true; flushSync(); };
    overlay.querySelector("#rocs-use-cloud").onclick = function () { resolveConflict(true); };
    overlay.querySelector("#rocs-use-local").onclick = function () { resolveConflict(false); };
    overlay.querySelector("#rocs-close").onclick = function () { overlay.style.display = "none"; };
    el.password.addEventListener("keydown", function (e) { if (e.key === "Enter") doAuth(false); });
    renderAll();
  }
  function setBusy(b) {
    if (!el.loginBtn) return;
    el.loginBtn.disabled = b; el.registerBtn.disabled = b;
  }
  function renderStatus() {
    if (el.status) el.status.textContent = statusText;
    if (el.button) el.button.textContent = conflict ? "☁ 雲端存檔 ⚠" : (currentUser ? "☁ 已登入" : "☁ 雲端存檔");
  }
  function renderAll() {
    if (!el.overlay) return;
    var configured = isConfigured();
    el.setup.style.display = configured ? "none" : "block";
    el.form.style.display = configured && !currentUser ? "block" : "none";
    el.account.style.display = currentUser ? "block" : "none";
    if (currentUser) {
      el.who.textContent = "已登入：" + currentUsername +
        (lastSyncAt ? "｜最後同步 " + fmtTime(lastSyncAt) : "");
      el.conflictBox.style.display = conflict ? "block" : "none";
    }
    renderStatus();
  }

  try {
    if (document.body) buildUI();
    else document.addEventListener("DOMContentLoaded", function () { try { buildUI(); } catch (e) {} });
  } catch (e) { /* UI 失敗不影響遊戲 */ }

  // 已設定且之前登入過：先載入 Firebase 恢復登入狀態並對帳
  if (isConfigured()) {
    loadFirebase().catch(function (e) { setStatus("雲端連線失敗：" + ((e && e.message) || e)); });
  }
})();
