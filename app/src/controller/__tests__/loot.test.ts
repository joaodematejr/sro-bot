import assert from "node:assert/strict";
import test from "node:test";

import {
  BAG_COUNT_BODY,
  dropRows,
  GOLD_BODY,
  itemIdBody,
  itemTotalOf,
  LOOT_CONCURRENCY,
  LOOT_MAX_SLOTS,
  lootRates,
  type LootSample,
  lootStep,
  type LootStats,
  newLoot,
  saleWindow,
  readLoot,
  SaleLedger,
} from "../loot";

// Engine falso: gold e mochila. slots = itemID de cada espaco (0 = vazio); total por id vem
// de `totals` (o GetItemCount do jogo, que nao depende da ordem dos espacos).
function fakeEngine(o: { gold?: number | "erro"; slots?: number[]; totals?: Record<number, number>; failSlot?: number; failTotal?: number; reorder?: () => number[] }) {
  const calls: string[] = [];
  let inflight = 0;
  let peak = 0;
  const q = async (tag: string, body: string): Promise<Record<string, unknown>> => {
    calls.push(`${tag} ${body}`);
    inflight++;
    peak = Math.max(peak, inflight);
    await new Promise((r) => setTimeout(r, 1));
    inflight--;
    if (tag !== "GETP") return { ok: false, erro: "tag" };
    if (body === GOLD_BODY) return o.gold === "erro" || o.gold === undefined ? { ok: false, erro: "campo nulo" } : { ok: true, int: o.gold };
    const slots = o.reorder ? o.reorder() : (o.slots ?? []);
    if (body === BAG_COUNT_BODY) return { ok: true, int: slots.length };
    for (let i = 0; i < slots.length; i++) if (body === itemIdBody(i)) return i === o.failSlot ? { ok: false, erro: "Error: timeout" } : { ok: true, int: slots[i] };
    for (const id of Object.keys(o.totals ?? {})) if (body === itemTotalOf(Number(id))) return Number(id) === o.failTotal ? { ok: false, erro: "Error: timeout" } : { ok: true, int: (o.totals ?? {})[Number(id)] };
    if (body.startsWith("XBagDocument GetItemCount:")) return { ok: true, int: 0 };
    return { ok: false, erro: "caminho inesperado " + body };
  };
  return { q, calls, peak: () => peak };
}

test("leitura: gold e, so se pedir, os ids da mochila com o total de cada um pelo GetItemCount, 4 por vez", async () => {
  const f = fakeEngine({ gold: 5_000_000, slots: [100, 0, 200, 100, 300, 0, 400, 500, 600], totals: { 100: 12, 200: 1, 300: 7, 400: 3, 500: 9, 600: 2 } });
  assert.deepEqual(await readLoot(f.q, false), { gold: 5_000_000 });
  assert.ok(!f.calls.some((c) => c.includes("ItemBag")), "sem pedir a mochila nao le a mochila");
  const r = await readLoot(f.q, true);
  assert.deepEqual(r, { gold: 5_000_000, counts: { 100: 12, 200: 1, 300: 7, 400: 3, 500: 9, 600: 2 } });
  assert.ok(f.peak() > 1 && f.peak() <= LOOT_CONCURRENCY, `pico ${f.peak()}`);
  // O total vem do GetItemCount (o mesmo id em 2 espacos le uma vez so).
  assert.equal(f.calls.filter((c) => c.endsWith(itemTotalOf(100))).length, 1);
});

test("leitura: gold ilegivel ou 0 de falha nao vira numero; espaco ou total que falha deixa a leitura incompleta", async () => {
  assert.equal((await readLoot(fakeEngine({ gold: "erro" }).q, false)).gold, undefined);
  assert.equal((await readLoot(fakeEngine({ gold: -97 }).q, false)).gold, undefined);
  const base = { gold: 10, slots: [100, 200, 300], totals: { 100: 1, 200: 1, 300: 1 } };
  for (const bad of [{ failSlot: 1 }, { failTotal: 300 }]) {
    const r = await readLoot(fakeEngine({ ...base, ...bad }).q, true);
    assert.equal(r.incomplete, true);
    assert.equal(r.counts, undefined);
    assert.equal(r.gold, 10); // o gold lido nao se perde
  }
  // Mochila maior que o teto: nao tenta ler 500+ espacos.
  const grande = fakeEngine({ gold: 10, slots: Array.from({ length: LOOT_MAX_SLOTS + 1 }, () => 1) });
  assert.equal((await readLoot(grande.q, true)).incomplete, true);
  assert.ok(grande.calls.length < 10);
  // q que rejeita vira leitura falha, nao excecao.
  const rej = await readLoot(async () => {
    throw new Error("socket");
  }, true);
  assert.equal(rej.incomplete, true);
});

test("leitura: mochila que se reordena no meio nao vira drop falso (o total e o do GetItemCount, ids conhecidos entram)", async () => {
  // A varredura perdeu o id 200 (a mochila se reordenou), mas ele estava na rodada anterior.
  let n = 0;
  const f = fakeEngine({ gold: 1, totals: { 100: 5, 200: 40 }, reorder: () => (n++ < 100 ? [100] : [100]) });
  const r = await readLoot(f.q, true, [200]);
  assert.deepEqual(r.counts, { 100: 5, 200: 40 });
});

const sample = (o: Partial<LootSample> & { gold?: number }): LootSample => ({ sold: 0, potions: [], paused: false, ...o });

test("gold: a primeira leitura so grava a base; depois soma ganho e gasto, e leitura ruim nao zera nada", () => {
  let s = lootStep(newLoot(), sample({ gold: 1000 }));
  assert.deepEqual([s.goldGained, s.goldSpent], [0, 0]);
  s = lootStep(s, sample({ gold: 1500 })); // +500 (drop de gold)
  s = lootStep(s, sample({ gold: 1400 })); // -100 (pocao)
  assert.deepEqual([s.goldGained, s.goldSpent], [500, 100]);
  // Gold sem leitura, ou 0 com gold antes (jogo recarregando): nao conta e nao muda a base.
  s = lootStep(s, sample({ gold: undefined }));
  s = lootStep(s, sample({ gold: 0 }));
  assert.deepEqual([s.goldGained, s.goldSpent, s.last?.gold], [500, 100, 1400]);
  s = lootStep(s, sample({ gold: 1450 }));
  assert.deepEqual([s.goldGained, s.goldSpent], [550, 100]);
});

test("gold: o que o proprio bot ganhou vendendo lixo e descontado, e o contador que recomeca (app reaberto) nao gera gasto", () => {
  let s = lootStep(newLoot(), sample({ gold: 10_000, sold: 0 }));
  // +3000: 2500 foram da venda do bot e 500 de drop.
  s = lootStep(s, sample({ gold: 13_000, sold: 2500 }));
  assert.deepEqual([s.goldGained, s.goldSpent], [500, 0]);
  // Venda de 4000 e compra de pocao de 1000 na mesma rodada: o saldo -1000 e gasto.
  s = lootStep(s, sample({ gold: 16_000, sold: 6500 }));
  assert.deepEqual([s.goldGained, s.goldSpent], [500, 1000]);
  // sold menor que o anterior (outro processo): trata como 0, nao como venda negativa.
  s = lootStep(s, sample({ gold: 16_200, sold: 0 }));
  assert.deepEqual([s.goldGained, s.goldSpent], [700, 1000]);
});

test("drops: so aumento conta; queda (venda, uso) nao; pocao e remedio dos espacos ficam de fora; sem leitura de mochila mantem a base", () => {
  const base = { 100: 10, 200: 5, 4034: 800 };
  let s = lootStep(newLoot(), sample({ gold: 1, counts: base }));
  assert.deepEqual(s.drops, {});
  // Rodada so de gold (counts undefined): a base de itens continua a mesma.
  s = lootStep(s, sample({ gold: 1 }));
  assert.deepEqual(s.last?.counts, base);
  // 100 subiu 3, 200 caiu (venda), id novo 300 chegou com 2, pocao 4034 subiu 50 (reposicao).
  s = lootStep(s, sample({ gold: 1, counts: { 100: 13, 200: 1, 300: 2, 4034: 850 }, potions: [4034, 4035] }));
  assert.deepEqual(s.drops, { 100: 3, 300: 2 });
  // Segue acumulando sobre o retrato novo (200 voltar a 5 e uma subida de 4: item que o bot achou).
  s = lootStep(s, sample({ gold: 1, counts: { 100: 13, 200: 5, 300: 2, 4034: 840 }, potions: [4034] }));
  assert.deepEqual(s.drops, { 100: 3, 300: 2, 200: 4 });
});

test("drops: leitura incompleta joga a base fora (nada de diferenca contra retrato velho); pausa renova a base e nao conta o que a atividade deu", () => {
  let s = lootStep(newLoot(), sample({ gold: 1, counts: { 100: 10 } }));
  s = lootStep(s, sample({ gold: 1, incomplete: true }));
  assert.equal(s.last?.counts, undefined);
  // A proxima leitura boa so vira base, mesmo com 100 bem mais alto.
  s = lootStep(s, sample({ gold: 1, counts: { 100: 90 } }));
  assert.deepEqual(s.drops, {});
  // Atividade rodando (ex.: Guild deu itens e gold): rodada pausada so renova a base.
  s = lootStep(s, sample({ gold: 5000, counts: { 100: 90, 700: 20 }, paused: true }));
  assert.deepEqual([s.goldGained, s.drops], [0, {}]);
  // Pausa sem ler a mochila: a base de itens e descartada (o que a atividade deu nao vira drop depois).
  s = lootStep(s, sample({ gold: 9000, paused: true }));
  assert.equal(s.last?.counts, undefined);
  s = lootStep(s, sample({ gold: 9100, counts: { 100: 90, 700: 55 } }));
  assert.deepEqual([s.goldGained, s.drops], [100, {}]); // gold: +100 desde a base da pausa (9000); itens: so base
  s = lootStep(s, sample({ gold: 9150, counts: { 100: 91, 700: 55 } }));
  assert.deepEqual([s.goldGained, s.drops], [150, { 100: 1 }]);
});

test("taxas por hora e tabela dos itens que mais subiram", () => {
  const s: LootStats = { goldGained: 1_200_000, goldSpent: 200_000, drops: { 1: 30, 2: 5, 3: 100, 4: 100 }, last: { sold: 0 } };
  assert.deepEqual(lootRates(s, 2), { goldPerHour: 500_000, dropUnits: 235, dropsPerHour: 118 });
  assert.deepEqual(lootRates(s, 0), { goldPerHour: 0, dropUnits: 235, dropsPerHour: 0 });
  assert.deepEqual(lootRates({ ...s, goldGained: 0, goldSpent: 3000 }, 1).goldPerHour, -3000);
  const rows = dropRows(s, new Map([[3, "Pocao"], [1, "Pena"]]), 2, 3);
  assert.deepEqual(rows.map((r) => [r.id, r.name, r.units, r.perHour]), [[3, "Pocao", 100, 50], [4, "#4", 100, 50], [1, "Pena", 30, 15]]);
});

test("venda do bot: o gold sobe a cada venda, e so a partir de uma leitura boa; a venda em andamento fica marcada", () => {
  const l = new SaleLedger();
  assert.deepEqual([l.gold, l.active], [0, false]);
  l.begin(100_000);
  assert.equal(l.active, true);
  l.credit(103_000);
  l.credit(undefined); // leitura que falhou: nada
  l.credit(103_000);
  l.credit(102_000); // gastou no meio: nao credita, e a base desce
  l.credit(102_500);
  assert.equal(l.gold, 3_500);
  l.end();
  assert.equal(l.active, false);
  // Sem gold lido no comeco (0 de falha), o primeiro credito so fixa a base.
  l.begin(0);
  l.credit(200_000);
  l.credit(201_000);
  assert.equal(l.gold, 4_500);
});

test("corrida: venda que termina durante a leitura pausa a rodada e nao vira gold gasto", () => {
  // Gold lido antes da venda creditar (1000), ledger lido depois ja com +300, venda acabada.
  const win = saleWindow({ sold: 0, selling: false }, { sold: 300, selling: false });
  assert.equal(win.selling, true);
  assert.equal(win.sold, 0);
  let s = lootStep(newLoot(), { gold: 1000, sold: 0, potions: [], paused: false });
  s = lootStep(s, { gold: 1000, ...win, potions: [], paused: win.selling });
  assert.equal(s.goldSpent, 0);
  assert.equal(s.goldGained, 0);
  // Venda ativa so antes ou so depois tambem pausa; sem venda nenhuma, nao.
  assert.equal(saleWindow({ sold: 5, selling: true }, { sold: 5, selling: false }).selling, true);
  assert.equal(saleWindow({ sold: 5, selling: false }, { sold: 5, selling: true }).selling, true);
  assert.deepEqual(saleWindow({ sold: 5, selling: false }, { sold: 5, selling: false }), { sold: 5, selling: false });
});
