/**
 * Round 2 of the planning prompts for the prompt lab. Round 1 (`promptLabPlanForms.ts`) showed that "a core plus features" is the form a 4B
 * model follows best, and the only one whose score did not fall when the request grew; its weak points were the wording of the line form
 * (models wrote the words "block name" and "feature name" as if they were part of the line) and features that were invented or missing.
 * Here only that form is varied.
 */
import { MARIO, BIG, SMALL_FEATURES, SMALL_CORE, BIG_FEATURES, BIG_CORE } from "./promptLabPlanRequests";

export const FORM = `Reply with lines only. One line for the core, then one line per feature, in exactly this form (the angle brackets are what you replace, never write them):
core | <the shared state and helpers, with their names and arguments>
feature <name> | <what it owns: data, behaviour, look> | <what it uses from the core or from other features>`;
export const WORDS = `You are the lead of a small team. Do NOT write code. Plan the program as a CORE plus FEATURES.
CORE: what every feature shares (state shape, helpers like collision or movement), written first, under 60 lines.
FEATURE: one thing the program has (a kind of object, a screen, a rule), which OWNS its data, its behaviour and its drawing, under 100 lines. If a feature is bigger, split it.`;
export const RULES = `Rules: every thing the request mentions belongs to exactly one feature. Never invent a behaviour the request does not describe. A family of similar things (kinds of enemies, levels) is ONE feature that holds a small table of them. Nothing that two features need goes in a feature: it goes in the core.`;
export const EXAMPLE = `Example of the FORMAT only, for a to-do list app, never to be copied into your plan:
core | state S (tasks, filter), save(), load()
feature list | the tasks, adding, ticking and removing one, drawing them | core
feature filter | all, active, done: which tasks are shown | core, list`;

export const checks = (lo: number, hi: number) => `### Checks

- lines: ${lo}-${hi}
- regex: ^core \\|
- regex: ^feature \\w+ \\|
- not: \`\`\`
- not: <`;

export const LAB_PLAN_TESTS_2 = `---
title: Planning a Mario-like game, round 2 (core and features)
runs: 3
max_tokens: 900
thinking: off
---

# Planning a Mario-like game, round 2

Round 1 showed that a core plus features is the form a 4B model follows best and the only one that kept its score when the request grew.
This round changes only the wording, to see what makes the plan complete and correct: the line form with placeholders, an example of the form (about another program), rules against invented behaviour, and the features listed before the core.
Read the answers for: all the things of the request are owned (level, player, enemies, items, camera, background, hud, screens), nothing invented, no "name" written as a word, and the big request grows by adding features, not by splitting one into base and instance.

## B1 placeholders (small request)

${WORDS}
${FORM}

The program: ${MARIO}

${checks(7, 14)}

### Ideal

${SMALL_CORE}
${SMALL_FEATURES}

## B2 placeholders and an example (small request)

${WORDS}
${FORM}
${EXAMPLE}

The program: ${MARIO}

${checks(7, 14)}

### Ideal

${SMALL_CORE}
${SMALL_FEATURES}

## B3 placeholders and rules (small request)

${WORDS}
${RULES}
${FORM}

The program: ${MARIO}

${checks(7, 14)}

### Ideal

${SMALL_CORE}
${SMALL_FEATURES}

## B4 features first, then the core (small request)

You are the lead of a small team. Do NOT write code. Plan the program as FEATURES, then a CORE.
FEATURE: one thing the program has (a kind of object, a screen, a rule), which OWNS its data, its behaviour and its drawing, under 100 lines.
${RULES.replace(" Nothing that two features need goes in a feature: it goes in the core.", "")}
CORE: what TWO OR MORE features need (state shape, helpers like collision or movement), written first, under 60 lines. Write it as the LAST line, after you have listed every feature.
Reply with lines only, in exactly this form (the angle brackets are what you replace, never write them):
feature <name> | <what it owns: data, behaviour, look> | <what it uses from the core or from other features>
core | <the shared state and helpers, with their names and arguments>

The program: ${MARIO}

### Checks

- lines: 7-14
- regex: ^core \\|
- regex: ^feature \\w+ \\|
- not: \`\`\`
- not: <

### Ideal

${SMALL_FEATURES}
${SMALL_CORE}

## B1-big placeholders (much bigger request)

${WORDS}
${FORM}

The program: ${BIG}

${checks(9, 16)}

### Ideal

${BIG_CORE}
${BIG_FEATURES}

## B3-big placeholders and rules (much bigger request)

${WORDS}
${RULES}
${FORM}

The program: ${BIG}

${checks(9, 16)}

### Ideal

${BIG_CORE}
${BIG_FEATURES}

## B4-big features first, then the core (much bigger request)

You are the lead of a small team. Do NOT write code. Plan the program as FEATURES, then a CORE.
FEATURE: one thing the program has (a kind of object, a screen, a rule), which OWNS its data, its behaviour and its drawing, under 100 lines.
${RULES.replace(" Nothing that two features need goes in a feature: it goes in the core.", "")}
CORE: what TWO OR MORE features need (state shape, helpers like collision or movement), written first, under 60 lines. Write it as the LAST line, after you have listed every feature.
Reply with lines only, in exactly this form (the angle brackets are what you replace, never write them):
feature <name> | <what it owns: data, behaviour, look> | <what it uses from the core or from other features>
core | <the shared state and helpers, with their names and arguments>

The program: ${BIG}

### Checks

- lines: 9-16
- regex: ^core \\|
- regex: ^feature \\w+ \\|
- not: \`\`\`
- not: <

### Ideal

${BIG_FEATURES}
${BIG_CORE}
`;
