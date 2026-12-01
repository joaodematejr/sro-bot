// Lista de instancias da barra lateral: uma por instancia do LDPlayer, cada uma
// com serial do adb e porta do engine proprios (ver controller/sessions.ts). A do
// painel (botoes do topo, configuracao e abas) usa a 27105; clicar numa outra
// troca a do painel e refaz os forwards.

import {
  ldSerial,
  parseLdList2,
  playerFromEngine,
  type SessionRow,
  SESSION_STATUS_TEXT,
  sessionPort,
  sessionStatus,
} from "../controller/sessions";
import { adbForward, queryPlayer } from "./engine";
import { ldList2 } from "./inject";

export interface SessionDeps {
  mainInstance: () => number; // instancia do painel (configuracao)
  mainSerial: () => string; // serial que o painel usa (SRO_SERIAL vence)
  log: (msg: string) => void; // vai pro log do painel
}

export interface SessionList {
  ok: boolean;
  erro?: string;
  rows: SessionRow[];
}

// Consulta curta: com 4 instancias a lista inteira tem que voltar rapido.
const QUERY_MS = 1500;

export class SessionManager {
  private rebinding: Promise<void> = Promise.resolve();

  constructor(private deps: SessionDeps) {}

  private serialOf(index: number): string {
    return index === this.deps.mainInstance() ? this.deps.mainSerial() : ldSerial(index);
  }

  // Depois de trocar a instancia do painel (deps.mainInstance ja e a nova): a
  // 27105 passa a apontar pro engine da nova e a antiga volta pra porta dela
  // (27110 + indice). Uma troca por vez. Melhor esforco: instancia fechada fica
  // sem forward ate o Abrir jogo dela.
  rebindPanel(oldIndex: number, oldSerial: string, newIndex: number): Promise<void> {
    const job = this.rebinding.then(async () => {
      const pairs: [number, string][] = [
        [newIndex, this.serialOf(newIndex)],
        [oldIndex, oldSerial],
      ];
      for (const [index, serial] of pairs) {
        const port = sessionPort(index, newIndex);
        try {
          await adbForward(serial, port);
          this.deps.log(`[instancias] idx ${index}: porta ${port} -> ${serial}`);
        } catch {
          this.deps.log(`[instancias] idx ${index}: sem forward na porta ${port} agora (emulador fechado?); o Abrir jogo refaz.`);
        }
      }
    });
    this.rebinding = job.catch(() => undefined);
    return job;
  }

  async list(): Promise<SessionList> {
    const out = await ldList2();
    if (out === null) {
      return { ok: false, erro: "a lista de instancias precisa do LDPlayer com o ldconsole achado (confira a pasta na configuracao)", rows: [] };
    }
    const main = this.deps.mainInstance();
    const rows = await Promise.all(
      parseLdList2(out).map(async (inst): Promise<SessionRow> => {
        const port = sessionPort(inst.index, main);
        // Sem o emulador aberto nem pergunta: a porta nao tem quem responda.
        const player = inst.started ? playerFromEngine(await queryPlayer("127.0.0.1", port, QUERY_MS).catch(() => null)) : null;
        const status = sessionStatus(inst.started, player);
        return {
          index: inst.index,
          name: inst.name,
          serial: this.serialOf(inst.index),
          port,
          main: inst.index === main,
          status,
          statusText: SESSION_STATUS_TEXT[status],
          player,
        };
      }),
    );
    return { ok: true, rows };
  }
}
