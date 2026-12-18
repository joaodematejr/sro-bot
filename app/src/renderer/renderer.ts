// Logica do renderer: conecta, le o estado do jogador pelo engine e desenha.

import { chestDelayMs, chestPassRolls, contScheduleText } from "../controller/continental";
import { type AiAction, parseActions, stripActions, validateAction } from "../controller/aiactions";
import { activityExpLine, eventFromLog, type ExpPoint } from "../controller/history";
import { unsignedExp } from "../controller/train";
import { type Rage, ragePct, rageText } from "../controller/berserk";
import { parseNames } from "../controller/party";
import type { BuffTarget } from "../controller/team";
import { bagLevel, bagStep, bagText, type BagWatch } from "../controller/bag";
import { dropRows, LOOT_BAG_EVERY_MS, LOOT_GOLD_EVERY_MS, lootRates, lootStep, type LootStats, newLoot } from "../controller/loot";
import {
  type FriendsRead,
  type FriendWatch,
  friendLogLine,
  friendsSummary,
  friendStep,
  newFriendWatch,
  newPmWatch,
  PM_CHANNEL,
  pmLogLine,
  type PmWatch,
  pmStep,
} from "../controller/social";
import { filterItems, type InventoryKind, type InventoryResult, inventorySummary } from "../controller/inventory";
import { dueDailies, gameDay } from "../controller/daily";
import { EVENT_GATE_MAX_MS, type EventGate, eventHolding, nextEventGate, NO_EVENT } from "../controller/eventgate";
import { luckyMoneyWindow } from "../controller/freebies";
import { QIGONG_REQUEST_EVERY_MS } from "../controller/qigong";
import { CATEGORY_LABEL, type IgnoredSpecies, type MonsterCategory, type MonsterFilterConfig, nearbySpecies } from "../controller/monsterfilter";
import { EXP_KEEP_MS, expDropText, type ExpPoint as RatePoint, type ExpWatch, expWatchStep } from "../controller/expwatch";
import { alertFromLog, type TelegramAlert } from "../controller/telegram";
import { uniqueStep, uniqueText } from "../controller/unique";
import { CHAT_CHANNELS, type ChatMessage, mergeChat } from "../controller/chat";
import { pathAhead } from "../controller/map";
import type { NavMap } from "../controller/navmesh";
import { buffLabel, buffLeftText, type CharBuff, killStep } from "../controller/charstatus";
import { clearsNotice, nextNotice, noticeFromLog, type StopNotice } from "../controller/stopnotice";
import { canLeaveScene, durationText, lineStateText, msToDayReset, serverClock, type WorldSnapshot } from "../controller/world";
import { gameStorageKey, type GameVersion } from "../controller/settings";
import { type SessionRow, type SessionStatus, sidebarSlots } from "../controller/sessions";

// Configs do painel por versao do jogo: a Europa tem conta e chars proprios, e
// carregar as do Global nela levava a char, ponto de treino e lista do
// Continental errados. A versao vem do "activeGame", gravado por showSettings
// (que recarrega o painel quando a versao muda); o Global usa as chaves antigas.
function readActiveGame(): GameVersion {
  try {
    return localStorage.getItem("activeGame") === "eu" ? "eu" : "global";
  } catch {
    return "global";
  }
}
const ACTIVE_GAME = readActiveGame();
// E por instancia do emulador (cada uma e uma conta): "activeInstance", gravado
// por showSettings, que recarrega o painel quando a instancia muda.
// Cada conta tem a propria tela na janela, carregada com ?instance=N: essa e a
// conta desta tela. Sem o parametro, a gravada por showSettings.
function readActiveInstance(): number {
  try {
    const n = Number(new URLSearchParams(location.search).get("instance") ?? localStorage.getItem("activeInstance") ?? "0");
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}
const ACTIVE_INSTANCE = readActiveInstance();
// Instancia dona das chaves sem prefixo (a que estava configurada antes da lista
// de instancias). Vem do main (legacy-instance.json) e fica em "legacyInstance";
// sem ela ainda, a ativa (o showSettings corrige e recarrega).
function readLegacyInstance(): number {
  try {
    const raw = localStorage.getItem("legacyInstance");
    const n = Number(raw);
    return raw !== null && Number.isInteger(n) && n >= 0 ? n : ACTIVE_INSTANCE;
  } catch {
    return ACTIVE_INSTANCE;
  }
}
const LEGACY_INSTANCE = readLegacyInstance();
const gameStore = {
  getItem: (k: string) => localStorage.getItem(gameStorageKey(k, ACTIVE_GAME, ACTIVE_INSTANCE, LEGACY_INSTANCE)),
  setItem: (k: string, v: string) => localStorage.setItem(gameStorageKey(k, ACTIVE_GAME, ACTIVE_INSTANCE, LEGACY_INSTANCE), v),
  removeItem: (k: string) => localStorage.removeItem(gameStorageKey(k, ACTIVE_GAME, ACTIVE_INSTANCE, LEGACY_INSTANCE)),
};

interface TgSettings {
  enabled: boolean;
  problems: boolean;
  done: boolean;
  social: boolean;
  chatId?: number;
  chatName?: string;
}
type TgState = { ok?: boolean; erro?: string; settings: TgSettings; hasToken: boolean };

interface PlayerState {
  ok: boolean;
  player?: string;
  name?: string;
  level?: number;
  exp?: number;
  maxExp?: number;
  hp?: number;
  maxHp?: number;
  mp?: number;
  maxMp?: number;
  dead?: boolean;
  inCombat?: boolean;
  autoPlayOn?: boolean;
  aiFighting?: boolean;
  kills?: number; // abates do char desde que o jogo abriu (hook de morte do engine)
  corrected?: [number, number, number];
  next?: [number, number, number];
  rage?: Rage; // barra do Berserk
  erro?: string;
}

// Estado da atualizacao pelos Releases (espelha o UpdateState do main/updater.ts).
interface UpdateUiState {
  kind: "off" | "idle" | "downloading" | "ready" | "error";
  version?: string;
  pct?: number;
  reason?: string;
}

declare global {
  type WebAccess = "local" | "lan" | "tailscale";
  interface WebPanelState {
    config: { enabled: boolean; access: WebAccess; port: number };
    running: boolean;
    urls: string[];
    tailscale?: { installed: boolean; state: "running" | "stopped" | "needs-login" | "unknown"; dnsName: string; ips: string[] };
    erro?: string;
  }
  interface Window {
    sro: {
      setup: () => Promise<{ serial: string; port: number }>;
      player: () => Promise<PlayerState>;
      map: () => Promise<MapView | null>;
      ents: () => Promise<Pick<MapView, "me" | "ents"> | null>;
      chat: (key: string, sinceId: number) => Promise<ChatMessage[] | null>;
      buffs: () => Promise<CharBuff[] | null>;
      navmesh: (scene: number) => Promise<NavMap | null>;
      chatSend: (key: string, text: string, to?: string) => Promise<{ ok: boolean; erro?: string }>;
      world: () => Promise<WorldSnapshot>;
      worldChannel: (channel: number, busy?: string) => Promise<{ ok: boolean; erro?: string }>;
      worldLeave: (busy?: string) => Promise<{ ok: boolean; erro?: string }>;
      inject: () => Promise<{ ok: boolean; erro?: string }>;
      restore: () => Promise<{ ok: boolean; erro?: string }>;
      gameForeground: () => Promise<boolean>;
      otherGame: () => Promise<{ version: "global" | "eu"; foreground: boolean; text: string } | null>;
      reopen: (restart?: boolean) => Promise<{ ok: boolean; mode?: string; erro?: string }>;
      connectionLost: () => Promise<"" | "lost" | "kicked">;
      autoFight: (on: boolean) => Promise<{ ok?: boolean; method?: number; erro?: string }>;
      autoFightOffSafe: () => Promise<{ kept: boolean; inCombat?: boolean; near?: number; hpPct?: number }>;
      sellJunk: () => Promise<number>;
      runTower: (cfg: {
        refreshOnFailure: boolean;
        sweep: boolean;
        fightOnceBeforeSweeping: boolean;
        refreshRewardRatio: number;
        useBuff: boolean;
      }) => Promise<{ ok: boolean; erro?: string }>;
      claimTowerSweep: (cfg: {
        refreshOnFailure: boolean;
        sweep: boolean;
        fightOnceBeforeSweeping: boolean;
        refreshRewardRatio: number;
        useBuff: boolean;
      }) => Promise<{ ok: boolean; claimed: boolean; erro?: string }>;
      stopTower: () => Promise<void>;
      runContinental: (cfg: ContinentalUiConfig) => Promise<{ ok: boolean; erro?: string; restart?: boolean }>;
      stopContinental: () => Promise<void>;
      chestLeft: () => Promise<number | null>;
      continentalDice: () => Promise<number | null>;
      aiGet: () => Promise<{ settings: AiSettingsUi; hasKey: boolean }>;
      aiSet: (s: AiSettingsUi, key?: string) => Promise<{ ok: boolean; erro?: string; settings?: AiSettingsUi; hasKey?: boolean }>;
      aiSnapshot: (appInfo: AiAppInfo) => Promise<Record<string, unknown>>;
      aiChat: (history: AiMsg[], appInfo: AiAppInfo) => Promise<{ ok: boolean; text?: string; erro?: string }>;
      aiModels: () => Promise<string[]>;
      credGet: () => Promise<{ has: boolean }>;
      bag: () => Promise<{ empty?: number; used?: number }>;
      inventory: (kind: InventoryKind) => Promise<InventoryResult>;
      friends: () => Promise<FriendsRead>;
      loot: (withBag: boolean, knownIds: number[]) => Promise<{
        gold?: number;
        counts?: Record<number, number>;
        incomplete?: boolean;
        erro?: string;
        sold: number;
        selling: boolean;
        potions: number[];
      }>;
      itemNames: (ids: number[]) => Promise<Record<number, string>>;
      credSet: (id: string, pwd: string) => Promise<{ ok: boolean; erro?: string; has: boolean }>;
      tgGet: () => Promise<TgState>;
      tgSet: (s: Partial<TgSettings>, token?: string) => Promise<TgState>;
      tgLink: () => Promise<TgState>;
      tgTest: () => Promise<TgState>;
      tgAlert: (a: TelegramAlert, charName?: string) => Promise<{ ok: boolean; sent?: boolean; erro?: string }>;
      histTick: (training: boolean) => Promise<boolean>;
      histEvent: (ev: { ts: number; kind: string; text: string }) => Promise<void>;
      histSummary: (hours: number) => Promise<{
        areas: { area: string; minutes: number; expPerHour: number; minHpPct?: number; deaths: number }[];
        events: { ts: number; kind: string; text: string }[];
        samples: number;
      }>;
      diagExport: (local: Record<string, string>, log: string) => Promise<{ ok: boolean; path?: string; erro?: string }>;
      switchChar: (name: string) => Promise<{ ok: boolean; erro?: string }>;
      mainChar: () => Promise<string>;
      isChar: (entry: string) => Promise<boolean>;
      runTrain: (cfg: TrainUiConfig) => Promise<{ ok: boolean; erro?: string; deaths?: number; reason?: string }>;
      stopTrain: () => Promise<void>;
      pauseTrain: (reason: string | null) => Promise<void>;
      trainSpot: () => Promise<{ ok: boolean; erro?: string; spot?: TrainSpotUi }>;
      runFirm: (cfg: FirmUiConfig) => Promise<{ ok: boolean; erro?: string; submitted?: number }>;
      stopFirm: () => Promise<void>;
      runMainQuest: (cfg: MainQuestUiConfig) => Promise<{ ok: boolean; erro?: string; completed?: number }>;
      stopMainQuest: () => Promise<void>;
      runGuild: (cfg: GuildUiConfig) => Promise<{ ok: boolean; erro?: string; done?: number }>;
      stopGuild: () => Promise<void>;
      runGuildBoss: (cfg: GuildBossUiConfig) => Promise<{ ok: boolean; erro?: string }>;
      stopGuildBoss: () => Promise<void>;
      guildBossOpen: () => Promise<boolean>;
      guildBossInArena: () => Promise<boolean>;
      runSekhmet: (cfg: SekhmetUiConfig) => Promise<{ ok: boolean; erro?: string }>;
      stopSekhmet: () => Promise<void>;
      sekhmetOpen: () => Promise<boolean>;
      sekhmetInArena: () => Promise<boolean>;
      runHorseRace: (cfg: { autoPlay?: boolean }) => Promise<{ ok: boolean; erro?: string }>;
      stopHorseRace: () => Promise<void>;
      horseRaceOpen: () => Promise<boolean>;
      horseRaceInScene: () => Promise<boolean>;
      previewCardAlbum: (cfg: CardAlbumUiConfig) => Promise<{
        ok: boolean;
        erro?: string;
        surplus?: CardSurplusUi[];
        readySets?: number;
        upgradeGroups?: number;
        groups?: { groupId: number; name?: string; currentStar: number; maxStar: number; actionNum: number; totalSets: number }[];
      }>;
      runCardAlbum: (cfg: CardAlbumUiConfig) => Promise<{ ok: boolean; erro?: string; activated?: number; upgraded?: number; broken?: number; surplus?: CardSurplusUi[] }>;
      stopCardAlbum: () => Promise<void>;
      runActChests: () => Promise<{ ok: boolean; erro?: string; done?: number; reason?: string }>;
      runFreebies: (donate: boolean) => Promise<{ ok: boolean; erro?: string; done?: number; reason?: string }>;
      qigongAccept: () => Promise<{ ok: boolean; accepted?: string; erro?: string }>;
      guildHallCheck: () => Promise<{ ok: boolean; left?: boolean }>;
      qigongRequest: () => Promise<{ ok: boolean; done: number; erro?: string }>;
      getSettings: () => Promise<SettingsView>;
      setSettings: (s: SettingsUi) => Promise<SettingsView>;
      testSettings: () => Promise<{ name: string; ok: boolean; detail: string }[]>;
      vpnStatus: () => Promise<VpnView>;
      vpnEnable: (ips: string[]) => Promise<{ ok: boolean; erro?: string }>;
      vpnDisable: () => Promise<{ ok: boolean; erro?: string }>;
      vpnPing: (ip: string) => Promise<{ avgMs?: number; lossPct?: number }>;
      vpnHealth: () => Promise<void>;
      sessionsList: () => Promise<{ ok: boolean; erro?: string; rows: SessionRow[] }>;
      sessionUsePanel: (index: number) => Promise<{ ok: boolean; erro?: string }>;
      sessionWindow: (index: number, show: boolean) => Promise<{ ok: boolean; erro?: string }>;
      autoLogin: () => Promise<{ ok: boolean; log: string }>;
      stopLogin: () => Promise<void>;
      uiLog: (m: string) => void;
      webStatus: (s: unknown) => void;
      onWebCommand: (cb: (action: "start" | "stop") => Promise<{ ok: boolean; erro?: string }>) => void;
      webGet: () => Promise<WebPanelState>;
      webSet: (cfg: { enabled: boolean; access: WebAccess; port: number }) => Promise<WebPanelState>;
      webNewToken: () => Promise<WebPanelState>;
      onLog: (cb: (msg: string) => void) => void;
      appVersion: () => Promise<string>;
      updateState: () => Promise<UpdateUiState>;
      updateInstall: (resume: { game: boolean; bot: boolean }) => Promise<boolean>;
      updateResume: () => Promise<{ game: boolean; bot: boolean } | null>;
      onUpdate: (cb: (s: UpdateUiState) => void) => void;
    };
  }
}

// Pill do treino (auto-hunt). Module scope: usado pelos botoes e pelo polling.
function setAf(on: boolean): void {
  const el = $("af-status");
  el.textContent = on ? "ligado" : "desligado";
  el.className = "pill " + (on ? "bg-ink-600 text-ok" : "bg-ink-600 text-muted");
}

// ---- Config do Demon Locking Tower ----

interface TowerUiConfig {
  refreshOnFailure: boolean;
  sweep: boolean;
  fightOnceBeforeSweeping: boolean;
  useBuff: boolean;
  refreshReward: boolean;
  refreshRewardRatio: number;
}

const TOWER_DEFAULT: TowerUiConfig = {
  refreshOnFailure: true,
  sweep: true,
  fightOnceBeforeSweeping: true,
  useBuff: true,
  refreshReward: true,
  refreshRewardRatio: 1.3,
};

function loadTowerConfig(): TowerUiConfig {
  try {
    const raw = gameStore.getItem("towerConfig");
    if (raw) return { ...TOWER_DEFAULT, ...JSON.parse(raw) };
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { ...TOWER_DEFAULT };
}

function readTowerUi(): TowerUiConfig {
  const chk = (id: string) => ($(id) as HTMLInputElement).checked;
  const numv = (id: string, d: number) => {
    const v = parseFloat(($(id) as HTMLInputElement).value);
    return Number.isFinite(v) ? v : d;
  };
  return {
    refreshOnFailure: chk("dlt-refresh"),
    sweep: chk("dlt-sweep"),
    fightOnceBeforeSweeping: chk("dlt-fight"),
    useBuff: chk("dlt-buff"),
    refreshReward: chk("dlt-refreshreward"),
    refreshRewardRatio: Math.min(1.5, Math.max(1, numv("dlt-ratio", 1.3))), // multiple vai de 1.0 a 1.5
  };
}

function applyTowerUi(c: TowerUiConfig): void {
  ($("dlt-refresh") as HTMLInputElement).checked = c.refreshOnFailure;
  ($("dlt-sweep") as HTMLInputElement).checked = c.sweep;
  ($("dlt-fight") as HTMLInputElement).checked = c.fightOnceBeforeSweeping;
  ($("dlt-buff") as HTMLInputElement).checked = c.useBuff;
  ($("dlt-refreshreward") as HTMLInputElement).checked = c.refreshReward;
  ($("dlt-ratio") as HTMLInputElement).value = String(c.refreshRewardRatio);
}

function saveTowerConfig(): void {
  try {
    gameStore.setItem("towerConfig", JSON.stringify(readTowerUi()));
  } catch {
    /* ignora */
  }
}

function setTowerStatus(text: string, cls: string): void {
  const el = $("dlt-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

// ---- Configuracao (pasta do LDPlayer, instancia, adb) ----

interface SettingsUi {
  emulator: "ldplayer" | "mumu";
  ldplayerDir: string;
  mumuDir: string;
  instance: number;
  adbPath: string;
  game: "global" | "eu";
}

interface SettingsView {
  settings: SettingsUi;
  serial: string;
  adb: string;
  legacyInstance?: number; // instancia dona das chaves sem prefixo
  warn?: string;
}

function showSettings(v: SettingsView): void {
  // Versao trocada (ou a 1a vez com a Europa ja escolhida): as configs carregadas
  // sao da outra versao, entao grava a nova e recarrega o painel. So recarrega se
  // a gravacao pegou, pra nao entrar em loop sem localStorage.
  // A instancia tambem: cada uma e uma conta, com configs proprias. E a dona das
  // chaves sem prefixo, que o main informa.
  const legacy = v.legacyInstance ?? LEGACY_INSTANCE;
  if (v.settings.game !== ACTIVE_GAME || v.settings.instance !== ACTIVE_INSTANCE || legacy !== LEGACY_INSTANCE) {
    try {
      localStorage.setItem("activeGame", v.settings.game);
      localStorage.setItem("activeInstance", String(v.settings.instance));
      localStorage.setItem("legacyInstance", String(legacy));
      if (readActiveGame() === v.settings.game && readActiveInstance() === v.settings.instance && readLegacyInstance() === legacy) {
        location.reload();
        return;
      }
    } catch {
      /* sem localStorage: segue com as configs carregadas */
    }
  }
  ($("st-game") as HTMLSelectElement).value = v.settings.game;
  ($("st-emu") as HTMLSelectElement).value = v.settings.emulator;
  ($("st-lddir") as HTMLInputElement).value = v.settings.ldplayerDir;
  ($("st-mumudir") as HTMLInputElement).value = v.settings.mumuDir;
  ($("st-inst") as HTMLInputElement).value = String(v.settings.instance);
  ($("st-adb") as HTMLInputElement).value = v.settings.adbPath;
  $("st-serial").textContent = v.serial;
  $("st-adbinfo").textContent = "adb em uso: " + v.adb;
  // Nome generico ate a leitura das sessoes trazer o nome da instancia no LDPlayer.
  showPanelInst(v.settings.emulator === "mumu" ? "MuMu Player" : "LDPlayer", v.settings.instance);
  const game = v.settings.game === "eu" ? "Europa" : "Global";
  // Selo do topo: dourado no Global, azul na Europa (classes literais pro Tailwind).
  const badge = $("game-badge");
  badge.textContent = game;
  badge.className = v.settings.game === "eu" ? "pill bg-info/20 text-info font-semibold" : "pill bg-gold/20 text-gold font-semibold";
  void checkOtherGame();
  $("inst-info").textContent = `${v.settings.emulator} · idx ${v.settings.instance} · ${v.serial} · ${game}`;
}

function readSettingsUi(): SettingsUi {
  const n = parseInt(($("st-inst") as HTMLInputElement).value, 10);
  return {
    emulator: ($("st-emu") as HTMLSelectElement).value === "mumu" ? "mumu" : "ldplayer",
    ldplayerDir: ($("st-lddir") as HTMLInputElement).value.trim(),
    mumuDir: ($("st-mumudir") as HTMLInputElement).value.trim(),
    instance: Number.isFinite(n) && n >= 0 ? n : 0,
    adbPath: ($("st-adb") as HTMLInputElement).value.trim(),
    game: ($("st-game") as HTMLSelectElement).value === "eu" ? "eu" : "global",
  };
}

// ---- Rota do jogo (VPN gratuita) ----

interface VpnView {
  wireguard: boolean;
  account: boolean;
  service: "running" | "stopped" | "missing";
  ips: string[]; // no tunel
  seen: string[]; // que o jogo usa agora
  missing: string[]; // do jogo, fora do tunel
  probe?: string; // IP do ping, da versao do jogo escolhida
  noProbe?: string; // por que nao ha IP pra medir
}

const appStartedAt = Date.now();
const connDrops: number[] = [];
const vpnWarned = new Set<string>();
let vpnBusy = false;
let lastVpn: VpnView | undefined;

function showDrops(): void {
  const h = (Date.now() - appStartedAt) / 3600000;
  const rate = h >= 0.25 ? ` (${(connDrops.length / h).toFixed(1)}/h)` : "";
  const last = connDrops.length ? `, a última às ${new Date(connDrops[connDrops.length - 1]).toLocaleTimeString()}` : "";
  $("vpn-drops").textContent = `${connDrops.length} desde que o app abriu${rate}${last}`;
}

function showVpn(v: VpnView): void {
  lastVpn = v;
  const on = v.service === "running";
  const pill = $("vpn-status");
  pill.textContent = !v.wireguard ? "WireGuard não instalado" : on ? "VPN" : v.service === "stopped" ? "VPN parada" : "direta";
  pill.className = "pill bg-ink-600 " + (on ? "text-ok" : v.wireguard ? "text-muted" : "text-warn");
  $("vpn-ips").textContent = v.ips.length ? v.ips.join(", ") : "-";
  ($("btn-vpn-on") as HTMLButtonElement).textContent = on ? "Atualizar IPs" : "Ligar VPN";
  const miss = $("vpn-missing");
  miss.classList.toggle("hidden", !(on && v.missing.length));
  miss.textContent = on && v.missing.length ? `o jogo está usando ${v.missing.join(", ")} fora do túnel: clique em Atualizar IPs` : "";
  showDrops();
}

async function refreshVpn(): Promise<void> {
  try {
    const v = await window.sro.vpnStatus();
    showVpn(v);
    // Servidor novo (outro servidor ou troca de IP) fora do tunel: avisa uma vez.
    for (const ip of v.service === "running" ? v.missing : []) {
      if (vpnWarned.has(ip)) continue;
      vpnWarned.add(ip);
      log(`[vpn] servidor de jogo ${ip} fora do túnel; em Ferramentas, clique em Atualizar IPs.`);
    }
  } catch (e) {
    log("[vpn] status falhou: " + String(e));
  }
}

async function vpnAction(fn: () => Promise<{ ok: boolean; erro?: string }>): Promise<void> {
  if (vpnBusy) return;
  vpnBusy = true;
  try {
    await fn();
    await refreshVpn();
  } finally {
    vpnBusy = false;
  }
}

async function measureVpnPing(): Promise<void> {
  // Servidor de jogo da versao escolhida (o main escolhe: conexao viva do jogo,
  // senao um IP fixo da versao, nunca o center). Le de novo antes de medir.
  await refreshVpn();
  const ip = lastVpn?.probe;
  if (!ip) {
    const why = lastVpn?.noProbe ?? "sem IP do servidor de jogo pra medir";
    $("vpn-ping").textContent = why;
    log(`[vpn] ping: ${why}.`);
    return;
  }
  $("vpn-ping").textContent = `medindo ${ip}...`;
  const r = await window.sro.vpnPing(ip);
  const text = r.avgMs === undefined ? `${ip}: sem resposta` : `${ip}: ${r.avgMs} ms, perda ${r.lossPct ?? "?"}%`;
  $("vpn-ping").textContent = text;
  log(`[vpn] ping ${text}`);
}

// ---- Aba de IA (opcional; so sugere, nao executa) ----

interface AiSettingsUi {
  mode: "manual" | "ai";
  provider: "ollama" | "gemini" | "openrouter" | "groq" | "mistral";
  model: string;
  ollamaUrl: string;
  actions: "off" | "confirm" | "auto";
}
interface AiMsg {
  role: "user" | "assistant";
  text: string;
}
// Acoes pedidas pela IA por mensagem (indice no historico) e o resultado.
const aiActionResults = new Map<string, string>();
let aiActionsMode: "off" | "confirm" | "auto" = "off";
interface AiAppInfo {
  train: { running: boolean; spots: string[]; hpGuardPct?: number; deathLimit?: number };
  activities: string[];
  recentLog: string[];
}

const aiHistory: AiMsg[] = [];
let aiBusy = false;

function aiAppInfo(): AiAppInfo {
  const t = readTrainUi();
  const acts = ["act-train", "act-cont", "act-firm", "act-mainquest", "act-tower", "act-guild", "act-actchest", "act-freebies", "act-qigong"].filter((id) => isChecked(id));
  return {
    train: {
      running: trainRunning,
      spots: (t.spots ?? []).map((s) => `cena ${s.scene} (${Math.round(s.x)}, ${Math.round(s.z)})`),
      hpGuardPct: t.switchLowHp || undefined,
      deathLimit: t.deathLimit,
    },
    activities: acts.map((id) => id.replace("act-", "")),
    recentLog: $("log").innerText.split("\n").slice(0, 25),
  };
}

function readAiUi(): AiSettingsUi {
  return {
    mode: ($("ai-mode-ai") as HTMLInputElement).checked ? "ai" : "manual",
    provider: ($("ai-provider") as HTMLSelectElement).value as AiSettingsUi["provider"],
    model: ($("ai-model") as HTMLInputElement).value.trim(),
    ollamaUrl: ($("ai-ollama") as HTMLInputElement).value.trim(),
    actions: (["off", "confirm", "auto"] as const).find((v) => v === ($("ai-actions") as HTMLSelectElement).value) ?? "off",
  };
}

function showAi(s: AiSettingsUi, hasKey: boolean): void {
  ($(s.mode === "ai" ? "ai-mode-ai" : "ai-mode-manual") as HTMLInputElement).checked = true;
  ($("ai-provider") as HTMLSelectElement).value = s.provider;
  ($("ai-model") as HTMLInputElement).value = s.model;
  ($("ai-ollama") as HTMLInputElement).value = s.ollamaUrl;
  ($("ai-actions") as HTMLSelectElement).value = s.actions;
  aiActionsMode = s.actions;
  ($("ai-key") as HTMLInputElement).placeholder = hasKey ? "chave guardada (criptografada)" : "cole a chave aqui";
  ($("btn-ai-send") as HTMLButtonElement).disabled = s.mode !== "ai";
  $("ai-status").textContent = s.mode === "ai" ? `conectado: ${s.provider} / ${s.model}` : "modo Manual: nenhuma chamada de rede";
}

async function refreshAiSnap(): Promise<void> {
  $("ai-snap").textContent = "lendo...";
  try {
    $("ai-snap").textContent = JSON.stringify(await window.sro.aiSnapshot(aiAppInfo()), null, 2);
  } catch (e) {
    $("ai-snap").textContent = "falhou: " + String(e);
  }
}

function renderAiChat(): void {
  const box = $("ai-chat");
  box.innerHTML = "";
  aiHistory.forEach((m, i) => {
    const div = document.createElement("div");
    div.className = m.role === "user" ? "text-gold" : "text-gray-200";
    div.textContent = (m.role === "user" ? "Você: " : "IA: ") + (m.role === "assistant" ? stripActions(m.text) : m.text);
    div.style.whiteSpace = "pre-wrap";
    box.appendChild(div);
    if (m.role !== "assistant" || aiActionsMode === "off") return;
    parseActions(m.text).forEach((a, j) => {
      const key = `${i}:${j}`;
      const row = document.createElement("div");
      row.className = "flex items-center gap-2 text-xs";
      const done = aiActionResults.get(key);
      if (done) {
        row.textContent = done;
        row.className += " text-muted";
      } else {
        const v = validateAction(a, aiCharLevel);
        const b = document.createElement("button");
        b.className = "btn";
        b.textContent = v.ok ? `Executar: ${v.desc}` : `Recusada: ${v.erro}`;
        b.disabled = !v.ok;
        b.addEventListener("click", () => void runAiAction(key, a));
        row.appendChild(b);
      }
      box.appendChild(row);
    });
  });
  // Esperando a resposta: linha piscando com os segundos (pedido do usuario).
  if (aiBusy) {
    const wait = document.createElement("div");
    wait.id = "ai-wait";
    wait.className = "text-muted animate-pulse";
    wait.textContent = `IA: pensando... ${Math.round((Date.now() - aiBusySince) / 1000)}s`;
    box.appendChild(wait);
  }
  box.scrollTop = box.scrollHeight;
}

let aiCharLevel = 0;
let aiBusySince = 0;

// Para so o loop do Treino (a caca do jogo segue ligada) e sobe de novo com a
// config nova; o Treino so sai andando fora de combate.
async function restartTrain(): Promise<void> {
  if (trainRunning) {
    await window.sro.stopTrain();
    for (let i = 0; i < 20 && trainRunning; i++) await new Promise((r) => setTimeout(r, 1000));
  }
  if (polling && isChecked("act-train") && !trainRunning) void runTrainActivity(true);
}

async function runAiAction(key: string, a: AiAction): Promise<void> {
  if (aiActionResults.has(key)) return;
  aiActionResults.set(key, "executando...");
  renderAiChat();
  const p = await window.sro.player();
  aiCharLevel = p.level ?? aiCharLevel;
  const v = validateAction(a, aiCharLevel);
  let result: string;
  if (!v.ok) {
    result = `recusada: ${v.erro}`;
  } else {
    switch (a.acao) {
      case "trocar_ponto": {
        const ar = v.area!;
        const spot = { scene: ar.scene, x: ar.x, y: ar.y, z: ar.z, range: 200 };
        const rest = trainSpots.filter((s) => s.scene !== spot.scene || Math.hypot(s.x - spot.x, s.z - spot.z) > 30);
        trainSpots = [spot, ...rest].slice(0, 3);
        saveTrainConfig();
        showTrainSpots();
        await restartTrain();
        break;
      }
      case "protecao_hp":
        ($("tr-sw-hp-on") as HTMLInputElement).checked = true;
        ($("tr-sw-hp") as HTMLInputElement).value = String(Math.round(Number(a.pct)));
        saveTrainConfig();
        await restartTrain();
        break;
      case "entrar_time":
        ($("tr-team-on") as HTMLInputElement).checked = a.ligar !== false;
        saveTrainConfig();
        await restartTrain();
        break;
      case "passada_baus":
        try {
          gameStore.setItem("chestNextAt", "0");
        } catch {
          /* sem storage */
        }
        void maybeRunChests();
        break;
      case "continental_agora":
        void runContinentalSafely().then((ok) => setContNext(ok ? CONT_EVERY_MS : CONT_RETRY_MS));
        break;
      case "pausar_na_cidade":
        await window.sro.pauseTrain("pausa pedida pela IA");
        break;
    }
    result = `executado: ${v.desc}`;
  }
  aiActionResults.set(key, result);
  log(`[ia] ${result}`);
  renderAiChat();
}

async function sendAi(): Promise<void> {
  const input = $("ai-input") as HTMLTextAreaElement;
  const text = input.value.trim();
  if (!text || aiBusy) return;
  aiBusy = true;
  aiBusySince = Date.now();
  input.value = "";
  aiHistory.push({ role: "user", text });
  const btn = $("btn-ai-send") as HTMLButtonElement;
  btn.disabled = true;
  btn.textContent = "Aguardando...";
  renderAiChat();
  const tick = window.setInterval(() => {
    const w = document.getElementById("ai-wait");
    if (w) w.textContent = `IA: pensando... ${Math.round((Date.now() - aiBusySince) / 1000)}s`;
  }, 1000);
  try {
    const r = await window.sro.aiChat(aiHistory, aiAppInfo());
    aiHistory.push({ role: "assistant", text: r.ok ? r.text ?? "" : `(erro: ${r.erro ?? "sem resposta"})` });
    const p = await window.sro.player();
    aiCharLevel = p.level ?? aiCharLevel;
  } finally {
    window.clearInterval(tick);
    aiBusy = false;
    btn.disabled = false;
    btn.textContent = "Enviar";
    renderAiChat();
  }
  // Automatico: executa o que a IA pediu (com as mesmas travas).
  if (aiActionsMode === "auto") {
    const i = aiHistory.length - 1;
    const acts = aiHistory[i]?.role === "assistant" ? parseActions(aiHistory[i].text) : [];
    for (let j = 0; j < acts.length; j++) await runAiAction(`${i}:${j}`, acts[j]);
  }
}

async function wireAi(): Promise<void> {
  const v = await window.sro.aiGet();
  showAi(v.settings, v.hasKey);
  // Sugestoes do campo Modelo: a lista do provedor salvo (Ollama ou API).
  const loadModels = async () => {
    const models = await window.sro.aiModels();
    $("ai-models").innerHTML = models.map((m) => `<option value="${m.replace(/"/g, "")}"></option>`).join("");
  };
  void loadModels();
  const save = async (key?: string) => {
    const r = await window.sro.aiSet(readAiUi(), key);
    if (!r.ok || !r.settings) {
      $("ai-status").textContent = "nao salvou: " + (r.erro ?? "erro");
      return;
    }
    showAi(r.settings, !!r.hasKey);
    ($("ai-key") as HTMLInputElement).value = "";
    void loadModels();
    log(`[ia] config salva (${r.settings.mode === "ai" ? `${r.settings.provider} / ${r.settings.model}` : "Manual"}).`);
  };
  $("btn-ai-save").addEventListener("click", () => void save(($("ai-key") as HTMLInputElement).value.trim() || undefined));
  $("btn-ai-delkey").addEventListener("click", () => void save(""));
  $("btn-ai-snap").addEventListener("click", () => void refreshAiSnap());
  // Trocou o provedor: o modelo do outro nao serve (vazio = o padrao do novo); a
  // lista de sugestoes volta depois de Salvar (e a do provedor salvo).
  $("ai-provider").addEventListener("change", () => {
    ($("ai-model") as HTMLInputElement).value = "";
    $("ai-models").innerHTML = "";
  });
  void wireCred();
  void wireTelegram();
  void wireWebPanel();
  $("btn-sell-now").addEventListener("click", async () => {
    log("venda do lixo: vendendo...");
    const freed = await window.sro.sellJunk().catch(() => 0);
    if (!freed) log("venda do lixo: nada da lista na mochila.");
  });
  $("btn-hist").addEventListener("click", () => void refreshHistory());
  $("hist-hours").addEventListener("change", () => void refreshHistory());
  void refreshHistory();
  $("btn-ai-send").addEventListener("click", () => void sendAi());
  $("ai-input").addEventListener("keydown", (e) => {
    const k = e as KeyboardEvent;
    if (k.key === "Enter" && !k.shiftKey) {
      k.preventDefault();
      void sendAi();
    }
  });
}

async function testSettingsUi(): Promise<void> {
  $("st-result").textContent = "testando...";
  const r = await window.sro.testSettings();
  $("st-result").textContent = r.map((c) => `${c.ok ? "[ok]   " : "[falha]"} ${c.name}: ${c.detail}`).join("\n");
  log(r.every((c) => c.ok) ? "conexao ok." : "conexao com problema: " + r.filter((c) => !c.ok).map((c) => c.name).join(", "));
}

// ---- Config do Firm ----

interface FirmUiConfig {
  stopAfter: number;
  maxQuality: number;
  allowItems: number[];
  askHelp: boolean;
  allowTeleport: boolean;
  reroll?: boolean;
  rerollTarget?: number;
}

const FIRM_DEFAULT: FirmUiConfig = { stopAfter: 3, maxQuality: 2, allowItems: [], askHelp: true, allowTeleport: true };

function readFirmUi(): FirmUiConfig {
  const n = (id: string, d: number) => {
    const v = parseInt(($(id) as HTMLInputElement).value, 10);
    return Number.isFinite(v) && v >= 0 ? v : d;
  };
  const items = ($("fm-allow") as HTMLInputElement).value.split(",").map((x) => parseInt(x.trim(), 10))
    .filter((x) => Number.isFinite(x) && x > 0);
  return {
    stopAfter: n("fm-stop", FIRM_DEFAULT.stopAfter),
    maxQuality: n("fm-quality", FIRM_DEFAULT.maxQuality),
    allowItems: items,
    askHelp: ($("fm-help") as HTMLInputElement).checked,
    allowTeleport: ($("fm-teleport") as HTMLInputElement).checked,
    reroll: ($("fm-reroll") as HTMLInputElement).checked,
    rerollTarget: n("fm-reroll-target", 3),
  };
}

function applyFirmUi(c: FirmUiConfig): void {
  ($("fm-stop") as HTMLInputElement).value = String(c.stopAfter);
  ($("fm-quality") as HTMLInputElement).value = String(c.maxQuality);
  ($("fm-allow") as HTMLInputElement).value = c.allowItems.join(", ");
  ($("fm-help") as HTMLInputElement).checked = c.askHelp;
  ($("fm-teleport") as HTMLInputElement).checked = c.allowTeleport;
  ($("fm-reroll") as HTMLInputElement).checked = !!c.reroll;
  ($("fm-reroll-target") as HTMLSelectElement).value = String(c.rerollTarget ?? 3);
}

function loadFirmConfig(): FirmUiConfig {
  try {
    const raw = gameStore.getItem("firmConfig");
    if (raw) return { ...FIRM_DEFAULT, ...JSON.parse(raw) };
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { ...FIRM_DEFAULT };
}

function saveFirmConfig(): void {
  try {
    gameStore.setItem("firmConfig", JSON.stringify(readFirmUi()));
  } catch {
    /* ignora */
  }
}

function setFirmStatus(text: string, cls: string): void {
  const el = $("fm-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

// Roda o Firm uma vez (ate a meta do dia ou acabar o que entregar).
async function runFirmActivityInner(): Promise<boolean> {
  log("atividade Firm ativa: rodando...");
  setFirmStatus("rodando", "bg-ink-600 text-warn");
  const r = await window.sro.runFirm(readFirmUi());
  if (r.ok) {
    setFirmStatus("concluido", "bg-ink-600 text-ok");
    log(`Firm concluido (${r.submitted ?? 0} entregue(s) nesta passada).`);
  } else if (r.erro === "parado") {
    setFirmStatus("parado", "bg-ink-600 text-muted");
  } else {
    setFirmStatus("falhou", "bg-ink-600 text-danger");
    log("firm falhou: " + (r.erro ?? "erro"));
  }
  return r.ok;
}

// ---- Missao principal ----

interface MainQuestUiConfig {
  allowTeleport: boolean;
  hunt: boolean;
  maxQuests: number;
}

const MAIN_QUEST_DEFAULT: MainQuestUiConfig = { allowTeleport: true, hunt: true, maxQuests: 0 };

function readMainQuestUi(): MainQuestUiConfig {
  const max = parseInt(($("mq-max") as HTMLInputElement).value, 10);
  return {
    allowTeleport: ($("mq-teleport") as HTMLInputElement).checked,
    hunt: ($("mq-hunt") as HTMLInputElement).checked,
    maxQuests: Number.isFinite(max) && max >= 0 ? max : MAIN_QUEST_DEFAULT.maxQuests,
  };
}

function applyMainQuestUi(c: MainQuestUiConfig): void {
  ($("mq-teleport") as HTMLInputElement).checked = c.allowTeleport;
  ($("mq-hunt") as HTMLInputElement).checked = c.hunt;
  ($("mq-max") as HTMLInputElement).value = String(c.maxQuests);
}

function loadMainQuestConfig(): MainQuestUiConfig {
  try {
    const raw = gameStore.getItem("mainQuestConfig");
    if (raw) return { ...MAIN_QUEST_DEFAULT, ...JSON.parse(raw) };
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { ...MAIN_QUEST_DEFAULT };
}

function saveMainQuestConfig(): void {
  try {
    gameStore.setItem("mainQuestConfig", JSON.stringify(readMainQuestUi()));
  } catch {
    /* ignora */
  }
}

function setMainQuestStatus(text: string, cls: string): void {
  const el = $("mq-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

// Uma passada so por vez (Iniciar bot e o toggle podem cair juntos).
let mqBusy = false;

// Segue a linha principal ate acabar, pedir nivel, falhar ou dar 1 h.
async function runMainQuestActivityInner(): Promise<boolean> {
  if (mqBusy) return false;
  mqBusy = true;
  try {
    log("atividade Missao principal ativa: rodando...");
    setMainQuestStatus("rodando", "bg-ink-600 text-warn");
    const r = await window.sro.runMainQuest(readMainQuestUi());
    if (r.ok) {
      setMainQuestStatus("concluido", "bg-ink-600 text-ok");
      log(`Missao principal concluida (${r.completed ?? 0} entregue(s) nesta passada).`);
    } else if (r.erro === "parado") {
      setMainQuestStatus("parado", "bg-ink-600 text-muted");
    } else {
      setMainQuestStatus("falhou", "bg-ink-600 text-danger");
      log("missao principal falhou: " + (r.erro ?? "erro"));
    }
    return r.ok;
  } finally {
    mqBusy = false;
  }
}

// ---- Config do Guild utilities ----

interface GuildUiConfig {
  signIn: "off" | "normal" | "luxury";
  chests: boolean;
  salary: boolean;
  redPacket: boolean;
  storeWeekly?: boolean; // gasta contribuicao: desligado numa instalacao nova
}

const GUILD_DEFAULT: GuildUiConfig = { signIn: "normal", chests: true, salary: true, redPacket: true, storeWeekly: false };

function readGuildUi(): GuildUiConfig {
  const v = ($("gu-signin") as HTMLSelectElement).value;
  return {
    signIn: v === "luxury" || v === "off" ? v : "normal",
    chests: ($("gu-chests") as HTMLInputElement).checked,
    salary: ($("gu-salary") as HTMLInputElement).checked,
    redPacket: ($("gu-red") as HTMLInputElement).checked,
    storeWeekly: ($("gu-store") as HTMLInputElement).checked,
  };
}

function applyGuildUi(c: GuildUiConfig): void {
  ($("gu-signin") as HTMLSelectElement).value = c.signIn;
  ($("gu-chests") as HTMLInputElement).checked = c.chests;
  ($("gu-salary") as HTMLInputElement).checked = c.salary;
  ($("gu-red") as HTMLInputElement).checked = c.redPacket;
  ($("gu-store") as HTMLInputElement).checked = !!c.storeWeekly;
}

function loadGuildConfig(): GuildUiConfig {
  try {
    const raw = gameStore.getItem("guildConfig");
    if (raw) return { ...GUILD_DEFAULT, ...JSON.parse(raw) };
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { ...GUILD_DEFAULT };
}

function saveGuildConfig(): void {
  try {
    gameStore.setItem("guildConfig", JSON.stringify(readGuildUi()));
  } catch {
    /* ignora */
  }
}

function setGuildStatus(text: string, cls: string): void {
  const el = $("gu-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

// Roda o Guild utilities uma vez (sign-in, baus, salario).
async function runGuildActivityInner(): Promise<boolean> {
  log("atividade Guild utilities ativa: rodando...");
  setGuildStatus("rodando", "bg-ink-600 text-warn");
  const r = await window.sro.runGuild(readGuildUi());
  if (r.ok) {
    setGuildStatus("concluido", "bg-ink-600 text-ok");
    log(`Guild utilities concluido (${r.done ?? 0} acao(oes)).`);
  } else if (r.erro === "parado") {
    setGuildStatus("parado", "bg-ink-600 text-muted");
  } else {
    setGuildStatus("falhou", "bg-ink-600 text-danger");
    log("guild utilities falhou: " + (r.erro ?? "erro"));
  }
  return r.ok;
}

// ---- Guild Boss ----

interface GuildBossUiConfig {
  enabled: boolean;
  buffs: number;
  dodgeSupreme: boolean;
  autoFight: boolean;
  maxDeaths: number;
  berserk: boolean;
}

function readGuildBossUi(): GuildBossUiConfig {
  return {
    enabled: isChecked("act-guildboss"),
    buffs: Number(($("gb-buffs") as HTMLSelectElement)?.value ?? "0") || 0,
    dodgeSupreme: isChecked("gb-dodge"),
    autoFight: true,
    maxDeaths: Number(($("gb-max-deaths") as HTMLSelectElement)?.value ?? "3") || 0,
    berserk: isChecked("gb-berserk"),
  };
}

function saveGuildBossConfig(): void {
  try {
    gameStore.setItem("guildBossConfig", JSON.stringify(readGuildBossUi()));
  } catch {
    /* ignora */
  }
}

function loadGuildBossConfig(): void {
  try {
    const raw = gameStore.getItem("guildBossConfig");
    if (!raw) return;
    const c = JSON.parse(raw) as Partial<GuildBossUiConfig>;
    // O goldBuffsMax antigo (padrao 5) nunca comprou nada: fica de fora, o buff so
    // liga escolhido no card.
    if (typeof c.buffs === "number") {
      const sel = $("gb-buffs") as HTMLSelectElement;
      if (sel) sel.value = String(c.buffs);
    }
    if (typeof c.dodgeSupreme === "boolean") {
      const chk = $("gb-dodge") as HTMLInputElement;
      if (chk) chk.checked = c.dodgeSupreme;
    }
    // Config salva antes da opcao fica no padrao do card (3).
    if (typeof c.berserk === "boolean") {
      const chk = $("gb-berserk") as HTMLInputElement;
      if (chk) chk.checked = c.berserk;
    }
    if (typeof c.maxDeaths === "number") {
      const sel = $("gb-max-deaths") as HTMLSelectElement;
      if (sel) sel.value = String(c.maxDeaths);
    }
  } catch {
    /* ignora */
  }
}

function setGbStatus(text: string, cls: string): void {
  const el = $("gb-status");
  if (el) {
    el.textContent = text;
    el.className = "pill " + cls;
  }
}

async function runGuildBossActivityInner(): Promise<boolean> {
  log("atividade Guild Boss ativa: rodando...");
  setGbStatus("rodando", "bg-ink-600 text-warn");
  const r = await window.sro.runGuildBoss(readGuildBossUi());
  if (r.ok) {
    setGbStatus("concluido", "bg-ink-600 text-ok");
    log("Guild Boss concluido.");
  } else if (r.erro === "fechado") {
    setGbStatus("aguardando abertura", "bg-ink-600 text-muted");
  } else if (r.erro === "parado") {
    setGbStatus("parado", "bg-ink-600 text-muted");
    log("Guild Boss parado.");
  } else {
    setGbStatus("falhou", "bg-ink-600 text-danger");
    log("Guild Boss falhou: " + (r.erro ?? "erro"));
  }
  return r.ok;
}

// ---- Sekhmet War (World Boss) ----

interface SekhmetUiConfig {
  buffs: number;
  autoFight: boolean;
}

function readSekhmetUi(): SekhmetUiConfig {
  return { buffs: Number(($("sw-buffs") as HTMLSelectElement)?.value ?? "0") || 0, autoFight: true };
}

function saveSekhmetConfig(): void {
  try {
    gameStore.setItem("sekhmetConfig", JSON.stringify(readSekhmetUi()));
  } catch {
    /* ignora */
  }
}

function loadSekhmetConfig(): void {
  try {
    const raw = gameStore.getItem("sekhmetConfig");
    if (!raw) return;
    const c = JSON.parse(raw) as Partial<SekhmetUiConfig>;
    const sel = $("sw-buffs") as HTMLSelectElement;
    if (sel && typeof c.buffs === "number") sel.value = String(c.buffs);
  } catch {
    /* ignora */
  }
}

function setSwStatus(text: string, cls: string): void {
  const el = $("sw-status");
  if (el) {
    el.textContent = text;
    el.className = "pill " + cls;
  }
}

async function runSekhmetActivityInner(): Promise<boolean> {
  log("atividade Sekhmet War ativa: rodando...");
  setSwStatus("rodando", "bg-ink-600 text-warn");
  const r = await window.sro.runSekhmet(readSekhmetUi());
  if (r.ok) {
    setSwStatus("concluido", "bg-ink-600 text-ok");
    log("Sekhmet War concluida.");
  } else if (r.erro === "fechado") {
    setSwStatus("aguardando abertura", "bg-ink-600 text-muted");
  } else if (r.erro === "parado") {
    setSwStatus("parado", "bg-ink-600 text-muted");
    log("Sekhmet War parada.");
  } else {
    setSwStatus("falhou", "bg-ink-600 text-danger");
    log("Sekhmet War falhou: " + (r.erro ?? "erro"));
  }
  return r.ok;
}

// ---- Horse Racing ----

function setHrStatus(text: string, cls: string): void {
  const el = $("hr-status");
  if (el) {
    el.textContent = text;
    el.className = "pill " + cls;
  }
}

async function runHorseRaceActivityInner(): Promise<boolean> {
  log("atividade Horse Racing ativa: rodando...");
  setHrStatus("rodando", "bg-ink-600 text-warn");
  const r = await window.sro.runHorseRace({ autoPlay: true });
  if (r.ok) {
    setHrStatus("concluido", "bg-ink-600 text-ok");
    log("Horse Racing concluido.");
  } else if (r.erro === "fechado") {
    setHrStatus("aguardando abertura", "bg-ink-600 text-muted");
  } else if (r.erro === "parado") {
    setHrStatus("parado", "bg-ink-600 text-muted");
    log("Horse Racing parado.");
  } else {
    setHrStatus("falhou", "bg-ink-600 text-danger");
    log("Horse Racing falhou: " + (r.erro ?? "erro"));
  }
  return r.ok;
}

// ---- Album de Cards ----

interface CardSurplusUi {
  cardId: number;
  name?: string;
  groupId: number;
  quality: string;
  owned: number;
  neededTotal: number;
  surplus: number;
}

interface CardAlbumUiConfig {
  activateSets: boolean;
  upgradeStars: boolean;
  breakDuplicates: boolean;
  allowedQualities: string[];
  targetGroupId?: number;
}

const CARDALBUM_DEFAULT: CardAlbumUiConfig = {
  activateSets: true,
  upgradeStars: true,
  breakDuplicates: false,
  allowedQualities: ["normal", "blue"],
  targetGroupId: 0,
};

const CARD_QUALITY_ELS: [string, string][] = [
  ["ca-q-normal", "normal"],
  ["ca-q-blue", "blue"],
  ["ca-q-purple", "purple"],
  ["ca-q-gold", "gold"],
  ["ca-q-red", "red"],
];

function readCardAlbumUi(): CardAlbumUiConfig {
  const allowedQualities = CARD_QUALITY_ELS.filter(([id]) => ($(id) as HTMLInputElement).checked).map(([, q]) => q);
  const g = parseInt(($( "ca-group" ) as HTMLSelectElement).value, 10);
  return {
    activateSets: ($("ca-activate") as HTMLInputElement).checked,
    upgradeStars: ($("ca-upgrade") as HTMLInputElement).checked,
    breakDuplicates: ($("ca-break") as HTMLInputElement).checked,
    allowedQualities,
    targetGroupId: Number.isFinite(g) && g > 0 ? g : undefined,
  };
}

function applyCardAlbumUi(c: CardAlbumUiConfig): void {
  ($("ca-activate") as HTMLInputElement).checked = c.activateSets;
  ($("ca-upgrade") as HTMLInputElement).checked = c.upgradeStars;
  ($("ca-break") as HTMLInputElement).checked = c.breakDuplicates;
  const qset = new Set(c.allowedQualities ?? CARDALBUM_DEFAULT.allowedQualities);
  for (const [id, q] of CARD_QUALITY_ELS) ($ (id) as HTMLInputElement).checked = qset.has(q);
  ($("ca-group") as HTMLSelectElement).value = String(c.targetGroupId ?? 0);
}

function loadCardAlbumConfig(): CardAlbumUiConfig {
  try {
    const raw = gameStore.getItem("cardAlbumConfig");
    if (raw) return { ...CARDALBUM_DEFAULT, ...JSON.parse(raw) };
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { ...CARDALBUM_DEFAULT };
}

function saveCardAlbumConfig(): void {
  try {
    gameStore.setItem("cardAlbumConfig", JSON.stringify(readCardAlbumUi()));
  } catch {
    /* ignora */
  }
}

function setCardAlbumStatus(text: string, cls: string): void {
  const el = $("ca-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

const CARDALBUM_EVERY_MS = 30 * 60 * 1000;
const CARDALBUM_RETRY_MS = 5 * 60 * 1000;
let cardAlbumNextAt = 0;
let cardAlbumBusy = false;

async function previewCardAlbumUi(): Promise<void> {
  if (cardAlbumBusy) return;
  cardAlbumBusy = true;
  const box = $("ca-preview");
  setCardAlbumStatus("analisando", "bg-ink-600 text-warn");
  try {
    const r = await window.sro.previewCardAlbum(readCardAlbumUi());
    if (!r.ok) {
      setCardAlbumStatus("falhou", "bg-ink-600 text-danger");
      log("cards: analise falhou: " + (r.erro ?? "erro"));
      return;
    }
    setCardAlbumStatus("pronto", "bg-ink-600 text-ok");
    const lines: string[] = [];
    for (const g of r.groups ?? []) {
      lines.push(`Grupo ${g.groupId} (${g.name ?? "-"}): ${g.currentStar}* / ${g.maxStar}* | ${g.actionNum}/${g.totalSets} combinacoes`);
    }
    const surplus = r.surplus ?? [];
    lines.push("");
    lines.push(`Prontas: ${r.readySets ?? 0} combinacao(oes), ${r.upgradeGroups ?? 0} upgrade(s) de estrela`);
    if (!surplus.length) {
      lines.push("Sobras seguras pra quebrar nas raridades marcadas: nenhuma.");
    } else {
      lines.push(`Sobras seguras (${surplus.length} tipo(s)):`);
      for (const s of surplus) {
        lines.push(`  +${s.surplus}x ${s.name ?? `card ${s.cardId}`} (${s.cardId}, ${s.quality}) [tem ${s.owned}, precisa ${s.neededTotal}]`);
      }
    }
    box.textContent = lines.join("\n");
    box.classList.remove("hidden");
  } finally {
    cardAlbumBusy = false;
  }
}

async function runCardAlbumActivityInner(): Promise<boolean> {
  log("Album de Cards: executando...");
  setCardAlbumStatus("rodando", "bg-ink-600 text-warn");
  const r = await window.sro.runCardAlbum(readCardAlbumUi());
  if (r.ok) {
    setCardAlbumStatus("concluido", "bg-ink-600 text-ok");
    log(`Album de Cards concluido (${r.activated ?? 0} ativada(s), ${r.upgraded ?? 0} estrela(s), ${r.broken ?? 0} quebrado(s)).`);
  } else if (r.erro === "parado") {
    setCardAlbumStatus("parado", "bg-ink-600 text-muted");
  } else {
    setCardAlbumStatus("falhou", "bg-ink-600 text-danger");
    log("cards falhou: " + (r.erro ?? "erro"));
  }
  return r.ok;
}

async function maybeRunCardAlbum(): Promise<void> {
  if (!polling || !isChecked("act-cards") || cardAlbumBusy || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  if (Date.now() < cardAlbumNextAt) return;
  cardAlbumBusy = true;
  cardAlbumNextAt = Date.now() + CARDALBUM_EVERY_MS;
  try {
    const ok = await runCardAlbumActivity();
    if (!ok) cardAlbumNextAt = Date.now() + CARDALBUM_RETRY_MS;
  } finally {
    cardAlbumBusy = false;
  }
}

let gbBusy = false;
let gbLastRunAt = 0;
// Checagem do Guild Boss num timer proprio (so le o bCanFight e a cena). 5 s:
// em 2026-11-23 ele entrou 42 s depois de abrir; o usuario quer entrar na hora.
const GB_CHECK_MS = 5 * 1000;
let gbWarnedTrain = false;
// O Guild Boss parou o Treino e ainda falta religar.
let gbResumeTrain = false;

// Religa o Treino so com o char fora da arena: em 2026-11-18 o Treino voltou la
// dentro, tirou o char do circulo e ele morreu no golpe do boss a cada 30 s. Ainda
// na arena, a proxima passada do Guild Boss (a cada minuto) cuida e sai dela.
async function resumeTrainAfterGuildBoss(): Promise<void> {
  if (!gbResumeTrain) return;
  if (await window.sro.guildBossInArena().catch(() => false)) {
    log("Guild Boss: o char ainda esta na arena; o Treino volta depois que ele sair.");
    return;
  }
  gbResumeTrain = false;
  if (polling && isChecked("act-train")) resumeTrainLater("do Guild Boss");
}

// Guild Boss e Sekhmet War tem hora marcada e duram 20 a 30 min: abertos, param o
// que estiver rodando (Continental, diarias, Album de Cards) e seguram a fila ate
// o bot entrar. Em 2026-11-23 a Sekhmet abriu 09:30 e o bot so tentou 09:44.
// Le mesmo com o Guild Boss ou a Sekhmet no meio da propria checagem (so leitura):
// em 2026-11-24 sair nesses ticks deixou o portao preso em "Sekhmet War" e a fila
// parada ate reabrir o app (ver controller/eventgate.ts).
let eventGate: EventGate = NO_EVENT;
let eventCheckBusy = false;
let eventExpiredLogged = "";
const eventOpen = (): string => eventHolding(eventGate, Date.now());
async function checkTimedEvents(): Promise<void> {
  if (!polling || watchdogBusy || loggingIn || outOfWorldSince !== 0 || eventCheckBusy) return;
  eventCheckBusy = true;
  try {
    await checkTimedEventsInner();
  } finally {
    eventCheckBusy = false;
  }
}

async function checkTimedEventsInner(): Promise<void> {
  let open = "";
  if (isChecked("act-guildboss") && (await window.sro.guildBossOpen().catch(() => false))) open = "Guild Boss";
  else if (isChecked("act-sekhmet") && activitiesDone()["act-sekhmet"] !== gameDay() && (await window.sro.sekhmetOpen().catch(() => false))) open = "Sekhmet War";
  else if (isChecked("act-horserace") && activitiesDone()["act-horserace"] !== gameDay() && (await window.sro.horseRaceOpen().catch(() => false))) open = "Horse Racing";
  const was = eventGate.name;
  eventGate = nextEventGate(eventGate, open, Date.now());
  const held = eventOpen();
  if (open && !held) {
    const key = `${eventGate.name}:${eventGate.since}`;
    if (eventExpiredLogged !== key) log(`${open} segue aberto na leitura ha ${Math.round(EVENT_GATE_MAX_MS / 60000)} min: liberando a fila de atividades.`);
    eventExpiredLogged = key;
  }
  if (!held || !(activitiesRunning || contBusy)) return;
  if (was !== open) log(`${open} aberto: parando a atividade em andamento pra entrar.`);
  const stops = [window.sro.stopContinental, window.sro.stopCardAlbum, window.sro.stopFirm, window.sro.stopMainQuest, window.sro.stopTower, window.sro.stopGuild];
  await Promise.all(stops.map((f) => f().catch(() => undefined)));
}

// Passada de 1 min: cada atividade roda mesmo se a anterior falhar (antes um erro
// numa delas pulava o resto da fila).
async function runScheduled(): Promise<void> {
  if (eventOpen()) return;
  const steps: [string, () => Promise<void>][] = [
    ["diarias", maybeRunDailies],
    ["Continental", maybeRunContinental],
    ["baus do Continental", maybeRunChests],
    ["baus de atividade", maybeRunActChests],
    ["gratis do dia", maybeRunFreebies],
    ["recompensa do sweep da torre", maybeClaimTowerSweep],
    ["Album de Cards", maybeRunCardAlbum],
    ["Qigong", maybeRequestQigong],
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      log(`agendador: ${name} falhou: ${String(e)}`);
    }
  }
}

async function maybeRunGuildBoss(): Promise<void> {
  if (!polling || !isChecked("act-guildboss") || gbBusy || swBusy || hrBusy || activitiesRunning || contBusy || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  if (Date.now() - gbLastRunAt < GB_CHECK_MS) return;
  gbLastRunAt = Date.now();
  gbBusy = true;
  try {
    // Fechado (quase o dia todo): nao para o Treino nem mexe na party.
    if (!(await window.sro.guildBossOpen().catch(() => false))) {
      setGbStatus("aguardando abertura", "bg-ink-600 text-muted");
      gbWarnedTrain = false;
      return;
    }
    if (trainRunning) {
      if (!(await stopTrainLoop())) {
        if (!gbWarnedTrain) log("Guild Boss aberto, mas o loop do Treino nao parou a tempo; tento de novo em seguida.");
        gbWarnedTrain = true;
        return;
      }
      gbResumeTrain = true;
    }
    log("Guild Boss aberto: entrando.");
    const ok = await runGuildBossActivity();
    if (ok) markDone("act-guildboss");
    // Falhou (Guild Hall, entrada recusada): proxima tentativa em 1 min, nao em 15 s.
    else gbLastRunAt = Date.now() + 60 * 1000 - GB_CHECK_MS;
    await resumeTrainAfterGuildBoss();
  } finally {
    gbBusy = false;
  }
}

let swBusy = false;
let swLastRunAt = 0;
let swWarnedTrain = false;
// A Sekhmet War parou o Treino e ainda falta religar.
let swResumeTrain = false;

// Como no Guild Boss: o Treino so volta com o char fora da arena.
async function resumeTrainAfterSekhmet(): Promise<void> {
  if (!swResumeTrain) return;
  if (await window.sro.sekhmetInArena().catch(() => false)) {
    log("Sekhmet War: o char ainda esta na arena; o Treino volta depois que ele sair.");
    return;
  }
  swResumeTrain = false;
  if (polling && isChecked("act-train")) resumeTrainLater("da Sekhmet War");
}

// Uma vez por dia do jogo: o evento fica aberto 30 min e, saindo antes do fim, o
// bot entraria de novo.
async function maybeRunSekhmet(): Promise<void> {
  if (!polling || !isChecked("act-sekhmet") || swBusy || gbBusy || hrBusy || activitiesRunning || contBusy || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  if (Date.now() - swLastRunAt < GB_CHECK_MS) return;
  swLastRunAt = Date.now();
  swBusy = true;
  try {
    await resumeTrainAfterSekhmet();
    if (activitiesDone()["act-sekhmet"] === gameDay()) return;
    if (!(await window.sro.sekhmetOpen().catch(() => false))) {
      setSwStatus("aguardando abertura", "bg-ink-600 text-muted");
      swWarnedTrain = false;
      return;
    }
    if (trainRunning) {
      if (!(await stopTrainLoop())) {
        if (!swWarnedTrain) log("Sekhmet War aberta, mas o loop do Treino nao parou a tempo; tento de novo em seguida.");
        swWarnedTrain = true;
        return;
      }
      swResumeTrain = true;
    }
    log("Sekhmet War aberta: entrando.");
    const ok = await runSekhmetActivity();
    if (ok) markDone("act-sekhmet");
    // Falhou (entrada recusada): proxima tentativa em 1 min, nao em 15 s.
    else swLastRunAt = Date.now() + 60 * 1000 - GB_CHECK_MS;
    await resumeTrainAfterSekhmet();
  } finally {
    swBusy = false;
  }
}

let hrBusy = false;
let hrLastRunAt = 0;
let hrWarnedTrain = false;
// O Horse Racing parou o Treino e ainda falta religar.
let hrResumeTrain = false;

async function resumeTrainAfterHorseRace(): Promise<void> {
  if (!hrResumeTrain) return;
  if (await window.sro.horseRaceInScene().catch(() => false)) {
    log("Horse Racing: o char ainda esta na cena da corrida; o Treino volta depois que ele sair.");
    return;
  }
  hrResumeTrain = false;
  if (polling && isChecked("act-train")) resumeTrainLater("do Horse Racing");
}

// Uma vez por dia do jogo (seg, qua e sex; DayCountMax 1).
async function maybeRunHorseRace(): Promise<void> {
  if (!polling || !isChecked("act-horserace") || hrBusy || swBusy || gbBusy || activitiesRunning || contBusy || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  if (Date.now() - hrLastRunAt < GB_CHECK_MS) return;
  hrLastRunAt = Date.now();
  hrBusy = true;
  try {
    await resumeTrainAfterHorseRace();
    if (activitiesDone()["act-horserace"] === gameDay()) return;
    if (!(await window.sro.horseRaceOpen().catch(() => false))) {
      setHrStatus("aguardando abertura", "bg-ink-600 text-muted");
      hrWarnedTrain = false;
      return;
    }
    if (trainRunning) {
      if (!(await stopTrainLoop())) {
        if (!hrWarnedTrain) log("Horse Racing aberto, mas o loop do Treino nao parou a tempo; tento de novo em seguida.");
        hrWarnedTrain = true;
        return;
      }
      hrResumeTrain = true;
    }
    log("Horse Racing aberto: entrando.");
    const ok = await runHorseRaceActivity();
    if (ok) markDone("act-horserace");
    else hrLastRunAt = Date.now() + 60 * 1000 - GB_CHECK_MS;
    await resumeTrainAfterHorseRace();
  } finally {
    hrBusy = false;
  }
}

// ---- Baus de atividade diaria ----

// Confere a cada 15 min com o bot rodando: os pontos vem do Firm, da Tower e do
// sign-in e zeram na virada (18:00), entao rodar so uma vez por dia perderia os
// baus. So metodo: roda com o Treino cacando, sem pausar.
const ACT_CHEST_EVERY_MS = 15 * 60 * 1000;
const ACT_CHEST_RETRY_MS = 5 * 60 * 1000;
let actChestNextAt = 0;
let actChestBusy = false;
let actChestLast = "";

function setActChestStatus(text: string, cls: string): void {
  const el = $("ac-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

async function maybeRunActChests(): Promise<void> {
  if (!polling || !isChecked("act-actchest") || actChestBusy || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  if (Date.now() < actChestNextAt) return;
  actChestBusy = true;
  actChestNextAt = Date.now() + ACT_CHEST_EVERY_MS;
  try {
    const r = await window.sro.runActChests();
    if (r.ok) {
      setActChestStatus("concluido", "bg-ink-600 text-ok");
      // So loga quando pegou algo ou o resumo mudou (a cada 15 min seria ruido).
      const line = `baus de atividade: ${r.reason ?? "nada a fazer"}.`;
      if ((r.done ?? 0) > 0 || line !== actChestLast) log(line);
      actChestLast = line;
    } else {
      setActChestStatus("falhou", "bg-ink-600 text-danger");
      log("baus de atividade: " + (r.erro ?? "erro"));
      actChestNextAt = Date.now() + ACT_CHEST_RETRY_MS;
    }
  } finally {
    actChestBusy = false;
  }
}

// ---- Gratis do dia ----

// Confere a cada 30 min com o bot rodando: o diario renova na virada (18:00), o
// semanal e o mensal na deles. Na janela do Lucky Money (09:00 as 11:15 em Brasilia)
// a cada 5 min, pros red envelopes da guilda. So metodo: roda com o Treino cacando.
const FREEBIES_EVERY_MS = 30 * 60 * 1000;
const FREEBIES_LUCKY_EVERY_MS = 5 * 60 * 1000;
let freebiesLastAt = 0;
const FREEBIES_RETRY_MS = 5 * 60 * 1000;
let freebiesNextAt = 0;
let freebiesBusy = false;
let freebiesLast = "";

function setFreebiesStatus(text: string, cls: string): void {
  const el = $("fb-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

// O sweep da torre e por tempo: o ciclo das 18:00 manda e fecha, e horas depois o
// jogo abre sozinho o dialogo com o resultado. Confere a cada 10 min e pega a
// recompensa na hora, em vez de deixar o dialogo na tela ate o ciclo seguinte.
const TOWER_CLAIM_EVERY_MS = 10 * 60 * 1000;
let towerClaimAt = 0;
let towerClaimBusy = false;

async function maybeClaimTowerSweep(): Promise<void> {
  if (!polling || !isChecked("act-tower") || towerClaimBusy || activitiesRunning || contBusy || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  if (!readTowerUi().sweep) return;
  const now = Date.now();
  if (now < towerClaimAt) return;
  towerClaimAt = now + TOWER_CLAIM_EVERY_MS;
  towerClaimBusy = true;
  try {
    const r = await window.sro.claimTowerSweep(towerRunCfg());
    // "parado" e o Parar bot (ou a Tower desmarcada): o main ja logou.
    if (!r.ok && r.erro !== "parado") log("recompensa do sweep da torre falhou: " + (r.erro ?? "erro"));
  } finally {
    towerClaimBusy = false;
  }
}

async function maybeRunFreebies(): Promise<void> {
  if (!polling || !isChecked("act-freebies") || freebiesBusy || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  const now = Date.now();
  if (now < freebiesNextAt && !(luckyMoneyWindow(now) && now - freebiesLastAt >= FREEBIES_LUCKY_EVERY_MS)) return;
  freebiesBusy = true;
  freebiesLastAt = now;
  freebiesNextAt = now + FREEBIES_EVERY_MS;
  try {
    const r = await window.sro.runFreebies(isChecked("fb-donate"));
    if (r.ok) {
      setFreebiesStatus("concluido", "bg-ink-600 text-ok");
      // So loga quando pegou algo ou o resumo mudou.
      const line = `gratis do dia: ${r.reason ?? "nada a fazer"}.`;
      if ((r.done ?? 0) > 0 || line !== freebiesLast) log(line);
      freebiesLast = line;
    } else {
      setFreebiesStatus("falhou", "bg-ink-600 text-danger");
      log("gratis do dia: " + (r.erro ?? "erro"));
      freebiesNextAt = Date.now() + FREEBIES_RETRY_MS;
    }
  } finally {
    freebiesBusy = false;
  }
}

// ---- Qigong ----

interface QigongUiConfig {
  request: boolean;
  accept: boolean;
}

const QIGONG_DEFAULT: QigongUiConfig = { request: true, accept: true };

function readQigongUi(): QigongUiConfig {
  return { request: ($("qg-request") as HTMLInputElement).checked, accept: ($("qg-accept") as HTMLInputElement).checked };
}

function applyQigongUi(c: QigongUiConfig): void {
  ($("qg-request") as HTMLInputElement).checked = c.request;
  ($("qg-accept") as HTMLInputElement).checked = c.accept;
}

function loadQigongConfig(): QigongUiConfig {
  try {
    const raw = gameStore.getItem("qigongConfig");
    if (raw) return { ...QIGONG_DEFAULT, ...JSON.parse(raw) };
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { ...QIGONG_DEFAULT };
}

function saveQigongConfig(): void {
  try {
    gameStore.setItem("qigongConfig", JSON.stringify(readQigongUi()));
  } catch {
    /* ignora */
  }
}

function setQigongStatus(text: string, cls: string): void {
  const el = $("qg-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

let qigongBusy = false;
let qigongNextAt = 0;
// Nem pede nem aceita com Tower, Guild, Firm ou Continental rodando: aceito, o jogo
// leva o char pra area segura no meio da viagem do Firm (em 2026-11-09 18:01 os
// pedidos sairam junto com ela).
// Com o Guild Boss rodando o Qigong nao entra: ele leva o char pro Guild Hall, e de
// la o jogo nao deixa entrar na arena.
// A missao principal tambem leva o char pelo mapa: mesmo bloqueio.
const qigongBlocked = () => dailyBusy || contBusy || gbBusy || swBusy || hrBusy || mqBusy;

// Aceitar: o convite se recusa sozinho em 15 s, entao confere a cada 4 s. Na mesma
// batida, a rede de seguranca do Guild Hall (char parado la depois de um Qigong).
async function maybeAcceptQigong(): Promise<void> {
  if (!polling || !isChecked("act-qigong") || qigongBusy || qigongBlocked() || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  qigongBusy = true;
  try {
    if (readQigongUi().accept) {
      const r = await window.sro.qigongAccept();
      if (r.accepted) setQigongStatus("concluido", "bg-ink-600 text-ok");
    }
    await window.sro.guildHallCheck();
  } finally {
    qigongBusy = false;
  }
}

// Pedir: de onde o char estiver (aceito, o jogo leva os dois pra area segura), a
// cada 10 min com o bot rodando. So um pedido por membro a cada 30 min (no main).
async function maybeRequestQigong(): Promise<void> {
  if (!polling || !isChecked("act-qigong") || !readQigongUi().request || qigongBusy || qigongBlocked() || watchdogBusy || loggingIn || outOfWorldSince !== 0) return;
  if (Date.now() < qigongNextAt) return;
  qigongBusy = true;
  qigongNextAt = Date.now() + QIGONG_REQUEST_EVERY_MS;
  try {
    const r = await window.sro.qigongRequest();
    if (r.done > 0) setQigongStatus("concluido", "bg-ink-600 text-ok");
    if (!r.ok) log(`Qigong: pedido nao feito (${r.erro ?? "erro"}).`);
  } finally {
    qigongBusy = false;
  }
}

// ---- Config do Treino ----

interface TrainSpotUi {
  scene: number;
  x: number;
  y: number;
  z: number;
  channel?: number;
  range?: number;
}

interface TrainUiConfig {
  deathLimit: number;
  freshDeaths?: boolean;
  setupPotions: boolean;
  spot?: TrainSpotUi; // config antiga (um ponto so); vira o primeiro da lista
  spots?: TrainSpotUi[];
  switchFewMonsters?: { radius: number; min: number };
  switchDeaths?: number;
  switchLowHp?: number;
  stopLevel?: { level: number; expPct: number };
  stopMinGold?: number;
  home?: TrainSpotUi;
  homeOn?: boolean;
  team?: {
    join: boolean; sameMapOnly: boolean; lead?: boolean; openAutoJoin?: boolean; acceptRequests?: boolean;
    invite?: string[]; acceptFrom?: string[]; acceptFriendsGuild?: boolean; follow?: boolean;
    buffTarget?: BuffTarget;
  };
  booster?: boolean;
  buffDamage?: boolean;
  buffVip?: boolean;
  lure?: boolean;
  berserk?: boolean;
  devil?: boolean;
  autoSkills?: boolean;
  sellJunk?: boolean;
  avoidPlayers?: boolean;
  reviveScroll?: boolean;
  monsterFilter?: MonsterFilterConfig;
}

// Pontos e cidade nao tem campo proprio: ficam aqui e no localStorage.
let trainSpots: TrainSpotUi[] = [];
let trainHome: TrainSpotUi | undefined;
// Especies ignoradas pelo filtro de monstros (escolhidas em "Ver monstros por perto").
let filterSpecies: IgnoredSpecies[] = [];
const FILTER_CATEGORIES: [MonsterCategory, string][] = [["monster", "tr-flt-monster"], ["elite", "tr-flt-elite"], ["boss", "tr-flt-boss"]];

function readMonsterFilterUi(): MonsterFilterConfig | undefined {
  const categories = FILTER_CATEGORIES.filter(([, id]) => checked(id)).map(([c]) => c);
  if (!categories.length && !filterSpecies.length) return undefined;
  return { categories, species: [...filterSpecies] };
}

function showFilterSpecies(): void {
  const box = $("tr-flt-species");
  box.textContent = "";
  if (!filterSpecies.length) {
    const none = document.createElement("div");
    none.className = "text-xs text-gray-400";
    none.textContent = "nenhuma";
    box.append(none);
  }
  filterSpecies.forEach((sp, i) => {
    const row = document.createElement("div");
    row.className = "flex items-center gap-2 text-xs text-gray-300";
    const label = document.createElement("span");
    label.className = "flex-1";
    label.textContent = `${sp.name || "sem nome"} (especie ${sp.id})`;
    const del = document.createElement("button");
    del.className = "btn";
    del.textContent = "remover";
    del.addEventListener("click", () => {
      filterSpecies.splice(i, 1);
      saveTrainConfig();
      showFilterSpecies();
    });
    row.append(label, del);
    box.append(row);
  });
}

// Le os monstros em volta (ENTS) e lista as especies com um botao pra ignorar.
async function showNearbySpecies(): Promise<void> {
  const msg = $("tr-flt-near-msg");
  const box = $("tr-flt-near");
  box.textContent = "";
  msg.textContent = "lendo...";
  const v = await window.sro.ents().catch(() => null);
  if (!v) {
    msg.textContent = "sem leitura (jogo aberto, engine injetado e char em mundo?)";
    return;
  }
  const list = nearbySpecies(v.ents);
  if (!list.length) {
    const monsters = v.ents.some((e) => e.kind === "monster" || e.kind === "elite" || e.kind === "boss");
    msg.textContent = monsters ? "o engine instalado nao manda a especie: reinjete o engine" : "nenhum monstro por perto";
    return;
  }
  msg.textContent = `${list.length} especie(s) a ate 120 m`;
  for (const sp of list) {
    const row = document.createElement("div");
    row.className = "flex items-center gap-2 text-xs text-gray-300";
    const label = document.createElement("span");
    label.className = "flex-1";
    label.textContent = `${sp.name || "sem nome"} Lv.${sp.level}, HP ${sp.maxHp} (${CATEGORY_LABEL[sp.kind]}, ${sp.count} por perto)`;
    const add = document.createElement("button");
    add.className = "btn";
    const already = filterSpecies.some((f) => f.id === sp.id);
    add.textContent = already ? "ignorada" : "ignorar";
    add.disabled = already;
    add.addEventListener("click", () => {
      if (filterSpecies.some((f) => f.id === sp.id)) return;
      filterSpecies.push({ id: sp.id, name: `${sp.name} (HP ${sp.maxHp})` });
      saveTrainConfig();
      showFilterSpecies();
      add.textContent = "ignorada";
      add.disabled = true;
    });
    row.append(label, add);
    box.append(row);
  }
}

function intOf(id: string, d: number): number {
  const v = parseInt(($(id) as HTMLInputElement).value, 10);
  return Number.isFinite(v) ? v : d;
}

function checked(id: string): boolean {
  return ($(id) as HTMLInputElement).checked;
}

// Alvo do buff de skill na party; vazio deixa a opcao do jogo como esta.
function buffTargetOf(v: string): BuffTarget | undefined {
  return v === "leader" || v === "member" || v === "self" ? v : undefined;
}

// Nomes de personagem separados por virgula (convite de time).
function nameList(id: string): string[] {
  return parseNames(($(id) as HTMLInputElement).value);
}

function readTrainUi(): TrainUiConfig {
  const deaths = intOf("tr-deaths", 0);
  const homeOn = checked("tr-home-on");
  return {
    deathLimit: deaths > 0 ? deaths : 0,
    setupPotions: checked("tr-potions"),
    spots: trainSpots,
    switchFewMonsters: checked("tr-sw-few")
      ? { radius: Math.max(10, intOf("tr-sw-radius", 100)), min: Math.max(1, intOf("tr-sw-min", 1)) }
      : undefined,
    switchDeaths: checked("tr-sw-deaths-on") ? Math.max(1, intOf("tr-sw-deaths", 3)) : 0,
    switchLowHp: checked("tr-sw-hp-on") ? Math.min(90, Math.max(10, intOf("tr-sw-hp", 50))) : 0,
    stopLevel: checked("tr-stop-level-on")
      ? { level: Math.max(1, intOf("tr-stop-level", 90)), expPct: Math.min(100, Math.max(0, intOf("tr-stop-exp", 0))) }
      : undefined,
    stopMinGold: checked("tr-stop-gold-on") ? Math.max(0, intOf("tr-stop-gold", 100000)) : 0,
    home: homeOn ? trainHome : undefined,
    homeOn,
    team: {
      join: checked("tr-team-on"), sameMapOnly: checked("tr-team-same"), lead: checked("tr-team-lead"),
      openAutoJoin: checked("tr-team-auto"), acceptRequests: checked("tr-team-req"),
      invite: nameList("tr-team-invite"), acceptFrom: nameList("tr-team-accept"),
      acceptFriendsGuild: checked("tr-team-accept-fg"), follow: checked("tr-team-follow"),
      buffTarget: buffTargetOf(($("tr-team-buff") as HTMLSelectElement).value),
    },
    booster: checked("tr-booster"),
    buffDamage: checked("tr-buff-dano"),
    buffVip: checked("tr-buff-vip"),
    lure: checked("tr-buff-lure"),
    berserk: checked("tr-berserk"),
    devil: checked("tr-devil"),
    autoSkills: checked("tr-skills"),
    sellJunk: checked("tr-sell"),
    avoidPlayers: checked("tr-players"),
    reviveScroll: checked("tr-revive-scroll"),
    monsterFilter: readMonsterFilterUi(),
  };
}

function spotLabel(s: TrainSpotUi): string {
  return `cena ${s.scene} (${Math.round(s.x)}, ${Math.round(s.z)})`;
}

function showTrainSpots(): void {
  const box = $("tr-spots");
  box.textContent = "";
  trainSpots.forEach((s, i) => {
    const row = document.createElement("div");
    row.className = "flex items-center gap-2 text-xs text-gray-300";
    const label = document.createElement("span");
    label.textContent = `${i + 1}. ${spotLabel(s)}`;
    label.className = "flex-1";
    const ch = document.createElement("input");
    ch.type = "number";
    ch.min = "0";
    ch.max = "9";
    ch.value = String(s.channel ?? 0);
    ch.title = "canal (0 = qualquer)";
    ch.className = "w-12 bg-ink-600 border border-line rounded px-1 py-0.5 text-gray-100";
    ch.addEventListener("change", () => {
      const v = parseInt(ch.value, 10);
      trainSpots[i] = { ...trainSpots[i], channel: Number.isFinite(v) && v > 0 ? v : undefined };
      saveTrainConfig();
    });
    const rg = document.createElement("input");
    rg.type = "number";
    rg.min = "10";
    rg.max = "300";
    rg.value = String(s.range ?? 150);
    rg.title = "raio em metros";
    rg.className = "w-16 bg-ink-600 border border-line rounded px-1 py-0.5 text-gray-100";
    rg.addEventListener("change", () => {
      const v = parseInt(rg.value, 10);
      trainSpots[i] = { ...trainSpots[i], range: Number.isFinite(v) && v >= 10 ? v : undefined };
      saveTrainConfig();
    });
    const del = document.createElement("button");
    del.className = "btn";
    del.textContent = "remover";
    del.addEventListener("click", () => {
      trainSpots.splice(i, 1);
      saveTrainConfig();
      showTrainSpots();
    });
    const chl = document.createElement("span");
    chl.textContent = "canal";
    const rgl = document.createElement("span");
    rgl.textContent = "raio";
    row.append(label, chl, ch, rgl, rg, del);
    box.append(row);
  });
  $("tr-spot").textContent = trainSpots.length ? `${trainSpots.length} ponto(s)` : "sem ponto (caça onde estiver)";
  $("tr-home").textContent = trainHome ? spotLabel(trainHome) : "sem cidade salva";
}

function applyTrainUi(c: TrainUiConfig): void {
  ($("tr-deaths") as HTMLInputElement).value = String(c.deathLimit);
  ($("tr-potions") as HTMLInputElement).checked = c.setupPotions;
  trainSpots = c.spots && c.spots.length ? [...c.spots] : c.spot ? [c.spot] : [];
  trainHome = c.home;
  const few = c.switchFewMonsters;
  ($("tr-sw-few") as HTMLInputElement).checked = !!few;
  if (few) {
    ($("tr-sw-radius") as HTMLInputElement).value = String(few.radius);
    ($("tr-sw-min") as HTMLInputElement).value = String(few.min);
  }
  ($("tr-sw-deaths-on") as HTMLInputElement).checked = !!c.switchDeaths;
  if (c.switchDeaths) ($("tr-sw-deaths") as HTMLInputElement).value = String(c.switchDeaths);
  ($("tr-sw-hp-on") as HTMLInputElement).checked = !!c.switchLowHp;
  if (c.switchLowHp) ($("tr-sw-hp") as HTMLInputElement).value = String(c.switchLowHp);
  ($("tr-stop-level-on") as HTMLInputElement).checked = !!c.stopLevel;
  if (c.stopLevel) {
    ($("tr-stop-level") as HTMLInputElement).value = String(c.stopLevel.level);
    ($("tr-stop-exp") as HTMLInputElement).value = String(c.stopLevel.expPct);
  }
  ($("tr-stop-gold-on") as HTMLInputElement).checked = !!c.stopMinGold;
  if (c.stopMinGold) ($("tr-stop-gold") as HTMLInputElement).value = String(c.stopMinGold);
  ($("tr-home-on") as HTMLInputElement).checked = !!c.homeOn;
  // Time vem ligado numa instalacao nova (sem config salva): o bonus de party e
  // de graca. Quem desligou continua desligado.
  ($("tr-team-on") as HTMLInputElement).checked = c.team?.join !== false;
  ($("tr-team-same") as HTMLInputElement).checked = !!c.team?.sameMapOnly;
  ($("tr-team-lead") as HTMLInputElement).checked = !!c.team?.lead;
  if (c.team?.lead) ($("tr-team-on") as HTMLInputElement).checked = false;
  ($("tr-team-auto") as HTMLInputElement).checked = c.team?.openAutoJoin !== false;
  ($("tr-team-req") as HTMLInputElement).checked = c.team?.acceptRequests !== false;
  ($("tr-team-invite") as HTMLInputElement).value = (c.team?.invite ?? []).join(", ");
  ($("tr-team-accept") as HTMLInputElement).value = (c.team?.acceptFrom ?? []).join(", ");
  ($("tr-team-accept-fg") as HTMLInputElement).checked = !!c.team?.acceptFriendsGuild;
  ($("tr-team-follow") as HTMLInputElement).checked = !!c.team?.follow;
  ($("tr-team-buff") as HTMLSelectElement).value = c.team?.buffTarget ?? "";
  ($("tr-booster") as HTMLInputElement).checked = !!c.booster;
  ($("tr-buff-dano") as HTMLInputElement).checked = !!c.buffDamage;
  ($("tr-buff-vip") as HTMLInputElement).checked = !!c.buffVip;
  ($("tr-buff-lure") as HTMLInputElement).checked = !!c.lure;
  ($("tr-berserk") as HTMLInputElement).checked = c.berserk !== false;
  ($("tr-devil") as HTMLInputElement).checked = c.devil !== false;
  ($("tr-skills") as HTMLInputElement).checked = !!c.autoSkills;
  ($("tr-sell") as HTMLInputElement).checked = !!c.sellJunk;
  ($("tr-players") as HTMLInputElement).checked = c.avoidPlayers !== false;
  ($("tr-revive-scroll") as HTMLInputElement).checked = !!c.reviveScroll;
  for (const [cat, id] of FILTER_CATEGORIES) ($(id) as HTMLInputElement).checked = !!c.monsterFilter?.categories?.includes(cat);
  filterSpecies = [...(c.monsterFilter?.species ?? [])];
  showFilterSpecies();
  showTrainSpots();
}

function loadTrainConfig(): TrainUiConfig {
  try {
    const raw = gameStore.getItem("trainConfig");
    if (raw) {
      const c = { deathLimit: 0, setupPotions: true, ...JSON.parse(raw) } as TrainUiConfig;
      // O home so vem salvo quando ligado; guardamos a cidade a parte.
      const home = gameStore.getItem("trainHome");
      if (home) c.home = JSON.parse(home) as TrainSpotUi;
      return c;
    }
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { deathLimit: 0, setupPotions: true };
}

function saveTrainConfig(): void {
  try {
    gameStore.setItem("trainConfig", JSON.stringify(readTrainUi()));
    if (trainHome) gameStore.setItem("trainHome", JSON.stringify(trainHome));
    else gameStore.removeItem("trainHome");
  } catch {
    /* ignora */
  }
}

// ---- Config do Continental Exploration ----

interface ContinentalUiConfig {
  mapId: number;
  buildFocus?: "all" | "int" | "str";
  ignoreGreen: boolean;
  ignoreBlue: boolean;
  restartWhenStuck: boolean;
  onlyOpenChests: boolean;
  stopWhenAllPurple: boolean;
  // Personagens a rodar em ordem (os dados sao por char). Vazio = so o atual.
  chars: string;
  atSpot?: boolean; // rolando no ponto de caca (ver runContinentalSafely)
}

const CONT_DEFAULT: ContinentalUiConfig = {
  mapId: 0, // automatico: o mapa mais alto que o nivel de cada char libera
  ignoreGreen: true,
  ignoreBlue: true,
  restartWhenStuck: true,
  onlyOpenChests: false,
  stopWhenAllPurple: false,
  chars: "",
};

function loadContConfig(): ContinentalUiConfig {
  try {
    const raw = gameStore.getItem("continentalConfig");
    if (raw) return { ...CONT_DEFAULT, ...JSON.parse(raw) };
  } catch {
    /* localStorage pode falhar; usa o default */
  }
  return { ...CONT_DEFAULT };
}

function readContUi(): ContinentalUiConfig {
  const chk = (id: string) => ($(id) as HTMLInputElement).checked;
  const map = parseInt(($("ce-map") as HTMLSelectElement).value, 10);
  const bf = ($("ce-build") as HTMLSelectElement)?.value as "all" | "int" | "str" | undefined;
  return {
    mapId: Number.isFinite(map) ? map : CONT_DEFAULT.mapId,
    buildFocus: bf || "all",
    ignoreGreen: chk("ce-green"),
    ignoreBlue: chk("ce-blue"),
    restartWhenStuck: chk("ce-restart"),
    onlyOpenChests: chk("ce-onlyopen"),
    stopWhenAllPurple: chk("ce-stoppurple"),
    chars: ($("ce-chars") as HTMLInputElement).value.trim(),
  };
}

function applyContUi(c: ContinentalUiConfig): void {
  ($("ce-map") as HTMLSelectElement).value = String(c.mapId);
  if ($("ce-build") && c.buildFocus) ($("ce-build") as HTMLSelectElement).value = c.buildFocus;
  ($("ce-green") as HTMLInputElement).checked = c.ignoreGreen;
  ($("ce-blue") as HTMLInputElement).checked = c.ignoreBlue;
  ($("ce-restart") as HTMLInputElement).checked = c.restartWhenStuck;
  ($("ce-onlyopen") as HTMLInputElement).checked = c.onlyOpenChests;
  ($("ce-stoppurple") as HTMLInputElement).checked = c.stopWhenAllPurple;
  ($("ce-chars") as HTMLInputElement).value = c.chars;
}

// "CharA, CharB" -> ["CharA", "CharB"] (sem vazios nem repetidos).
function parseChars(raw: string): string[] {
  const out: string[] = [];
  for (const n of raw.split(",").map((x) => x.trim())) if (n && !out.includes(n)) out.push(n);
  return out;
}

function saveContConfig(): void {
  try {
    gameStore.setItem("continentalConfig", JSON.stringify(readContUi()));
  } catch {
    /* ignora */
  }
}

function setContStatus(text: string, cls: string): void {
  const el = $("ce-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

// ---- Atividades ativas: cada uma tem um checkbox "Ativa" persistido; Iniciar
// bot roda as marcadas, Parar bot para. ----

function wireActivityFlag(id: string, key: string): void {
  const el = $(id) as HTMLInputElement;
  try {
    el.checked = gameStore.getItem(key) === "1";
  } catch {
    /* ignora */
  }
  el.addEventListener("change", () => {
    try {
      gameStore.setItem(key, el.checked ? "1" : "0");
    } catch {
      /* ignora */
    }
    void onActivityToggle(id);
  });
}

function isChecked(id: string): boolean {
  return ($(id) as HTMLInputElement).checked;
}

// Espera o char entrar em mundo (ok:true) enquanto o bot estiver rodando.
// Com Auto-login marcado, o polling loga sozinho nesse meio tempo.
async function waitInWorld(timeoutMs = 180000): Promise<boolean> {
  let deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && polling) {
    // Auto-login rodando (ex.: baixando uma atualizacao do jogo) tem prazo
    // proprio; o daqui so comeca a contar quando ele termina.
    if (loggingIn) deadline = Date.now() + timeoutMs;
    try {
      const p = await window.sro.player();
      if (p.ok) return true;
    } catch {
      /* engine pode nao estar pronto ainda */
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

// Config da torre que vai pro main (ciclo do dia e recompensa do sweep).
function towerRunCfg() {
  const c = readTowerUi();
  return {
    refreshOnFailure: c.refreshOnFailure,
    sweep: c.sweep,
    fightOnceBeforeSweeping: c.fightOnceBeforeSweeping,
    refreshRewardRatio: c.refreshReward ? c.refreshRewardRatio : 0, // 0 = nao rerola
    useBuff: c.useBuff,
  };
}

// Roda o Demon Locking Tower (one-shot, ate concluir).
async function runTowerActivityInner(): Promise<boolean> {
  log("atividade Demon Locking Tower ativa: rodando...");
  setTowerStatus("rodando", "bg-ink-600 text-warn");
  const r = await window.sro.runTower(towerRunCfg());
  if (r.ok) {
    setTowerStatus("concluido", "bg-ink-600 text-ok");
    log("Demon Locking Tower concluido.");
  } else if (r.erro === "parado") {
    setTowerStatus("parado", "bg-ink-600 text-muted");
    log("Demon Locking Tower parado.");
  } else {
    setTowerStatus("falhou", "bg-ink-600 text-danger");
    log("tower falhou: " + (r.erro ?? "erro"));
  }
  return r.ok;
}

// Roda o Continental em cada personagem da lista (os dados sao por char) e
// volta pro primeiro no fim. Lista vazia = so o char atual. A troca reinicia o
// jogo: watchdog e auto-login ficam travados enquanto isso.
async function runContinentalActivityInner(): Promise<boolean> {
  const chars = parseChars(readContUi().chars);
  if (!chars.length) return runContinentalOnce();
  // Trocar de char reinicia o jogo: nunca com o principal no ponto.
  if (contAtSpot) {
    log("Continental com troca de char pulado: o char esta no ponto de caca. Rode antes do Treino (Iniciar bot) ou com o char na cidade.");
    return false;
  }
  // Trocar de char fecha o jogo; o char que estava cacando fica no mundo sem
  // auto-play e morre (char principal, 2026-11-07 20:36). Com o Treino ou em combate, nao troca.
  const unsafe = await unsafeToSwitch();
  if (unsafe) {
    log(`Continental com troca de char pulado: ${unsafe}. Rode antes do Treino (Iniciar bot) ou com o char na cidade.`);
    return false;
  }
  for (const entry of chars) {
    if (!polling) return false;
    if (!(await switchCharIfNeeded(entry))) continue;
    log(`Continental Exploration no char ${entry}.`);
    await runContinentalOnce();
  }
  // Volta pro char principal (perfil de login), onde rodam Firm e Treino. Sem
  // perfil, volta pro primeiro da lista como antes.
  if (!polling) return false;
  const main = await window.sro.mainChar();
  if (main) {
    log(`Continental: voltando pro char principal ${main}.`);
    return switchCharIfNeeded(main);
  }
  return chars.length > 1 ? switchCharIfNeeded(chars[0]) : true;
}

// Motivo pra nao fechar o jogo agora (troca de char), ou "" se e seguro.
async function unsafeToSwitch(): Promise<string> {
  if (trainRunning) return "o Treino esta rodando";
  try {
    const p = await window.sro.player();
    if (p.ok && p.inCombat) return "o char esta em combate";
  } catch {
    /* engine fora: o jogo ja nao esta em mundo */
  }
  return "";
}

// Continental por tempo: os dados recarregam (1 por char a cada ~1h30, ate 10),
// entao "uma vez por dia" deixava os dados parados em 10/10. Roda a cada 12 h.
const CONT_EVERY_MS = 12 * 3600 * 1000;
const CONT_RETRY_MS = 60 * 1000; // 1 min em caso de falha/HP baixo (era 1h)
let contBusy = false;
let lastTrainReason = ""; // por que o ultimo treino concluiu

function contDue(now = Date.now()): boolean {
  try {
    return now >= Number(gameStore.getItem("contNextAt") ?? 0);
  } catch {
    return true;
  }
}

// Dado guardado antes das 12 h tambem roda (1 dado a cada ~1h30, ate 10), com
// pelo menos esse intervalo desde a ultima rodada: uma rodada que deixa dado
// sobrando nao repete a cada minuto.
const CONT_DICE_GAP_MS = 90 * 60 * 1000;

function contLastAt(): number {
  try {
    return Number(gameStore.getItem("contLastAt") ?? 0);
  } catch {
    return 0;
  }
}

function markContRun(): void {
  try {
    gameStore.setItem("contLastAt", String(Date.now()));
  } catch {
    /* sem storage: o intervalo dos dados nao vale ate a proxima rodada */
  }
}

// Rodada agendada, por dado guardado ou pelo botao: marca a proxima.
async function runContinentalRound(): Promise<void> {
  setContNext((await runContinentalSafely()) ? CONT_EVERY_MS : CONT_RETRY_MS);
}

function setContNext(ms: number): void {
  try {
    gameStore.setItem("contNextAt", String(Date.now() + ms));
  } catch {
    /* sem storage: roda de novo no proximo ciclo */
  }
  showContNext();
}

function storedAt(key: string): number {
  try {
    return Number(gameStore.getItem(key) ?? 0);
  } catch {
    return 0;
  }
}

// Mostra no painel quando sai a proxima rodada de dados (e a passada de baus).
function showContNext(): void {
  const fmt = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  $("ce-next").textContent = isChecked("act-cont") ? contScheduleText(storedAt("contNextAt"), storedAt("chestNextAt"), Date.now(), fmt) : "";
}

// Com o Treino rodando, o char vai pra cidade salva antes (parado no meio dos
// monstros ele morre: char principal, 2026-11-07 20:36), rola os dados e volta a cacar.
// Para so o loop do Treino (a caca do jogo segue ligada) e espera ele sair.
// False = nao parou a tempo.
const TRAIN_LOOP_STOP_MS = 60 * 1000;
async function stopTrainLoop(): Promise<boolean> {
  await window.sro.stopTrain();
  const t0 = Date.now();
  while (trainRunning && Date.now() - t0 < TRAIN_LOOP_STOP_MS) await new Promise((r) => setTimeout(r, 1000));
  return !trainRunning;
}

// Religa o Treino quando o loop antigo terminar de sair.
function resumeTrainLater(why: string): void {
  void (async () => {
    while (trainRunning) await new Promise((r) => setTimeout(r, 1000));
    if (!polling || !isChecked("act-train")) return;
    log(`voltando ao Treino depois ${why}.`);
    await runTrainActivity(true);
  })();
}

// Rola no proprio ponto, com a caca do jogo ligada (como a passada de baus).
// Antes o Treino levava o char pra cidade e voltava: a morte de 2026-11-08 09:49
// foi nessa ida. So o loop do Treino para (pra nao disputar comandos nem tratar a
// arena da caveira como "fora do ponto"); no ponto o jogo nunca e reiniciado e
// nao ha troca de char.
let contAtSpot = false;
async function runContinentalSafely(): Promise<boolean> {
  if (contBusy) return false;
  contBusy = true;
  markContRun();
  let resume = false;
  try {
    if (trainRunning) {
      log("Continental: pausando o loop do Treino (caca segue ligada); rola no ponto, sem ir pra cidade.");
      resume = true;
      if (!(await stopTrainLoop())) {
        log("Continental pulado: o Treino nao parou a tempo.");
        return false;
      }
      contAtSpot = true;
    }
    return await runContinentalActivity();
  } finally {
    contAtSpot = false;
    contBusy = false;
    if (resume) resumeTrainLater("do Continental");
  }
}

// Agenda: com o Treino marcado, o Continental espera ele comecar e rola no ponto
// com a caca do jogo ligada (runContinentalSafely).
async function maybeRunContinental(): Promise<void> {
  if (!polling || !isChecked("act-cont") || contBusy || watchdogBusy || loggingIn) return;
  // Treino marcado e ainda comecando: espera ele subir. Treino ja concluido
  // (limite de mortes, meta) deixou o char na cidade: roda direto.
  if (isChecked("act-train") && !trainRunning && activitiesRunning) return;
  if (!contDue()) {
    if (Date.now() - contLastAt() < CONT_DICE_GAP_MS) return;
    const dice = await window.sro.continentalDice().catch(() => null);
    if (!dice || dice <= 0) return;
    log(`Continental: ${dice} dado(s) guardado(s); rolando antes das 12 h.`);
  }
  await runContinentalRound();
}

// Passada so de baus entre as rodadas de dado: pega o pronto e comeca o proximo.
// Sem dado nao ha luta da caveira, entao roda por cima da caca (provado: ~6 s,
// HP minimo 98% no ponto 74-76).
function chestDue(now = Date.now()): boolean {
  try {
    return now >= Number(gameStore.getItem("chestNextAt") ?? 0);
  } catch {
    return true;
  }
}

async function scheduleChests(): Promise<void> {
  let left: number | null = null;
  try {
    left = await window.sro.chestLeft();
  } catch {
    /* sem leitura: usa o maximo */
  }
  const ms = chestDelayMs(left);
  try {
    gameStore.setItem("chestNextAt", String(Date.now() + ms));
  } catch {
    /* sem storage */
  }
  log(`Continental: proxima passada de baus em ${Math.round(ms / 60000)} min${left !== null ? ` (bau destravando: faltam ${Math.round(left / 60)} min)` : ""}.`);
  showContNext();
}

// Fora da caca nao ha risco da caveira: a passada de baus vira rodada completa.
async function chestPassCanRoll(): Promise<boolean> {
  let inCombat = false;
  try {
    const p = await window.sro.player();
    inCombat = p.ok && !!p.inCombat;
  } catch {
    return false; // sem leitura do char: so baus
  }
  return chestPassRolls({
    training: trainRunning || (isChecked("act-train") && activitiesRunning),
    inCombat,
    multiChar: parseChars(readContUi().chars).length > 0,
    sinceRoundMs: Date.now() - (storedAt("contNextAt") - CONT_EVERY_MS),
  });
}

async function maybeRunChests(): Promise<void> {
  if (!polling || !isChecked("act-cont") || contBusy || watchdogBusy || loggingIn || !chestDue()) return;
  if (contDue()) return; // a rodada de dado ja trata os baus
  if (await chestPassCanRoll()) {
    log("Continental: char fora da caca, a passada de baus tambem rola os dados.");
    setContNext((await runContinentalSafely()) ? CONT_EVERY_MS : CONT_RETRY_MS);
    await scheduleChests();
    return;
  }
  if (contBusy) return;
  contBusy = true;
  try {
    log("Continental: passada so de baus.");
    await window.sro.runContinental({ ...readContUi(), onlyOpenChests: true });
    await scheduleChests();
    // Ao abrir baus, novos cards podem ter caido: refaz a analise do album e
    // antecipa a rodada de dados (no ponto ela segue as travas de HP do atSpot).
    cardAlbumNextAt = 0;
    setContNext(0);
  } finally {
    contBusy = false;
  }
}

// entry = "Nome" ou "Nome@Servidor" (o main troca de servidor no login e sabe
// em qual servidor o bot entrou por ultimo).
async function switchCharIfNeeded(entry: string): Promise<boolean> {
  try {
    if (await window.sro.isChar(entry)) return true;
  } catch {
    /* engine fora: troca mesmo assim */
  }
  const unsafe = await unsafeToSwitch();
  if (unsafe) {
    log(`troca pro char ${entry} recusada: ${unsafe}.`);
    return false;
  }
  watchdogBusy = true;
  loggingIn = true;
  try {
    const r = await window.sro.switchChar(entry);
    if (!r.ok) {
      log(`troca pro char ${entry} falhou: ${r.erro ?? "erro"}`);
      return false;
    }
    return true;
  } finally {
    watchdogBusy = false;
    loggingIn = false;
  }
}

// Uma passada no char atual (ate acabar o dado). Travou e a config pede
// reiniciar: reabre o jogo e tenta de novo uma vez.
async function runContinentalOnce(): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    log("atividade Continental Exploration ativa: rodando...");
    setContStatus("rodando", "bg-ink-600 text-warn");
    const r = await window.sro.runContinental(contAtSpot ? { ...readContUi(), restartWhenStuck: false, atSpot: true } : readContUi());
    if (r.ok) {
      setContStatus("concluido", "bg-ink-600 text-ok");
      log("Continental Exploration concluido.");
      return true;
    }
    if (r.erro === "parado") {
      setContStatus("parado", "bg-ink-600 text-muted");
      log("Continental Exploration parado.");
      return false;
    }
    setContStatus("falhou", "bg-ink-600 text-danger");
    log("continental falhou: " + (r.erro ?? "erro"));
    if (!r.restart || attempt > 0 || !polling) return false;
    log("reiniciando o jogo (travado no Continental Exploration)...");
    const re = await window.sro.reopen();
    if (!re.ok) {
      log("falha ao reabrir: " + (re.erro ?? "erro"));
      return false;
    }
    if (!(await waitInWorld()) || !polling) return false;
  }
  return false;
}

// Treino: ligar roda o treino completo (prepara o auto-play, caca e vigia) ate
// parar ou bater o limite de mortes; desligar para o vigia e a caca.
let trainRunning = false;

// Ao parar o Treino: desliga a caca so se o char estiver fora de combate, com HP
// alto e sem monstro perto (senao fica ligada e o log avisa).
async function huntOffSafely(): Promise<void> {
  const r = await window.sro.autoFightOffSafe().catch(() => ({ kept: false }) as { kept: boolean; inCombat?: boolean; near?: number; hpPct?: number });
  if (r.kept) {
    const why = r.inCombat ? "em combate" : r.near ? `${r.near} monstro(s) por perto` : `HP em ${r.hpPct ?? "?"}%`;
    log(`caca mantida ligada: ${why}. Leve o char pra cidade antes de desligar.`);
  }
}

// `fresh`: ligado na mao pelo usuario, zera a conta de mortes do dia.
async function runTrainActivity(on: boolean, fresh = false): Promise<void> {
  if (!on) {
    await window.sro.stopTrain();
    await huntOffSafely();
    setAf(false);
    return;
  }
  if (trainRunning) return;
  trainRunning = true;
  // Conta o "congelado" a partir daqui: em 2026-11-07 16:15, religando o bot com
  // o char parado em Jangan desde 16:07, o vigia viu 8 min sem mudanca na hora,
  // reiniciou o jogo e a conta deslogou.
  liveChangedAt = Date.now();
  lastTrainReason = "";
  setAf(true);
  try {
    const r = await window.sro.runTrain({ ...readTrainUi(), freshDeaths: fresh });
    lastTrainReason = r.reason ?? "";
    if (r.ok) log(`treino concluido (${r.deaths ?? 0} morte(s)).`);
    else if (r.erro !== "parado") log("treino falhou: " + (r.erro ?? "char em mundo?"));
    if (r.ok) await huntOffSafely();
  } finally {
    trainRunning = false;
    setAf(false);
  }
}

function activitiesDone(): Record<string, number> {
  try {
    return JSON.parse(gameStore.getItem("activitiesDone") ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}

function markDone(id: string): void {
  try {
    gameStore.setItem("activitiesDone", JSON.stringify({ ...activitiesDone(), [id]: gameDay() }));
  } catch {
    /* sem storage: roda de novo na proxima vez */
  }
}

function unmarkDone(id: string): void {
  try {
    const done = { ...activitiesDone() };
    delete done[id];
    gameStore.setItem("activitiesDone", JSON.stringify(done));
  } catch {
    /* sem storage */
  }
}

const skipLogged = new Set<string>();

// Atividade de uma vez por dia: pula se ja concluiu hoje. Antes cada reconexao
// rodava tudo de novo, inclusive o Continental com troca de char no meio do Treino.
// Diaria que falhou tenta de novo no mesmo dia: em 2026-11-09 18:02 o Firm desistiu
// da viagem e so voltaria no dia seguinte.
const DAILY_RETRY_MS = 30 * 60 * 1000;
const DAILY_MAX_TRIES = 3;
let dailyRetryAt = 0; // 0 = nada falhou
let dailyTries = 0;
// Tower, Guild ou Firm rodando (o Qigong nao entra no meio).
let dailyBusy = false;

async function runOncePerDay(id: string, label: string, fn: () => Promise<boolean>): Promise<void> {
  if (!isChecked(id)) return;
  if (activitiesDone()[id] === gameDay()) {
    const key = `${id}:${gameDay()}`;
    if (!skipLogged.has(key)) log(`${label} ja concluido hoje (o dia do jogo vira as 18:00); marque de novo pra repetir.`);
    skipLogged.add(key);
    return;
  }
  dailyBusy = true;
  try {
    if (await fn()) markDone(id);
    else dailyRetryAt = Date.now() + DAILY_RETRY_MS;
  } finally {
    dailyBusy = false;
  }
}

// Virada do dia do jogo (18:00) com o bot ligado: as diarias so rodavam no
// Iniciar bot ou numa reconexao (em 2026-11-08 nada rodou na virada). Faz o
// mesmo do Iniciar bot: para o loop do Treino (a caca do jogo segue ligada),
// roda as pendentes e religa o Treino.
let dailyDay = 0; // 0 para checar diarias pendentes no primeiro ciclo
async function maybeRunDailies(): Promise<void> {
  const day = gameDay();
  if (!polling || eventOpen() || activitiesRunning || contBusy || watchdogBusy || loggingIn) return;
  let retry = false;
  if (day !== dailyDay) {
    dailyDay = day;
    dailyTries = 0;
  } else if (dailyRetryAt === 0 || Date.now() < dailyRetryAt || dailyTries >= DAILY_MAX_TRIES) return;
  else retry = true;
  dailyRetryAt = 0;
  const all: [string, string, () => Promise<boolean>][] = [
    ["act-tower", "Demon Locking Tower", runTowerActivity],
    ["act-guild", "Guild utilities", runGuildActivity],
    ["act-firm", "Firm", runFirmActivity],
  ];
  const ids = dueDailies(all.map(([id]) => id), isChecked, activitiesDone(), day);
  const due = all.filter(([id]) => ids.includes(id));
  if (!due.length) return;
  if (retry) dailyTries++;
  activitiesRunning = true;
  contBusy = true; // o Continental nao entra no meio
  const resume = trainRunning;
  try {
    if (resume) {
      log(`${retry ? `nova tentativa (${dailyTries}/${DAILY_MAX_TRIES})` : "dia do jogo virou"}: pausando o Treino (caca segue ligada) pra rodar ${due.map(([, l]) => l).join(", ")}.`);
      if (!(await stopTrainLoop())) {
        log("o Treino nao parou a tempo; diarias ficam pro proximo minuto.");
        dailyDay = day - 1;
        return;
      }
    }
    for (const [id, label, fn] of due) {
      if (!polling) break;
      await runOncePerDay(id, label, fn);
    }
    actChestNextAt = 0; // as diarias dao pontos: confere os baus no proximo minuto
  } finally {
    activitiesRunning = false;
    contBusy = false;
    // Religa mesmo se a espera estourou acima.
    if (resume) resumeTrainLater("das diarias");
  }
}

// Roda as atividades marcadas ao Iniciar bot. So comeca com o char EM MUNDO
// (regra). Tower e Continental primeiro (one-shot), depois Treino (toggle).
// O Treino sobe fora do activitiesRunning: com ele preso ao loop do Treino, a virada
// das 18:00 (maybeRunDailies) so rodava depois da primeira pausa do Continental.
async function runEnabledActivities(): Promise<void> {
  // Evita rodar em dobro (watchdog + Iniciar bot). Com o Treino ja rodando, as
  // diarias pendentes ficam pro maybeRunDailies, que pausa o loop antes.
  if (activitiesRunning || trainRunning) return;
  if (!isChecked("act-tower") && !isChecked("act-cont") && !isChecked("act-guild") && !isChecked("act-firm") && !isChecked("act-mainquest") && !isChecked("act-cards") && !isChecked("act-train")) return;
  activitiesRunning = true;
  try {
    log("aguardando o char entrar em mundo...");
    const inWorld = await waitInWorld();
    if (!inWorld || !polling) {
      log("char nao entrou em mundo; atividades nao iniciadas.");
      return;
    }
    log("char em mundo: iniciando atividades ativas.");
    await runOncePerDay("act-tower", "Demon Locking Tower", runTowerActivity);
    if (!polling) return; // o bot foi parado durante a tower
    // Com o Treino marcado o Continental fica pra agenda (rola no ponto).
    if (!isChecked("act-train")) await maybeRunContinental();
    if (!polling) return;
    await runOncePerDay("act-guild", "Guild utilities", runGuildActivity);
    if (!polling) return;
    await runOncePerDay("act-firm", "Firm", runFirmActivity);
    if (!polling) return;
    // Nao e diaria: roda a cada Iniciar bot (a proxima missao destrava com o nivel).
    if (isChecked("act-mainquest")) await runMainQuestActivity();
    if (!polling) return;
    if (isChecked("act-cards")) {
      cardAlbumNextAt = 0;
      await maybeRunCardAlbum();
    }
    actChestNextAt = 0;
  } finally {
    activitiesRunning = false;
  }
  if (polling && isChecked("act-train")) await runTrainActivity(true);
}

async function stopActivities(): Promise<void> {
  await window.sro.stopLogin();
  await window.sro.stopTower();
  await window.sro.stopContinental();
  await window.sro.stopFirm();
  await window.sro.stopMainQuest();
  await window.sro.stopGuild();
  await window.sro.stopGuildBoss();
  await window.sro.stopCardAlbum();
  if (isChecked("act-train")) await runTrainActivity(false);
}

// Toggle de um checkbox "Ativa" com o bot rodando: marcar roda a atividade de
// novo (so com o char em mundo); desmarcar para (so o Treino tem o que parar).
async function onActivityToggle(id: string): Promise<void> {
  if (!polling) return; // so age com o bot iniciado
  const on = isChecked(id);
  if (!on) {
    unmarkDone(id);
    if (id === "act-guildboss") await window.sro.stopGuildBoss();
    if (id === "act-sekhmet") await window.sro.stopSekhmet();
    if (id === "act-horserace") await window.sro.stopHorseRace();
    if (id === "act-tower") await window.sro.stopTower();
    if (id === "act-cont") await window.sro.stopContinental();
    if (id === "act-mainquest") await window.sro.stopMainQuest();
  }
  if (id === "act-train") {
    if (!on) {
      await runTrainActivity(false);
      return;
    }
    if (await waitInWorld()) {
      if (polling) await runTrainActivity(true, true);
    }
  } else if (id === "act-tower" && on) {
    if (await waitInWorld()) {
      if (trainRunning) await stopTrainLoop();
      if (polling && (await runTowerActivity())) markDone("act-tower");
      if (polling && isChecked("act-train")) resumeTrainLater("da torre");
    }
  } else if (id === "act-guildboss" && on) {
    if (!(await waitInWorld())) return;
    // Um loop so: em 2026-11-18 dois rodaram juntos e disputaram o auto-play.
    if (gbBusy) return;
    if (!(await window.sro.guildBossOpen().catch(() => false))) {
      log("Guild Boss fechado agora: o bot entra sozinho quando abrir (20:00 do servidor).");
      setGbStatus("aguardando abertura", "bg-ink-600 text-muted");
    } else {
      gbBusy = true;
      try {
        if (trainRunning && (await stopTrainLoop())) gbResumeTrain = true;
        if (polling && (await runGuildBossActivity())) markDone("act-guildboss");
        if (isChecked("act-train")) gbResumeTrain = true;
        await resumeTrainAfterGuildBoss();
      } finally {
        gbBusy = false;
      }
    }
  } else if (id === "act-cont" && on) {
    if (await waitInWorld()) {
      if (polling) setContNext((await runContinentalSafely()) ? CONT_EVERY_MS : CONT_RETRY_MS);
    }
  } else if (id === "act-firm" && on) {
    if (await waitInWorld()) {
      if (polling && (await runFirmActivity())) markDone("act-firm");
    }
  } else if (id === "act-mainquest" && on) {
    // Pausa o loop do Treino, segue a missao e religa. Marca activitiesRunning e
    // contBusy como as diarias: assim Guild Boss, Sekhmet, diarias e Continental nao
    // entram junto (disputariam a caca e o char) e o checkTimedEvents para a missao
    // quando um evento abre. Com outra atividade ja rodando (Iniciar bot no meio do
    // Firm, por exemplo), nao roda junto. Treino que nao para a tempo: nao roda (como
    // nas diarias), senao os dois disputariam a caca.
    if (!(await waitInWorld())) return;
    if (activitiesRunning || contBusy || gbBusy || swBusy || hrBusy) {
      log("Missao principal: outra atividade rodando agora, entao nao entra junto; ela roda na fila do Iniciar bot ou ao marcar \"Ativa\" de novo depois.");
      return;
    }
    activitiesRunning = true;
    contBusy = true;
    try {
      if (trainRunning && !(await stopTrainLoop())) {
        log("Missao principal: o Treino nao parou a tempo; a missao fica pra depois. Marque \"Ativa\" de novo daqui a pouco.");
        return;
      }
      if (polling) await runMainQuestActivity();
    } finally {
      activitiesRunning = false;
      contBusy = false;
      // Religa tambem quando a espera estourou: o stopTrain ja foi mandado e o loop
      // sai sozinho depois (como nas diarias); o resumeTrainLater espera ele sair.
      if (polling && isChecked("act-train")) resumeTrainLater("da missao principal");
    }
  } else if (id === "act-actchest" && on) {
    actChestNextAt = 0;
    void maybeRunActChests();
  } else if (id === "act-freebies" && on) {
    freebiesNextAt = 0;
    void maybeRunFreebies();
  } else if (id === "act-guild" && on) {
    if (await waitInWorld()) {
      if (polling && (await runGuildActivity())) markDone("act-guild");
    }
  } else if (id === "act-cards" && on) {
    cardAlbumNextAt = 0;
    void maybeRunCardAlbum();
  }
}

// ---- Outra versao do jogo aberta (os dois APKs no mesmo emulador) ----

// O bot so controla a versao da configuracao. Se a outra estiver aberta, o selo
// amarelo do topo avisa e o log diz uma vez quando aparece e quando some.
let otherGameChecking = false;
let otherGameShown = "";

async function checkOtherGame(): Promise<void> {
  if (otherGameChecking) return;
  otherGameChecking = true;
  try {
    const o = await window.sro.otherGame().catch(() => null);
    const pill = $("game-other-alert");
    const key = o ? `${o.version}:${o.foreground}` : "";
    pill.classList.toggle("hidden", !o);
    if (o) {
      pill.textContent = `${o.version === "eu" ? "Europa" : "Global"} aberta${o.foreground ? "" : " (fundo)"}`;
      pill.title = o.text;
    }
    if (key !== otherGameShown) {
      if (o) log(o.text);
      else if (otherGameShown) log("a outra versao do jogo foi fechada.");
      otherGameShown = key;
    }
  } finally {
    otherGameChecking = false;
  }
}

// Watchdog: com o bot rodando e o jogo marcado como aberto, se o processo do
// jogo cair, reabre (injeta + sobe + loga via auto-login) e retoma as atividades.
// Uma checagem por vez: com o adb lento a pergunta passa dos 5 s do ciclo e
// duas checagens reabriam o jogo juntas (visto 2026-11-07 21:47: duas injecoes).
let watchdogChecking = false;

async function watchdog(): Promise<void> {
  if (watchdogChecking) return;
  watchdogChecking = true;
  try {
    await watchdogOnce();
  } finally {
    watchdogChecking = false;
  }
}

async function watchdogOnce(): Promise<void> {
  if (!polling || !gameOpen || watchdogBusy) return;
  let fg: boolean;
  let lost = false;
  let stalled = false;
  try {
    fg = await window.sro.gameForeground();
    // Conexao caida: o jogo segue aberto e em primeiro plano, mas parado.
    const conn = fg ? await window.sro.connectionLost() : "";
    if (conn === "kicked") {
      // Outro aparelho entrou na conta: relogar derrubaria quem esta la.
      log("a conta entrou em outro aparelho (\"logged in on another device\"): bot parado, sem relogar. Clique em Iniciar bot pra voltar.");
      stopPolling();
      setBotBtn();
      void stopActivities();
      return;
    }
    lost = conn === "lost";
    if (fg && !lost && trainRunning && Date.now() - liveChangedAt >= STALL_RESTART_MS) {
      log(`EXP, HP e posicao parados ha ${Math.round((Date.now() - liveChangedAt) / 60000)} min com o treino ligado: jogo travado ou sem conexao.`);
      stalled = true;
    }
  } catch (e) {
    log("[wd] checagem de foreground falhou: " + String(e));
    return; // nao deu pra checar; tenta no proximo ciclo
  }
  if (fg && !lost && !stalled) return; // jogo em primeiro plano e conectado, nada a fazer
  if (!fg) {
    // Fora da frente porque a outra versao do jogo foi aberta? Fica no log antes
    // de o watchdog trazer a versao configurada de volta.
    const other = await window.sro.otherGame().catch(() => null);
    if (other?.foreground) log(`[wd] ${other.text} Trazendo a versao configurada de volta.`);
  }
  watchdogBusy = true;
  if (lost || stalled) {
    connDrops.push(Date.now());
    showDrops();
  }
  await reopenGame(lost ? "conexao com o servidor caiu (Connection failed); reiniciando o jogo..."
    : stalled ? "jogo congelado; reiniciando o jogo..."
    : "jogo saiu de primeiro plano; reabrindo...", lost || stalled);
}

// Reinicia (ou traz pra frente) o jogo e retoma as atividades.
async function reopenGame(msg: string, restart = true): Promise<void> {
  watchdogBusy = true;
  log(msg);
  setConn("wait", "reabrindo jogo...");
  try {
    const r = await window.sro.reopen(restart);
    liveChangedAt = Date.now(); // conta de novo a partir da reabertura
    if (r.ok) {
      setConn("on", "jogo reaberto :27105");
      log(`jogo reaberto (${r.mode ?? ""}); retomando atividades (aguarda in-world).`);
      void runEnabledActivities();
    } else {
      setConn("off", "reabrir falhou");
      log("falha ao reabrir: " + (r.erro ?? "erro"));
    }
  } finally {
    watchdogBusy = false;
  }
}

const $ = (id: string) => document.getElementById(id)!;

function log(msg: string): void {
  const el = $("log");
  const t = new Date().toLocaleTimeString();
  el.textContent = `[${t}] ${msg}\n` + el.textContent;
  // Espelha no stdout do main pra dar pra observar o watchdog de fora.
  try { window.sro.uiLog?.(msg); } catch { /* ignora */ }
  // Eventos que interessam ao historico (morte, queda, ponto, time, baus).
  const ev = eventFromLog(msg);
  if (ev) void window.sro.histEvent?.({ ts: Date.now(), ...ev }).catch(() => undefined);
  const al = alertFromLog(msg);
  if (al) void sendAlert(al);
  const nt = noticeFromLog(msg, Date.now());
  if (nt) setNotice(nextNotice(stopNotice, nt));
  else if (clearsNotice(msg)) setNotice(null);
}

// Por que parou: faixa fixa no topo, salva no localStorage ate o "x" ou ate o
// bot ser iniciado de novo.
let stopNotice: StopNotice | null = null;
const NOTICE_COLORS = { stop: "bg-danger/15 text-danger", warn: "bg-warn/15 text-warn", info: "bg-ink-700 text-gray-200" };

function setNotice(n: StopNotice | null): void {
  stopNotice = n;
  try {
    if (n) gameStore.setItem("stopNotice", JSON.stringify(n));
    else gameStore.removeItem("stopNotice");
  } catch {
    /* sem storage: some ao fechar o app */
  }
  showNotice();
}

function showNotice(): void {
  const box = $("stop-notice");
  box.classList.toggle("hidden", !stopNotice);
  if (!stopNotice) return;
  box.className = `flex items-start gap-3 px-4 py-2 border-b border-line text-sm ${NOTICE_COLORS[stopNotice.level]}`;
  const d = new Date(stopNotice.at);
  const today = d.toDateString() === new Date().toDateString();
  $("stop-notice-at").textContent = d.toLocaleString("pt-BR", today ? { hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  $("stop-notice-text").textContent = stopNotice.text;
  $("stop-notice-hint").textContent = stopNotice.hint;
}

function wireNotice(): void {
  try {
    const raw = gameStore.getItem("stopNotice");
    if (raw) stopNotice = JSON.parse(raw) as StopNotice;
  } catch {
    stopNotice = null;
  }
  $("stop-notice-close").addEventListener("click", () => setNotice(null));
  showNotice();
}

// Diagnostico: manda o log da tela e o localStorage pro main, que junta o resto,
// tira os segredos e pergunta onde salvar.
async function exportDiagnostic(): Promise<void> {
  const local: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null) local[k] = localStorage.getItem(k) ?? "";
    }
  } catch {
    /* sem storage: vai sem a configuracao do painel */
  }
  const st = $("diag-status");
  st.textContent = "gerando...";
  const r = await window.sro.diagExport(local, $("log").textContent ?? "").catch((e) => ({ ok: false, path: undefined, erro: String(e) }));
  st.textContent = r.ok ? `salvo em ${r.path}` : r.erro === "cancelado" ? "" : `falhou: ${r.erro ?? "erro"}`;
  if (r.ok) log(`diagnostico salvo em ${r.path}.`);
}

// Falha do Telegram vai pro log uma vez a cada 10 min (sem rede, cada aviso falharia).
let tgFailLoggedAt = 0;
async function sendAlert(a: TelegramAlert): Promise<void> {
  const r = await window.sro.tgAlert(a, $("p-name").textContent ?? undefined).catch((e) => ({ ok: false, erro: String(e) }));
  if (r.ok || Date.now() - tgFailLoggedAt < 10 * 60 * 1000) return;
  tgFailLoggedAt = Date.now();
  log("[telegram] aviso nao foi: " + (r.erro ?? "erro"));
}

// ---- EXP por atividade (o guia oficial nao diz quanto cada uma da) ----

async function expPoint(): Promise<ExpPoint | undefined> {
  const p = await window.sro.player().catch(() => undefined);
  if (!p?.ok || typeof p.level !== "number" || typeof p.exp !== "number") return undefined;
  return { level: p.level, exp: unsignedExp(p.exp), maxExp: unsignedExp(typeof p.maxExp === "number" ? p.maxExp : 0) };
}

async function measureExp(label: string, fn: () => Promise<boolean>): Promise<boolean> {
  const before = await expPoint();
  const t0 = Date.now();
  const training = trainRunning;
  const ok = await fn();
  const after = await expPoint();
  if (before && after) log(activityExpLine(label, before, after, (Date.now() - t0) / 60000, training || trainRunning));
  return ok;
}

const runFirmActivity = (): Promise<boolean> => measureExp("Firm", runFirmActivityInner);
const runMainQuestActivity = (): Promise<boolean> => measureExp("Missao principal", runMainQuestActivityInner);
const runGuildActivity = (): Promise<boolean> => measureExp("Guild utilities", runGuildActivityInner);
const runGuildBossActivity = (): Promise<boolean> => measureExp("Guild Boss", runGuildBossActivityInner);
const runSekhmetActivity = (): Promise<boolean> => measureExp("Sekhmet War", runSekhmetActivityInner);
const runHorseRaceActivity = (): Promise<boolean> => measureExp("Horse Racing", runHorseRaceActivityInner);
const runCardAlbumActivity = (): Promise<boolean> => measureExp("Album de Cards", runCardAlbumActivityInner);
const runTowerActivity = (): Promise<boolean> => measureExp("Demon Locking Tower", runTowerActivityInner);
const runContinentalActivity = (): Promise<boolean> => measureExp("Continental Exploration", runContinentalActivityInner);

// ---- Mochila (aviso de cheia) ----

let bagWatch: BagWatch = {};

async function checkBag(): Promise<void> {
  const b = await window.sro.bag();
  const level = bagLevel(b.empty);
  if (level && b.empty !== undefined)
    $("p-bag").textContent = b.used !== undefined ? `${b.empty} de ${b.empty + b.used}` : String(b.empty);
  const r = bagStep(bagWatch, level);
  bagWatch = r.watch;
  if (!r.changed || !bagWatch.shown || b.empty === undefined) return;
  const text = bagText(bagWatch.shown, b.empty);
  const pill = $("bag-alert");
  pill.classList.toggle("hidden", bagWatch.shown === "ok");
  pill.textContent = bagWatch.shown === "full" ? `mochila cheia (${b.empty})` : `mochila ${b.empty} livres`;
  pill.title = text;
  if (bagWatch.shown !== "ok" || r.notify) log(text);
  if (r.notify) {
    try {
      new Notification("SRO Bot: mochila", { body: text });
    } catch {
      /* sem notificacao do sistema: fica o selo e o log */
    }
  }
}

// ---- Amigo online e mensagem privada (so leitura; ver controller/social) ----

let friendWatch: FriendWatch = newFriendWatch();
let pmWatch: PmWatch = newPmWatch();
let socialBusy = false;

// Selo no topo (fica ate o clique), notificacao do Windows e a linha do log, que e o que
// o Telegram e o historico leem. Nada do texto da mensagem sai daqui.
function socialAlert(pillId: string, text: string, notifyTitle: string, logLine: string): void {
  const pill = $(pillId);
  pill.textContent = text;
  pill.title = `${text} (clique pra limpar)`;
  pill.classList.remove("hidden");
  log(logLine);
  try {
    new Notification(notifyTitle, { body: text });
  } catch {
    /* sem notificacao do sistema: ficam o selo e o log */
  }
}

async function checkFriends(): Promise<void> {
  const r = await window.sro.friends();
  $("soc-friends").textContent = friendsSummary(r, Date.now());
  const step = friendStep(friendWatch, r, Date.now());
  friendWatch = step.watch;
  for (const name of step.entered) socialAlert("friend-alert", `amigo online: ${name}`, "SRO Bot: amigo online", friendLogLine(name));
}

async function checkPrivate(): Promise<void> {
  const msgs = await window.sro.chat(PM_CHANNEL, pmWatch.lastId ?? -1);
  const step = pmStep(pmWatch, msgs, Date.now());
  pmWatch = step.watch;
  $("soc-pm").textContent = msgs === null ? "sem leitura" : `lido às ${new Date().toLocaleTimeString("pt-BR")}`;
  for (const f of step.fresh) socialAlert("pm-alert", `mensagem privada de ${f.peer}`, "SRO Bot: mensagem privada", pmLogLine(f.peer, f.count));
}

// Um por vez: o jogo fechado, o char fora de mundo ou o login em curso zeram as bases
// (a lista do cliente recarrega, e a primeira leitura depois so grava a base).
async function socialTick(readFriendsNow: boolean): Promise<void> {
  if (socialBusy) return;
  if (!polling || !gameOpen || watchdogBusy || loggingIn || outOfWorldSince !== 0) {
    if (!gameOpen || outOfWorldSince !== 0) {
      friendWatch = newFriendWatch();
      pmWatch = newPmWatch();
    }
    return;
  }
  socialBusy = true;
  try {
    await checkPrivate().catch(() => undefined);
    if (readFriendsNow) await checkFriends().catch(() => undefined);
  } finally {
    socialBusy = false;
  }
}

// ---- Lista da mochila e do armazem (so leitura) ----

let invLast: InventoryResult | undefined;
let invAt = 0; // quando invLast foi lido
let invBusy = false;

function clearInventoryView(): void {
  $("inv-rows").replaceChildren();
  $("inv-source").textContent = "";
}

// Nome do item vem do jogo: so textContent, nunca innerHTML. Durante uma leitura a
// tela fica em "lendo..." (digitar no filtro nao troca isso pelo resumo antigo).
function renderInventory(): void {
  if (invBusy) return;
  clearInventoryView();
  if (!invLast) return;
  // Leitura interrompida mostra o que leu, com o resumo dizendo que a lista e PARCIAL.
  const shown = filterItems(invLast.items, ($("inv-filter") as HTMLInputElement).value);
  const label = invLast.kind === "bag" ? "Mochila" : "Armazém";
  const filtered = shown.length !== invLast.items.length ? ` (mostrando ${shown.length})` : "";
  $("inv-summary").textContent = `${label}, lido às ${new Date(invAt).toLocaleTimeString("pt-BR")}: ${inventorySummary(invLast)}${filtered}`;
  if (invLast.source)
    $("inv-source").textContent = `caminho no engine: ${invLast.source}`;
  for (const it of shown) {
    const tr = document.createElement("tr");
    tr.className = "border-t border-line";
    const cells = [
      String(it.slot + 1),
      `${it.name} (${it.id})`,
      it.count === undefined ? "?" : it.count.toLocaleString("pt-BR"),
      it.bound === undefined ? "?" : it.bound ? "sim" : "",
    ];
    cells.forEach((text, i) => {
      const td = document.createElement("td");
      td.className = i === 2 ? "py-1 pr-2 text-right font-mono" : "py-1 pr-2";
      td.textContent = text;
      tr.appendChild(td);
    });
    $("inv-rows").appendChild(tr);
  }
}

async function readInventoryList(kind: InventoryKind): Promise<void> {
  if (invBusy) return;
  invBusy = true;
  invLast = undefined; // o resultado antigo some: nao fica lista velha ao lado de "lendo..."
  clearInventoryView();
  const buttons = [$("btn-inv-bag"), $("btn-inv-warehouse")] as HTMLButtonElement[];
  buttons.forEach((b) => (b.disabled = true));
  $("inv-summary").textContent = "lendo...";
  try {
    invLast = await window.sro.inventory(kind);
  } catch (e) {
    invLast = { ok: false, kind, items: [], erro: e instanceof Error ? e.message : String(e) };
  } finally {
    invBusy = false; // o botao volta mesmo se a leitura falhar
    invAt = Date.now();
    buttons.forEach((b) => (b.disabled = false));
  }
  renderInventory();
}

// ---- Alarme de EXP/h (training time x10 acabando sem ninguem ver) ----

let ratePoints: RatePoint[] = [];
let rateWatch: ExpWatch = { low: false };

async function checkExpRate(): Promise<void> {
  const p = await window.sro.player().catch(() => undefined);
  if (!p?.ok || typeof p.level !== "number" || typeof p.exp !== "number") return;
  const now = Date.now();
  ratePoints.push({ ts: now, level: p.level, exp: p.exp, maxExp: typeof p.maxExp === "number" ? p.maxExp : 0, training: trainRunning && !p.dead });
  ratePoints = ratePoints.filter((x) => x.ts >= now - EXP_KEEP_MS);
  const r = expWatchStep(rateWatch, ratePoints, now);
  rateWatch = r.watch;
  const pill = $("exp-alert");
  if (r.notify) {
    const text = expDropText(r.notify.recent, r.notify.ref);
    pill.title = text;
    pill.classList.remove("hidden");
    log(text);
    try {
      new Notification("SRO Bot: EXP/h", { body: text });
    } catch {
      /* sem notificacao do sistema: fica o selo e o log */
    }
  }
  if (r.cleared) {
    pill.classList.add("hidden");
    log("EXP/h voltou ao normal.");
  }
}

// ---- Conta do jogo (ID e senha pro login do SDK) ----

function showCred(has: boolean, msg?: string): void {
  $("cred-status").textContent = msg ?? (has ? "ID e senha salvos (criptografados)." : "nenhum salvo.");
}

async function wireCred(): Promise<void> {
  const id = $("cred-id") as HTMLInputElement;
  const pwd = $("cred-pwd") as HTMLInputElement;
  $("btn-cred-save").addEventListener("click", async () => {
    if (!id.value.trim() || !pwd.value) return showCred(false, "preencha o ID e a senha.");
    const r = await window.sro.credSet(id.value, pwd.value);
    pwd.value = "";
    id.value = "";
    showCred(r.has, r.ok ? undefined : "nao salvou: " + (r.erro ?? "erro"));
  });
  $("btn-cred-clear").addEventListener("click", async () => {
    const r = await window.sro.credSet("", "");
    showCred(r.has, r.ok ? "apagado." : "nao apagou: " + (r.erro ?? "erro"));
  });
  showCred((await window.sro.credGet()).has);
}

// ---- Avisos no Telegram ----

function showTg(st: TgState, msg?: string): void {
  const s = st.settings;
  ($("tg-enabled") as HTMLInputElement).checked = s.enabled;
  ($("tg-problems") as HTMLInputElement).checked = s.problems;
  ($("tg-done") as HTMLInputElement).checked = s.done;
  ($("tg-social") as HTMLInputElement).checked = s.social;
  const linked = s.chatId !== undefined;
  ($("btn-tg-test") as HTMLButtonElement).disabled = !linked;
  ($("btn-tg-link") as HTMLButtonElement).disabled = !st.hasToken;
  const base = !st.hasToken ? "sem token." : linked ? `ligado ao chat de ${s.chatName || "voce"}${s.enabled ? "" : " (avisos desligados)"}.` : "token salvo; mande um \"oi\" pro bot e clique em Ligar.";
  $("tg-status").textContent = msg ?? (st.erro ? "erro: " + st.erro : base);
}

async function wireTelegram(): Promise<void> {
  const token = $("tg-token") as HTMLInputElement;
  const status = (m: string) => ($("tg-status").textContent = m);
  $("btn-tg-save").addEventListener("click", async () => {
    if (!token.value.trim()) return status("cole o token do @BotFather.");
    const r = await window.sro.tgSet({}, token.value);
    token.value = "";
    showTg(r, r.ok ? undefined : "nao salvou: " + (r.erro ?? "erro"));
  });
  $("btn-tg-link").addEventListener("click", async () => {
    status("procurando a sua mensagem pro bot...");
    const r = await window.sro.tgLink();
    showTg(r, r.ok ? `ligado ao chat de ${r.settings.chatName || "voce"}; mandei uma mensagem de teste.` : r.erro);
  });
  $("btn-tg-test").addEventListener("click", async () => {
    const r = await window.sro.tgTest();
    showTg(r, r.ok ? "teste enviado." : "nao foi: " + (r.erro ?? "erro"));
  });
  $("btn-tg-clear").addEventListener("click", async () => {
    const r = await window.sro.tgSet({}, "");
    showTg(r, r.ok ? "token apagado." : "nao apagou: " + (r.erro ?? "erro"));
  });
  for (const [id, key] of [["tg-enabled", "enabled"], ["tg-problems", "problems"], ["tg-done", "done"], ["tg-social", "social"]] as const) {
    $(id).addEventListener("change", async () => showTg(await window.sro.tgSet({ [key]: ($(id) as HTMLInputElement).checked })));
  }
  showTg(await window.sro.tgGet());
}

// ---- Painel web (main/web.ts): ligar, rede da casa, porta e links ----
function showWebPanel(st: WebPanelState, msg?: string): void {
  ($("web-enabled") as HTMLInputElement).checked = st.config.enabled;
  ($("web-access") as HTMLSelectElement).value = st.config.access;
  $("web-ts").textContent = st.config.enabled ? tailscaleHint(st) : "";
  ($("web-port") as HTMLInputElement).value = String(st.config.port);
  ($("btn-web-token") as HTMLButtonElement).disabled = !st.running;
  const box = $("web-urls");
  box.textContent = "";
  for (const u of st.urls) {
    const row = document.createElement("div");
    row.className = "flex items-center gap-2";
    const code = document.createElement("code");
    code.className = "flex-1 truncate text-xs text-gray-300";
    code.textContent = u;
    const copy = document.createElement("button");
    copy.className = "btn";
    copy.textContent = "Copiar";
    copy.addEventListener("click", () => void navigator.clipboard.writeText(u).then(() => ($("web-status").textContent = "link copiado.")));
    row.append(code, copy);
    box.appendChild(row);
  }
  $("web-status").textContent =
    msg ?? (st.erro ? "erro: " + st.erro : st.running ? WEB_ACCESS_TEXT[st.config.access] : "desligado.");
}

const WEB_ACCESS_TEXT: Record<WebAccess, string> = {
  local: "ligado so neste PC.",
  lan: "ligado na rede da casa.",
  tailscale: "ligado pelo Tailscale (este PC e os aparelhos da sua tailnet).",
};

// O que falta pro celular abrir de fora de casa.
function tailscaleHint(st: WebPanelState): string {
  const ts = st.tailscale;
  if (st.config.access !== "tailscale" || !ts) return "";
  if (!ts.installed) return "Tailscale nao encontrado neste PC. Instale pelo site tailscale.com/download no PC e no celular e entre com a mesma conta nos dois.";
  if (ts.state === "needs-login") return "O Tailscale deste PC esta sem login. Abra o Tailscale na bandeja do Windows e entre na sua conta.";
  if (ts.state === "stopped") return "O Tailscale deste PC esta desligado. Ligue pela bandeja do Windows (Connect).";
  if (!ts.ips.length) return "O Tailscale ainda nao deu IP a este PC. Espere alguns segundos e clique em Atualizar.";
  return `Tailscale conectado${ts.dnsName ? " como " + ts.dnsName : ""}. No celular, ligue o Tailscale (mesma conta) e abra o link ${ts.dnsName ? "com esse nome" : "com o IP 100.x"}. Funciona fora de casa, no 4G.`;
}

async function wireWebPanel(): Promise<void> {
  const save = async () => {
    const port = Number(($("web-port") as HTMLInputElement).value);
    const access = ($("web-access") as HTMLSelectElement).value as WebAccess;
    showWebPanel(await window.sro.webSet({ enabled: ($("web-enabled") as HTMLInputElement).checked, access, port }));
  };
  $("web-enabled").addEventListener("change", () => void save());
  $("web-access").addEventListener("change", () => void save());
  $("btn-web-refresh").addEventListener("click", async () => showWebPanel(await window.sro.webGet()));
  $("web-port").addEventListener("change", () => void save());
  $("btn-web-token").addEventListener("click", async () => {
    if (!confirm("Gerar um token novo? Todo aparelho que ja tinha o link perde o acesso.")) return;
    const st = await window.sro.webNewToken();
    showWebPanel(st, st.erro ? "erro: " + st.erro : "token novo gerado; abra o link de novo no celular.");
  });
  showWebPanel(await window.sro.webGet());
}

// ---- Historico (Farm & Hunting) ----

const fmtNum = (n: number) => n.toLocaleString("pt-BR");

async function refreshHistory(): Promise<void> {
  const hours = parseInt(($("hist-hours") as HTMLSelectElement).value, 10) || 24;
  const h = await window.sro.histSummary(hours);
  const tbody = $("hist-areas");
  tbody.innerHTML = "";
  if (!h.areas.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-xs text-muted">sem dados ainda (${h.samples} amostra(s); grava 1 por minuto com o bot rodando)</td></tr>`;
  }
  for (const a of h.areas) {
    const tr = document.createElement("tr");
    for (const v of [a.area, `${Math.floor(a.minutes / 60)}h${String(a.minutes % 60).padStart(2, "0")}`, fmtNum(a.expPerHour),
      a.minHpPct !== undefined ? `${a.minHpPct}%` : "-", String(a.deaths)]) {
      const td = document.createElement("td");
      td.textContent = v;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  $("hist-events").textContent = h.events.length
    ? h.events.map((e) => `${new Date(e.ts).toLocaleTimeString()} [${e.kind}] ${e.text}`).join("\n")
    : "-";
}

function setConn(state: "on" | "off" | "wait", text: string): void {
  const dot = $("conn-dot");
  const txt = $("conn-text");
  dot.className =
    "w-2 h-2 rounded-full " +
    (state === "on" ? "bg-ok" : state === "wait" ? "bg-warn" : "bg-muted");
  txt.textContent = text;
}

function setInstStatus(text: string, cls: string): void {
  const el = $("inst-status");
  el.textContent = text;
  el.className = "pill " + cls;
}

// Limpa os vitais na tela (char fora de mundo): evita mostrar valor estagnado.
function clearVitals(): void {
  $("p-name").textContent = "-";
  $("p-initial").textContent = "?";
  $("p-level").textContent = "-";
  for (const id of ["p-x", "p-y", "p-z"]) $(id).textContent = "-";
  for (const [bar, txt] of [
    ["p-hp", "p-hp-txt"],
    ["p-mp", "p-mp-txt"],
    ["p-rage", "p-rage-txt"],
  ]) {
    ($(bar) as HTMLElement).style.width = "0%";
    $(txt).textContent = "-";
  }
  ($("p-exp") as HTMLElement).style.width = "0%";
  // O loop do Treino segue rodando com o char fora de mundo por um instante (viagem,
  // troca de cena): a etiqueta apagava aqui e nao acendia mais.
  setAf(trainRunning);
}

function renderPlayer(p: PlayerState): void {
  $("p-raw").textContent = JSON.stringify(p, null, 2);
  if (!p.ok) {
    $("p-sub").textContent = p.erro ?? "sem leitura";
    setInstStatus("aguardando", "bg-ink-600 text-warn");
    clearVitals();
    return;
  }
  // O pill do Treino reflete o clique do botao (intencao do bot). Nao uso o
  // autoPlayOn do engine aqui: a leitura dele oscila e faria o pill piscar.
  if (p.dead) setInstStatus("morto", "bg-ink-600 text-danger");
  else if (p.inCombat) setInstStatus("em combate", "bg-ink-600 text-warn");
  else setInstStatus("online", "bg-ink-600 text-ok");
  const name = p.name && p.name.length ? p.name : "-";
  $("p-name").textContent = name;
  $("p-initial").textContent = name !== "-" ? name[0].toUpperCase() : "?";
  $("p-sub").textContent = `ptr ${p.player ?? "-"}`;
  const c = p.corrected ?? [0, 0, 0];
  $("p-x").textContent = c[0].toFixed(1);
  $("p-y").textContent = c[1].toFixed(1);
  $("p-z").textContent = c[2].toFixed(1);
  $("p-level").textContent = p.level != null ? String(p.level) : "-";
  const exp = p.exp ?? 0;
  const maxExp = p.maxExp ?? 0;
  const pct = maxExp > 0 ? Math.min(100, (exp / maxExp) * 100) : 0;
  ($("p-exp") as HTMLElement).style.width = `${pct.toFixed(1)}%`;

  const bar = (cur: number, max: number, barId: string, txtId: string) => {
    const w = max > 0 ? Math.min(100, (cur / max) * 100) : 0;
    ($(barId) as HTMLElement).style.width = `${w.toFixed(1)}%`;
    $(txtId).textContent = max > 0 ? `${cur}/${max}` : "-";
  };
  bar(p.hp ?? 0, p.maxHp ?? 0, "p-hp", "p-hp-txt");
  bar(p.mp ?? 0, p.maxMp ?? 0, "p-mp", "p-mp-txt");
  ($("p-rage") as HTMLElement).style.width = `${ragePct(p.rage).toFixed(0)}%`;
  $("p-rage-txt").textContent = rageText(p.rage);
  updateStats(p);
}

// ---- Estatisticas de sessao (derivadas do polling) ----

interface Stats {
  start: number;
  samples: number;
  startLevel: number;
  lastLevel: number;
  lastExp: number;
  lastMaxExp: number;
  totalExp: number;
  distance: number;
  lastPos?: [number, number, number];
  deaths: number;
  kills: number;
  lastKills?: number;
  lastDead: boolean;
  combatMs: number;
  lastTime: number;
  cur?: PlayerState;
  loot: LootStats; // gold e drops (controller/loot)
}
let stats: Stats | null = null;

function resetStats(): void {
  stats = {
    start: Date.now(),
    samples: 0,
    startLevel: 0,
    lastLevel: 0,
    lastExp: 0,
    lastMaxExp: 0,
    totalExp: 0,
    distance: 0,
    deaths: 0,
    kills: 0,
    lastDead: false,
    combatMs: 0,
    lastTime: 0,
    loot: newLoot(),
  };
  lootBagAt = 0;
  renderStats();
}

function updateStats(p: PlayerState): void {
  if (!stats) resetStats();
  const s = stats!;
  s.samples++;
  s.cur = p;
  const exp = p.exp ?? 0;
  const maxExp = p.maxExp ?? 0;
  const level = p.level ?? 0;
  if (s.samples === 1) {
    s.startLevel = level;
    s.lastLevel = level;
    s.lastExp = exp;
    s.lastMaxExp = maxExp;
  } else {
    if (level === s.lastLevel) {
      if (exp >= s.lastExp) s.totalExp += exp - s.lastExp;
    } else if (level > s.lastLevel) {
      // ganhou nivel: exp ate o fim do nivel anterior + exp do novo
      s.totalExp += Math.max(0, s.lastMaxExp - s.lastExp) + exp;
    }
    s.lastLevel = level;
    s.lastExp = exp;
    s.lastMaxExp = maxExp;
  }
  const pos = p.corrected;
  if (pos && s.lastPos) {
    const d = Math.hypot(pos[0] - s.lastPos[0], pos[2] - s.lastPos[2]);
    if (d < 500) s.distance += d; // ignora teleporte/troca de mapa
  }
  if (pos) s.lastPos = pos;

  // mortes (transicao vivo -> morto) e tempo em combate
  const now = Date.now();
  if (p.dead && !s.lastDead) s.deaths++;
  const k = killStep(s.lastKills, p.kills);
  s.kills += k.gained;
  s.lastKills = k.last;
  s.lastDead = !!p.dead;
  if (s.lastTime && p.inCombat) {
    const dt = now - s.lastTime;
    if (dt < 10000) s.combatMs += dt; // ignora gaps grandes
  }
  s.lastTime = now;

  renderStats();
}

function fmtDur(ms: number): string {
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

// ---- Gold e drops por hora (so leitura; ver controller/loot) ----

let lootBagAt = 0; // ultima leitura da mochila (0 = ainda nao leu depois do Zerar)
let lootBusy = false;
const dropNames = new Map<number, string>();

// Tabela dos itens que mais subiram. Nome do jogo so por textContent.
function renderDropRows(loot: LootStats, hours: number): void {
  const rows = dropRows(loot, dropNames, hours);
  const body = $("s-drop-rows");
  body.replaceChildren();
  for (const r of rows) {
    const tr = document.createElement("tr");
    tr.className = "border-t border-line";
    [`${r.name} (${r.id})`, r.units.toLocaleString("pt-BR"), `${r.perHour.toLocaleString("pt-BR")}/h`].forEach((text, i) => {
      const td = document.createElement("td");
      td.className = i === 0 ? "py-1 pr-2" : "py-1 pr-2 text-right font-mono";
      td.textContent = text;
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
  $("s-drop-empty").classList.toggle("hidden", rows.length > 0);
}

// Uma rodada de gold (a cada 30 s) e, de 3 em 3 min, da mochila. Uma por vez. Sem bot
// rodando, jogo fechado ou char fora de mundo nao le; atividade, login, vigia e venda do
// bot so renovam a base (o que elas dao ou gastam nao e drop nem farm).
async function lootTick(): Promise<void> {
  if (lootBusy || !polling || !gameOpen || outOfWorldSince !== 0) return;
  if (!stats) resetStats();
  const s = stats!;
  const withBag = Date.now() - lootBagAt >= LOOT_BAG_EVERY_MS;
  lootBusy = true;
  try {
    const known = Object.keys(s.loot.last?.counts ?? {}).map(Number);
    const r = await window.sro.loot(withBag, known);
    if (stats !== s) return; // "Zerar" no meio da leitura: essa rodada era da sessao antiga
    const paused = activitiesRunning || contBusy || gbBusy || swBusy || hrBusy || watchdogBusy || loggingIn || r.selling;
    s.loot = lootStep(s.loot, { gold: r.gold, sold: r.sold, counts: r.counts, incomplete: r.incomplete, potions: r.potions, paused });
    if (withBag) lootBagAt = Date.now();
    const missing = Object.keys(s.loot.drops).map(Number).filter((id) => !dropNames.has(id)).slice(0, 20);
    if (missing.length) {
      const nm: Record<number, string> = await window.sro.itemNames(missing).catch(() => ({}));
      for (const id of missing) if (typeof nm[id] === "string" && nm[id]) dropNames.set(id, nm[id]);
    }
    renderStats();
  } catch {
    /* leitura falhou: tenta na proxima rodada */
  } finally {
    lootBusy = false;
  }
}

function renderStats(): void {
  if (!stats) {
    return;
  }
  const s = stats;
  const upMs = Date.now() - s.start;
  const upH = upMs / 3600000;
  const rate = upH > 0 ? s.totalExp / upH : 0;
  const exp = s.cur?.exp ?? 0;
  const maxExp = s.cur?.maxExp ?? 0;
  const pct = maxExp > 0 ? (exp / maxExp) * 100 : 0;
  const expPerSec = upMs > 0 ? s.totalExp / (upMs / 1000) : 0;
  const remain = Math.max(0, maxExp - exp);
  $("s-uptime").textContent = fmtDur(upMs);
  $("s-exprate").textContent = Math.round(rate).toLocaleString() + "/h";
  $("s-eta").textContent = expPerSec > 0 ? fmtDur((remain / expPerSec) * 1000) : "-";
  $("s-levels").textContent = String((s.cur?.level ?? s.startLevel) - s.startLevel);
  $("s-exp").textContent = `${pct.toFixed(2)}%`;
  $("s-expgain").textContent = Math.round(s.totalExp).toLocaleString();
  $("s-dist").textContent = Math.round(s.distance).toLocaleString();
  $("s-samples").textContent = String(s.samples);
  // Engine sem contador de abates (antes do hook com o Killer): "-".
  $("s-kills").textContent = s.lastKills === undefined ? "-" : String(s.kills);
  $("s-killrate").textContent = s.lastKills === undefined || upH <= 0 ? "-" : `${Math.round(s.kills / upH)}/h`;
  const lr = lootRates(s.loot, upH);
  const fmtSigned = (n: number) => (n > 0 ? "+" : "") + n.toLocaleString("pt-BR");
  $("s-goldrate").textContent = s.loot.last?.gold === undefined ? "-" : `${fmtSigned(lr.goldPerHour)}/h`;
  $("s-goldgain").textContent = s.loot.last?.gold === undefined ? "-" : s.loot.goldGained.toLocaleString("pt-BR");
  $("s-goldspent").textContent = s.loot.last?.gold === undefined ? "-" : s.loot.goldSpent.toLocaleString("pt-BR");
  $("s-droprate").textContent = s.loot.last?.counts === undefined ? "-" : `${lr.dropsPerHour.toLocaleString("pt-BR")}/h`;
  $("s-drops").textContent = s.loot.last?.counts === undefined ? "-" : lr.dropUnits.toLocaleString("pt-BR");
  renderDropRows(s.loot, upH);
  $("s-deaths").textContent = String(s.deaths);
  $("s-combat").textContent = s.combatMs > 0 ? fmtDur(s.combatMs) : "0s";
  $("s-hp").textContent = s.cur?.maxHp ? `${s.cur.hp}/${s.cur.maxHp}` : "-";
  $("s-mp").textContent = s.cur?.maxMp ? `${s.cur.mp}/${s.cur.maxMp}` : "-";
}

let polling = false;
let timer: number | undefined;
let loggingIn = false;
let gameOpen = false;
let watchdogBusy = false;
let lastWatchdog = 0;
let activitiesRunning = false;
let outOfWorldSince = 0; // 0 = em mundo
// O loading entre andares da torre tira o char de mundo por 5 a 7 s; logout de
// verdade nao volta sozinho.
const LOGIN_AFTER_OUT_MS = 15000;

// Rotulos dos botoes conforme o estado (toggle).
function setGameBtn(): void {
  ($("btn-game") as HTMLButtonElement).textContent = gameOpen ? "Fechar jogo" : "Abrir jogo";
}
function setBotBtn(): void {
  ($("btn-bot") as HTMLButtonElement).textContent = polling ? "Parar bot" : "Iniciar bot";
}

// Auto-login automatico: se o checkbox estiver marcado e o char estiver fora de
// mundo, dispara o login. O guard evita reentrar a cada leitura (polling de 1s).
// Falhas seguidas do auto-login. O cliente congelado no voo do teleporte entre
// mapas (visto 2026-11-07 07:18, 09:36 e 09:45: tela parada no ceu, "nada
// visivel") nunca volta sozinho; depois de LOGIN_FAILS_RESTART falhas o vigia
// reinicia o jogo. A espera do login da conta nao conta: o prazo dela anda junto.
const LOGIN_FAILS_RESTART = 2;
let loginFails = 0;

async function maybeAutoLogin(): Promise<void> {
  const chk = document.getElementById("chk-login") as HTMLInputElement | null;
  if (!chk?.checked || loggingIn) return;
  loggingIn = true;
  log("auto-login: char fora de mundo, logando...");
  let ok = false;
  try {
    const r = await window.sro.autoLogin();
    ok = r.ok;
    log(r.ok ? "auto-login: em mundo." : "auto-login nao concluiu.");
  } catch (e) {
    log("auto-login falhou: " + String(e));
  } finally {
    loggingIn = false;
  }
  loginFails = ok ? 0 : loginFails + 1;
  if (loginFails >= LOGIN_FAILS_RESTART && polling && gameOpen && !watchdogBusy) {
    loginFails = 0;
    await reopenGame(`auto-login falhou ${LOGIN_FAILS_RESTART} vezes seguidas (cliente travado?); reiniciando o jogo...`);
  }
}

// Jogo travado ou desconectado sem aviso ("Connecting..." infinito, visto ao
// vivo no char principal): com o Treino rodando, EXP, HP e posicao parados por tanto tempo
// reiniciam o jogo. So EXP parado nao basta: em 2026-11-07 06:13 o char principal ficou
// preso no ponto apanhando (HP mudando, servidor vivo), o reinicio deixou o char
// sozinho no meio dos monstros e ele morreu. Preso e com o jogo vivo e o Treino
// que resolve (desliga e religa a caca, depois troca de ponto).
const STALL_RESTART_MS = 8 * 60 * 1000;
let liveSeen = "";
let liveChangedAt = Date.now();

// EXP, HP e posicao (metro a metro): muda quando o servidor manda algo.
function liveKey(p: PlayerState): string {
  const c = p.corrected ?? [0, 0, 0];
  return `${p.exp}|${p.hp}|${Math.round(c[0])}|${Math.round(c[2])}`;
}

async function readOnce(): Promise<void> {
  try {
    const p = await window.sro.player();
    webLast = { p, at: Date.now() };
    renderPlayer(p);
    if (p.ok && liveKey(p) !== liveSeen) {
      liveSeen = liveKey(p);
      liveChangedAt = Date.now();
    }
    if (p.ok) outOfWorldSince = 0;
    else if (!outOfWorldSince) outOfWorldSince = Date.now();
    else if (Date.now() - outOfWorldSince >= LOGIN_AFTER_OUT_MS) void maybeAutoLogin();
  } catch (e) {
    log("erro ao ler: " + String(e));
  }
}

function startPolling(): void {
  liveChangedAt = Date.now();
  polling = true;
  if (!stats) resetStats();
  const loop = async () => {
    if (!polling) return;
    await readOnce();
    if (Date.now() - lastWatchdog >= 5000) {
      lastWatchdog = Date.now();
      void watchdog(); // nao bloqueia o loop; reabre o jogo se tiver caido
    }
    timer = window.setTimeout(loop, 1000);
  };
  loop();
  log("leitura iniciada (1s)");
}

function startBot(): { ok: boolean; erro?: string } {
  if (polling) return { ok: true };
  if (!gameOpen) {
    log("abra o jogo primeiro (Abrir jogo).");
    return { ok: false, erro: "abra o jogo primeiro pelo app no PC" };
  }
  startPolling();
  setBotBtn();
  log("bot iniciado: rodando atividades ativas.");
  void runEnabledActivities();
  return { ok: true };
}

function stopBot(): { ok: boolean } {
  if (!polling) return { ok: true };
  stopPolling();
  void stopActivities();
  setBotBtn();
  return { ok: true };
}

// ---- Painel web: o que esta tela manda pro main a cada 1 s ----
// Leitura com mais de 5 s (bot parado: o polling nao roda) nao vai: o celular
// mostraria HP e estado velhos como se fossem de agora.
let webLast: { p: PlayerState; at: number } | null = null;
const WEB_FRESH_MS = 5000;

function webSnapshot(): Record<string, unknown> {
  const fresh = webLast && Date.now() - webLast.at <= WEB_FRESH_MS ? webLast.p : null;
  const p = fresh?.ok ? fresh : null;
  const s = stats;
  const upMs = s ? Date.now() - s.start : 0;
  const maxExp = p?.maxExp ?? 0;
  const lines = ($("log").textContent ?? "").split("\n").filter((l) => l.trim()).slice(0, 12);
  return {
    name: p?.name || s?.cur?.name || "",
    level: p?.level ?? null,
    expPct: p && maxExp > 0 ? ((p.exp ?? 0) / maxExp) * 100 : null,
    hp: p?.hp ?? null,
    maxHp: p?.maxHp ?? null,
    mp: p?.mp ?? null,
    maxMp: p?.maxMp ?? null,
    state: !p ? "fora" : p.dead ? "morto" : p.inCombat ? "combate" : "online",
    gameOpen,
    botRunning: polling,
    expPerHour: s && polling && upMs > 60000 ? s.totalExp / (upMs / 3600000) : null,
    sessionMs: s && polling ? upMs : null,
    notice: stopNotice ? stopNotice.text : "",
    log: lines,
  };
}

function stopPolling(): void {
  polling = false;
  if (timer) window.clearTimeout(timer);
  log("leitura parada");
}

function wire(): void {
  // Botao do JOGO: abre (emulador + injeta engine + sobe o jogo) ou, se ja
  // estiver aberto, fecha (devolve as libs ao que estavam antes, md5 conferido).
  $("btn-game").addEventListener("click", async () => {
    const btn = $("btn-game") as HTMLButtonElement;
    btn.disabled = true;
    if (!gameOpen) {
      setConn("wait", "abrindo jogo...");
      log("abrindo emulador, injetando engine e subindo o jogo...");
      const r = await window.sro.inject();
      if (r.ok) {
        gameOpen = true;
        setConn("on", "jogo aberto :27105");
        log("jogo aberto. logue (ou marque Auto-login) e clique em Iniciar bot.");
      } else {
        setConn("off", "falhou");
        log("abrir jogo falhou: " + (r.erro ?? "erro"));
      }
    } else {
      if (polling) { stopPolling(); setBotBtn(); }
      setConn("wait", "fechando jogo...");
      log("fechando o jogo e restaurando (md5)...");
      const r = await window.sro.restore();
      if (r.ok) {
        gameOpen = false;
        setConn("off", "jogo fechado");
        log("jogo fechado e restaurado ao estado original.");
      } else if (/offline|not found|no devices/i.test(r.erro ?? "")) {
        // Emulador fechado por fora: sem isso o botao ficava preso em "Fechar jogo".
        gameOpen = false;
        setConn("off", "emulador fechado");
        log("o emulador esta fechado, nada a restaurar agora. o jogo segue injetado ate a proxima vez que voce abrir e fechar o jogo pelo app.");
      } else {
        log("fechar/restaurar falhou: " + (r.erro ?? "erro"));
      }
    }
    setGameBtn();
    btn.disabled = false;
  });

  // Botao do BOT: inicia o monitoramento e roda as atividades marcadas (Ativa);
  // parar encerra tudo.
  $("btn-bot").addEventListener("click", () => void (polling ? stopBot() : startBot()));
  // O painel web (celular) liga e desliga pelo mesmo caminho do botao.
  window.sro.onWebCommand(async (action) => (action === "start" ? startBot() : stopBot()));
  window.setInterval(() => window.sro.webStatus(webSnapshot()), 1000);

  // Checkbox de auto-login: persiste a preferencia; o disparo acontece no
  // polling quando o char esta fora de mundo (ver maybeAutoLogin).
  const chk = $("chk-login") as HTMLInputElement;
  try {
    chk.checked = gameStore.getItem("autologin") === "1";
  } catch {
    /* localStorage pode falhar em janela privada; ignora */
  }
  chk.addEventListener("change", () => {
    try {
      gameStore.setItem("autologin", chk.checked ? "1" : "0");
    } catch {
      /* ignora */
    }
    log(chk.checked ? "auto-login ligado." : "auto-login desligado.");
  });
  // Cada origem no main ja prefixa a sua ([login], [tower], [continental], [watchdog]).
  window.sro.onLog((m) => log(m));

  // Versao e atualizacao: o botao so aparece com a versao nova ja baixada; instalar
  // so com o clique (ver main/updater.ts).
  void window.sro.appVersion().then((v) => ($("app-version").textContent = `v${v}`));
  const showUpdate = (s: UpdateUiState) => {
    const btn = $("btn-update") as HTMLButtonElement;
    const ver = $("app-version");
    btn.classList.toggle("hidden", s.kind !== "ready");
    if (s.kind === "ready") btn.textContent = `Atualizar para v${s.version}`;
    ver.title = s.kind === "off" || s.kind === "error" ? s.reason ?? "" : s.kind === "downloading" ? `baixando v${s.version}${s.pct !== undefined ? ` (${s.pct}%)` : ""}` : "";
  };
  void window.sro.updateState().then(showUpdate);
  window.sro.onUpdate(showUpdate);
  $("btn-update").addEventListener("click", async () => {
    const btn = $("btn-update") as HTMLButtonElement;
    btn.disabled = true;
    // O app novo abre o jogo (so reconecta) e religa o bot se estavam ligados.
    if (!(await window.sro.updateInstall({ game: gameOpen, bot: polling }))) btn.disabled = false;
  });

  // Acabou de atualizar: volta como estava (Abrir jogo so reconecta com o char em
  // mundo; Iniciar bot so depois do jogo aberto).
  void window.sro.updateResume().then(async (r) => {
    if (!r || (!r.game && !r.bot)) return;
    log(`atualizado para ${$("app-version").textContent || "a versao nova"}: ${r.bot ? "reabrindo o jogo e religando o bot" : "reabrindo o jogo"}.`);
    if (!gameOpen) ($("btn-game") as HTMLButtonElement).click();
    const t0 = Date.now();
    while (!gameOpen && Date.now() - t0 < 180000) await new Promise((res) => setTimeout(res, 1000));
    if (!gameOpen) {
      log("o jogo nao abriu depois da atualizacao; abra e inicie o bot a mao.");
      return;
    }
    if (r.bot && !polling) ($("btn-bot") as HTMLButtonElement).click();
  });

  $("btn-once").addEventListener("click", readOnce);
  $("btn-stats-reset").addEventListener("click", resetStats);
  $("btn-inv-bag").addEventListener("click", () => void readInventoryList("bag"));
  $("btn-inv-warehouse").addEventListener("click", () => void readInventoryList("warehouse"));
  $("inv-filter").addEventListener("input", renderInventory);

  applyTrainUi(loadTrainConfig());
  for (const id of ["tr-deaths", "tr-potions", "tr-sw-few", "tr-sw-min", "tr-sw-radius", "tr-sw-deaths-on", "tr-sw-deaths",
    "tr-stop-level-on", "tr-stop-level", "tr-stop-exp", "tr-stop-gold-on", "tr-stop-gold", "tr-home-on", "tr-team-on", "tr-team-same", "tr-team-lead", "tr-team-auto", "tr-team-req", "tr-team-invite", "tr-team-accept",
    "tr-team-accept-fg", "tr-team-follow", "tr-team-buff", "tr-sw-hp-on", "tr-sw-hp", "tr-booster", "tr-buff-dano", "tr-buff-vip", "tr-berserk", "tr-devil", "tr-skills", "tr-sell", "tr-players", "tr-revive-scroll",
    "tr-flt-monster", "tr-flt-elite", "tr-flt-boss"])
    $(id).addEventListener("change", saveTrainConfig);
  $("btn-tr-flt-near").addEventListener("click", () => void showNearbySpecies());
  // Entrar num time aberto e criar um time sao um ou outro.
  $("tr-team-on").addEventListener("change", () => {
    if (checked("tr-team-on")) ($("tr-team-lead") as HTMLInputElement).checked = false;
    saveTrainConfig();
  });
  $("tr-team-lead").addEventListener("change", () => {
    if (checked("tr-team-lead")) ($("tr-team-on") as HTMLInputElement).checked = false;
    saveTrainConfig();
  });
  $("btn-tr-spot").addEventListener("click", async () => {
    const r = await window.sro.trainSpot();
    if (!r.ok || !r.spot) {
      log("salvar ponto falhou: " + (r.erro ?? "erro"));
      return;
    }
    trainSpots.push({ ...r.spot, range: 150 });
    saveTrainConfig();
    showTrainSpots();
    log(`ponto ${trainSpots.length} salvo: ${spotLabel(r.spot)}${r.spot.channel ? `, canal ${r.spot.channel}` : ""}`);
  });
  $("btn-tr-spot-clear").addEventListener("click", () => {
    trainSpots = [];
    saveTrainConfig();
    showTrainSpots();
    log("pontos de treino limpos.");
  });
  $("btn-tr-home").addEventListener("click", async () => {
    const r = await window.sro.trainSpot();
    if (!r.ok || !r.spot) {
      log("salvar cidade falhou: " + (r.erro ?? "erro"));
      return;
    }
    trainHome = { scene: r.spot.scene, x: r.spot.x, y: r.spot.y, z: r.spot.z };
    saveTrainConfig();
    showTrainSpots();
    log("cidade salva: " + spotLabel(trainHome));
  });
  $("btn-af-on").addEventListener("click", () => {
    log("ligando treino...");
    void runTrainActivity(true, true);
  });
  $("btn-af-off").addEventListener("click", async () => {
    log("parando treino...");
    await runTrainActivity(false);
    log("treino parado.");
  });

  // Checkboxes "Ativa" das atividades (persistidos): Iniciar bot roda as marcadas.
  wireActivityFlag("act-train", "act-train");
  wireActivityFlag("act-tower", "act-tower");
  wireActivityFlag("act-cont", "act-cont");
  wireActivityFlag("act-firm", "act-firm");
  wireActivityFlag("act-mainquest", "act-mainquest");
  wireActivityFlag("act-guild", "act-guild");
  wireActivityFlag("act-guildboss", "act-guildboss");
  wireActivityFlag("act-sekhmet", "act-sekhmet");
  wireActivityFlag("act-horserace", "act-horserace");
  loadSekhmetConfig();
  $("sw-buffs").addEventListener("change", saveSekhmetConfig);
  wireActivityFlag("act-actchest", "act-actchest");
  wireActivityFlag("act-freebies", "act-freebies");
  wireActivityFlag("fb-donate", "fb-donate");
  wireActivityFlag("act-qigong", "act-qigong");
  wireActivityFlag("act-cards", "act-cards");
  loadGuildBossConfig();
  $("btn-gb-save")?.addEventListener("click", () => {
    saveGuildBossConfig();
    log("config do Guild Boss salva.");
  });
  applyQigongUi(loadQigongConfig());
  $("btn-qg-save").addEventListener("click", () => {
    saveQigongConfig();
    log("config do Qigong salva.");
  });
  // Convite de Qigong: some em 15 s.
  window.setInterval(() => void maybeAcceptQigong().catch(() => undefined), 4000);
  void window.sro.getSettings().then(showSettings);
  // Outra versao do jogo aberta: confere a cada 15 s (leitura sem root).
  window.setInterval(() => void checkOtherGame(), 15 * 1000);
  $("btn-st-save").addEventListener("click", async () => {
    if (gameOpen) {
      log("feche o jogo antes de trocar a configuracao.");
      return;
    }
    const v = await window.sro.setSettings(readSettingsUi());
    showSettings(v);
    log(v.warn ? `configuracao salva, mas ${v.warn}.` : "configuracao salva.");
  });
  $("btn-st-test").addEventListener("click", () => void testSettingsUi());
  $("btn-diag").addEventListener("click", () => void exportDiagnostic());
  void wireAi();
  $("btn-vpn-on").addEventListener("click", () => void vpnAction(() => window.sro.vpnEnable(lastVpn?.missing ?? [])));
  $("btn-vpn-off").addEventListener("click", () => void vpnAction(() => window.sro.vpnDisable()));
  $("btn-vpn-ping").addEventListener("click", () => void measureVpnPing());
  void refreshVpn();
  wireNotice();
  // Barra lateral de instancias: le a cada 4 s.
  window.setInterval(() => void sessionsTick(false), SESSIONS_EVERY_MS);
  void sessionsTick(true);
  window.setInterval(() => void checkUniques(), UNIQUE_CHECK_MS);
  showContNext();
  $("act-cont").addEventListener("change", showContNext);
  window.setInterval(showContNext, 60 * 1000);
  window.setInterval(() => void runScheduled(), 60 * 1000);
  // Guild Boss fora da fila: em 2026-11-18 ele nao entrou sozinho as 12:00 UTC,
  // quando a janela dos envelopes da guilda segura o Gratis do dia na fila.
  window.setInterval(() => void maybeRunGuildBoss().catch((e) => log(`Guild Boss: checagem falhou: ${String(e)}`)), GB_CHECK_MS);
  window.setInterval(() => void maybeRunSekhmet().catch((e) => log(`Sekhmet War: checagem falhou: ${String(e)}`)), GB_CHECK_MS);
  window.setInterval(() => void maybeRunHorseRace().catch((e) => log(`Horse Racing: checagem falhou: ${String(e)}`)), GB_CHECK_MS);
  window.setInterval(() => void checkTimedEvents().catch(() => undefined), GB_CHECK_MS);
  // Gold e drops por hora das Estatisticas.
  window.setInterval(() => void lootTick(), LOOT_GOLD_EVERY_MS);
  // Amigo online e mensagem privada: o privado a cada 15 s, os amigos a cada 30 s.
  let socialN = 0;
  window.setInterval(() => void socialTick(socialN++ % 2 === 0), 15 * 1000);
  for (const id of ["pm-alert", "friend-alert"]) $(id).addEventListener("click", () => $(id).classList.add("hidden"));
  // Mochila: confere a cada 2 min com o bot rodando e o char em mundo.
  window.setInterval(() => {
    if (polling && !watchdogBusy && !loggingIn && outOfWorldSince === 0) void checkBag().catch(() => undefined);
  }, 2 * 60 * 1000);
  // Historico: uma amostra por minuto com o bot rodando.
  window.setInterval(() => {
    if (polling && !watchdogBusy && !loggingIn) {
      void window.sro.histTick(trainRunning).catch(() => false);
      void checkExpRate().catch(() => undefined);
    }
  }, 60 * 1000);
  // Tunel ligado mas mudo: o check reinicia (ou cai pra rota direta).
  window.setInterval(() => {
    if (polling && !vpnBusy) void window.sro.vpnHealth().then(() => refreshVpn());
  }, 2 * 60 * 1000);
  // IPs do jogo mudam com o servidor: confere de tempos em tempos com o bot rodando.
  window.setInterval(() => {
    if (polling && !vpnBusy) void refreshVpn();
  }, 5 * 60 * 1000);
  applyFirmUi(loadFirmConfig());
  $("btn-fm-save").addEventListener("click", () => {
    saveFirmConfig();
    log("config do Firm salva.");
  });
  applyMainQuestUi(loadMainQuestConfig());
  $("btn-mq-save").addEventListener("click", () => {
    saveMainQuestConfig();
    log("config da Missao principal salva.");
  });
  applyGuildUi(loadGuildConfig());
  $("btn-gu-save").addEventListener("click", () => {
    saveGuildConfig();
    log("config do Guild utilities salva.");
  });

  applyCardAlbumUi(loadCardAlbumConfig());
  $("btn-ca-save").addEventListener("click", () => {
    saveCardAlbumConfig();
    log("config do Album de Cards salva.");
  });
  $("btn-ca-preview").addEventListener("click", () => void previewCardAlbumUi());
  $("btn-ca-run").addEventListener("click", () => {
    if (cardAlbumBusy) return;
    cardAlbumBusy = true;
    void runCardAlbumActivity().finally(() => {
      cardAlbumBusy = false;
    });
  });

  // Demon Locking Tower: carrega a config salva, salvar e rodar (por metodo).
  applyTowerUi(loadTowerConfig());
  $("btn-dlt-save").addEventListener("click", () => {
    saveTowerConfig();
    log("config do Demon Locking Tower salva.");
  });

  // Continental Exploration: mesma ideia.
  applyContUi(loadContConfig());
  $("btn-ce-save").addEventListener("click", () => {
    saveContConfig();
    log("config do Continental Exploration salva.");
  });
  $("btn-ce-run").addEventListener("click", () => {
    if (contBusy) return log("Continental ja esta rodando.");
    if (!polling) return log("Continental: inicie o bot antes de rolar.");
    log("Continental: rodada pedida no botao.");
    void runContinentalRound().catch((e) => log(`Continental falhou: ${String(e)}`));
  });

  document.querySelectorAll<HTMLElement>(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("tab-active"));
      tab.classList.add("tab-active");
      const name = tab.dataset.tab!;
      for (const t of ["status", "map", "chat", "stats", "activities", "tools", "ai"]) {
        $(`tab-${t}`).classList.toggle("hidden", t !== name);
      }
    });
  });
}

// ---- Instancias (barra lateral) ----
// Uma linha por instancia do LDPlayer, lida pelo main (ldconsole list2 + CONN na
// porta de cada uma). A do painel fica com borda dourada e o estado do painel;
// clicar numa outra troca a instancia do painel (botoes do topo, configuracao e
// abas) e recarrega o painel com as configs daquela conta.

const SESSIONS_EVERY_MS = 4000;
let sessionsBusy = false;

const SESSION_COLORS: Record<SessionStatus, string> = {
  stopped: "bg-ink-600 text-muted",
  "no-engine": "bg-ink-600 text-warn",
  login: "bg-ink-600 text-info",
  world: "bg-ink-600 text-ok",
  combat: "bg-ink-600 text-gold",
  dead: "bg-ink-600 text-danger",
};

// Qual instancia o painel controla: nome no topo e no card dela.
function showPanelInst(name: string, index: number): void {
  $("panel-inst").textContent = `${name} (idx ${index})`;
  $("inst-name").textContent = name;
  for (const id of ["btn-game", "btn-bot"]) $(id).title = `Age na instância do painel: ${name} (idx ${index}).`;
}

// Mostra a tela da outra conta. Esta conta segue rodando (bot, Treino,
// atividades); a outra tem a propria tela, com as configs dela.
async function usePanel(row: SessionRow): Promise<void> {
  const r = await window.sro.sessionUsePanel(row.index).catch((e) => ({ ok: false, erro: String(e) }));
  if (!r.ok) log(`troca de conta falhou: ${r.erro ?? "erro"}`);
}

// Oculta ou mostra a janela do LDPlayer da instancia. So a janela: o emulador,
// o jogo e o bot seguem rodando.
async function emuWindow(index: number, name: string, show: boolean): Promise<void> {
  const r = await window.sro.sessionWindow(index, show).catch((e) => ({ ok: false, erro: String(e) }));
  log(r.ok ? `${name}: emulador ${show ? "mostrado" : "oculto"}.` : `${show ? "mostrar" : "ocultar"} emulador falhou: ${r.erro ?? "erro"}`);
}

// Botoes Ocultar/Mostrar de um card. O clique nao chega no card (que troca a conta).
function windowButtons(index: number, name: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "flex gap-1 mt-2";
  for (const [label, show, tip] of [
    ["Ocultar", false, "Esconde a janela do emulador. O bot continua rodando."],
    ["Mostrar", true, "Mostra a janela do emulador e traz pra frente."],
  ] as const) {
    const b = document.createElement("button");
    b.className = "btn !px-2 !py-0.5 !text-xs";
    b.textContent = label;
    b.title = tip;
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      b.disabled = true;
      void emuWindow(index, name, show).finally(() => (b.disabled = false));
    });
    box.append(b);
  }
  return box;
}

function instanceCard(row: SessionRow): HTMLElement {
  const card = document.createElement("div");
  card.className = "panel p-3 cursor-pointer hover:border-gold/40";
  card.title = "Clique pra ver esta conta. O bot desta continua rodando.";
  const top = document.createElement("div");
  top.className = "flex items-center justify-between gap-2";
  const name = document.createElement("span");
  name.className = "text-sm font-medium text-gray-100 truncate";
  name.textContent = row.name;
  const pill = document.createElement("span");
  pill.className = `pill ${SESSION_COLORS[row.status]}`;
  pill.textContent = row.statusText;
  top.append(name, pill);
  const info = document.createElement("div");
  info.className = "text-xs text-muted mt-1 truncate";
  const p = row.player;
  info.textContent = `idx ${row.index}${p?.ok && p.name ? ` · ${p.name}${p.level !== undefined ? ` Lv ${p.level}` : ""}` : ""}`;
  card.append(top, info, windowButtons(row.index, row.name));
  card.addEventListener("click", () => void usePanel(row));
  return card;
}

// Card do painel, pego uma vez: ele e movido dentro da lista a cada leitura e
// nunca pode sair do documento (o render e o showSettings usam os ids dele).
let instPanelCard: HTMLElement | null = null;

function drawSidebar(rows: SessionRow[]): void {
  const panel = (instPanelCard ??= $("inst-panel"));
  const main = rows.find((r) => r.main);
  if (main) showPanelInst(main.name, main.index);
  // Botoes do card do painel: refeitos so quando a instancia dele muda.
  const win = $("inst-panel-win");
  const key = main ? `${main.index}|${main.name}` : "";
  if (win.dataset.key !== key) {
    win.dataset.key = key;
    win.replaceChildren(...(main ? [windowButtons(main.index, main.name)] : []));
  }
  // Em ordem de indice, com o card do painel no lugar dele (ou no topo, se a
  // instancia da configuracao nao estiver no LDPlayer).
  $("inst-list").replaceChildren(...sidebarSlots(rows).map((s) => (s === "panel" ? panel : instanceCard(s))));
}

async function sessionsTick(force: boolean): Promise<void> {
  if (sessionsBusy || (!force && document.hidden)) return;
  sessionsBusy = true;
  try {
    const r = await window.sro.sessionsList();
    const err = $("inst-error");
    err.classList.toggle("hidden", r.ok);
    err.textContent = r.erro ?? "";
    drawSidebar(r.rows);
  } catch (e) {
    $("inst-error").classList.remove("hidden");
    $("inst-error").textContent = `leitura das instancias falhou: ${String(e)}`;
  } finally {
    sessionsBusy = false;
  }
}

// ---- Mapa ao vivo (aba Mapa) ----
// O char no centro, norte (z maior) pra cima. Le pelo engine:map so com a aba
// aberta e o jogo conectado, uma leitura por vez: 1 s com o ENTS; 20 s na leitura
// reserva pelo GETP (engine antigo: ~280 consultas, 13 s medidos em Jangan), pra
// nao pesar no Treino.

type MapKind = "boss" | "elite" | "monster" | "party" | "player" | "pet" | "npc" | "other";
interface MapView {
  me: { x: number; z: number; id: number };
  target: number;
  ents: { kind: MapKind; id: number; x: number; z: number; level: number; dead: boolean; hp: number; maxHp: number; name: string; typeId?: number }[];
  drops: { x: number; z: number; item: number; count: number }[];
  path?: { x: number; z: number }[];
  source: "ents" | "getp";
  scene: number;
  sceneName: string;
  channel?: number;
}

const MAP_COLORS: Record<MapKind, string> = {
  boss: "#a855f7",
  elite: "#f97316",
  monster: "#ef4444",
  party: "#22c55e",
  player: "#e8c35a",
  pet: "#8b94a3",
  npc: "#8b94a3",
  other: "#4b5563",
};
const MAP_ZOOMS = [1.5, 2, 3, 4, 5, 7, 10, 14];
let mapZoom = 4;
let mapLast: MapView | null = null;
let mapBusy = false;
let mapNextAt = 0;

function mapVisible(): boolean {
  return !$("tab-map").classList.contains("hidden");
}

function mapPxPerM(): number {
  return MAP_ZOOMS[mapZoom];
}

// Navmesh da cena (paredes): pedido uma vez por cena; o main guarda em disco.
// Sem navmesh (engine antigo, erro) tenta de novo depois de 2 min.
let navScene = -1;
let navData: NavMap | null = null;
let navBusy = false;
let navRetryAt = 0;

function ensureNav(scene: number): void {
  if (scene <= 0 || navBusy || (scene === navScene && (navData || Date.now() < navRetryAt))) return;
  if (scene !== navScene) navData = null;
  navScene = scene;
  navBusy = true;
  window.sro
    .navmesh(scene)
    .then((n) => {
      if (navScene !== scene) return;
      navData = n;
      if (!n) navRetryAt = Date.now() + 120000;
      drawMap(mapLast);
    })
    .catch(() => {
      navRetryAt = Date.now() + 120000;
    })
    .finally(() => {
      navBusy = false;
    });
}

function drawMap(v: MapView | null): void {
  const cv = $("map-canvas") as HTMLCanvasElement;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight || 560;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const g = cv.getContext("2d");
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#0b0d10";
  g.fillRect(0, 0, w, h);
  const ppm = mapPxPerM();
  $("map-scale").textContent = `escala: 10 m = ${Math.round(10 * ppm)} px`;
  if (!v) {
    g.fillStyle = "#8b94a3";
    g.font = "13px sans-serif";
    g.fillText("sem leitura: abra o jogo e entre no mundo", 16, 28);
    return;
  }
  const cx = w / 2;
  const cy = h / 2;
  const sx = (x: number) => cx + (x - v.me.x) * ppm;
  const sy = (z: number) => cy - (z - v.me.z) * ppm;
  // Navmesh: fora dele (bloqueado) fica mais escuro, o andavel um pouco mais
  // claro e a borda vira parede. So o que cabe na tela.
  const nav = navScene === v.scene ? navData : null;
  if (nav) {
    const hw = w / 2 / ppm + 2, hh = h / 2 / ppm + 2;
    const inView = (x: number, z: number) => Math.abs(x - v.me.x) < hw && Math.abs(z - v.me.z) < hh;
    g.fillStyle = "#050608";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#12161d";
    g.beginPath();
    const T = nav.tris;
    for (let i = 0; i < T.length; i += 6) {
      if (!inView(T[i], T[i + 1]) && !inView(T[i + 2], T[i + 3]) && !inView(T[i + 4], T[i + 5])) continue;
      g.moveTo(sx(T[i]), sy(T[i + 1]));
      g.lineTo(sx(T[i + 2]), sy(T[i + 3]));
      g.lineTo(sx(T[i + 4]), sy(T[i + 5]));
      g.closePath();
    }
    g.fill();
    g.strokeStyle = "#475063";
    g.lineWidth = 1.5;
    g.beginPath();
    const W = nav.walls;
    for (let i = 0; i < W.length; i += 4) {
      if (!inView(W[i], W[i + 1]) && !inView(W[i + 2], W[i + 3])) continue;
      g.moveTo(sx(W[i]), sy(W[i + 1]));
      g.lineTo(sx(W[i + 2]), sy(W[i + 3]));
    }
    g.stroke();
    g.lineWidth = 1;
  }
  // Grade a cada 10 m (mais forte a cada 50 m), presa ao mundo.
  const step = ppm < 2.5 ? 50 : 10;
  for (let k = Math.floor((v.me.x - w / 2 / ppm) / step) * step; k <= v.me.x + w / 2 / ppm; k += step) {
    g.strokeStyle = k % 50 === 0 ? "#1d222b" : "#14181e";
    g.beginPath();
    g.moveTo(sx(k), 0);
    g.lineTo(sx(k), h);
    g.stroke();
  }
  for (let k = Math.floor((v.me.z - h / 2 / ppm) / step) * step; k <= v.me.z + h / 2 / ppm; k += step) {
    g.strokeStyle = k % 50 === 0 ? "#1d222b" : "#14181e";
    g.beginPath();
    g.moveTo(0, sy(k));
    g.lineTo(w, sy(k));
    g.stroke();
  }
  // Pontos de caca salvos neste mapa, com o raio.
  for (const sp of trainSpots.filter((s) => s.scene === v.scene)) {
    const r = (sp.range && sp.range > 0 ? sp.range : 150) * ppm;
    g.strokeStyle = "rgba(45,212,191,0.55)";
    g.fillStyle = "rgba(45,212,191,0.06)";
    g.beginPath();
    g.arc(sx(sp.x), sy(sp.z), r, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = "#2dd4bf";
    g.fillRect(sx(sp.x) - 2, sy(sp.z) - 2, 4, 4);
  }
  // Itens no chao.
  g.fillStyle = "#fde047";
  for (const d of v.drops) {
    g.beginPath();
    g.arc(sx(d.x), sy(d.z), 2.5, 0, Math.PI * 2);
    g.fill();
  }
  // Caminho que o char esta andando (so o que falta), com o destino marcado.
  const route = pathAhead(v.me, v.path ?? []);
  if (route.pts.length) {
    g.strokeStyle = "rgba(56,189,248,0.85)";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx, cy);
    for (const p of route.pts) g.lineTo(sx(p.x), sy(p.z));
    g.stroke();
    g.lineWidth = 1;
    const end = route.pts[route.pts.length - 1];
    g.fillStyle = "#38bdf8";
    g.beginPath();
    g.arc(sx(end.x), sy(end.z), 4, 0, Math.PI * 2);
    g.fill();
  }
  // Linha ate o alvo.
  const tgt = v.target ? v.ents.find((e) => e.id === v.target) : undefined;
  if (tgt) {
    g.strokeStyle = "rgba(239,68,68,0.5)";
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(sx(tgt.x), sy(tgt.z));
    g.stroke();
    g.setLineDash([]);
  }
  // Entidades: mortos por baixo e apagados.
  const order = [...v.ents].sort((a, b) => Number(b.dead) - Number(a.dead));
  g.font = "11px sans-serif";
  g.textAlign = "center";
  for (const e of order) {
    const x = sx(e.x);
    const y = sy(e.z);
    if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
    const big = e.kind === "boss" ? 7 : e.kind === "elite" ? 6 : e.kind === "npc" || e.kind === "pet" || e.kind === "other" ? 3.5 : 5;
    g.globalAlpha = e.dead ? 0.25 : 1;
    g.fillStyle = MAP_COLORS[e.kind];
    g.beginPath();
    g.arc(x, y, big, 0, Math.PI * 2);
    g.fill();
    if (!e.dead && e.maxHp > 0 && (e.kind === "monster" || e.kind === "elite" || e.kind === "boss")) {
      const bw = 18;
      g.fillStyle = "#262d38";
      g.fillRect(x - bw / 2, y + big + 2, bw, 3);
      g.fillStyle = "#ef4444";
      g.fillRect(x - bw / 2, y + big + 2, (bw * Math.max(0, Math.min(e.hp, e.maxHp))) / e.maxHp, 3);
    }
    const isT = e.id === v.target;
    const label = e.kind === "player" || e.kind === "party" || e.kind === "boss" || e.kind === "elite" || isT || (e.kind === "npc" && ppm >= 7);
    if (label && !e.dead) {
      g.fillStyle = e.kind === "party" ? "#22c55e" : e.kind === "player" ? "#e8c35a" : "#e5e7eb";
      const lv = e.level > 0 ? `Lv${e.level} ` : "";
      g.fillText(`${lv}${e.name}`.trim(), x, y - big - 4);
    } else if (!e.dead && ppm >= 7 && e.level > 0) {
      g.fillStyle = "#8b94a3";
      g.fillText(String(e.level), x, y - big - 3);
    }
    g.globalAlpha = 1;
    if (isT) {
      const r = big + 6;
      g.strokeStyle = "#ef4444";
      g.lineWidth = 2;
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        g.beginPath();
        g.moveTo(x + dx * r, y + dy * (r - 5));
        g.lineTo(x + dx * r, y + dy * r);
        g.lineTo(x + dx * (r - 5), y + dy * r);
        g.stroke();
      }
      g.lineWidth = 1;
    }
  }
  // Voce, no centro.
  g.fillStyle = "#3b82f6";
  g.strokeStyle = "#e5e7eb";
  g.lineWidth = 2;
  g.beginPath();
  g.arc(cx, cy, 7, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.lineWidth = 1;
  // Radar no canto: tudo ate 120 m.
  const rr = 58;
  const rx = w - rr - 12;
  const ry = rr + 12;
  g.fillStyle = "rgba(17,20,25,0.85)";
  g.strokeStyle = "rgba(45,212,191,0.5)";
  g.beginPath();
  g.arc(rx, ry, rr, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.beginPath();
  g.arc(rx, ry, rr / 2, 0, Math.PI * 2);
  g.stroke();
  const rs = rr / 120;
  for (const e of v.ents) {
    if (e.dead || e.kind === "npc" || e.kind === "pet" || e.kind === "other") continue;
    const dx = (e.x - v.me.x) * rs;
    const dy = -(e.z - v.me.z) * rs;
    if (dx * dx + dy * dy > rr * rr) continue;
    g.fillStyle = MAP_COLORS[e.kind];
    g.fillRect(rx + dx - 1.5, ry + dy - 1.5, 3, 3);
  }
  g.fillStyle = "#3b82f6";
  g.fillRect(rx - 2, ry - 2, 4, 4);
  g.textAlign = "start";
  // Faixa de cima.
  const alive = v.ents.filter((e) => !e.dead);
  const mobs = alive.filter((e) => e.kind === "monster" || e.kind === "elite" || e.kind === "boss").length;
  const players = alive.filter((e) => e.kind === "player").length;
  const party = alive.filter((e) => e.kind === "party").length;
  $("map-title").textContent = `${v.sceneName || `cena ${v.scene}`}${v.channel ? ` · canal ${v.channel}` : ""}`;
  $("map-info").textContent = `${mobs} monstro(s) · ${players} jogador(es) · ${party} da party`
    + (route.pts.length ? ` · andando: faltam ${Math.round(route.meters)} m` : "")
    + (tgt ? ` · alvo: ${tgt.name || "monstro"}${tgt.level ? ` Lv${tgt.level}` : ""}` : "")
    + (v.source === "getp" ? " · leitura lenta (engine sem ENTS: sem HP nem itens no chão)" : "");
}

// Aviso de unico: com a aba Mapa aberta usa a leitura dela; fechada, le o ENTS a
// cada 15 s com o bot rodando. Avisa no log (que vai pro Telegram) e no Windows.
let uniqueSeen = new Map<number, number>();
const UNIQUE_CHECK_MS = 15 * 1000;

function noteUniques(v: Pick<MapView, "me" | "ents">): void {
  const r = uniqueStep(uniqueSeen, v.ents, Date.now());
  uniqueSeen = r.seen;
  for (const e of r.fresh) {
    const text = uniqueText(e, v.me);
    log(text);
    try {
      new Notification("SRO Bot: unico", { body: text });
    } catch {
      /* sem notificacao do sistema: fica o log */
    }
  }
}

async function checkUniques(): Promise<void> {
  if (!polling || !gameOpen || mapVisible()) return;
  const v = await window.sro.ents().catch(() => null);
  if (v) noteUniques(v);
}

async function mapTick(): Promise<void> {
  if (!mapVisible() || mapBusy || Date.now() < mapNextAt) return;
  const live = $("map-live");
  if (!gameOpen) {
    live.textContent = "parado";
    live.className = "pill bg-ink-600 text-muted";
    drawMap(mapLast);
    return;
  }
  mapBusy = true;
  try {
    const v = await window.sro.map();
    mapLast = v;
    if (v) ensureNav(v.scene);
    live.textContent = v ? "ao vivo" : "sem leitura";
    live.className = v ? "pill bg-ok/20 text-ok" : "pill bg-ink-600 text-muted";
    mapNextAt = Date.now() + (v?.source === "getp" ? 20000 : 1000);
    drawMap(v);
    if (v?.source === "ents") noteUniques(v);
  } catch {
    mapNextAt = Date.now() + 4000;
  } finally {
    mapBusy = false;
  }
}

function setupMap(): void {
  try {
    const z = Number(gameStore.getItem("mapZoom"));
    if (Number.isInteger(z) && z >= 0 && z < MAP_ZOOMS.length) mapZoom = z;
  } catch {
    /* sem localStorage: zoom padrao */
  }
  const zoom = (d: number) => {
    mapZoom = Math.max(0, Math.min(MAP_ZOOMS.length - 1, mapZoom + d));
    try {
      gameStore.setItem("mapZoom", String(mapZoom));
    } catch {
      /* ignora */
    }
    drawMap(mapLast);
  };
  $("map-zoom-in").addEventListener("click", () => zoom(1));
  $("map-zoom-out").addEventListener("click", () => zoom(-1));
  window.addEventListener("resize", () => mapVisible() && drawMap(mapLast));
  setInterval(() => void mapTick(), 250);
  $("world-leave").addEventListener("click", () => void leaveSceneClick());
  setInterval(() => void worldTick(), 1000);
}

// ---- Relogio do servidor, canal e sair da cena (aba Mapa) ----
// Le cena, fuso e canais a cada 10 s com a aba aberta e o jogo conectado; o
// relogio anda aqui a cada 1 s. Troca de canal e saida so pelo clique: o main
// confere de novo (combate, morto, atividade rodando) antes de mandar.
const WORLD_EVERY_MS = 10000;
let worldLast: WorldSnapshot | null = null;
let worldNextAt = 0;
let worldBusy = false;
let worldActing = false;

// Atividade do bot que leva o char ou escolhe o canal: com ela rodando, nada na mao.
function worldBusyName(): string | undefined {
  if (trainRunning) return "Treino";
  if (gbBusy) return "Guild Boss";
  if (swBusy) return "Sekhmet War";
  if (hrBusy) return "Horse Racing";
  if (mqBusy) return "Missao principal";
  if (dailyBusy) return "Diaria (Tower, Guild ou Firm)";
  if (contBusy) return "Continental";
  if (qigongBusy) return "Qigong";
  if (watchdogBusy) return "Vigia";
  return undefined;
}

function worldMsg(text: string, bad = false): void {
  const el = $("world-msg");
  el.textContent = text;
  el.className = bad ? "text-danger" : "text-muted";
}

function drawWorld(): void {
  const w = worldLast;
  const tz = w?.tz ?? 8;
  const c = serverClock(Date.now(), tz);
  $("world-clock").textContent = `${c.time} ${c.zone}`;
  $("world-reset").textContent = `dia vira em ${durationText(msToDayReset(Date.now(), tz))}`;
  const box = $("world-channels");
  const leave = $("world-leave") as HTMLButtonElement;
  leave.classList.toggle("hidden", !w || !canLeaveScene(w.scene, w.sceneType));
  leave.disabled = worldActing;
  if (!w || !w.channels.length) {
    const txt = !w ? "sem leitura" : w.scene > 0 && canLeaveScene(w.scene, w.sceneType) ? "instancia (sem canal)" : "sem leitura";
    if (box.dataset.key !== txt) box.innerHTML = `<span class="text-muted">${txt}</span>`;
    box.dataset.key = txt;
    return;
  }
  const key = JSON.stringify([worldActing, w.channels]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.innerHTML = "";
  for (const r of w.channels) {
    const b = document.createElement("button");
    const st = lineStateText(r.state);
    b.className = r.current ? "btn btn-gold px-2 py-0.5 text-xs" : "btn px-2 py-0.5 text-xs";
    b.textContent = `${r.channel}${st ? ` · ${st}` : ""}${r.activity ? " · activity" : ""}`;
    b.title = r.current ? "canal atual" : r.state === 1 ? "canal cheio" : `trocar pro canal ${r.channel}`;
    b.disabled = worldActing || r.current || r.state === 1;
    b.addEventListener("click", () => void changeChannelClick(r.channel));
    box.appendChild(b);
  }
}

async function worldTick(): Promise<void> {
  if (!mapVisible()) return;
  drawWorld();
  if (!gameOpen || worldBusy || worldActing || Date.now() < worldNextAt) return;
  worldBusy = true;
  try {
    worldLast = await window.sro.world();
    worldNextAt = Date.now() + WORLD_EVERY_MS;
  } catch {
    worldNextAt = Date.now() + 4000;
  } finally {
    worldBusy = false;
  }
  drawWorld();
}

async function worldAction(start: string, run: () => Promise<{ ok: boolean; erro?: string }>, done: string): Promise<void> {
  if (worldActing) return;
  worldActing = true;
  worldMsg(start);
  drawWorld();
  try {
    const r = await run();
    if (r.ok) {
      worldMsg(done);
      log(done);
    } else {
      worldMsg(r.erro ?? "falhou", true);
      log(`${start.replace(/\.\.\.$/, "")}: ${r.erro ?? "falhou"}`);
    }
  } catch (e) {
    worldMsg(String(e), true);
  } finally {
    worldActing = false;
    worldNextAt = 0;
    drawWorld();
  }
}

async function changeChannelClick(channel: number): Promise<void> {
  await worldAction(`trocando pro canal ${channel}...`, () => window.sro.worldChannel(channel, worldBusyName()), `canal trocado pro ${channel} (na mao).`);
}

async function leaveSceneClick(): Promise<void> {
  if (!confirm("Sair da cena atual? O char volta pro mundo aberto.")) return;
  await worldAction("saindo da cena...", () => window.sro.worldLeave(worldBusyName()), "char saiu da cena (na mao).");
}

// ---- Buffs ativos (aba Status) ----
// Le o BUFS a cada 10 s com a aba Status aberta e o jogo conectado; entre uma
// leitura e outra o tempo restante desce aqui, a cada 1 s.
const BUFFS_EVERY_MS = 10000;
let buffsLast: CharBuff[] | null = null;
let buffsAt = 0;
let buffsBusy = false;

function drawBuffs(): void {
  const box = $("p-buffs");
  if (!buffsLast) {
    box.textContent = gameOpen ? "sem leitura (engine sem BUFS? abra o jogo de novo pelo app)" : "-";
    return;
  }
  if (!buffsLast.length) {
    box.textContent = "nenhum";
    return;
  }
  const gone = (Date.now() - buffsAt) / 1000;
  const list = buffsLast
    .map((b) => (b.left >= 0 ? { ...b, left: b.left - gone } : b))
    .filter((b) => !(b.total > 0 && b.left >= 0 && b.left <= 0))
    .sort((a, b) => (a.total > 0 ? 0 : 1) - (b.total > 0 ? 0 : 1) || a.left - b.left);
  box.replaceChildren(
    ...list.map((b) => {
      const chip = document.createElement("span");
      chip.className = "pill bg-ink-600 text-gray-200";
      const left = buffLeftText(b);
      chip.textContent = left ? `${buffLabel(b)} · ${left}` : buffLabel(b);
      chip.title = `id ${b.id}`;
      return chip;
    }),
  );
}

async function buffsTick(): Promise<void> {
  if ($("tab-status").classList.contains("hidden")) return;
  if (!gameOpen || buffsBusy || Date.now() - buffsAt < BUFFS_EVERY_MS) {
    drawBuffs();
    return;
  }
  buffsBusy = true;
  try {
    buffsLast = await window.sro.buffs();
  } catch {
    buffsLast = null;
  } finally {
    buffsAt = Date.now();
    buffsBusy = false;
  }
  drawBuffs();
}

// ---- Chat do jogo (aba Chat) ----
// Com a aba aberta e o jogo conectado, le as mensagens novas do canal escolhido a
// cada 3 s. Cada canal guarda o que ja leu (ate 200). O texto entra por
// textContent: mensagem de jogador nunca vira HTML. Responder so pelo botao (ou
// Enter); no privado vai pra conversa escolhida (clique numa mensagem; sem
// escolha, a mais recente).
const CHAT_EVERY_MS = 3000;
let chatKey: string = CHAT_CHANNELS[0].key;
const chatMsgs = new Map<string, ChatMessage[]>();
let chatBusy = false;
let chatNextAt = 0;
let chatTo: { id: string; name: string } | null = null;
let chatSending = false;

function showChatTo(): void {
  if (chatKey === "privado" && !chatTo) {
    const last = [...(chatMsgs.get("privado") ?? [])].reverse().find((m) => m.peerId && m.peerId !== "0");
    if (last) chatTo = { id: last.peerId, name: last.peer };
  }
  $("chat-to").textContent = chatKey === "privado" ? (chatTo ? `Para ${chatTo.name || "?"}:` : "Para: escolha uma mensagem") : "";
}

async function sendChat(): Promise<void> {
  const input = $("chat-input") as HTMLInputElement;
  const status = $("chat-send-status");
  if (chatSending || !input.value.trim()) return;
  if (!gameOpen) {
    status.textContent = "abra o jogo para mandar mensagem";
    status.className = "text-xs text-warn mt-1";
    return;
  }
  chatSending = true;
  ($("chat-send") as HTMLButtonElement).disabled = true;
  try {
    const r = await window.sro.chatSend(chatKey, input.value, chatKey === "privado" ? chatTo?.id : undefined);
    if (r.ok) {
      input.value = "";
      status.textContent = "enviada pelo jogo; aparece aqui em alguns segundos";
      status.className = "text-xs text-muted mt-1";
      chatNextAt = 0;
    } else {
      status.textContent = "não enviada: " + (r.erro ?? "erro");
      status.className = "text-xs text-warn mt-1";
    }
  } catch {
    status.textContent = "não enviada: sem resposta do app";
    status.className = "text-xs text-warn mt-1";
  } finally {
    chatSending = false;
    ($("chat-send") as HTMLButtonElement).disabled = false;
  }
}

function chatVisible(): boolean {
  return !$("tab-chat").classList.contains("hidden");
}

function chatLine(m: ChatMessage): HTMLElement {
  const row = document.createElement("div");
  const at = document.createElement("span");
  at.className = "text-xs text-muted mr-2 font-mono";
  at.textContent = m.at ? new Date(m.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "--:--";
  const who = document.createElement("span");
  who.className = (m.self ? "text-gold" : "text-sky-300") + " mr-1";
  who.textContent = (m.to ? `${m.from || "?"} → ${m.to}` : m.from || "sistema") + ":";
  const text = document.createElement("span");
  text.className = "text-gray-200 break-words";
  text.textContent = m.text;
  row.append(at, who, text);
  if (m.peerId && m.peerId !== "0") {
    row.className = "cursor-pointer hover:bg-ink-700 rounded";
    row.title = `responder a ${m.peer || "?"}`;
    row.addEventListener("click", () => {
      chatTo = { id: m.peerId, name: m.peer };
      showChatTo();
      ($("chat-input") as HTMLInputElement).focus();
    });
  }
  return row;
}

function drawChat(): void {
  const box = $("chat-list");
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
  const list = chatMsgs.get(chatKey) ?? [];
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "text-muted text-xs";
    empty.textContent = gameOpen ? "sem mensagens neste canal" : "abra o jogo para ver o chat";
    box.replaceChildren(empty);
    return;
  }
  box.replaceChildren(...list.map(chatLine));
  if (atEnd) box.scrollTop = box.scrollHeight;
}

async function chatTick(): Promise<void> {
  if (!chatVisible() || chatBusy || Date.now() < chatNextAt) return;
  const live = $("chat-live");
  if (!gameOpen) {
    live.textContent = "parado";
    live.className = "pill bg-ink-600 text-muted";
    return;
  }
  chatBusy = true;
  const key = chatKey;
  try {
    const prev = chatMsgs.get(key) ?? [];
    const fresh = await window.sro.chat(key, prev.length ? prev[prev.length - 1].id : -1);
    live.textContent = fresh ? "ao vivo" : "sem leitura";
    live.className = fresh ? "pill bg-ok/20 text-ok" : "pill bg-ink-600 text-muted";
    if (fresh) chatMsgs.set(key, mergeChat(prev, fresh));
    if (key === chatKey && (fresh?.length || !prev.length)) {
      drawChat();
      showChatTo();
    }
    chatNextAt = Date.now() + (fresh ? CHAT_EVERY_MS : 10000);
  } catch {
    chatNextAt = Date.now() + 10000;
  } finally {
    chatBusy = false;
  }
}

function setupChat(): void {
  const bar = $("chat-channels");
  const paint = () => {
    for (const b of bar.querySelectorAll<HTMLElement>("button")) b.className = "btn" + (b.dataset.ch === chatKey ? " btn-gold" : "");
  };
  for (const c of CHAT_CHANNELS) {
    const b = document.createElement("button");
    b.dataset.ch = c.key;
    b.textContent = c.label;
    b.addEventListener("click", () => {
      chatKey = c.key;
      chatNextAt = 0;
      paint();
      const box = $("chat-list");
      box.scrollTop = box.scrollHeight;
      drawChat();
      showChatTo();
    });
    bar.append(b);
  }
  paint();
  drawChat();
  $("chat-send").addEventListener("click", () => void sendChat());
  $("chat-input").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") void sendChat();
  });
  setInterval(() => void chatTick(), 250);
}

wire();
setupMap();
setupChat();
setInterval(() => void buffsTick(), 1000);
setConn("off", "desconectado");
log("pronto. Iniciar injeta e sobe o jogo (marque Auto-login pra logar sozinho). Parar restaura.");

export {};
