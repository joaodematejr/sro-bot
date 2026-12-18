// Pagina do painel web (celular, tablet ou outro PC). Sem framework e sem build:
// tres textos servidos pelo webpanel.ts. Todo dado entra por textContent, nunca
// como HTML. O token chega no fragmento (#t=...), vai pro localStorage do aparelho
// e some da barra de endereco.

export const PAGE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0d10">
<meta name="robots" content="noindex">
<title>SRO Bot</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<header>
  <span class="brand">SRO Bot</span>
  <span id="conn" class="pill muted">conectando...</span>
</header>
<main id="list"></main>
<p id="empty" class="msg hidden"></p>
<div id="toast" class="toast hidden"></div>
<footer><button id="forget" class="link">Esquecer este aparelho</button></footer>
<script src="/app.js"></script>
</body>
</html>
`;

export const PAGE_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#0b0d10;color:#e5e7eb;font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding-bottom:env(safe-area-inset-bottom)}
header{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:#111418;border-bottom:1px solid #23272e}
.brand{font-weight:700;color:#e0b252;letter-spacing:.02em}
main{display:grid;gap:12px;padding:12px;max-width:720px;margin:0 auto}
.card{background:#14181d;border:1px solid #23272e;border-radius:12px;padding:14px}
.top{display:flex;align-items:center;gap:10px}
.name{font-weight:600;font-size:17px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sub{color:#8b93a1;font-size:13px}
.pill{font-size:12px;padding:2px 8px;border-radius:999px;background:#1d2228;white-space:nowrap}
.ok{color:#4ade80}.warn{color:#fbbf24}.danger{color:#f87171}.muted{color:#8b93a1}.info{color:#60a5fa}
.bars{display:grid;gap:6px;margin:12px 0}
.bar{position:relative;height:18px;border-radius:6px;background:#1d2228;overflow:hidden}
.bar>i{position:absolute;inset:0 auto 0 0;display:block}
.bar>span{position:relative;display:block;text-align:center;font-size:12px;line-height:18px}
.hp>i{background:#b91c1c}.mp>i{background:#1d4ed8}.xp>i{background:#a16207}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px}
.kv{background:#1a1e24;border-radius:8px;padding:6px 8px}
.kv b{display:block;font-size:15px}
.kv small{color:#8b93a1;font-size:11px}
.notice{background:#3b1d1d;color:#fca5a5;border-radius:8px;padding:8px;font-size:13px;margin-bottom:12px}
button.act{width:100%;padding:14px;border:0;border-radius:10px;font-size:16px;font-weight:700;cursor:pointer}
button.start{background:#e0b252;color:#111}
button.stop{background:#7f1d1d;color:#fee2e2}
button:disabled{opacity:.5;cursor:default}
details{margin-top:10px}
summary{color:#8b93a1;font-size:13px;cursor:pointer}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px;color:#c4c9d2;background:#0f1215;border-radius:8px;padding:8px;margin:6px 0 0;max-height:220px;overflow:auto}
.msg{text-align:center;color:#8b93a1;padding:24px 16px}
.toast{position:fixed;left:12px;right:12px;bottom:calc(16px + env(safe-area-inset-bottom));max-width:560px;margin:0 auto;background:#1f2937;border:1px solid #374151;border-radius:10px;padding:12px 14px;font-size:14px;z-index:3}
button.act2{width:100%;margin-top:8px;padding:10px;border:1px solid #2b313a;border-radius:10px;background:#1a1e24;color:#e5e7eb;font-size:15px;cursor:pointer}
.screen{margin-top:10px}
.screen img{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#000;border-radius:8px;cursor:zoom-in}
.screen:fullscreen{background:#000;display:flex;flex-direction:column;align-items:center;justify-content:center}
.screen:fullscreen img{max-height:calc(100vh - 28px);border-radius:0;cursor:zoom-out}
footer{text-align:center;padding:16px}
.link{background:none;border:0;color:#8b93a1;text-decoration:underline;font-size:13px;cursor:pointer}
.hidden{display:none}
`;

export const PAGE_JS = `"use strict";
(function () {
  var KEY = "srobot-web-token";
  var m = /[#&]t=([A-Za-z0-9_-]{20,})/.exec(location.hash);
  if (m) {
    try { localStorage.setItem(KEY, m[1]); } catch (e) {}
    history.replaceState(null, "", location.pathname);
  }
  var token = "";
  try { token = localStorage.getItem(KEY) || ""; } catch (e) {}

  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  var toastTimer = 0;
  function toast(text) {
    var t = $("toast");
    t.textContent = text;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add("hidden"); }, 4000);
  }
  function setConn(text, cls) {
    var c = $("conn");
    c.textContent = text;
    c.className = "pill " + cls;
  }
  function empty(text) {
    $("list").textContent = "";
    var e = $("empty");
    e.textContent = text;
    e.classList.toggle("hidden", !text);
  }
  function fmt(n) { return n === null || n === undefined ? "-" : Math.round(n).toLocaleString("pt-BR"); }
  function dur(ms) {
    if (ms === null || ms === undefined) return "-";
    var m = Math.floor(ms / 60000);
    return Math.floor(m / 60) + "h" + String(m % 60).padStart(2, "0");
  }
  function bar(cls, cur, max, label) {
    var b = el("div", "bar " + cls);
    var i = el("i");
    var pct = max ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0;
    i.style.width = pct.toFixed(1) + "%";
    b.appendChild(i);
    b.appendChild(el("span", "", label));
    return b;
  }
  function kv(value, label) {
    var d = el("div", "kv");
    d.appendChild(el("b", "", value));
    d.appendChild(el("small", "", label));
    return d;
  }
  var STATE = { online: ["online", "ok"], combate: ["em combate", "warn"], morto: ["morto", "danger"], fora: ["fora de mundo", "muted"] };
  var busy = {};
  var openLogs = {};

  // "Ver tela": cada conta guarda a propria imagem fora do cartao (o cartao e
  // redesenhado a cada 2 s). So puxa quadro com a tela aberta e a aba visivel.
  var screens = {};
  function screenFor(inst) {
    if (screens[inst]) return screens[inst];
    var wrap = el("div", "screen hidden");
    var img = el("img");
    img.alt = "Tela do jogo";
    var info = el("div", "sub", "");
    wrap.appendChild(img);
    wrap.appendChild(info);
    img.addEventListener("click", function () {
      if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); return; }
      if (!wrap.requestFullscreen) return;
      wrap.requestFullscreen().then(function () {
        if (screen.orientation && screen.orientation.lock) screen.orientation.lock("landscape").catch(function () {});
      }).catch(function () {});
    });
    screens[inst] = { wrap: wrap, img: img, info: info, on: false, url: "", timer: 0, gen: 0 };
    return screens[inst];
  }
  function screenLoop(inst) {
    var sc = screens[inst];
    if (!sc) return;
    clearTimeout(sc.timer);
    if (!sc.on || document.hidden || !token) return;
    var my = ++sc.gen;
    var t0 = Date.now();
    var again = function (ms) { if (my === sc.gen && sc.on) sc.timer = setTimeout(function () { screenLoop(inst); }, ms); };
    fetch("/api/screen?instance=" + inst, { headers: { Authorization: "Bearer " + token }, cache: "no-store" })
      .then(function (r) {
        if (r.status === 200) {
          var age = Number(r.headers.get("X-Frame-Age")) || 0;
          return r.blob().then(function (b) { return { ok: true, blob: b, age: age }; });
        }
        return r.json().catch(function () { return {}; }).then(function (j) { return { ok: false, erro: j.erro || "erro " + r.status }; });
      })
      .then(function (r) {
        if (my !== sc.gen || !sc.on) return;
        if (r.ok) {
          var u = URL.createObjectURL(r.blob);
          var old = sc.url;
          sc.url = u;
          sc.img.src = u;
          if (old) URL.revokeObjectURL(old);
          sc.info.textContent = "Ao vivo, " + new Date().toLocaleTimeString("pt-BR") + (r.age > 1500 ? " (quadro de " + Math.round(r.age / 1000) + " s atras)" : "") + ". Toque na imagem para tela cheia.";
          again(Math.max(0, 500 - (Date.now() - t0)));
        } else {
          sc.info.textContent = "Sem tela: " + r.erro;
          again(2000);
        }
      })
      .catch(function () {
        if (my !== sc.gen) return;
        sc.info.textContent = "Sem conexao com o PC.";
        again(2000);
      });
  }
  function toggleScreen(inst, btn) {
    var sc = screenFor(inst);
    sc.on = !sc.on;
    sc.wrap.classList.toggle("hidden", !sc.on);
    btn.textContent = sc.on ? "Fechar tela" : "Ver tela";
    if (sc.on) {
      sc.info.textContent = "Carregando a tela...";
      screenLoop(inst);
      return;
    }
    clearTimeout(sc.timer);
    sc.gen++;
    if (sc.url) URL.revokeObjectURL(sc.url);
    sc.url = "";
    sc.img.removeAttribute("src");
  }

  function card(a) {
    var s = a.status;
    var c = el("section", "card");
    var top = el("div", "top");
    top.appendChild(el("div", "name", s && s.name ? s.name : "Instancia " + a.instance));
    var st = !a.responding ? ["sem resposta", "danger"] : !s || !s.gameOpen ? ["jogo fechado", "muted"] : !s.botRunning ? ["bot parado", "muted"] : STATE[s.state] || STATE.fora;
    top.appendChild(el("span", "pill " + st[1], st[0]));
    c.appendChild(top);
    var sub = "instancia " + a.instance + (s && s.level !== null ? " | nivel " + s.level : "");
    c.appendChild(el("div", "sub", sub));
    if (!s) {
      c.appendChild(el("p", "sub", "A tela desta conta ainda nao mandou o estado."));
      return c;
    }
    var bars = el("div", "bars");
    bars.appendChild(bar("hp", s.hp || 0, s.maxHp || 0, "HP " + (s.maxHp ? fmt(s.hp) + " / " + fmt(s.maxHp) : "-")));
    bars.appendChild(bar("mp", s.mp || 0, s.maxMp || 0, "MP " + (s.maxMp ? fmt(s.mp) + " / " + fmt(s.maxMp) : "-")));
    bars.appendChild(bar("xp", s.expPct || 0, 100, "EXP " + (s.expPct === null ? "-" : s.expPct.toFixed(2) + "%")));
    c.appendChild(bars);
    var g = el("div", "grid");
    g.appendChild(kv(s.botRunning ? "ligado" : "parado", "bot"));
    g.appendChild(kv(fmt(s.expPerHour), "EXP / h"));
    g.appendChild(kv(dur(s.sessionMs), "sessao"));
    c.appendChild(g);
    if (s.notice) c.appendChild(el("div", "notice", s.notice));
    var run = s.botRunning;
    var btn = el("button", "act " + (run ? "stop" : "start"), busy[a.instance] ? "enviando..." : run ? "Parar bot" : "Iniciar bot");
    btn.disabled = !!busy[a.instance] || !a.responding || (!run && !s.gameOpen);
    btn.addEventListener("click", function () { command(a.instance, run ? "stop" : "start", s.name || "instancia " + a.instance); });
    c.appendChild(btn);
    var sc = screenFor(a.instance);
    var sbtn = el("button", "act2", sc.on ? "Fechar tela" : "Ver tela");
    sbtn.disabled = !a.responding;
    sbtn.addEventListener("click", function () { toggleScreen(a.instance, sbtn); });
    c.appendChild(sbtn);
    c.appendChild(sc.wrap);
    if (!run && !s.gameOpen && a.responding) c.appendChild(el("p", "sub", "Abra o jogo pelo app no PC para iniciar o bot."));
    if (s.log && s.log.length) {
      var d = el("details");
      if (openLogs[a.instance]) d.open = true;
      d.addEventListener("toggle", function () { openLogs[a.instance] = d.open; });
      d.appendChild(el("summary", "", "Log recente"));
      d.appendChild(el("pre", "", s.log.join("\\n")));
      c.appendChild(d);
    }
    return c;
  }

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ Authorization: "Bearer " + token }, opts.headers || {});
    opts.cache = "no-store";
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return { ok: false, erro: "resposta invalida" }; }).then(function (j) { j.status_ = r.status; return j; });
    });
  }

  function command(instance, action, who) {
    if (action === "stop" && !confirm("Parar o bot de " + who + "?")) return;
    busy[instance] = true;
    refresh();
    api("/api/bot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instance: instance, action: action }) })
      .then(function (r) { toast(r.ok ? (action === "start" ? "Bot iniciado." : "Bot parado.") : "Nao deu: " + (r.erro || "erro")); })
      .catch(function () { toast("Sem conexao com o PC."); })
      .then(function () { busy[instance] = false; refresh(); });
  }

  var timer = 0;
  var gen = 0; // so o pedido mais novo desenha e agenda o proximo (sem dois lacos)
  function refresh() {
    clearTimeout(timer);
    var my = ++gen;
    if (!token) {
      setConn("sem token", "danger");
      empty("Abra este painel pelo link mostrado no app do PC (Configuracoes, Painel web).");
      return;
    }
    api("/api/status")
      .then(function (r) {
        if (my !== gen) return;
        if (r.status_ === 401) {
          try { localStorage.removeItem(KEY); } catch (e) {}
          token = "";
          setConn("token invalido", "danger");
          empty("O token mudou ou foi apagado. Abra de novo pelo link mostrado no app do PC.");
          return;
        }
        if (!r.ok) { setConn("erro", "danger"); empty(r.erro || "erro"); return; }
        setConn("conectado", "ok");
        if (!r.accounts.length) { empty("Nenhuma conta aberta no app do PC."); return; }
        $("empty").classList.add("hidden");
        var list = $("list");
        list.textContent = "";
        r.accounts.forEach(function (a) { list.appendChild(card(a)); });
      })
      .catch(function () { if (my === gen) setConn("sem conexao", "danger"); })
      .then(function () { if (token && my === gen) timer = setTimeout(refresh, 2000); });
  }

  $("forget").addEventListener("click", function () {
    if (!confirm("Apagar o token deste aparelho? Para voltar, abra o link do app de novo.")) return;
    try { localStorage.removeItem(KEY); } catch (e) {}
    token = "";
    refresh();
  });
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return;
    refresh();
    Object.keys(screens).forEach(function (k) { screenLoop(Number(k)); });
  });
  refresh();
})();
`;
