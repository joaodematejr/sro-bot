// Avisos sociais (so leitura): amigo que entra online e mensagem privada nova.
// Nada de responder, aceitar ou mandar: o app so le o que o jogo ja tem na memoria e
// avisa (selo no topo, notificacao do Windows, Telegram pelas linhas do log).
//
//   amigos:   XChatDocument ChatFriendList (List<ChatFriendData>): get_isOnline (bool)
//             e get_friendData get_name (KKSG.Friend2Client). Ver engine/DISCOVERY.md,
//             "Avisos de amigo online e mensagem privada". A lista veio vazia na unica
//             conta lida ao vivo (sem amigos ou so preenchida com a tela de amigos
//             aberta): o caminho dos itens esta SEM PROVA ao vivo.
//   privado:  o canal 3 do chat que o painel ja le (controller/chat, readChatChannel).
//
// O texto dos avisos nao leva o conteudo da mensagem: o log vai pro diagnostico que o
// usuario manda pra fora, e o Telegram e um servico de terceiro.

import type { ChatMessage } from "./chat";
import { read } from "./inventory";
import type { EngineQuery } from "./tower";

export const FRIEND_LIST = "XChatDocument ChatFriendList";
export const FRIENDS_MAX = 300;
export const FRIENDS_CONCURRENCY = 4;
// O mesmo amigo (ou remetente) so avisa de novo depois disso: quem entra e sai da
// lista de amigos em serie nao enche o celular.
export const SOCIAL_REPEAT_MS = 10 * 60 * 1000;
export const PM_CHANNEL = "privado";

export interface FriendsRead {
  ok: boolean;
  total?: number; // tamanho da lista que o jogo informou
  online: string[]; // nomes dos amigos online
  erro?: string;
}

// `bool` do GETP e confiavel (o `int` de um campo bool traz lixo nos bytes de cima:
// isSelfSender falso deu int 1073741824 e bool false). Sem leitura, undefined.
function onlineOf(r: Record<string, unknown>): boolean | undefined {
  return r.ok === true && typeof r.bool === "boolean" ? r.bool : undefined;
}

// Le a lista de amigos: o count e, por amigo, so o isOnline; o nome so dos online.
// Qualquer leitura que falhe no meio invalida a rodada inteira (nunca vira "ficou offline").
export async function readFriends(q: EngineQuery, concurrency = FRIENDS_CONCURRENCY): Promise<FriendsRead> {
  const rc = await read(q, `${FRIEND_LIST} get_Count`);
  const total = rc.ok === true && typeof rc.int === "number" && rc.int >= 0 ? rc.int : undefined;
  if (total === undefined) return { ok: false, online: [], erro: "o engine nao devolveu a lista de amigos (fora do mundo?)" };
  if (total > FRIENDS_MAX) return { ok: false, total, online: [], erro: `lista de amigos com ${total} (acima de ${FRIENDS_MAX})` };
  const online: string[] = [];
  for (let start = 0; start < total; start += concurrency) {
    const idx = Array.from({ length: Math.min(concurrency, total - start) }, (_, k) => start + k);
    const rows = await Promise.all(
      idx.map(async (i) => {
        const on = onlineOf(await read(q, `${FRIEND_LIST} get_Item:${i} get_isOnline`));
        if (on !== true) return { i, on };
        const nm = await read(q, `${FRIEND_LIST} get_Item:${i} get_friendData get_name`);
        return { i, on, name: nm.ok === true && typeof nm.str === "string" ? nm.str.trim() : "" };
      }),
    );
    for (const r of rows) {
      if (r.on === undefined) return { ok: false, total, online, erro: `leitura do amigo ${r.i + 1} de ${total} falhou` };
      if (r.on) {
        if (!r.name) return { ok: false, total, online, erro: `nome do amigo ${r.i + 1} de ${total} ilegivel` };
        online.push(r.name);
      }
    }
  }
  return { ok: true, total, online };
}

export interface FriendWatch {
  online?: string[]; // quem estava online na ultima leitura boa (undefined = ainda sem base)
  alertedAt: Record<string, number>;
}

export const newFriendWatch = (): FriendWatch => ({ alertedAt: {} });

// Uma rodada: devolve quem acabou de ficar online (a primeira leitura so grava a base e
// nao avisa de ninguem). Leitura ruim, ou lista que veio vazia depois de ter amigos
// (jogo reconectando: a lista recarrega), nao mexe na base: senao todo mundo "entraria"
// de uma vez quando a lista voltasse.
export function friendStep(w: FriendWatch, r: FriendsRead, now: number): { watch: FriendWatch; entered: string[] } {
  if (!r.ok) return { watch: w, entered: [] };
  if (w.online !== undefined && r.total === 0 && w.online.length > 0) return { watch: w, entered: [] };
  const names = [...new Set(r.online)];
  if (w.online === undefined) return { watch: { ...w, online: names }, entered: [] };
  const before = new Set(w.online);
  const alertedAt = { ...w.alertedAt };
  const entered: string[] = [];
  for (const n of names) {
    if (before.has(n)) continue;
    const last = alertedAt[n];
    if (last !== undefined && now - last < SOCIAL_REPEAT_MS) continue;
    alertedAt[n] = now;
    entered.push(n);
  }
  return { watch: { online: names, alertedAt }, entered };
}

export const friendLogLine = (name: string): string => `[amigos] ${name} entrou online.`;

export function friendsSummary(r: FriendsRead | undefined, at: number): string {
  if (!r) return "sem leitura";
  const time = new Date(at).toLocaleTimeString("pt-BR");
  if (!r.ok) return `${r.erro ?? "sem leitura"} (${time})`;
  if (r.total === 0) return `0 amigos na lista do jogo (${time}). Se voce tem amigos, a lista pode so ser preenchida com a tela de amigos aberta`;
  return `${r.online.length} online de ${r.total} (${time})`;
}

// ---- Mensagem privada ----

export interface PmWatch {
  lastId?: number; // maior id ja visto no canal privado (undefined = ainda sem base)
  alertedAt: Record<string, number>;
}

export const newPmWatch = (): PmWatch => ({ alertedAt: {} });

export interface PmStep {
  watch: PmWatch;
  // Remetente e quantas mensagens novas dele (so as que nao sao suas).
  fresh: { peer: string; count: number }[];
}

// msgs = o que o readChatChannel devolveu (da mais velha pra mais nova); null = leitura falhou.
// A primeira leitura so grava a base. Ids que recomecam (jogo reaberto) contam tudo como novo:
// a lista do cliente nasce vazia com o jogo.
export function pmStep(w: PmWatch, msgs: ChatMessage[] | null, now: number): PmStep {
  if (msgs === null) return { watch: w, fresh: [] };
  const top = msgs.reduce((m, x) => Math.max(m, x.id), w.lastId ?? 0);
  if (w.lastId === undefined) return { watch: { ...w, lastId: top }, fresh: [] };
  const restarted = msgs.length > 0 && Math.max(...msgs.map((m) => m.id)) < w.lastId;
  const since = restarted ? -1 : w.lastId;
  const alertedAt = { ...w.alertedAt };
  const counts = new Map<string, number>();
  for (const m of msgs) {
    if (m.id <= since || m.self) continue;
    const peer = m.peer || m.from || "?";
    counts.set(peer, (counts.get(peer) ?? 0) + 1);
  }
  const fresh: PmStep["fresh"] = [];
  for (const [peer, count] of counts) {
    const last = alertedAt[peer];
    if (last !== undefined && now - last < SOCIAL_REPEAT_MS) continue;
    alertedAt[peer] = now;
    fresh.push({ peer, count });
  }
  const lastId = restarted ? Math.max(...msgs.map((m) => m.id)) : top;
  return { watch: { lastId, alertedAt }, fresh };
}

export const pmLogLine = (peer: string, count: number): string => `[chat] mensagem privada de ${peer}: ${count} nova(s).`;
