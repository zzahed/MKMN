/**
 * The big series of the unit writers: the SAME unit asked in ten ways (how much context, which words, which instructions), for units of
 * programs of very different kinds (a platformer, a snake game, a ball and paddle game, a to-do tool, a puzzle), so that what is learned
 * is about writing a unit of ANY program and not about one genre. Every unit has working code as its ideal and checks that RUN the
 * answer. The structure of the platformer is the real answer of a 4B model to the structure question; the others are written in the same form.
 * Nothing in the instructions of a variant is about a genre.
 */
import { ContextEngine, layoutElements, stateShape } from "./construct/context";
import { WRITE_INSTRUCTIONS } from "./construct/docs";
import type { Plan, Unit } from "./construct/types";
import { U, ALL, type Program, P1, P2, P3, P4, P5 } from "./promptLabUnitPrograms";

// ------------------------------------------------------------------------------------------------------------------- the ten ways
const PROGRAMS = [P1, P2, P3, P4, P5];
const clean = (s: string) => s.replace(/\s*\n\s*/g, " ");
const TERSE = "Write one unit of a program in JavaScript. Reply with the code only, no explanation.";
const CHECKLIST = "Before you answer, check: the name and the arguments are exactly the ones asked; you use only names that appear above; the unit does only its own job (nothing the page already does); a function returns a new value and never changes what it was given; nothing that the task says is left out.";

interface Variant { id: string; label: string; make(p: Program, u: Unit, ctx: Ctx): { system: string; prompt: string } }
interface Ctx { full: string; fullWithStructure: string; task: string; shape: string; elements: string; uses: (code: boolean) => string; reqs: string; stateValues: string; examples: string }

const VARIANTS: Variant[] = [
  { id: "V01", label: "the engine as it is", make: (_p, u, c) => ({ system: WRITE_INSTRUCTIONS(u.kind), prompt: c.full }) },
  { id: "V02", label: "the engine, with the parts of the program", make: (_p, u, c) => ({ system: WRITE_INSTRUCTIONS(u.kind), prompt: c.fullWithStructure }) },
  { id: "V03", label: "the task alone", make: (_p, _u, c) => ({ system: TERSE, prompt: c.task }) },
  { id: "V04", label: "task and state", make: (_p, u, c) => ({ system: TERSE, prompt: `${c.task}\n\n${u.kind === "state" ? `Requirements:\n${c.reqs}` : `The state S:\n${c.shape}`}` }) },
  { id: "V05", label: "task, state and the signatures of what it uses", make: (_p, u, c) => ({ system: TERSE, prompt: `${c.task}\n\n${u.kind === "state" ? `Requirements:\n${c.reqs}` : `The state S:\n${c.shape}`}${c.uses(false) ? `\n\nFunctions you can call:\n${c.uses(false)}` : ""}${c.elements && u.kind === "view" ? `\n\nElements of the page:\n${c.elements}` : ""}` }) },
  { id: "V06", label: "task, state and the code of what it uses", make: (_p, u, c) => ({ system: TERSE, prompt: `${c.task}\n\n${u.kind === "state" ? `Requirements:\n${c.reqs}` : `The state S:\n${c.shape}`}${c.uses(true) ? `\n\nFunctions you can call (their code):\n${c.uses(true)}` : ""}${c.elements && u.kind === "view" ? `\n\nElements of the page:\n${c.elements}` : ""}` }) },
  { id: "V07", label: "a plain request in a sentence", make: (p, u, c) => ({ system: "", prompt: `I am building a program called "${p.title}". Please write the ${u.kind === "fn" ? "function" : u.kind} ${u.signature ?? u.name}${u.kind === "handler" ? `, called on ${u.on}` : ""}${u.kind === "view" ? `, drawing into #${u.into}` : ""}. ${u.does}.${u.kind === "state" ? "" : ` The state S looks like this: ${clean(c.shape)}.`}${c.uses(false) ? ` You can call: ${clean(c.uses(false))}.` : ""} Reply with the code only.` }) },
  { id: "V08", label: "the engine context and a checklist after", make: (_p, _u, c) => ({ system: TERSE, prompt: `${c.full}\n\n${CHECKLIST}` }) },
  { id: "V09", label: "task, the real values of the state and examples", make: (_p, u, c) => ({ system: TERSE, prompt: `${c.task}\n\n${u.kind === "state" ? `Requirements:\n${c.reqs}` : `S starts as:\n${c.stateValues}`}${c.examples ? `\n\nThese must hold:\n${c.examples}` : ""}${c.uses(true) ? `\n\nAlready written:\n${c.uses(true)}` : ""}` }) },
  { id: "V10", label: "telegraphic", make: (_p, u, c) => ({ system: "", prompt: `unit: ${u.kind} ${u.name}\n${u.signature ? `signature: ${u.signature}\n` : ""}${u.on ? `event: ${u.on}\n` : ""}${u.into ? `into: #${u.into}\n` : ""}does: ${u.does}\n${u.kind === "state" ? "" : `S: ${clean(c.shape)}\n`}${u.uses.length ? `uses: ${u.uses.join(", ")}\n` : ""}reply: code only` }) }
];

function contextOf(p: Program, u: Unit, engine: ContextEngine): Ctx {
  const plan = engine.plan;
  const shape = stateShape(JSON.stringify(p.state));
  const used = u.uses.map((n) => p.units.find((x) => x.name === n)).filter((x): x is Unit => !!x);
  const sig = (x: Unit) => `${x.signature ?? `${x.name}()`}: ${x.does}`;
  const task = [`kind: ${u.kind}`, `name: ${u.name}`, `does: ${u.does}`, u.signature ? `signature: ${u.signature}` : "", u.on ? `called by the event: ${u.on}` : "", u.into ? `draws into the element #${u.into}` : ""].filter(Boolean).join("\n");
  plan.structure = undefined;
  const full = engine.build(u).text;
  plan.structure = p.structure;
  const fullWithStructure = engine.build(u).text;
  plan.structure = undefined;
  return {
    full, fullWithStructure, task, shape, elements: layoutElements(p.layout).join("\n"), reqs: p.reqs.map((r) => `${r.id}. ${r.text}`).join("\n"),
    uses: (code) => used.map((x) => (code && p.code[x.name] ? `${sig(x)}\n${p.code[x.name]}` : sig(x))).join("\n\n"),
    stateValues: JSON.stringify(p.state),
    examples: u.examples.map((e) => `${e.call} gives ${e.expect}`).join("\n")
  };
}

function buildWith(variants: Variant[], pick: (p: Program, unit: string) => boolean, front: { title: string; runs: number; maxTokens: number }, intro: string): string {
  const parts: string[] = [];
  for (const p of PROGRAMS) {
    const plan: Plan = { title: p.title, language: "English", requirements: p.reqs, units: p.units };
    const engine = new ContextEngine(plan, 12000);
    engine.accept("S", { code: JSON.stringify(p.state), verified: true, problems: [] });
    engine.accept("layout", { code: p.layout, verified: true, problems: [] });
    for (const u of p.units) if (u.kind === "fn" && p.code[u.name]) engine.accept(u.name, { code: p.code[u.name], verified: true, problems: [] });
    if (!p.units.some((u) => u.kind === "layout")) plan.units = [...p.units, U("layout", "layout", "the page", ALL(p.reqs.length))];
    for (const s of p.specs) {
      if (!pick(p, s.unit)) continue;
      const u = p.units.find((x) => x.name === s.unit)!;
      for (const v of variants) {
        const { system, prompt } = v.make(p, u, contextOf(p, u, engine));
        parts.push(`## ${p.id} ${u.name} · ${v.id} ${v.label}

${prompt}

### Options

${system ? `- system: ${clean(system)}` : "- thinking: off"}
- max_tokens: ${u.kind === "state" || u.kind === "layout" ? Math.round(front.maxTokens * 1.4) : front.maxTokens}

### Checks

${s.checks.map((c) => (c.startsWith("- ") ? c : `- ${c}`)).join("\n")}

### Ideal

\`\`\`
${s.ideal}
\`\`\`
`);
      }
    }
  }
  return `---
title: ${front.title}
runs: ${front.runs}
max_tokens: ${front.maxTokens}
thinking: off
---

# ${front.title}

${intro}

${parts.join("\n")}`;
}

const FULL_INTRO = `The same unit is asked in ten ways (V01 to V10: how much context, which words, which instructions, with or without the parts of the program, the code or only the signatures of what it uses, a plain sentence, a telegraphic note), and the units come from five programs of very different kinds: a platformer (P1, whose parts are the real answer of a 4B model), a snake game (P2), a ball and paddle game (P3), a to-do tool (P4) and a puzzle (P5). Nothing in any way of asking is about a genre.
The score is on what the code DOES: every unit has checks that run the answer. To read the report, take the mean of each way (V01 to V10) over all the units, then the mean of each unit over the ten ways: the first says which way of asking is best, the second which kinds of unit the model cannot write whatever it is told.`;

function build(): string {
  return buildWith(VARIANTS, () => true, { title: "The writers of the engine, ten ways, five programs", runs: 2, maxTokens: 1200 }, FULL_INTRO);
}

// ------------------------------------------------------------------------------------------------------------------- the short round
// A first run of the ten ways on a 2B model showed that the instructions of the engine (the rules of each kind of unit) are what makes a
// state or a layout come out right, that the plain sentence and the telegraphic note are always worse, and that the parts of the program
// shown to a writer often made a unit worse. The short round keeps the engine's instructions in every way and varies only the context.
const eng = (u: Unit) => WRITE_INSTRUCTIONS(u.kind);
const QUICK: Variant[] = [
  { id: "W1", label: "the engine as it is", make: (_p, u, c) => ({ system: eng(u), prompt: c.full }) },
  { id: "W2", label: "the engine with the parts of the program", make: (_p, u, c) => ({ system: eng(u), prompt: c.fullWithStructure }) },
  { id: "W3", label: "the engine rules, the real values of the state, the examples and the code of what it uses", make: (_p, u, c) => ({ system: eng(u), prompt: `${c.task}\n\n${u.kind === "state" ? `Requirements:\n${c.reqs}` : `S starts as:\n${c.stateValues}`}${c.examples ? `\n\nThese must hold:\n${c.examples}` : ""}${c.uses(true) ? `\n\nAlready written:\n${c.uses(true)}` : ""}${c.elements && u.kind === "view" ? `\n\nElements of the page:\n${c.elements}` : ""}` }) },
  { id: "W4", label: "the engine context and a checklist after", make: (_p, u, c) => ({ system: eng(u), prompt: `${c.full}\n\n${CHECKLIST}` }) },
  { id: "W5", label: "the engine rules and the task alone", make: (_p, u, c) => ({ system: eng(u), prompt: c.task }) },
  { id: "W6", label: "the engine rules, the task and the state", make: (_p, u, c) => ({ system: eng(u), prompt: `${c.task}\n\n${u.kind === "state" ? `Requirements:\n${c.reqs}` : `The state S:\n${c.shape}`}${c.elements && u.kind === "view" ? `\n\nElements of the page:\n${c.elements}` : ""}` }) }
];
const QUICK_UNITS = new Set(["P1 landOn", "P1 stepPlayer", "P2 S", "P2 nextHead", "P2 onUp", "P2 drawBoard", "P3 bounceWalls", "P4 onAdd", "P4 drawList", "P5 toggleCell"]);
const QUICK_INTRO = `Ten units of five kinds of program (a function, a handler, a view on a canvas, a view on a box, a state), each asked in six ways that all keep the engine's own instructions and change only what is shown: W1 the engine as it is, W2 with the parts of the program, W3 the real values of the state with the examples and the code of what it uses, W4 a checklist after the context, W5 the task alone, W6 the task and the state.
The score is on what the code DOES. It is meant to take about half an hour on a 4B model at two runs; set runs to 1 in the front matter to halve it.
To read the report, take the mean of each way (W1 to W6) over the ten units, then the mean of each unit over the six ways.`;
export const LAB_UNIT_TESTS_QUICK = buildWith(QUICK, (p, unit) => QUICK_UNITS.has(`${p.id} ${unit}`), { title: "The writers of the engine, short round", runs: 2, maxTokens: 600 }, QUICK_INTRO);

export const LAB_UNIT_TESTS_2 = build();
export const UNIT_PROGRAMS = PROGRAMS.map((p) => ({ id: p.id, units: p.specs.map((s) => s.unit) }));
