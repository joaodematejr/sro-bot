import assert from "node:assert";
import { test } from "node:test";

import {
  BAG_EMPTY_BODY,
  BAG_ITEMS,
  boundOf,
  countBody,
  filterItems,
  inventorySummary,
  isInventoryKind,
  type InventoryItem,
  InventoryService,
  itemName,
  MAX_FAIL_STREAK,
  MAX_UNREAD,
  nameBody,
  type Query,
  readInventory,
  readItems,
  validEmpty,
  WAREHOUSE_ITEMS,
  READ_CONCURRENCY,
} from "../inventory";

// O engine vivo recusa campo ou classe que nao existe com um "erro"; isso e resposta, nao pendurado.
const REFUSED = { ok: false, erro: "campo nao achado" };
const HUNG = { ok: false, erro: "timeout" };

// Engine falso: responde por corpo exato; o que nao esta na tabela devolve erro.
function fakeEngine(table: Record<string, Record<string, unknown>>) {
  const calls: string[] = [];
  const q: Query = async (tag, body) => {
    calls.push(`${tag} ${body}`);
    return table[body] ?? REFUSED;
  };
  return { q, calls };
}

const slot = (src: string, i: number, f: string) => `${src} get_Item:${i} ${f}`;

function bagTable(): Record<string, Record<string, unknown>> {
  return {
    [countBody(BAG_ITEMS)]: { ok: true, int: 3 },
    [BAG_EMPTY_BODY]: { ok: true, int: 37 },
    [slot(BAG_ITEMS, 0, "itemID")]: { ok: true, int: 351002102 },
    [slot(BAG_ITEMS, 0, "itemCount")]: { ok: true, int: 25 },
    [slot(BAG_ITEMS, 0, "bBinding")]: { ok: true, bool: true },
    [slot(BAG_ITEMS, 1, "itemID")]: { ok: true, int: 410000001 },
    [slot(BAG_ITEMS, 1, "itemCount")]: { ok: true, int: 1 },
    [slot(BAG_ITEMS, 1, "bBinding")]: { ok: true, int: 0 },
    [slot(BAG_ITEMS, 2, "itemID")]: { ok: true, int: 0 }, // espaco sem item
    [nameBody(351002102)]: { ok: true, str: "HP Potion" },
    [nameBody(410000001)]: { ok: true, str: " Wolf Claw " },
  };
}

// Tabela de uma lista de n itens (id = 1000 + i) num caminho qualquer.
function listTable(src: string, n: number): Record<string, Record<string, unknown>> {
  const t: Record<string, Record<string, unknown>> = { [countBody(src)]: { ok: true, int: n } };
  for (let i = 0; i < n; i++) {
    t[slot(src, i, "itemID")] = { ok: true, int: 1000 + i };
    t[slot(src, i, "itemCount")] = { ok: true, int: 2 };
    t[slot(src, i, "bBinding")] = { ok: true, bool: false };
    t[nameBody(1000 + i)] = { ok: true, str: `Item ${i}` };
  }
  return t;
}

test("inventario: le nome, quantidade e preso da mochila e conta espaco sem item", async () => {
  const r = await readInventory(fakeEngine(bagTable()).q, "bag", new Map());
  assert.equal(r.ok, true);
  assert.equal(r.empty, 37);
  assert.equal(r.total, 3);
  assert.equal(r.truncated, false);
  assert.equal(r.unread, 0);
  assert.equal(r.blank, 1);
  assert.deepEqual(r.items, [
    { slot: 0, id: 351002102, count: 25, name: "HP Potion", bound: true },
    { slot: 1, id: 410000001, count: 1, name: "Wolf Claw", bound: false },
  ]);
});

test("inventario: -97 de espacos livres (logo depois de reconectar) nao vira leitura e o resumo diz", async () => {
  const t = bagTable();
  t[BAG_EMPTY_BODY] = { ok: true, int: -97 };
  const r = await readInventory(fakeEngine(t).q, "bag", new Map());
  assert.equal(r.ok, true);
  assert.equal(r.empty, undefined);
  assert.match(inventorySummary(r), /espacos livres sem leitura/);
  assert.equal(validEmpty(0), 0);
  assert.equal(validEmpty(-1), undefined);
});

test("inventario: contagem de espacos livres ilegivel (engine sem resposta) nao derruba a lista", async () => {
  const t = bagTable();
  delete t[BAG_EMPTY_BODY];
  const r = await readInventory(fakeEngine(t).q, "bag", new Map());
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 2);
  assert.equal(r.empty, undefined);
  assert.match(inventorySummary(r), /espacos livres sem leitura/);
});

test("inventario: engine sem resposta devolve erro, nao lista vazia", async () => {
  const r = await readInventory(fakeEngine({}).q, "bag", new Map());
  assert.equal(r.ok, false);
  assert.deepEqual(r.items, []);
  assert.match(r.erro ?? "", /engine/);
  assert.equal(inventorySummary(r), r.erro);
});

test("inventario: q que rejeita vira leitura falha, sem estourar", async () => {
  const q: Query = async () => {
    throw new Error("socket caiu");
  };
  const r = await readInventory(q, "bag", new Map());
  assert.equal(r.ok, false);
  assert.match(r.erro ?? "", /engine/);
  assert.equal(await itemName(q, 5, new Map()), "#5");
});

test("inventario: engine que passa a falhar no meio aborta com ok:false e nao prende a leitura", async () => {
  const t = listTable("A B Items", 50);
  let served = 0;
  const q: Query = async (_tag, body) => {
    // Responde as primeiras leituras e depois some (engine pendurado).
    if (body.endsWith("get_Count") || served++ < 60) return t[body] ?? { ok: false };
    return { ok: false, erro: "timeout" };
  };
  const calls: string[] = [];
  const r = await readItems(async (tag, body) => (calls.push(body), q(tag, body)), "A B Items", new Map());
  assert.equal(r.ok, false);
  assert.match(r.erro ?? "", /leitura interrompida/);
  assert.ok(r.items.length > 0 && r.items.length < 50, "guarda o que leu antes de parar");
  assert.equal(r.hung, true);
  // Parou depressa: nada perto das ~200 leituras de uma lista de 50 itens (sobra so o lote em paralelo, lido 2 vezes).
  assert.ok(calls.length < 60 + 4 * (MAX_FAIL_STREAK + 2 * READ_CONCURRENCY) + 5, `leituras demais: ${calls.length}`);
  assert.match(inventorySummary({ kind: "bag", ...r }), /leitura interrompida/);
});

test("inventario: falhas isoladas seguem lendo e o resumo diz quantos espacos nao foram lidos", async () => {
  const src = "A B Items";
  const t = listTable(src, 6);
  delete t[slot(src, 1, "itemID")];
  delete t[slot(src, 4, "itemID")];
  const r = await readItems(fakeEngine(t).q, src, new Map());
  assert.equal(r.ok, true);
  assert.equal(r.unread, 2);
  assert.deepEqual(r.items.map((i) => i.slot), [0, 2, 3, 5]);
  const s = inventorySummary({ kind: "bag", ...r, empty: 5 });
  assert.match(s, /2 espaco\(s\) nao lido\(s\)/);
  assert.match(s, /4 item\(ns\)/);
});

test("inventario: muitos espacos sem itemID (mesmo que nao seguidos) param a leitura", async () => {
  const src = "A B Items";
  const t = listTable(src, 60);
  for (let i = 0; i < 60; i += 2) delete t[slot(src, i, "itemID")]; // falha em dias alternados
  const r = await readItems(fakeEngine(t).q, src, new Map());
  assert.equal(r.ok, false);
  assert.ok(r.unread > MAX_UNREAD);
});

test("inventario: quantidade ilegivel ou zero nao vira 1; o resumo avisa e nao soma o que nao leu", async () => {
  const src = "A B Items";
  const t = listTable(src, 3);
  delete t[slot(src, 0, "itemCount")];
  t[slot(src, 1, "itemCount")] = { ok: true, int: 0 };
  const r = await readItems(fakeEngine(t).q, src, new Map());
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.count), [undefined, undefined, 2]);
  const s = inventorySummary({ kind: "warehouse", ...r });
  assert.match(s, /2 unidade\(s\) \(so as lidas\)/);
  assert.match(s, /2 item\(ns\) com quantidade ilegivel/);
});

test("inventario: preso desconhecido (sem bBinding) e diferente de nao preso", async () => {
  const src = "A B Items";
  const t = listTable(src, 2);
  delete t[slot(src, 0, "bBinding")];
  const r = await readItems(fakeEngine(t).q, src, new Map());
  assert.deepEqual(r.items.map((i) => i.bound), [undefined, false]);
  assert.equal(boundOf({ ok: true, bool: true }), true);
  assert.equal(boundOf({ ok: true, bool: false }), false);
  assert.equal(boundOf({ ok: true, int: 1 }), true);
  assert.equal(boundOf({ ok: true, int: 0 }), false);
  assert.equal(boundOf({ ok: false, int: 1 }), undefined);
  assert.equal(boundOf({ ok: true }), undefined);
});

test("inventario: bBinding ausente em todos nao conta como falha de leitura", async () => {
  const src = "A B Items";
  const t = listTable(src, 8);
  for (let i = 0; i < 8; i++) delete t[slot(src, i, "bBinding")];
  const r = await readItems(fakeEngine(t).q, src, new Map());
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 8);
});

test("inventario: so o Localize pendurado aborta (o itemID lido nao zera a contagem)", async () => {
  const src = "A B Items";
  const t = listTable(src, 40);
  const q: Query = async (_tag, body) => (body.includes("Localize") ? HUNG : (t[body] ?? REFUSED));
  const r = await readItems(q, src, new Map());
  assert.equal(r.ok, false);
  assert.equal(r.hung, true);
  assert.match(r.erro ?? "", /interrompida/);
  assert.equal(r.items.length, MAX_FAIL_STREAK); // 1 falha de nome por espaco, abortou no terceiro
});

test("inventario: so o bBinding pendurado aborta", async () => {
  const src = "A B Items";
  const t = listTable(src, 40);
  const q: Query = async (_tag, body) => (body.endsWith("bBinding") ? HUNG : (t[body] ?? REFUSED));
  const r = await readItems(q, src, new Map());
  assert.equal(r.ok, false);
  assert.equal(r.items.length, MAX_FAIL_STREAK);
});

test("inventario: so o itemCount sem resposta nenhuma (sem erro) aborta, mas recusa do engine nao", async () => {
  const src = "A B Items";
  const t = listTable(src, 40);
  const silent: Query = async (_tag, body) => (body.endsWith("itemCount") ? { ok: false } : (t[body] ?? REFUSED));
  const a = await readItems(silent, src, new Map());
  assert.equal(a.ok, false);
  assert.equal(a.items.length, MAX_FAIL_STREAK);
  // O engine respondendo "campo nao achado" em todo espaco e resposta: le a lista toda, com quantidade "?".
  const refused: Query = async (_tag, body) => (body.endsWith("itemCount") ? REFUSED : (t[body] ?? REFUSED));
  const b = await readItems(refused, src, new Map());
  assert.equal(b.ok, true);
  assert.equal(b.items.length, 40);
  assert.ok(b.items.every((i) => i.count === undefined));
});

test("inventario: pendurado isolado num espaco nao aborta; um espaco inteiro sem falha zera a contagem", async () => {
  const src = "A B Items";
  const t = listTable(src, 30);
  let hangs = 0;
  // Pendura o bBinding dos espacos 3, 7, 11 e 15 (um a cada 4): nunca 3 acumulados.
  const q: Query = async (_tag, body) => {
    const m = /get_Item:(\d+) bBinding/.exec(body);
    if (m && Number(m[1]) % 4 === 3) {
      hangs++;
      return HUNG;
    }
    return t[body] ?? REFUSED;
  };
  const r = await readItems(q, src, new Map());
  assert.equal(r.ok, true);
  assert.ok(hangs >= 4);
  assert.equal(r.items.length, 30);
});

test("inventario: nome ausente vira #id e nao vai pro cache; nome lido vai e nao e pedido de novo", async () => {
  const { q, calls } = fakeEngine({ [nameBody(5)]: { ok: true, str: "Silk" } });
  const names = new Map<number, string>();
  assert.equal(await itemName(q, 5, names), "Silk");
  assert.equal(await itemName(q, 5, names), "Silk");
  assert.equal(calls.length, 1);
  assert.equal(await itemName(q, 6, names), "#6");
  assert.equal(names.has(6), false);
});

test("inventario: count absurdo e cortado no teto e avisa", async () => {
  const src = "A B Items";
  const { q, calls } = fakeEngine({ [countBody(src)]: { ok: true, int: 5000 } });
  const r = await readItems(q, src, new Map(), 4);
  assert.equal(r.ok, false); // count lixo e nenhum itemID legivel: para, nao varre 5000
  assert.equal(r.total, 5000);
  assert.ok(calls.filter((c) => c.endsWith("itemID")).length <= 2 * READ_CONCURRENCY); // um lote de itemID, lido 2 vezes, e para
  const t = listTable(src, 6);
  t[countBody(src)] = { ok: true, int: 5000 };
  const cut = await readItems(fakeEngine(t).q, src, new Map(), 4);
  assert.equal(cut.items.length, 4);
  assert.match(inventorySummary({ kind: "bag", ...cut }), /lista cortada em \d+ de 5000/);
});

test("inventario: filtro por nome (sem caixa) ou id exato; vazio devolve tudo", () => {
  const items: InventoryItem[] = [
    { slot: 0, id: 100, count: 1, name: "HP Potion", bound: false },
    { slot: 1, id: 200, count: 5, name: "Wolf Claw", bound: true },
  ];
  assert.equal(filterItems(items, "").length, 2);
  assert.deepEqual(filterItems(items, " potion ").map((i) => i.id), [100]);
  assert.deepEqual(filterItems(items, "200").map((i) => i.id), [200]);
  assert.equal(filterItems(items, "xyz").length, 0);
});

test("inventario: resumo mostra itens, unidades e espacos livres (sem repetir o numero de itens)", () => {
  const items: InventoryItem[] = [
    { slot: 0, id: 1, count: 1500, name: "a", bound: false },
    { slot: 1, id: 2, count: 2, name: "b", bound: false },
  ];
  const s = inventorySummary({ ok: true, kind: "bag", items, empty: 10, total: 12 });
  assert.equal(s, "2 item(ns), 1.502 unidade(s), 10 espaco(s) livre(s)");
  assert.doesNotMatch(s, /em 2 espaco/);
  assert.equal(inventorySummary({ ok: true, kind: "warehouse", items }), "2 item(ns), 1.502 unidade(s)");
});

test("inventario: so aceita os dois tipos conhecidos vindos do renderer", () => {
  assert.equal(isInventoryKind("bag"), true);
  assert.equal(isInventoryKind("warehouse"), true);
  assert.equal(isInventoryKind("equip"), false);
  assert.equal(isInventoryKind(undefined), false);
});

// ---- InventoryService (o estado por conta que o main/inventory.ts so liga ao engine) ----

function serviceWith(table: Record<string, Record<string, unknown>>, delayMs = 0) {
  const calls: string[] = [];
  const service = new InventoryService(async (port, tag, body) => {
    calls.push(`${port} ${tag} ${body}`);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return table[body] ?? REFUSED;
  });
  return { service, calls };
}

test("servico: kind invalido recusa sem falar com o engine", async () => {
  const { service, calls } = serviceWith(bagTable());
  for (const bad of ["equip", undefined, 1, { kind: "bag" }]) {
    const r = await service.read(27105, bad);
    assert.equal(r.ok, false);
    assert.match(r.erro ?? "", /invalido/);
  }
  assert.equal(calls.length, 0);
});

test("servico: leituras simultaneas da mesma conta e tipo viram uma so; depois libera", async () => {
  const { service, calls } = serviceWith(bagTable(), 1);
  const [a, b] = await Promise.all([service.read(27105, "bag"), service.read(27105, "bag")]);
  assert.strictEqual(a, b);
  assert.equal(calls.filter((c) => c.endsWith(" get_Count")).length, 1);
  await service.read(27105, "bag"); // terminou: uma nova leitura roda de verdade
  assert.equal(calls.filter((c) => c.endsWith(" get_Count")).length, 2);
});

test("servico: contas e tipos diferentes nao se misturam", async () => {
  const { service, calls } = serviceWith(bagTable(), 1);
  await Promise.all([service.read(27105, "bag"), service.read(27106, "bag"), service.read(27105, "warehouse")]);
  assert.equal(calls.filter((c) => c.startsWith("27105") && c.includes(BAG_ITEMS) && c.endsWith(" get_Count")).length, 1);
  assert.equal(calls.filter((c) => c.startsWith("27106") && c.includes(BAG_ITEMS) && c.endsWith(" get_Count")).length, 1);
});

test("servico: cache de nomes e por porta (outra conta pode estar em outro idioma)", async () => {
  const table = listTable(BAG_ITEMS, 1);
  const names: Record<number, string> = { 27105: "Potion", 27106: "Pocao" };
  const service = new InventoryService(async (port, _tag, body) =>
    body === nameBody(1000) ? { ok: true, str: names[port] } : (table[body] ?? REFUSED),
  );
  assert.equal((await service.read(27105, "bag")).items[0].name, "Potion");
  assert.equal((await service.read(27106, "bag")).items[0].name, "Pocao");
  names[27105] = "mudou";
  names[27106] = "mudou";
  assert.equal((await service.read(27105, "bag")).items[0].name, "Potion"); // cache da propria porta
  assert.equal((await service.read(27106, "bag")).items[0].name, "Pocao");
});

test("servico: send que rejeita vira leitura falha e libera o busy pra proxima", async () => {
  let broken = true;
  const table = listTable(BAG_ITEMS, 1);
  const service = new InventoryService(async (_port, _tag, body) => {
    if (broken) throw new Error("socket caiu");
    return table[body] ?? REFUSED;
  });
  const bad = await service.read(27105, "bag");
  assert.equal(bad.ok, false);
  const badWarehouse = await service.read(27105, "warehouse");
  assert.equal(badWarehouse.ok, false);
  broken = false;
  const good = await service.read(27105, "bag"); // nao ficou preso na leitura anterior
  assert.equal(good.ok, true);
  assert.equal(good.items.length, 1);
});

test("servico: a mochila falha no meio e a promise resolve (o botao do painel nao fica preso)", async () => {
  const t = listTable(BAG_ITEMS, 40);
  let n = 0;
  const service = new InventoryService(async (_p, _t, body) => (body.endsWith("get_Count") || n++ < 8 ? (t[body] ?? { ok: false }) : { ok: false }));
  const r = await service.read(27105, "bag");
  assert.equal(r.ok, false);
  assert.match(r.erro ?? "", /interrompida/);
  const next = await service.read(27105, "bag"); // busy liberado: aceita nova leitura
  assert.equal(typeof next.ok, "boolean");
});

// ---- Armazem (cofre) e formato real do engine, vistos ao vivo em 2026-12-14 ----

// Todo GETP inteiro do engine devolve int e bool (bool = int != 0), ate a quantidade 25.
const live = (n: number) => ({ ok: true, int: n, bool: n !== 0 });

function vaultTable(n: number): Record<string, Record<string, unknown>> {
  const t: Record<string, Record<string, unknown>> = { [countBody(WAREHOUSE_ITEMS)]: live(n) };
  for (let i = 0; i < n; i++) {
    t[slot(WAREHOUSE_ITEMS, i, "itemID")] = live(140044 + i);
    t[slot(WAREHOUSE_ITEMS, i, "itemCount")] = live(1 + i);
    t[slot(WAREHOUSE_ITEMS, i, "bBinding")] = live(i % 2 ? 0 : 1);
    t[nameBody(140044 + i)] = { ok: true, str: `Vault ${i}` };
  }
  return t;
}

test("armazem: le o XVaultItemDocument m_vaultBag com o formato real (int e bool juntos)", async () => {
  assert.equal(WAREHOUSE_ITEMS, "XVaultItemDocument m_vaultBag Items");
  const { q, calls } = fakeEngine(vaultTable(3));
  const r = await readInventory(q, "warehouse", new Map());
  assert.equal(r.ok, true);
  assert.equal(r.source, WAREHOUSE_ITEMS);
  assert.deepEqual(r.items.map((i) => [i.id, i.count, i.bound, i.name]), [
    [140044, 1, true, "Vault 0"],
    [140045, 2, false, "Vault 1"],
    [140046, 3, true, "Vault 2"],
  ]);
  assert.ok(calls.every((c) => !c.includes("XBagDocument"))); // armazem nao mexe no caminho nem nos livres da mochila
  assert.equal(r.empty, undefined);
  assert.equal(inventorySummary(r), "3 item(ns), 6 unidade(s)");
});

test("armazem: cofre vazio e leitura valida com 0 itens (nao e erro nem 'nao mapeado')", async () => {
  const r = await readInventory(fakeEngine(vaultTable(0)).q, "warehouse", new Map());
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, []);
  assert.match(inventorySummary(r), /^0 item\(ns\), 0 unidade\(s\), se o jogo acabou de abrir, pode ainda nao ter carregado$/);
});

test("armazem: engine fora do ar ou cofre ainda nao carregado devolve erro claro", async () => {
  const down = await readInventory(async () => HUNG, "warehouse", new Map());
  assert.equal(down.ok, false);
  assert.match(down.erro ?? "", /nao respondeu/);
  const notThere = await readInventory(fakeEngine({}).q, "warehouse", new Map());
  assert.equal(notThere.ok, false);
  assert.match(notThere.erro ?? "", /nao devolveu a lista/);
});

test("armazem: engine que some no meio da leitura aborta com 'leitura interrompida'", async () => {
  const t = vaultTable(40);
  const q: Query = async (_tag, body) => (body.includes("get_Item") ? HUNG : (t[body] ?? REFUSED));
  const r = await readInventory(q, "warehouse", new Map());
  assert.equal(r.ok, false);
  assert.match(r.erro ?? "", /leitura interrompida/);
});

test("bBinding: formato real do engine (int e bool juntos) vira preso ou nao preso", () => {
  assert.equal(boundOf(live(1)), true);
  assert.equal(boundOf(live(0)), false);
  assert.equal(boundOf({ ok: true, int: 1 }), true); // so int tambem serve
});

test("leitura em paralelo: nunca passa de READ_CONCURRENCY em voo, usa mais de uma e mantem a ordem dos espacos", async () => {
  const src = "A B Items";
  const t = listTable(src, 40);
  let inflight = 0;
  let peak = 0;
  const q: Query = async (_tag, body) => {
    inflight++;
    peak = Math.max(peak, inflight);
    await new Promise((r) => setTimeout(r, body.endsWith("itemID") && /get_Item:(?:1|5|9):?/.test(body) ? 6 : 1)); // espacos terminam fora de ordem
    inflight--;
    return t[body] ?? REFUSED;
  };
  const r = await readItems(q, src, new Map());
  assert.equal(r.ok, true);
  assert.ok(peak > 1 && peak <= READ_CONCURRENCY, `pico em voo: ${peak}`);
  assert.deepEqual(r.items.map((i) => i.slot), Array.from({ length: 40 }, (_, i) => i));
});

test("leitura em paralelo: engine pendurado aborta depois de poucas leituras, nao varre a lista toda", async () => {
  const src = "A B Items";
  const calls: string[] = [];
  const q: Query = async (_tag, body) => {
    calls.push(body);
    return body.endsWith("get_Count") ? live(300) : HUNG;
  };
  const r = await readItems(q, src, new Map());
  assert.equal(r.ok, false);
  assert.equal(r.hung, true);
  assert.ok(calls.length <= 1 + 2 * READ_CONCURRENCY, `leituras: ${calls.length}`); // get_Count + um lote de itemID lido 2 vezes
});

// ---- InventoryService: armazem e nomes ----

test("servico: armazem le o cofre por porta e nao sonda nada alem dele", async () => {
  const { service, calls } = serviceWith(vaultTable(2));
  const r = await service.read(27105, "warehouse");
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 2);
  assert.ok(calls.every((c) => !c.includes("get_Count") || c.includes("XVaultItemDocument")));
});

test("servico: forget(porta) descarta os nomes so daquela porta", async () => {
  const table = listTable(BAG_ITEMS, 1);
  const { service } = serviceWith(table);
  await service.read(27105, "bag");
  await service.read(27106, "bag");
  table[nameBody(1000)] = { ok: true, str: "Item 0 (EU)" }; // trocou o jogo: o idioma mudou
  service.forget(27105);
  assert.equal((await service.read(27105, "bag")).items[0].name, "Item 0 (EU)");
  assert.equal((await service.read(27106, "bag")).items[0].name, "Item 0"); // a outra conta manteve o cache
  assert.equal((await service.read(27105, "bag")).items[0].name, "Item 0 (EU)"); // sem forget: cache preservado
});

// ---- Lotes: soluco do engine, repeticao do lote e falhas atravessando lotes ----

// Tabela de 16 itens (lotes de 4) com uma funcao que decide, por leitura, se o engine "soluca".
function hiccupEngine(n: number, hiccup: (body: string, attempt: number) => boolean) {
  const t = listTable("A B Items", n);
  const attempts = new Map<string, number>();
  const q: Query = async (_tag, body) => {
    const a = (attempts.get(body) ?? 0) + 1;
    attempts.set(body, a);
    return hiccup(body, a) ? HUNG : (t[body] ?? REFUSED);
  };
  return q;
}
const slotOf = (body: string) => Number(/get_Item:(\d+)/.exec(body)?.[1] ?? -1);

test("lote: soluco de 4 timeouts juntos que se recupera na repeticao le tudo, sem espaco nao lido", async () => {
  // Os 4 itemID do segundo lote (espacos 4 a 7) estouram na primeira tentativa.
  const q = hiccupEngine(16, (body, attempt) => body.endsWith("itemID") && slotOf(body) >= 4 && slotOf(body) <= 7 && attempt === 1);
  const r = await readItems(q, "A B Items", new Map());
  assert.equal(r.ok, true);
  assert.equal(r.unread, 0); // a tentativa que falhou nao conta
  assert.deepEqual(r.items.map((i) => i.slot), Array.from({ length: 16 }, (_, i) => i));
});

test("lote: que falha duas vezes aborta e fica so com os lotes anteriores", async () => {
  const q = hiccupEngine(16, (body) => body.endsWith("itemID") && slotOf(body) >= 4 && slotOf(body) <= 7);
  const r = await readItems(q, "A B Items", new Map());
  assert.equal(r.ok, false);
  assert.equal(r.hung, true);
  assert.match(r.erro ?? "", /leitura interrompida/);
  assert.deepEqual(r.items.map((i) => i.slot), [0, 1, 2, 3]);
  assert.match(inventorySummary({ kind: "bag", ...r }), /Lista PARCIAL: 4 item\(ns\)/);
});

test("lote: 1 timeout isolado segue, sem repetir o lote nem abortar", async () => {
  const reads: string[] = [];
  const q0 = hiccupEngine(16, (body) => body.endsWith("itemID") && slotOf(body) === 5);
  const q: Query = async (tag, body) => (reads.push(body), q0(tag, body));
  const r = await readItems(q, "A B Items", new Map());
  assert.equal(r.ok, true);
  assert.equal(r.unread, 1);
  assert.equal(r.items.length, 15);
  assert.equal(reads.filter((b) => b.endsWith("itemID") && slotOf(b) === 5).length, 1); // lido uma vez so
});

test("lote: falhas de itemID no fim de um lote e no comeco do seguinte acumulam e abortam", async () => {
  // Espaco 3 (fim do lote 0) e espacos 4 e 5 (comeco do lote 1): 3 seguidos, nenhum lote tem 3 sozinho.
  const q = hiccupEngine(16, (body) => body.endsWith("itemID") && [3, 4, 5].includes(slotOf(body)));
  const r = await readItems(q, "A B Items", new Map());
  assert.equal(r.ok, false);
  assert.match(r.erro ?? "", /espaco 6 de 16/);
  assert.deepEqual(r.items.map((i) => i.slot), [0, 1, 2]);
});

test("lote: itemID lido no meio zera a sequencia (3 falhas nao seguidas atravessando lotes nao abortam)", async () => {
  const q = hiccupEngine(16, (body) => body.endsWith("itemID") && [3, 5, 7].includes(slotOf(body)));
  const r = await readItems(q, "A B Items", new Map());
  assert.equal(r.ok, true);
  assert.equal(r.unread, 3);
});

test("lote: leitura sequencial (concurrency 1) e em lotes de 4 devolvem a mesma lista", async () => {
  const t = listTable("A B Items", 13);
  const a = await readItems(fakeEngine(t).q, "A B Items", new Map(), 500, 1);
  const b = await readItems(fakeEngine(t).q, "A B Items", new Map(), 500, 4);
  assert.deepEqual(a, b);
});

test("resumo: leitura interrompida sem nenhum item nao fala em lista parcial", () => {
  assert.equal(inventorySummary({ ok: false, kind: "bag", items: [], erro: "o engine nao respondeu" }), "o engine nao respondeu");
});

test("armazem: 0 itens com espaco nao lido nao diz 'pode nao ter carregado' (a leitura falhou, nao veio vazia)", () => {
  const s = inventorySummary({ ok: true, kind: "warehouse", items: [], unread: 2, total: 2 });
  assert.doesNotMatch(s, /acabou de abrir/);
  assert.match(s, /2 espaco\(s\) nao lido\(s\)/);
});

test("mochila vazia nao ganha a nota do cofre", () => {
  assert.doesNotMatch(inventorySummary({ ok: true, kind: "bag", items: [], empty: 293 }), /acabou de abrir/);
});
