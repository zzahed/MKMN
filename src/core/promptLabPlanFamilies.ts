/**
 * Round 3 (last) of the planning prompts for the prompt lab. Round 2 (`promptLabPlanWording.ts`) showed that the core first, with placeholders
 * and one example of the form (B2), is the wording a 4B model follows most steadily; what was left open is the big request (features split
 * per instance: one per kind of enemy, one per level) and whether the form holds on programs that are not a Mario game.
 * Here B2 is kept and only the rule about families and the length of a line are varied.
 */
import { MARIO, BIG, SMALL_FEATURES, SMALL_CORE, BIG_FEATURES, BIG_CORE, KANBAN, KANBAN_CORE, KANBAN_FEATURES, TETRIS, TETRIS_CORE, TETRIS_FEATURES } from "./promptLabPlanRequests";
import { FORM, WORDS, EXAMPLE, checks } from "./promptLabPlanWording";

const FAMILY = `Rule: a family of similar things (kinds of enemies, levels, power-ups) is ONE feature that holds a small table of them, never one feature per member. Every thing the request mentions belongs to exactly one feature, and you invent nothing it does not describe.`;
const SHORT = `Keep every line under 160 characters: names and short phrases, no sentences.`;

const block = (name: string, rule: string, request: string, lo: number, hi: number, core: string, features: string) => `## ${name}

${WORDS}
${rule ? rule + "\n" : ""}${FORM}
${EXAMPLE}

The program: ${request}

${checks(lo, hi)}

### Ideal

${core}
${features}
`;

export const LAB_PLAN_TESTS_3 = `---
title: Planning, last round (core and features)
runs: 3
max_tokens: 900
thinking: off
---

# Planning, last round

Round 2 showed that the core first, with placeholders and one example of the form, is the wording a 4B model follows most steadily.
This round keeps that wording and varies only two things: a rule that a family of similar things is ONE feature holding a table (round 2 had features per kind of enemy and per level), and a limit on the length of a line.
The last two prompts are not Mario: a kanban board and Tetris, to see that the form holds on other programs.

${block("D1 the wording of round 2 (much bigger request)", "", BIG, 9, 16, BIG_CORE, BIG_FEATURES)}
${block("D2 families are one feature (small request)", FAMILY, MARIO, 7, 14, SMALL_CORE, SMALL_FEATURES)}
${block("D3 families are one feature (much bigger request)", FAMILY, BIG, 9, 16, BIG_CORE, BIG_FEATURES)}
${block("D4 families and short lines (much bigger request)", FAMILY + "\n" + SHORT, BIG, 9, 16, BIG_CORE, BIG_FEATURES)}
${block("D5 families and short lines (kanban board)", FAMILY + "\n" + SHORT, KANBAN, 5, 9, KANBAN_CORE, KANBAN_FEATURES)}
${block("D6 families and short lines (Tetris)", FAMILY + "\n" + SHORT, TETRIS, 6, 12, TETRIS_CORE, TETRIS_FEATURES)}`;
