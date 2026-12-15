// Gold e drops por hora (ver controller/loot): uma leitura por chamada, so leitura. O
// estado (base, totais) fica no renderer, que ja guarda as Estatisticas da conta; aqui
// so se liga o engine da conta, os itens de pocao (que nao contam como drop) e o gold
// que as vendas do proprio bot somaram.

import { type LootRead, readLoot, saleWindow } from "../controller/loot";
import { OPT, readOptions, SUPPLY_SLOTS } from "../controller/train";
import { sendCommand } from "./engine";
import { nameInventoryItems } from "./inventory";
import { sellingNow, soldGold } from "./sell";

export interface LootReply extends LootRead {
  sold: number;
  selling: boolean;
  potions: number[];
}

export async function readLootFor(port: number, withBag: boolean, knownIds: unknown): Promise<LootReply> {
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", port, tag, body);
  const known = Array.isArray(knownIds) ? knownIds.filter((n): n is number => Number.isInteger(n) && n > 0).slice(0, 600) : [];
  const before = { sold: soldGold(port), selling: sellingNow(port) };
  const r = await readLoot(q, withBag, known);
  let potions: number[] = [];
  if (withBag) {
    const slots = await readOptions(q, [...SUPPLY_SLOTS.hp, ...SUPPLY_SLOTS.mp, OPT.StripHarmfulEffectItem]);
    potions = Object.values(slots).filter((v): v is number => typeof v === "number" && v > 0);
  }
  const sale = saleWindow(before, { sold: soldGold(port), selling: sellingNow(port) });
  return { ...r, ...sale, potions };
}

// Nome traduzido de cada id (o cache do painel da mochila, por conta).
export function lootNames(port: number, ids: unknown): Promise<Record<number, string>> {
  const list = Array.isArray(ids) ? ids.filter((n): n is number => Number.isInteger(n) && n > 0).slice(0, 50) : [];
  return nameInventoryItems(port, list);
}
