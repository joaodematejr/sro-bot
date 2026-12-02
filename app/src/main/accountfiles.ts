// Registro das contas abertas na janela, pela porta do engine de cada uma. O
// main registra a conta quando a tela dela abre; os modulos que so recebem a
// porta (Treino, Qigong, Gratis do dia...) acham aqui o serial do emulador e os
// arquivos daquela conta (credencial, buffs, pedidos de qigong).

export interface AccountRef {
  instance: number;
  serial: () => string; // pode mudar (MuMu informa a porta do adb depois de abrir)
  file: (base: string) => string; // arquivo da conta na pasta de dados
}

const byPort = new Map<number, AccountRef>();

export function registerAccount(port: number, ref: AccountRef): void {
  byPort.set(port, ref);
}

export function accountOf(port: number): AccountRef | undefined {
  return byPort.get(port);
}
