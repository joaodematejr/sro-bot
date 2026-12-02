import assert from "node:assert";
import { test } from "node:test";

import { PerAccount, StopFlags } from "../accounts";

// Duas contas na mesma janela: parar a da porta 27105 nao para a da 27111.
test("StopFlags para so a conta pedida", () => {
  const stops = new StopFlags();
  stops.request(27105);
  assert.strictEqual(stops.has(27105), true);
  assert.strictEqual(stops.has(27111), false);
  stops.clear(27105);
  assert.strictEqual(stops.has(27105), false);
});

test("StopFlags: limpar uma conta nao limpa o pedido da outra", () => {
  const stops = new StopFlags();
  stops.request(27105);
  stops.request(27111);
  stops.clear(27111);
  assert.strictEqual(stops.has(27105), true);
});

test("PerAccount cria o estado de cada conta separado", () => {
  const st = new PerAccount(() => ({ deaths: 0 }));
  st.get(27105).deaths = 3;
  assert.strictEqual(st.get(27105).deaths, 3);
  assert.strictEqual(st.get(27111).deaths, 0);
  st.set(27111, { deaths: 7 });
  assert.strictEqual(st.get(27111).deaths, 7);
  assert.strictEqual(st.get(27105).deaths, 3);
});
