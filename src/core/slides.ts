// Slides: the text form, themes, ONE layout, and two renderers of that layout (the real .pptx and an HTML preview).
// Because both draw the same shapes, the screenshot taken of the preview is what the file contains.
// Source form (see office.ts): slides separated by a line ---; "Theme: id" in the first block; per slide
//   "# Title", "- bullets", plain lines, a | table | (with "Chart: bar|line|pie" above it, a chart), "Flow: a -> b -> c",
//   "Stats: 930bn | Trade in 2025 ; 180% | of GDP" (big figures), "Column: Heading | point ; point" (up to 3 columns),
//   "![caption](wikimedia:File name.jpg)" for a Wikimedia Commons picture, "Notes: …" for the speaker.
// Each part lives in a module of its own; this module is the deck's one entry point.
export { type Slide, SLIDE_LAYOUTS, type SlideLayout, type ChartKind, type SlideStyle, FONTS, colorOf, parseStyle, styledTheme, wikiFile, plain, themeOf, tweakTheme, slidesOf } from "./slideSource";
export { type Theme, THEMES } from "./slideThemes";
export { type Pic, figurePic, type Pics, imageSize, picFromData, wikiCredit } from "./slidePics";
export { type TextSpec, type Prim, type Para, type Laid, wrapLines, fitParas, chartPrims, flowPrims, statsPrims, timelinePrims, columnsPrims } from "./slidePrims";
export { SLIDE_PT, type LayoutOptions, layoutSlide } from "./slideLayout";
export { LIMITS, slideProblems, clipPhrase, trimSlide } from "./slideCheck";
export { primsSvg, slideHtml, changedSlide, deckHtml, deckPrintHtml, layoutAll, figuresOfDeck, wikiFilesIn } from "./slidePreview";
export { type Media, buildPptx } from "./slidePptx";
