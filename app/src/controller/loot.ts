// Gold e drops por hora nas Estatisticas (so leitura). Mesmo padrao do EXP/h e do
// abates/h: o painel soma desde que a sessao comecou (ou desde o "Zerar") e divide
// pelo tempo. Fonte (engine/DISCOVERY.md, "Gold e drops por hora"):
//   gold:  XBagDocument GetItemCount:1,0 (item virtual 1; o mesmo que a Guild e o Treino leem)
//   itens: XBagDocument ItemBag Items (itemID de cada espaco, so pra descobrir quais ids
//          existem) e o total de cada id por XBagDocument GetItemCount:<id>,0.
//
// Como nao contar o que nao e drop (so aparece como drop o que SUBIU de um retrato pro
// outro, sem a mochila ter se reordenado no meio da leitura):
//   - o total de cada id vem do GetItemCount (um valor so, sem depender da ordem dos
//     espacos, que a caca e a venda reordenam); a varredura dos espacos so descobre ids;
//   - queda de quantidade (venda, uso de pocao) nunca vira drop, so aumento;
//   - os itens dos espacos de pocao e de remedio do auto-play ficam de fora (a reposicao
//     do AutoBuy sobe a pocao e nao e drop);
//   - o gold que o proprio bot ganhou vendendo lixo e descontado (main/sell.ts soma);
//   - leitura incompleta ou rodada em que uma atividade (Guild, Torre, vendas por regra,
//     login...) mexeu na mochila e no gold so renova a base, sem contar nada.
// O que o app NAO enxerga: venda ou deposito feitos na mao no jogo (a venda na mao conta
// como gold ganho; item tirado do armazem conta como drop) e item equipado/desequipado.

import { read } from "./inventory";
import type { EngineQuery } from "./tower";

export const GOLD_BODY = "XBagDocument GetItemCount:1,0";
export const BAG_COUNT_BODY = "XBagDocument ItemBag Items get_Count";
export const itemIdBody = (i: number) => `XBagDocument ItemBag Items get_Item:${Math.floor(i)} itemID`;
export const itemTotalOf = (id: number) => `XBagDocument GetItemCount:${Math.floor(id)},0`;
export const LOOT_MAX_SLOTS = 500;
export const LOOT_CONCURRENCY = 4;
// Gold a cada 30 s, a mochila (varredura de ids + totais) a cada 3 min: ~270 leituras de
// itemID mais uma por id (~100), em lotes de 4 (a mochila inteira lida do painel levou 4 s).
export const LOOT_GOLD_EVERY_MS = 30 * 1000;
export const LOOT_BAG_EVERY_MS = 3 * 60 * 1000;

const intOf = (r: Record<string, unknown>): number | undefined =>
  r.ok === true && typeof r.int === "number" && Number.isFinite(r.int) ? r.int : undefined;

export interface LootRead {
  gold?: number; // undefined = sem leitura
  counts?: Record<number, number>; // id -> unidades (so se pediu a mochila e a leitura fechou)
  incomplete?: boolean; // pediu a mochila e a leitura nao fechou (nao use counts)
  erro?: string;
}

// Gold valido: numero >= 0. Engine fora do mundo ja devolveu 0/erro.
export function validGold(r: Record<string, unknown>): number | undefined {
  const g = intOf(r);
  return g !== undefined && g >= 0 ? g : undefined;
}

// Descobre os ids da mochila. null = leitura que nao fechou (nao vale como retrato).
export async function scanBagIds(q: EngineQuery, concurrency = LOOT_CONCURRENCY): Promise<Set<number> | null> {
  const total = intOf(await read(q, BAG_COUNT_BODY));
  if (total === undefined || total < 0 || total > LOOT_MAX_SLOTS) return null;
  const ids = new Set<number>();
  for (let start = 0; start < total; start += concurrency) {
    const idx = Array.from({ length: Math.min(concurrency, total - start) }, (_, k) => start + k);
    const rows = await Promise.all(idx.map(async (i) => intOf(await read(q, itemIdBody(i)))));
    for (const id of rows) {
      if (id === undefined) return null; // espaco ilegivel: o retrato nao fecha
      if (id > 0) ids.add(id);
    }
  }
  return ids;
}

// Total de cada id pelo GetItemCount. null = alguma leitura falhou.
export async function readTotals(q: EngineQuery, ids: Iterable<number>, concurrency = LOOT_CONCURRENCY): Promise<Record<number, number> | null> {
  const list = [...new Set(ids)];
  const out: Record<number, number> = {};
  for (let start = 0; start < list.length; start += concurrency) {
    const chunk = list.slice(start, start + concurrency);
    const rows = await Promise.all(chunk.map(async (id) => ({ id, n: intOf(await read(q, itemTotalOf(id))) })));
    for (const r of rows) {
      if (r.n === undefined || r.n < 0) return null;
      if (r.n > 0) out[r.id] = r.n;
    }
  }
  return out;
}

// knownIds: ids ja vistos na rodada anterior (entram na leitura mesmo se a varredura nao os
// achar, pra um item que sumiu de vista por reordenacao nao virar "caiu de novo" depois).
export async function readLoot(q: EngineQuery, withBag: boolean, knownIds: number[] = []): Promise<LootRead> {
  const gold = validGold(await read(q, GOLD_BODY));
  if (!withBag) return { gold };
  const ids = await scanBagIds(q);
  if (!ids) return { gold, incomplete: true, erro: "varredura da mochila nao fechou" };
  const counts = await readTotals(q, [...ids, ...knownIds]);
  if (!counts) return { gold, incomplete: true, erro: "total de um item nao veio" };
  return { gold, counts };
}

// Gold que as vendas do proprio bot somaram, por conta, e se uma venda esta em andamento.
// Creditado a cada venda feita (nao so no fim): uma leitura de gold no meio da venda nao
// pode ver o gold subir sem o credito ja estar la. main/sell.ts usa; o resto so le.
export class SaleLedger {
  gold = 0;
  active = false;
  private last?: number;

  // goldNow <= 0 ou ilegivel: sem base, o primeiro credito so fixa o gold lido.
  begin(goldNow: number | undefined): void {
    this.active = true;
    this.last = goldNow !== undefined && goldNow > 0 ? goldNow : undefined;
  }

  credit(g: number | undefined): void {
    if (g === undefined) return;
    if (this.last !== undefined && g > this.last) this.gold += g - this.last;
    this.last = g;
  }

  end(): void {
    this.active = false;
  }
}

export interface LootSample {
  gold?: number;
  sold: number; // gold que as vendas do proprio bot somaram desde que o app abriu
  counts?: Record<number, number>; // undefined = a mochila nao foi lida nesta rodada
  incomplete?: boolean; // a mochila foi pedida e nao fechou: a base de itens e descartada
  potions: number[]; // ids que nao contam como drop (pocao e remedio dos espacos do auto-play)
  paused: boolean; // atividade, venda do bot, login, vigia ou fora de mundo: so renova a base
}

export interface SaleView {
  sold: number;
  selling: boolean;
}

// A leitura do gold abre a chamada e a da mochila dura segundos. O ledger e a bandeira de
// venda sao lidos antes e depois: o `sold` fica o do instante do gold (antes), e qualquer
// venda que encoste na leitura (ativa antes, ativa depois ou com credito novo) pausa a
// rodada, senao o credito que o gold nao tem viraria "gold gasto".
export function saleWindow(before: SaleView, after: SaleView): SaleView {
  return { sold: before.sold, selling: before.selling || after.selling || before.sold !== after.sold };
}

export interface LootStats {
  goldGained: number;
  goldSpent: number;
  drops: Record<number, number>; // id -> unidades que subiram
  last?: { gold?: number; sold: number; counts?: Record<number, number> };
}

export const newLoot = (): LootStats => ({ goldGained: 0, goldSpent: 0, drops: {} });

// Uma rodada. Puro: devolve o estado novo.
export function lootStep(s: LootStats, x: LootSample): LootStats {
  const prev = s.last;
  // Gold lido como 0 com gold antes e leitura ruim (jogo recarregando): nao vale.
  const goldOk = x.gold !== undefined && !(x.gold === 0 && (prev?.gold ?? 0) > 0);
  const gold = goldOk ? x.gold : prev?.gold;
  // Pausa: a base de itens so vale se esta rodada leu a mochila; senao o primeiro retrato
  // depois da pausa contaria o que a atividade deu como se fosse drop.
  const counts = x.incomplete ? undefined : x.paused ? x.counts : (x.counts ?? prev?.counts);
  const last = { gold, sold: x.sold, counts };
  if (x.paused || !prev) return { ...s, last };
  let { goldGained, goldSpent } = s;
  const drops = { ...s.drops };
  if (goldOk && prev.gold !== undefined) {
    const soldNow = x.sold >= prev.sold ? x.sold - prev.sold : 0;
    const net = (x.gold as number) - prev.gold - soldNow;
    if (net > 0) goldGained += net;
    else if (net < 0) goldSpent += -net;
  }
  if (x.counts && !x.incomplete && prev.counts) {
    const skip = new Set(x.potions);
    for (const [k, n] of Object.entries(x.counts)) {
      const id = Number(k);
      const inc = n - (prev.counts[id] ?? 0);
      if (inc > 0 && !skip.has(id)) drops[id] = (drops[id] ?? 0) + inc;
    }
  }
  return { goldGained, goldSpent, drops, last };
}

export interface LootRates {
  goldPerHour: number; // saldo: ganho menos gasto
  dropUnits: number;
  dropsPerHour: number;
}

export function lootRates(s: LootStats, hours: number): LootRates {
  const units = Object.values(s.drops).reduce((a, b) => a + b, 0);
  const h = hours > 0 ? hours : 0;
  return {
    goldPerHour: h > 0 ? Math.round((s.goldGained - s.goldSpent) / h) : 0,
    dropUnits: units,
    dropsPerHour: h > 0 ? Math.round(units / h) : 0,
  };
}

export interface DropRow {
  id: number;
  name: string;
  units: number;
  perHour: number;
}

// Os `top` itens que mais subiram, com o nome (ou #id sem traducao).
export function dropRows(s: LootStats, names: Map<number, string>, hours: number, top = 10): DropRow[] {
  return Object.entries(s.drops)
    .map(([k, units]) => ({ id: Number(k), name: names.get(Number(k)) ?? `#${k}`, units, perHour: hours > 0 ? Math.round(units / hours) : 0 }))
    .sort((a, b) => b.units - a.units || a.id - b.id)
    .slice(0, top);
}
