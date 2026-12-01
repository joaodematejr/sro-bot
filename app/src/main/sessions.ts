// Painel de sessoes: uma linha por instancia do LDPlayer, cada uma com serial
// do adb e porta do engine proprios (ver controller/sessions.ts).
//   Iniciar = abre a instancia, injeta o engine e faz o forward da porta dela.
//            Engine ja respondendo na porta: so reconecta, sem reiniciar o jogo.
//   Parar   = fecha o jogo (as libs injetadas ficam; o proximo Iniciar so sobe).
// Iniciar e Parar entram numa fila, uma operacao por vez: a deteccao de root do
// inject.ts e do processo inteiro, e dois emuladores subindo juntos pesam no PC.

import {
  ldSerial,
  parseLdList2,
  playerFromEngine,
  type SessionOp,
  type SessionRow,
  SESSION_STATUS_TEXT,
  sessionPort,
  sessionStatus,
} from "../controller/sessions";
import { adbForward, adbConnect, queryPlayer } from "./engine";
import { ensureEmulator, gameState, injectEngine, ldList2, stopGame } from "./inject";

export interface SessionDeps {
  mainInstance: () => number; // instancia do painel principal (configuracao)
  mainSerial: () => string; // serial que o painel principal usa (SRO_SERIAL vence)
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
  private ops = new Map<number, SessionOp>();
  private lastMsg = new Map<number, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private deps: SessionDeps) {}

  private serialOf(index: number): string {
    return index === this.deps.mainInstance() ? this.deps.mainSerial() : ldSerial(index);
  }

  private say(index: number, name: string, msg: string): void {
    this.lastMsg.set(index, msg);
    this.deps.log(`[sessao ${name}] ${msg}`);
  }

  async list(): Promise<SessionList> {
    const out = await ldList2();
    if (out === null) {
      return { ok: false, erro: "o painel de sessoes precisa do LDPlayer com o ldconsole achado (confira a pasta na configuracao)", rows: [] };
    }
    const main = this.deps.mainInstance();
    const rows = await Promise.all(
      parseLdList2(out).map(async (inst): Promise<SessionRow> => {
        const port = sessionPort(inst.index, main);
        const op = this.ops.get(inst.index);
        // Sem o emulador aberto nem pergunta: a porta nao tem quem responda.
        const player = inst.started && !op ? playerFromEngine(await queryPlayer("127.0.0.1", port, QUERY_MS).catch(() => null)) : null;
        const status = sessionStatus(inst.started, player, op);
        return {
          index: inst.index,
          name: inst.name,
          serial: this.serialOf(inst.index),
          port,
          main: inst.index === main,
          status,
          statusText: SESSION_STATUS_TEXT[status],
          player,
          lastMsg: this.lastMsg.get(inst.index),
        };
      }),
    );
    return { ok: true, rows };
  }

  // Poe a operacao na fila. Recusa se a linha ja tem uma operacao pendente.
  private enqueue(index: number, name: string, op: SessionOp, run: () => Promise<void>): Promise<{ ok: boolean; erro?: string }> {
    if (this.ops.has(index)) return Promise.resolve({ ok: false, erro: "essa sessao ja tem uma operacao em andamento" });
    this.ops.set(index, op);
    const job = this.queue.then(async () => {
      try {
        await run();
        return { ok: true };
      } catch (e) {
        const erro = e instanceof Error ? e.message : String(e);
        this.say(index, name, `${op === "starting" ? "iniciar" : "parar"} falhou: ${erro}`);
        return { ok: false, erro };
      } finally {
        this.ops.delete(index);
      }
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  start(index: number, name: string): Promise<{ ok: boolean; erro?: string }> {
    return this.enqueue(index, name, "starting", async () => {
      const push = (m: string) => this.say(index, name, m);
      const port = sessionPort(index, this.deps.mainInstance());
      let serial = this.serialOf(index);
      serial = await ensureEmulator(serial, push, index);
      await adbConnect(serial);
      // Engine ja injetado e vivo (app reaberto, forward perdido): so reconecta.
      await adbForward(serial, port).catch(() => undefined);
      if (playerFromEngine(await queryPlayer("127.0.0.1", port, QUERY_MS).catch(() => null))) {
        push(`engine ja respondendo na porta ${port}: conectado sem reiniciar o jogo.`);
        return;
      }
      const game = await gameState(serial);
      if (game === "unknown") throw new Error("adb sem resposta; nao reinicio o jogo. Tente de novo em alguns segundos");
      await injectEngine(serial, push);
      await adbForward(serial, port);
      push(`pronta: porta ${port} -> engine do ${serial}. Logue o char em mundo.`);
    });
  }

  stop(index: number, name: string): Promise<{ ok: boolean; erro?: string }> {
    return this.enqueue(index, name, "stopping", async () => {
      const serial = this.serialOf(index);
      await adbConnect(serial);
      const before = await gameState(serial);
      if (before === "unknown") throw new Error("adb sem resposta");
      if (before === "stopped") {
        this.say(index, name, "o jogo ja estava fechado.");
        return;
      }
      await stopGame(serial);
      this.say(index, name, "jogo fechado (o engine continua instalado; Iniciar sobe de novo).");
    });
  }
}
