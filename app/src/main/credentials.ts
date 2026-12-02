// ID e senha da conta (login da Gamo), digitados pela pessoa no app. Ficam num
// arquivo so, criptografado pelo Windows (safeStorage, como a chave da IA). A
// senha nunca volta pro renderer, nunca vai pro log nem pra IA; so o main le pra
// preencher a tela de login do SDK.

import fs from "node:fs";
import path from "node:path";

import { safeStorage } from "electron";

// O arquivo e da conta (versao do jogo e instancia do emulador): quem chama
// passa o da conta que esta usando, entao cada conta da janela tem o seu.
export function hasCredentials(file: string): boolean {
  return !!file && fs.existsSync(file);
}

// id vazio apaga.
export function saveCredentials(file: string, id: string, pwd: string): void {
  if (!file) throw new Error("conta sem arquivo de credencial");
  if (!id.trim()) {
    fs.rmSync(file, { force: true });
    return;
  }
  if (!pwd) throw new Error("falta a senha");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("o Windows nao liberou a criptografia pra guardar a senha");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, safeStorage.encryptString(JSON.stringify({ id: id.trim(), pwd })));
}

export function loadCredentials(file: string): { id: string; pwd: string } | undefined {
  try {
    const c = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
    return typeof c.id === "string" && typeof c.pwd === "string" && c.id && c.pwd ? c : undefined;
  } catch {
    return undefined;
  }
}
