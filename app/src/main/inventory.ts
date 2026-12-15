// Mochila e armazem no painel (ver controller/inventory): so leitura por GETP. O
// estado por conta (cache de nomes e leitura em andamento) mora no InventoryService,
// que e testado no controller; aqui so liga ele ao engine da conta.
// Sem try/catch: q rejeitada ja vira leitura falha no controller (o requestOnce
// resolve {ok:false}), e o que escapar rejeita o IPC, que o painel trata.

import { InventoryService, type InventoryResult } from "../controller/inventory";
import { sendCommand } from "./engine";

const service = new InventoryService((port, tag, body) => sendCommand("127.0.0.1", port, tag, body));

export function readInventoryFor(port: number, kind: unknown): Promise<InventoryResult> {
  return service.read(port, kind);
}

export function nameInventoryItems(port: number, ids: number[]): Promise<Record<number, string>> {
  return service.namesOf(port, ids);
}

// A troca de jogo (Global/Europa) na mesma porta invalida o cache de nomes (idioma).
export function forgetInventory(port: number): void {
  service.forget(port);
}
