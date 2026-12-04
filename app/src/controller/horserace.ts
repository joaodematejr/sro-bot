// Horse Racing (corrida de cavalo, multi-atividade XSys_MulActivity_Race 553). Logica
// pura e guiada por estado; o main faz as leituras e manda os comandos.
//
// Mapeado ao vivo (so leitura, evento fechado) em 2026-12-04, pelo FIND/ENUM/OBJV do
// engine, sem codigo descompilado:
//   Aberto     -> XActivityDocument IsMulActivityOpening:553, o mesmo cache da Sekhmet
//                 (renovado pelo SendQueryGetMulActInfo). GetMulActivityInfoBySystem:553
//                 traz roleLevel (nivel minimo, 25), state (MulActivityState: Lock 0,
//                 Grey 1, WillOpen 2, PreOpen 3, Open 4, Prepare 5), startTime/endTime
//                 (minuto do dia do servidor; 0 fora do dia) e dayjoincount. Na Row:
//                 OpenWeek "1|3|5" (seg, qua, sex), DayCountMax 1, PrepareTime 10.
//   Cena       -> XGlobalConfig GetInt:"HorseSceneID" (51); tipos SCENE_HORSE 34 e
//                 SCENE_HORSE_RACE 35 (enum SceneType).
//   Entrar     -> XScene ReqEnterScene(sceneId, 0), o pedido generico de cena; a tela
//                 RaceEntranceView (SendEnterScene) e so o botao.
//   Corrida    -> XRaceDocument (get_Doc): RaceHandler (RaceBattleHandler) existe
//                 durante a corrida; o fim chega pelo RaceComplete (HorseFinal).
//   Sair       -> XScene ReqLeaveScene, o botao de sair da cena.
// A entrada e a corrida em si ainda nao foram vistas abertas: conferir na proxima
// abertura (seg/qua/sex) e anotar no engine/DISCOVERY.md.

import type { EngineQuery } from "./tower";
import { LEAVE_TEAM_BODY, SCENE_TYPE_GUILD_HALL } from "./guildboss";
import { refreshActivities } from "./sekhmet";

export const SYS_RACE = 553;
export const DEFAULT_HORSE_SCENE = 51;
export const SCENE_TYPE_HORSE = 34;
export const SCENE_TYPE_HORSE_RACE = 35;
export const RACE_MIN_LEVEL_DEFAULT = 25;

export const enterRaceBody = (scene: number) => `callx XScene ReqEnterScene 2 -- u:${Math.floor(scene)} q:0`;
export const LEAVE_SCENE_BODY = "calls XScene ReqLeaveScene 0";
export const HUNT_ON_BODY = '{"on":1}';
export { LEAVE_TEAM_BODY };

export const ENTER_RETRY_MS = 10_000;
export const ENTER_MAX_TRIES = 6;
export const EXIT_RETRY_MS = 10_000;
export const EXIT_MAX_TRIES = 6;
// Na cena sem corrida (espera da largada ou depois do fim) por isso: sai.
export const RACE_IDLE_MAX_MS = 5 * 60 * 1000;

export interface HorseRaceConfig {
  autoPlay?: boolean; // liga o auto-play dentro da corrida (ligado se ausente)
}

export interface HorseRaceSnapshot {
  inWorld: boolean;
  level: number;
  minLevel: number;
  sceneId: number;
  sceneType: number;
  inRaceScene: boolean;
  racing: boolean; // RaceHandler presente
  open: boolean;
  joinedToday: boolean; // dayjoincount >= DayCountMax
  inTeam: boolean;
  dead: boolean;
  autoPlay: boolean;
}

export interface HorseRaceMemory {
  enterTries: number;
  lastEnterAt: number;
  leftTeam: boolean;
  leftHallAt: number;
  exitTries: number;
  lastExitAt: number;
  sawRace: boolean;
  idleSince: number; // na cena sem corrida desde (0 = nao)
}

export function newHorseRaceMemory(): HorseRaceMemory {
  return { enterTries: 0, lastEnterAt: -Infinity, leftTeam: false, leftHallAt: -Infinity, exitTries: 0, lastExitAt: -Infinity, sawRace: false, idleSince: 0 };
}

export type HorseRaceStep =
  | { kind: "done"; reason: string }
  | { kind: "wait"; reason: string }
  | { kind: "act"; id: string; name: string; tag: string; body: string }
  | { kind: "fail"; reason: string }
  | { kind: "closed"; reason: string };

export function isRaceScene(sceneType: number, sceneId: number, raceScene = DEFAULT_HORSE_SCENE): boolean {
  return sceneType === SCENE_TYPE_HORSE || sceneType === SCENE_TYPE_HORSE_RACE || (sceneId > 0 && sceneId === raceScene);
}

export function nextHorseRaceStep(s: HorseRaceSnapshot | null, cfg: HorseRaceConfig, m: HorseRaceMemory, now: number, raceScene = DEFAULT_HORSE_SCENE): HorseRaceStep {
  if (!s) return { kind: "fail", reason: "engine fora" };
  if (!s.inWorld) return { kind: "wait", reason: "aguardando char entrar em mundo..." };

  if (s.inRaceScene) {
    if (s.racing) {
      if (cfg.autoPlay !== false && !s.dead && !s.autoPlay)
        return { kind: "act", id: "hunt-on", name: "ligando o auto-play na corrida", tag: "SKIL", body: HUNT_ON_BODY };
      return { kind: "wait", reason: "correndo no Horse Racing..." };
    }
    // Sem corrida: antes da largada espera; depois do fim (ou parado demais) sai.
    const idleFor = m.idleSince ? now - m.idleSince : 0;
    if (!m.sawRace && idleFor < RACE_IDLE_MAX_MS) return { kind: "wait", reason: "na cena do Horse Racing, aguardando a largada..." };
    if (m.exitTries >= EXIT_MAX_TRIES) return { kind: "fail", reason: `nao saiu da cena depois de ${m.exitTries} pedidos` };
    if (now - m.lastExitAt < EXIT_RETRY_MS) return { kind: "wait", reason: "saindo da cena do Horse Racing..." };
    return { kind: "act", id: "exit", name: m.sawRace ? "fim da corrida: saindo da cena" : "parado na cena sem corrida: saindo", tag: "SKIL", body: LEAVE_SCENE_BODY };
  }

  if (s.level > 0 && s.level < s.minLevel) return { kind: "fail", reason: `nivel ${s.level} abaixo do minimo (${s.minLevel})` };
  if (s.joinedToday) return { kind: "done", reason: "ja correu hoje" };
  if (!s.open) return { kind: "closed", reason: "Horse Racing fechado agora" };

  // O jogo recusa entrar a partir do Guild Hall.
  if (s.sceneType === SCENE_TYPE_GUILD_HALL) {
    if (now - m.leftHallAt < EXIT_RETRY_MS) return { kind: "wait", reason: "saindo do Guild Hall..." };
    return { kind: "act", id: "leave-hall", name: "saindo do Guild Hall", tag: "SKIL", body: LEAVE_SCENE_BODY };
  }
  if (s.inTeam) {
    if (!m.leftTeam) return { kind: "act", id: "leave-team", name: "saindo da party (o Horse Racing e sozinho)", tag: "SKIL", body: LEAVE_TEAM_BODY };
    return { kind: "wait", reason: "esperando sair da party..." };
  }
  if (now - m.lastEnterAt < ENTER_RETRY_MS) return { kind: "wait", reason: "aguardando entrada no Horse Racing..." };
  if (m.enterTries >= ENTER_MAX_TRIES) return { kind: "fail", reason: `nao entrou depois de ${m.enterTries} pedidos` };
  return {
    kind: "act",
    id: "enter",
    name: `entrando no Horse Racing${m.enterTries ? ` (tentativa ${m.enterTries + 1})` : ""}`,
    tag: "SKIL",
    body: enterRaceBody(raceScene),
  };
}

// Atualiza a memoria com o que foi lido (corrida vista, tempo parado na cena).
export function observeHorseRace(m: HorseRaceMemory, s: HorseRaceSnapshot | null, now: number): HorseRaceMemory {
  if (!s || !s.inRaceScene) return m.idleSince ? { ...m, idleSince: 0 } : m;
  if (s.racing) return { ...m, sawRace: true, idleSince: 0 };
  return m.idleSince ? m : { ...m, idleSince: now };
}

export function afterHorseRaceStep(m: HorseRaceMemory, step: HorseRaceStep, now: number): HorseRaceMemory {
  if (step.kind !== "act") return m;
  if (step.id === "enter") return { ...m, enterTries: m.enterTries + 1, lastEnterAt: now };
  if (step.id === "leave-team") return { ...m, leftTeam: true };
  if (step.id === "leave-hall") return { ...m, leftHallAt: now };
  if (step.id === "exit") return { ...m, exitTries: m.exitTries + 1, lastExitAt: now };
  return m;
}

const num = (r: Record<string, unknown>): number | undefined => (r.ok === true && typeof r.int === "number" ? r.int : undefined);
const INFO = `XActivityDocument GetMulActivityInfoBySystem:${SYS_RACE}`;

export async function horseRaceScene(q: EngineQuery): Promise<number> {
  return num(await q("GETP", 'XGlobalConfig GetInt:"HorseSceneID"')) || DEFAULT_HORSE_SCENE;
}

export async function inHorseRace(q: EngineQuery): Promise<boolean> {
  const type = num(await q("GETP", "XScene get_SceneType")) ?? -1;
  const id = num(await q("GETP", "XScene get_SceneID")) ?? -1;
  return isRaceScene(type, id, await horseRaceScene(q));
}

export async function horseRaceOpenNow(q: EngineQuery, now = Date.now()): Promise<boolean> {
  if (await inHorseRace(q)) return true;
  await refreshActivities(q, now).catch(() => undefined);
  const joined = num(await q("GETP", `${INFO} dayjoincount`)) ?? 0;
  const max = num(await q("GETP", `${INFO} Row DayCountMax`)) ?? 1;
  if (max > 0 && joined >= max) return false;
  // Abaixo do nivel minimo nunca abre pra este char: senao o portao seguraria a
  // fila e o Treino pararia a cada minuto durante a janela da corrida.
  const player = (await q("CONN", "")).player as Record<string, unknown> | undefined;
  const level = typeof player?.level === "number" ? player.level : 0;
  const min = num(await q("GETP", `${INFO} roleLevel`)) ?? RACE_MIN_LEVEL_DEFAULT;
  if (level > 0 && level < min) return false;
  return (await q("GETP", `XActivityDocument IsMulActivityOpening:${SYS_RACE}`)).bool === true;
}

export async function readHorseRaceSnapshot(q: EngineQuery, raceScene = DEFAULT_HORSE_SCENE): Promise<HorseRaceSnapshot | null> {
  const conn = await q("CONN", "");
  const player = conn.player as Record<string, unknown> | undefined;
  if (!player) return null;
  const inWorld = player.ok === true;
  const sceneId = num(await q("GETP", "XScene get_SceneID")) ?? -1;
  const sceneType = num(await q("GETP", "XScene get_SceneType")) ?? -1;
  const inRaceScene = isRaceScene(sceneType, sceneId, raceScene);
  const racing = inRaceScene && (num(await q("GETP", "XRaceDocument RaceHandler")) ?? 0) !== 0;
  const joined = num(await q("GETP", `${INFO} dayjoincount`)) ?? 0;
  const max = num(await q("GETP", `${INFO} Row DayCountMax`)) ?? 1;
  return {
    inWorld,
    level: typeof player.level === "number" ? player.level : 0,
    minLevel: num(await q("GETP", `${INFO} roleLevel`)) ?? RACE_MIN_LEVEL_DEFAULT,
    sceneId,
    sceneType,
    inRaceScene,
    racing,
    open: inRaceScene || (await q("GETP", `XActivityDocument IsMulActivityOpening:${SYS_RACE}`)).bool === true,
    joinedToday: !inRaceScene && max > 0 && joined >= max,
    inTeam: !inRaceScene && (await q("GETP", "XTeamDocument get_bInTeam")).bool === true,
    dead: player.dead === true,
    autoPlay: player.autoPlayOn === true,
  };
}
