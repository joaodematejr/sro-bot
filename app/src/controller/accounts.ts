// Estado por conta no processo main. Cada conta (instancia do emulador) fala
// com o proprio engine por uma porta do host, entao a porta identifica a conta
// nos runners (Treino, Torre, Continental...): parar ou pausar uma conta nao
// pode mexer na outra, que segue rodando na mesma janela.

// Pedido de parada por conta: stopX(port) marca so aquela porta; o runX(port)
// limpa a dele ao comecar e confere a dele no laco.
export class StopFlags {
  private ports = new Set<number>();

  request(port: number): void {
    this.ports.add(port);
  }

  clear(port: number): void {
    this.ports.delete(port);
  }

  has(port: number): boolean {
    return this.ports.has(port);
  }
}

// Estado de modulo por conta, criado no primeiro uso com o valor inicial.
export class PerAccount<T> {
  private items = new Map<number, T>();

  constructor(private init: () => T) {}

  get(port: number): T {
    let v = this.items.get(port);
    if (v === undefined) {
      v = this.init();
      this.items.set(port, v);
    }
    return v;
  }

  set(port: number, v: T): void {
    this.items.set(port, v);
  }
}
