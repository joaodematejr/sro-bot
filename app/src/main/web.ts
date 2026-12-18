// Painel web no main: guarda a configuracao (JSON) e o token (criptografado pelo
// Windows, como o do Telegram) e sobe ou derruba o servidor HTTP. A logica das
// rotas e da seguranca fica em controller/webpanel.ts.

import { safeStorage } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type { ScreenResult } from "../controller/webscreen";
import {
  type AccountView,
  bindHost,
  type BotAction,
  createWebHandler,
  isTailscaleIp,
  lanAddresses,
  newToken,
  normalizeWebConfig,
  panelUrl,
  parseTailscaleStatus,
  tailscaleAddresses,
  type TailscaleInfo,
  type WebConfig,
} from "../controller/webpanel";

export interface WebState {
  config: WebConfig;
  running: boolean;
  urls: string[]; // com o token: so aparecem na tela do app
  // So no modo Tailscale. installed false: nem o programa nem a interface achados.
  tailscale?: TailscaleInfo & { installed: boolean };
  erro?: string;
}

interface WebDepsMain {
  accounts: () => AccountView[];
  command: (instance: number, action: BotAction) => Promise<{ ok: boolean; erro?: string }>;
  screen: (instance: number) => Promise<ScreenResult>;
}

let dir = "";
let deps: WebDepsMain | null = null;
let server: http.Server | null = null;
let lastError = "";
let token = "";
let current: WebConfig = normalizeWebConfig(undefined);

const configFile = () => path.join(dir, "web-panel.json");
const tokenFile = () => path.join(dir, "web-token.bin");

export function setWebDir(d: string): void {
  dir = d;
}

function readConfig(): WebConfig {
  try {
    return normalizeWebConfig(JSON.parse(fs.readFileSync(configFile(), "utf-8")));
  } catch {
    return normalizeWebConfig(undefined);
  }
}

function loadToken(): string {
  if (token) return token;
  try {
    token = safeStorage.decryptString(fs.readFileSync(tokenFile()));
  } catch {
    token = "";
  }
  return token;
}

function saveNewToken(): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("o Windows nao liberou a criptografia pra guardar o token");
  const t = newToken();
  fs.writeFileSync(tokenFile(), safeStorage.encryptString(t));
  token = t;
  return t;
}

function close(): Promise<void> {
  const s = server;
  server = null;
  if (!s) return Promise.resolve();
  return new Promise((resolve) => {
    s.close(() => resolve());
    s.closeAllConnections();
  });
}

async function open(cfg: WebConfig): Promise<void> {
  await close();
  lastError = "";
  current = cfg;
  if (!cfg.enabled || !deps) return;
  if (!loadToken()) saveNewToken();
  const d = deps;
  const s = http.createServer(createWebHandler({ token: () => token, access: () => current.access, accounts: d.accounts, command: d.command, screen: d.screen }));
  s.requestTimeout = 10_000;
  s.headersTimeout = 10_000;
  await new Promise<void>((resolve) => {
    s.once("error", (e: NodeJS.ErrnoException) => {
      lastError = e.code === "EADDRINUSE" ? `a porta ${cfg.port} ja esta em uso; escolha outra` : String(e.message ?? e);
      resolve();
    });
    s.listen(cfg.port, bindHost(cfg.access), () => {
      server = s;
      resolve();
    });
  });
}

// Onde o Windows instala o Tailscale; fora dele, o do PATH.
const TAILSCALE_CLI = [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe"), "tailscale"];

function runTailscale(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ["status", "--json"], { timeout: 4000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      // Parado ou sem login, o status sai com erro mas ainda imprime o JSON.
      resolve(stdout && stdout.trim().startsWith("{") ? stdout : err ? null : stdout);
    });
  });
}

// So le: nunca liga, desliga nem loga o Tailscale.
export async function tailscaleInfo(): Promise<TailscaleInfo & { installed: boolean }> {
  const ifaceIps = tailscaleAddresses(os.networkInterfaces());
  for (const bin of TAILSCALE_CLI) {
    if (path.isAbsolute(bin) && !fs.existsSync(bin)) continue;
    const out = await runTailscale(bin);
    if (out === null) continue;
    try {
      const st = parseTailscaleStatus(JSON.parse(out));
      if (st) return { ...st, ips: st.ips.length ? st.ips : ifaceIps, installed: true };
    } catch {
      /* saida que nao e JSON: tenta o proximo */
    }
  }
  // Sem o programa, mas com a interface de pe (instalacao fora do padrao).
  return { state: ifaceIps.length ? "running" : "unknown", dnsName: "", ips: ifaceIps, installed: ifaceIps.length > 0 };
}

export async function webState(): Promise<WebState> {
  const config = readConfig();
  const running = !!server;
  const t = loadToken();
  const ts = config.access === "tailscale" ? await tailscaleInfo() : undefined;
  let hosts: string[] = [];
  if (running && t) {
    if (config.access === "lan") hosts = ["localhost", ...lanAddresses(os.networkInterfaces()).filter((ip) => !isTailscaleIp(ip))];
    else if (config.access === "tailscale") hosts = ["localhost", ...(ts?.dnsName ? [ts.dnsName] : []), ...(ts?.ips ?? [])];
    else hosts = ["localhost"];
  }
  return { config, running, urls: hosts.map((h) => panelUrl(h, config.port, t)), ...(ts ? { tailscale: ts } : {}), ...(lastError ? { erro: lastError } : {}) };
}

export async function startWeb(d: WebDepsMain): Promise<void> {
  deps = d;
  try {
    await open(readConfig());
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
  }
}

export async function setWeb(raw: unknown): Promise<WebState> {
  const cfg = normalizeWebConfig(raw);
  try {
    fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2));
    await open(cfg);
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
  }
  return webState();
}

// Token novo: todo aparelho que ja tinha o link perde o acesso na hora.
export function renewWebToken(): Promise<WebState> {
  try {
    saveNewToken();
    lastError = "";
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
  }
  return webState();
}

export function stopWeb(): Promise<void> {
  return close();
}
