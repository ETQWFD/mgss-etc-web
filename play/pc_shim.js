
// ETC PC no-login shim — loaded before Laya engine & game bundle
window.__ETC_PC_NO_LOGIN__ = true;
window.__ETC_PC__ = true;
try { localStorage.setItem("isAgreePrivacyPolicy", "1"); localStorage.setItem("lang", "zh"); } catch (e) {}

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
console.log("[PC shim] no-login mode ready");
