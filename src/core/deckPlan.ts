import { THEMES, themeOf } from "./slides";
import { type SlideLook } from "./look";
import { likeness } from "./deckQuality";
import { MAX_SOURCE, hasSource } from "./deckSources";

/** The first step of a deck: whether a request asks for one, how many slides, and the plan (theme, slide list, what each slide shows) with what is wrong with it. */

export const MAX_DECK_SLIDES = 20;
const MAX_IMAGE_SLIDES = 5;
const MAX_DIAGRAM_SLIDES = 4;

const CREATE = /\b(make|create|build|generate|write|prepare|produce|draft|design|put together|need|want|give me)\b/i;
const DECK_WORDS = /\b(slides?|slideshow|presentations?|powerpoint|pptx|keynote|deck)\b/i;
const NOT_A_REQUEST = /\b(summari[sz]e|analy[sz]e|analyse|explain|what is|translate|read)\b.*\b(this|the|my)\b.*\b(slides?|deck|presentation|pptx)\b/i;

// a request written as a noun phrase, without a verb: "one slide presentation for ...", "a 5-slide deck on ...", "presentation about ...";
// "my presentation for tomorrow ..." or "the presentation of the data ..." talk about one, they do not ask for one
const NOUN_ASK = /^\s*(?!(?:my|the|this|that|these|those|your|our|their|his|her|its)\b)(?:[\w-]+\s+){0,4}?(?:slides?|slideshow|presentations?|powerpoint|pptx|keynote|deck)\s+(?:for|on|about|of|covering|explaining|showing)\b/i;

/** A request to make a presentation from nothing. A change to one that exists goes the usual way, with edit blocks. */
export const wantsDeck = (request: string, chatHasDeck: boolean) =>
  !chatHasDeck && DECK_WORDS.test(request) && (CREATE.test(request) || (NOUN_ASK.test(request) && !/\?\s*$/.test(request))) && !NOT_A_REQUEST.test(request);

/** How many slides the person asked for, when they said. */
const COUNT_WORDS: Record<string, number> = { single: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
export function slideCountOf(request: string): number | null {
  // a number BEFORE the word is a count ("1-slide", "one slide", "a single slide"); after it ("slide 1") it names a slide, so it counts only from 2
  const before = /\b(\d{1,2}|single|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:[-–]?\s*)?(?:slides?|pages?)\b/i.exec(request);
  if (before) { const n = COUNT_WORDS[before[1].toLowerCase()] ?? Number(before[1]); if (n >= 1) return Math.min(MAX_DECK_SLIDES, n); }
  const after = /\b(?:slides?)\s*(?:count|:)?\s*(\d{1,2})\b/i.exec(request);
  const n = after ? Number(after[1]) : NaN;
  return n >= 2 ? Math.min(MAX_DECK_SLIDES, n) : null;
}

export type VisualKind = "none" | "chart" | "flow" | "image" | "diagram" | "stats" | "columns" | "timeline" | "section" | "agenda" | "quote" | "number";
export interface PlanSlide { role: "cover" | "content" | "closing"; topic: string; visual: VisualKind; hint: string }
export interface DeckPlan { title: string; theme: string; /** Looks of single slides decided with the deck's look (1-based slide numbers). */ slideLooks?: SlideLook[]; /** Changes to the theme (colours, fonts, decoration, cover, pattern), written in the deck's Theme line so they apply to every slide. */ tweak?: string; slides: PlanSlide[] }

export const DECK_PLANNER = [
  "You plan a PowerPoint presentation. You write no slide text yet. Reply with lines in exactly this form and nothing else:",
  "Title: <the title of the presentation>",
  `Theme: <one of ${THEMES.map((t) => t.id).join(", ")}, OR 2 to 4 words that describe the look wanted, like "old warm serif", "tech dark", "school colourful", "elegant gold": the app finds a matching look among hundreds>`,
  "Tweak: <optional changes to that theme for the whole deck: accent=<colour> bg=<colour> title=<colour> font=<font> titlefont=<font> deco=<bar|top|band|none> cover=<deep|split|light|frame> pattern=<circles|grid|none>> (use it when the request names colours, a brand or a mood that the theme does not have; leave the line out otherwise)",
  "Slide: cover | <what it is about> | none",
  "Slide: content | <one topic of the slide> | <visual>",
  "Slide: closing | <what it says> | none",
  "<visual> is one of:",
  "none   (a few bullets)",
  "flow <the steps, 3 to 5, separated by ->>   (a process, a sequence, a cycle, how something works; each step a short phrase that means something on its own, never a bare date or number with one word)",
  "chart <bar|line|pie> <what the numbers are>   (ONLY when the user gave the numbers; never invent data)",
  "diagram <sequence|timeline|mindmap|org|states|gantt> <what it shows>   (structure that a simple flow cannot show: who talks to whom, dates in order, an idea and its branches, a hierarchy, states, a schedule; at most 4 in all, only when the diagram tool is available)",
  "timeline <what the dates are>   (4 to 7 dated events in order, when the text gives dates: a history, a sequence of agreements or reforms; at most 2 in all)",
  "section   (a divider slide that opens a new part of a long talk: only when there are 9 slides or more, at most 2)",
  "agenda   (the plan of the talk, made by the app from the slide topics: only in a talk of 8 slides or more, as the second slide, at most once)",
  "quote   (one quotation from the text on a slide of its own: only when the text has a real quotation, at most 2)",
  "number   (ONE striking figure as the whole point of the slide, shown huge: at most 2)",
  "stats <2 to 4 key figures of the text, e.g. 930bn trade; 180% of GDP>   (big numbers in cards, when the text has striking figures; at most 3 in all)",
  "columns <2 or 3 headings, e.g. Institutions; Trade agreements; Capital>   (side by side: a comparison, the parts of a whole, pros and cons; at most 2 in all)",
  "image <2 to 4 English search words>   (a real place, animal, plant, person, object or artwork that a photo makes clearer: use one whenever it helps the audience; at most 5 in all)",
  "Everything below is a default: anything the user asks for in the request wins over it.",
  "Rules: the first slide is the cover, the last one is the closing. One idea per slide. Different slides, different visuals: mix them (figures, columns, flows, charts, diagrams, bullets) so that no two slides in a row look alike; not everything has a picture. Choose the theme from the subject:",
  ...THEMES.map((t) => `- ${t.id}: ${t.hint}`),
  "Write the slides in the language of the request, but the image search words in English."
].join("\n");

const SOURCE_RULE = "The request contains a text to turn into slides. By default cover ALL of it, in its order: its introduction, each of its parts, its conclusion, and take the facts, figures, dates and names from the text only. What the user says in the request always wins over this default (a summary, only the key points, a number of slides, one part, a focus, an added opinion or outside knowledge): follow it.";

export const deckPlannerPrompt = (request: string, count: number | null, images: boolean, diagrams = false) =>
  `The user asked:\n${request.trim().slice(0, MAX_SOURCE)}\n\n${hasSource(request) ? `${SOURCE_RULE} Slide topics name what the slide says, not the number of the part. ` : ""}${count === 1 ? "Make exactly 1 slide: one content slide, with no cover and no closing slide." : count === 2 ? "Make exactly 2 slides: a cover and one content slide, with no closing slide." : count ? `Make exactly ${count} slides.` : hasSource(request) ? "Make 8 to 10 slides." : "Make 6 to 9 slides."} ${images ? "Pictures from Wikimedia Commons are available." : "No pictures are available: never use the image visual."} ${diagrams ? "" : "The diagram visual is not available."}\nWrite the plan now.`;

export function parsePlan(reply: string, request: string, count: number | null, images: boolean, diagrams = false): DeckPlan {
  const text = reply.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, " ");
  const title = /^\s*title\s*:\s*(.+)$/im.exec(text)?.[1]?.trim().replace(/^["'*]+|["'*]+$/g, "");
  const themeWord = /^\s*theme\s*:\s*([\w -]+)/im.exec(text)?.[1] ?? "";
  const theme = themeOf(`Theme: ${themeWord}`).id;
  const tweakLine = /^\s*tweak\s*:\s*(.+)$/im.exec(text)?.[1]?.trim().replace(/[|\n]/g, " ").slice(0, 200);
  const tweak = tweakLine && /\w+\s*=/.test(tweakLine) ? tweakLine : undefined;
  let images3 = 0, diagrams3 = 0, stats3 = 0, columns3 = 0, sections3 = 0, agenda3 = 0, quotes3 = 0, numbers3 = 0;
  const slides: PlanSlide[] = [];
  for (const m of text.matchAll(/^\s*slide(?:\s*\d+)?\s*:\s*(cover|content|closing|title|conclusion|end)?\s*\|?\s*([^|\n]+?)\s*(?:\|\s*(.*))?$/gim)) {
    const kind = (m[1] ?? "content").toLowerCase();
    const role: PlanSlide["role"] = kind === "cover" || kind === "title" ? "cover" : kind === "closing" || kind === "conclusion" || kind === "end" ? "closing" : "content";
    const v = (m[3] ?? "none").trim();
    let visual: VisualKind = "none", hint = "";
    const vm = /^(flow|chart|image|diagram|stats|columns|timeline|section|agenda|quote|number)\b\s*(.*)$/i.exec(v);
    if (vm && role === "content") {
      visual = vm[1].toLowerCase() as VisualKind;
      hint = vm[2].trim();
      if (visual === "image" && (!images || images3 >= MAX_IMAGE_SLIDES || !hint)) visual = "none";
      else if (visual === "image") images3++;
      if (visual === "diagram" && (!diagrams || diagrams3 >= MAX_DIAGRAM_SLIDES)) visual = "none";
      else if (visual === "diagram") diagrams3++;
      if (visual === "flow" && !/->|→/.test(hint)) hint = "";
      if (visual === "stats" && ++stats3 > 3) visual = "none";
      if (visual === "section" && (++sections3 > 2 || count !== null && count < 9)) visual = "none";
      if (visual === "agenda" && (++agenda3 > 1 || slides.length !== 1 || (count !== null && count < 8))) visual = "none";
      if (visual === "quote" && ++quotes3 > 2) visual = "none";
      if (visual === "number" && ++numbers3 > 2) visual = "none";
      if (visual === "columns" && ++columns3 > 2) visual = "none";
    }
    slides.push({ role, topic: m[2].trim().replace(/^["'*]+|["'*]+$/g, ""), visual, hint });
  }
  const wanted = count ?? 0;
  // one slide is a content slide on its own; two are a cover and that content slide (no closing either way)
  if (wanted === 1 || wanted === 2) {
    const subject = (title || request).replace(/\s+/g, " ").trim().slice(0, 80);
    const body = slides.find((s) => s.role === "content" && s.visual !== "section" && s.visual !== "agenda") ?? (slides.length ? { ...slides[slides.length > 1 ? 1 : 0], role: "content" as const } : { role: "content" as const, topic: `Overview: ${subject}`, visual: "none" as const, hint: "" });
    const cover: PlanSlide = { role: "cover", topic: slides.find((s) => s.role === "cover")?.topic ?? subject, visual: "none", hint: "" };
    return { title: title || body.topic, theme, tweak, slides: wanted === 1 ? [body] : [cover, body] };
  }
  if (slides.length < 3) {
    const subject = (title || request).replace(/\s+/g, " ").trim().slice(0, 80);
    const n = Math.max(3, wanted || 6);
    const generic = ["Overview", "Key ideas", "How it works", "Examples", "Benefits", "Challenges", "What next"];
    return { title: subject, theme, tweak, slides: [{ role: "cover", topic: subject, visual: "none", hint: "" }, ...generic.slice(0, n - 2).map((g): PlanSlide => ({ role: "content", topic: `${g}: ${subject}`, visual: "none", hint: "" })), { role: "closing", topic: "Conclusion", visual: "none", hint: "" }] };
  }
  // the first is the cover and the last the closing, whatever the model called them
  slides[0] = { ...slides[0], role: "cover", visual: "none", hint: "" };
  if (slides.length > 2) slides[slides.length - 1] = { ...slides[slides.length - 1], role: "closing", visual: "none", hint: "" };
  const cap = Math.min(MAX_DECK_SLIDES, wanted || 12);
  let out = slides.slice(0, cap);
  if (wanted && out.length > wanted) out = [...out.slice(0, wanted - 1), out[out.length - 1]];
  return { title: title || out[0].topic, theme, tweak, slides: out };
}

/** What the plan gets wrong before a slide is written: topics that say the same thing (two slides that will repeat each other), and a long talk of bullets only. */
export function planProblems(plan: DeckPlan): string[] {
  const out: string[] = [];
  const content = plan.slides.map((s, i) => ({ s, i })).filter(({ s }) => s.role === "content" && s.visual !== "section" && s.visual !== "agenda");
  for (let a = 0; a < content.length; a++) for (let b = a + 1; b < content.length; b++) {
    if (likeness(content[a].s.topic, content[b].s.topic) >= 0.6) { out.push(`Slides ${content[a].i + 1} ("${content[a].s.topic}") and ${content[b].i + 1} ("${content[b].s.topic}") are about the same thing: give each slide its own topic.`); a = content.length; break; }
  }
  if (content.length >= 5 && content.filter(({ s }) => s.visual !== "none").length < 2) out.push(`${content.length} content slides are all plain bullets: give at least 2 of them a visual (flow, columns, stats, number, timeline, quote) where it fits the topic.`);
  return out;
}
