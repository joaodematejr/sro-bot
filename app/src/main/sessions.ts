// Lista de instancias da barra lateral: uma por instancia do LDPlayer, cada uma
// com serial do adb e porta do engine proprios (ver controller/sessions.ts). Cada
// conta tem a propria tela na janela e o proprio bot; a da configuracao abre
// primeiro e fala pela 27105, as outras por 27110 + indice.

import {
  parseLdList2,
  playerFromEngine,
  type SessionRow,
  SESSION_STATUS_TEXT,
  sessionPort,
  sessionStatus,
} from "../controller/sessions";
import { queryPlayer } from "./engine";
import { ldList2 } from "./inject";

export interface SessionDeps {
  primaryInstance: number; // instancia que abre primeiro (configuracao), na 27105
  serialOf: (index: number) => string; // serial de cada conta
}

export interface SessionList {
  ok: boolean;
  erro?: string;
  rows: SessionRow[];
}

// Consulta curta: com 4 instancias a lista inteira tem que voltar rapido.
const QUERY_MS = 1500;

export class SessionManager {
  constructor(private deps: SessionDeps) {}

  // viewer = conta da tela que pediu: a linha dela vem marcada (main).
  async list(viewer: number): Promise<SessionList> {
    const out = await ldList2();
    if (out === null) {
      return { ok: false, erro: "a lista de instancias precisa do LDPlayer com o ldconsole achado (confira a pasta na configuracao)", rows: [] };
    }
    const rows = await Promise.all(
      parseLdList2(out).map(async (inst): Promise<SessionRow> => {
        const port = sessionPort(inst.index, this.deps.primaryInstance);
        // Sem o emulador aberto nem pergunta: a porta nao tem quem responda.
        const player = inst.started ? playerFromEngine(await queryPlayer("127.0.0.1", port, QUERY_MS).catch(() => null)) : null;
        const status = sessionStatus(inst.started, player);
        return {
          index: inst.index,
          name: inst.name,
          serial: this.deps.serialOf(inst.index),
          port,
          main: inst.index === viewer,
          status,
          statusText: SESSION_STATUS_TEXT[status],
          player,
        };
      }),
    );
    return { ok: true, rows };
  }
}
