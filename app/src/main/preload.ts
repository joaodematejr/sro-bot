import { contextBridge, ipcRenderer } from "electron";

// Ponte segura: expoe so as funcoes do engine ao renderer.
contextBridge.exposeInMainWorld("sro", {
  setup: () => ipcRenderer.invoke("engine:setup"),
  player: () => ipcRenderer.invoke("engine:player"),
  map: () => ipcRenderer.invoke("engine:map"),
  ents: () => ipcRenderer.invoke("engine:ents"),
  buffs: () => ipcRenderer.invoke("engine:buffs"),
  navmesh: (scene: number) => ipcRenderer.invoke("engine:navmesh", scene),
  runGuildBoss: (cfg: { enabled: boolean; buffs?: number; dodgeSupreme: boolean; autoFight: boolean }) =>
    ipcRenderer.invoke("engine:guildboss", cfg),
  stopGuildBoss: () => ipcRenderer.invoke("engine:guildbossstop"),
  guildBossOpen: () => ipcRenderer.invoke("engine:guildbossopen"),
  guildBossInArena: () => ipcRenderer.invoke("engine:guildbossarena"),
  runSekhmet: (cfg: { buffs?: number; autoFight?: boolean }) => ipcRenderer.invoke("engine:sekhmet", cfg),
  stopSekhmet: () => ipcRenderer.invoke("engine:sekhmetstop"),
  sekhmetOpen: () => ipcRenderer.invoke("engine:sekhmetopen"),
  sekhmetInArena: () => ipcRenderer.invoke("engine:sekhmetarena"),
  runHorseRace: (cfg: { autoPlay?: boolean }) => ipcRenderer.invoke("engine:horserace", cfg),
  stopHorseRace: () => ipcRenderer.invoke("engine:horseracestop"),
  horseRaceOpen: () => ipcRenderer.invoke("engine:horseraceopen"),
  horseRaceInScene: () => ipcRenderer.invoke("engine:horseracein"),
  chat: (key: string, sinceId: number) => ipcRenderer.invoke("engine:chat", key, sinceId),
  chatSend: (key: string, text: string, to?: string) => ipcRenderer.invoke("engine:chatsend", key, text, to),
  world: () => ipcRenderer.invoke("engine:world"),
  worldChannel: (channel: number, busy?: string) => ipcRenderer.invoke("engine:worldchannel", channel, busy),
  worldLeave: (busy?: string) => ipcRenderer.invoke("engine:worldleave", busy),
  inject: () => ipcRenderer.invoke("engine:inject"),
  restore: () => ipcRenderer.invoke("engine:restore"),
  gameForeground: () => ipcRenderer.invoke("engine:gamefg"),
  otherGame: () => ipcRenderer.invoke("game:other"),
  reopen: (restart?: boolean) => ipcRenderer.invoke("engine:reopen", restart),
  connectionLost: () => ipcRenderer.invoke("engine:connlost"),
  autoFight: (on: boolean) => ipcRenderer.invoke("engine:autofight", on),
  autoFightOffSafe: () => ipcRenderer.invoke("engine:autofightoff"),
  sellJunk: () => ipcRenderer.invoke("engine:selljunk"),
  runTower: (cfg: {
    refreshOnFailure: boolean;
    sweep: boolean;
    fightOnceBeforeSweeping: boolean;
    refreshRewardRatio: number;
    useBuff: boolean;
  }) => ipcRenderer.invoke("engine:tower", cfg),
  claimTowerSweep: (cfg: {
    refreshOnFailure: boolean;
    sweep: boolean;
    fightOnceBeforeSweeping: boolean;
    refreshRewardRatio: number;
    useBuff: boolean;
  }) => ipcRenderer.invoke("engine:towerclaim", cfg),
  stopTower: () => ipcRenderer.invoke("engine:towerstop"),
  runContinental: (cfg: {
    mapId: number;
    ignoreGreen: boolean;
    ignoreBlue: boolean;
    restartWhenStuck: boolean;
    onlyOpenChests: boolean;
    stopWhenAllPurple: boolean;
    atSpot?: boolean;
  }) => ipcRenderer.invoke("engine:continental", cfg),
  stopContinental: () => ipcRenderer.invoke("engine:continentalstop"),
  chestLeft: () => ipcRenderer.invoke("engine:chestleft"),
  continentalDice: () => ipcRenderer.invoke("engine:continentaldice"),
  switchChar: (name: string) => ipcRenderer.invoke("engine:switchchar", name),
  mainChar: () => ipcRenderer.invoke("engine:mainchar"),
  isChar: (entry: string) => ipcRenderer.invoke("engine:ischar", entry),
  runTrain: (cfg: { deathLimit: number; freshDeaths?: boolean; setupPotions: boolean; spot?: { scene: number; x: number; y: number; z: number } }) =>
    ipcRenderer.invoke("engine:train", cfg),
  stopTrain: () => ipcRenderer.invoke("engine:trainstop"),
  pauseTrain: (reason: string | null) => ipcRenderer.invoke("engine:trainpause", reason),
  trainSpot: () => ipcRenderer.invoke("engine:trainspot"),
  runFirm: (cfg: { stopAfter: number; maxQuality: number; allowItems: number[]; askHelp: boolean; allowTeleport: boolean; reroll?: boolean; rerollTarget?: number }) =>
    ipcRenderer.invoke("engine:firm", cfg),
  stopFirm: () => ipcRenderer.invoke("engine:firmstop"),
  runMainQuest: (cfg: { allowTeleport: boolean; hunt: boolean; maxQuests: number }) =>
    ipcRenderer.invoke("engine:mainquest", cfg),
  stopMainQuest: () => ipcRenderer.invoke("engine:mainqueststop"),
  runGuild: (cfg: { signIn: string; chests: boolean; salary: boolean; redPacket: boolean; storeWeekly?: boolean }) =>
    ipcRenderer.invoke("engine:guild", cfg),
  stopGuild: () => ipcRenderer.invoke("engine:guildstop"),
  previewCardAlbum: (cfg: {
    activateSets: boolean;
    upgradeStars: boolean;
    breakDuplicates: boolean;
    allowedQualities: string[];
    targetGroupId?: number;
  }) => ipcRenderer.invoke("engine:cardalbumpreview", cfg),
  runCardAlbum: (cfg: {
    activateSets: boolean;
    upgradeStars: boolean;
    breakDuplicates: boolean;
    allowedQualities: string[];
    targetGroupId?: number;
  }) => ipcRenderer.invoke("engine:cardalbum", cfg),
  stopCardAlbum: () => ipcRenderer.invoke("engine:cardalbumstop"),
  runActChests: () => ipcRenderer.invoke("engine:actchest"),
  runFreebies: (donate: boolean) => ipcRenderer.invoke("engine:freebies", donate),
  qigongAccept: () => ipcRenderer.invoke("engine:qigongaccept"),
  qigongRequest: () => ipcRenderer.invoke("engine:qigongrequest"),
  guildHallCheck: () => ipcRenderer.invoke("engine:guildhallcheck"),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (s: { emulator: string; ldplayerDir: string; mumuDir: string; instance: number; adbPath: string }) =>
    ipcRenderer.invoke("settings:set", s),
  testSettings: () => ipcRenderer.invoke("settings:test"),
  vpnStatus: () => ipcRenderer.invoke("vpn:status"),
  vpnEnable: (ips: string[]) => ipcRenderer.invoke("vpn:enable", ips),
  vpnDisable: () => ipcRenderer.invoke("vpn:disable"),
  vpnPing: (ip: string) => ipcRenderer.invoke("vpn:ping", ip),
  vpnHealth: () => ipcRenderer.invoke("vpn:health"),
  aiGet: () => ipcRenderer.invoke("ai:get"),
  aiSet: (s: unknown, key?: string) => ipcRenderer.invoke("ai:set", s, key),
  aiSnapshot: (appInfo: unknown) => ipcRenderer.invoke("ai:snapshot", appInfo),
  aiChat: (history: unknown, appInfo: unknown) => ipcRenderer.invoke("ai:chat", history, appInfo),
  aiModels: () => ipcRenderer.invoke("ai:models"),
  credGet: () => ipcRenderer.invoke("cred:get"),
  bag: () => ipcRenderer.invoke("engine:bag"),
  inventory: (kind: "bag" | "warehouse") => ipcRenderer.invoke("engine:inventory", kind),
  friends: () => ipcRenderer.invoke("engine:friends"),
  loot: (withBag: boolean, knownIds: number[]) => ipcRenderer.invoke("engine:loot", withBag, knownIds),
  itemNames: (ids: number[]) => ipcRenderer.invoke("engine:itemnames", ids),
  credSet: (id: string, pwd: string) => ipcRenderer.invoke("cred:set", id, pwd),
  tgGet: () => ipcRenderer.invoke("tg:get"),
  tgSet: (s: unknown, token?: string) => ipcRenderer.invoke("tg:set", s, token),
  tgLink: () => ipcRenderer.invoke("tg:link"),
  tgTest: () => ipcRenderer.invoke("tg:test"),
  tgAlert: (a: unknown, charName?: string) => ipcRenderer.invoke("tg:alert", a, charName),
  histTick: (training: boolean) => ipcRenderer.invoke("hist:tick", training),
  histEvent: (ev: unknown) => ipcRenderer.invoke("hist:event", ev),
  histSummary: (hours: number) => ipcRenderer.invoke("hist:summary", hours),
  diagExport: (local: Record<string, string>, log: string) => ipcRenderer.invoke("diag:export", local, log),
  // Lista de instancias da barra lateral (uma por instancia do LDPlayer).
  sessionsList: () => ipcRenderer.invoke("sessions:list"),
  sessionUsePanel: (index: number) => ipcRenderer.invoke("sessions:usepanel", index),
  sessionWindow: (index: number, show: boolean) => ipcRenderer.invoke("sessions:window", index, show),
  autoLogin: () => ipcRenderer.invoke("engine:autologin"),
  stopLogin: () => ipcRenderer.invoke("engine:loginstop"),
  uiLog: (m: string) => ipcRenderer.send("ui:log", m),
  // Painel web (main/web.ts): status desta tela, comando vindo da web e a configuracao.
  webStatus: (s: unknown) => ipcRenderer.send("web:status", s),
  onWebCommand: (cb: (action: "start" | "stop") => Promise<{ ok: boolean; erro?: string }>) =>
    ipcRenderer.on("web:command", (_e, id: number, action: "start" | "stop") => {
      void cb(action)
        .catch((e: unknown) => ({ ok: false, erro: String(e) }))
        .then((r) => ipcRenderer.send("web:result", id, r));
    }),
  webGet: () => ipcRenderer.invoke("web:get"),
  webSet: (cfg: { enabled: boolean; access: "local" | "lan" | "tailscale"; port: number }) => ipcRenderer.invoke("web:set", cfg),
  webNewToken: () => ipcRenderer.invoke("web:newtoken"),
  onLog: (cb: (msg: string) => void) =>
    ipcRenderer.on("sro:log", (_e, m: string) => cb(m)),
  // Atualizacao pelos Releases (ver main/updater.ts).
  appVersion: () => ipcRenderer.invoke("app:version"),
  updateState: () => ipcRenderer.invoke("update:state"),
  updateInstall: (resume: { game: boolean; bot: boolean }) => ipcRenderer.invoke("update:install", resume),
  updateResume: () => ipcRenderer.invoke("update:resume"),
  onUpdate: (cb: (s: { kind: string; version?: string; pct?: number; reason?: string }) => void) =>
    ipcRenderer.on("update:status", (_e, s) => cb(s)),
});
