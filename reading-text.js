const wordPattern = /[^\s\u2014]+(?:[ \t]*\u2014+)?|\u2014+/gu;
const surname = String.raw`(?:\p{Lu}[\p{L}\p{M}'’\-]+)`;
const author = String.raw`(?:\p{Lu}\.\s+){0,3}` + surname;
const authors = author + String.raw`(?:(?:,?\s+(?:&|and)\s+|,\s+)` + author + String.raw`){0,5}(?:\s+et\s+al\.)?`;
const year = String.raw`(?:1[5-9]\d{2}|20\d{2}|21\d{2})[a-z]?`;
const locator = String.raw`(?:,\s+(?:pp?\.|ch\.|sec\.|§)\s*\d{1,5}(?:\s*[-\u2013]\s*\d{1,5})?)?`;
const authorYear = new RegExp(String.raw`^${authors},\s*${year}(?:,\s+${year})*${locator}$`, "u");
const signaledYear = new RegExp(String.raw`^${authors},?\s+${year}${locator}$`, "u");

function isCitation(text, preceding) {
  const normalized = text.trim().replace(/\s+/gu, " ");
  if (/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)10\.\d{4,9}\/\S+$/iu.test(normalized)) return true;
  const lead = /^(?:see(?: also)?|cf\.|e\.g\.,)\s+/iu;
  const signaled = lead.test(normalized);
  const entries = normalized.replace(lead, "").split(/;\s*/u);
  // A place and year can look like a surname and year. Retain likely event details.
  if (!signaled && entries.length === 1 &&
      /\b(?:born|died|held|filmed|took place|founded)(?:\s+(?:in|at|near))?\s*$/iu.test(preceding)) return false;
  if (!signaled && entries.length === 1 &&
      /^(?:January|February|March|April|May|June|July|August|September|October|November|December|Spring|Summer|Autumn|Fall|Winter),/iu.test(entries[0])) {
    return false;
  }
  return entries.length <= 5 && entries.every(entry =>
    authorYear.test(entry) ||
    ((signaled || entries.length > 1 || /\bet\s+al\./iu.test(entry)) && signaledYear.test(entry)));
}

function withoutCitations(text) {
  let depth = 0;
  let start = 0;
  let copied = 0;
  let nested = false;
  const parts = [];
  const attachedPunctuation = new Set();
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") {
      if (depth === 0) {
        start = i;
        nested = false;
      } else {
        nested = true;
      }
      depth += 1;
    } else if (text[i] === ")" && depth) {
      depth -= 1;
      if (depth || nested || i - start > 180) continue;
      const candidate = text.slice(start + 1, i);
      if (/\n[ \t\r]*\n/u.test(candidate) || !isCitation(candidate, text.slice(Math.max(0, start - 48), start))) continue;
      parts.push(text.slice(copied, start), " ".repeat(i - start + 1));
      copied = i + 1;
      if (/^[.,!?;:\u2026]+(?=\s|$)/u.test(text.slice(copied, copied + 12))) {
        attachedPunctuation.add(copied);
      }
    } else if (text[i] === "\n" && /^\n[ \t\r]*\n/u.test(text.slice(i, i + 16))) {
      // A new paragraph recovers from an unmatched opening parenthesis.
      depth = 0;
    }
  }
  parts.push(text.slice(copied));
  return { text: parts.join(""), attachedPunctuation };
}

export function readingWords(segments, skip) {
  const attachedPunctuation = new Set();
  let offset = 0;
  let pendingInline = false;
  let text = segments.map(segment => {
    const { text, kind, inline } = segment;
    const hidden = skip.has(kind);
    if (pendingInline && !hidden && /^[.,!?;:\u2026]+(?=\s|$)/u.test(text)) {
      attachedPunctuation.add(offset);
    }
    pendingInline = hidden && inline && !/[\r\n]/u.test(text);
    offset += text.length;
    return hidden ? text.replace(/[^\r\n]/g, " ") : text;
  }).join("");
  if (skip.has("citation")) {
    const filtered = withoutCitations(text);
    text = filtered.text;
    for (const position of filtered.attachedPunctuation) attachedPunctuation.add(position);
  }
  const words = [];
  const offsets = [];
  for (const match of text.matchAll(wordPattern)) {
    if (words.length && attachedPunctuation.has(match.index)) {
      words[words.length - 1] += match[0];
      continue;
    }
    // Keep em dashes with the preceding word, including when separated by spaces.
    words.push(match[0].replace(/[ \t]+(?=\u2014)/u, ""));
    offsets.push(match.index);
  }
  return { words, offsets };
}
