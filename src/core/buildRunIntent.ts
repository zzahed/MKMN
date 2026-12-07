import { withAnswer } from "./chat";
import { parseYesNo, yesNoPrompt, Q } from "./router";
import { wantsFiles, directPlan, looksLikeChange } from "./buildPlan";
import type { RunContext } from "./buildRunContext";

/**
 * Whether a request is built at all, and how: a chat, a new program, a change to the one that exists, or the work that stopped taken up
 * again. Models decide; the words of the request stand in only when no model answers.
 */

export type Intent = "chat" | "new" | "change" | "continue" | "offer";

// Models decide whether to build: the router first, then the chat model.
// Word checks supply a fallback when neither answers and filter optional offers
// when their votes split.
export async function askModel(c: RunContext, question: string): Promise<boolean | null> {
  const { o, request, add } = c;
  const p = yesNoPrompt(request, question);
  let reply = "";
  try {
    for await (const ev of o.stream(`${o.id}:x:ask`, [{ role: "system", content: p.system }, { role: "user", content: p.user }], true)) {
      if (ev.type === "done") add(ev.stats);
      reply = withAnswer(reply, ev);
      if (reply.replace(/<think>[\s\S]*?<\/think>/g, "").trim().length >= 3) break;
    }
  } catch (e) { if (o.signal?.aborted) throw e; return null; }
  // the replies to the closed questions decide the route: they go in the log, so a wrong turn can be read afterwards
  console.log(`[build] ${o.id}: asked "${question.slice(0, 90)}" — the model answered: ${JSON.stringify(reply.trim().slice(0, 120))}`);
  return parseYesNo(reply);
}
export const ask = async (c: RunContext, question: string): Promise<boolean | null> => (c.o.askRouter ? await c.o.askRouter(question).catch(() => null) : null) ?? (await askModel(c, question));
// A wrong "no" is the costly mistake (a request to build answered as a chat, or a change taken for a new program that replaces the file), and the small router is the one that
// makes it: when it does not say yes, the chat model is asked the same question, and either one saying yes is a yes.
// The split vote (the rule, owner-approved, from the real 4b records): when the router was ASKED and did
// not say yes — it said no, or did not answer — and the chat model says yes, the request is NEVER built
// silently. The confirming question this case used in an earlier build is gone: the real confgate measured it adding
// nothing (both of its false builds went through the model's own confirmed yes) — the request is answered in
// the chat, and requests with build context get an optional file action under the answer,
// which sends the same request through the build path. A router yes still builds directly. When there is no router at all (no askRouter —
// a configuration, not a split of two votes) the confirming question stands: the lone chat-model yes
// measured 4 of 24 knowledge answers built into pages in an earlier build.
export async function askEither(c: RunContext, question: string, label: string, confirm?: { question: string; label: string }): Promise<boolean | "offer" | null> {
  const { o, trail } = c;
  const r = o.askRouter ? await o.askRouter(question).catch(() => null) : null;
  if (r === true) { trail.push(`${label}: router yes`); return true; }
  const m = await askModel(c, question);
  trail.push(`${label}: ${o.askRouter ? `router ${r === null ? "no answer" : "no"}, ` : ""}chat model ${m === null ? "no answer" : m ? "yes" : "no"}`);
  if (m !== true) return m === false || r === false ? false : null;
  // the votes split (the router was asked and did not say yes, and the chat model says yes):
  // never a silent build — the chat answers, and the app offers the same request as a build
  if (o.askRouter) return "offer";
  // no router at all: the lone chat-model yes keeps its confirming question (a wrong no is the costly mistake)
  if (!confirm) return true;
  const cf = await askModel(c, confirm.question);
  trail.push(`${confirm.label}: ${cf === null ? "no answer" : cf ? "yes" : "no"}`);
  // a clear no vetoes; a second yes confirms the build; no answer leaves the first vote standing (a wrong no is the costly mistake)
  return cf === false ? false : true;
}
// An identity question ("Who are you?", "من طورك؟") is a conversation about the assistant itself, never a build. The real
// runs (identity-who-en) show the router voting yes on the build question for "Who are you?" — an easy wrong yes for a tiny
// model — and the either-yes below made "new" the route. So when the build question said yes, the identity question is asked.
// The 4b real runs then showed the mirror defect: the router's lone "no" here short-circuited the question and the chat model
// was never asked — the model whose wrong yes on the build question had put the request on this path — and the tiny router
// answered "no" on every identity request it was given. The chat model's clear answer now decides: its yes is the identity
// route, its no keeps the build, and no answer keeps the build. The router's answer rides the trail and cannot decide on its
// own — its lone yes without the chat model still keeps the build (a wrong yes would turn a build into a chat).
async function askIdentity(c: RunContext): Promise<boolean | null> {
  const { o, trail } = c;
  const r = o.askRouter ? await o.askRouter(Q.identity).catch(() => null) : null;
  const m = await askModel(c, Q.identity);
  trail.push(`asking who the assistant is: ${o.askRouter ? `router ${r === null ? "no answer" : r ? "yes" : "no"}, ` : ""}chat model ${m === null ? "no answer" : m ? "yes" : "no"}`);
  return m === true ? true : m === false ? false : null;
}
export async function decide(c: RunContext): Promise<Intent | null> {
  const { o, files, request, unfinished } = c;
  const ctx = files.length ? "In this conversation a program was already written, and the person writes again. " : "";
  if (unfinished && (await ask(c, `${ctx}Does it ask to continue, resume or finish the work that was stopped?`)) === true) return "continue";
  // the person pressed "Build it instead" on an offered answer: the click is the yes — no vote is asked again
  if (o.buildWanted) {
    if (!files.length) return "new";
    const about = await ask(c, `${ctx}Is it about the program that already exists (change it, fix it, add to it), not a new one?`);
    return about === null ? null : about ? "change" : "new";
  }
  const wants = await askEither(c, `${ctx}${Q.program}`, "something that runs to make or change", { question: `${ctx}${Q.programConfirm}`, label: "make a program, page or file, confirmed" });
  if (wants === null) return null;
  if (wants === false) return "chat";
  // the votes split: the identity carve-out decides between a plain answer and the offered
  // action — an identity question ("Who are you?") is answered in the chat with nothing offered
  if (wants === "offer") {
    if (await askIdentity(c) === true) return "chat";
    // Disagreement alone is insufficient: the request must name something to
    // build, describe a known game, or ask to change files already in the chat.
    // Keep Arabic subjects alongside the existing English file vocabulary.
    const hasSubject = wantsFiles(request) || /لعبة|ألعاب|برنامج|تطبيق|موقع|صفحة|واجهة|أداة/u.test(request);
    const actionRequest = request.replace(/^\s*(?:can|could|would|will)\s+you\s+(?:please\s+)?/i, "").replace(/\?\s*$/, "");
    const hasBuildContext = hasSubject || !!directPlan(actionRequest, []) || (files.length > 0 && looksLikeChange(actionRequest));
    return hasBuildContext ? "offer" : "chat";
  }
  if (await askIdentity(c) === true) return "chat";
  if (!files.length) return "new";
  const about = await askEither(c, `${ctx}Is it about the program that already exists (change it, fix it, add to it), not a new one?`, "about the program that exists");
  // a split here only names the shape of a build the router already sanctioned: the chat model's yes (an "offer") is a change
  return about === null ? null : about !== false ? "change" : "new";
}
