// Demon Locking Tower 100% por metodo e guiado por estado. Le o estado do
// evento pelo engine (readTowerSnapshot), decide UMA acao com o TowerDriver e
// manda o comando, ate o ciclo fechar. Substitui a versao por tempo (que
// tambem pagava o "Sweep now" com OnQuickStartSweep).

import { PerAccount, StopFlags } from "../controller/accounts";
import { type DemonTowerConfig, readTowerSnapshot, TowerDriver, TowerGate } from "../controller/tower";
import { hpPercent, readEnemiesAround, readTrainSnapshot, safeToStopHunt } from "../controller/train";
import { queryPlayer, sendCommand } from "./engine";

type Log = (msg: string) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Teto de seguranca: a torre tem 300 andares de ~35 s cada.
const RUN_TIMEOUT_MS = 4 * 60 * 60 * 1000;
// Rerolar 5x e pegar leva uns 30 s; passou disso, algo travou a tela.
const CLAIM_TIMEOUT_MS = 2 * 60 * 1000;

const stops = new StopFlags();
// Ciclo e claim nunca juntos no dialogo da mesma conta (ver TowerGate).
const gates = new PerAccount(() => new TowerGate());

// Pede pro ciclo em andamento parar na proxima volta (botao Parar bot).
export function stopDemonTower(port: number): void {
  stops.request(port);
}

export async function runDemonTower(
  host: string,
  port: number,
  cfg: DemonTowerConfig,
  log: Log = () => {},
  timeoutMs = RUN_TIMEOUT_MS,
): Promise<{ ok: boolean; erro?: string }> {
  stops.clear(port);
  gates.get(port).startCycle();
  try {
    // Um claim no meio sai na proxima volta (~1,5 s); o teto e so defesa.
    if (gates.get(port).claimRunning()) log("esperando a recompensa do sweep em andamento sair do dialogo.");
    const t0 = Date.now();
    while (gates.get(port).claimRunning() && Date.now() - t0 < CLAIM_TIMEOUT_MS) await sleep(300);
    if (gates.get(port).claimRunning()) return { ok: false, erro: "recompensa do sweep presa no dialogo" };
    if (stops.has(port)) {
      log("parado pelo usuario.");
      return { ok: false, erro: "parado" };
    }
    return await runDemonTowerCycle(host, port, cfg, log, timeoutMs);
  } finally {
    gates.get(port).endCycle();
  }
}

async function runDemonTowerCycle(
  host: string,
  port: number,
  cfg: DemonTowerConfig,
  log: Log,
  timeoutMs: number,
): Promise<{ ok: boolean; erro?: string }> {
  const p = await queryPlayer(host, port);
  if (!p.ok) {
    log("char nao esta em mundo; nao iniciado.");
    return { ok: false, erro: "char nao esta em mundo" };
  }
  const q = (tag: string, body: string) => sendCommand(host, port, tag, body);
  const driver = new TowerDriver(cfg);
  const t0 = Date.now();
  let lastWait = "";
  // Fim da torre: o char volta pro lugar de antes, que pode ser o ponto de caca.
  // So desliga a caca que a torre ligou com o char seguro (mesma regra do Parar bot).
  const finish = async () => {
    if (!driver.autoFightOn) return;
    const s = await readTrainSnapshot(q);
    if (!s || s.dead) return;
    const near = s.inWorld ? await readEnemiesAround(q, s.pos) : 0;
    if (!safeToStopHunt(s.inCombat, near, hpPercent(s.hp, s.maxHp))) {
      log("caca deixada ligada (em combate, HP baixo ou monstro perto).");
      return;
    }
    await q("SKIL", '{"on":0}');
  };
  while (Date.now() - t0 < timeoutMs) {
    if (stops.has(port)) {
      await finish();
      log("parado pelo usuario.");
      return { ok: false, erro: "parado" };
    }
    const s = await readTowerSnapshot(q);
    const { step, send } = driver.next(s, Date.now());
    if (step.kind === "done") {
      await finish();
      const pr = driver.progress;
      log(`concluido: ${pr.entries} entrada(s) na torre, andar mais alto ${pr.lastMaxLevel}.`);
      return { ok: true };
    }
    if (step.kind === "wait") {
      if (step.reason !== lastWait) log(step.reason);
      lastWait = step.reason;
    } else if (send) {
      lastWait = "";
      log(step.name);
      await q(step.tag, step.body);
    }
    await sleep(1500);
  }
  await finish();
  log("timeout do ciclo da torre.");
  return { ok: false, erro: "timeout" };
}


// Recompensa do sweep que terminou com o dialogo aberto pelo jogo (ver
// nextSweepClaimStep). So mexe se o frame do resultado estiver na tela; senao
// devolve claimed false sem mandar nada. Com o ciclo da torre rodando nao comeca
// (o ciclo pega a recompensa ele mesmo) e, comecado, sai quando o ciclo pede a
// vez ou no Parar bot (stopDemonTower).
export async function claimTowerSweep(
  host: string,
  port: number,
  cfg: DemonTowerConfig,
  log: Log = () => {},
  timeoutMs = CLAIM_TIMEOUT_MS,
): Promise<{ ok: boolean; claimed: boolean; erro?: string }> {
  if (!gates.get(port).startClaim()) return { ok: true, claimed: false };
  stops.clear(port);
  try {
    return await claimTowerSweepInner(host, port, cfg, log, timeoutMs);
  } finally {
    gates.get(port).endClaim();
  }
}

async function claimTowerSweepInner(
  host: string,
  port: number,
  cfg: DemonTowerConfig,
  log: Log,
  timeoutMs: number,
): Promise<{ ok: boolean; claimed: boolean; erro?: string }> {
  const q = (tag: string, body: string) => sendCommand(host, port, tag, body);
  if ((await q("SKIL", "getv ActivityTeamTowerSingleDlg IsVisible")).bool !== true) return { ok: true, claimed: false };
  if ((await q("GETP", "ActivityTeamTowerSingleDlg m_uiBehaviour mSweepResult IsVisible")).bool !== true)
    return { ok: true, claimed: false };
  log("sweep terminou e o jogo abriu o resultado: pegando a recompensa.");
  const driver = new TowerDriver(cfg, "claim");
  const t0 = Date.now();
  let lastWait = "";
  while (Date.now() - t0 < timeoutMs) {
    if (stops.has(port)) {
      log("recompensa do sweep: parado pelo usuario.");
      return { ok: false, claimed: false, erro: "parado" };
    }
    if (gates.get(port).cycleWaiting()) {
      log("recompensa do sweep: o ciclo da torre comecou e fica com ela.");
      return { ok: true, claimed: false };
    }
    const s = await readTowerSnapshot(q);
    const { step, send } = driver.next(s, Date.now());
    if (step.kind === "done") {
      log(`recompensa do sweep: ${step.reason}.`);
      return { ok: true, claimed: true };
    }
    if (step.kind === "wait") {
      if (step.reason !== lastWait) log(step.reason);
      lastWait = step.reason;
    } else if (send) {
      lastWait = "";
      log(step.name);
      await q(step.tag, step.body);
    }
    await sleep(1500);
  }
  log("timeout pegando a recompensa do sweep.");
  return { ok: false, claimed: false, erro: "timeout" };
}
