// Loop de execucao do Horse Racing. So metodos de engine, sem cliques em coordenadas.

import { StopFlags } from "../controller/accounts";
import {
  afterHorseRaceStep,
  type HorseRaceConfig,
  horseRaceOpenNow,
  horseRaceScene,
  inHorseRace,
  newHorseRaceMemory,
  nextHorseRaceStep,
  observeHorseRace,
  readHorseRaceSnapshot,
} from "../controller/horserace";
import { queryPlayer, sendCommand } from "./engine";

type Log = (msg: string) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RUN_TIMEOUT_MS = 30 * 60 * 1000;
const TICK_MS = 1500;
// Leituras seguidas fora da cena, depois de ter estado nela, pra dar por encerrado.
const LEFT_SCENE_READS = 2;

const stops = new StopFlags();

export function stopHorseRace(port: number): void {
  stops.request(port);
}

export async function isHorseRaceOpen(host: string, port: number): Promise<boolean> {
  return horseRaceOpenNow((tag, body) => sendCommand(host, port, tag, body)).catch(() => false);
}

export async function isInHorseRace(host: string, port: number): Promise<boolean> {
  return inHorseRace((tag, body) => sendCommand(host, port, tag, body)).catch(() => false);
}

export async function runHorseRace(
  host: string,
  port: number,
  cfg: HorseRaceConfig,
  log: Log = () => {},
  timeoutMs = RUN_TIMEOUT_MS,
): Promise<{ ok: boolean; erro?: string }> {
  stops.clear(port);
  const p = await queryPlayer(host, port);
  if (!p.ok) {
    log("char nao esta em mundo; Horse Racing nao iniciado.");
    return { ok: false, erro: "char nao esta em mundo" };
  }

  const q = (tag: string, body: string) => sendCommand(host, port, tag, body);
  const scene = await horseRaceScene(q).catch(() => undefined);
  const t0 = Date.now();
  let lastWait = "";
  let mem = newHorseRaceMemory();
  let wasInScene = false;
  let outsideReads = 0;

  while (Date.now() - t0 < timeoutMs) {
    if (stops.has(port)) {
      log("Horse Racing parado pelo usuario.");
      return { ok: false, erro: "parado" };
    }

    const s = await readHorseRaceSnapshot(q, scene);
    const now = Date.now();
    mem = observeHorseRace(mem, s, now);
    if (s?.inRaceScene) {
      wasInScene = true;
      outsideReads = 0;
    } else if (s && wasInScene && s.inWorld && s.sceneId >= 0) {
      if (++outsideReads >= LEFT_SCENE_READS) {
        // So conta feito se a corrida foi vista ou o jogo ja contou a participacao;
        // saiu antes da largada: falha, e o renderer tenta de novo em 1 min.
        if (mem.sawRace || s.joinedToday) {
          log("Horse Racing: saiu da cena; fim da corrida.");
          return { ok: true };
        }
        log("Horse Racing: saiu da cena sem corrida; tento de novo em seguida.");
        return { ok: false, erro: "saiu da cena sem corrida" };
      }
      await sleep(TICK_MS);
      continue;
    }

    const step = nextHorseRaceStep(s, cfg, mem, now, scene);
    mem = afterHorseRaceStep(mem, step, now);

    if (step.kind === "done") {
      log(`Horse Racing: ${step.reason}`);
      return { ok: true };
    }
    if (step.kind === "closed") {
      log(`Horse Racing: ${step.reason}`);
      return { ok: false, erro: "fechado" };
    }
    if (step.kind === "fail") {
      log(`Horse Racing falhou: ${step.reason}`);
      return { ok: false, erro: step.reason };
    }
    if (step.kind === "wait") {
      if (step.reason !== lastWait) {
        log(step.reason);
        lastWait = step.reason;
      }
    } else {
      lastWait = "";
      log(`Horse Racing: ${step.name}`);
      await q(step.tag, step.body);
    }
    await sleep(TICK_MS);
  }

  log("timeout do ciclo do Horse Racing.");
  return { ok: false, erro: "timeout" };
}
