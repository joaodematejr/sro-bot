// Painel web: o celular (ou outro navegador) ve o estado de cada conta e liga ou
// desliga o bot. O laco do bot continua na tela de cada conta (renderer); o main
// so repassa: o status que a tela empurra a cada 1 s e o comando que vem da web.
//
// Seguranca: quem tem o token controla o bot. Todo /api exige o token no cabecalho
// Authorization (nunca na URL, que fica em historico e log). A pagina em si nao
// tem dado nenhum. Erros de token seguidos de um mesmo endereco bloqueiam por um
// tempo. Senha da conta, token do Telegram e comandos de injecao ficam fora.

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { PAGE_CSS, PAGE_HTML, PAGE_JS } from "./webpage";
import type { ScreenResult } from "./webscreen";

export const WEB_DEFAULT_PORT = 27190;
export const STATUS_STALE_MS = 10_000; // tela sem mandar status ha mais que isso: "sem resposta"
export const LOG_LINES = 12; // ultimas linhas do log mandadas pra web
const LINE_MAX = 300;
const BODY_MAX = 1024;

// Quem pode abrir o painel:
// - local: so este PC (escuta em 127.0.0.1);
// - lan: qualquer aparelho da rede da casa (0.0.0.0);
// - tailscale: este PC e aparelhos da sua tailnet, de qualquer lugar. Escuta em
//   0.0.0.0 (o IP do Tailscale pode surgir depois do app abrir), mas so atende
//   conexao que chegou pela interface do Tailscale vinda de outro IP dele.
export type WebAccess = "local" | "lan" | "tailscale";
export const WEB_ACCESS: readonly WebAccess[] = ["local", "lan", "tailscale"];

export interface WebConfig {
  enabled: boolean;
  access: WebAccess;
  port: number;
}

export function normalizeWebConfig(raw: unknown): WebConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const port = Number(r.port);
  // A 0.165.0 gravava so "lan" (true: rede da casa). Arquivo sem "access" e desse
  // formato: o dono ja escolheu, entao o valor dele vale.
  const access = WEB_ACCESS.find((a) => a === r.access) ?? (r.lan === true ? "lan" : "local");
  return {
    enabled: r.enabled === true,
    access,
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : WEB_DEFAULT_PORT,
  };
}

export function bindHost(access: WebAccess): string {
  return access === "local" ? "127.0.0.1" : "0.0.0.0";
}

// Endereco IPv4, tirando o prefixo de IPv4 mapeado em IPv6 (::ffff:1.2.3.4).
function v4(addr: string | undefined): number[] | null {
  const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(addr ?? "");
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
}

export function isLoopback(addr: string | undefined): boolean {
  if (addr === "::1") return true;
  const o = v4(addr);
  return !!o && o[0] === 127;
}

// O Tailscale da a cada aparelho um IP em 100.64.0.0/10 (100.64.x.x a 100.127.x.x).
export function isTailscaleIp(addr: string | undefined): boolean {
  const o = v4(addr);
  return !!o && o[0] === 100 && o[1] >= 64 && o[1] <= 127;
}

export function accessAllowed(access: WebAccess, local: string | undefined, remote: string | undefined): boolean {
  if (access === "lan") return true;
  if (isLoopback(remote)) return true;
  if (access === "tailscale") return isTailscaleIp(local) && isTailscaleIp(remote);
  return false;
}

export type TailscaleState = "running" | "stopped" | "needs-login" | "unknown";

export interface TailscaleInfo {
  state: TailscaleState;
  dnsName: string; // nome MagicDNS do PC, sem o ponto final ("" se nao tem)
  ips: string[]; // IPv4 do PC na tailnet
}

// Saida de "tailscale status --json" (so os campos que importam).
export function parseTailscaleStatus(raw: unknown): TailscaleInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const self = (r.Self && typeof r.Self === "object" ? r.Self : {}) as Record<string, unknown>;
  const st = r.BackendState;
  const state: TailscaleState = st === "Running" ? "running" : st === "Stopped" ? "stopped" : st === "NeedsLogin" || st === "NeedsMachineAuth" ? "needs-login" : "unknown";
  const dns = typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "") : "";
  const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter((ip): ip is string => typeof ip === "string" && isTailscaleIp(ip)) : [];
  return { state, dnsName: /^[a-z0-9.-]+$/i.test(dns) ? dns.toLowerCase() : "", ips };
}

export type CharState = "online" | "combate" | "morto" | "fora";

// O que a tela de cada conta manda. Vem de outro processo: o main confere tudo.
export interface WebStatus {
  name: string;
  level: number | null;
  expPct: number | null;
  hp: number | null;
  maxHp: number | null;
  mp: number | null;
  maxMp: number | null;
  state: CharState;
  gameOpen: boolean;
  botRunning: boolean;
  expPerHour: number | null;
  sessionMs: number | null;
  notice: string;
  log: string[];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

export function sanitizeStatus(raw: unknown): WebStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const state = (["online", "combate", "morto", "fora"] as const).find((s) => s === r.state) ?? "fora";
  const log = Array.isArray(r.log) ? r.log.filter((l): l is string => typeof l === "string").slice(0, LOG_LINES).map((l) => l.slice(0, LINE_MAX)) : [];
  const pct = num(r.expPct);
  return {
    name: str(r.name, 40),
    level: num(r.level),
    expPct: pct === null ? null : Math.max(0, Math.min(100, pct)),
    hp: num(r.hp),
    maxHp: num(r.maxHp),
    mp: num(r.mp),
    maxMp: num(r.maxMp),
    state,
    gameOpen: r.gameOpen === true,
    botRunning: r.botRunning === true,
    expPerHour: num(r.expPerHour),
    sessionMs: num(r.sessionMs),
    notice: str(r.notice, LINE_MAX),
    log,
  };
}

export type BotAction = "start" | "stop";

export function parseCommand(raw: unknown): { instance: number; action: BotAction } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const instance = r.instance;
  if (typeof instance !== "number" || !Number.isInteger(instance) || instance < 0) return null;
  if (r.action !== "start" && r.action !== "stop") return null;
  return { instance, action: r.action };
}

// 32 bytes em base64url: 43 caracteres, sem nada que precise escapar na URL.
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function tokenOk(given: string | undefined, expected: string): boolean {
  if (!given || expected.length < 20) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function bearer(header: string | undefined): string | undefined {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m?.[1];
}

// Erros de token por endereco: MAX_FAILS dentro da janela bloqueia ate a janela
// passar. Acerto nao zera (quem errou 9 e acertou nao ganha mais 10).
export const MAX_FAILS = 10;
export const FAIL_WINDOW_MS = 5 * 60 * 1000;

export class FailLimiter {
  private fails = new Map<string, number[]>();
  constructor(private now: () => number = Date.now) {}

  private recent(addr: string): number[] {
    const cut = this.now() - FAIL_WINDOW_MS;
    const list = (this.fails.get(addr) ?? []).filter((t) => t > cut);
    if (list.length) this.fails.set(addr, list);
    else this.fails.delete(addr);
    return list;
  }

  blocked(addr: string): boolean {
    return this.recent(addr).length >= MAX_FAILS;
  }

  fail(addr: string): void {
    const list = this.recent(addr);
    list.push(this.now());
    this.fails.set(addr, list);
  }
}

export interface AccountView {
  instance: number;
  at: number; // quando a tela mandou o ultimo status (0 = nunca)
  status: WebStatus | null;
}

export interface WebDeps {
  token: () => string;
  access: () => WebAccess;
  // Endereco local (por onde a conexao chegou) e remoto; nos testes, falsos.
  addresses?: (req: IncomingMessage) => { local?: string; remote?: string };
  accounts: () => AccountView[];
  command: (instance: number, action: BotAction) => Promise<{ ok: boolean; erro?: string }>;
  screen?: (instance: number) => Promise<ScreenResult>; // "Ver tela" (controller/webscreen.ts)
  now?: () => number;
}

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function reply(res: ServerResponse, code: number, type: string, body: string): void {
  res.writeHead(code, { ...SECURITY_HEADERS, "Content-Type": type });
  res.end(body);
}

const json = (res: ServerResponse, code: number, data: unknown) => reply(res, code, "application/json; charset=utf-8", JSON.stringify(data));

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let done = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > BODY_MAX) {
        // Descarta o resto sem guardar; destruir o socket aqui engolia o 413.
        if (!done) resolve(null);
        done = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!done) resolve(Buffer.concat(chunks).toString("utf8"));
      done = true;
    });
    req.on("error", () => {
      if (!done) resolve(null);
      done = true;
    });
  });
}

export function createWebHandler(deps: WebDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const now = deps.now ?? Date.now;
  const limiter = new FailLimiter(now);
  return (req, res) => {
    void (async () => {
      const [url, qs = ""] = (req.url ?? "/").split("?");
      const method = req.method ?? "GET";
      const ad = deps.addresses ? deps.addresses(req) : { local: req.socket.localAddress, remote: req.socket.remoteAddress };
      const access = deps.access();
      if (!accessAllowed(access, ad.local, ad.remote)) {
        res.setHeader("Connection", "close");
        return reply(res, 403, "text/plain; charset=utf-8", access === "tailscale" ? "Painel aberto so pelo Tailscale." : "Painel aberto so neste PC.");
      }

      if (method === "GET" && (url === "/" || url === "/index.html")) return reply(res, 200, "text/html; charset=utf-8", PAGE_HTML);
      if (method === "GET" && url === "/app.js") return reply(res, 200, "text/javascript; charset=utf-8", PAGE_JS);
      if (method === "GET" && url === "/app.css") return reply(res, 200, "text/css; charset=utf-8", PAGE_CSS);
      if (!url.startsWith("/api/")) return json(res, 404, { ok: false, erro: "nao existe" });

      const addr = ad.remote ?? "?";
      if (limiter.blocked(addr)) return json(res, 429, { ok: false, erro: "muitas tentativas com token errado; espere alguns minutos" });
      if (!tokenOk(bearer(req.headers.authorization), deps.token())) {
        limiter.fail(addr);
        return json(res, 401, { ok: false, erro: "token invalido" });
      }

      if (url === "/api/status") {
        if (method !== "GET") return json(res, 405, { ok: false, erro: "metodo" });
        const t = now();
        const accounts = deps
          .accounts()
          .sort((a, b) => a.instance - b.instance)
          .map((a) => ({ instance: a.instance, responding: a.at > 0 && t - a.at <= STATUS_STALE_MS, ageMs: a.at > 0 ? t - a.at : null, status: a.status }));
        return json(res, 200, { ok: true, accounts });
      }

      if (url === "/api/screen") {
        if (method !== "GET") return json(res, 405, { ok: false, erro: "metodo" });
        // So digitos: sem o parametro, Number(null) viraria a instancia 0.
        const raw = new URLSearchParams(qs).get("instance") ?? "";
        const n = /^\d{1,4}$/.test(raw) ? Number(raw) : -1;
        if (n < 0) return json(res, 400, { ok: false, erro: "instancia invalida" });
        if (!deps.screen) return json(res, 404, { ok: false, erro: "ver tela indisponivel" });
        if (!deps.accounts().some((a) => a.instance === n)) return json(res, 404, { ok: false, erro: "conta nao aberta no app" });
        const r = await deps.screen(n).catch((e: unknown): ScreenResult => ({ ok: false, erro: String(e) }));
        if (!r.ok) return json(res, 503, r);
        res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "image/jpeg", "X-Frame-Age": String(Math.max(0, now() - r.at)) });
        return res.end(r.jpeg);
      }

      if (url === "/api/bot") {
        if (method !== "POST") return json(res, 405, { ok: false, erro: "metodo" });
        if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return json(res, 415, { ok: false, erro: "mande JSON" });
        const body = await readBody(req);
        if (body === null) {
          res.setHeader("Connection", "close");
          return json(res, 413, { ok: false, erro: "pedido grande demais" });
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          return json(res, 400, { ok: false, erro: "JSON invalido" });
        }
        const cmd = parseCommand(parsed);
        if (!cmd) return json(res, 400, { ok: false, erro: "comando invalido" });
        if (!deps.accounts().some((a) => a.instance === cmd.instance)) return json(res, 404, { ok: false, erro: "conta nao aberta no app" });
        const r = await deps.command(cmd.instance, cmd.action).catch((e: unknown) => ({ ok: false, erro: String(e) }));
        return json(res, r.ok ? 200 : 409, r);
      }

      return json(res, 404, { ok: false, erro: "nao existe" });
    })().catch(() => {
      if (!res.headersSent) json(res, 500, { ok: false, erro: "erro interno" });
      else res.end();
    });
  };
}

// Enderecos pra abrir no celular: IPv4 de rede que nao sao do proprio PC.
type Ifaces = Record<string, Array<{ family: string | number; address: string; internal: boolean }> | undefined>;

export function tailscaleAddresses(ifaces: Ifaces): string[] {
  return lanAddresses(ifaces).filter(isTailscaleIp);
}

export function lanAddresses(ifaces: Record<string, Array<{ family: string | number; address: string; internal: boolean }> | undefined>): string[] {
  const out: string[] = [];
  for (const list of Object.values(ifaces)) {
    for (const i of list ?? []) {
      const v4 = i.family === "IPv4" || i.family === 4;
      if (v4 && !i.internal && !i.address.startsWith("169.254.")) out.push(i.address);
    }
  }
  return [...new Set(out)];
}

export function panelUrl(host: string, port: number, token: string): string {
  // O token vai no fragmento (#): o navegador nao manda ele pro servidor nem grava em log.
  return `http://${host}:${port}/#t=${token}`;
}
