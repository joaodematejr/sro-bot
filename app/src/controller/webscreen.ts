// "Ver tela" do painel web: foto da tela do emulador, sob demanda. Captura so
// quando alguem esta olhando (cada pedido da pagina puxa um quadro), no maximo
// um quadro por MIN_INTERVAL_MS por conta, um so em voo (varios aparelhos olhando
// a mesma conta dividem o mesmo quadro). So le a tela: nao toca no jogo.
//
// Medido no LDPlayer 1600x900 (2026-12-18): "screencap -p" (PNG) ~800 ms e 1,8 MB;
// "screencap" cru ~470 ms e 5,7 MB. O cru e quase 2x mais rapido porque o
// emulador nao comprime; o PC converte pra JPEG pequeno.

export const MIN_INTERVAL_MS = 450; // ~2 quadros por segundo no maximo
export const ERROR_HOLD_MS = 2000; // depois de uma falha, nao chama o adb de novo por um tempo
export const SCREEN_WIDTH = 960; // largura do JPEG mandado pro navegador
export const JPEG_QUALITY = 60;

export interface RawFrame {
  width: number;
  height: number;
  pixels: Buffer; // RGBA, 4 bytes por pixel
}

// Saida crua do "screencap": cabecalho little-endian (largura, altura, formato e,
// do Android 9 em diante, espaco de cor) seguido dos pixels. Formato 1 = RGBA_8888,
// 2 = RGBX_8888 (o X vira opaco).
export function parseRawScreencap(buf: Buffer): RawFrame | null {
  if (buf.length < 12) return null;
  const width = buf.readUInt32LE(0);
  const height = buf.readUInt32LE(4);
  const format = buf.readUInt32LE(8);
  if (!width || !height || width > 8192 || height > 8192) return null;
  if (format !== 1 && format !== 2) return null;
  const size = width * height * 4;
  const header = buf.length - size;
  if (header !== 12 && header !== 16) return null;
  return { width, height, pixels: buf.subarray(header) };
}

// RGBA para BGRA (a ordem que o bitmap do Chromium usa no Windows), com alfa
// opaco: o RGBX traz lixo no quarto byte.
export function rgbaToBgra(rgba: Buffer): Buffer {
  const out = Buffer.allocUnsafe(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = rgba[i + 2];
    out[i + 1] = rgba[i + 1];
    out[i + 2] = rgba[i];
    out[i + 3] = 255;
  }
  return out;
}

export type ScreenResult = { ok: true; jpeg: Buffer; at: number } | { ok: false; erro: string };

interface Slot {
  frame?: { jpeg: Buffer; at: number };
  error?: { erro: string; at: number };
  inflight?: Promise<ScreenResult>;
}

export class ScreenService {
  private slots = new Map<number, Slot>();
  constructor(
    private capture: (instance: number) => Promise<Buffer>,
    private now: () => number = Date.now,
  ) {}

  private slot(instance: number): Slot {
    let s = this.slots.get(instance);
    if (!s) {
      s = {};
      this.slots.set(instance, s);
    }
    return s;
  }

  get(instance: number): Promise<ScreenResult> {
    const s = this.slot(instance);
    const t = this.now();
    if (s.inflight) return s.inflight;
    if (s.frame && t - s.frame.at < MIN_INTERVAL_MS) return Promise.resolve({ ok: true, ...s.frame });
    if (s.error && t - s.error.at < ERROR_HOLD_MS) return Promise.resolve({ ok: false, erro: s.error.erro });
    // O quadro vale do inicio da captura: e o instante da imagem, e o intervalo
    // contado do fim deixava o proximo pedido (que chega logo) sem quadro novo.
    const started = t;
    const p = this.capture(instance).then(
      (jpeg): ScreenResult => {
        s.frame = { jpeg, at: started };
        s.error = undefined;
        return { ok: true, ...s.frame };
      },
      (e: unknown): ScreenResult => {
        const erro = screenError(e);
        s.error = { erro, at: this.now() };
        return { ok: false, erro };
      },
    );
    s.inflight = p.finally(() => {
      s.inflight = undefined;
    });
    return s.inflight;
  }

  // Conta fechada ou trocada de jogo: o quadro velho nao vale mais.
  forget(instance: number): void {
    this.slots.delete(instance);
  }
}

export function screenError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/offline|not found|no devices|device .* not found|cannot connect|closed/i.test(m)) return "emulador fechado ou sem adb";
  if (/timed? ?out|ETIMEDOUT|killed/i.test(m)) return "a captura demorou demais";
  if (/formato/i.test(m)) return m.slice(0, 200);
  return "a captura falhou";
}
