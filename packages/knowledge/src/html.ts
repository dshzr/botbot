import { load } from "cheerio";
import type { Section } from "./types.ts";

const NOISE = "script, style, noscript, template, nav, header, footer, aside, form, iframe, svg";
const SKIP = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "iframe",
  "svg",
  "head",
]);
const HEADINGS = new Set(["h1", "h2", "h3"]);
const BLOCKS = new Set([
  "p",
  "div",
  "section",
  "article",
  "main",
  "li",
  "ul",
  "ol",
  "dl",
  "dt",
  "dd",
  "tr",
  "table",
  "blockquote",
  "pre",
  "br",
  "hr",
  "h4",
  "h5",
  "h6",
  "figure",
  "figcaption",
  "details",
  "summary",
  "address",
]);

type Node = {
  type: string;
  data?: string;
  name?: string;
  children?: Node[];
};

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

export function htmlToSections(html: string, baseTitle: string | null): Section[] {
  const $ = load(html);
  const docTitle = collapse($("head > title, title").first().text()) || null;
  $(NOISE).remove();

  const sections: Section[] = [];
  let title: string | null = docTitle ?? baseTitle;
  let paragraphs: string[] = [];
  let buf = "";

  const flushParagraph = () => {
    const t = collapse(buf);
    buf = "";
    if (t) paragraphs.push(t);
  };
  const flushSection = () => {
    flushParagraph();
    if (paragraphs.length > 0) {
      sections.push({ title, page: null, text: paragraphs.join("\n\n") });
    }
    paragraphs = [];
  };

  const textOf = (node: Node): string => {
    if (node.type === "text") return node.data ?? "";
    if (node.type !== "tag" || !node.children) return "";
    if (node.name && SKIP.has(node.name)) return "";
    return node.children.map(textOf).join(" ");
  };

  const walk = (node: Node) => {
    if (node.type === "text") {
      buf += node.data ?? "";
      return;
    }
    if (node.type !== "tag") return;
    const name = node.name ?? "";
    if (SKIP.has(name)) return;
    if (HEADINGS.has(name)) {
      flushSection();
      title = collapse(textOf(node)) || title;
      return;
    }
    const block = BLOCKS.has(name);
    const cell = name === "td" || name === "th";
    if (block) flushParagraph();
    for (const child of node.children ?? []) walk(child);
    if (block) flushParagraph();
    else if (cell) buf += " ";
  };

  const body = $("body").get(0) as unknown as Node | undefined;
  walk(body ?? ($.root().get(0) as unknown as Node));
  flushSection();
  return sections;
}
