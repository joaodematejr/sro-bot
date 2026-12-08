import assert from "node:assert";
import { test } from "node:test";

import {
  hpPct,
  isTransportError,
  ldSerial,
  MAIN_HOST_PORT,
  panelSwitchCheck,
  emuWindowScript,
  parseLdList2,
  playerFromEngine,
  sessionPort,
  sessionStatus,
  type SessionRow,
  sidebarSlots,
} from "../sessions";

// Saida do ldconsole list2 com duas instancias, uma aberta (android 1, pid 4321).
const LIST2 = "0,LDPlayer,131234,131300,1,4321,5678,960,540,240\r\n1,Farm 2,0,0,0,-1,-1,960,540,240\r\n";

test("parseLdList2 le indice, nome, Android ligado e pid", () => {
  assert.deepStrictEqual(parseLdList2(LIST2), [
    { index: 0, name: "LDPlayer", started: true, pid: 4321, hwnd: 131234 },
    { index: 1, name: "Farm 2", started: false, pid: null, hwnd: null },
  ]);
});

test("parseLdList2 ignora linha vazia, lixo e indice repetido, e ordena", () => {
  const out = parseLdList2("\n2,C,0,0,0,-1\nlixo\n0,A,0,0,1,10\n2,C2,0,0,1,11\n");
  assert.deepStrictEqual(out.map((i) => [i.index, i.name]), [[0, "A"], [2, "C"]]);
});

test("parseLdList2 da nome padrao a instancia sem nome", () => {
  assert.strictEqual(parseLdList2("3,,0,0,0,-1")[0].name, "LDPlayer-3");
});

test("sessionPort: a instancia do painel usa a porta de sempre; as outras 27110 + indice", () => {
  assert.strictEqual(sessionPort(0, 0), MAIN_HOST_PORT);
  assert.strictEqual(sessionPort(1, 0), 27111);
  assert.strictEqual(sessionPort(0, 2), 27110);
  assert.strictEqual(sessionPort(2, 2), MAIN_HOST_PORT);
});

test("ldSerial segue 5555 + 2 x indice", () => {
  assert.strictEqual(ldSerial(0), "127.0.0.1:5555");
  assert.strictEqual(ldSerial(3), "127.0.0.1:5561");
});

test("playerFromEngine: falha de socket vira null; erro do engine fora de mundo nao", () => {
  assert.strictEqual(playerFromEngine({ ok: false, erro: "timeout" }), null);
  assert.strictEqual(playerFromEngine({ ok: false, erro: "Error: connect ECONNREFUSED 127.0.0.1:27111" }), null);
  assert.strictEqual(playerFromEngine({ ok: false, erro: "conexao fechada (engine fora?)" }), null);
  assert.strictEqual(playerFromEngine(null), null);
  const off = playerFromEngine({ ok: false, erro: "jogador nulo (nao esta em mundo?)" });
  assert.strictEqual(off?.ok, false);
});

test("isTransportError separa transporte de resposta do engine", () => {
  assert.ok(isTransportError("json invalido"));
  assert.ok(!isTransportError("sem player (em mundo?)"));
});

test("playerFromEngine pega nome, nivel e HP e ignora tipos errados", () => {
  const p = playerFromEngine({ ok: true, name: "CharA", level: 72, hp: 500, maxHp: 1000, dead: false, inCombat: true, x: 1 });
  assert.deepStrictEqual(p, { ok: true, name: "CharA", level: 72, hp: 500, maxHp: 1000, dead: false, inCombat: true });
  assert.strictEqual(playerFromEngine({ ok: true, level: "72" })?.level, undefined);
});

test("sessionStatus: emulador, depois engine e char", () => {
  const world = { ok: true };
  assert.strictEqual(sessionStatus(false, world), "stopped");
  assert.strictEqual(sessionStatus(true, null), "no-engine");
  assert.strictEqual(sessionStatus(true, { ok: false }), "login");
  assert.strictEqual(sessionStatus(true, { ok: true, dead: true, inCombat: true }), "dead");
  assert.strictEqual(sessionStatus(true, { ok: true, inCombat: true }), "combat");
  assert.strictEqual(sessionStatus(true, world), "world");
});

test("hpPct arredonda e limita; sem maxHp fica indefinido", () => {
  assert.strictEqual(hpPct({ ok: true, hp: 333, maxHp: 1000 }), 33);
  assert.strictEqual(hpPct({ ok: true, hp: 2000, maxHp: 1000 }), 100);
  assert.strictEqual(hpPct({ ok: true, hp: 10 }), undefined);
  assert.strictEqual(hpPct(null), undefined);
});

const SWITCH = { current: 0, target: 1, ldplayer: true };

test("panelSwitchCheck libera a troca de conta, sem precisar parar o bot", () => {
  assert.strictEqual(panelSwitchCheck(SWITCH), null);
});

test("panelSwitchCheck recusa a mesma conta, indice invalido e MuMu", () => {
  assert.match(panelSwitchCheck({ ...SWITCH, target: 0 }) ?? "", /ja esta na tela/);
  assert.match(panelSwitchCheck({ ...SWITCH, target: -1 }) ?? "", /invalida/);
  assert.match(panelSwitchCheck({ ...SWITCH, target: 1.5 }) ?? "", /invalida/);
  assert.match(panelSwitchCheck({ ...SWITCH, ldplayer: false }) ?? "", /LDPlayer/);
});

// Linha minima da barra lateral pro teste da ordem.
const row = (index: number, main = false): SessionRow => ({
  index, name: `LD-${index}`, serial: ldSerial(index), port: sessionPort(index, main ? index : -1),
  main, status: "stopped", statusText: "parado", player: null,
});

test("sidebarSlots poe o card do painel no lugar da instancia dele", () => {
  const slots = sidebarSlots([row(0), row(1, true), row(2)]);
  assert.deepStrictEqual(slots.map((s) => (s === "panel" ? "panel" : s.index)), [0, "panel", 2]);
});

test("sidebarSlots mantem o card do painel sem linha marcada ou com a lista vazia", () => {
  // Instancia da configuracao fora do list2 (indice que nao existe ou apagada).
  const slots = sidebarSlots([row(0), row(1)]);
  assert.deepStrictEqual(slots.map((s) => (s === "panel" ? "panel" : s.index)), ["panel", 0, 1]);
  assert.deepStrictEqual(sidebarSlots([]), ["panel"]);
});

test("emuWindowScript: ocultar usa SW_HIDE; mostrar usa SW_SHOW, restaura e traz pra frente", () => {
  const hide = emuWindowScript(131234, false);
  assert.match(hide, /ShowWindow\(\(\[IntPtr\]131234\), 0\)/);
  assert.doesNotMatch(hide, /SetForegroundWindow\(\(/);
  const show = emuWindowScript(131234, true);
  assert.match(show, /ShowWindow\(\(\[IntPtr\]131234\), 5\)/);
  assert.match(show, /ShowWindow\(\(\[IntPtr\]131234\), 9\)/);
  assert.match(show, /SetForegroundWindow\(\(\[IntPtr\]131234\)\)/);
});

test("emuWindowScript recusa hwnd invalido", () => {
  for (const h of [0, -1, 1.5, NaN]) assert.throws(() => emuWindowScript(h, true));
});
