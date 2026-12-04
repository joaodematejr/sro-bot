import assert from "node:assert";
import { test } from "node:test";

import {
  afterHorseRaceStep,
  ENTER_MAX_TRIES,
  ENTER_RETRY_MS,
  enterRaceBody,
  EXIT_RETRY_MS,
  type HorseRaceSnapshot,
  HUNT_ON_BODY,
  isRaceScene,
  LEAVE_SCENE_BODY,
  LEAVE_TEAM_BODY,
  newHorseRaceMemory,
  nextHorseRaceStep,
  observeHorseRace,
  RACE_IDLE_MAX_MS,
  SCENE_TYPE_HORSE,
  SCENE_TYPE_HORSE_RACE,
} from "../horserace";

const base = (o: Partial<HorseRaceSnapshot> = {}): HorseRaceSnapshot => ({
  inWorld: true, level: 87, minLevel: 25, sceneId: 100003, sceneType: 1, inRaceScene: false, racing: false,
  open: true, joinedToday: false, inTeam: false, dead: false, autoPlay: false, ...o,
});
const inScene = (o: Partial<HorseRaceSnapshot> = {}) => base({ sceneId: 51, sceneType: SCENE_TYPE_HORSE_RACE, inRaceScene: true, ...o });

test("cena da corrida: tipos 34/35 ou o id da config", () => {
  assert.ok(isRaceScene(SCENE_TYPE_HORSE, 1));
  assert.ok(isRaceScene(SCENE_TYPE_HORSE_RACE, 1));
  assert.ok(isRaceScene(1, 51));
  assert.ok(!isRaceScene(1, 100003));
  assert.ok(!isRaceScene(1, -1, -1));
});

test("corpo da entrada usa o ReqEnterScene generico", () => {
  assert.equal(enterRaceBody(51), "callx XScene ReqEnterScene 2 -- u:51 q:0");
});

test("fechado, ja correu e nivel baixo", () => {
  const m = newHorseRaceMemory();
  assert.equal(nextHorseRaceStep(base({ open: false }), {}, m, 0).kind, "closed");
  assert.equal(nextHorseRaceStep(base({ joinedToday: true }), {}, m, 0).kind, "done");
  assert.equal(nextHorseRaceStep(base({ level: 20 }), {}, m, 0).kind, "fail");
  assert.equal(nextHorseRaceStep(null, {}, m, 0).kind, "fail");
  assert.equal(nextHorseRaceStep(base({ inWorld: false }), {}, m, 0).kind, "wait");
});

test("sai do Guild Hall e da party antes de entrar", () => {
  let m = newHorseRaceMemory();
  const hall = nextHorseRaceStep(base({ sceneType: 10 }), {}, m, 0);
  assert.ok(hall.kind === "act" && hall.body === LEAVE_SCENE_BODY);
  m = afterHorseRaceStep(m, hall, 0);
  assert.equal(nextHorseRaceStep(base({ sceneType: 10 }), {}, m, 1000).kind, "wait");
  const team = nextHorseRaceStep(base({ inTeam: true }), {}, m, 0);
  assert.ok(team.kind === "act" && team.body === LEAVE_TEAM_BODY);
  m = afterHorseRaceStep(m, team, 0);
  assert.equal(nextHorseRaceStep(base({ inTeam: true }), {}, m, 0).kind, "wait");
});

test("entra com intervalo e desiste depois do limite", () => {
  let m = newHorseRaceMemory();
  let now = 0;
  for (let i = 0; i < ENTER_MAX_TRIES; i++) {
    const s = nextHorseRaceStep(base(), {}, m, now);
    assert.ok(s.kind === "act" && s.id === "enter", `tentativa ${i}`);
    m = afterHorseRaceStep(m, s, now);
    assert.equal(nextHorseRaceStep(base(), {}, m, now + 1).kind, "wait");
    now += ENTER_RETRY_MS;
  }
  assert.equal(nextHorseRaceStep(base(), {}, m, now).kind, "fail");
});

test("na corrida liga o auto-play; no fim sai da cena", () => {
  let m = newHorseRaceMemory();
  const racing = inScene({ racing: true });
  m = observeHorseRace(m, racing, 0);
  const on = nextHorseRaceStep(racing, {}, m, 0);
  assert.ok(on.kind === "act" && on.body === HUNT_ON_BODY);
  assert.equal(nextHorseRaceStep(inScene({ racing: true, autoPlay: true }), {}, m, 0).kind, "wait");
  assert.equal(nextHorseRaceStep(racing, { autoPlay: false }, m, 0).kind, "wait");
  const after = inScene();
  m = observeHorseRace(m, after, 5000);
  const exit = nextHorseRaceStep(after, {}, m, 5000);
  assert.ok(exit.kind === "act" && exit.id === "exit" && exit.body === LEAVE_SCENE_BODY);
  m = afterHorseRaceStep(m, exit, 5000);
  assert.equal(nextHorseRaceStep(after, {}, m, 5000 + EXIT_RETRY_MS - 1).kind, "wait");
});

test("antes da largada espera; parado demais na cena, sai", () => {
  let m = newHorseRaceMemory();
  const waiting = inScene();
  m = observeHorseRace(m, waiting, 1000);
  assert.equal(nextHorseRaceStep(waiting, {}, m, 1000).kind, "wait");
  const late = nextHorseRaceStep(waiting, {}, m, 1000 + RACE_IDLE_MAX_MS);
  assert.ok(late.kind === "act" && late.id === "exit");
  // Fora da cena o relogio de parado zera.
  assert.equal(observeHorseRace(m, base(), 2000).idleSince, 0);
});
