# Descoberta em runtime (passo 1)

O engine, rodando in-process, enumera o IL2CPP por nome e grava um dump das
classes de gameplay com os offsets dos campos. Tudo lido da metadata que o
jogo ja carregou e decifrou na memoria. Nada decifrado em disco.

Feito na tela de titulo (sem login). Achados:

## Assemblies

- `XMainClient.dll`: 9589 classes. E o assembly hot-update (HybridCLR) com a
  logica do jogo. So fica disponivel depois do hot-update, no titulo.
- `Core.dll`: 1624 classes. `Assembly-CSharp.dll`: utilitarios Unity.

## Classes de entidade

- `XMainClient.XRole`: classe base das entidades (tem `_capsule1/2`, `RoleLayer`,
  `Team`, timers). Posicao e vida NAO sao campos diretos aqui: devem vir de uma
  classe-base/atributos ou do `transform` da Unity.
- `XMainClient.XPlayer`: o jogador (deriva de XRole). Campos diretos sao de job
  (sumpter, teleport, channel change), nao atributos.

## Protocolo de rede: namespace `KKSG`

Centenas de mensagens ProtoBuf em `KKSG.*` (ex.: `BMRoleEnter`, `DragonGroupRoleInfo`,
`Buff`, `ChatInfo`). Muitas tem campos de posicao/vida/nivel. E o estado
autoritativo vindo do servidor (posicao X/Y/Z, mapa, linha).

## Mapa do objeto do jogador (observado em mundo)

Cadeia de classes: `XPlayer -> XRole -> XEntity -> XObject -> System.Object`.

Acesso ao jogador local:

- `XMainClient.XEntityMgr`, campo `<Player>k__BackingField` no offset **0xf8**,
  aponta para o `XPlayer` local.

Campos de posicao no `XEntity`:

- `_correctedPosition` offset **0x204** (Vector3, 3 floats)
- `_next_pos` offset **0x138** (Vector3)
- `_movement` 0x168, `_server_movement` 0x174, `_moveComponent` 0xb0,
  `_xobject` 0x180 (GameObject da Unity)

Atributos: em `XObject._attr` offset **0x18**, aponta para
`XMainClient.XPlayerAttributes`. Campos lidos vivos (batendo com a tela):

- `_level` 0x184 (int) = 23
- `<Exp>` 0x1d0 / `<MaxExp>` 0x1d8 (int) = 376420 / 964570 = 39.02% (= tela)
- `_profession` 0x238, `_gender` 0x280 (int)
- `_name` 0x80 (ponteiro de Il2CppString), `appear_pos` 0x188 (float)
- `_name` 0x80 lido como Il2CppString = o nome do char (len em +0x10, chars UTF-16 em +0x14).
- HP/MP: ACHADOS via METODO (scan de memoria falhou porque sao doubles num
  container indexado por enum). A classe `XAttributes` (base de XPlayerAttributes)
  tem `GetAttr(XMainClient.XAttributeDefine) -> double`. O enum XAttributeDefine:
  - 2012 = XAttr_CurrentHP_Total, 2011 = XAttr_MaxHP_Total
  - 2016 = XAttr_CurrentMP_Total, 2015 = XAttr_MaxMP_Total
  - (os `_Basic` 11/12/15/16 sao a base; `_Total` 20xx e o valor final da tela)
  Chamada: `il2cpp_runtime_invoke(GetAttr, attr, {&enumInt})` devolve um System.Double
  BOXED; o valor sao os 8 bytes em ret+0x10 lidos como double. Display: round no
  atual, ceil no maximo. Resultado (testado): engine HP 2638/2638, MP 8555/8556
  = identico a tela. No RESP: hp/maxHp/mp/maxMp.
  Licao: valores de atributo sao DOUBLE, nao int/float, e so acessiveis por
  GetAttr(enum), nao por offset de campo.

Falta so o ponteiro do singleton do `XEntityMgr`. Ele usa o padrao
`XSingleton<T>` (classe generica `Singleton` com estaticos `Value`/`ThreadValue`).

### Como achar o singleton (resolvido)

Resolver o singleton pelo getter: `il2cpp_class_get_method_from_name(XEntityMgr,
"get_singleton", 0)` e `il2cpp_runtime_invoke`. Isso dispara so o cctor do
proprio XEntityMgr (esperado) e devolve a instancia.

NAO varrer todos os campos estaticos da cadeia com `field_static_get_value`:
ler um estatico nao inicializado dispara o cctor daquela classe e pode travar
a thread do engine (foi o que aconteceu antes).

### Leitura viva validada

Caminho confirmado em mundo, posicao variando enquanto o personagem anda:

    XEntityMgr.singleton -> +0xf8 (XPlayer) -> _correctedPosition +0x204 (Vector3)

Exemplo (3 leituras andando): `[2021.71,49.46,2379.71]`,
`[2051.56,49.44,2371.26]`, `[2087.91,49.44,2348.07]`. `_next_pos` (+0x138)
veio zero; usar `_correctedPosition`.

## Agir (chamar metodos): mecanismo ok, movimento precisa da thread principal

Metodos de gameplay enumerados (comando DMET -> sro_methods.txt), com assinatura:

- Movimento: `XNavigationComponent.Navigate(UnityEngine.Vector3)`,
  `XPlayer.PositionTo(UnityEngine.Vector3)`, `XEntity.Move()`,
  `XPlayer.MovePlayer()`.
- Skill: `XSkillComponent.FireSkill(4)`, `OnAttack(1)`, `get_SkillCanCast()`.
- Combate (auto-hunt): mapa PROVADO ao vivo (char nivel 60, Traveler's Hill).
  O toggle real do botao de auto-hunt do client sao DOIS metodos, e so os dois
  juntos ligam do zero:
  - **Ligar:** `XAIComponent.EnableBehaviorTree(true)` religa o cerebro da IA,
    depois `SetAutoEnable(1,1)` no `_ai` (0xd8) engaja e
    `XPlayerAttributes.set_AutoPlayOn(1)` no `_attr` (0x18) sustenta a caca
    continua. So os tres juntos ligam do zero: `SetAutoEnable(1,1)` sozinho so
    engaja uma vez; `set_AutoPlayOn(1)` sozinho nao inicia; e se a BT estiver
    desligada por um stop anterior, sem `EnableBehaviorTree(1)` nao recupera.
  - **Parar:** `set_AutoPlayOn(0)` + `SetAutoEnable(0,0)` + **`EnableBehaviorTree(false)`**.
    O passo decisivo e desligar a behavior tree: so os flags sao sobrepostos, a
    BT continua rodando e **re-engaja ~3 s depois**. Com a BT desligada o char
    para e fica parado (provado 14s+). Candidatos que NAO param (todos re-engajam):
    `SetAutoEnable(0,0)`, `set_AutoPlayOn(0)`, `SendAutoFightMsg(0)`, `ResetAIData`,
    `ClearAllTimer`, `ResetBehaviorTree`.
  - `XAIComponent.SendAutoFightMsg(System.Boolean)` NAO liga/desliga a IA local:
    e um "Send...Msg" que so notifica o servidor. Descartado como toggle.
  - Sinais de estado NAO confiaveis: `get_AutoPlayOn()` oscila a cada leitura
    (nao usar) e nao reflete o estado do botao; `get_IsFighting()` fica grudado
    em true depois do stop. Deteccao de "caçando" fica por delta de MP/posicao.
    No RESP: `autoPlayOn`, `aiFighting` ficam so como informativo bruto.
  - LIMITACAO (nao resolvida): o botao de auto-hunt do client reflete estado
    SERVER-SIDE (via a RPC `RpcC2G_ReqPlayerAutoPlay` e o handler
    `XMainClient.XAutoPlayDocument.OnAutoFight(bool)`), nao os flags locais. Parar
    pela BT para o char mas o botao continua aceso. Apagar o botao exigiria
    chamar `OnAutoFight(false)` no document, que esse engine guarda atras de
    `XUtliPoolLib.XInterfaceMgr.GetInterface(id)` (id do document desconhecido),
    ou tocar no botao por `adb input tap`. E so visual: o char fica parado.
  - Ferramentas de RE no engine (comando SKIL): `call <metodo> <argc> <a1> <a2>`
    chama metodo no `_ai`; `calls <Classe> <metodo> <argc> <a1> <a2>` chama num
    singleton; `FIND <kw>` lista classes de gameplay cujo nome casa a keyword.
  - `FireSkill` pede 4 objetos (XSkill, XEntity, XSkillCore, XAttackEventArgs),
    caro de montar; fica para um cast manual depois. Na mesma classe:
    `SetTarget(XEntity)`, `get_TargetMonster()`, `HasTargetInRange(float)`.

Invocacao via `il2cpp_runtime_invoke` a partir da thread do engine:

- `PositionTo(Vector3)` roda SEM excecao e SEM crash, mas NAO move o personagem
  (posicao e minimapa inalterados). Movimento e server-authoritative: setar
  posicao local nao dispara o move em rede.
- `Navigate(Vector3)` lanca EXCECAO: opera NavMesh, que na Unity exige a thread
  principal. Chamar da thread do engine quebra.

Conclusao: o mecanismo de chamar metodos funciona (nao trava), mas mover de
verdade precisa rodar na THREAD PRINCIPAL do jogo.

### Tentativa de hook de Update (fila de acoes) e a parede do HybridCLR

Implementado: fila de acoes (tag "MOVE x y z" enfileira) + hook por troca do
`methodPointer` (offset 0 do MethodInfo, via mprotect) de `XEntity.Update(float,bool)`,
para drenar a fila e rodar `Navigate` na thread principal.

Resultado: o hook INSTALA (methodPointer original nao-nulo, sem crash) mas NUNCA
e chamado (log "hook_update CHAMADO" nao aparece). Motivo: `XEntity.Update` e um
metodo INTERPRETADO (HybridCLR, assembly XMainClient) chamado de dentro de outro
codigo interpretado (o loop do XEntityMgr). O interpretador despacha direto, sem
passar pelo `methodPointer` nativo. Trocar o methodPointer so intercepta a
fronteira AOT->interpretado (quando codigo nativo chama o metodo via methodPointer).

### RESOLVIDO: hook de UnityMainThreadDispatcher.Update (MOVER FUNCIONA)

O ponto de hook certo e uma MonoBehaviour AOT cujo Update() (0 params) a Unity
NATIVA chama todo frame via methodPointer. Enumerando MonoBehaviours com
Update()/LateUpdate() (comando "DMB "), achamos no Core.dll:

    Core.dll | UnityMainThreadDispatcher  Update()   <- este
    Core.dll | UIRoot  Update()

Hook: trocar o methodPointer de `UnityMainThreadDispatcher.Update()`
(namespace vazio, Core.dll) pelo nosso. Como e AOT e chamado pela Unity nativa,
o hook DISPARA (ao contrario de XEntity.Update, interpretado).

Resultado (testado): comando `MOVE x y z` enfileira; o hook drena na thread
principal e chama `Navigate(Vector3)` SEM excecao; o personagem ANDA por
pathfinding ate o ponto. Ex.: de (2064,2949) para (2144,3030), chegando em ~14s.

Logs: "hook_update CHAMADO" e "exec Navigate main-thread ... exc=nao".

Feito e TESTADO ao vivo: comando `SKIL` liga/desliga o auto-hunt pela mesma fila
de thread principal. `{"on":1}` -> START (SetAutoEnable(1,1) + AutoPlayOn=1) faz
o char caçar do zero; `{"on":0}` -> STOP para. O corpo tambem aceita, para RE,
`setauto A B` / `autoplay N` / `fightmsg N` / `enterfight` para disparar cada
metodo isolado. Logs: `exec START ...` / `exec STOP ...`.

## Demon Locking Tower: estado lido por metodo (2026-11-05)

Tudo confirmado contra a tela. Prefixos: `D` = `ActivityTeamTowerSingleDlg`,
`B` = `D m_uiBehaviour`, `T` = `D _doc _SingleTowerData` (`XMainClient.TeamTowerData`).

| Dado | Leitura | Como foi confirmado |
|---|---|---|
| Reward multiple do sweep | `GETP T refreshResult` (System.Single; o GETP devolve os 32 bits no `int`) | 0x3F800000 = 1.0 com a tela em "1.0x"; depois de um Free refresh, 0x3FA66666 = 1.3 com a tela em "1.3x" e recompensas 2600/195 (2000 e 150 x 1.3) |
| Label do multiple | `GETP B mRewardAlpha GetText` | anima valores aleatorios por ~3 s (mostrou "1.4x") e fixa no `refreshResult`; o botao fica cinza enquanto anima |
| Refreshes gratis | `GETP B mRewardFreeTime GetText` ("4/5") | 5/5 -> 4/5 no Free refresh; `T refreshcount` sobe 0 -> 1 |
| Frame do resultado do sweep | `GETP B mSweepResult IsVisible` | true com o frame "Sweep / Reward multiple" aberto |
| Claim do sweep | `callsn D OnGetReward 1` | fecha o frame; `_sweep_finished` 1 -> 0, `T sweepfloor` 1 -> 0, `refreshcount` -> 0, `refreshResult` -> 1.0; chat "Receive Gold*195" |
| Sweeps restantes | `GETP B mResetNum GetText` ("Sweep[6acb3b] 0/1") | bate com o "Sweep 0/1" da tela |
| Sweep rodando | `GETP D _in_sweeping` | |
| Sweep terminou | `getv D IsVisible` + `GETP B mSweepResult IsVisible` | o sweep e por tempo; em 2026-12-01 06:00, com o ciclo das 18:00 tendo mandado o `OnStartSweep` e fechado o dialogo, o dialogo estava na tela com o resultado ("1.0x", 5/5 refreshes, "Sweep 0/1") sem ninguem abrir. O Dlg tem `get_SweepFinished`, `OnShowSweepResultFrame` e `LateShowSweepFrame` (`FIND TeamTower`). As 06:14 o Dlg tinha sido descarregado (`_doc` e `m_uiBehaviour` nulos, `_sweep_finished` 0) |
| First Bonus pendente | `getv D HasFirstRewardRedPoint` | bolinha vermelha do botao; vale com o Dlg na tela (escondido fica velho) |
| Andar mais alto passado | `GETP T maxlevel` | 1 com a tela em "Floor 2"; 13 depois de cair no 14 |
| Topo da torre | `GETP D _tower_max_floor` | 300 |
| Na torre / andar | `GETP XScene _scene_type` = 16, `_scene_id` = 102000 + andar | mundo aberto (Jangan) = 76 / 100001; subiu 102002 -> 102014 sozinho |
| Queda | `getv XLevelRewardView IsVisible` + `GETP XLevelRewardView _doc get_IsStageFailed` | tela LOSE "Current floor: 14"; o handler e `LevelRewardStageFailHandler` (`_StageFailHandler`, nao singleton) |

Comportamento observado:
- A vitoria num andar passa sozinha (Continue 5s) e o auto-hunt sobe andar a
  andar (~35 s cada). A derrota NAO sai sozinha: o char fica morto na tela LOSE
  (Return / Challenge again) dentro da cena da torre ate alguem agir.
- Modo sono do jogo (`XSleepModeUI`, "Slide to unlock") liga sozinho com o jogo
  parado e esconde o dialogo da torre. Sai por `calls XSleepModeUI SetVisible 1 0`;
  depois aparece o resumo `XBattleRewardDlg`, fechado por `callsn XBattleRewardDlg _OnClicked2 1`.
  A subida continua normal com o modo sono ligado.
- Logo depois de fechar o resumo o `SetVisible` do dialogo da torre pode nao
  pegar (animacao); repetir resolve.

Engine: `SKIL callp <Classe> [campo...] <metodo> <argc>` chama metodo com args
de referencia nulos num objeto achado por caminho (o handler do LOSE nao e
singleton). Caminho e metodo resolvidos na thread do socket; a chamada vai pra
fila da main thread com o ponteiro.

Engine (2026-11-06): `SKIL callpi <Classe> [campo...] <metodo> <argc> <i1> <i2>`
e o mesmo com args int32 (sempre os dois no fim). Primeiro uso: trocar de char na
selecao. O `SelectDefaultChar(info)` so muda o destaque da tela; quem decide o
char que entra e o `XSelectCharacterDocument._currentSelectedIndex`, mudado por
`callpi XSelectCharView _doc set_SelectCharIndex 1 <info> 0` (info =
`ConvertSlotToInfoIdx:<slot>`). O documento nao tem singleton, por isso o callsi
nao alcanca.

## Continental Exploration (SuperRisk), 2026-11-05

Nome interno **SuperRisk** (`FIND Risk`; "Continental" nao acha nada). Sem horario:
o limite e o dado (10, regenera com o tempo, "Get the following extra turns").

Tabuleiro de 32 casas numa grade 12x6 (so a borda), sentido horario a partir
de Start (0,0) ate END (0,1). O char fica no tabuleiro entre sessoes.

| Dado | Como ler | Observado |
|---|---|---|
| Dados restantes | `GETP XSuperRiskDocument m_leftDiceTime` | 10 -> 6 rolando; -1/0 ate o mapa carregar |
| Maximo | `GETP XSuperRiskDocument m_maxLeftTimes` | 10 (-1 = mapa ainda nao pedido; tambem fica -1 com o jogo recem-aberto e 0 dados, mesmo com o tabuleiro carregado) |
| Mapa carregado | `GETP XSuperRiskDocument CurrentDynamicInfo get_Count` | 32 com o tabuleiro recebido (vale mesmo com o maximo em -1) |
| Mapa | `GETP XSuperRiskDocument m_curMapID` | 3 = Desert |
| Estado | `GETP XSuperRiskDocument GameState` | 2 parado, 6 animacao do dado, 8 andando |
| Valor do dado | `GETP SuperRiskDlg _GameHandler m_DiceAnimValue` | ultimo valor rolado |
| Posicao | `GETP XSuperRiskMapMgr CurrentMap PlayerCoord` (x) e `PlayerCoord+4` (y) | `Coordinate` {x,y} embutido; o `+4` e do GETP (0.55.0) |
| Tamanho | `GETP XSuperRiskMapMgr CurrentMap StaticInfo get_Width` / `get_Height` | 12 x 6 |
| Casa usada | `CurrentDynamicInfo get_Item:N get_boxState` | 1 disponivel (colorida), 2 usada (cinza na tela) |
| Casas | `XSuperRiskDocument CurrentDynamicInfo get_Item:N` (32, `KKSG.RiskGridInfo`) | `get_x`, `get_y`, `get_gridType`, `get_boxState`, `_rewardItem get_itemID` |
| Baus guardados | `KEYS XSuperRiskDocument SlotBoxInfo` + `get_Item:slot` (`ClientBoxInfo`) | `itemID` 0x14, `state` 0x1c, `leftTime` 0x20 (Single, s) |

Tipo de casa (`gridType`, `ENUM RiskGridType`): 1 EMPTY, 2 NORMALREWARD ("?"),
3 REWARDBOX (bau), 4 ADVENTURE (caveira), 5 DICE (dado extra). O itemID do bau
muda por mapa (Chinese 200..203, Desert 350..353; o 352 do Desert tambem e o END).
A cor sai do proprio jogo: `GETP SuperRiskDlg _GameHandler GetBoxSprNameByState:<itemID>`
devolve `chest_0` verde, `chest_1` azul, `chest_2` roxo, `chest_3` laranja (vazio
para id que nao e bau). Cronometro do destrave: verde 1 h, laranja 8 h. Os campos do `RiskGridInfo` sao `Nullable<int>`:
ler pelo getter, o campo cru so traz o flag.

Acoes provadas (por metodo, sem tap):
- Abrir: `calls SuperRiskDlg SetVisible 2 1 1` (abre na selecao de mapa) e
  `calls SuperRiskDlg ShowGameMap 0` (tabuleiro; e o que pede o mapa ao servidor).
- Rolar: `callsi XSuperRiskDocument RequestDicing 1 <n> 0`. Gasta 1 dado. O
  argumento NAO escolhe a faixa do medidor (1 deu 3, 2 deu 1, 1 deu 2 e 4):
  tratar o resultado como sorteado. `GetRollResult(float)` devolveu 6 pra
  qualquer valor. `_OnRollClick(null)` nao e confiavel (rolou 1 vez, depois so
  abriu o `ItemAccessDlg` do dado; fechar com `callsn ItemAccessDlg OnCloseClicked 1`).
- Cair no bau guarda no espaco livre (state 1, leftTime 3600).
- Destravar: `callsi XSuperRiskDocument ChangeBoxState 2 <slot> 2` -> state 2 e o
  cronometro corre. "Open now" (10 Silk) e o acelerador PAGO: nao usar.
- Estado do bau (`ENUM RiskBoxState`): 1 LOCKED, 2 UNLOCKED (destravando),
  3 CANGETREWARD, 4 GETREWARD, 5 DELETE. Pegar = `ChangeBoxState(slot, 4)` so com
  o bau em 3; descartar = `ChangeBoxState(slot, 5)`.
- Estado do jogo (`ENUM SuperRiskState`): 0 Invalid, 1 Start, 2 ReadyToMove,
  3 ManualSelect, 4 Rolling, 5 SendingRollMes, 6 Dicing, 7 Moving, 8 Event,
  9 RefreshMap, 10 GetBoxAnimation, 11 End.
- Tela: `GETP SuperRiskDlg _GameHandler IsVisible` (tabuleiro) e
  `GETP SuperRiskDlg _SelectMapHandler IsVisible` (selecao de mapa).
- Trocar de mapa: so com a SELECAO na tela. `callsi XSuperRiskDocument
  set_CurrentMapID 1 <id> 0` + `calls SuperRiskDlg ShowGameMap 0`. Com o tabuleiro
  na tela o `ShowGameMap` nao recarrega e o doc fica com um id e a tela com
  outro: fechar (`calls SuperRiskDlg SetVisible 2 0 1`) e reabrir antes.
- Mapas (`GetMapIdByIndex:0..6` = 1..7; `GetCurrentMapData` traz `NeedLevel` e a
  chave do nome; o nome traduzido sai no `_GameHandler m_mapTittleLab GetText`):
  1 Chinese (Lv30), 2 Hotan (Lv45), 3 Desert (Lv60), 4 Roc Mountain (Lv75),
  5 Eastern Europe (Lv80), 6 Asia Minor (Lv85), 7 Central Asia (Lv90). Dados e
  baus sao compartilhados entre mapas; a posicao e por mapa.
- Nome sem abrir o tabuleiro: `GetMapIdByIndex:<i> MapTittleName` e a chave, e
  `Localization Localize:"<chave>"` traduz. `GetMapIdByIndex:<i> BoxPreview` e a
  previa dos baus do mapa.
- Levantamento de 2026-11-11 (char Lv.87, abrindo os 6 mapas liberados pela
  selecao, sem rolar): todos tem o mesmo tabuleiro, 5 baus (2 Bronze, 1 Silver,
  1 Golden, 1 Diamond), ~7 "?", 3 dados extras e 1 caveira. Muda o conteudo: cada
  mapa tem os proprios baus (Chinese 200..203, Hotan 204..207, Desert 350..353,
  Roc Mountain 563..566, Eastern Europe 6168..6171, Asia Minor 6172..6175) e os
  "?" dao cartas dos monstros da regiao (ex.: Pirate e Dark Wolf no Asia Minor),
  alem de Card Fragment, Recast Stone e Grinding Stone. A descricao dos baus nao
  diz o conteudo ("cards or special items").
- `RpcC2G_GetRiskMapInfos` responde com uma lista de mapas, mas o cliente so
  guarda o pedido (`OnGetMapDynamicInfo` filtra por `mapID`): pra ver outro
  mapa, abrir o tabuleiro dele.
- Modo sono (`XSleepModeUI`) liga sozinho com o jogo parado; sair igual a torre.

### Mirar o dado e casa caveira (2026-11-06, 47 rolagens em 4 chars)

- **Os dados sao por personagem**: cada char da conta tem os seus 10 (os 5 chars
  lv60 da conta tinham 10/10, exceto o ja usado). Trocar de char da mais dados.
- `CurrentDynamicInfo` vem por linha (y, depois x), so a borda: (x,0) = x;
  (0,y)/(11,y) do meio = 12 + 2(y-1) (+1 na direita); (x,5) = 20 + x. O caminho
  e horario de Start (0,0) ate END (0,1), 32 casas.
- **`RequestDicing(n)` mira a faixa do medidor**: faixa = ceil(n/2) (1-2, 3-4,
  5-6). Em 47 rolagens 70% cairam na faixa pedida (acaso: 33%); o resto desvia
  quase sempre uma casa (n=6 deu 4 em 4 de 10). Dentro da faixa a face nao e
  controlavel. `n=0` nao rola (o dado nao e gasto). Por faixa: 1-2 15/21, 3-4
  9/12, 5-6 9/14. E a "mira" do dado.
- `GetRollResult(float)` devolve 6 pra qualquer float: nao serve pra mirar.
- **END**: cair nele guarda o bau roxo de chegada (352 no Desert), o mapa
  recarrega (GameState 9) e volta pra 2 sozinho. O bot so precisa esperar.
- **Casa caveira (ADVENTURE)**: leva o char pra uma arena fora do tabuleiro
  (`SuperRiskDlg` some). No fim aparece `XLevelRewardView` com o `_DlgHandler`:
  - derrota = `LevelRewardSuperRiskFailHandler` (tela LOSE): `OnReturnButtonClicked`
    = "Back" (gratis); `OnChallengeAgainButtonClicked` = "Try Again" por 10 Silk
    (PAGO, nunca). Detectar pelo campo `m_ChallengeAgainButton`.
  - vitoria = `LevelRewardSuperRiskHandler` (`OnReturnButtonClicked`, `RefreshReward`).
  - O Back as vezes volta pro tabuleiro, as vezes pro mundo (dialogo fechado).
  - Chars lv60 perderam 2 de 2 (um sem auto-fight, outro com o auto-fight
    ligado na arena). A caveira e casa a evitar na mira.
- O `_StageFailHandler` da torre fica nulo aqui; nao reaproveitar o caminho da torre.

Nao exercitado: descartar bau (`SuperRiskGameHandler.OnClickDiscardBox`/`SendDiscardBoxMes`),
vencer a caveira, Special Chest (`ReqBuyOnlineBox`, pago), troca de mapa pela
selecao (`SuperRiskSelectMapHandler.OnMapClick`, "Lv90 is open").

## Treino: auto-play do proprio jogo (2026-11-06)

O jogo ja tem o auto-play completo no `XAutoPlayDocument`; o bot so configura e
vigia. As opcoes sao o enum `XOptionsDefine` (4001..4042) no `XOptionsDocument`:
`GetValue:<id>` le e `SetValue(id, valor, 1)` grava (persiste no relogin). Os dois
documentos nao tem singleton: o engine acha em `XDocuments.internalIterator`
(`find_document`, 0.56.0). O `XAutoPlayDocument.ProccessOption(id, v)` NAO grava.

| Opcao | Id | Valor |
|---|---|---|
| AutoHeal / AutoBuy / AutoPickUp | 4001 / 4002 / 4003 | 0/1 |
| AutoRevive | 4004 | 0/1 |
| AutoReturnCity / AutoSell | 4005 / 4007 | 0/1 |
| HealHp1/HP2/MP1/MP2Threshold | 4009..4012 | % (30) |
| ReviveTime | 4017 | s (15) |
| RangeFind | 4018 | indice de 20/50/100/200 m (3 = 200 m) |
| PriorTarget | 4020 | 0 Normal, 1 Monster, 2 Player |
| RevivePlace | 4022 | 0 no local (custa item 900), qualquer outro valor na cidade (`SetupAutoRevive`) |
| HpHealItem1/2, MpHealItem1/2 | 4034..4037 | itemID da pocao (0 = espaco vazio) |
| ReturnFarming | 4039 | 0/1 (voltar a cacar no ponto depois de reviver) |
| HealHp/MpSkillThreshold | 4041 / 4042 | % (60) |

- Tela: `calls XAutoPlaySettingDlg SetVisible 2 1 1`; aba Recover =
  `callpi XAutoPlaySettingDlg m_uiBehaviour m_medicine_tab set_bChecked 1 1 0`.
- Pocoes do inventario: com a tela aberta, `SetMedicinePanelVisible(1)` enche
  `XAutoPlaySettingDlg m_XItemListUpdate` (XNormalItem: `itemID`, `itemCount`,
  `itemConf ItemDescription` "Use to restore 820 HP..."). HP X-Large 351002105,
  MP X-Large 351002110. Depois do `SetValue` o `SetupMedicinePanel` redesenha.
- `XReviveDocument`: `get_NormalCostID` 900 x1 (reviver no local),
  `get_SpecialCostID` 7 x3 (pode ser moeda paga: nunca). `ReviveDlg`:
  `OnBtnBackCityClicked` (gratis), `OnBtnOnTheSpotClicked`, `OnCostReviveClicked` (pago).
- Pergaminho (lido no codigo e ao vivo em 2026-11-18, so leitura): item 900 =
  "Resurrection scroll" (`Localization Localize:"ItemList_ItemName_900"`), o
  `NormalCostID` do reviver no local. O botao no local tem o selo `FreeExp`: nao
  tira EXP. Na cidade tira `XReviveDocument get_NormalExpPenalty` (vem no
  `DeathInfo.expDecrease`; no char principal Lv.87 era 59.713.741). O
  `SetupAutoRevive` do auto-play com RevivePlace 0 so revive no local se for
  novato, VIP com revive do Premium sobrando (`GetPayMemberReviveCount` 2) ou com o
  item 900 na mochila; sem nada disso abre `ShowBuyReviveItem` (compra com o item 7,
  so manda `ReviveMoney` no OK) e revive na cidade em 300 s. Por isso o Treino deixa
  RevivePlace na cidade e manda ele mesmo `callsi XReviveDocument SendReviveRpc 1 1`
  (ReviveOnTheSpot) quando ha pergaminho. `ReviveTime` 4017 do char principal: 60 s.
- Cena: `XScene get_SceneID` (100001 = Jangan). Ponto de treino = cena + CONN
  `corrected`; voltar = `MOVE x y z` (Navigate, mesma cena).
- **Morte provada ao vivo (2026-11-07, char de teste Lv.60 no Lunar, Roc Mountain cena
  100005, area 98 com monstros Lv.82-83, sem pocao)**: com AutoRevive 4004 = 1 e
  RevivePlace 4022 = 2 o jogo revive sozinho na cidade da mesma cena em ~12 s, de
  graca (nao abre o ReviveDlg). O treino viu "longe do ponto (256 m)", parou a
  caca, andou ate o ponto e religou; na 2a morte parou pelo limite e devolveu as
  opcoes (o char ja tinha revivido). Ponto salvo dentro de cidade (so NPC
  XNpcList_NPCName_601..609 por perto) deixa o auto-play parado: o treino so
  religava a caca por "EXP parado".

## Areas de monstro e nivel (2026-11-06)

- `MiniMapDocument` (get_Doc): `GetMonsterPositionIDByScene:<cena>` = List<uint> de
  areas; `GetMonsterPositionByID:<id>` = RowData {ID, SceneID, Name (chave de
  traducao "MonsterPositionList_Name_N"), Position (float[]), Level (sempre 1,
  nao e o nivel do monstro), Texture}. 203 areas em 16 cenas: 100001..100008 sao
  os mapas principais (100001 Jangan, 23 areas), 103001..103004 e 104001..104004
  as menores.
- `callsi MiniMapDocument SetNaviDestMonsterPositionByID 1 <id> 0` = o proprio
  jogo navega ate a area (get_IsNavigating true, ~11 m/s). Area 1 de Jangan =
  Grassland (2375,1551), cheia de Mangyang. Entre cenas nao testado.
- Nivel de entidade: `XEntityMgr GetAll get_Item:N get_Attributes get_Level`;
  `get_IsEnemy` separa monstro. `ToString` da "modelo nome id". Mangyang = nivel 1:
  pro char 60 da EXP 0.
- Traducao: `XStringDefineProxy`/`XStringTable`/`XStringTableAOT GetString:"chave"`
  respondem "StringTable not set up yet <chave>" pras chaves das areas (o
  `_inited` e 1); nao resolvido. Os mapas do guia oficial sao imagens sem nivel.
- Engine (0.60.0): GETP aceita `Metodo:"texto"` (arg System.String por
  `il2cpp_string_new`) e `Classe MetodoEstatico[:arg]` com classe sem instancia.

## Firm (tarefa diaria de guilda), 2026-11-06

Nome interno **GuildDailyTask** ("Firm" no FIND so acha "Confirm"). Exige guilda
(o char principal tem; os chars alternativos nao). 6 tarefas por dia no NPC Leebaek, 3
pedidos de ajuda, 3 trocas.

- `XGuildDailyTaskDocument` (get_Doc): `SendGetDailyTaskInfo()` pede o estado;
  `_curGuildDailyTaskList` (List<GuildDailyTaskInfo>, vazia antes de aceitar),
  `_count` (1 no char principal hoje), `_curScore` 2, `_taskRoleLevel` 87, `_askedNum`,
  `_helpNum`, `_refresh_num` 3, `_refresh_silk` 5 (trocar pode custar Silk:
  nunca), `_isRewarded`. Acoes: `GoToTakeTask()` (ir ao NPC),
  `SendToGetMyTaskReward(3)`, `SendDailyTaskAskHelp(PeriodTaskType, id)`,
  `SendToRefreshTaskOp(DailyRefreshOperType, ulong)`, `GiveUpTask()`.
- `XGuildDailyTaskView` (singleton): `OnclickSubmmitBtn`, `OnConfirmToSubmit`,
  `OnclickCompleteBtn`, `OnclickReqHelpBtn`, `OnClickRefreshBtn`, `Onclose`.
- Enums: `GuildTaskType` None 0, DailyTask 1, WeeklyTask 2;
  `PeriodTaskType` Daily 1, Weekly 2, Scroll 3; `DailyRefreshOperType`
  Refresh 1, Refuse 2, BuyCount 3 (pago?), AskHelp 4.
- **Fluxo provado ao vivo (char principal, 2026-11-06)**:
  1. Ir ao NPC: `callsi XTaskDocument DoTask 2 2222 1` (missao 2222 = "[Daily] Firm",
     TaskType 4, cena 100001 Jangan). Fora de Jangan abre o mapa com a viagem
     ("From Taklamakan To Jangan, Cost 1500 Gold"); confirmar =
     `callsn MiniMapView OnClickButtonInternationalMapTeleport 1`. Teleporta e anda
     ate o Leebaek (diálogo "Open Firm"). O `GoToTakeTask()` do documento nao
     move nada. Com o auto-hunt ligado o char nao anda: desligar antes.
  2. Aceitar: `callsi XTaskDocument OperateTask 2 2222 1` (TaskOPEnum TAKE 1,
     DONE 2, FINISH 3; TaskStatus CanTake 1 -> Taked 2). Isso cria as 6 tarefas.
     O "Create new task" da tela (`OnClickToRefreshTask`) e o
     `SendToRefreshTasks()` nao criam com a missao ainda nao aceita.
  3. Tela: `calls XGuildDailyTaskView SetVisible 2 1 1`.
  4. Tarefas: `_curGuildDailyTaskList get_Item:N` (GuildDailyTaskInfo:
     `taskID`, `step`, `isRewarded`, `hasAsked`). Todas de "Collect N <item>"
     (Ruby/Jade Tablet Lv.9, Bronze Chimes, Wing Tribe Bill, Wind Element Lv.9),
     ~3,4 a 3,9 M EXP + ~10 a 13 mil gold cada; 3 tarefas dao +2,46 M EXP e
     20000 gold.
  5. Entregar: `callsi XGuildDailyTaskDocument SendToGetMyTaskReward 3 1 <taskID> 0`
     (tipo 1 = DailyTask, id, sem item de conclusao instantanea). Provado: +3.749.251
     EXP (exato), "Completion schedule" 1/6, Silk sem mudar.
- Item pedido por tarefa: `GetDailyTaskTableInfoByID:<taskID>` (RowData:
  `taskquality`, `tasktype`, `conditionId` uint[] -> `conditionId [#0]` = itemID,
  `conditionNum` = quantidade). Estoque: `XBagDocument GetItemCount:<itemID>,0`
  (Bronze Chimes 366, Wind Element 220); o `GetBodyItemCountByID` da 0 (nao e o
  inventario). Nome: `GetItemConf:<id> ItemName [0]` e chave de traducao. Pra
  decidir o que entregar sem o nome: `GetItemConf:<id> ItemQuality` (Tablets e
  Wind Element = 4, Bronze Chimes = 2, Wing Tribe Bill = 1).
- Engine (0.63.0): GETP com `[n]`/`[#n]` no fim (array de referencia ou de int) e
  `Metodo:a,b[,c]` (2 ou 3 args int).
- Nao exercitado: pedir ajuda (`SendDailyTaskAskHelp`), renovar, comprar o item
  que falta, e a recompensa das 3 tarefas.

## Missao principal (main quest), 2026-11-24

Lido ao vivo no char principal (nivel 87, cena 100003), so por GETP/OBJV/ENUM/FIND,
sem mandar nenhuma acao. Esse char ja terminou a linha principal, entao nada abaixo
foi exercitado com uma main quest aberta.

- `XTaskDocument` (get_Doc), campos: `m_TaskRecord` (0x88, `XTaskRecord`),
  `m_TaskMonstersKilled` (0xb8, Dictionary<uint,uint>), `m_NaviTask` (0xc8),
  `_taskNavigator` (0xd0), `_continueDoTaskID` (0xd8), `CurrentMainTask` (0xf0,
  XTaskInfo, nulo aqui). Metodos uteis: `get_MainTask`, `IsHaveMainTask()` (false aqui),
  `GetTaskStatue(XTaskType)` (status da linha daquele tipo; `GetTaskStatue:1` = 4
  Over aqui), `GetTaskData(uint)` (RowData da tabela pelo ID, nulo pra ID que nao
  existe), `GetNextTaskData(uint)`, `FindTaskInfo(uint)`, `DoMainTask(XTaskInfo)`,
  `DoTask(uint, bool)`, `OperateTask(int, TaskOPEnum)`, `CanAutoContinue(XTaskInfo)`,
  `IsClientFinishTask(TaskConnType)`, `StopNavigatingTask()`.
- `XTaskRecord`: `m_TaskList` (0x10), `m_FinishedTasks` (0x18, List<uint>, 368 IDs
  aqui), `m_MainTask` (0x20, XTaskInfo, nulo aqui).
- `XTaskInfo`: `m_ID` 0x10, `m_Status` 0x14 (`KKSG.TaskStatus`), `m_State` 0x18
  (`NpcTaskState`), `m_Conditions` 0x20 (List<`KKSG.TaskConditionInfo`>, vazia com a
  missao em CanTake), `m_TableData` 0x28 (`TaskTableNew.RowData`), `m_Dialogs` 0x30.
- `KKSG.TaskConditionInfo` (protobuf): `get_type` (`TaskConnType`), `get_id`,
  `get_step`, `get_max_step`. Progresso do objetivo = step/max_step.
- `TaskTableNew.RowData`: `TaskType` 0x10, `TaskID` 0x14, `PreTaskID` 0x18 (uint[]),
  `BeginTaskNPCID` 0x20, `EndTaskNPCID` 0x28, `RequiredLevel` 0x30, `TaskTitle`/
  `TaskDesc` (chaves de traducao, ex. "TaskListNew_TaskTitle_1000005"), `TargetParam`
  0x80, `CondType` 0x88 (mesmos valores do `TaskConnType`), `CondParam` 0x90
  (int[]), `TaskScene` 0xb8 (0 = sem cena fixa), `TaskPos` 0xc0.
- Enums:
  - `XTaskType`: TT_Main 1, TT_Side 2, TT_GuildDailyTask 4 (Firm 2222),
    TT_GuildWeeklyBountyTask 7 (2223), TT_BackFlowTask 8, TT_SubServerTask 9,
    TT_ScrollTask 10 (2224).
  - `TaskStatus`: CanTake 1, Taked 2, Finish 3, Over 4.
  - `TaskOPEnum`: TAKE_TASK 1, DONE_TASK 2, FINISH_TASK 3.
  - `NpcTaskState`: TaskEnd 0, TaskBegin 1, TaskInprocess 2, Normal 3, Invalid 4.
  - `TaskConnType`: ItemID 1, StageID 2, MonsterID 3, ItemTypeQuality 4, Activity 5,
    WorldBossRank 6, StageType 7, IncLevel 8, FindPeople 9, NpcTalk 10, UseItem 11,
    CollectItem 12, SearchZone 13, Answer 14, MonsterDropItem 15, ConvoyNpc 16,
    KillEnemyInSpecialScene 17, KillMonsterOnStaticMap 18, CompleteSceneType 19.
- **Como achar a main quest**: na `m_TaskList`, a entrada com
  `m_TableData TaskType` = 1. A faixa de IDs nao e confiavel sozinha: varrendo o
  historico, as 288 main quests vao de 1000000 a 4000105 (de 5 em 5, um milhao por
  capitulo), mas as 80 de TaskType 9 (SubServer) moram na mesma faixa
  (1000011 a 4000101).
- Fim da linha: a ultima main deste char e 4000105 (RequiredLevel 73, NPC 1000 no
  comeco e no fim, CondType 12 CollectItem) e `GetNextTaskData:4000105` e nulo.
- Objetivo pela tabela (amostra): 1000000 CondType 10 (falar com o NPC 206);
  1000005 CondType 3, CondParam [110001, 5] (matar 5 do monstro 110001);
  1000010 CondType 1, CondParam [400000016, 3, 110001] (3 itens que o monstro
  110001 dropa); 1000015 CondType 11 (usar o item 400000017); 3000000 CondType 3.
- Nao provado (fica pra um char com a linha aberta): o que `DoTask(id, 1)` faz com
  a missao em Taked (se anda ate a area do monstro ou ate o NPC), se objetivo de
  falar com NPC precisa de `OperateTask(id, 2)` (DONE) e se a entrega e
  `OperateTask(id, 3)` (FINISH). O controller da missao principal usa essas
  hipoteses com limite de tentativas e desiste avisando.

## Atualizacao do jogo (hot update do launcher), 2026-11-05

Tudo no `Core.dll` (AOT), que existe antes do `XMainClient`. Por isso o engine
libera os comandos genericos (FIND/OBJV/GETP/ENUM/KEYS/SKIL) e o socket assim
que a API do il2cpp fica pronta, sem esperar o XMainClient.

- `XUpdater.XUpdater` (get_singleton):
  - `_phase` (0x158, `eUPdatePhase`): 0 None, 1 Prepare, 2 FetchCheckVersion,
    3 FetchUpdateVersion, 4 LoadUpdateVersion, 5 CompareUpdateVersion,
    6 DownLoadConfirm (dialogo "A new version ... is available"), 7 AppsplitPrepare,
    8 DownLoadBundle, 9 ExtractBundle, 10 ShowVersion, 11 FetchRegion,
    12 LaunchGame, 13 Ending, 14 Finish, 15 Error.
  - `_update_pakcage_size` (0x120, UInt64): bytes do pacote (512194311 = 488,47 MB).
  - `_remainingTime` (0x1b0, float): a estimativa que o jogo mostra em "Estimated".
  - `_target_version` (0xd8): "2.3.14.41.303".
  - `OnUpdateAssetConfirmCallBack()`: Confirm do dialogo. Provado: fase 6 -> 8.
  - `OnRetry()`: "Get check version failed (Click retry)". Provado: recomeca do
    `ReadLocalVersion` (fase 15 -> fluxo de novo).
- `XUpdater.XLoadingUI` (get_singleton): `mTotalProgress get_value` (0..1),
  `mStatusText GetText` ("Downloading 13,7%... (66/488MB)"), `mEstimateLabel`,
  `mAssetUpdateTransform` (dialogo de recursos), `mAppUpdateTransform` (APK novo
  pela loja), `OnAssetUpdateOkClick(IXUIButton)` (o botao de verdade: esconde o
  dialogo e chama o callback; nao testado com botao nulo).
- O GETP devolve campo float como os 32 bits crus em `int`.
- Chamar o callback do XUpdater direto deixa o dialogo desenhado por cima do
  download (cosmetico); ele some quando a cena de login carrega.
- Log do proprio updater: `/storage/emulated/0/Android/data/com.silkroad.mb/files/log/*.log`
  (CheckVersion, URL do serverVersion.txt, LoadCheckVersionFail).
- CDN: `http://cdn.n52srom.com/checkVersion.txt` e `/Android/serverVersion.txt`.
  "Error! (OPGLx2)" nativo + "Get check version failed" apareceram com o NAT do
  LDPlayer quebrado (VBoxNetNAT.exe velho: ping e DNS ok, TCP nenhum). Reiniciar
  a instancia nao bastou; parar a instancia, matar VBoxNetNAT/VBoxNetDHCP e
  subir de novo resolveu.

## Dois caminhos para ler o estado do jogador (passo 1b)

Ambos exigem o jogo LOGADO e no mundo (no titulo nao existe objeto de jogador
nem trafego de gameplay).

1. **Rota entidade**: achar a instancia de `XPlayer` no mundo e ler posicao
   (provavelmente via `transform` da Unity ou um holder de atributos) e vida
   (classe de atributos). Mais navegacao de grafo de objetos.
2. **Rota protocolo (recomendada)**: hookar a desserializacao das mensagens
   `KKSG` de posicao/sync e ler a posicao/vida autoritativa quando chegam. Mais
   estavel entre versoes.

## Como reproduzir o dump

Injetar o engine (ver README), deixar na tela de titulo, e puxar
`/data/data/com.silkroad.mb/files/sro_dump.txt`. O engine espera o XMainClient
carregar antes de despejar.

## Entidades em volta (mapa ao vivo), 2026-11-11

- `XEntityMgr GetAll` (List<XEntity>): `_eEntity_Type` (bits do `EnitityType`),
  `_correctedPosition` (x em +0, z em +8), `get_ID`, `get_IsDead`, `get_Name`,
  `get_Attributes get_Level`; HP por `XAttributes.GetAttr` (2011 MaxHP, 2012 HP).
- Bits: Role 0x2, Player 0x4 (o proprio char), Enemy 0x8, Opposer 0x10, Boss 0x20,
  Puppet 0x40, Elite 0x80, Npc 0x100, Affiliate 0x2000, Mount 0x4000, Spirit 0x10000,
  Scavenger 0x20000.
- **Pets tem o bit de inimigo**: lido em Jangan, pet de combate (Elite Penguin, Gray
  Wolf, o Night Fang do char principal) = 0x10019 (Spirit + Enemy + Opposer) e pet
  de coleta (Cat, Brownie, Myowon) = 0x20019 (Scavenger + Enemy + Opposer). Jogador
  = 0x3, o char = 0x7. Contar "inimigo" pelo `get_IsEnemy` conta os pets (o do
  proprio char a 0 m): descontar Spirit e Scavenger.
- Alvo do auto-play: `XAIComponent._target` (o `_ai` do jogador fica em +0xd8).
- Itens no chao: `XLevelDoodadMgr._doodads` (List<XLevelDoodad>: `pos`, `id` =
  item, `count`, `dropped`, `picked`); 400 registros em Jangan, so os `dropped` e
  nao `picked` sao itens no chao.
- Nome do mapa: `Localization Localize:"SceneList_Comment_<cena>"` (100001 Jangan,
  100003 Taklamakan). Nome de NPC vem como chave (`XNpcList_NPCName_200` = "Jowi").
- Pelo GETP a leitura de ~50 entidades leva ~13 s (~45 ms por consulta, conexao
  nova a cada uma): por isso o comando `ENTS`, que faz tudo numa consulta.

## Cartoes de privilegio (Premium Shop > Privilege), 2026-11-11

- Tabela `XWelfareDocument get_PayMemberTable Table` (array: `GetValue:i`): 1
  Silver Card, 2 Golden Card, 3 Premium Card, 28 dias cada (`Name` e chave:
  `Localization Localize:"PayMember_Name_3"` = "Premium Card - 4 weeks").
- Cartoes da conta: `XWelfareDocument _payMemberInfo` (List<PayMemberRecord>);
  campos `Nullable`, ler pelo getter: `get_id`, `get_expiretime` (s),
  `get_begintime`, `get_lastfetchdailyreward` (dia). Pedir antes:
  `calls XWelfareDocument ReqPayAllInfo 0`.
- Ativo: `expiretime - agora > 1` (`CheckMemberPrivilegeType`). Premio de hoje por
  pegar: `lastfetchdailyreward != floor((agora_ms + (fuso*3600 - 18000)*1000) /
  86400000)` (`CheckPayMemberChest`): vira as 05:00 do servidor. Fuso:
  `XServerTimeMgr get_ServerTimeZone` (8).
- O Premium Card da: +100% de EXP, +5% HP/MP/dano absorvido/ataque/aprimoramento,
  training time x10 +2 h por dia, +4 dados do Continental por dia, +2 respawns e
  +2 refresh da loja por dia, e o premio diario (3 itens; um parece Silk x20).
- Premio diario: so pelo botao do bau da aba, `XWelfareKingdomPrivilegeHandler.OnChestClick
  (IXUISprite)`, que manda `RpcC2G_FetchPayMemberReward` com o ID do botao (= indice
  da aba = id do cartao). Sem metodo de documento pra isso. Abrir a aba:
  `callsi XPremiumShopDlg ShowWorkGameSystem 1 568 0`; com ela aberta o handler fica
  em `XWelfareDocument _payMemberPrivilegeHandler` (`_curTableIdx` = cartao mostrado).
  O botao so se alcanca por metodo da Unity (`m_AfterBuy` Find:"Chest" GetComponent:
  "XUISprite"): usar `callxm` (thread principal). O mesmo caminho por `GETP`
  (thread do socket, e na epoca o texto no meio do caminho ainda virava `0`)
  prendeu o engine ate reiniciar o jogo. Depois do premio o jogo mostra o `RewardDlg`.

## Correio e premio por tempo online (2026-11-14)

- Correio: `XMailDocument`. `calls XMailDocument ReqMailInfo 0` pede a pagina atual
  (`currPage`, 7 por pagina, `pagesCnt`) e enche `mails` (MailItem: `ID` uint64 lido
  como `ID` e `ID+4`, `State` 0 NONE / 1 CLAIMED / 2 REWARD, `IsRead`, `Title`).
  `callx XMailDocument CtlPage 1 -- b:1` (ou `b:0`) troca de pagina.
- Pegar o anexo: `callx XMailDocument ReqMailOP 2 -- i:2 q:<uid>` (MailOP Read 0,
  Delete 1, Claim 2, ClaimAll 3). Ha duas `ReqMailOP` de 2 args; a de `uint64` vem
  antes nos metadados (conferido no IL) e e a que o `class_get_method_from_name` acha.
  Com a tela do correio fechada o `ResMailOP` sai sem atualizar a lista: pedir de novo.
- Premio por tempo online: `XOnlineRewardDocument Status` e `LeftTime` (List<int>,
  uma por faixa; 0 contando, 1 liberado, 2 pego), `calls XOnlineRewardDocument
  QueryStatus 0` atualiza e `callsi XOnlineRewardDocument SendGetReward 1 <faixa> 0`
  pega. Em 2026-11-14 eram 4 faixas, todas pegas.
- `XNextDayRewardDocument` nao existe no char em mundo (sem singleton) e o
  `RefreshStatus` dele e vazio: o premio do dia seguinte nao e usado neste servidor.
- Battle Pass (`XEternalPathwayDocument`): pegar pede `List<ItemRewardKey>` de
  gratis e pagos (`SendRequestReceiveReward`); nao feito.

## Posicao do XEntity mudou de lugar (2026-11-20)

- Depois da atualizacao do jogo de 2026-11-20 o offset fixo 0x204 do `_correctedPosition`
  passou a ler (0, y, 1) pro char e pros monstros (char no ponto 1314,1200 do North
  Taklamakan lido como (0, 45.4, 1)). Pelo nome o jogo responde certo: `GETP XEntityMgr
  get_Player get_CorrectedPosition x` = 1314.03, `... z` = 1200.03. O engine agora acha
  `_correctedPosition` e `_next_pos` pelo nome (`find_field_in_chain`), com cache.
- 2026-11-21 (com o 0.155.0 ja achando a posicao): o char continuava parado no ponto com
  `autoPlayOn` ligado, `get_IsFighting` falso e `_ai _target` 0. O mesmo deslocamento de
  0x10 pegou outros campos do `XEntity` (OBJV `XEntityMgr get_Player`): `_ai` 0xd8 -> 0xe8
  (no 0xd8 agora fica o `_fly`, nulo), `_nav` 0xa8 -> 0xb8 (no 0xa8 o
  `_singleEffectPlayer`) e `_bInCombat` 0x234 -> 0x244. O START (`{"on":1}`) achava o
  `_ai` no 0xd8, entao so o `set_AutoPlayOn` do `_attr` (0x18, que nao mudou) pegava e a IA
  nunca engatava. `callpi XEntityMgr get_Player _ai EnableBehaviorTree 1 1 0` e
  `... SetAutoEnable 2 1 1` engataram na hora (alvo trocando, char andando). O engine agora
  acha `_ai`, `_nav` e `_bInCombat` pelo nome tambem; na thread principal a classe sai do
  `object_get_class` direto (o `safe_class_of` usa o `g_jmp` do FaultGuard).
- Ainda fixos e certos nesse dia: `XEntityMgr.<Player>` 0xf8, `XObject._attr` 0x18 e os
  `OFF_ATTR_*`. O `exp`/`maxExp` do PLYR saem negativos (-1724452715 / -2036146935) porque
  sao lidos com 4 bytes e passaram de 2^31 no Lv.87 (6,55 G pro proximo nivel): problema
  antigo, nao da atualizacao.
- Blindagem (2026-11-21): os fixos que sobravam tambem sao achados pelo nome, com o
  offset antigo de reserva: `XEntityMgr._003CPlayer_003Ek__BackingField` (0xf8),
  `XObject._attr` (0x18) e, no `XAttributes`, `_level` (0x184), `_name` (0x80), `_is_dead`
  (0x75), `_003CExp_003Ek__BackingField` (0x1d0) e `_003CMaxExp_003Ek__BackingField`
  (0x1d8). Os nomes saem assim mesmo no metadata (o GETP acha por eles). Todos moram
  na classe base, entao o cache vale pro char e pros monstros. O PLYR passa a mandar o
  EXP com os 8 bytes (UInt64); o app ja aceitava (`fullExp`).

## Guild Boss (2026-11-16)

- E o `XGuildDragonDocument` (XSys_GuildDragon 85), nao o `XWorldBossDocument` (World
  Boss, outro evento). Aberto: `get_bCanFight` (ligado pelo HintNotify). Entrar:
  `calls XGuildDragonDocument ReqEnterScene 0` (o Challenge do `XGuildDragonView`, depois
  de sair da party; recusa no Guild Hall e com o job ativo).
- Arena: `XScene get_SceneType` 11 (SCENE_GUILD_BOSS), cena `XGlobalConfig
  GetInt:"GuildBossSceneID"` = 5.
- Safe zone: o servidor manda `PtcG2C_OpenSafeZoneGuildBoss` (isOpen), que so liga o
  estatico `XSafeZoneDocument _isEffectSafeZoneActive` (GETP de estatico, resposta com
  `"static":true`). Circulos: `XSafeZoneDocument GetRegionListBySceneId:5 get_Item:i`
  com `RegionType` 2, `RegionCategory` > 0, `RegionPos [#0..2]` e `RegionSize [#0]`
  (floats lidos como int32). Na cena 5: (480,127,160), (480,126.56,235),
  (533,126.56,220), (533,126.56,148), raio 6. Dentro do circulo aberto o jogo poe
  `AI.BlockSkill`; o `get_IsInSafeRegion` do jogo nunca muda (isInSide nunca e escrito).
- `MOVE` recebe `x y z` em texto (Navigate do `_nav`).
- Ao vivo em 2026-11-18 (12:00 a 12:20 UTC, boss JeonUk, 78,8 M de HP): o
  `_isEffectSafeZoneActive` ficou `true` a luta inteira, entao nao e o aviso do golpe.
  O golpe forte e a skill `975472616` do boss (`XEntityMgr get_Player get_AI _target
  get_Skill _skill _core _id`): tirou 19 mil de HP em menos de 1 s, no meio da arena.
- O aviso e a notice "<boss> is going to destroy the place, quickly find a safezone"
  da `BattleMain` (Level_Cmd_Notice do script da arena, 4 s: o `_notice_duration`
  ficou 4.0). `BattleMain NoticeTime` fica diferente de 0 enquanto ela aparece;
  `XLevelScriptMgr CommandCount` sobe a cada comando e `_currentCmd cmd` diz o tipo
  (6 = Notice, 24 = NpcPopSpeek a cada 30 s). O texto do script nao traduz pelo
  `XStringTable` ("StringTable not set up yet X_Level_...").
- Fim: o char fica na arena depois do evento (`bCanFight` falso). Sair:
  `XGuildDragonDocument ReqQuitScene` (o `XScene ReqLeaveScene`), sem prova ao vivo.
- Buff de ataque (lido no codigo e ao vivo em 2026-11-19, so leitura): o
  `BattleWorldBossHandler` tem dois botoes. O 0 e gold: `XGuildDragonDocument
  ReqEncourage()` (`AddTempAttr` type 1), custo `XGlobalConfig GuildBossConsume`
  = 20000, conta em `get_EncourageCount`, limite `GetMaxEncourageTimes` = 10. O 1
  e Silk (`ReqEncourageTwo`): nunca.
- Morte na arena (ao vivo em 2026-11-20, 12:06 a 12:13 UTC, so leitura): nao tira EXP
  (`exp` igual antes e depois de duas mortes) e o jogo revive no lugar em ~20 s, com o
  auto-play desligado. O char Lv.87 (18,4 mil de HP) morria a cada ~35 s por golpes
  comuns de ~5 mil do JeonUk Lv.155, sem notice antes (`NoticeTime` 0, script so com
  NpcPopSpeek). A recompensa tem ranking pessoal de dano (`GuildBossRoleReward`).
- O Notice do script termina no mesmo frame e o comando seguinte entra no proximo
  (`XLevelScriptMgr Update` roda um por frame), entao `_currentCmd cmd` = 6 quase nunca
  e lido: o aviso confiavel e o `BattleMain NoticeTime` (float, diferente de 0 durante
  a notice). Na arena o ENTS e o PLYR deram o char e o boss em (0, 1): a posicao ali
  pode nao ser confiavel.
- Berserk e Devil: os mesmos botoes da `BattleMain` do Treino; no fim do evento o
  `m_NasrunBtn` estava visivel no mapa e o `m_BerserkerBtn` nao (barra vazia). Uso na
  arena sem prova ao vivo.

## Sekhmet War / World Boss (2026-11-19)

Ideia e primeiro mapeamento de um contribuidor (patch da 0.154.0); conferido no
codigo do cliente e ao vivo so com leitura (evento fechado).

- Aberto: `XActivityDocument IsMulActivityOpening:524` (`XSys_Activity_WorldBoss`),
  verdadeiro em Open ou Prepare. Fechado lido `false`; `MainInterfaceState`,
  `_BossHP` e `isWin` tambem 0 fora do evento.
- Arena: cena `XGlobalConfig GetInt:"WorldBossSceneID"` = 2200 (SceneType
  SCENE_WORLDBOSS). Entrar: `XWorldBossDocument ReqEnterWorldBossScene` (segura 1 s
  entre pedidos).
- Buff: `ReqEncourage` (`AddTempAttr` type 0) e o gold, `WorldBossConsume` = 20000;
  conta em `_EncourageCount`. `ReqEncourageTwo` e o da guilda/Silk: nunca.
- Fim: `OnWorldBossEnd` liga `isEnd` e `_WorldBossEnd` e desliga a IA do char;
  `isEnd` zera ao entrar na arena (o `isWin` fica da luta anterior). Sair:
  `ReqQutiScene` (nome do jogo), o mesmo do "continuar" do `XWorldBossResultView`.
- `ReqBattleInfo`: pede a vida do boss e o ranking da luta.

## Guild Store (2026-11-11)

- E a loja generica (`XNormalShopDocument`) no sistema `XSys_Mall_Guild` (324),
  `ShopType_Guild` (2). Lista: `callsi XNormalShopDocument ReqGoodsList 1 324 0`
  (seta `m_curSysType` 324 e enche o `m_goodsList`, 34 itens).
- Item (`XNormalShopGoods`): `item itemID`, `item uid` (= ID da ShopTable),
  `priceType` (moeda: 22 = contribuicao da guilda), `priceValue` (float; o GETP
  devolve os bits), `soldNum` (dia), `totalSoldNum`, `weeklyBuyCount`.
- Limites na ShopTable: `XNormalShopDocument GetDataById:<uid>` `DailyCountCondition`,
  `CountCondition`, `WeekCountCondition`, `ItemOverlap` (unidades por compra, 1).
- Comprar: `callsi XNormalShopDocument ReqBuy 1 <indice> 0` (1 unidade; manda o
  `RpcC2G_BuyShopItem`). Nao usar `DoBuyItem`: tem as versoes (XNormalShopGoods,
  uint) e (ulong, uint), as duas com 2 args.
- Semanais que o bot compra: Pet Eggs - Precious (605) 500 x8, Pet Eggs - Rare (606)
  1000 x3, Dimension Hole - Forgotten World (85) 400 x2 = 7.800 de contribuicao. Ha
  um segundo Dimension Hole pago com a moeda 89 (fica de fora).
- Provado ao vivo: 13 compras, cada uma com a semana +1 e a contribuicao caindo o
  preco exato (247.070 -> 239.270), Silk e Diamond iguais.

## Guild utilities (2026-11-07, char principal no servidor principal)

- Na guilda: `XGuildDocument get_bInGuild` (vem false nos primeiros segundos depois
  do login; esperar).
- Itens virtuais (`XBagDocument GetItemCount:<id>,0`): 1 = gold, 7 = Silk, 22 =
  contribuicao da guilda. Os nomes sao chaves (`ItemList_ItemName_N`).
- Sign-in: `XGuildSignInDocument` (sem singleton; achado pelo XDocuments).
  `ReqAllInfo` pede o estado; `get_SignInSelection` 0 = nao assinou hoje (senao o
  tipo); `get_CurrentCount`/`get_TotalCount` assinaturas da guilda (48/120);
  `get_Progress` (87). `ReqSignIn(tipo)`. Tabela `GetSignInTableData [n]`: `type`,
  `consume`/`reward` sao `SeqRef<uint>` (array compartilhado em +0x18, inicio em
  `campo+8`, ler `campo [#inicio]` e `[#inicio+1]`): tipo 1 = 25.000 gold -> 200 de
  contribuicao; tipo 2 = 50.000 gold -> 500; tipo 3 = **20 Silk** -> 1000 (nunca).
- Baus do sign-in: `GetBoxTableData [n] process` = 20, 40, 80, 120 contra o
  `get_Progress`; `IsBoxOpen:n`; `ReqFetchBox(n)`; `get_bHasAvailableChest`.
- Salario: `XGuildSalaryDocument SendAskGuildWageInfo`; `get_RewardState`
  (`KKSG.WageRewardState`: cannot 1, rewarded 2, notreward 3);
  `SendGuildWageReward`. Deu +161.500 gold e +2.500 de contribuicao (grau 4).
- Red packet: `XGuildRedPacketDocument ReqList`, `get_PacketList`,
  `get_bHasAvailableRedPacket`, `ReqFetch(id)`. Pegar nao foi visto (lista vazia).
  `SendGuildBonusInSend`/`GetSendGuildBonus` sao de ENVIAR: nao usar.
- Doacao (aba "Support" da guilda): `XGuildDonateDocument` (get_Doc),
  `SendGetDonateBaseInfo`, `get_DailyDonateOverviewList`, `GuildDonateType`
  (DailyDonate 0, WeeklyDonate 1, GrowthDonate 2). Doa item do inventario pra pedido
  de membro: nao implementado.
- `XLoginDocument` tem `_account`, `_pwd` e `_token_cache` (aparecem no OBJV): nunca
  ler nem guardar.

## Treino: canal e navegacao entre mapas (2026-11-07)

- Canal: `ChannelDocument` (get_Doc). `RequestSceneLineInfo` pede a lista;
  `_listLine` (List<KKSG.SceneLineInfo>: `_line+4`, `_state+4`, `_mapid+4`, campos
  Nullable com o valor em +4); `get_CurrentLineID`; `LineIDToLine:<id>` = numero do
  canal. O id muda por mapa: Jangan 101..104, Roc Mountain 501..504.
  `ReqChangeLine(id)`: troca de graca em ~2 s, mas SO FORA DE COMBATE (em combate o
  pedido e ignorado, mesmo com a caca desligada).
- Ir ate um ponto em outro mapa: `TeleportDocument` (get_Doc)
  `TeleportNavigate(Vector3 pos, uint cena, uint)`; o jogo escolhe o teleporte e
  anda. Engine 0.82.0: `SKIL callv3 TeleportDocument TeleportNavigate 3 x y z
  <cena> 0`. Jangan -> Roc Mountain (1325, 365, 620): chegou em ~30 s a ~12 m do
  ponto, custou 2.000 gold.
- Morte do principal: o char principal (Lv.87) morreu em Roc Mountain com a caca desligada
  em combate e perdeu 59,7 M de EXP (60,3 M -> 615 mil). Nunca desligar a caca do
  principal perto de monstro.
- Fechar o jogo com o char cacando tambem mata: o char fica no mundo sem auto-play
  depois que o cliente cai. Em 2026-11-07 20:36 a troca de char do Continental
  fechou o jogo com o char principal em combate (monstros 71-73); ele voltou morto as 20:40.
- Preso no ponto com o servidor vivo: em 2026-11-07 06:13 o char principal parou no 74-76
  sem ganhar EXP, no mesmo lugar e apanhando (HP 83-94%, o time mudou de 6 pra 5).
  `{on:1}` com a caca ja ligada nao muda nada. O vigia (EXP parado 8 min) reiniciou
  o jogo e o char morreu sozinho (27,8 M de EXP). Desde a 0.93.0: desliga/religa a
  caca aos 6 min, troca de ponto aos 10 e so reinicia com EXP, HP e posicao parados.
- Pocoes do Recover: `XAutoPlaySettingDlg m_XItemListUpdate get_Item:i itemConf
  ItemDescription` veio como a chave (`ItemList_ItemDescription_351002203`), sem
  texto. `ReqLevel`/`ItemType` vem empacotados (nao separam HP de MP). Espacos:
  4034/4035 HP, 4036/4037 MP; `XOptionsDocument GetValue:<id>` le e `callsi
  XOptionsDocument SetValue 3 <id> <item> 1` grava (com o jogo conectado).
  MP do char principal: 351002203 (2.530); HP: 351002102.
- EXP: o `CONN` manda `exp`/`maxExp` como int32; o maximo do Lv.87 (2.258.820.361)
  chega negativo. O app le como sem sinal.

## Skills e maestrias (2026-11-07, char principal Lv.87)

- Maestrias: `XSkillTreeDocument` `_skillGroupsID get_Item:<g>` (7 grupos chineses:
  Sword, Spear/Glaive, Bow, Cold, Lightning, Fire, Water/Force): `Level`,
  `MaxBranchCount`, `IconGroup` (mastery_<x>_skill), `rowData ID/Name`.
  `_003CTotalMasterySkillPoint_003Ek__BackingField` 300 (= 3 x 100) e
  `_masterySkillPointUsed` 261 (= 3 x 87: cada maestria vai ate o nivel do char).
- Skills aprendidas: `XEntityMgr GetAll get_Item:0 get_Attributes SkillLevelInfo
  get_LearnedSkills` = Dictionary<uint id, uint nivel> (95 no char principal). Leitura
  crua: `_entries [#i:4:2]` id, `[#i:4:3]` nivel (engine 0.84.0; hash < 0 = vazio).
- Config: `XSkillEffectMgr GetSkillConfig:<id>,<nivel>` (engine 0.84.0 aceita
  `Metodo:a,b` no meio do caminho) -> RowData: `SkillScript`
  (chinaman_Fire_HoaTienBaoDiemBa), `ScriptName`/`CurrentLevelDescription` (chaves de
  traducao; a StringTable nao responde de fora), `SkillType` (SkillTypeEnum: 0 None,
  1 Normal, 4 SceneBuff, 6 Buff, 7 Versatility, 8 Artifact), `Element`, `CostMP`,
  `LevelupCost` (SP), `BranchId` (linha da arvore: 2001..2008 Glaive, 5001..5007
  Lightning, 6001..6008 Fire), `SkillGroupLevel` (maestria exigida). Pedir nivel alto
  devolve a ultima linha: `GetSkillConfig:<id>,200 SkillLevel` = nivel maximo.
- char principal: as 24 skills fora do maximo exigem maestria 88+ no proximo nivel; nada sobe
  no nivel 87. Maximizar tudo (ate maestria 110) custa 1.608.575 SP. Item virtual 5 =
  3.980.652 (provavel SP, nao confirmado). Subir: `XSkillTreeDocument
  SendSkillLevelup(id)`; maestria: `SendGroupSkillLevelup(grupo)` (nao testados).
- Nome e efeito traduzidos: com a tela aberta (`calls XSkillTreeView SetVisible 2 1
  1`), `callsi XSkillTreeDocument set_CurrentSkillID 1 <id> 0` + `callsi
  XSkillTreeView SetupDetail 1 0 0`, depois `XSkillTreeView m_uiBehaviour
  m_SkillName_L GetText` ("Flame Wave - Bomb (9/16)"), `m_SkillType_L` (Active,
  Support, Passive), `m_txtSkillDes`, `m_txtSkillCD` e `m_txtSkillRequest get_Item:n`.
  Fechar: `SetVisible 2 0 1`.
- Atributos: ATTR grava `sro_attrvals.txt`; o valor e o double nos bits do campo `l`.
  char principal: STR 139, INT 410, HP 16.181, ataque fisico 2.273..2.523 e magico
  4.468..5.173 (build INT).
- Barra de skills: `get_Attributes _skillFullSlots [#0..17]` (18 posicoes): 0 =
  ataque basico, 1 = fixa (nao aceita skill), pagina 1 = 2..9, pagina 2 = 10..17.
  Trocar: `callsi XSkillTreeDocument SendBindSkill 3 <skill> <posicao> 0`; vai pro
  servidor (relogado, a barra voltou igual). Provado no char principal em 2026-11-07 (barra
  INT: pagina 1 com 8 ataques de fogo/raio, pagina 2 com 8 buffs).

## Traducao e areas de monstro (2026-11-07)

- `GETP Localization Localize:"<chave>"` traduz qualquer chave do jogo de fora (NGUI
  `Localization`, Core.dll). Ex.: `MonsterPositionList_Name_64` = "Niya Sniper (74)",
  `ItemList_ItemDescription_351002203`. O `XStringDefineProxy GetString` responde
  "StringTable not set up yet". Idioma: `Localization get_language` = EN.
- Areas de monstro: `MiniMapDocument GetMonsterPositionByID:<id>` (RowData: `ID`,
  `SceneID`, `Name` = chave, `Position` float[3], `Level` sempre 1). 192 areas (ids
  1..~200) em 16 cenas; o nivel vem no nome traduzido ("(74)").
  North Taklamakan (100003): 61-80; Roc Mountain (100005): 70-88; 104001..104004:
  81-99. Ex.: #62/#63 Niya Soldier 71 / Guard 73 em (2191, 1302); #64/#65 Niya
  Sniper 74 / Hunter 76 em (1314, 1200); #98 Antelope 83 em (1325, 620).

## Time (party) (2026-11-07)

- `XTeamDocument` (get_Doc): `get_bInTeam`, `get_bIsLeader`, `get_MyTeam`,
  `get_bAutoMatching`, `get_AutoRejectInvite`, `get_TeamJoinList`, `ReqTeamList(uint)`.
- Tudo passa por `ReqTeamOp(KKSG.TeamOperate, ulong, object, TeamMemberType, string,
  int, uint)` (7 args). `ENUM TeamOperate`: 1 CREATE, 2 JOIN, 3 LEAVE, 6 KICK,
  12 INVITE, 15 GET_FULL_DATA, 26 CHANGE_SETTING, 27 MEMBER_ASK_LEADER,
  28 MEMBERS_FOLLOW_LEADER, 29 LEADER_CALL_MEMBERS, 35 FAST_JOIN, 36 SET_AUTO_JOIN,
  38 JOIN_REQ_FETCH_LIST, 39 ACCEPT_ONE, 40 ACCEPT_ALL, 41/42 IGNORE. `TeamMemberType`:
  1 NORMAL, 2 HELPER, 3 USETICKET.
- Convite recebido: `TeamNotifyModalDlg` (`_OnInviteAgreeBtnClick`).
- Bonus de party (tela do jogo): 2 membros 5%, 3 10%, 4 15%, 5 20%, 6 25% de EXP e SP.
- Lista de times: `callsi XTeamDocument ReqTeamList 1 <expID>` (expID 1 = "Hunt") e
  `XTeamDocument _TeamList` (XTeamBriefData: `teamID` int, `currentMemberCount`,
  `totalMemberCount` 4 ou 6, `leaderLevel`, `leaderLine` = canal do lider (o mapa e o
  prefixo: 1xx Jangan, 3xx North Taklamakan, 5xx Roc Mountain), `IsAutoJoin`, `hasPwd`,
  `teamSettingInfo get_min_level/get_max_level/get_is_share_point/get_is_share_item`).
  Em 2026-11-07 ~21:52: 79 times, todos "Hunt"; 36 em Roc Mountain, 4 no North Taklamakan.
- ENTRAR: `callsi XTeamView TryJoinTeam 2 <teamID> 1` (PROVADO ao vivo: char principal entrou no
  #6003, auto-join, 4/6 -> 6/6, em ~4 s; `get_bInTeam` true). Sem extensao no engine.
- Meu time: `XTeamDocument _MyTeam` (`members` List<XTeamMember>: `briefData name/level/
  uid`, `sceneID` do membro, `currHp`). O `ReqTeamOp` (7 args) segue sem uso.
- Party completa (2026-11-13, codigo do cliente; caminhos do GETP conferidos ao vivo, so leitura):
  criar = `ReqTeamOp` op 1 com `o` nulo (usa o ajuste padrao, expID 1 "Hunt"; o jogo abre a
  `XTeamView` no sucesso); convidar = op 12 com `q:<roleid>`; entrada automatica = op 36 `q:1`
  (liga/desliga; ler `_MyTeam teamBrief IsAutoJoin`); pedidos = op 38 (busca, enche
  `XTeamDocument _joinList`) e op 40 (aceita todos). Quem da pra convidar:
  `callx XTeamInviteDocument ReqInviteList 1 -- i:<3 amigo|2 guilda|1 mapa>` e
  `XTeamInviteDocument m_InviteList` (so livres; `name`, `uid` 64 bits).
- Convite recebido: `TeamNotifyModalDlg m_CurrentInviteData` (`inviteID`, `invitorName`,
  `invitorRelation m_Relation` 1 amigo, 2 guilda, 4 outro; nulo sem convite). Aceitar:
  `callp TeamNotifyModalDlg _OnInviteAgreeBtnClick 1` (o botao; fecha a janela). Sem resposta a
  janela recusa sozinha no fim do tempo.
- Seguir o lider (Auto Trace): op 28 `TEAM_MEMBERS_FOLLOW_LEADER` e liga/desliga; estado em
  `XTeamFightMgr get_IsFollowing`. Seguindo, `XTeamFightMgr.StartFollow` troca a arvore da IA
  pela `AutoFight_Team` e liga a IA: anda atras do lider (ate de mapa, pelo TeleportNavigate)
  e caca em volta dele (18 m). `StopFollow` DESLIGA a IA: quem parar de seguir perto de
  monstro precisa religar a caca. O `ResetBehaviorTree` (e o `SetAutoEnable` do liga caca)
  respeita o Follow.
- Buff de skill na party (2026-11-24, char principal, so leitura: GETP, OBJV, ENUM e FIND, sem
  acao). O auto-play do jogo ja buffa aliado, sem cast manual. A arvore da IA do char
  (`XEntityMgr get_Player _ai _behavior_tree _tree_name` = `AutoFight_Player`; percorrida no
  vivo por OBJV de `_root _child` e `_list_node get_Item:i`) tem, logo depois do ramo de pegar
  item e antes de procurar monstro, a sequencia `AIRuntimeInstallLoopSkill` ->
  `AIRuntimeDoSelectSkillAndAlly` (alvo `allytarget`) -> `AIRunTimeTargetInCastRange` +
  `AIRuntimeDoCastSkill` (ou `AIRuntimeNavToTarget` ate o aliado). O ramo de ataque tambem
  tem `AIRuntimeDoSelectSkillAndTarget` com `_ally_target_name` = `allytarget`.
  Quem vem primeiro e a opcao `XOptionsDefine.PriorBuffTarget` = 4040, enum
  `PriorityBuffType` 0 Leader, 1 Member, 2 Self; a IA guarda em `XAIComponent
  _priorityBuffType` (0x174, `get_PriorityBuffType`). Lidos juntos: 4040 = 1 e
  `_priorityBuffType` = 1, como `PriorTarget` 4020 = 0 e `_priorityTargetType` = 0
  (`PriorityTargetType` 0 Default, 1 Enemy, 2 Role). Gravar: o mesmo `SetValue(4040, v, 1)`
  das outras opcoes do Treino. Outros: `XSkillCore SkillTargetsAlly()`,
  `BattleSkillHandler ImpCast(int)` (cast pelo botao da barra, nao usado).
  Sem prova ao vivo: o buff caindo de fato num membro (o char estava sem party) e a arvore
  `AutoFight_Team` do Follow (nao percorrida).

## Auto-play: ponto de nascimento da IA (2026-11-07)

- `XEntityMgr get_Player _ai` e o `XAIComponent`: `_born_pos` (Vector3 em 0x9c), `_is_wander`,
  `_wander_range` (20 m), `_target`, `_targets`. Sem alvo, o auto-play vaga em volta do `_born_pos`,
  que fica onde o char apareceu ao logar ou reviver. Metodos: `ResetBornPosition()` (fixa no lugar
  atual), `SetBornPostion(Vector3)`, `get_BornPosition`, `IsOutOfWanderRange`, `ResetAIData`.
- Visto: depois de relogar no pilar de reviver do oasis do North Taklamakan (1475, 1050; zona Peace),
  o char saia de qualquer ponto do mapa pro oasis e parava. `callp XEntityMgr get_Player _ai
  ResetBornPosition 0` no ponto resolveu (app 0.99.0).
- Mochila: `XBagDocument ItemBag Items` (List<XItem>: `itemID`, `itemCount`, `bBinding`, `uid`, `itemConf`
  com `ItemType`/`ItemQuality` (byte), `ReqLevel` (int16), `CanSell`, `SellGoldPrice`); o GETP le byte e
  int16 como int32 (mascarar). Nome: `Localization Localize:"ItemList_ItemName_<id>"`.
  `GetEmptySlotCount` (ja veio -97 logo depois de reconectar).
- Time: sair = `callp XTeamView _MyTeamHandler _DoLeaveFromTeam 1`; criar = `callp XTeamView
  _TeamListHandler _OnCreateClick 1` (sai sem entrada automatica). Depois da atualizacao das 07:52 o
  `TryJoinTeam` e o match automatico (`ForceMatching`/`ToggleMatching`) nao entram em time nenhum.
- Login da conta: tela NATIVA do SDK da Gamo (Android). Menu "Login with Google/Login with ID/Play as
  Guest"; formulario EditText ID, EditText senha (password=true), Button Login. O uiautomator devolve o
  texto do campo de senha em claro: nunca imprimir texto de EditText.

## Travamento na troca de cena (2026-11-07)

- Sintoma: no voo do teleporte entre mapas o cliente para no ceu, o char sai de mundo e a cena
  (`XScene get_SceneID`) nao muda. Causa (logcat): `XGame.SwitchTo` -> `XWorldStage.OnLeaveScene` ->
  `UIManager.OnLeaveScene` -> `DlgBase.UnLoad` com NullReferenceException. A janela quebrada era o
  `Team/TeamInputPasswordDlg` ("UI missing" a cada frame), aberto pelo `TryJoinTeam 2 <id> 1` (o bool
  pede senha) e ausente no cliente 2.3.14 depois da atualizacao. Entrar por
  `callx XTeamDocument ReqTeamOp 7 -- i:2 q:<id> n i:1 s: i:0 u:0` nao abre a janela.
- Qualquer dialogo quebrado ("UI missing" no logcat) derruba a proxima troca de cena: so reiniciar o jogo limpa.

## Filtro de monstros: trocar o alvo do auto-play (2026-11-24)

Pesquisa ao vivo (char principal Lv.87, North Taklamakan cena 100003, Niya Mage/Shaman Lv.77-78,
auto-play ligado), so com comandos que o engine ja tem (GETP, ENTS, OBJV, FIND, `callx`).

- Quem escolhe o alvo: os nos da behavior tree (`AIRunTimeFindTargetByDist`, `...ByType`,
  `...ByTask`, `...ByHitLevel`, `...ByCircle`) chamam o `XAIGeneralMgr` (singleton `get_singleton`):
  `FindTargetByDistance(GameObject, float, bool, float, float, int)`, `FindTargetByTask(GameObject,
  uint)`, `FindTargetByHartedList`, `DoSelectNearest`... Tudo no XMainClient (interpretado): pela
  parede do HybridCLR nao da pra hookar a busca e filtrar ali dentro.
- `XAIComponent` (o `_ai` do jogador), campos lidos pelo OBJV: `_targets` 0xf8
  (List<XEntity>), `_target` 0x118, `_target_type` 0x144, `_ignore_type` 0x160 (int, 0 no char),
  `_target_monster` 0x164 (int, 0), `_priorityTargetType` 0x170 (`PriorityTargetType`: 0 Default,
  1 Enemy, 2 Role). Getters `get_IgnoreTargetType`, `get_TargetMonster`, `get_PriorityTargetType`;
  NAO ha setter desses tres, e o engine nao tem comando de escrever campo. Hipotese nao testada:
  `_ignore_type` seria mascara de `EnitityType` lida pelo FindTarget (filtro por categoria nativo)
  e `_target_monster` o monstro preferido. Testar exige um comando novo de escrita de campo.
- **O alvo gruda**: amostrando o ENTS a cada 0,5 s, o `_target` fica no mesmo monstro ate ele
  morrer (as vezes passa por 0 enquanto anda ou casta skill e volta pro mesmo). Depois da morte a BT
  escolhe o proximo sozinha.
- **Trocar o alvo FUNCIONA sem desligar a caca (provado)**:
  `SKIL callx XEntityMgr get_Player _ai SetTarget 1 -- o:XEntityMgr|GetAll|get_Item:<idx>`.
  Com o char indo pro alvo A, o `SetTarget(B)` mudou o `_target` em < 0,8 s; o char andou 30 m
  ate B, matou B e a BT voltou a escolher alvo sozinha. `AutoPlayOn` ficou 1 o tempo todo.
  Repetido no meio da luta (A ja apanhando): foi pra B (um Champion) e matou. Se a lista de odio
  (`_enmity_list`, `FindTargetByHartedList`) puxa o char de volta pra um monstro ignorado que
  esta batendo nele ficou inconclusivo: ali os monstros morrem em ~3 s.
- Id do monstro: o ENTS e o GETP (`get_ID`) dao so os 32 bits baixos. O id real e UInt64 com bit
  alto (`_attr _id` = 0x1000000000059fb5 pra 368565), por isso `XEntityMgr GetEntity:<id>`
  pelo caminho volta nulo. Achar o objeto pelo indice do `GetAll` (comparando `get_ID`) e passar
  com `o:`; ou `q:<id64>` num metodo que receba UInt64.
- Especie do monstro: `get_Attributes _type_id` (UInt32 em 0x5c do `XOthersAttributes`):
  Niya Mage 310011, Niya Shaman 310012. E a chave estavel pro filtro (o nome e traduzido). O
  ENTS ainda nao manda o `_type_id`.
- Categoria: o Champion ("Niya Shaman - Champion", 23064 HP contra 11532 do normal) veio com o
  mesmo `_eEntity_Type` 0x19 dos normais, sem o bit Elite 0x80. Separar normal/champion/boss pelo
  tipo nao basta: usar o sufixo do nome, o HP maximo ou o `_type_id`.
- Engine (filtro de monstros): `TARG <id>` faz essa troca sem o indice, achando o monstro pelo id na
  hora, e o ENTS passa a mandar o `_type_id` como 10o elemento. Tag propria porque um `SKIL` com corpo
  desconhecido, num engine antigo, cai no liga/desliga da caca pelos digitos do corpo.
- Especie diferente com o mesmo nome: no mesmo ponto apareceu "Niya Mage" de 111700 de HP (o comum
  tem 11170), que nao caiu no filtro do 310011. O nome nao separa especie; o `_type_id` e o HP maximo sim.

## Sair de cena, relogio do servidor e canal na mao (2026-11-26)

- Tudo reaproveita chamadas ja usadas; nada mandado ao jogo nesta data (o char
  principal estava cacando na cena 100003). O engine manda um quadro `OKAY {}` ao
  conectar: cliente de teste que para no primeiro quadro le isso como resposta vazia.
- Sair da cena: `calls XScene ReqLeaveScene 0` (o botao de sair da cena; o Qigong ja
  usa no Guild Hall). Instancia = cena abaixo de 100000 (`WORLD_SCENE_MIN`, mundo
  aberto comeca em 100001) ou torre (`XScene _scene_type` 16, cena 102000 + andar,
  acima do limite). Na torre e na arena da Sekhmet a saida por esse metodo segue sem
  prova ao vivo.
- Relogio: hora do aparelho + `XServerTimeMgr get_ServerTimeZone` (8). O dia do jogo
  vira as 05:00 do servidor (21:00 UTC).
- Canal na mao: mesma lista do Treino (`RequestSceneLineInfo`, `_listLine`) e
  `ReqChangeLine`. Recusado com `XLevelStatistics get_IsInFightingState` verdadeiro
  (o jogo ignora a troca em combate). Em instancia a lista nao e lida (fica a do
  ultimo mapa aberto).

## Versao Europa: com.hive.silkroad (2026-11-27)

APK proprio da Hive, lancamento em 2026-11-30. Instalado no MuMu (Android 12,
`emulator-5554`) ao lado do Global, so observado em runtime com o engine
injetado (nenhum arquivo do jogo foi decifrado).

- Pacote `com.hive.silkroad`, versao 0.0.12 (tela de login: 0.0.12.4.20),
  Unity **6000.0.77f1** (o Global 2.3.12 esta em 6000.0.60f1). Mesmo conjunto
  de libs arm64 e o mesmo `libmain.so` de 6696 bytes (md5 do original da Europa:
  `1ba9bf57873cc8bf776b400b33c27daa`). A troca do `libmain.so` funciona igual.
- Engine subiu sem crash: API do IL2CPP por dlsym, hooks em
  `UnityMainThreadDispatcher.Update` e `UICamera.Update` chamando, 88
  assemblies com `XMainClient`, canal na 27100. Pasta de dados:
  `/data/data/com.hive.silkroad/files`.
- As 65 classes que o app cita nos comandos (`XEntityMgr`, `XTaskDocument`,
  `XRechargeDocument`, `XActivityDocument`, `XServerTimeMgr`, `DownloadPkgDlg`,
  `XLoginView`, `XSelectCharView` e o resto) existem com o mesmo nome, achadas
  uma a uma por `FIND`. `XEntityMgr` tem `get_singleton` e `get_Player`, e o
  `<Player>k__BackingField` esta em `+0xf8`, como no Global.
- Login: abre na tela nativa do SDK (fora do Unity) com os mesmos textos do
  Global, "Login with Google" / "Login with ID" / "Play as Guest", e o
  formulario do "Login with ID" tem `EditText` de ID, `EditText` de senha e
  `Button` "Login" (+ "Register"). O `nextSdkStep` reconhece as duas telas.
- Sem prova: login de verdade (sem conta da Europa e servidor fechado),
  telas depois do SDK (servidor, char), estado em mundo, metodos e campos alem
  dos nomes de classe, e os IPs dos servidores pra VPN.

## Horse Racing (2026-12-04)

Mapeado ao vivo, só leitura (FIND, ENUM, OBJV, GETP), com a corrida fechada.

- Sistema `XSys_MulActivity_Race` 553 (`ENUM XSysDefine`). Aberto:
  `XActivityDocument IsMulActivityOpening:553`, mesmo cache da Sekhmet.
- `GetMulActivityInfoBySystem:553` é um `MulActivityInfo`: `roleLevel` 0x14 (25),
  `state` 0x18 (`MulActivityState`: Lock 0, Grey 1, WillOpen 2, PreOpen 3, Open 4,
  Prepare 5), `startTime`/`endTime` 0x30/0x34 (0 fora do dia), `dayjoincount` 0x38,
  `Row` 0x50. Na `Row`: `OpenWeek` "1|3|5", `DayCountMax` 1, `PrepareTime` 10.
- Cena: `XGlobalConfig GetInt:"HorseSceneID"` = 51. `SceneType`: SCENE_HORSE 34,
  SCENE_HORSE_RACE 35 (e SCENE_WEEKEND4V4_HORSERACING 52, outro modo).
- `XRaceDocument` (`get_Doc`): campo `RaceHandler` (0x40, `RaceBattleHandler`), nulo
  fora da corrida. Métodos: `ReqRaceAllInfo`, `RefreshRank`, `RefreshTime`,
  `RaceComplete(HorseFinal)`, `UseDoodad`. Nenhum "entrar": a entrada é a
  `RaceEntranceView.SendEnterScene` (botão) e o app usa `XScene ReqEnterScene(51, 0)`.
- Sem prova: a entrada, o `RaceHandler` durante a corrida e o fim; conferir na
  próxima abertura (seg, qua, sex).

## Lista da mochila e do armazem no painel (2026-12-14, confirmado ao vivo)

Tudo por `GETP`/`OBJV`/`KEYS`/`FIND`, so leitura, no engine ja injetado, com o char (nivel 88) no mundo e o bot
caçando. Nenhuma acao no jogo; nada de injecao (o engine ja estava ativo, base de backup intocada).
Conferido tambem por teste manual do usuario em 2026-12-14: o print da mochila e do armazem no jogo bate com as
listas do app e os botoes "Ler mochila" e "Ler armazem" funcionaram.

- Mochila: `XBagDocument ItemBag Items get_Count` (268 na leitura) e, por espaco, `get_Item:<i> itemID`, `itemCount`,
  `bBinding`; nome por `Localization Localize:"ItemList_ItemName_<id>"` (todos os 268 e os 55 do armazem vieram
  traduzidos, em ingles). Espacos livres: `XBagDocument GetEmptySlotCount` (25; negativo, como o -97 de logo depois
  de reconectar, nao conta). Soma por item conferida com `XBagDocument GetItemCount:<id>,0` (bateu em 10 de 11 ids;
  a divergencia foi a pocao de MP, que o bot gastou entre as duas leituras: 25 viraram 3. A lista nao e um retrato
  exato com o bot cacando).
- **Formato do GETP inteiro:** toda resposta vem como `{"ok":true,"int":N,"bool":B}` com `bool = (N != 0)`, ate para
  quantidade (25 vem com `bool:true`). `bBinding` e inteiro 0 ou 1 (`{"int":1,"bool":true}` preso,
  `{"int":0,"bool":false}` nao preso), nao um bool de verdade. Indice fora da lista:
  `{"ok":false,"erro":"indice fora: get_Item:55"}`. Na mochila, 259 de 268 itens estavam presos; no armazem, 37 de 55
  (os bichos, como Penguin e Fox, nao).
- **Armazem = `XVaultItemDocument`** (o "Vault"; nenhuma classe de documento tem "Ware" no nome). Lista de itens:
  `XVaultItemDocument m_vaultBag Items` (ou `XVaultItemDocument get_VaultBag Items`), o mesmo tipo `XBag` da mochila,
  com `get_Count`, `get_Item:<i> itemID|itemCount|bBinding` iguais. Leu 55 itens (indice 55 recusa). Funciona com a
  janela do armazem fechada (`IsOpenVaultDlg` = 0): o documento e preenchido no login (`InitVaultItem`) e mantido
  pelo `PtcG2C_WareHouseItemChangedNtf`. Outros membros vistos: `get_NumOfFreeSlots` 40, `get_NumOfPaidSlots` 260,
  `GetTotalExpandedSlots` 60 (a conta de capacidade nao foi conferida, entao o painel nao mostra espacos livres do
  armazem), `m_expandNum`/`m_expandTimes` 20, `GetVaultItemByUID(ulong)`, `IsOpenVaultDlg`, `CloseVaultDlg`.
- **Como achei:** `FIND Ware` so devolveu tipos de rede (`KKSG.WareHouseItemChanged`, `WareHouseExpandData`,
  `Process_PtcG2C_WareHouseItemChangedNtf`...), `FIND Storage` so `FashionStorage*`, `FIND Depot` nada e `FIND Bank` so
  `ArtifactBuffBank`; o `OBJV XBagDocument` mostrou `ItemBag`, `EquipBag`, `EmblemBag`, `ArtifactBag` e nenhum cofre.
  Entao listei todos os documentos: `OBJV XBagDocument _host` (o `XDocuments`) tem `_componentsDict`
  (`Dictionary<UInt32,XComponent>`, 245 documentos); `KEYS XBagDocument _host _componentsDict` da as chaves e
  `GETP XBagDocument _host _componentsDict get_Item:<chave> GetType get_Name` da o nome de cada um (a chave pode ser
  negativa). Entre eles, `XVaultItemDocument` (alem de `ArtifactBagDocument`, `XFashionStorageDocument` e
  `AuctionHouseDocument`); `OBJV XVaultItemDocument` mostrou o campo `m_vaultBag : XBag`. A mesma receita serve para
  achar qualquer documento que a busca por nome de classe nao ache.
- Falha de leitura: o engine vivo recusa campo ou classe que nao existe com `{"ok":false,"erro":...}` (resposta; a
  lista segue com "?"); timeout, conexao fechada ou `ok:false` sem `erro` contam como engine pendurado
  (`isTransportError`). 3 pendurados seguidos no `itemID` (a conta atravessa os lotes de leitura), ou 3 acumulados em
  `itemCount`/nome/`bBinding` (so um espaco sem falha zera), levam ao aborto com "leitura interrompida", mas um lote
  que levaria ao aborto e lido UMA vez de novo antes (soluco do engine derruba os 4 espacos em voo juntos). Medido num
  engine falso local que fica mudo: aborto por `itemID` ~8 s (2 lotes x 4 s), por falhas so de
  `itemCount`/nome/`bBinding` ~24 s (3 leituras de 4 s por espaco, 2 lotes); so o `get_Count` pendurado custa 4 s.
- Tempo (so leitura, 2026-12-14, 269 itens, 2 repeticoes com ordem alternada, bot cacando): sequencial a frio (nomes
  sem cache) 36,0 a 36,5 s; sequencial a quente (nomes em cache) 27,7 a 28,6 s; lotes de 4 a frio 4,2 a 4,5 s; lotes de
  4 a quente 3,7 a 4,3 s; armazem (55 itens) 1,1 s a frio. Cada `GETP` e uma conexao curta pelo `adb forward`
  (~35 ms sequencial). O cache de nomes vale ~8 s no sequencial e <0,5 s em lotes; com o mesmo estado de cache os
  lotes ficam ~8x a 9x mais rapidos, acima do teorico de 4x, e a causa nao foi separada (hipotese nao testada: o
  engine atende conexoes simultaneas no mesmo ciclo e a latencia por leitura nao soma).
- Cofre recem-logado: o documento pode existir sem ter sido preenchido pelo servidor (`InitVaultItem`), e a leitura
  mostraria 0 itens, igual a um cofre vazio. Nenhum campo lido distingue os dois casos (`m_numOfFreeSlots` e
  `m_numOfPaidSlots` marcavam 0 no `OBJV` enquanto os getters deram 40 e 260, entao os getters provavelmente sao calculados e nao
  indicam carga); nao deu para testar com um login novo sem derrubar o jogo em uso. O painel avisa no resumo de 0
  itens.

## Cura de veneno e queimadura no auto-play (2026-12-14, so leitura ao vivo)

Pergunta do roadmap: o auto-play do jogo usa remedio de debuff? Achado: **o jogo tem o espaco, e o bot nao o vigiava.**

- O enum `XOptionsDefine` (`ENUM XOptionsDefine`) tem, junto das opcoes do auto-play (4001..4042), **`StripEffectThreshold` = 4013**
  e **`StripHamfulEffectItem` = 4038** (a grafia "Hamful" e do jogo): o espaco do item de "remover efeito nocivo", ao lado dos
  espacos de pocao (HpHealItem1/2 4034/4035, MpHealItem1/2 4036/4037). Le com `XOptionsDocument GetValue:<id>`.
- No char de teste (char principal, Lv.88, auto-play ligado): `GetValue:4038` = 351002204, que o jogo traduz como "Special Universal Pill
  (small)", descricao "Reduce duration of abnormal statuses." (`Localization Localize:"ItemList_ItemName_351002204"` e
  `..._ItemDescription_...`), com 5619 unidades (`XBagDocument GetItemCount:351002204,0`); `GetValue:4013` = 5.
- Antes, o bot lia so os 4 espacos de pocao (`readSupply`) e avisava quando HP ou MP acabavam. O espaco 4038 ficava de fora, e o
  comentario de `ai.ts` o chamava de espaco de MP (errado). Agora `SUPPLY_SLOTS.strip = [4038]` entra na leitura de suprimentos
  e o aviso "sem remedio de efeito nocivo" sai quando ha item configurado no espaco e o estoque chega a 0. Espaco vazio nao avisa
  (o remedio e opcional no jogo).
- **Sem prova ao vivo:** (1) que o auto-play de fato gasta o item quando aparece veneno ou queimadura (nenhum debuff apareceu
  durante a sondagem, e provocar um seria agir no jogo); (2) o que `StripEffectThreshold` = 5 significa (numero de efeitos? %?);
  (3) se o AutoBuy repoe esse item como repoe as pocoes; (4) se "efeito nocivo" cobre exatamente veneno e queimadura. O nome e a
  descricao do item ("reduz a duracao de estados anormais") sustentam que cobre debuffs, nada alem disso. Para provar: ver
  `BUFS` (aba Status, Buffs) com um debuff ativo e a contagem do item caindo.
- Nao ha como saber o debuff ativo pelo engine hoje: o `BUFS` lista os buffs do char, mas os ids/chaves de veneno e queimadura
  nao foram achados (a chave e `BuffList_BuffName_<id>_<nivel>`; sem enumerar a tabela de buffs nao ha como filtrar por tipo).
  Por isso o bot nao aciona cura sozinho: so vigia o estoque do que o jogo ja usa.

## Avisos de amigo online e mensagem privada (2026-12-14, so leitura ao vivo)

Mapeado com `FIND Friend`, `OBJV` e `GETP` no engine ja injetado (char principal, Lv.88, sem agir no jogo).

- **`XFriendsDocument` nao guarda a lista de amigos.** `OBJV` mostra so `m_listPlatFriendsRank` e `m_selfPlatRank` (amigos da
  plataforma, tipo QQ, nulos aqui), `_FriendsVipInfo`, `syncFriendsData` (0), `entertimer` e `lastRequestAll` (hora unix do
  ultimo `ReqFriendsInfo`, 1797279579 = hoje). `get_FriendsTabCount` = 9 e `GetFriendsTabItemByIndex:<i>` devolvem as ABAS da
  tela de amigos (`RowData`: `TabID`, `TabName`, `NumLimit` 200), nao amigos. O roadmap apontava este documento: nao e ele.
- **A lista que o cliente usa fica no `XChatDocument`:** `XChatDocument ChatFriendList` (`List<ChatFriendData>` em 0x68). Cada
  `ChatFriendData` tem `get_isOnline` (bool), `get_friendData` (`KKSG.Friend2Client`: `get_name`, `get_roleid`, `get_level`,
  `get_lastlogin`, `get_guildname`...) e `get_degreelevel`. Os nomes dos getters vieram do `FIND`; o caminho
  `ChatFriendList get_Item:<i> get_isOnline` e `... get_friendData get_name` e o que o app le.
- **SEM PROVA AO VIVO:** nesta conta `XChatDocument ChatFriendList get_Count` = 0, e `XFriendsView friendData`,
  `blockFriendData`, `applyData` e `sentData` tambem 0 (a `XFriendsView` e a tela, `m_bLoaded` = 0). Nao sei se o char nao tem
  amigos ou se a lista so enche com a tela de amigos aberta (o jogo pede com `ReqFriendsInfo`, uma chamada de rede que nao fiz:
  seria agir no jogo). Por isso os getters dos itens (`get_isOnline`, `get_friendData get_name`) nunca foram lidos num objeto
  real; o parser e os testes usam o formato dos nomes do `FIND`. Pra provar: um amigo na lista do jogo e ele entrando online.
  O painel mostra "Amigos: N online de M" pra conferir com a tela do jogo e, com M = 0, avisa que a lista pode estar vazia.
- **Convencao do GETP confirmada:** o `bool` e confiavel e o `int` de um campo bool traz lixo nos bytes de cima
  (`isSelfSender` falso: `int` 1073741824 / -1073741824 / -805306368 e `bool` false; verdadeiro: `int` 1610612737, `bool` true).
  Por isso o leitor de amigos usa `bool` e nunca `int != 0`.
- **Mensagem privada = canal 3 do `XChatDocument GetChatInfoList:3`** (o que o painel ja le desde a 0.148.0). Lido hoje: 2
  mensagens (ids 2 e 3), as duas `isSelfSender` true (enviadas pelo proprio char), `mSenderName` = o proprio char, `mReceiverName` =
  destinatario; `GetChatInfoList:1` (Mundo) e `:2` (Guilda) tem 201 cada, `:7` (Party) da "campo nulo" fora de party.
  `_idCounter` do documento = 3205. Uma leitura so das novas (sem nenhuma) custa 2 GETP (`get_Count` e o `id` da ultima): 88 ms.
- **SEM PROVA AO VIVO:** o aviso com uma mensagem RECEBIDA (`isSelfSender` false no canal 3). O caminho e o mesmo do chat do
  painel, so que o aviso exige `self` false e `id` novo. Pra provar: mandar um sussurro pro char principal de outro char.
- O aviso nao leva o texto da mensagem: o log vira diagnostico que o usuario manda pra fora e o Telegram e de terceiro.

## Gold e drops por hora nas Estatisticas (2026-12-14, so leitura ao vivo)

Nada de engine novo: o painel mede com leituras que o app ja fazia.

- **Gold:** `XBagDocument GetItemCount:1,0` (item virtual 1). Lido ao vivo: 256.816.397 (29 ms). 0 ou negativo com gold antes e
  leitura de jogo recarregando, nao valor.
- **Total por item: `XBagDocument GetItemCount:<id>,0`.** Conferido ao vivo contra a soma de `itemCount` de todos os espacos da
  mochila (271 espacos, 244 ids diferentes): **0 diferencas em 244**. Ou seja, o `GetItemCount` soma os presos e os nao presos do
  `ItemBag` e nao conta o equipado nem o armazem. A varredura dos espacos (`get_Item:<i> itemID`) so serve pra descobrir QUAIS
  ids existem; o total vem do `GetItemCount`, que e um valor so e nao depende da ordem dos espacos (a caca e a venda reordenam
  a mochila no meio de uma leitura espaco a espaco, e isso fabricaria drop falso).
- **Custo:** gold sozinho 29 ms; mochila inteira (271 itemID + 244 totais, lotes de 4 conexoes) 4,3 s. O app le o gold a cada
  30 s e a mochila a cada 3 min, e nao le nada com o bot parado, o jogo fechado ou o char fora de mundo.
- **O que NAO conta como drop** (por que o delta bruto da mochila engana):
  - queda de quantidade (venda, uso de pocao): so aumento conta;
  - os itens dos espacos de pocao e de remedio do auto-play (`XOptionsDocument GetValue:4034..4038`; no char de teste
    351002105, 351002115, 351002107, 351002115 e 351002204): a reposicao do AutoBuy sobe a pocao e nao e drop;
  - o gold da venda de lixo do proprio bot (`main/sell.ts` credita o gold a cada venda; a venda em andamento pausa a medicao);
  - qualquer rodada em que uma atividade (Guild, Torre, Continental, Firm, Sekhmet, Guild Boss, Horse Racing), o login ou o
    vigia estava ativo: so renova a base, porque o premio ou o gasto da atividade nao e farm;
  - leitura da mochila que nao fechou (espaco ilegivel, total que falhou, mais de 500 espacos): descarta a base de itens.
- **Limites conhecidos (sem como separar so por leitura):** venda ou deposito feitos na mao no jogo (a venda na mao entra como
  gold ganho); item tirado do armazem ou desequipado (a peca equipada que volta pra mochila) conta como drop; item que o char
  pegou e vendeu dentro dos mesmos 3 min some do saldo; um id que nunca apareceu na base e chega ja com uma pilha (varredura que
  perdeu o espaco) conta a pilha inteira como drop uma vez.
- **Janela ao vivo (so leitura, bot cacando, 6 leituras da mochila em 5,5 min, o codigo real do app):** gold 256.816.895 ->
  256.813.895, com ganho 6.120 e gasto 9.120 (saldo -3.000: a caca gasta mais em pocao que rende em gold); drops 12 unidades em
  5 ids (5136 x3, 5152 x4, 410000109 x2, 410000111 x2, 351002110 x1), cada subida de 1 a 2 unidades por leitura, nenhuma queda
  virou drop. **Nao provado ao vivo:** o desconto da venda do lixo (`main/sell.ts`) rodando de verdade (so em teste com
  engine falso) e o painel desenhado (a janela do app nao foi aberta; o usuario ja tem o app instalado rodando).
