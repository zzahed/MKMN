/**
 * The small platformer the unit writers of the prompt lab are asked about: its requirements, state, layout and units, the code that
 * works for each unit, and the `given` lines that set up the checks which run an answer.
 */
import type { Unit } from "./construct/types";

export const STATE = {
  mode: "playing", score: 0, coinCount: 0, lives: 3, time: 300, camera: 0,
  input: { left: false, right: false },
  player: { x: 40, y: 160, w: 16, h: 24, vx: 0, vy: 0, grounded: false },
  ground: [{ x: 0, y: 200, w: 400, h: 40 }, { x: 460, y: 200, w: 340, h: 40 }],
  platforms: [{ x: 200, y: 140, w: 48, h: 12 }],
  enemies: [{ x: 300, y: 176, w: 16, h: 24, vx: -1, vy: 0, alive: true }],
  coins: [{ x: 210, y: 120, w: 10, h: 10, taken: false }],
  flag: { x: 760, y: 120, w: 8, h: 80 }
};
export const LAYOUT = `<canvas id="stage" width="640" height="240"></canvas>
<div id="hud"></div>
<style>
body { margin: 0; background: #5c94fc; font-family: monospace; }
#stage { display: block; margin: 0 auto; background: #87ceeb; }
#hud { position: fixed; top: 6px; left: 12px; color: #fff; font-size: 16px; text-shadow: 1px 1px #000; }
</style>`;

export const HITS = "function hits(a, b) { return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y; }";
export const MOVE = "function moveThing(thing, dt) { return { ...thing, x: thing.x + (thing.vx || 0) * dt, y: thing.y + (thing.vy || 0) * dt }; }";
export const LAND = `function landOn(thing, solids) {
  if (thing.vy < 0) return { ...thing, grounded: false };
  for (const s of solids) {
    if (hits(thing, s) && thing.y + thing.h - thing.vy <= s.y + 1) return { ...thing, y: s.y - thing.h, vy: 0, grounded: true };
  }
  return { ...thing, grounded: false };
}`;
export const STOMP = "function stomps(player, enemy) { return hits(player, enemy) && player.vy > 0 && player.y + player.h - enemy.y <= enemy.h / 2; }";
export const COINS = `function collectCoins(player, coins) {
  let gained = 0;
  const list = coins.map((c) => { if (!c.taken && hits(player, c)) { gained++; return { ...c, taken: true }; } return c; });
  return { coins: list, gained };
}`;
export const TICK = `function onTick() {
  if (S.mode !== "playing") return;
  var p = { ...S.player, vx: (S.input.right ? 3 : 0) - (S.input.left ? 3 : 0), vy: S.player.vy + 0.5 };
  p = landOn(moveThing(p, 1), S.ground.concat(S.platforms));
  S.enemies = S.enemies.map(function (e) { return e.alive ? moveThing(e, 1) : e; });
  S.enemies.forEach(function (e, i) {
    if (!e.alive || !hits(p, e)) return;
    if (stomps(p, e)) { S.enemies[i] = { ...e, alive: false }; S.score += 100; p = { ...p, vy: -6 }; }
    else { S.lives -= 1; p = { ...p, x: 40, y: 160, vx: 0, vy: 0 }; }
  });
  if (p.y > 260) { S.lives -= 1; p = { ...p, x: 40, y: 160, vx: 0, vy: 0 }; }
  var got = collectCoins(p, S.coins);
  S.coins = got.coins; S.coinCount += got.gained; S.score += got.gained * 10;
  S.player = p;
  S.time -= 1 / 60;
  if (hits(p, S.flag)) S.mode = "won";
  else if (S.lives <= 0 || S.time <= 0) S.mode = "over";
}`;
export const JUMP = "function onJump() { if (S.mode === \"playing\" && S.player.grounded) { S.player = { ...S.player, vy: -9, grounded: false }; } }";
export const SCENE = `function drawScene() {
  ctx.fillStyle = "#87ceeb"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#8b5a2b";
  S.ground.concat(S.platforms).forEach(function (s) { ctx.fillRect(s.x - S.camera, s.y, s.w, s.h); });
  ctx.fillStyle = "#ffd700";
  S.coins.forEach(function (c) { if (!c.taken) ctx.fillRect(c.x - S.camera, c.y, c.w, c.h); });
  ctx.fillStyle = "#a0522d";
  S.enemies.forEach(function (e) { if (e.alive) ctx.fillRect(e.x - S.camera, e.y, e.w, e.h); });
  ctx.fillStyle = "#e52521";
  ctx.fillRect(S.player.x - S.camera, S.player.y, S.player.w, S.player.h);
}`;
export const HUD = "function drawHud() { var el = document.getElementById(\"hud\"); el.textContent = \"Score \" + S.score + \"   Lives \" + S.lives + \"   Time \" + Math.ceil(S.time); }";

export const flat = (code: string) => code.replace(/\s*\n\s*/g, " ");
const U = (kind: Unit["kind"], name: string, does: string, serves: string[], extra: Partial<Unit> = {}): Unit => ({ id: name, kind, name, does, serves, uses: [], examples: [], ...extra });

export const REQS = [
  "The player runs left and right with the arrow keys and jumps with the up arrow",
  "The player falls with gravity and stands on the ground and on platforms; there are holes in the ground",
  "Enemies walk; jumping on one from above kills it, touching it from the side costs a life",
  "Coins can be picked up and raise the score",
  "A countdown runs and the top bar shows score, lives and time",
  "Reaching the flag wins; no lives or no time left is game over"
].map((text, i) => ({ id: `R${i + 1}`, text }));

export const UNITS: Unit[] = [
  U("state", "S", "everything the program remembers: the mode, score, lives, time, camera, the keys, the player, the ground, platforms, enemies, coins and the flag", REQS.map((r) => r.id)),
  U("layout", "layout", "the page: a canvas for the scene and a box for the top bar", ["R5"]),
  U("fn", "hits", "true when two things with x, y, w, h overlap", ["R2", "R3"], { signature: "hits(a, b)" }),
  U("fn", "moveThing", "a copy of a thing moved by its speed for dt", ["R1", "R2"], { signature: "moveThing(thing, dt)" }),
  U("fn", "stomps", "true when the player lands on an enemy from above: they overlap, the player is falling and its feet are in the upper half of the enemy", ["R3"], { signature: "stomps(player, enemy)", uses: ["hits"], examples: [
    { call: "stomps({x:0,y:10,w:16,h:24,vx:0,vy:3},{x:4,y:30,w:16,h:24})", expect: "true" },
    { call: "stomps({x:0,y:30,w:16,h:24,vx:0,vy:0},{x:10,y:30,w:16,h:24})", expect: "false" }] }),
  U("fn", "landOn", "puts a thing that falls onto the top of the first solid it was above a moment ago: y on top of it, vy 0, grounded true; otherwise grounded false and nothing else changes; a thing that rises never lands", ["R2"], { signature: "landOn(thing, solids)", uses: ["hits"], examples: [
    { call: "landOn({x:0,y:178,w:16,h:24,vy:2},[{x:0,y:200,w:100,h:40}])", expect: "{x:0,y:176,w:16,h:24,vy:0,grounded:true}" },
    { call: "landOn({x:0,y:100,w:16,h:24,vy:2},[{x:0,y:200,w:100,h:40}])", expect: "{x:0,y:100,w:16,h:24,vy:2,grounded:false}" }] }),
  U("fn", "collectCoins", "marks the coins the player touches as taken and says how many were picked up now", ["R4"], { signature: "collectCoins(player, coins)", uses: ["hits"], examples: [
    { call: "collectCoins({x:0,y:0,w:10,h:10},[{x:5,y:5,w:4,h:4,taken:false}])", expect: "{coins:[{x:5,y:5,w:4,h:4,taken:true}],gained:1}" },
    { call: "collectCoins({x:0,y:0,w:10,h:10},[{x:50,y:5,w:4,h:4,taken:false}])", expect: "{coins:[{x:50,y:5,w:4,h:4,taken:false}],gained:0}" }] }),
  U("handler", "onTick", "one step of the game every 16 ms, only while playing: the player moves 3 left or right by the keys and falls (vy grows by 0.5) and lands on the ground and platforms; the enemies move; a stomp kills an enemy (+100, a small bounce), a side touch or a fall below y 260 costs a life and puts the player back at x 40, y 160; coins picked up give +10 and count in coinCount; the time goes down by 1/60; reaching the flag sets the mode to \"won\"; no lives or no time sets it to \"over\"", ["R1", "R2", "R3", "R4", "R5", "R6"], { on: "tick 16", uses: ["moveThing", "landOn", "hits", "stomps", "collectCoins"] }),
  U("handler", "onJump", "while playing and standing on something, the player jumps: vy becomes -9 and grounded false", ["R1"], { on: "keydown ArrowUp" }),
  U("view", "drawScene", "draws the sky, the ground and platforms, the coins not taken, the living enemies and the player as filled rectangles, each at its x minus S.camera", ["R1", "R2", "R3", "R4"], { into: "stage" }),
  U("view", "drawHud", "writes the score, the lives and the time left (rounded up) into the top bar", ["R5"], { into: "hud" })
];

export const given = (code: string) => `- given: ${flat(code)}`;
export const stateGiven = given(`var S = ${JSON.stringify(STATE)};`);
export const recorder = given(`var calls = [], ctx = new Proxy({}, { get: function (t, k) { return function () { calls.push([k].concat([].slice.call(arguments))); }; }, set: function () { return true; } }), canvas = { width: 640, height: 240, getContext: function () { return ctx; } }; var document = { getElementById: function () { return canvas; } };`);
export const boxes = given(`var els = {}, document = { getElementById: function (id) { return els[id] || (els[id] = { textContent: "", innerHTML: "" }); } };`);
