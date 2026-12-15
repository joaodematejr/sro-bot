import assert from "node:assert/strict";
import test from "node:test";

import type { ChatMessage } from "../chat";
import {
  FRIEND_LIST,
  FRIENDS_MAX,
  friendLogLine,
  friendsSummary,
  friendStep,
  newFriendWatch,
  newPmWatch,
  pmLogLine,
  pmStep,
  readFriends,
  SOCIAL_REPEAT_MS,
} from "../social";
import { alertDue, alertFromLog } from "../telegram";
import { eventFromLog } from "../history";

type Friend = { online: boolean; name: string };

// Engine falso: a lista de amigos do jogo. `bool` e o campo confiavel; o `int` de um bool
// traz lixo nos bytes de cima (visto ao vivo em isSelfSender: int 1073741824, bool false).
function fakeFriends(list: Friend[], opts: { failOnline?: number; failName?: number; noCount?: boolean } = {}) {
  const calls: string[] = [];
  let inflight = 0;
  let peak = 0;
  const q = async (tag: string, body: string): Promise<Record<string, unknown>> => {
    calls.push(`${tag} ${body}`);
    inflight++;
    peak = Math.max(peak, inflight);
    await new Promise((r) => setTimeout(r, 1));
    inflight--;
    if (tag !== "GETP") return { ok: false, erro: "tag inesperada" };
    if (body === `${FRIEND_LIST} get_Count`) return opts.noCount ? { ok: false, erro: "campo nulo" } : { ok: true, int: list.length, bool: list.length > 0 };
    const m = new RegExp(`^${FRIEND_LIST} get_Item:(\\d+) (.+)$`).exec(body);
    if (!m) return { ok: false, erro: "caminho inesperado" };
    const i = Number(m[1]);
    const f = list[i];
    if (!f) return { ok: false, erro: `indice fora: get_Item:${i}` };
    if (m[2] === "get_isOnline") {
      if (i === opts.failOnline) return { ok: false, erro: "Error: timeout" };
      return { ok: true, int: f.online ? 1 : 1073741824, bool: f.online };
    }
    if (m[2] === "get_friendData get_name") {
      if (i === opts.failName) return { ok: true, str: "" };
      return { ok: true, str: f.name };
    }
    return { ok: false, erro: "campo inesperado" };
  };
  return { q, calls, peak: () => peak };
}

const roster: Friend[] = [
  { online: false, name: "Ana" },
  { online: true, name: "Bruno" },
  { online: false, name: "Carla" },
  { online: true, name: "Davi" },
  { online: false, name: "Eva" },
];

test("amigos: le o count e o isOnline de cada um, o nome so dos online, 4 por vez, usando o bool", async () => {
  const f = fakeFriends(roster);
  const r = await readFriends(f.q);
  assert.deepEqual(r, { ok: true, total: 5, online: ["Bruno", "Davi"] });
  assert.ok(f.peak() > 1 && f.peak() <= 4, `pico ${f.peak()}`);
  // O nome de quem esta offline nao e lido.
  assert.ok(!f.calls.some((c) => /get_Item:0 get_friendData/.test(c)));
  // int com lixo nos bytes de cima e bool false: offline (nao se le por int != 0).
  assert.equal((await readFriends(fakeFriends([{ online: false, name: "X" }]).q)).online.length, 0);
});

test("amigos: lista vazia e ok; sem count, leitura que falha, nome ilegivel e lista enorme nao viram 'offline'", async () => {
  assert.deepEqual(await readFriends(fakeFriends([]).q), { ok: true, total: 0, online: [] });
  assert.equal((await readFriends(fakeFriends(roster, { noCount: true }).q)).ok, false);
  const falhou = await readFriends(fakeFriends(roster, { failOnline: 2 }).q);
  assert.equal(falhou.ok, false);
  assert.match(falhou.erro ?? "", /amigo 3 de 5/);
  const semNome = await readFriends(fakeFriends(roster, { failName: 3 }).q);
  assert.equal(semNome.ok, false);
  assert.match(semNome.erro ?? "", /nome do amigo 4/);
  const grande = Array.from({ length: FRIENDS_MAX + 1 }, (_, i) => ({ online: false, name: `f${i}` }));
  const g = fakeFriends(grande);
  assert.equal((await readFriends(g.q)).ok, false);
  assert.equal(g.calls.length, 1); // so o count: nao le 300 amigos
  // q que rejeita vira leitura falha, nao excecao.
  const rej = await readFriends(async () => {
    throw new Error("socket");
  });
  assert.equal(rej.ok, false);
});

test("amigo online: a primeira leitura so grava a base; depois avisa quem entrou, uma vez", () => {
  const t0 = 1_000_000;
  const ok = (online: string[], total = 5) => ({ ok: true, total, online });
  let w = newFriendWatch();
  let s = friendStep(w, ok(["Bruno"]), t0);
  assert.deepEqual(s.entered, []); // Bruno ja estava online quando o app abriu
  w = s.watch;
  s = friendStep(w, ok(["Bruno", "Davi"]), t0 + 30_000);
  assert.deepEqual(s.entered, ["Davi"]);
  w = s.watch;
  s = friendStep(w, ok(["Bruno", "Davi"]), t0 + 60_000);
  assert.deepEqual(s.entered, []); // continua online: nao repete
  w = s.watch;
  // Davi sai e volta dentro de 10 min: o aviso nao repete; depois de 10 min, repete.
  s = friendStep(w, ok(["Bruno"]), t0 + 90_000);
  w = s.watch;
  s = friendStep(w, ok(["Bruno", "Davi"]), t0 + 120_000);
  assert.deepEqual(s.entered, []);
  w = s.watch;
  s = friendStep(w, ok(["Bruno"]), t0 + 200_000);
  w = s.watch;
  s = friendStep(w, ok(["Bruno", "Davi"]), t0 + 30_000 + SOCIAL_REPEAT_MS);
  assert.deepEqual(s.entered, ["Davi"]);
  // Dois entram juntos: os dois avisam.
  w = friendStep(s.watch, ok([]), t0 + 2 * SOCIAL_REPEAT_MS).watch;
  assert.deepEqual(friendStep(w, ok(["Eva", "Ana"]), t0 + 2 * SOCIAL_REPEAT_MS + 1).entered.sort(), ["Ana", "Eva"]);
});

test("amigo online: leitura ruim ou lista que veio vazia com a base cheia (jogo reconectando) nao mexe na base", () => {
  const t0 = 5_000_000;
  let w = friendStep(newFriendWatch(), { ok: true, total: 3, online: ["Ana", "Bruno"] }, t0).watch;
  // Leitura que falhou: nada de "todo mundo ficou offline".
  let s = friendStep(w, { ok: false, online: [], erro: "x" }, t0 + 1000);
  assert.equal(s.watch, w);
  assert.deepEqual(s.entered, []);
  // Lista vazia depois de ter amigos online: a lista recarregou; nao avisa quando voltar.
  s = friendStep(w, { ok: true, total: 0, online: [] }, t0 + 2000);
  assert.equal(s.watch, w);
  s = friendStep(w, { ok: true, total: 3, online: ["Ana", "Bruno"] }, t0 + 3000);
  assert.deepEqual(s.entered, []);
  // Base vazia (nenhum amigo online) e comeca a entrar gente: avisa.
  w = friendStep(newFriendWatch(), { ok: true, total: 2, online: [] }, t0).watch;
  assert.deepEqual(friendStep(w, { ok: true, total: 2, online: ["Ana"] }, t0 + 1000).entered, ["Ana"]);
  // Nome repetido na leitura conta uma vez.
  assert.deepEqual(friendStep(w, { ok: true, total: 2, online: ["Ana", "Ana"] }, t0 + 1000).entered, ["Ana"]);
});

function msg(id: number, peer: string, self = false, text = "segredo do usuario"): ChatMessage {
  return { id, from: self ? "Meu Char" : peer, to: self ? peer : "Meu Char", peerId: "1", peer, text, self, at: 0 };
}

test("mensagem privada: base na primeira leitura, avisa so as novas dos outros, agrupadas por remetente", () => {
  const t0 = 9_000_000;
  let w = newPmWatch();
  // O historico que ja estava no jogo (2 enviadas por voce e 1 antiga de outra pessoa) so grava a base.
  let s = pmStep(w, [msg(1, "Velho"), msg(2, "CaoTuyet", true), msg(3, "Luong", true)], t0);
  assert.deepEqual(s.fresh, []);
  assert.equal(s.watch.lastId, 3);
  w = s.watch;
  // Nada novo.
  s = pmStep(w, [], t0 + 1000);
  assert.deepEqual(s.fresh, []);
  assert.equal(s.watch.lastId, 3);
  // Duas de Ana, uma de Bruno e uma sua: so as dos outros avisam.
  s = pmStep(w, [msg(4, "Ana"), msg(5, "Bruno"), msg(6, "Ana"), msg(7, "Ana", true)], t0 + 2000);
  assert.deepEqual(s.fresh, [{ peer: "Ana", count: 2 }, { peer: "Bruno", count: 1 }]);
  assert.equal(s.watch.lastId, 7);
  // Ja vistas: nao repete.
  assert.deepEqual(pmStep(s.watch, [msg(4, "Ana"), msg(5, "Bruno")], t0 + 3000).fresh, []);
});

test("mensagem privada: leitura nula nao muda nada; o mesmo remetente so avisa a cada 10 min; ids que recomecam contam como novos", () => {
  const t0 = 20_000_000;
  const base = pmStep(newPmWatch(), [msg(10, "Ana", true)], t0).watch;
  assert.equal(pmStep(base, null, t0 + 1).watch, base);
  let s = pmStep(base, [msg(11, "Ana")], t0 + 1000);
  assert.deepEqual(s.fresh, [{ peer: "Ana", count: 1 }]);
  // Mais uma de Ana 1 min depois: o id avanca, o aviso nao repete.
  s = pmStep(s.watch, [msg(12, "Ana")], t0 + 61_000);
  assert.deepEqual(s.fresh, []);
  assert.equal(s.watch.lastId, 12);
  // Passados 10 min do aviso: avisa de novo.
  s = pmStep(s.watch, [msg(13, "Ana")], t0 + 1000 + SOCIAL_REPEAT_MS);
  assert.deepEqual(s.fresh, [{ peer: "Ana", count: 1 }]);
  // Jogo reaberto: os ids recomecam (a lista do cliente nasceu vazia), tudo que nao e seu e novo.
  const r = pmStep(s.watch, [msg(1, "Zeca"), msg(2, "Zeca", true)], t0 + 3 * SOCIAL_REPEAT_MS);
  assert.deepEqual(r.fresh, [{ peer: "Zeca", count: 1 }]);
  assert.equal(r.watch.lastId, 2);
});

test("avisos sociais: o Telegram tem grupo proprio, limite por amigo e por remetente, e a linha nunca leva o texto", () => {
  const a = alertFromLog(`[10:00:00] ${friendLogLine("Davi")}`);
  assert.deepEqual(a, { kind: "amigo:Davi", group: "social", text: "[amigos] Davi entrou online." });
  const p = alertFromLog(pmLogLine("Ana", 2));
  assert.deepEqual(p, { kind: "pm:Ana", group: "social", text: "[chat] mensagem privada de Ana: 2 nova(s)." });
  // Remetente com ": " no nome ainda casa pelo ultimo ": N nova(s)".
  assert.equal(alertFromLog(pmLogLine("Fulano: o grande", 1))?.kind, "pm:Fulano: o grande");
  // Quem avisa por nome: Davi e Ana nao se calam um ao outro, mas Davi repete so depois de 10 min.
  const last: Record<string, number> = {};
  assert.equal(alertDue(last, "amigo:Davi", 0), true);
  last["amigo:Davi"] = 0;
  assert.equal(alertDue(last, "amigo:Ana", 1000), true);
  assert.equal(alertDue(last, "amigo:Davi", 1000), false);
  // Linhas de problema continuam como antes.
  assert.equal(alertFromLog("[treino] morreu (1/3).")?.kind, "morte");
  // Nenhuma linha leva o texto da mensagem nem travessao.
  for (const l of [friendLogLine("Davi"), pmLogLine("Ana", 2)]) assert.ok(!/[\u2013\u2014]/.test(l) && !l.includes("segredo"));
  // Entram no historico do app (eventos).
  assert.equal(eventFromLog(friendLogLine("Davi"))?.kind, "social");
  assert.equal(eventFromLog(pmLogLine("Ana", 2))?.kind, "social");
});

test("resumo dos amigos: o que o painel mostra pra conferir com a tela do jogo", () => {
  const at = new Date(2026, 11, 14, 18, 3, 0).getTime();
  assert.equal(friendsSummary(undefined, at), "sem leitura");
  assert.match(friendsSummary({ ok: true, total: 12, online: ["a", "b", "c"] }, at), /^3 online de 12 \(/);
  assert.match(friendsSummary({ ok: true, total: 0, online: [] }, at), /^0 amigos na lista do jogo/);
  assert.match(friendsSummary({ ok: false, online: [], erro: "o engine nao devolveu a lista" }, at), /^o engine nao devolveu a lista \(/);
});
