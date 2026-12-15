// Mochila e armazem no painel (so leitura): lista de itens com nome, quantidade e
// se esta preso (bBinding). Nada de mover, usar ou vender. Caminhos confirmados ao
// vivo em 2026-12-14 (engine/DISCOVERY.md, "Lista da mochila e do armazem"):
//   mochila:  XBagDocument ItemBag Items (List<XItem>: itemID, itemCount, bBinding)
//             XBagDocument GetEmptySlotCount (-97 logo depois de reconectar)
//   armazem:  XVaultItemDocument m_vaultBag Items (o mesmo XBag da mochila)
//   nome:     Localization Localize:"ItemList_ItemName_<id>"
// Logica pura: as leituras entram por q. Testada em __tests__/inventory.test.ts.

import { PerAccount } from "./accounts";
import { isTransportError } from "./sessions";

export type InventoryKind = "bag" | "warehouse";

export type Query = (tag: string, body: string) => Promise<Record<string, unknown>>;

export interface InventoryItem {
  slot: number;
  id: number;
  // undefined = o engine nao devolveu a quantidade (ou devolveu 0): nao se inventa 1.
  count?: number;
  name: string;
  // undefined = o engine nao devolveu bBinding: "preso desconhecido", diferente de "nao preso".
  bound?: boolean;
}

export interface InventoryResult {
  ok: boolean;
  kind: InventoryKind;
  items: InventoryItem[];
  // Caminho do engine de onde a lista veio (pra conferir ao vivo).
  source?: string;
  // Espacos livres (so da mochila); undefined = leitura ilegivel.
  empty?: number;
  // Quantos espacos o engine disse ter (get_Count), mesmo se a leitura cortou ou parou.
  total?: number;
  truncated?: boolean;
  // Espacos cujo itemID nao veio (falha de leitura) e espacos lidos sem item (itemID <= 0).
  unread?: number;
  blank?: number;
  erro?: string;
}

export const BAG_ITEMS = "XBagDocument ItemBag Items";
export const BAG_EMPTY_BODY = "XBagDocument GetEmptySlotCount";

// Cofre do jogo (o armazem). Achado ao vivo em 2026-12-14 pelo dicionario de documentos
// (XDocuments._componentsDict): nao ha classe "Ware*" de documento, e sim o XVaultItemDocument.
export const WAREHOUSE_ITEMS = "XVaultItemDocument m_vaultBag Items";

// Teto de espacos lidos: a mochila observada tinha 293 (268 itens + 25 livres) e pode ser
// expandida; passou disso a lista vem cortada (truncated) e o resumo avisa.
export const MAX_ITEMS = 500;
// Leituras de espacos em paralelo (cada uma e uma conexao curta ao engine, como as do
// resto do app). Sequencial, 268 itens levaram 37 s ao vivo.
export const READ_CONCURRENCY = 4;
// Cada leitura pendurada custa ate 4 s (timeout do requestOnce). Falhas seguidas de
// itemID e falhas de itemCount, nome ou bBinding acumuladas por espaco (so zeradas
// por um espaco inteiro sem falha) param a leitura em ~12 s em vez de prender o
// botao por minutos; 10 espacos sem itemID tambem. Com leituras em paralelo, ate
// READ_CONCURRENCY - 1 espacos alem do que decidiu o aborto ja foram lidos (descartados).
export const MAX_FAIL_STREAK = 3;
export const MAX_UNREAD = 10;

export const countBody = (source: string) => `${source} get_Count`;
export const itemFieldBody = (source: string, index: number, field: string) =>
  `${source} get_Item:${Math.floor(index)} ${field}`;
export const nameBody = (id: number) => `Localization Localize:"ItemList_ItemName_${Math.floor(id)}"`;

// GETP que nunca rejeita: q rejeitada vira leitura falha, como o resolve {ok:false} do engine.
export async function read(q: Query, body: string): Promise<Record<string, unknown>> {
  try {
    return await q("GETP", body);
  } catch (e) {
    return { ok: false, erro: `Error: ${e instanceof Error ? e.message : String(e)}` };
  }
}

// O engine nao respondeu (timeout, conexao fechada, q rejeitada) ou respondeu falha sem
// dizer o motivo. O engine vivo sempre manda "erro" quando recusa (campo ou classe que
// nao existe), e isso e resposta, nao pendurado: ver isTransportError.
export function hung(r: Record<string, unknown>): boolean {
  return r.ok !== true && (typeof r.erro !== "string" || isTransportError(r.erro));
}

const intOf = (r: Record<string, unknown>): number | undefined =>
  r.ok === true && typeof r.int === "number" && Number.isFinite(r.int) ? r.int : undefined;

// bBinding pode vir como bool ou como int; sem leitura devolve undefined (desconhecido).
export function boundOf(r: Record<string, unknown>): boolean | undefined {
  if (r.ok !== true) return undefined;
  if (typeof r.bool === "boolean") return r.bool;
  return typeof r.int === "number" ? r.int !== 0 : undefined;
}

// Leitura valida de espacos livres: negativo (-97 depois de reconectar) nao conta.
export function validEmpty(n: number | undefined): number | undefined {
  return n !== undefined && n >= 0 ? n : undefined;
}

// Nome traduzido do item, com cache por id (nao muda); sem leitura vira "#<id>".
// hung: a leitura do nome pendurou (nao a do cache, nem um nome que o engine recusou).
async function lookupName(q: Query, id: number, cache: Map<number, string>): Promise<{ name: string; hung: boolean }> {
  const hit = cache.get(id);
  if (hit !== undefined) return { name: hit, hung: false };
  const r = await read(q, nameBody(id));
  const text = r.ok === true && typeof r.str === "string" ? r.str.trim() : "";
  if (!text) return { name: `#${id}`, hung: hung(r) }; // nao guarda: pode ser so um engine ainda subindo
  cache.set(id, text);
  return { name: text, hung: false };
}

export async function itemName(q: Query, id: number, cache: Map<number, string>): Promise<string> {
  return (await lookupName(q, id, cache)).name;
}

export interface ItemsRead {
  ok: boolean;
  items: InventoryItem[];
  total?: number;
  truncated?: boolean;
  unread: number;
  blank: number;
  // A leitura parou porque o engine pendurou (nao porque o caminho nao existe).
  hung?: boolean;
  erro?: string;
}

interface SlotRead {
  id?: number; // undefined = itemID sem leitura
  count?: number;
  bound?: boolean;
  name: string;
  failed: number; // leituras de itemCount, nome e bBinding penduradas neste espaco
}

// Le um espaco: itemID primeiro; sem item (id <= 0) ou sem leitura nao pede o resto.
async function readSlot(q: Query, source: string, i: number, names: Map<number, string>): Promise<SlotRead> {
  const id = intOf(await read(q, itemFieldBody(source, i, "itemID")));
  if (id === undefined || id <= 0) return { id, name: "", failed: 0 };
  const rCount = await read(q, itemFieldBody(source, i, "itemCount"));
  const rBound = await read(q, itemFieldBody(source, i, "bBinding"));
  const c = intOf(rCount);
  const nm = await lookupName(q, id, names);
  return {
    id,
    count: c !== undefined && c > 0 ? c : undefined,
    bound: boundOf(rBound),
    name: nm.name,
    failed: (hung(rCount) ? 1 : 0) + (hung(rBound) ? 1 : 0) + (nm.hung ? 1 : 0),
  };
}

interface Fold {
  unread: number;
  blank: number;
  idStreak: number; // itemID sem leitura, seguidos (zera com um itemID lido; atravessa os lotes)
  fieldFails: number; // itemCount, nome e bBinding pendurados, acumulados (zera so num espaco sem falha)
}

// Aplica um lote lido, em ordem, ao estado. Puro: devolve o estado novo e os itens do lote,
// e abortAt/hung quando as falhas passaram do limite (os itens ate ali ficam).
function foldChunk(f: Fold, idx: number[], chunk: SlotRead[]): { f: Fold; items: InventoryItem[]; abortAt?: number; hung?: boolean } {
  let { unread, blank, idStreak, fieldFails } = f;
  const items: InventoryItem[] = [];
  const out = (abortAt?: number, isHung?: boolean) => ({ f: { unread, blank, idStreak, fieldFails }, items, abortAt, hung: isHung });
  for (let k = 0; k < chunk.length; k++) {
    const i = idx[k];
    const sl = chunk[k];
    if (sl.id === undefined) {
      unread++;
      idStreak++;
      if (idStreak >= MAX_FAIL_STREAK || unread > MAX_UNREAD) return out(i, idStreak >= MAX_FAIL_STREAK);
      continue;
    }
    idStreak = 0;
    if (sl.id <= 0) {
      blank++;
      continue;
    }
    items.push({ slot: i, id: sl.id, count: sl.count, name: sl.name, bound: sl.bound });
    fieldFails = sl.failed ? fieldFails + sl.failed : 0;
    if (fieldFails >= MAX_FAIL_STREAK) return out(i, true);
  }
  return out();
}

// Le a lista de um caminho (mochila ou armazem), `concurrency` espacos por vez e
// aplicando o resultado em ordem. Falha isolada de leitura segue e conta em `unread`.
// Um lote que levaria ao aborto (soluco do engine: os espacos em voo falham juntos) e
// lido UMA vez de novo antes de desistir; so aborta se a repeticao tambem passar do limite.
export async function readItems(
  q: Query,
  source: string,
  names: Map<number, string>,
  max = MAX_ITEMS,
  concurrency = READ_CONCURRENCY,
): Promise<ItemsRead> {
  const rc = await read(q, countBody(source));
  const total = intOf(rc);
  if (total === undefined || total < 0)
    return {
      ok: false,
      items: [],
      unread: 0,
      blank: 0,
      hung: hung(rc),
      erro: hung(rc) ? "o engine nao respondeu (travado ou fora do ar)" : "o engine nao devolveu a lista (jogo fora do mundo ou caminho que nao existe)",
    };
  const n = Math.min(total, max);
  const items: InventoryItem[] = [];
  let f: Fold = { unread: 0, blank: 0, idStreak: 0, fieldFails: 0 };
  for (let start = 0; start < n; start += concurrency) {
    const idx = Array.from({ length: Math.min(concurrency, n - start) }, (_, k) => start + k);
    const readChunk = () => Promise.all(idx.map((i) => readSlot(q, source, i, names)));
    let res = foldChunk(f, idx, await readChunk());
    if (res.abortAt !== undefined) res = foldChunk(f, idx, await readChunk()); // a unica repeticao do lote
    f = res.f;
    items.push(...res.items);
    if (res.abortAt !== undefined)
      return {
        ok: false,
        items,
        total,
        unread: f.unread,
        blank: f.blank,
        hung: res.hung,
        erro: `leitura interrompida: o engine parou de responder no espaco ${res.abortAt + 1} de ${total} (${items.length} item(ns) lido(s))`,
      };
  }
  return { ok: true, items, total, truncated: total > n, unread: f.unread, blank: f.blank };
}

export async function readInventory(q: Query, kind: InventoryKind, names: Map<number, string>): Promise<InventoryResult> {
  const source = kind === "bag" ? BAG_ITEMS : WAREHOUSE_ITEMS;
  const r = await readItems(q, source, names);
  if (kind === "warehouse") return { ...r, kind, source };
  const empty = validEmpty(intOf(await read(q, BAG_EMPTY_BODY)));
  return { ...r, kind, source, empty };
}

// Filtro do painel: texto livre no nome ou o id exato; vazio devolve tudo.
export function filterItems(items: InventoryItem[], text: string): InventoryItem[] {
  const t = text.trim().toLowerCase();
  if (!t) return items;
  return items.filter((it) => it.name.toLowerCase().includes(t) || String(it.id) === t);
}

// Resumo de uma linha: itens, unidades e espacos livres, mais os avisos de leitura
// incompleta (nada de numero fabricado: o que nao veio e dito).
export function inventorySummary(r: InventoryResult): string {
  if (!r.ok) return (r.erro ?? "sem leitura") + (r.items.length ? `. Lista PARCIAL: ${r.items.length} item(ns) lidos antes de parar` : "");
  const known = r.items.filter((it) => it.count !== undefined);
  const noCount = r.items.length - known.length;
  const units = known.reduce((s, it) => s + (it.count as number), 0);
  const parts = [`${r.items.length} item(ns)`, `${units.toLocaleString("pt-BR")} unidade(s)${noCount ? " (so as lidas)" : ""}`];
  if (r.kind === "bag") parts.push(r.empty !== undefined ? `${r.empty} espaco(s) livre(s)` : "espacos livres sem leitura");
  if (noCount) parts.push(`${noCount} item(ns) com quantidade ilegivel`);
  if (r.unread) parts.push(`${r.unread} espaco(s) nao lido(s)`);
  if (r.truncated) parts.push(`lista cortada em ${MAX_ITEMS} de ${r.total}`);
  // Cofre recem-logado: o documento existe mas pode nao ter sido preenchido pelo servidor ainda;
  // nenhum campo lido distingue isso de um cofre vazio (nao foi possivel testar com um login novo).
  if (r.kind === "warehouse" && r.items.length === 0 && !r.unread) parts.push("se o jogo acabou de abrir, pode ainda nao ter carregado");
  return parts.join(", ");
}

export function isInventoryKind(v: unknown): v is InventoryKind {
  return v === "bag" || v === "warehouse";
}

export type Send = (port: number, tag: string, body: string) => Promise<Record<string, unknown>>;

// Estado por conta (porta do engine): cache de nomes e a leitura em andamento. Uma leitura
// por conta e por tipo; quem pedir de novo no meio recebe a mesma.
export class InventoryService {
  private names = new PerAccount(() => new Map<number, string>());
  private busy = new Map<string, Promise<InventoryResult>>();

  constructor(private send: Send) {}

  read(port: number, kind: unknown): Promise<InventoryResult> {
    if (!isInventoryKind(kind)) return Promise.resolve({ ok: false, kind: "bag", items: [], erro: "tipo de inventario invalido" });
    const key = `${port}:${kind}`;
    const running = this.busy.get(key);
    if (running) return running;
    const job = readInventory((tag, body) => this.send(port, tag, body), kind, this.names.get(port)).finally(() => this.busy.delete(key));
    this.busy.set(key, job);
    return job;
  }

  // Nomes traduzidos de uma lista de ids (cache da conta, o mesmo da lista da mochila).
  async namesOf(port: number, ids: number[]): Promise<Record<number, string>> {
    const cache = this.names.get(port);
    const out: Record<number, string> = {};
    for (const id of ids) out[id] = await itemName((tag, body) => this.send(port, tag, body), id, cache);
    return out;
  }

  // Esquece os nomes da conta: a troca de jogo (Global/Europa) na mesma porta muda o
  // cliente (idioma), entao o que foi lido antes nao vale mais.
  forget(port: number): void {
    this.names.set(port, new Map());
  }
}
