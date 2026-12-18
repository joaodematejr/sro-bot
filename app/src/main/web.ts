// Painel web no main: guarda a configuracao (JSON) e o token (criptografado pelo
// Windows, como o do Telegram) e sobe ou derruba o servidor HTTP. A logica das
// rotas e da seguranca fica em controller/webpanel.ts.

import { safeStorage } from "electron";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { type AccountView, type BotAction, createWebHandler, lanAddresses, newToken, normalizeWebConfig, panelUrl, type WebConfig } from "../controller/webpanel";

export interface WebState {
  config: WebConfig;
  running: boolean;
  urls: string[]; // com o token: so aparecem na tela do app
  erro?: string;
}

interface WebDepsMain {
  accounts: () => AccountView[];
  command: (instance: number, action: BotAction) => Promise<{ ok: boolean; erro?: string }>;
}

let dir = "";
let deps: WebDepsMain | null = null;
let server: http.Server | null = null;
let lastError = "";
let token = "";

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
  if (!cfg.enabled || !deps) return;
  if (!loadToken()) saveNewToken();
  const d = deps;
  const s = http.createServer(createWebHandler({ token: () => token, accounts: d.accounts, command: d.command }));
  s.requestTimeout = 10_000;
  s.headersTimeout = 10_000;
  await new Promise<void>((resolve) => {
    s.once("error", (e: NodeJS.ErrnoException) => {
      lastError = e.code === "EADDRINUSE" ? `a porta ${cfg.port} ja esta em uso; escolha outra` : String(e.message ?? e);
      resolve();
    });
    s.listen(cfg.port, cfg.lan ? "0.0.0.0" : "127.0.0.1", () => {
      server = s;
      resolve();
    });
  });
}

export function webState(): WebState {
  const config = readConfig();
  const running = !!server;
  const t = loadToken();
  const hosts = running && t ? ["localhost", ...(config.lan ? lanAddresses(os.networkInterfaces()) : [])] : [];
  return { config, running, urls: hosts.map((h) => panelUrl(h, config.port, t)), ...(lastError ? { erro: lastError } : {}) };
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
export function renewWebToken(): WebState {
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
