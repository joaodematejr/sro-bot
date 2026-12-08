// Painel de sessoes: uma linha por instancia do LDPlayer, cada uma com serial
// do adb e porta do engine proprios. Logica pura; o main (main/sessions.ts) faz
// o ldconsole, o adb e as consultas ao engine.

// Porta do host que o painel principal usa (abas Status, Mapa, Atividades...).
export const MAIN_HOST_PORT = 27105;
// As outras instancias ficam a partir daqui: 27110 + indice. Nunca cai na 27105.
export const SESSION_PORT_BASE = 27110;

// Linha do `ldconsole list2`: indice,nome,top,bind,android ligado,pid,pid vbox,...
export interface LdInstance {
  index: number;
  name: string;
  started: boolean;
  pid: number | null;
  hwnd: number | null; // janela de cima do emulador (coluna top); null com ele fechado
}

export function parseLdList2(stdout: string): LdInstance[] {
  const out: LdInstance[] = [];
  const seen = new Set<number>();
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.split(",");
    if (cols.length < 5 || !/^\d+$/.test(cols[0].trim())) continue;
    const index = parseInt(cols[0].trim(), 10);
    if (seen.has(index)) continue;
    seen.add(index);
    const pid = (cols[5] ?? "").trim();
    const top = (cols[2] ?? "").trim();
    out.push({
      index,
      name: cols[1].trim() || `LDPlayer-${index}`,
      started: cols[4].trim() === "1",
      pid: /^\d+$/.test(pid) && pid !== "0" ? parseInt(pid, 10) : null,
      hwnd: /^\d+$/.test(top) && top !== "0" ? parseInt(top, 10) : null,
    });
  }
  return out.sort((a, b) => a.index - b.index);
}

// Script do PowerShell que oculta (SW_HIDE) ou mostra a janela do emulador. Ao
// mostrar: SW_SHOW, restaura se estava minimizada e traz pra frente. Ocultar so
// some com a janela (sai da barra de tarefas); o emulador e o bot seguem rodando.
export function emuWindowScript(hwnd: number, show: boolean): string {
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error(`hwnd invalido: ${hwnd}`);
  const sig =
    '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); ' +
    '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); ' +
    '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);';
  const h = `([IntPtr]${hwnd})`;
  const act = show
    ? `[void][E.W]::ShowWindow(${h}, 5); if ([E.W]::IsIconic(${h})) { [void][E.W]::ShowWindow(${h}, 9) }; [void][E.W]::SetForegroundWindow(${h})`
    : `[void][E.W]::ShowWindow(${h}, 0)`;
  return `Add-Type -Name W -Namespace E -MemberDefinition '${sig}'; ${act}`;
}

// A instancia do painel principal fala pela porta de sempre: iniciar a linha dela
// e o mesmo engine que as abas leem. As outras ganham porta propria.
export function sessionPort(index: number, mainInstance: number): number {
  return index === mainInstance ? MAIN_HOST_PORT : SESSION_PORT_BASE + index;
}

// Endereco padrao do adb de uma instancia do LDPlayer (5555, 5557, ...).
export function ldSerial(index: number): string {
  return `127.0.0.1:${5555 + 2 * Math.max(0, Math.floor(index))}`;
}

export type SessionStatus =
  | "stopped" // emulador fechado
  | "no-engine" // emulador aberto, engine sem resposta na porta
  | "login" // engine responde, char fora de mundo
  | "world" // char em mundo
  | "combat"
  | "dead";

// Resposta do CONN do engine, so o que a linha mostra.
export interface SessionPlayer {
  ok: boolean;
  name?: string;
  level?: number;
  hp?: number;
  maxHp?: number;
  dead?: boolean;
  inCombat?: boolean;
}

// Falha de transporte do queryPlayer (main/engine.ts): o engine nao respondeu.
// Fora de mundo o proprio engine tambem manda "erro" ("jogador nulo..."), e isso
// e resposta, nao falha.
export function isTransportError(erro: string): boolean {
  return erro === "timeout" || erro === "json invalido" || erro.startsWith("Error") || erro.startsWith("conexao fechada");
}

export function playerFromEngine(raw: unknown): SessionPlayer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  if (r.ok !== true && typeof r.erro === "string" && isTransportError(r.erro)) return null;
  return {
    ok: r.ok === true,
    name: typeof r.name === "string" && r.name ? r.name : undefined,
    level: num(r.level),
    hp: num(r.hp),
    maxHp: num(r.maxHp),
    dead: r.dead === true,
    inCombat: r.inCombat === true,
  };
}

export function sessionStatus(started: boolean, player: SessionPlayer | null): SessionStatus {
  if (!started) return "stopped";
  if (!player) return "no-engine";
  if (!player.ok) return "login";
  if (player.dead) return "dead";
  if (player.inCombat) return "combat";
  return "world";
}

export const SESSION_STATUS_TEXT: Record<SessionStatus, string> = {
  stopped: "parado",
  "no-engine": "sem engine",
  login: "fora de mundo",
  world: "em mundo",
  combat: "em combate",
  dead: "morto",
};

export interface SessionRow {
  index: number;
  name: string;
  serial: string;
  port: number;
  main: boolean; // instancia do painel principal
  status: SessionStatus;
  statusText: string;
  player: SessionPlayer | null;
}

export function hpPct(p: SessionPlayer | null): number | undefined {
  if (!p || p.hp === undefined || !p.maxHp) return undefined;
  return Math.max(0, Math.min(100, Math.round((p.hp / p.maxHp) * 100)));
}

// Trocar a conta que aparece na janela. Cada conta tem a propria tela e o
// proprio bot, entao trocar nao para nada: so recusa indice invalido, a conta que
// ja esta na tela e o MuMu (a lista de instancias e do LDPlayer).
export interface PanelSwitchState {
  current: number; // conta da tela que pediu
  target: number;
  ldplayer: boolean; // emulador da configuracao e o LDPlayer
}

export function panelSwitchCheck(s: PanelSwitchState): string | null {
  if (!Number.isInteger(s.target) || s.target < 0 || s.target > 99) return "instancia invalida";
  if (s.target === s.current) return "essa conta ja esta na tela";
  if (!s.ldplayer) return "a lista de instancias precisa do LDPlayer";
  return null;
}

// Ordem dos cards da barra lateral: em ordem de indice, com "panel" no lugar da
// instancia do painel. O card do painel guarda o estado ao vivo do bot (os ids
// que o render usa), entao sempre entra: sem linha marcada (instancia da
// configuracao fora do list2, ou lista vazia) ele vai pro topo.
export function sidebarSlots(rows: SessionRow[]): (SessionRow | "panel")[] {
  const slots: (SessionRow | "panel")[] = rows.map((r) => (r.main ? "panel" : r));
  if (!slots.includes("panel")) slots.unshift("panel");
  return slots;
}
