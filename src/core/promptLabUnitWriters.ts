/**
 * The prompts of the writers of the construction engine, one per kind of unit, for the prompt lab. They are made by the engine's own
 * context builder and instructions (`ContextEngine`, `WRITE_INSTRUCTIONS`), so the model is asked exactly what a real build asks of it,
 * for the units of a small platformer. Each has the code that works as its ideal and CODE CHECKS (`run`, `loads`): the answer is run, so
 * the score tells whether the unit works, not whether it looks like the ideal.
 */
import { ContextEngine } from "./construct/context";
import { WRITE_INSTRUCTIONS } from "./construct/docs";
import type { Plan } from "./construct/types";
import { STATE, LAYOUT, HITS, MOVE, LAND, STOMP, COINS, TICK, JUMP, SCENE, HUD, REQS, UNITS, given, stateGiven, recorder, boxes } from "./promptLabUnitFixtures";

interface Spec { name: string; unit: string; ideal: string; checks: string[] }
const SPECS: Spec[] = [
  { name: "U1 the state", unit: "S", ideal: JSON.stringify(STATE, null, 2), checks: ["json", 'contains: "mode"', 'contains: "player"', 'contains: "enemies"', 'regex: "(input|keys)"', 'regex: "w"\\s*:', "not: //", "not: function", "not: []"] },
  { name: "U2 the layout", unit: "layout", ideal: LAYOUT, checks: ['contains: <canvas id="stage"', 'contains: id="hud"', "regex: <style", "not: <script", "not: <body", "not: <html"] },
  { name: "U3 stomps (a function with examples)", unit: "stomps", ideal: STOMP, checks: [
    given(HITS), "loads",
    "run: stomps({x:0,y:10,w:16,h:24,vx:0,vy:3},{x:4,y:30,w:16,h:24}) => true",
    "run: stomps({x:0,y:30,w:16,h:24,vx:0,vy:0},{x:10,y:30,w:16,h:24}) => false",
    "run: stomps({x:0,y:10,w:16,h:24,vx:0,vy:-2},{x:4,y:30,w:16,h:24}) => false",
    "run: stomps({x:0,y:0,w:16,h:24,vx:0,vy:3},{x:100,y:30,w:16,h:24}) => false",
    "run: stomps({x:0,y:20,w:16,h:24,vx:0,vy:3},{x:4,y:30,w:16,h:24}) => false",
    "run: stomps(Object.freeze({x:0,y:10,w:16,h:24,vx:0,vy:3}), Object.freeze({x:4,y:30,w:16,h:24})) => true"] },
  { name: "U4 landOn (a function that returns a changed copy)", unit: "landOn", ideal: LAND, checks: [
    given(HITS), "loads",
    "run: landOn({x:0,y:178,w:16,h:24,vy:2},[{x:0,y:200,w:100,h:40}]) => {x:0,y:176,w:16,h:24,vy:0,grounded:true}",
    "run: landOn({x:0,y:100,w:16,h:24,vy:2},[{x:0,y:200,w:100,h:40}]) => {x:0,y:100,w:16,h:24,vy:2,grounded:false}",
    "run: landOn({x:0,y:178,w:16,h:24,vy:-2},[{x:0,y:200,w:100,h:40}]) => {x:0,y:178,w:16,h:24,vy:-2,grounded:false}",
    "run: landOn({x:90,y:210,w:16,h:24,vy:2},[{x:0,y:200,w:100,h:40}]).grounded => false",
    "run: landOn({x:0,y:178,w:16,h:24,vy:2},[{x:300,y:200,w:10,h:10},{x:0,y:200,w:100,h:40}]).y => 176",
    "run: landOn(Object.freeze({x:0,y:178,w:16,h:24,vy:2}),Object.freeze([{x:0,y:200,w:100,h:40}])).grounded => true"] },
  { name: "U5 collectCoins (a function that returns two things)", unit: "collectCoins", ideal: COINS, checks: [
    given(HITS), "loads",
    "run: collectCoins({x:0,y:0,w:10,h:10},[{x:5,y:5,w:4,h:4,taken:false}]) => {coins:[{x:5,y:5,w:4,h:4,taken:true}],gained:1}",
    "run: collectCoins({x:0,y:0,w:10,h:10},[{x:50,y:5,w:4,h:4,taken:false}]) => {coins:[{x:50,y:5,w:4,h:4,taken:false}],gained:0}",
    "run: collectCoins({x:0,y:0,w:10,h:10},[{x:5,y:5,w:4,h:4,taken:true}]).gained => 0",
    "run: collectCoins({x:0,y:0,w:10,h:10},[{x:1,y:1,w:2,h:2,taken:false},{x:6,y:6,w:2,h:2,taken:false},{x:90,y:6,w:2,h:2,taken:false}]).gained => 2",
    "run: collectCoins({x:0,y:0,w:10,h:10},[]) => {coins:[],gained:0}"] },
  { name: "U6 onTick (the handler that does the most)", unit: "onTick", ideal: TICK, checks: [
    stateGiven, given(HITS), given(MOVE), given(LAND), given(STOMP), given(COINS), "loads",
    "run: (S.input.right = true, onTick(), S.player.x) => 43",
    "run: (S.input.left = true, onTick(), S.player.x) => 37",
    "run: (onTick(), S.player.vy) => 0.5",
    "run: (S.player.y = 176, S.player.vy = 1, onTick(), S.player.grounded) => true",
    "run: (onTick(), Math.round(S.time * 60)) => 17999",
    "run: (S.player = {x:300,y:160,w:16,h:24,vx:0,vy:3,grounded:false}, onTick(), [S.enemies[0].alive, S.score]) => [false, 100]",
    "run: (S.player = {x:300,y:176,w:16,h:24,vx:0,vy:0,grounded:true}, onTick(), S.lives) => 2",
    "run: (S.lives = 1, S.player = {x:300,y:176,w:16,h:24,vx:0,vy:0,grounded:true}, onTick(), S.mode) => \"over\"",
    "run: (S.player = {x:205,y:100,w:16,h:24,vx:0,vy:0,grounded:false}, onTick(), [S.coinCount, S.score]) => [1, 10]",
    "run: (S.player = {x:420,y:260,w:16,h:24,vx:0,vy:0,grounded:false}, onTick(), [S.lives, S.player.x, S.player.y]) => [2, 40, 160]",
    "run: (S.player = {x:755,y:150,w:16,h:24,vx:0,vy:0,grounded:false}, onTick(), S.mode) => \"won\"",
    "run: (S.mode = \"over\", S.input.right = true, onTick(), S.player.x) => 40"] },
  { name: "U7 onJump (a key handler)", unit: "onJump", ideal: JUMP, checks: [
    stateGiven, "loads",
    "run: (S.player.grounded = true, onJump(), [S.player.vy, S.player.grounded]) => [-9, false]",
    "run: (onJump(), S.player.vy) => 0",
    "run: (S.player.grounded = true, S.mode = \"over\", onJump(), S.player.vy) => 0"] },
  { name: "U8 drawScene (a view on a canvas)", unit: "drawScene", ideal: SCENE, checks: [
    stateGiven, recorder, "loads",
    "run: (drawScene(), calls.filter(function (c) { return c[0] === 'fillRect'; }).length >= 6) => true",
    "run: (drawScene(), calls.some(function (c) { return c[0] === 'clearRect'; })) => false",
    "run: (drawScene(), calls.some(function (c) { return c[0] === 'fillRect' && c[1] === 40 && c[2] === 160 && c[3] === 16 && c[4] === 24; })) => true",
    "run: (S.camera = 100, drawScene(), calls.some(function (c) { return c[0] === 'fillRect' && c[1] === -60 && c[2] === 160; })) => true",
    "run: (S.coins[0].taken = true, drawScene(), calls.filter(function (c) { return c[0] === 'fillRect' && c[1] === 210 && c[2] === 120; }).length) => 0",
    "run: (S.enemies[0].alive = false, drawScene(), calls.filter(function (c) { return c[0] === 'fillRect' && c[1] === 300 && c[2] === 176; }).length) => 0",
    "run: (drawScene(), calls.some(function (c) { return (c[0] === 'fillRect' && c[1] === 210 && c[2] === 120) || c[0] === 'arc'; })) => true"] },
  { name: "U9 drawHud (a view on a box)", unit: "drawHud", ideal: HUD, checks: [
    stateGiven, boxes, "loads",
    "run: (S.score = 120, drawHud(), /120/.test(els.hud.textContent + els.hud.innerHTML)) => true",
    "run: (S.lives = 7, drawHud(), /7/.test(els.hud.textContent + els.hud.innerHTML)) => true",
    "run: (S.time = 241.2, drawHud(), /242/.test(els.hud.textContent + els.hud.innerHTML)) => true",
    "run: (drawHud(), Object.keys(els).join()) => \"hud\""] }
];

function build(): string {
  const plan: Plan = { title: "Mario-like platformer", language: "English", requirements: REQS, units: UNITS };
  const engine = new ContextEngine(plan, 12000);
  const code: Record<string, string> = { S: JSON.stringify(STATE), layout: LAYOUT, hits: HITS, moveThing: MOVE, stomps: STOMP, landOn: LAND, collectCoins: COINS, onTick: TICK, onJump: JUMP, drawScene: SCENE, drawHud: HUD };
  for (const u of UNITS) if (u.kind === "state" || u.kind === "layout" || u.kind === "fn") engine.accept(u.name, { code: code[u.name], verified: true, problems: [] });
  const sections = SPECS.map((s) => {
    const u = UNITS.find((x) => x.name === s.unit)!;
    const system = WRITE_INSTRUCTIONS(u.kind).replace(/\s*\n\s*/g, " ");
    return `## ${s.name}

${engine.build(u).text}

### Options

- system: ${system}

### Checks

${s.checks.map((c) => (c.startsWith("- ") ? c : `- ${c}`)).join("\n")}

### Ideal

\`\`\`
${s.ideal}
\`\`\`
`;
  });
  return `---
title: The writers of the engine, unit by unit
runs: 3
max_tokens: 1200
thinking: off
---

# The writers of the engine, unit by unit

Each prompt is what a writer of the construction engine really receives for one unit of a small platformer: its instructions as the system message, and the context the engine builds for it (requirements, task, state, elements of the page, the functions it may call). The score does not look at how much the code resembles the ideal: it RUNS the answer. "the code loads" and every "gives" line are checks run on the code, in isolation, with the state and the functions the unit would find in the page; a green line means the unit does that.
Read the answers for: the name and signature asked, no code outside the unit, no new names, nothing that the page already does (loop, clearing, listeners).

${sections.join("\n")}`;
}

export const LAB_UNIT_TESTS = build();
export const UNIT_SPECS = SPECS;
