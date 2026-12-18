import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import {
  type AccountView,
  bearer,
  type BotAction,
  createWebHandler,
  FAIL_WINDOW_MS,
  FailLimiter,
  lanAddresses,
  LOG_LINES,
  MAX_FAILS,
  newToken,
  normalizeWebConfig,
  panelUrl,
  parseCommand,
  sanitizeStatus,
  STATUS_STALE_MS,
  tokenOk,
  WEB_DEFAULT_PORT,
} from "../webpanel";
import { PAGE_CSS, PAGE_HTML, PAGE_JS } from "../webpage";

const TOKEN = newToken();

function status(over: Record<string, unknown> = {}) {
  return sanitizeStatus({ name: "CharA", level: 80, expPct: 12.5, hp: 10, maxHp: 20, mp: 5, maxMp: 9, state: "online", gameOpen: true, botRunning: false, expPerHour: 1000, sessionMs: 60000, notice: "", log: ["a"], ...over })!;
}

async function serve(accounts: AccountView[], cmd?: (i: number, a: BotAction) => Promise<{ ok: boolean; erro?: string }>, now = () => 100_000) {
  const calls: Array<[number, BotAction]> = [];
  const handler = createWebHandler({
    token: () => TOKEN,
    accounts: () => accounts,
    command: async (i, a) => {
      calls.push([i, a]);
      return cmd ? cmd(i, a) : { ok: true };
    },
    now,
  });
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, init: RequestInit & { token?: string | null } = {}) => {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
    const tk = init.token === undefined ? TOKEN : init.token;
    if (tk) headers.Authorization = `Bearer ${tk}`;
    const r = await fetch(base + path, { ...init, headers });
    const text = await r.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* pagina */
    }
    return { code: r.status, body, text, headers: r.headers };
  };
  const post = (body: string, token?: string | null, type = "application/json") => call("/api/bot", { method: "POST", body, headers: { "Content-Type": type }, token });
  return { call, post, calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("normalizeWebConfig: desligado e porta padrao quando falta ou e invalido", () => {
  assert.deepEqual(normalizeWebConfig(undefined), { enabled: false, lan: false, port: WEB_DEFAULT_PORT });
  assert.deepEqual(normalizeWebConfig({ enabled: "true", lan: 1, port: 80 }), { enabled: false, lan: false, port: WEB_DEFAULT_PORT });
  assert.deepEqual(normalizeWebConfig({ enabled: true, lan: true, port: 30000 }), { enabled: true, lan: true, port: 30000 });
  assert.equal(normalizeWebConfig({ port: 70000 }).port, WEB_DEFAULT_PORT);
  assert.equal(normalizeWebConfig({ port: 2000.5 }).port, WEB_DEFAULT_PORT);
});

test("sanitizeStatus: confere tipos, corta texto e log, estado desconhecido vira fora", () => {
  assert.equal(sanitizeStatus(null), null);
  assert.equal(sanitizeStatus("x"), null);
  const s = sanitizeStatus({ name: "x".repeat(100), state: "voando", expPct: 250, hp: "10", log: [1, "ok", ...Array(30).fill("y".repeat(500))], gameOpen: "true" })!;
  assert.equal(s.name.length, 40);
  assert.equal(s.state, "fora");
  assert.equal(s.expPct, 100);
  assert.equal(s.hp, null);
  assert.equal(s.gameOpen, false);
  assert.equal(s.log.length, LOG_LINES);
  assert.equal(s.log[0], "ok");
  assert.equal(s.log[1].length, 300);
  assert.equal(sanitizeStatus({ expPct: Number.NaN })!.expPct, null);
});

test("parseCommand: so start ou stop com instancia inteira", () => {
  assert.deepEqual(parseCommand({ instance: 2, action: "stop" }), { instance: 2, action: "stop" });
  assert.equal(parseCommand({ instance: "2", action: "stop" }), null);
  assert.equal(parseCommand({ instance: -1, action: "start" }), null);
  assert.equal(parseCommand({ instance: 1.5, action: "start" }), null);
  assert.equal(parseCommand({ instance: 0, action: "inject" }), null);
  assert.equal(parseCommand(null), null);
});

test("token: 43 caracteres base64url, comparacao exata", () => {
  assert.match(TOKEN, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newToken(), TOKEN);
  assert.equal(tokenOk(TOKEN, TOKEN), true);
  assert.equal(tokenOk(TOKEN.slice(0, -1), TOKEN), false);
  assert.equal(tokenOk(TOKEN + "a", TOKEN), false);
  assert.equal(tokenOk(undefined, TOKEN), false);
  // token salvo vazio ou curto nunca libera (nem com o mesmo valor)
  assert.equal(tokenOk("", ""), false);
  assert.equal(tokenOk("abc", "abc"), false);
  assert.equal(bearer(`Bearer ${TOKEN}`), TOKEN);
  assert.equal(bearer(`bearer  ${TOKEN}`), TOKEN);
  assert.equal(bearer(TOKEN), undefined);
  assert.equal(bearer(undefined), undefined);
});

test("FailLimiter: bloqueia no limite e libera quando a janela passa", () => {
  let t = 0;
  const l = new FailLimiter(() => t);
  for (let i = 0; i < MAX_FAILS - 1; i++) l.fail("a");
  assert.equal(l.blocked("a"), false);
  l.fail("a");
  assert.equal(l.blocked("a"), true);
  assert.equal(l.blocked("b"), false);
  t = FAIL_WINDOW_MS + 1;
  assert.equal(l.blocked("a"), false);
});

test("lanAddresses e panelUrl: so IPv4 de rede, token no fragmento", () => {
  const ips = lanAddresses({
    lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
    eth: [
      { family: "IPv4", address: "192.168.0.10", internal: false },
      { family: "IPv6", address: "fe80::1", internal: false },
    ],
    wifi: [
      { family: 4, address: "10.0.0.5", internal: false },
      { family: "IPv4", address: "169.254.3.4", internal: false },
      { family: "IPv4", address: "192.168.0.10", internal: false },
    ],
    off: undefined,
  });
  assert.deepEqual(ips, ["192.168.0.10", "10.0.0.5"]);
  assert.equal(panelUrl("192.168.0.10", 27190, "abc"), "http://192.168.0.10:27190/#t=abc");
});

test("pagina: servida sem token, com CSP e sem dado de conta", async () => {
  const s = await serve([{ instance: 0, at: 100_000, status: status() }]);
  try {
    const html = await s.call("/", { token: null });
    assert.equal(html.code, 200);
    assert.equal(html.text, PAGE_HTML);
    assert.doesNotMatch(html.text, /CharA/);
    assert.match(html.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    assert.equal(html.headers.get("cache-control"), "no-store");
    assert.equal((await s.call("/app.js", { token: null })).text, PAGE_JS);
    assert.equal((await s.call("/app.css", { token: null })).text, PAGE_CSS);
    assert.equal((await s.call("/nada", { token: null })).code, 404);
  } finally {
    await s.close();
  }
});

test("pagina: nunca usa innerHTML (dado do jogo entra so por textContent)", () => {
  assert.doesNotMatch(PAGE_JS, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test("api: sem token ou token errado da 401 e nao mostra conta", async () => {
  const s = await serve([{ instance: 0, at: 100_000, status: status() }]);
  try {
    const none = await s.call("/api/status", { token: null });
    assert.equal(none.code, 401);
    assert.doesNotMatch(none.text, /CharA/);
    assert.equal((await s.call("/api/status", { token: "x".repeat(43) })).code, 401);
    assert.equal((await s.call(`/api/status?t=${TOKEN}`, { token: null })).code, 401); // token na URL nao vale
    assert.equal((await s.post(JSON.stringify({ instance: 0, action: "stop" }), null)).code, 401);
    assert.equal(s.calls.length, 0);
  } finally {
    await s.close();
  }
});

test("api: erros de token seguidos bloqueiam ate o token certo (429)", async () => {
  const s = await serve([{ instance: 0, at: 100_000, status: status() }]);
  try {
    for (let i = 0; i < MAX_FAILS; i++) assert.equal((await s.call("/api/status", { token: "errado".repeat(8) })).code, 401);
    assert.equal((await s.call("/api/status")).code, 429);
  } finally {
    await s.close();
  }
});

test("api/status: lista por instancia e marca tela sem resposta", async () => {
  const s = await serve([
    { instance: 2, at: 100_000 - STATUS_STALE_MS - 1, status: status({ name: "CharB" }) },
    { instance: 0, at: 99_000, status: status() },
    { instance: 1, at: 0, status: null },
  ]);
  try {
    const r = await s.call("/api/status");
    assert.equal(r.code, 200);
    const acc = r.body.accounts as Array<{ instance: number; responding: boolean; ageMs: number | null; status: { name: string } | null }>;
    assert.deepEqual(acc.map((a) => a.instance), [0, 1, 2]);
    assert.deepEqual(acc.map((a) => a.responding), [true, false, false]);
    assert.equal(acc[0].ageMs, 1000);
    assert.equal(acc[1].ageMs, null);
    assert.equal(acc[0].status!.name, "CharA");
    assert.equal(acc[1].status, null);
    assert.equal((await s.call("/api/status", { method: "POST" })).code, 405);
  } finally {
    await s.close();
  }
});

test("api/bot: repassa start e stop pra conta e devolve o erro da tela", async () => {
  const s = await serve([{ instance: 0, at: 100_000, status: status() }], async (_i, a) => (a === "start" ? { ok: false, erro: "abra o jogo primeiro" } : { ok: true }));
  try {
    const stop = await s.post(JSON.stringify({ instance: 0, action: "stop" }));
    assert.equal(stop.code, 200);
    assert.equal(stop.body.ok, true);
    const start = await s.post(JSON.stringify({ instance: 0, action: "start" }));
    assert.equal(start.code, 409);
    assert.equal(start.body.erro, "abra o jogo primeiro");
    assert.deepEqual(s.calls, [[0, "stop"], [0, "start"]]);
  } finally {
    await s.close();
  }
});

test("api/bot: recusa conta fechada, comando fora da lista, JSON ruim, tipo errado, corpo grande e GET", async () => {
  const s = await serve([{ instance: 0, at: 100_000, status: status() }]);
  try {
    assert.equal((await s.post(JSON.stringify({ instance: 5, action: "stop" }))).code, 404);
    assert.equal((await s.post(JSON.stringify({ instance: 0, action: "inject" }))).code, 400);
    assert.equal((await s.post("{nao json")).code, 400);
    assert.equal((await s.post(JSON.stringify({ instance: 0, action: "stop" }), undefined, "text/plain")).code, 415);
    assert.equal((await s.post(JSON.stringify({ instance: 0, action: "stop", pad: "x".repeat(2000) }))).code, 413);
    assert.equal((await s.call("/api/bot")).code, 405);
    assert.equal(s.calls.length, 0);
  } finally {
    await s.close();
  }
});

test("api/bot: comando que lanca vira erro, sem derrubar o servidor", async () => {
  const s = await serve([{ instance: 0, at: 100_000, status: status() }], async () => {
    throw new Error("tela sumiu");
  });
  try {
    const r = await s.post(JSON.stringify({ instance: 0, action: "stop" }));
    assert.equal(r.code, 409);
    assert.match(String(r.body.erro), /tela sumiu/);
    assert.equal((await s.call("/api/status")).code, 200);
  } finally {
    await s.close();
  }
});
