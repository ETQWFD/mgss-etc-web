
// ETC PC/Web no-login + web audio/crash hardened shim — loaded before Laya engine & game bundle
window.__ETC_PC_NO_LOGIN__ = true;
window.__ETC_PC__ = true;
(function () {
  var ua = String((window.navigator && navigator.userAgent) || "");
  var isElectron = /Electron/i.test(ua);
  var fine = false, coarse = false;
  try { fine = !!(window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches); } catch (e0) {}
  try { coarse = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches); } catch (e1) {}
  // __ETC_PC__ 继续负责免登录/输入桥接；桌面鼠标保护与 WASD 键盘只在真桌面启用，避免手机浏览器触摸拖拽被误拦。
  window.__ETC_WEB__ = !isElectron;
  window.__ETC_PC_DESKTOP__ = isElectron || (fine && !coarse) || (!coarse && !("ontouchstart" in window));
  window.__ETC_IS_TOUCH__ = !window.__ETC_PC_DESKTOP__;
})();
try { localStorage.setItem("isAgreePrivacyPolicy", "1"); localStorage.setItem("lang", "zh"); } catch (e) {}

// ---------------- v38 Web 音频解锁：手机浏览器/iframe 内自动播放被拦截后，用户首次触摸/点击即可恢复 BGM + 音效 ----------------
(function () {
  var audioState = { unlocked: false, unlockedLogged: false, lastMusicUrl: "", lastMusicLoops: 0, hookTries: 0 };
  var pendingMedia = [];
  var origMediaPlay = null;
  try {
    origMediaPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      var el = this, p = null;
      try { p = origMediaPlay.apply(el, arguments); } catch (e) { return null; }
      if (p && typeof p.then === "function") {
        p.then(function () {
          var i = pendingMedia.indexOf(el); if (i >= 0) pendingMedia.splice(i, 1);
        }, function () {
          if (pendingMedia.indexOf(el) < 0) pendingMedia.push(el);
        });
      }
      return p;
    };
  } catch (eInitMedia) {}
  function getSM() { try { return (window.Laya && window.Laya.SoundManager) || null; } catch (e) { return null; } }
  function normalizeUrl(u) {
    try { return (window.Laya && Laya.URL && Laya.URL.formatURL) ? Laya.URL.formatURL(u) : String(u || ""); } catch (e) { return String(u || ""); }
  }
  function retryPendingMedia() {
    var list = pendingMedia.slice(); pendingMedia.length = 0;
    for (var i = 0; i < list.length; i++) {
      (function (el) {
        try {
          if (!el || !el.src || !el.isConnected || !el.paused) return;
          var p = origMediaPlay.call(el);
          if (p && typeof p.then === "function") p.then(function () {}, function () { if (pendingMedia.indexOf(el) < 0) pendingMedia.push(el); });
        } catch (e) {}
      })(list[i]);
    }
  }
  function retryMusic() {
    var SM = getSM(); if (!SM) return;
    try {
      var url = audioState.lastMusicUrl; if (!url) return;
      if (normalizeUrl(SM._bgMusic || "") !== url) return;
      var ch = SM._musicChannel;
      var el = ch && (ch._audio || ch.audio);
      if (!ch || ch.isStopped) {
        if (SM.playMusic && SM.playMusic.__etcOrig) SM.playMusic.__etcOrig.call(SM, url, audioState.lastMusicLoops);
        return;
      }
      if (el && el.src && (el.paused || el.ended)) {
        try {
          var p = origMediaPlay.call(el);
          if (p && typeof p.then === "function") p.then(function () {}, function () {});
        } catch (e0) {}
      }
    } catch (e) {}
  }
  function resumeCtx() {
    try {
      var SM = getSM(); if (!SM) return;
      var C = SM._soundClass;
      var ctx = C && C.ctx;
      if (!ctx) { try { ctx = window.Laya && Laya.WebAudioSound && Laya.WebAudioSound.ctx; } catch (eX) {} }
      if (ctx && ctx.state !== "running" && typeof ctx.resume === "function") {
        var pr = ctx.resume();
        if (pr && typeof pr.then === "function") pr.then(function () { audioState.unlocked = true; retryMusic(); }, function () {});
      }
    } catch (e1) {}
  }
  function hookSM() {
    var SM = getSM(); if (!SM) return false;
    if (SM.__etcAudioHooked) return true;
    SM.__etcAudioHooked = true;
    try {
      var origPlayMusic = SM.playMusic;
      if (typeof origPlayMusic === "function") {
        var wrapped = function (url, loops) {
          try { audioState.lastMusicUrl = normalizeUrl(url); audioState.lastMusicLoops = loops || 0; } catch (e0) {}
          return origPlayMusic.apply(this, arguments);
        };
        wrapped.__etcOrig = origPlayMusic;
        SM.playMusic = wrapped;
      }
    } catch (e2) { SM.__etcAudioHooked = false; }
    return true;
  }
  function unlockAudio() {
    if (!hookSM()) return;
    resumeCtx();
    retryPendingMedia();
    retryMusic();
    try {
      var SM = getSM(), C = SM && SM._soundClass;
      if (!audioState.unlockedLogged && C && C.ctx && C.ctx.state === "running") {
        audioState.unlockedLogged = true;
        try { console.log("[audio] unlocked ctx=running bgm=" + (SM._bgMusic || "none")); } catch (eL) {}
      }
    } catch (e3) {}
  }
  window.__ETC_AUDIO_UNLOCK__ = unlockAudio;
  var gestureEvents = ["pointerdown", "touchstart", "touchend", "mousedown", "keydown", "click"];
  for (var gi = 0; gi < gestureEvents.length; gi++) {
    try { window.addEventListener(gestureEvents[gi], unlockAudio, true); } catch (eW) {}
    try { document.addEventListener(gestureEvents[gi], unlockAudio, { capture: true, passive: true }); } catch (eD) {}
  }
  try { document.addEventListener("visibilitychange", function () { if (!document.hidden) unlockAudio(); }, true); } catch (eVis) {}
  try { window.addEventListener("focus", unlockAudio, true); } catch (eFoc) {}
  try {
    window.addEventListener("load", function () {
      setTimeout(unlockAudio, 300); setTimeout(unlockAudio, 1500);
    });
  } catch (eLd) {}
  // 短暂轮询以在 Laya 加载后立即挂接 SoundManager；20 秒后停止，后续由任何用户手势继续触发。
  var hookTimer = setInterval(function () {
    audioState.hookTries++;
    hookSM();
    if (audioState.hookTries > 100 || (audioState.unlockedLogged && audioState.hookTries > 25)) {
      try { clearInterval(hookTimer); } catch (eT) {}
    }
  }, 200);
})();

// ---------------- v38 WebGL 上下文丢失自动恢复（手机切后台被系统回收画面时避免白屏/假死） ----------------
(function () {
  var recovering = false;
  function recover() {
    if (recovering) return; recovering = true;
    var n = 0; try { n = Number(sessionStorage.getItem("etc_gl_recover_n") || 0) || 0; } catch (e0) {}
    var tip = document.createElement("div");
    tip.style.cssText = "position:fixed;inset:0;z-index:2147483646;background:rgba(7,11,18,.86);color:#ffe6a8;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px;font:16px/1.7 'Microsoft YaHei',sans-serif;";
    if (n < 2) {
      try { sessionStorage.setItem("etc_gl_recover_n", String(n + 1)); } catch (e1) {}
      tip.textContent = "画面资源被系统回收，正在自动恢复…";
      document.body.appendChild(tip);
      setTimeout(function () { try { location.reload(); } catch (e2) {} }, 700);
    } else {
      tip.textContent = "画面多次被系统回收，请点击下方按钮重新加载";
      var btn = document.createElement("button");
      btn.textContent = "重新加载";
      btn.style.cssText = "margin-left:12px;padding:8px 18px;border-radius:8px;border:1px solid #ffd166;background:#3b2f14;color:#ffe6a8;font-size:16px;";
      btn.onclick = function () { try { sessionStorage.removeItem("etc_gl_recover_n"); } catch (e3) {} location.reload(); };
      tip.appendChild(btn);
      document.body.appendChild(tip);
    }
  }
  try { window.addEventListener("webglcontextlost", function (ev) { try { ev.preventDefault(); } catch (e) {} recover(); }, true); } catch (e4) {}
  setTimeout(function () { try { sessionStorage.removeItem("etc_gl_recover_n"); } catch (e5) {} }, 15000);
})();

(function () {
  var st = { id: 0, open: false, value: "", doneId: 0, cancelledId: 0 };
  var modal = null, inputEl = null, titleEl = null, hintEl = null;
  function ensureModal() {
    if (modal) return;
    modal = document.createElement("div");
    modal.id = "etcPcInputModal";
    modal.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.62);display:none;align-items:center;justify-content:center;font-family:'Microsoft YaHei',sans-serif;";
    var box = document.createElement("div");
    box.style.cssText = "width:min(88vw,420px);background:#0f1b2d;border:2px solid #e7b64a;border-radius:12px;box-shadow:0 8px 40px #000;padding:18px 18px 14px;color:#eaf2ff;box-sizing:border-box;";
    titleEl = document.createElement("div");
    titleEl.style.cssText = "font-size:18px;font-weight:700;color:#ffd86b;margin-bottom:8px;";
    hintEl = document.createElement("div");
    hintEl.style.cssText = "font-size:12px;color:#9fc4f0;line-height:1.5;margin-bottom:10px;word-break:break-all;";
    inputEl = document.createElement("input");
    inputEl.type = "text";
    inputEl.autocomplete = "off";
    inputEl.style.cssText = "width:100%;box-sizing:border-box;height:46px;background:#182a45;border:1.5px solid #3e6da8;border-radius:8px;color:#fff;font-size:20px;padding:0 12px;outline:none;";
    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:10px;margin-top:14px;";
    var ok = document.createElement("button");
    ok.textContent = "确 定";
    ok.style.cssText = "flex:1;height:44px;border-radius:8px;border:1px solid #3fce9a;background:#1f6f55;color:#f0fff9;font-size:17px;font-weight:700;cursor:pointer;";
    var cancel = document.createElement("button");
    cancel.textContent = "取 消";
    cancel.style.cssText = "flex:1;height:44px;border-radius:8px;border:1px solid #8f4b5c;background:#3a2330;color:#ffd7de;font-size:17px;cursor:pointer;";
    box.appendChild(titleEl); box.appendChild(hintEl); box.appendChild(inputEl); box.appendChild(row);
    row.appendChild(ok); row.appendChild(cancel);
    modal.appendChild(box);
    document.body.appendChild(modal);
    function confirmInput() {
      if (!st.open) return;
      st.value = inputEl.value;
      st.open = false; st.doneId = st.id; modal.style.display = "none";
    }
    function cancelInput() {
      if (!st.open) return;
      st.open = false; st.cancelledId = st.id; modal.style.display = "none";
    }
    ok.addEventListener("click", function (ev) { ev.preventDefault(); ev.stopPropagation(); confirmInput(); });
    cancel.addEventListener("click", function (ev) { ev.preventDefault(); ev.stopPropagation(); cancelInput(); });
    inputEl.addEventListener("keydown", function (ev) {
      ev.stopPropagation();
      if (ev.key === "Enter") { ev.preventDefault(); confirmInput(); }
      else if (ev.key === "Escape") { ev.preventDefault(); cancelInput(); }
    });
    modal.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });
    modal.addEventListener("touchstart", function (ev) { ev.stopPropagation(); }, { passive: true });
  }
  window.PlatformClass = {
    createClass: function (name) {
      if (name === "demo.EtcInput") {
        return {
          call: function (method) {
            var args = Array.prototype.slice.call(arguments, 1);
            if (method === "show") {
              ensureModal();
              st.id++; st.open = true; st.value = ""; st.doneId = 0; st.cancelledId = 0;
              titleEl.textContent = String(args[0] || "输入");
              inputEl.value = String(args[1] == null ? "" : args[1]);
              hintEl.textContent = String(args[3] || (args[2] === "list" ? "多个数值用英文逗号分隔" : "请输入数值"));
              modal.style.display = "flex";
              setTimeout(function () { try { inputEl.focus(); inputEl.select(); } catch (e) {} }, 30);
              return JSON.stringify({ open: true, id: st.id });
            }
            if (method === "poll") {
              if (st.open) return JSON.stringify({ open: true, id: st.id });
              if (st.cancelledId && st.cancelledId === st.id) { var cid = st.cancelledId; st.cancelledId = 0; return JSON.stringify({ open: false, id: cid, cancelled: true }); }
              if (st.doneId && st.doneId === st.id) { var did = st.doneId, v = st.value; st.doneId = 0; return JSON.stringify({ open: false, id: did, value: v }); }
              return JSON.stringify({ open: false, id: 0 });
            }
            if (method === "copy") {
              var t = String(args[0] || "");
              try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t); } catch (e0) {}
              try {
                var ta = document.createElement("textarea");
                ta.value = t; ta.style.position = "fixed"; ta.style.left = "-9999px";
                document.body.appendChild(ta); ta.select(); document.execCommand("copy"); document.body.removeChild(ta);
              } catch (e1) {}
              return "1";
            }
            return "";
          }
        };
      }
      return {
        __name: name,
        call: function () { return ""; },
        callWithBack: function (cb) { try { if (typeof cb === "function") cb(""); } catch (e) {} },
        callBack: function () {}
      };
    }
  };
})();
// 通知外层网页外壳：主场景已就绪，可以收起加载遮罩
(function () {
  var sent = false, tries = 0;
  var t = setInterval(function () {
    tries++;
    try {
      if (!sent && window.Laya && window.Laya.stage && (window.Laya.stage.scene || (window.Laya.stage.getChildByName && window.Laya.stage.getChildByName("ETC_MOD_OVERLAY")))) {
        sent = true;
        if (window.parent && window.parent !== window) window.parent.postMessage({ type: "etc-game-ready", v: 38 }, "*");
        clearInterval(t);
      }
    } catch (e0) {}
    if (tries > 300) { try { clearInterval(t); } catch (e1) {} }
  }, 150);
})();
console.log("[PC/Web shim] no-login + audio/crash hardening ready desktop=" + window.__ETC_PC_DESKTOP__);
