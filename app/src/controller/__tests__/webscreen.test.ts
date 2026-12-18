import assert from "node:assert/strict";
import test from "node:test";

import { ERROR_HOLD_MS, MIN_INTERVAL_MS, parseRawScreencap, rgbaToBgra, screenError, ScreenService } from "../webscreen";

function raw(width: number, height: number, format: number, header: 12 | 16, fill = 7): Buffer {
  const b = Buffer.alloc(header + width * height * 4, fill);
  b.writeUInt32LE(width, 0);
  b.writeUInt32LE(height, 4);
  b.writeUInt32LE(format, 8);
  if (header === 16) b.writeUInt32LE(0, 12);
  return b;
}

test("parseRawScreencap: cabecalho de 12 e de 16 bytes, RGBA e RGBX", () => {
  // 16 bytes: o formato medido no LDPlayer (5.760.016 bytes = 1600x900x4 + 16)
  const a = parseRawScreencap(raw(4, 2, 1, 16))!;
  assert.deepEqual([a.width, a.height, a.pixels.length], [4, 2, 32]);
  const b = parseRawScreencap(raw(3, 3, 2, 12))!;
  assert.deepEqual([b.width, b.height, b.pixels.length], [3, 3, 36]);
  assert.equal(raw(1600, 900, 1, 16).length, 5_760_016);
});

test("parseRawScreencap: recusa formato, tamanho e cabecalho que nao batem", () => {
  assert.equal(parseRawScreencap(Buffer.alloc(8)), null);
  assert.equal(parseRawScreencap(raw(4, 2, 4, 16)), null); // RGB_565
  assert.equal(parseRawScreencap(raw(0, 2, 1, 16)), null);
  assert.equal(parseRawScreencap(raw(4, 2, 1, 16).subarray(0, 40)), null); // cortado
  assert.equal(parseRawScreencap(Buffer.concat([raw(4, 2, 1, 16), Buffer.alloc(4)])), null); // sobra
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  assert.equal(parseRawScreencap(Buffer.concat([png, Buffer.alloc(64)])), null);
});

test("rgbaToBgra: troca vermelho e azul e deixa opaco", () => {
  const out = rgbaToBgra(Buffer.from([10, 20, 30, 0, 200, 100, 50, 77]));
  assert.deepEqual([...out], [30, 20, 10, 255, 50, 100, 200, 255]);
});

function service(capture: (i: number) => Promise<Buffer>) {
  let t = 1000;
  const svc = new ScreenService(capture, () => t);
  return { svc, advance: (ms: number) => (t += ms) };
}

test("ScreenService: um quadro em voo por conta; quem chega junto divide", async () => {
  let calls = 0;
  let release!: (b: Buffer) => void;
  const { svc } = service(() => {
    calls++;
    return new Promise<Buffer>((r) => (release = r));
  });
  const p1 = svc.get(0);
  const p2 = svc.get(0);
  assert.equal(calls, 1);
  release(Buffer.from("jpg"));
  const [a, b] = await Promise.all([p1, p2]);
  assert.equal(a.ok && a.jpeg.toString(), "jpg");
  assert.equal(b.ok && b.jpeg.toString(), "jpg");
});

test("ScreenService: no maximo um quadro por intervalo; contas separadas", async () => {
  let calls = 0;
  const { svc, advance } = service(async (i) => {
    calls++;
    return Buffer.from(`q${i}-${calls}`);
  });
  await svc.get(0);
  advance(MIN_INTERVAL_MS - 1);
  const again = await svc.get(0);
  assert.equal(calls, 1);
  assert.equal(again.ok && again.jpeg.toString(), "q0-1");
  await svc.get(1); // outra conta captura na hora
  assert.equal(calls, 2);
  advance(1);
  const next = await svc.get(0);
  assert.equal(calls, 3);
  assert.equal(next.ok && next.jpeg.toString(), "q0-3");
});

test("ScreenService: falha segura o adb por um tempo e depois tenta de novo", async () => {
  let calls = 0;
  let fail = true;
  const { svc, advance } = service(async () => {
    calls++;
    if (fail) throw new Error("adb.exe: device '127.0.0.1:5555' not found");
    return Buffer.from("ok");
  });
  const r1 = await svc.get(0);
  assert.deepEqual(r1, { ok: false, erro: "emulador fechado ou sem adb" });
  advance(ERROR_HOLD_MS - 1);
  assert.equal((await svc.get(0)).ok, false);
  assert.equal(calls, 1);
  fail = false;
  advance(1);
  assert.equal((await svc.get(0)).ok, true);
  assert.equal(calls, 2);
});

test("ScreenService: forget descarta o quadro guardado", async () => {
  let calls = 0;
  const { svc } = service(async () => Buffer.from(String(++calls)));
  await svc.get(0);
  svc.forget(0);
  const r = await svc.get(0);
  assert.equal(r.ok && r.jpeg.toString(), "2");
});

test("screenError: mensagens curtas e sem caminho do adb", () => {
  assert.equal(screenError(new Error("Command failed: C:\\LDPlayer\\adb.exe -s x exec-out screencap\nerror: no devices/emulators found")), "emulador fechado ou sem adb");
  assert.equal(screenError(Object.assign(new Error("spawn timeout"), { killed: true })), "a captura demorou demais");
  assert.equal(screenError(new Error("formato de tela desconhecido")), "formato de tela desconhecido");
  assert.equal(screenError("qualquer"), "a captura falhou");
});

test("ScreenService: o intervalo conta do inicio da captura (captura lenta nao reaproveita quadro)", async () => {
  let calls = 0;
  let t = 1000;
  const svc = new ScreenService(async () => {
    calls++;
    t += 400; // a captura leva 400 ms
    return Buffer.from(String(calls));
  }, () => t);
  const a = await svc.get(0);
  assert.equal(a.ok && a.at, 1000);
  t += 100; // a pagina pede de novo 100 ms depois da resposta (500 ms do inicio)
  const b = await svc.get(0);
  assert.equal(calls, 2);
  assert.equal(b.ok && b.jpeg.toString(), "2");
});
