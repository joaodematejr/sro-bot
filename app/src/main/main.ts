import { app, BrowserWindow, dialog, ipcMain, nativeImage, type WebContents, WebContentsView } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { isConnectionLostText, isKickedText, isSameChar, type LoginProfile, mergeProfile, parseCharTarget } from "../controller/login";
import { autoLogin, stopAutoLogin } from "./autologin";
import { BOX_UNLOCKING, type ContinentalConfig } from "../controller/continental";
import { floatFromBits } from "../controller/update";
import type { DemonTowerConfig } from "../controller/tower";
import { runContinental, stopContinental } from "./continental";
import { adbConnect, adbForward, queryPlayer, sendCommand, setAutoFight } from "./engine";
import {
  bringGameToFront,
  ensureEmulator,
  gameForeground,
  gameState,
  injectEngine,
  otherGameState,
  readGameFile,
  checkEnvironment,
  resolveSerial,
  restoreGame,
  setBackupDir,
  stopGame,
} from "./inject";
import { type GameState, reconnectPlan } from "../controller/libstate";
import { type AppSettings, consolePath, gameFileName, normalizeSettings, otherGameText, parseLegacyInstance, resolveAdb, serialFor } from "../controller/settings";
import { adbBin, setAdbBin, setEmulator } from "./adbbin";
import { chatChannelId, chatSendCheck, parseTzOffset, readChatChannel, sayBody } from "../controller/chat";
import { parseBufs } from "../controller/charstatus";
import { readFriends } from "../controller/social";
import { lootNames, readLootFor } from "./loot";
import { buildNav, type NavMap, parseNavText } from "../controller/navmesh";
import { claimTowerSweep, runDemonTower, stopDemonTower } from "./tower";
import { hpPercent, readChannel, readEnemiesAround, readTrainSnapshot, safeToStopHunt, type TrainConfig } from "../controller/train";
import type { FirmConfig } from "../controller/firm";
import { runFirm, stopFirm } from "./firm";
import type { MainQuestConfig } from "../controller/mainquest";
import { runMainQuest, stopMainQuest } from "./mainquest";
import type { GuildConfig } from "../controller/guild";
import { runGuild, stopGuild } from "./guild";
import type { GuildBossConfig } from "../controller/guildboss";
import { isGuildBossOpen, isInGuildBossArena, runGuildBoss, stopGuildBoss } from "./guildboss";
import type { SekhmetConfig } from "../controller/sekhmet";
import { isInSekhmetArena, isSekhmetOpen, runSekhmet, stopSekhmet } from "./sekhmet";
import { forgetInventory, readInventoryFor } from "./inventory";
import { type AccountView, type BotAction, sanitizeStatus, type WebStatus } from "../controller/webpanel";
import { renewWebToken, setWeb, setWebDir, startWeb, stopWeb, webState } from "./web";
import { JPEG_QUALITY, parseRawScreencap, rgbaToBgra, SCREEN_WIDTH, ScreenService } from "../controller/webscreen";
import type { HorseRaceConfig } from "../controller/horserace";
import { isHorseRaceOpen, isInHorseRace, runHorseRace, stopHorseRace } from "./horserace";
import type { CardAlbumConfig } from "../controller/cardalbum";
import { getLastAlbumSnapshot, previewCardAlbum, runCardAlbum, setCardAlbumDir, stopCardAlbum } from "./cardalbum";
import { runActChests } from "./actchest";
import { runFreebies } from "./freebies";
import { runGuildHallCheck, runQigongAccept, runQigongRequest, setQigongGameFileReader } from "./qigong";
import { pauseTrain, runTrain, stopTrain } from "./train";
import {
  channelBody,
  channelChangeCheck,
  LEAVE_SCENE_BODY,
  leaveSceneCheck,
  readFighting,
  readWorld,
  WORLD_CHANGE_MAX_MS,
  type WorldActionState,
} from "../controller/world";
import { gameIps, pingIp, setVpnDir, vpnDisable, vpnEnable, vpnHealth, vpnStatus } from "./vpn";
import { noProbeText, probeIp } from "../controller/vpn";
import { hasCredentials, saveCredentials } from "./credentials";
import { alertTelegram, hasTelegramToken, linkTelegram, loadTelegram, saveTelegram, setTelegramDir, type TelegramSettings, testTelegram } from "./telegram";
import type { TelegramAlert } from "../controller/telegram";
import { sellJunk, setSellGameFileReader } from "./sell";
import { readBuild, setBuildGameFileReader } from "./build";
import { aiChat, type AppInfo, aiSnapshot, hasAiKey, loadAiSettings, providerModels, saveAiSettings, setAiDir } from "./ai";
import type { AiSettings, ChatMessage } from "../controller/ai";
import { flushHistory, historySummary, initHistory, recordEvent, recordSample } from "./history";
import type { HistEvent } from "../controller/history";
import { diagnosticFileName } from "../controller/diagnostic";
import { collectDiagnostic } from "./diagnostic";
import { setupUpdater } from "./updater";
import { isLocalizationKey, MAP_RADIUS_M, parseEnts, readMapGetp, readTeamIds } from "../controller/map";
import { panelSwitchCheck, sessionPort } from "../controller/sessions";
import { registerAccount } from "./accountfiles";
import { SessionManager } from "./sessions";

// Configuracao de caminhos (pasta do LDPlayer, instancia, adb) na pasta de dados.
function settingsPath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

function loadSettings(): AppSettings {
  try {
    return normalizeSettings(JSON.parse(fs.readFileSync(settingsPath(), "utf8")));
  } catch {
    return normalizeSettings(null);
  }
}

let settings = loadSettings();

// Conta que abre primeiro: a instancia da configuracao, na porta de sempre
// (27105). As outras abrem pela barra lateral, cada uma com a propria tela na
// janela, o proprio bot e a porta 27110 + indice (ver controller/sessions.ts).
const PRIMARY_INSTANCE = settings.instance;

// Instancia dona dos nomes antigos dos arquivos e das chaves da conta. Antes da
// lista de instancias tudo ia pros nomes sem sufixo, qualquer que fosse a
// instancia configurada (aba Ferramentas, LDPlayer ou MuMu). Na 1a carga sem o
// arquivo, a instancia configurada agora vira a dona e fica gravada, pra uma
// troca depois nao levar os dados dela pra outra.
function loadLegacyInstance(current: number): number {
  const file = path.join(app.getPath("userData"), "legacy-instance.json");
  try {
    const n = parseLegacyInstance(JSON.parse(fs.readFileSync(file, "utf8")));
    if (n !== undefined) return n;
  } catch {
    /* sem arquivo: grava abaixo */
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ instance: current }, null, 2));
  } catch {
    /* sem gravar: vale pra esta execucao */
  }
  return current;
}
const LEGACY_INSTANCE = loadLegacyInstance(settings.instance);

// Uma conta = uma instancia do emulador, com o proprio engine (porta), a propria
// tela na janela e o proprio bot. Tudo que antes era unico no main e por conta:
// parar ou fechar o jogo de uma nao mexe na outra.
interface Account {
  instance: number;
  port: number;
  serial: string;
  // Ultimo login feito pelo bot (char e servidor lido na tela antes do Let's go).
  // Zera quando o jogo reabre; login manual fica sem servidor conhecido.
  lastLogin: { name?: string; server?: string };
  trainRunning: boolean; // antes de fechar pra atualizar, a caca e religada
  worldActing: boolean; // troca de canal ou saida da cena em andamento
  mapTeam: { ids: Set<number>; at: number };
  mapScene: { id: number; name: string };
  chatTz?: number;
  chatSentAt: Map<string, number>;
  view: WebContentsView | null;
}

const accounts = new Map<number, Account>();
const byContents = new Map<number, Account>();
// "Ver tela" do painel web (captureScreen mais abaixo). Aqui em cima porque o
// applySettings, chamado ao carregar o modulo, descarta o quadro na troca de jogo.
const webScreens = new ScreenService(captureScreen);

// Serial do adb da conta (SRO_SERIAL fixa o da que abre primeiro).
function accountSerial(instance: number): string {
  if (instance === PRIMARY_INSTANCE && process.env.SRO_SERIAL) return process.env.SRO_SERIAL;
  return serialFor({ ...settings, instance });
}

function account(instance: number): Account {
  let a = accounts.get(instance);
  if (!a) {
    const acc: Account = {
      instance,
      port: sessionPort(instance, PRIMARY_INSTANCE),
      serial: accountSerial(instance),
      lastLogin: {},
      trainRunning: false,
      worldActing: false,
      mapTeam: { ids: new Set<number>(), at: 0 },
      mapScene: { id: -1, name: "" },
      chatSentAt: new Map<string, number>(),
      view: null,
    };
    accounts.set(instance, acc);
    registerAccount(acc.port, { instance, serial: () => acc.serial, file: (base) => gameDataPath(acc, base) });
    a = acc;
  }
  return a;
}

// Conta da tela que chamou o IPC.
function acct(e: { sender: WebContents }): Account {
  return byContents.get(e.sender.id) ?? account(PRIMARY_INSTANCE);
}

// Manda pra tela da conta (o log de uma conta nao aparece na outra).
function send(a: Account, channel: string, ...args: unknown[]): void {
  if (a.view && !a.view.webContents.isDestroyed()) a.view.webContents.send(channel, ...args);
}

// Arquivo da conta na pasta de dados: versao do jogo e instancia (a dona dos
// nomes antigos fica no nome antigo).
function gameDataPath(a: Account, base: string): string {
  return path.join(app.getPath("userData"), gameFileName(base, settings.game, a.instance, LEGACY_INSTANCE));
}

const credFile = (a: Account) => gameDataPath(a, "login-cred.bin");

function applySettings(s: AppSettings): void {
  const gameChanged = s.game !== settings.game;
  settings = s;
  setEmulator(s);
  setAdbBin(resolveAdb(s, fs.existsSync));
  for (const a of accounts.values()) {
    if (gameChanged) {
      a.lastLogin = {};
      forgetInventory(a.port);
      webScreens.forget(a.instance);
    }
    a.serial = accountSerial(a.instance);
  }
}

// No MuMu a porta do adb sai do MuMuManager (so com a instancia aberta).
async function refreshSerial(a: Account): Promise<void> {
  if (a.instance === PRIMARY_INSTANCE && !process.env.SRO_SERIAL) a.serial = await resolveSerial(a.serial);
}
applySettings(settings);

// A configuracao e do app; a instancia mostrada e a da conta da tela.
const settingsView = (a: Account) => ({ settings: { ...settings, instance: a.instance }, serial: a.serial, adb: adbBin(), legacyInstance: LEGACY_INSTANCE });

ipcMain.handle("settings:get", async (e) => {
  const a = acct(e);
  await refreshSerial(a);
  return settingsView(a);
});

ipcMain.handle("settings:set", async (e, raw: Partial<AppSettings>) => {
  const a = acct(e);
  // A Instancia da aba Ferramentas e a conta que abre primeiro na proxima vez; a
  // tela mostra a da conta dela, entao so muda se a pessoa mudou o campo.
  const instance = raw.instance === a.instance ? settings.instance : raw.instance;
  const s = normalizeSettings({ ...raw, instance });
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
  applySettings(s);
  await refreshSerial(a);
  const warn = fs.existsSync(consolePath(s)) ? "" : `${consolePath(s)} nao achado`;
  return { ...settingsView(a), warn };
});

ipcMain.handle("settings:test", async (e) => {
  const a = acct(e);
  await refreshSerial(a);
  return checkEnvironment(a.serial, a.instance);
});

let win: BrowserWindow | null = null;
let shown: Account | null = null;

// Regiao/servidor/char do ultimo login (pra reusar quando o jogo pedir escolha).
// Um por versao e por conta: o perfil do Global levava a Europa pra regiao/char do Global.
function loadLoginProfile(a: Account): LoginProfile {
  try {
    return JSON.parse(fs.readFileSync(gameDataPath(a, "login-profile.json"), "utf-8")) as LoginProfile;
  } catch {
    return {};
  }
}

function saveLoginProfile(a: Account, p: LoginProfile): void {
  try {
    fs.writeFileSync(gameDataPath(a, "login-profile.json"), JSON.stringify(p, null, 2));
  } catch (e) {
    send(a, "sro:log", "nao salvou o perfil de login: " + String(e));
  }
}

function fitView(a: Account): void {
  if (!win || !a.view) return;
  const [width, height] = win.getContentSize();
  a.view.setBounds({ x: 0, y: 0, width, height });
}

// Poe a tela da conta na janela (cria na 1a vez). As outras saem da janela mas
// seguem rodando: sem backgroundThrottling os timers do bot nao desaceleram.
function showAccount(a: Account): void {
  if (!win) return;
  if (!a.view) {
    const v = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    v.setBackgroundColor("#0b0d10");
    a.view = v;
    byContents.set(v.webContents.id, a);
    void v.webContents.loadFile(path.join(__dirname, "index.html"), { query: { instance: String(a.instance) } });
  }
  if (shown && shown !== a && shown.view) win.contentView.removeChildView(shown.view);
  win.contentView.addChildView(a.view);
  shown = a;
  fitView(a);
  win.setTitle(`SRO Bot (instancia ${a.instance})`);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#0b0d10",
    title: "SRO Bot",
  });
  win.removeMenu();
  win.on("resize", () => {
    if (shown) fitView(shown);
  });
  showAccount(account(PRIMARY_INSTANCE));
}

// Funcoes expostas ao renderer via IPC.
ipcMain.handle("engine:setup", async (e) => {
  const a = acct(e);
  await adbConnect(a.serial);
  await adbForward(a.serial, a.port);
  return { serial: a.serial, port: a.port };
});

ipcMain.handle("engine:player", async (e) => {
  const a = acct(e);
  return queryPlayer("127.0.0.1", a.port);
});

// Mapa ao vivo (aba Mapa): uma leitura por chamada. ENTS quando o engine tem;
// senao a leitura reserva pelo GETP. O time e o nome do mapa mudam pouco: o time
// e relido a cada 30 s e o nome so quando a cena muda.
const mapNames = new Map<string, string>();
ipcMain.handle("engine:map", async (e) => {
  const a = acct(e);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  if (Date.now() - a.mapTeam.at > 30000) a.mapTeam = { ids: await readTeamIds(q), at: Date.now() };
  const r = await q("ENTS", String(MAP_RADIUS_M));
  const snap = parseEnts(r, a.mapTeam.ids) ?? (await readMapGetp(q, a.mapTeam.ids));
  if (!snap) return null;
  // Nome de NPC vem como chave: traduz e guarda (no maximo 10 novas por leitura).
  let fresh = 0;
  for (const e of snap.ents) {
    if (!isLocalizationKey(e.name)) continue;
    if (!mapNames.has(e.name) && fresh++ < 10) {
      const t = await q("GETP", `Localization Localize:"${e.name}"`);
      mapNames.set(e.name, typeof t.str === "string" && t.str !== e.name ? t.str : "");
    }
    e.name = mapNames.get(e.name) ?? "";
  }
  const sc = await q("GETP", "XScene get_SceneID");
  const scene = sc.ok === true && typeof sc.int === "number" ? sc.int : -1;
  if (scene !== a.mapScene.id) {
    const nm = scene > 0 ? await q("GETP", `Localization Localize:"SceneList_Comment_${scene}"`) : {};
    const name = typeof nm.str === "string" && !nm.str.startsWith("SceneList_") ? nm.str : "";
    a.mapScene = { id: scene, name };
  }
  const ln = await q("GETP", "ChannelDocument get_CurrentLineID");
  const line = ln.ok === true && typeof ln.int === "number" ? ln.int : undefined;
  const ch = line ? await q("GETP", `ChannelDocument LineIDToLine:${line}`) : {};
  return { ...snap, scene, sceneName: a.mapScene.name, channel: typeof ch.int === "number" ? ch.int : undefined };
});

// Aviso de unico: so o ENTS (~40 ms). Engine antigo devolve null: a leitura
// reserva pelo GETP leva segundos e nao roda a cada checagem.
ipcMain.handle("engine:ents", async (e) => {
  const a = acct(e);
  const r = await sendCommand("127.0.0.1", a.port, "ENTS", String(MAP_RADIUS_M));
  return parseEnts(r, new Set());
});

// Chat do jogo, so leitura: as mensagens do canal com id maior que sinceId.
// A hora vem no fuso do aparelho, lido uma vez pelo adb.
const execFileP = promisify(execFile);
ipcMain.handle("engine:chat", async (e, key: string, sinceId: number) => {
  const a = acct(e);
  const ch = chatChannelId(key);
  if (ch === undefined) return null;
  if (a.chatTz === undefined) {
    const r = await execFileP(adbBin(), ["-s", a.serial, "shell", "date", "+%z"], { timeout: 10000 }).catch(() => null);
    a.chatTz = r ? parseTzOffset(String(r.stdout)) : undefined;
  }
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  return readChatChannel(q, ch, sinceId, a.chatTz ?? 0);
});

// Responder no chat: so pelo botao do painel. Confere texto, nivel, intervalo do
// canal e destino antes; manda pela tag CHAT (o engine chama o SendChatContent do
// jogo). Engine antigo sem CHAT devolve so o jogador: vira erro, sem efeito.
ipcMain.handle("engine:chatsend", async (e, key: string, text: string, to?: string) => {
  const a = acct(e);
  const ch = chatChannelId(key);
  const p = await queryPlayer("127.0.0.1", a.port).catch(() => null);
  if (ch === undefined || !p || p.ok !== true) return { ok: false, erro: "jogo nao conectado" };
  const level = (p as { level?: unknown }).level;
  const c = chatSendCheck(key, String(text ?? ""), { level: typeof level === "number" ? level : undefined, lastSentAt: a.chatSentAt.get(key), now: Date.now(), to });
  if (!c.ok) return { ok: false, erro: c.erro };
  const r = await sendCommand("127.0.0.1", a.port, "CHAT", sayBody(ch, to ?? "", c.text));
  if (r.ok !== true) return { ok: false, erro: typeof r.erro === "string" ? r.erro : "engine sem o comando de chat (abra o jogo de novo pelo app)" };
  a.chatSentAt.set(key, Date.now());
  return { ok: true };
});

// Aba Mapa: relogio do servidor, canais do mapa e sair da cena. Leitura com a aba
// aberta; troca de canal e saida so pelo botao, uma por vez, conferidas aqui de
// novo (o renderer manda o nome da atividade que estiver rodando).
const worldQ = (a: Account) => (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);

async function worldState(a: Account, busy: string | undefined): Promise<WorldActionState> {
  const p = await queryPlayer("127.0.0.1", a.port).catch(() => null);
  const inWorld = !!p && p.ok === true;
  const st = (p ?? {}) as { inCombat?: unknown; dead?: unknown };
  const running = a.trainRunning ? "Treino" : busy || undefined;
  const fighting = inWorld && (st.inCombat === true || (await readFighting(worldQ(a))));
  return { inWorld, dead: inWorld && st.dead === true, inCombat: fighting, busy: running };
}

async function waitWorld(done: () => Promise<boolean>): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < WORLD_CHANGE_MAX_MS) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await done().catch(() => false)) return true;
  }
  return false;
}

ipcMain.handle("engine:world", async (e) => readWorld(worldQ(acct(e))));

ipcMain.handle("engine:worldchannel", async (e, target: number, busy?: string) => {
  const a = acct(e);
  if (a.worldActing) return { ok: false, erro: "outra troca em andamento" };
  a.worldActing = true;
  try {
    const w = await readWorld(worldQ(a));
    const c = channelChangeCheck(w.channels, Number(target), await worldState(a, busy));
    if (!c.ok) return c;
    await worldQ(a)("SKIL", channelBody(c.line));
    const ok = await waitWorld(async () => (await worldQ(a)("GETP", "ChannelDocument get_CurrentLineID")).int === c.line);
    return ok ? { ok: true } : { ok: false, erro: `o jogo nao trocou pro canal ${target} em ${WORLD_CHANGE_MAX_MS / 1000} s` };
  } finally {
    a.worldActing = false;
  }
});

ipcMain.handle("engine:worldleave", async (e, busy?: string) => {
  const a = acct(e);
  if (a.worldActing) return { ok: false, erro: "outra troca em andamento" };
  a.worldActing = true;
  try {
    const w = await readWorld(worldQ(a));
    const erro = leaveSceneCheck(w.scene, w.sceneType, await worldState(a, busy));
    if (erro) return { ok: false, erro };
    await worldQ(a)("SKIL", LEAVE_SCENE_BODY);
    const ok = await waitWorld(async () => {
      const s = (await worldQ(a)("GETP", "XScene get_SceneID")).int;
      return typeof s === "number" && s > 0 && s !== w.scene;
    });
    return ok ? { ok: true } : { ok: false, erro: `o char nao saiu da cena em ${WORLD_CHANGE_MAX_MS / 1000} s` };
  } finally {
    a.worldActing = false;
  }
});

// Buffs ativos do char (BUFS), com o nome traduzido pelo jogo e guardado. Engine
// sem BUFS devolve so o jogador: null.
const buffNames = new Map<string, string>();
ipcMain.handle("engine:buffs", async (e) => {
  const a = acct(e);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  const list = parseBufs(await q("BUFS", ""));
  if (!list) return null;
  let fresh = 0;
  for (const b of list) {
    if (!b.key) continue;
    if (!buffNames.has(b.key) && fresh++ < 10) {
      const t = await q("GETP", `Localization Localize:"${b.key}"`);
      buffNames.set(b.key, typeof t.str === "string" && t.str !== b.key ? t.str : "");
    }
    b.name = buffNames.get(b.key) ?? "";
  }
  return list;
});

// Navmesh da cena pro Mapa (paredes e areas bloqueadas). Pede ao engine (NAVM:
// triangulacao na thread principal) so uma vez por cena e guarda em
// navmesh/<cena>.txt na pasta de dados. Null = engine sem NAVM, cena trocou no
// meio ou erro; o Mapa segue sem paredes.
const navCache = new Map<number, NavMap | null>();
const navBusy = new Map<number, Promise<NavMap | null>>();
async function fetchNavText(a: Account, scene: number): Promise<string | null> {
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body, 8000);
  const sceneNow = async () => (await q("GETP", "XScene get_SceneID")).int;
  if ((await sceneNow()) !== scene) return null;
  const st = await q("NAVM", "start");
  if (st.ok !== true) return null; // engine antigo
  let size = 0;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const r = await q("NAVM", "get 0");
    if (r.state === 3) return null;
    if (r.state === 2 && typeof r.size === "number") {
      size = r.size;
      break;
    }
  }
  if (!size) return null;
  let text = "";
  while (text.length < size) {
    const r = await q("NAVM", `get ${text.length}`);
    if (r.state !== 2 || typeof r.part !== "string" || !r.part) return null;
    text += r.part;
  }
  return (await sceneNow()) === scene ? text : null;
}
ipcMain.handle("engine:navmesh", async (e, scene: number) => {
  const a = acct(e);
  if (!Number.isInteger(scene) || scene <= 0) return null;
  if (navCache.has(scene)) return navCache.get(scene);
  let busy = navBusy.get(scene);
  if (!busy) {
    busy = (async () => {
      const file = path.join(app.getPath("userData"), "navmesh", `${scene}.txt`);
      let text: string | null = null;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        text = await fetchNavText(a, scene).catch(() => null);
        if (text) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, text);
        }
      }
      const raw = text ? parseNavText(text) : null;
      const nav = raw ? buildNav(raw) : null;
      if (nav) navCache.set(scene, nav);
      return nav;
    })();
    navBusy.set(scene, busy);
    void busy.finally(() => navBusy.delete(scene));
  }
  return busy;
});

// Mochila: espacos livres e ocupados (so leitura; pro aviso de mochila cheia).
ipcMain.handle("engine:bag", async (e) => {
  const a = acct(e);
  const q = (body: string) => sendCommand("127.0.0.1", a.port, "GETP", body);
  const em = await q("XBagDocument GetEmptySlotCount");
  const u = await q("XBagDocument ItemBag Items get_Count");
  return {
    empty: em.ok === true && typeof em.int === "number" ? em.int : undefined,
    used: u.ok === true && typeof u.int === "number" ? u.int : undefined,
  };
});

// Lista de itens da mochila ou do armazem (so leitura, pro painel).
ipcMain.handle("engine:inventory", async (e, kind: unknown) => readInventoryFor(acct(e).port, kind));

// Gold e drops por hora das Estatisticas (so leitura; ver controller/loot).
ipcMain.handle("engine:loot", async (e, withBag: unknown, knownIds: unknown) => readLootFor(acct(e).port, withBag === true, knownIds));
ipcMain.handle("engine:itemnames", async (e, ids: unknown) => lootNames(acct(e).port, ids));

// Amigos online (so leitura, pro aviso de amigo que entra): ver controller/social.
ipcMain.handle("engine:friends", async (e) => {
  const a = acct(e);
  return readFriends((tag, body) => sendCommand("127.0.0.1", a.port, tag, body));
});

// A outra versao do jogo (o APK que nao esta na configuracao) esta aberta?
// null = nao. Leitura sem root, pro aviso do topo e pro log do watchdog.
ipcMain.handle("game:other", async (e) => {
  const a = acct(e);
  const o = await otherGameState(a.serial);
  return o ? { ...o, text: otherGameText(settings.game, o) } : null;
});

// True se o jogo esta em primeiro plano (watchdog usa pra decidir reabrir).
ipcMain.handle("engine:gamefg", async (e) => {
  const a = acct(e);
  return gameForeground(a.serial);
});

// Reabre o jogo: se o processo esta vivo (so em background), traz pra frente;
// se morreu, injeta e sobe de novo. Refaz o forward nos dois casos.
// O jogo mostra "Connection failed" (caiu a conexao: "lost") ou "logged in on
// another device" (outro aparelho entrou na conta: "kicked")? "" = nenhum.
ipcMain.handle("engine:connlost", async (e) => {
  const a = acct(e);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  const vis = await q("SKIL", "getv ModalDlg IsVisible");
  if (vis.bool !== true) return "";
  const t = await q("GETP", "ModalDlg m_uiBehaviour m_Label GetText");
  const text = typeof t.str === "string" ? t.str : undefined;
  return isKickedText(text) ? "kicked" : isConnectionLostText(text) ? "lost" : "";
});

// `restart` = fecha o jogo antes (conexao caida: o jogo segue aberto, mas parado).
ipcMain.handle("engine:reopen", async (e, restart?: boolean) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[watchdog] " + m);
  try {
    if (restart) {
      push("conexao com o servidor caiu: reiniciando o jogo...");
      await stopGame(a.serial);
    } else {
      // Mesmo cuidado do engine:inject: adb sem resposta nao vira "jogo fechado"
      // (reinjetar fecha o jogo).
      const game = await gameState(a.serial);
      if (game === "unknown") {
        push("adb sem resposta: nao reinicio o jogo; tento de novo na proxima checagem.");
        return { ok: false, erro: "adb sem resposta" };
      }
      if (game === "running") {
        await bringGameToFront(a.serial, push);
        await adbForward(a.serial, a.port);
        return { ok: true, mode: "front" };
      }
    }
    a.lastLogin = {};
    a.serial = await ensureEmulator(a.serial, push, a.instance);
    await adbConnect(a.serial);
    await injectEngine(a.serial, push);
    await adbForward(a.serial, a.port);
    return { ok: true, mode: "inject" };
  } catch (e) {
    push("reabrir falhou: " + String(e));
    return { ok: false, erro: String(e) };
  }
});

ipcMain.handle("engine:autofight", async (e, on: boolean) => {
  const a = acct(e);
  return setAutoFight("127.0.0.1", a.port, on);
});

// Vende agora a lista fixa de lixo (botao do Treino).
ipcMain.handle("engine:selljunk", async (e) => {
  const a = acct(e);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  const push = (m: string) => send(a, "sro:log", "[venda] " + m);
  return sellJunk(q, push, a.port);
});

// Desliga a caca so se for seguro (fora de combate e sem monstro perto); senao
// deixa ligada pro auto-play do jogo seguir defendendo o char.
ipcMain.handle("engine:autofightoff", async (e) => {
  const a = acct(e);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  const s = await readTrainSnapshot(q);
  if (s?.inWorld && !s.dead) {
    const near = await readEnemiesAround(q, s.pos);
    const hpPct = hpPercent(s.hp, s.maxHp);
    if (!safeToStopHunt(s.inCombat, near, hpPct)) return { kept: true, inCombat: !!s.inCombat, near, hpPct: hpPct === undefined ? undefined : Math.round(hpPct) };
  }
  await setAutoFight("127.0.0.1", a.port, false);
  return { kept: false };
});

// Roda o Demon Locking Tower (por metodo, guiado por estado) com a config do painel.
ipcMain.handle("engine:tower", async (e, cfg: DemonTowerConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[tower] " + m);
  return runDemonTower("127.0.0.1", a.port, cfg, push);
});

// So a recompensa do sweep que terminou, com o resultado aberto pelo jogo.
ipcMain.handle("engine:towerclaim", async (e, cfg: DemonTowerConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[tower] " + m);
  return claimTowerSweep("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:towerstop", async (e) => {
  const a = acct(e);
  stopDemonTower(a.port);
});

// Roda o Continental Exploration (por metodo, guiado por estado) com a config do painel.
ipcMain.handle("engine:continental", async (e, cfg: ContinentalConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[continental] " + m);
  const snap = getLastAlbumSnapshot(a.port);
  const fullCfg: ContinentalConfig = snap ? { ...cfg, albumSnapshot: snap } : cfg;
  return runContinental("127.0.0.1", a.port, fullCfg, push);
});

// Guild Boss: entrada, saida de party, buffs por gold e safe zone.
ipcMain.handle("engine:guildboss", async (e, cfg: GuildBossConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[guildboss] " + m);
  return runGuildBoss("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:guildbossopen", async (e) => isGuildBossOpen("127.0.0.1", acct(e).port));

ipcMain.handle("engine:guildbossarena", async (e) => isInGuildBossArena("127.0.0.1", acct(e).port));

ipcMain.handle("engine:guildbossstop", async (e) => {
  const a = acct(e);
  stopGuildBoss(a.port);
});

// Sekhmet War (World Boss): entrada, saida de party, buffs por gold e saida no fim.
ipcMain.handle("engine:sekhmet", async (e, cfg: SekhmetConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[sekhmet] " + m);
  return runSekhmet("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:sekhmetopen", async (e) => isSekhmetOpen("127.0.0.1", acct(e).port));

ipcMain.handle("engine:sekhmetarena", async (e) => isInSekhmetArena("127.0.0.1", acct(e).port));

ipcMain.handle("engine:sekhmetstop", async (e) => {
  const a = acct(e);
  stopSekhmet(a.port);
});

// Horse Racing: sai do Guild Hall e da party, entra na corrida e sai no fim.
ipcMain.handle("engine:horserace", async (e, cfg: HorseRaceConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[horse] " + m);
  return runHorseRace("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:horseraceopen", async (e) => isHorseRaceOpen("127.0.0.1", acct(e).port));

ipcMain.handle("engine:horseracein", async (e) => isInHorseRace("127.0.0.1", acct(e).port));

ipcMain.handle("engine:horseracestop", async (e) => {
  stopHorseRace(acct(e).port);
});

ipcMain.handle("engine:continentalstop", async (e) => {
  const a = acct(e);
  stopContinental(a.port);
});

// Segundos que faltam pro bau que esta destravando (null = nenhum destravando).
// SlotBoxInfo fica lido depois de uma passada no tabuleiro.
// Dados guardados do Continental (o servidor avisa cada dado novo pelo
// RiskRecoverDiceNtf, mesmo com a janela fechada). Null = nao lido.
ipcMain.handle("engine:continentaldice", async (e) => {
  const a = acct(e);
  const r = await sendCommand("127.0.0.1", a.port, "GETP", "XSuperRiskDocument m_leftDiceTime");
  return r.ok === true && typeof r.int === "number" ? r.int : null;
});

ipcMain.handle("engine:chestleft", async (e) => {
  const a = acct(e);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  const keys = await q("KEYS", "XSuperRiskDocument SlotBoxInfo");
  let left: number | null = null;
  for (const k of Array.isArray(keys.keys) ? (keys.keys as number[]) : []) {
    const st = await q("GETP", `XSuperRiskDocument SlotBoxInfo get_Item:${k} state`);
    if (st.int !== BOX_UNLOCKING) continue;
    const lt = await q("GETP", `XSuperRiskDocument SlotBoxInfo get_Item:${k} leftTime`);
    if (typeof lt.int === "number") left = Math.min(left ?? Infinity, Math.max(0, floatFromBits(lt.int)));
  }
  return left;
});

// Firm (tarefa diaria de guilda): aceita no Leebaek, entrega e pede ajuda.
ipcMain.handle("engine:firm", async (e, cfg: FirmConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[firm] " + m);
  return runFirm("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:firmstop", async (e) => {
  const a = acct(e);
  stopFirm(a.port);
});

// Missao principal: aceita, segue o objetivo e entrega, uma missao atras da outra.
ipcMain.handle("engine:mainquest", async (e, cfg: MainQuestConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[missao] " + m);
  return runMainQuest("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:mainqueststop", async (e) => {
  const a = acct(e);
  stopMainQuest(a.port);
});

// Guild utilities: sign-in, baus do sign-in, salario (red packet so avisa).
ipcMain.handle("engine:guild", async (e, cfg: GuildConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[guilda] " + m);
  return runGuild("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:guildstop", async (e) => {
  const a = acct(e);
  stopGuild(a.port);
});

// Album de cards: analisa sobras seguras e ativa/sobe/quebra excedentes.
ipcMain.handle("engine:cardalbumpreview", async (e, cfg: CardAlbumConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[cards] " + m);
  return previewCardAlbum("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:cardalbum", async (e, cfg: CardAlbumConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[cards] " + m);
  return runCardAlbum("127.0.0.1", a.port, cfg, push);
});

ipcMain.handle("engine:cardalbumstop", async (e) => {
  const a = acct(e);
  stopCardAlbum(a.port);
});

// Baus de atividade diaria: pega os liberados (so metodo, com a caca ligada).
ipcMain.handle("engine:actchest", async (e) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[atividade] " + m);
  return runActChests("127.0.0.1", a.port, push);
});

// Gratis do dia: Event Pack com preco 0, attendance e caixinha do Daily Pack (so metodo).
ipcMain.handle("engine:freebies", async (e, donate: boolean) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[gratis] " + m);
  return runFreebies("127.0.0.1", a.port, push, donate === true);
});

// Qigong: aceitar (checagem rapida) e pedir (passada de pedidos).
ipcMain.handle("engine:qigongaccept", async (e) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[qigong] " + m);
  return runQigongAccept("127.0.0.1", a.port, push);
});

ipcMain.handle("engine:qigongrequest", async (e) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[qigong] " + m);
  return runQigongRequest("127.0.0.1", a.port, push);
});

ipcMain.handle("engine:guildhallcheck", async (e) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[qigong] " + m);
  return runGuildHallCheck("127.0.0.1", a.port, push);
});

ipcMain.handle("engine:loginstop", async (e) => {
  const a = acct(e);
  stopAutoLogin(a.serial);
});

// Treino completo: prepara o auto-play do jogo, liga a caca e vigia ate parar.
ipcMain.handle("app:version", () => app.getVersion());

// Treino rodando agora: antes de fechar pra atualizar, a caca do jogo e religada.
ipcMain.handle("engine:train", async (e, cfg: TrainConfig) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[treino] " + m);
  a.trainRunning = true;
  try {
    return await runTrain("127.0.0.1", a.port, cfg, push);
  } finally {
    a.trainRunning = false;
  }
});

ipcMain.handle("engine:trainstop", async (e) => {
  const a = acct(e);
  stopTrain(a.port);
});

// Pausa segura do treino (vai pra cidade e conclui); null cancela.
ipcMain.handle("engine:trainpause", async (e, reason: string | null) => {
  const a = acct(e);
  pauseTrain(a.port, reason);
});

// Ponto de treino = onde o char esta agora (cena + posicao).
ipcMain.handle("engine:trainspot", async (e) => {
  const a = acct(e);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  const s = await readTrainSnapshot(q);
  if (!s?.inWorld || !s.pos || s.scene === undefined) return { ok: false, erro: "char fora de mundo" };
  // Logo depois do login a posicao vem (0, 0, 0) por alguns segundos (visto ao vivo).
  if (s.pos[0] === 0 && s.pos[2] === 0)
    return { ok: false, erro: "a posicao do char ainda nao carregou; tente de novo em alguns segundos" };
  const { channel } = await readChannel(q);
  return { ok: true, spot: { scene: s.scene, x: s.pos[0], y: s.pos[1], z: s.pos[2], channel } };
});

// Troca de personagem pro Continental (os dados sao por char): reinicia o jogo
// (o engine continua injetado nas libs) e loga no char pedido. Nao grava o char
// no perfil: o perfil continua apontando pro principal. "Nome@Servidor" troca
// tambem de servidor (o id sai da lista lida na tela do login).
ipcMain.handle("engine:switchchar", async (e, entry: string) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[continental] " + m);
  const { name, server } = parseCharTarget(entry);
  push(`trocando pro char ${name}${server ? ` (${server})` : ""}...`);
  try {
    await stopGame(a.serial);
    await adbForward(a.serial, a.port);
    const saved = loadLoginProfile(a);
    const target = server && !(saved.serverName ?? "").startsWith(server)
      ? { ...saved, charName: name, serverName: server, serverId: undefined }
      : { ...saved, charName: name };
    a.lastLogin = {};
    const { ok, profile } = await autoLogin(a.serial, "127.0.0.1", a.port, true, (m) => push("login: " + m), 240000, target, credFile(a));
    if (ok) a.lastLogin = { name: profile.charName, server: profile.serverName };
    if (ok && profile.charName !== name) return { ok: false, erro: `entrou com ${profile.charName ?? "?"}` };
    return ok ? { ok: true } : { ok: false, erro: "login nao concluiu" };
  } catch (e) {
    return { ok: false, erro: String(e) };
  }
});

// O char em mundo e o pedido ("Nome" ou "Nome@Servidor")? Com o servidor do
// ultimo login, separa chars de mesmo nome em servidores diferentes.
ipcMain.handle("engine:ischar", async (e, entry: string) => {
  const a = acct(e);
  const p = await queryPlayer("127.0.0.1", a.port);
  if (!p.ok || !p.name) return false;
  return isSameChar({ name: p.name, server: a.lastLogin.name === p.name ? a.lastLogin.server : undefined }, entry);
});

// Char principal (perfil de login salvo) no formato da lista: "Nome@Servidor".
// O Continental volta pra ele no fim do ciclo, pra Firm e Treino rodarem nele.
ipcMain.handle("engine:mainchar", async (e) => {
  const a = acct(e);
  const p = loadLoginProfile(a);
  return p.charName ? `${p.charName}${p.serverName ? `@${p.serverName}` : ""}` : "";
});

// Injeta o engine (troca o libmain pelo loader) e sobe o jogo. Depois faz o
// forward da porta. O log vai para o renderer em tempo real.
ipcMain.handle("engine:inject", async (e) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", m);
  try {
    // Jogo ja injetado e o char em mundo (ex.: o app foi reaberto): so reconecta.
    // Reiniciar deixava o char parado no ponto de caca sem cliente; com o relogin
    // demorando 4 min o char principal morreu (2026-11-07 21:37). O engine e perguntado
    // primeiro (o forward do adb sobrevive ao app); adb sem resposta nunca
    // reinicia (2026-11-09 10:08, ver reconnectPlan).
    const inWorld = async () => {
      const p = await queryPlayer("127.0.0.1", a.port).catch(() => ({ ok: false }) as { ok: boolean; name?: string });
      return p.ok ? p : undefined;
    };
    let p = await inWorld();
    let game: GameState = p ? "running" : "unknown";
    for (let i = 0; !p && i < 3; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 2000));
      await adbConnect(a.serial).catch(() => undefined);
      game = await gameState(a.serial);
      if (game === "running") {
        await adbForward(a.serial, a.port).catch(() => undefined);
        p = await inWorld();
      }
      if (game !== "unknown") break;
    }
    const plan = reconnectPlan(!!p, game);
    if (plan === "reconnect") {
      push(`jogo ja aberto com o engine e ${p?.name ?? "o char"} em mundo: conectado sem reiniciar.`);
      return { ok: true };
    }
    if (plan === "abort") {
      push("adb sem resposta: nao da pra saber se o jogo esta aberto, entao nao reinicio. Clique de novo em alguns segundos.");
      return { ok: false, erro: "adb sem resposta" };
    }
    a.lastLogin = {};
    a.serial = await ensureEmulator(a.serial, push, a.instance);
    await adbConnect(a.serial);
    await injectEngine(a.serial, push);
    await adbForward(a.serial, a.port);
    push(`forward ok (host ${a.port} -> device 27100)`);
    return { ok: true };
  } catch (e) {
    push("injecao falhou: " + String(e));
    return { ok: false, erro: String(e) };
  }
});

// Devolve as libs do jogo ao que estavam antes da injecao e confere o md5.
ipcMain.handle("engine:restore", async (e) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", m);
  try {
    await adbConnect(a.serial);
    await restoreGame(a.serial, push);
    return { ok: true };
  } catch (e) {
    push("restauracao falhou: " + String(e));
    return { ok: false, erro: String(e) };
  }
});

// Lista de instancias (barra lateral): cada instancia do LDPlayer com porta
// propria. A linha marcada e a conta da tela que pediu.
const sessions = new SessionManager({
  primaryInstance: PRIMARY_INSTANCE,
  serialOf: (index) => account(index).serial,
});

ipcMain.handle("sessions:list", async (e) => sessions.list(acct(e).instance));

// Oculta ou mostra a janela do emulador de uma instancia (o bot segue rodando).
ipcMain.handle("sessions:window", async (_e, index: number, show: boolean) => sessions.setWindow(index, show === true));

// Mostra a tela de outra conta na janela. A conta que sai segue rodando (bot,
// Treino, atividades): trocar nao para nada e nao mexe na configuracao.
ipcMain.handle("sessions:usepanel", async (e, index: number) => {
  const a = acct(e);
  const erro = panelSwitchCheck({ current: a.instance, target: index, ldplayer: settings.emulator === "ldplayer" });
  if (erro) return { ok: false, erro };
  showAccount(account(index));
  return { ok: true };
});

// Eco dos logs do renderer no stdout do main (observabilidade do watchdog).
ipcMain.on("ui:log", (_e, m: string) => {
  // eslint-disable-next-line no-console
  console.log("[ui]", m);
});

ipcMain.handle("engine:autologin", async (e) => {
  const a = acct(e);
  const lines: string[] = [];
  // So abre o jogo se ele nao estiver rodando: o login por metodo parte de
  // qualquer tela do login, sem reiniciar (antes o tap exigia tela limpa).
  const launch = (await gameState(a.serial)) === "stopped";
  const push = (m: string) => {
    lines.push(m);
    send(a, "sro:log", "[login] " + m);
  };
  const before = loadLoginProfile(a);
  const { ok, profile } = await autoLogin(a.serial, "127.0.0.1", a.port, launch, push, 240000, before, credFile(a));
  // Servidor so e conhecido se o login passou pelo painel nesta vez.
  if (ok) a.lastLogin = { name: profile.charName, server: profile.serverName };
  const saved = mergeProfile(before, profile);
  saveLoginProfile(a, saved);
  push(
    `perfil de login: regiao ${saved.regionName ?? "?"} (${saved.regionId ?? "?"}), ` +
      `servidor ${saved.serverName ?? "?"} (id ${saved.serverId ?? "?"}), char ${saved.charName ?? "?"}`,
  );
  return { ok, log: lines.join("\n") };
});

// Rota do jogo por VPN gratuita (WireGuard + WARP). Ligar e desligar pede
// administrador; o status e os IPs do jogo nao.
ipcMain.handle("vpn:status", async (e) => {
  const a = acct(e);
  const st = await vpnStatus();
  let seen: string[] = [];
  let missing: string[] = [];
  try {
    ({ seen, missing } = await gameIps(a.serial));
  } catch {
    // emulador ou jogo fechado: sem IPs do jogo agora
  }
  // IP do botao de ping: sempre da versao do jogo escolhida.
  const probe = probeIp(settings.game, seen);
  return { ...st, seen, missing, probe, noProbe: probe ? undefined : noProbeText(settings.game) };
});

ipcMain.handle("vpn:enable", async (e, ips: string[]) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[vpn] " + m);
  try {
    let seen: string[] = [];
    try {
      ({ seen } = await gameIps(a.serial));
    } catch {
      // sem jogo aberto: vai so com os IPs pedidos e os fixos
    }
    return { ok: true, status: await vpnEnable([...ips, ...seen], push, settings.game) };
  } catch (e) {
    push("falhou: " + (e instanceof Error ? e.message : String(e)));
    return { ok: false, erro: e instanceof Error ? e.message : String(e) };
  }
});

ipcMain.handle("vpn:disable", async (e) => {
  const a = acct(e);
  const push = (m: string) => send(a, "sro:log", "[vpn] " + m);
  try {
    return { ok: true, status: await vpnDisable(push) };
  } catch (e) {
    push("falhou: " + (e instanceof Error ? e.message : String(e)));
    return { ok: false, erro: e instanceof Error ? e.message : String(e) };
  }
});

ipcMain.handle("vpn:health", async (e) => {
  const a = acct(e);
  let seen: string[] = [];
  try {
    ({ seen } = await gameIps(a.serial));
  } catch {
    // jogo fechado ou conexao caida: o teste usa o ultimo IP vivo visto, os fixos
    // da versao e os do tunel montado por ela (ver probeIp)
  }
  await vpnHealth((m) => send(a, "sro:log", "[vpn] " + m), settings.game, seen);
});

ipcMain.handle("vpn:ping", async (e, ip: string) => {
  const a = acct(e);
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return {};
  return pingIp(ip);
});

// Conta do jogo (login da Gamo): o renderer so grava e sabe se ha uma salva; a
// senha nunca volta pra ele.
ipcMain.handle("cred:get", async (e) => ({ has: hasCredentials(credFile(acct(e))) }));
ipcMain.handle("cred:set", async (e, id: string, pwd: string) => {
  const a = acct(e);
  try {
    saveCredentials(credFile(a), String(id ?? ""), String(pwd ?? ""));
    return { ok: true, has: hasCredentials(credFile(a)) };
  } catch (e) {
    return { ok: false, erro: e instanceof Error ? e.message : String(e), has: hasCredentials(credFile(a)) };
  }
});

// Avisos pelo Telegram: o token so entra (criptografado) e nunca volta pro renderer.
const tgState = () => ({ settings: loadTelegram(), hasToken: hasTelegramToken() });
const tgErr = (e: unknown) => ({ ok: false, erro: e instanceof Error ? e.message : String(e), ...tgState() });
ipcMain.handle("tg:get", async (e) => tgState());
ipcMain.handle("tg:set", async (e, s: Partial<TelegramSettings>, token?: string) => {
  const a = acct(e);
  try {
    saveTelegram(s ?? {}, typeof token === "string" ? token : undefined);
    return { ok: true, ...tgState() };
  } catch (e) {
    return tgErr(e);
  }
});
ipcMain.handle("tg:link", async (e) => {
  const a = acct(e);
  try {
    await linkTelegram();
    await testTelegram();
    return { ok: true, ...tgState() };
  } catch (e) {
    return tgErr(e);
  }
});
ipcMain.handle("tg:test", async (e) => {
  const a = acct(e);
  try {
    await testTelegram();
    return { ok: true, ...tgState() };
  } catch (e) {
    return tgErr(e);
  }
});
ipcMain.handle("tg:alert", async (_e, a: TelegramAlert, charName?: string) => {
  try {
    return { ok: true, sent: await alertTelegram(a, typeof charName === "string" ? charName : undefined) };
  } catch (e) {
    return { ok: false, erro: e instanceof Error ? e.message : String(e) };
  }
});

// Aba de IA (opcional, so sugere; modo Manual nao faz chamada de rede).
ipcMain.handle("ai:get", async (e) => ({ settings: loadAiSettings(), hasKey: hasAiKey() }));

ipcMain.handle("ai:set", async (e, s: Partial<AiSettings>, key?: string) => {
  const a = acct(e);
  try {
    return { ok: true, settings: saveAiSettings(s, key), hasKey: hasAiKey() };
  } catch (e) {
    return { ok: false, erro: e instanceof Error ? e.message : String(e) };
  }
});

async function aiState(a: Account, appInfo: AppInfo) {
  const route = (await vpnStatus()).service === "running" ? "VPN (WARP)" : "direta";
  const snap = await aiSnapshot("127.0.0.1", a.port, appInfo, route);
  const q = (tag: string, body: string) => sendCommand("127.0.0.1", a.port, tag, body);
  snap.build = await readBuild(q, snap.char?.level, a.port).catch(() => undefined);
  const h = historySummary(24 * 3600 * 1000, a.instance);
  const hm = (ts: number) => new Date(ts).toTimeString().slice(0, 5);
  snap.history = {
    areas: h.areas.slice(0, 8).map(({ area, minutes, expPerHour, minHpPct, deaths }) => ({ area, minutes, expPerHour, minHpPct, deaths })),
    events: h.events.slice(0, 12).map((e) => `${hm(e.ts)} ${e.kind}: ${e.text}`),
  };
  return snap;
}

// Historico (SQLite): amostra por minuto, eventos do log e o resumo pras telas.
ipcMain.handle("hist:tick", async (e, training: boolean) => {
  const a = acct(e);
  try {
    return !!(await recordSample("127.0.0.1", a.port, training, a.instance));
  } catch {
    return false;
  }
});
ipcMain.handle("hist:event", async (e, ev: HistEvent) => recordEvent(ev, acct(e).instance));
ipcMain.handle("hist:summary", async (e, hours: number) => historySummary(Math.max(1, Math.min(24 * 30, hours)) * 3600 * 1000, acct(e).instance));

// Diagnostico: o painel manda o log e o localStorage; o main junta versoes e os
// .json da pasta de dados (nunca os .bin) e pergunta onde salvar.
ipcMain.handle("diag:export", async (e, local: Record<string, string>, log: string) => {
  const a = acct(e);
  const when = new Date();
  let history: unknown;
  try {
    history = historySummary(24 * 3600 * 1000, a.instance);
  } catch (e) {
    history = "sem historico: " + String(e);
  }
  const text = collectDiagnostic(app.getPath("userData"), {
    when,
    versions: { app: app.getVersion(), electron: process.versions.electron, os: `${process.platform} ${process.getSystemVersion()}`, serial: a.serial },
    local,
    history,
    log,
  });
  const r = win
    ? await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath("downloads"), diagnosticFileName(when)), filters: [{ name: "Texto", extensions: ["txt"] }] })
    : { canceled: true, filePath: undefined };
  if (r.canceled || !r.filePath) return { ok: false, erro: "cancelado" };
  fs.writeFileSync(r.filePath, text, "utf-8");
  return { ok: true, path: r.filePath };
});

ipcMain.handle("ai:snapshot", async (e, appInfo: AppInfo) => aiState(acct(e), appInfo));

ipcMain.handle("ai:chat", async (e, history: ChatMessage[], appInfo: AppInfo) => {
  const a = acct(e);
  try {
    return { ok: true, text: await aiChat(history, await aiState(a, appInfo)) };
  } catch (e) {
    return { ok: false, erro: e instanceof Error ? e.message : String(e) };
  }
});

ipcMain.handle("ai:models", async (e) => providerModels());

// Painel web (controller/webpanel.ts): cada tela empurra o proprio status a cada
// 1 s; o comando da web vai pra tela da conta, que responde pelo web:result.
const webStatus = new Map<number, { at: number; status: WebStatus }>();
const webPending = new Map<number, (r: { ok: boolean; erro?: string }) => void>();
let webSeq = 0;
const WEB_COMMAND_TIMEOUT_MS = 5000;

ipcMain.on("web:status", (e, raw: unknown) => {
  const a = byContents.get(e.sender.id);
  const st = sanitizeStatus(raw);
  if (a && st) webStatus.set(a.instance, { at: Date.now(), status: st });
});

ipcMain.on("web:result", (_e, id: unknown, r: unknown) => {
  if (typeof id !== "number") return;
  const done = webPending.get(id);
  if (!done) return;
  webPending.delete(id);
  const o = (r && typeof r === "object" ? r : {}) as { ok?: unknown; erro?: unknown };
  done({ ok: o.ok === true, ...(typeof o.erro === "string" ? { erro: o.erro.slice(0, 200) } : {}) });
});

function webAccounts(): AccountView[] {
  const out: AccountView[] = [];
  for (const a of accounts.values()) {
    if (!a.view || a.view.webContents.isDestroyed()) continue;
    const s = webStatus.get(a.instance);
    out.push({ instance: a.instance, at: s?.at ?? 0, status: s?.status ?? null });
  }
  return out;
}

function webCommand(instance: number, action: BotAction): Promise<{ ok: boolean; erro?: string }> {
  const a = accounts.get(instance);
  if (!a?.view || a.view.webContents.isDestroyed()) return Promise.resolve({ ok: false, erro: "conta nao aberta no app" });
  const id = ++webSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      webPending.delete(id);
      resolve({ ok: false, erro: "a tela da conta nao respondeu" });
    }, WEB_COMMAND_TIMEOUT_MS);
    webPending.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    send(a, "sro:log", `[web] pedido do painel web: ${action === "start" ? "iniciar" : "parar"} o bot`);
    send(a, "web:command", id, action);
  });
}

// "Ver tela": screencap cru (sem o PNG do emulador, ~2x mais rapido), RGBA para
// BGRA (provado: sem a troca o Windows pinta azul) e JPEG menor. So le a tela.
async function captureScreen(instance: number): Promise<Buffer> {
  const a = accounts.get(instance);
  if (!a) throw new Error("conta nao aberta no app");
  const { stdout } = await execFileP(adbBin(), ["-s", a.serial, "exec-out", "screencap"], {
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 5000,
    windowsHide: true,
  });
  const f = parseRawScreencap(stdout);
  if (!f) throw new Error("formato de tela desconhecido");
  const img = nativeImage.createFromBitmap(rgbaToBgra(f.pixels), { width: f.width, height: f.height });
  const w = Math.min(SCREEN_WIDTH, f.width);
  return (w < f.width ? img.resize({ width: w, quality: "good" }) : img).toJPEG(JPEG_QUALITY);
}
ipcMain.handle("web:get", () => webState());
ipcMain.handle("web:set", (_e, cfg: unknown) => setWeb(cfg));
ipcMain.handle("web:newtoken", () => renewWebToken());

// Base das libs (o libmain.so que estava antes da injecao) por emulador, fora do repo.
setBackupDir(path.join(app.getPath("userData"), "game-backup"));
setVpnDir(path.join(app.getPath("userData"), "vpn"));
setAiDir(app.getPath("userData"));
setTelegramDir(app.getPath("userData"));
setCardAlbumDir(app.getPath("userData"));
setWebDir(app.getPath("userData"));
// Arquivos que o engine grava no aparelho, lidos pelo serial de cada conta.
setSellGameFileReader(readGameFile);
setQigongGameFileReader(readGameFile);
setBuildGameFileReader(readGameFile);

app.whenReady().then(async () => {
  try {
    await initHistory(app.getPath("userData"), __dirname, LEGACY_INSTANCE);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.log("historico desligado: " + String(e));
  }
  createWindow();
  void startWeb({ accounts: webAccounts, command: webCommand, screen: (i) => webScreens.get(i) });
  setupUpdater(
    (s) => {
      for (const a of accounts.values()) send(a, "update:status", s);
    },
    (m) => {
      for (const a of accounts.values()) send(a, "sro:log", "[update] " + m);
    },
    // Fechar o app no meio de uma viagem do Treino deixaria a caca desligada: religa
    // antes (com o char em mundo), em cada conta com Treino, como nas trocas de EXE
    // feitas a mao.
    async () => {
      for (const a of accounts.values()) {
        if (!a.trainRunning) continue;
        const p = await queryPlayer("127.0.0.1", a.port).catch(() => ({ ok: false }));
        if (p.ok) await setAutoFight("127.0.0.1", a.port, true);
      }
    },
  );
});

app.on("before-quit", () => {
  flushHistory(true);
  void stopWeb();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
