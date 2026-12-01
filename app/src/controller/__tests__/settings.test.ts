import assert from "node:assert";
import { test } from "node:test";

import {
  backupDirName,
  consolePath,
  DEFAULT_SETTINGS,
  focusedPackage,
  gameChecks,
  gameFileName,
  gameStorageKey,
  gamePackage,
  libDirFromPmPath,
  normalizeSettings,
  otherGame,
  otherGameOpen,
  otherGameText,
  parseGameVersion,
  parseLegacyInstance,
  LD_UNSTICK_AFTER_MS,
  parseMumuInfo,
  parseTasklist,
  resolveAdb,
  serialFor,
  shouldUnstickLd,
} from "../settings";

// Saida real do `tasklist /FO CSV /NH` nesta maquina com o LDPlayer aberto.
const TASKLIST_OPEN = [
  '"OtherBot.exe","30280","Console","1","26.548 K"',
  '"dnplayer.exe","9228","Console","1","96.896 K"',
  '"Ld9BoxSVC.exe","6964","Console","1","23.332 K"',
  '"Ld9BoxHeadless.exe","12836","Console","1","3.313.504 K"',
  '"VBoxNetDHCP.exe","29524","Console","1","16.408 K"',
  '"VBoxNetNAT.exe","1836","Console","1","24.892 K"',
].join("\r\n");
// Como estava travado: so os servicos, sem instancia.
const TASKLIST_STUCK = TASKLIST_OPEN.split("\r\n").filter((l) => !/dnplayer|Headless/.test(l)).join("\r\n");

test("destravar o LDPlayer so com servico preso e nenhuma instancia rodando", () => {
  const open = parseTasklist(TASKLIST_OPEN);
  const stuck = parseTasklist(TASKLIST_STUCK);
  assert.ok(open.has("Ld9BoxHeadless.exe") && open.has("OtherBot.exe"));
  const late = LD_UNSTICK_AFTER_MS + 1;
  assert.equal(shouldUnstickLd("ldplayer", stuck, late, false, false), true);
  // Instancia rodando (mesmo que nao seja a nossa): nao derruba.
  assert.equal(shouldUnstickLd("ldplayer", open, late, false, false), false);
  // Cedo demais, ja online, ja tentou, ou MuMu: nao mexe.
  assert.equal(shouldUnstickLd("ldplayer", stuck, LD_UNSTICK_AFTER_MS - 1, false, false), false);
  assert.equal(shouldUnstickLd("ldplayer", stuck, late, true, false), false);
  assert.equal(shouldUnstickLd("ldplayer", stuck, late, false, true), false);
  assert.equal(shouldUnstickLd("mumu", stuck, late, false, false), false);
  // Sem servico nenhum preso: nada pra encerrar.
  assert.equal(shouldUnstickLd("ldplayer", parseTasklist('"OtherBot.exe","1","Console","1","1 K"'), late, false, false), false);
});

const MUMU = { ...DEFAULT_SETTINGS, emulator: "mumu" as const };

test("instancia vira o endereco do adb: LDPlayer 5555+2N, MuMu 16384+32N", () => {
  assert.equal(serialFor({ emulator: "ldplayer", instance: 0 }), "127.0.0.1:5555");
  assert.equal(serialFor({ emulator: "ldplayer", instance: 1 }), "127.0.0.1:5557");
  assert.equal(serialFor({ emulator: "ldplayer", instance: -2 }), "127.0.0.1:5555");
  assert.equal(serialFor({ emulator: "mumu", instance: 0 }), "127.0.0.1:16384");
  assert.equal(serialFor({ emulator: "mumu", instance: 2 }), "127.0.0.1:16448");
});

test("adb e linha de comando de cada emulador", () => {
  const ld = "C:\\LDPlayer\\LDPlayer9\\adb.exe";
  assert.equal(resolveAdb(DEFAULT_SETTINGS, (p) => p === ld), ld);
  assert.equal(resolveAdb({ ...DEFAULT_SETTINGS, ldplayerDir: "C:\\LDPlayer\\LDPlayer9\\" }, (p) => p === ld), ld);
  assert.equal(resolveAdb(DEFAULT_SETTINGS, () => false), "adb");
  assert.equal(resolveAdb({ ...DEFAULT_SETTINGS, adbPath: " D:\\tools\\adb.exe " }, () => true), "D:\\tools\\adb.exe");
  // Caminhos do MuMu 6.8 instalado nesta maquina.
  const mumuAdb = "C:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\adb.exe";
  assert.equal(resolveAdb(MUMU, (p) => p === mumuAdb), mumuAdb);
  assert.equal(consolePath(MUMU), "C:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\MuMuManager.exe");
  assert.equal(consolePath(DEFAULT_SETTINGS), "C:\\LDPlayer\\LDPlayer9\\ldconsole.exe");
});

test("valores invalidos voltam ao padrao; arquivo antigo (sem emulador) vira LDPlayer", () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ ldplayerDir: "  ", instance: -1 }), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ ldplayerDir: "D:\\LD9", instance: 2, adbPath: "" }),
    { ...DEFAULT_SETTINGS, ldplayerDir: "D:\\LD9", instance: 2 });
  assert.equal(normalizeSettings({ emulator: "mumu" }).emulator, "mumu");
  assert.equal(normalizeSettings({ emulator: "x" as never }).emulator, "ldplayer");
});

test("info do MuMuManager: instancia fechada (lida aqui) e aberta com porta", () => {
  // Saida real do `MuMuManager info -v all` nesta maquina.
  const all = '{"0":{"android_version":"15.0","index":"0","is_android_started":false,"name":"Android Device"}}';
  assert.deepEqual(parseMumuInfo(all, 0), { name: "Android Device", started: false, adbSerial: undefined });
  const one = '{"index":"1","name":"Jogo","is_android_started":true,"adb_host_ip":"127.0.0.1","adb_port":16416}';
  assert.deepEqual(parseMumuInfo(one, 1), { name: "Jogo", started: true, adbSerial: "127.0.0.1:16416" });
  assert.equal(parseMumuInfo(all, 3), undefined);
  assert.equal(parseMumuInfo("nao e json", 0), undefined);
});

test("pasta das libs pelo pm path, no Android 9 e no 11+", () => {
  assert.equal(libDirFromPmPath("package:/data/app/com.silkroad.mb-AYsI-yUTuAlWJR31x7SdCg==/base.apk\n"),
    "/data/app/com.silkroad.mb-AYsI-yUTuAlWJR31x7SdCg==/lib/arm64");
  assert.equal(libDirFromPmPath("package:/data/app/~~Zx1==/com.silkroad.mb-Qw2==/base.apk\npackage:/data/app/~~Zx1==/com.silkroad.mb-Qw2==/split_config.arm64_v8a.apk"),
    "/data/app/~~Zx1==/com.silkroad.mb-Qw2==/lib/arm64");
  assert.equal(libDirFromPmPath(""), undefined);
});

test("versao do jogo: pacote, normalizacao e pasta do backup", () => {
  assert.equal(gamePackage("global"), "com.silkroad.mb");
  assert.equal(gamePackage("eu"), "com.hive.silkroad");
  assert.equal(parseGameVersion("eu"), "eu");
  assert.equal(parseGameVersion("x"), "global");
  assert.equal(parseGameVersion(undefined), "global");
  // settings.json antigo (sem o campo) continua no Global.
  assert.equal(normalizeSettings({ emulator: "mumu" }).game, "global");
  assert.equal(normalizeSettings({ game: "eu" }).game, "eu");
  // Global mantem o nome antigo da pasta; Europa ganha o pacote no nome.
  assert.equal(backupDirName("127.0.0.1:5555", "com.silkroad.mb"), "127.0.0.1_5555");
  assert.equal(backupDirName("127.0.0.1:5555", "com.hive.silkroad"), "127.0.0.1_5555_com.hive.silkroad");
  assert.equal(backupDirName("emulator-5554", "com.hive.silkroad"), "emulator-5554_com.hive.silkroad");
});

// Pacote da Europa no MuMu (Android 12), saida real do `pm path` em 2026-11-27.
test("libDirFromPmPath acha a pasta do APK da Europa", () => {
  assert.equal(libDirFromPmPath("package:/data/app/~~Can2kNvel35DliA_PxVieA==/com.hive.silkroad-Jaf5YN5qqQufWK5IwqqBNA==/base.apk\n"),
    "/data/app/~~Can2kNvel35DliA_PxVieA==/com.hive.silkroad-Jaf5YN5qqQufWK5IwqqBNA==/lib/arm64");
});

// Saidas reais do MuMu em 2026-11-27: Europa na frente e o launcher na frente.
const FOCUS_EU = "  mCurrentFocus=Window{412aee7 u0 com.hive.silkroad/com.gihot.unityplugin.GihotGameActivity}";
const FOCUS_HOME = "  mCurrentFocus=Window{708c728 u0 app.lawnchair/app.lawnchair.LawnchairLauncher}";

test("pacote da janela em foco", () => {
  assert.equal(focusedPackage(FOCUS_EU), "com.hive.silkroad");
  assert.equal(focusedPackage(FOCUS_HOME), "app.lawnchair");
  assert.equal(focusedPackage(""), undefined);
  assert.equal(focusedPackage("mCurrentFocus=null"), undefined);
});

test("outra versao do jogo aberta: na frente, em segundo plano ou fechada", () => {
  assert.equal(otherGame("global"), "eu");
  assert.equal(otherGame("eu"), "global");
  // Configurado Global, Europa na frente.
  assert.deepEqual(otherGameOpen("global", focusedPackage(FOCUS_EU), true), { version: "eu", foreground: true });
  // Europa minimizada (launcher na frente, processo vivo).
  assert.deepEqual(otherGameOpen("global", focusedPackage(FOCUS_HOME), true), { version: "eu", foreground: false });
  // Europa fechada.
  assert.equal(otherGameOpen("global", focusedPackage(FOCUS_HOME), false), undefined);
  // Configurado Europa e ela mesma na frente: nao e "a outra".
  assert.equal(otherGameOpen("eu", focusedPackage(FOCUS_EU), false), undefined);
  // Configurado Europa, Global na frente.
  assert.deepEqual(otherGameOpen("eu", "com.silkroad.mb", true), { version: "global", foreground: true });
  const txt = otherGameText("global", { version: "eu", foreground: true });
  assert.match(txt, /Europa \(com\.hive\.silkroad\) esta aberta na frente/);
  assert.match(txt, /so controla a Global/);
  assert.match(otherGameText("eu", { version: "global", foreground: false }), /segundo plano/);
});

test("Testar conexao lista os dois APKs e so o selecionado pode falhar", () => {
  const both = gameChecks("eu", { global: true, eu: true });
  assert.deepEqual(both.map((c) => c.name), ["jogo Global", "jogo Europa"]);
  assert.deepEqual(both.map((c) => c.ok), [true, true]);
  assert.equal(both[1].detail, "com.hive.silkroad instalado (selecionado: o bot usa este)");
  assert.equal(both[0].detail, "com.silkroad.mb instalado (nao selecionado)");
  // Selecionado sem APK: falha. O outro ausente nao e problema.
  const miss = gameChecks("eu", { global: true, eu: false });
  assert.deepEqual(miss.map((c) => c.ok), [true, false]);
  assert.equal(miss[1].detail, "com.hive.silkroad nao instalado (selecionado: o bot usa este)");
  assert.deepEqual(gameChecks("global", { global: true, eu: false }).map((c) => c.ok), [true, true]);
});

// Conta e chars da Europa nao sao os do Global: arquivos e chaves separados,
// com o Global nos nomes antigos (o que ja estava salvo continua valendo).
test("gameFileName separa os arquivos da Europa e mantem os do Global", () => {
  assert.equal(gameFileName("login-profile.json", "global"), "login-profile.json");
  assert.equal(gameFileName("login-profile.json", "eu"), "login-profile-eu.json");
  assert.equal(gameFileName("login-cred.bin", "eu"), "login-cred-eu.bin");
  assert.equal(gameFileName("semext", "eu"), "semext-eu");
});

test("gameStorageKey prefixa as configs da Europa e deixa as do app", () => {
  assert.equal(gameStorageKey("trainConfig", "global"), "trainConfig");
  assert.equal(gameStorageKey("trainConfig", "eu"), "eu:trainConfig");
  assert.equal(gameStorageKey("mapZoom", "eu"), "mapZoom");
  assert.equal(gameStorageKey("activeGame", "eu"), "activeGame");
});

// Cada instancia do emulador e uma conta: a 0 fica nos nomes de antes (o que ja
// estava salvo continua dela), as outras ganham arquivos e chaves proprios.
test("gameFileName separa os arquivos por instancia e mantem os da 0", () => {
  assert.equal(gameFileName("login-profile.json", "global", 0), "login-profile.json");
  assert.equal(gameFileName("login-profile.json", "global", 2), "login-profile-i2.json");
  assert.equal(gameFileName("login-cred.bin", "eu", 1), "login-cred-eu-i1.bin");
  assert.equal(gameFileName("semext", "global", 3), "semext-i3");
});

test("gameStorageKey prefixa as configs por instancia e deixa as do app", () => {
  assert.equal(gameStorageKey("trainConfig", "global", 0), "trainConfig");
  assert.equal(gameStorageKey("trainConfig", "global", 1), "i1:trainConfig");
  assert.equal(gameStorageKey("trainConfig", "eu", 2), "i2:eu:trainConfig");
  assert.equal(gameStorageKey("mapZoom", "eu", 2), "mapZoom");
  assert.equal(gameStorageKey("activeInstance", "global", 1), "activeInstance");
});

// Quem ja usava outra instancia (a Instancia da aba Ferramentas) gravava nos nomes
// sem sufixo: essa instancia continua dona deles, e a 0 passa a ter os seus.
test("a instancia dona dos nomes antigos fica sem sufixo e sem prefixo", () => {
  assert.equal(gameFileName("login-cred.bin", "global", 1, 1), "login-cred.bin");
  assert.equal(gameFileName("login-cred.bin", "eu", 1, 1), "login-cred-eu.bin");
  assert.equal(gameFileName("login-cred.bin", "global", 0, 1), "login-cred-i0.bin");
  assert.equal(gameStorageKey("trainConfig", "global", 1, 1), "trainConfig");
  assert.equal(gameStorageKey("trainConfig", "eu", 0, 1), "i0:eu:trainConfig");
  assert.equal(gameStorageKey("legacyInstance", "global", 0, 1), "legacyInstance");
});

test("parseLegacyInstance aceita so indice valido", () => {
  assert.equal(parseLegacyInstance({ instance: 2 }), 2);
  assert.equal(parseLegacyInstance({ instance: 0 }), 0);
  assert.equal(parseLegacyInstance({ instance: -1 }), undefined);
  assert.equal(parseLegacyInstance({ instance: 1.5 }), undefined);
  assert.equal(parseLegacyInstance({ instance: "1" }), undefined);
  assert.equal(parseLegacyInstance(null), undefined);
});
