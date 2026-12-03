const spacedLetters = /(?<![\p{L}\p{M}])\p{L}\p{M}*(?:[ \t]+\p{Ll}\p{M}*(?![\p{L}\p{M}])){3,}/gu;

export function pdfLines(items, viewport) {
  const lines = [];
  let runs = [];
  function flush() {
    const text = runs.map((run, i) => {
      const left = runs[i - 1];
      const right = runs[i + 1];
      if (!/^ +$/u.test(run.text) || !left || !right ||
          !/\p{L}$/u.test(left.text) || !/^\p{L}/u.test(right.text) ||
          !(/^[\p{L}\p{M}]+$/u.test(left.text) && left.text.length <= 2 ||
            /^[\p{L}\p{M}]+$/u.test(right.text) && right.text.length <= 2)) {
        // PDF.js can collapse separately positioned glyphs into one text item.
        return run.horizontal ? run.text.replace(spacedLetters, value => value.replace(/[ \t]/g, "")) : run.text;
      }

      const size = Math.min(left.height, right.height);
      const gap = right.x - left.x - left.width;
      const sameLine = Math.abs(right.y - left.y) < size * 0.15;
      return left.horizontal && right.horizontal && sameLine &&
        run.width >= 0 && run.width <= size * 0.16 &&
        gap >= -size * 0.04 && gap <= size * 0.16 ? "" : run.text;
    }).join("");
    if (text.trim()) {
      const main = runs.reduce((a, b) => a.height >= b.height ? a : b);
      lines.push({ text: text + "\n", runs, x: runs[0].x, y: main.y, height: main.height });
    }
    runs = [];
  }

  for (const item of items) {
    if (!("str" in item)) continue;
    if (item.str) {
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      const previous = runs.at(-1);
      if (previous && Math.abs(y - previous.y) > 0.8 * Math.max(item.height, previous.height)) flush();
      const [endX, endY] = viewport.convertToViewportPoint(
        item.transform[4] + item.transform[0], item.transform[5] + item.transform[1],
      );
      const horizontal = item.dir === "ltr" && endX > x && Math.abs(endY - y) < 0.01;
      runs.push({ text: item.str, x, y, height: item.height, width: item.width, horizontal });
    }
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}

const superscripts = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const marker = /^(?:\[(\d{1,3})\]|(\d{1,3})[.)]|([⁰¹²³⁴⁵⁶⁷⁸⁹]{1,3}))\s*(?=\p{L})/u;
const margin = y => y <= 0.095 ? "header" : y >= 0.89 ? "footer" : undefined;
const normalized = text => text.trim().replace(/\s+/gu, " ");
const superscriptNumber = text => text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/gu, digit => superscripts.indexOf(digit));

function classifyNotes(lines, lastBody) {
  const body = lines.filter(line => line.relativeY >= 0.13 && line.relativeY <= 0.75);
  const sizes = body.map(line => line.height).sort((a, b) => a - b);
  const bodyHeight = sizes[Math.floor(sizes.length / 2)];
  const references = new Set();
  for (const line of body) {
    for (const match of line.text.matchAll(/\[(\d{1,3})\]|([⁰¹²³⁴⁵⁶⁷⁸⁹]{1,3})/gu)) {
      references.add(match[1] || superscriptNumber(match[2]));
    }
    for (const run of line.runs) {
      if (run.height > 0 && run.height < line.height * 0.82 && line.y - run.y > 0.05 * line.height &&
          /^\d{1,3}$/u.test(run.text.trim())) references.add(run.text.trim());
    }
  }

  const candidates = lines.filter(line => !line.kind && line.reliable !== false && line.relativeY >= 0.77 &&
    line.relativeY > lastBody && line.height > 0 && line.height <= bodyHeight * 0.83 &&
    line.text.length <= 135).slice(0, 4);
  let remaining = 4;
  for (const line of candidates) {
    if (!remaining) break;
    if (line.kind) continue;
    const text = normalized(line.text);
    const match = text.match(marker);
    const first = line.runs.find(run => run.text.trim());
    const raisedMarker = first?.height > 0 && first.height < line.height * 0.82 && first.y < line.y &&
      /^\d{1,3}$/u.test(first.text.trim()) ? first.text.trim() : "";
    const id = match ? match[1] || match[2] || superscriptNumber(match[3]) : raisedMarker;
    if (!references.has(id)) continue;
    line.kind = "footnote";
    remaining -= 1;
    // Only follow a short continuation with a matching font and a clear hanging indent.
    let previous = line;
    const start = lines.indexOf(line);
    for (const next of lines.slice(start + 1, start + 3)) {
      const gap = next.y - previous.y;
      const indent = next.x - line.x;
      if (!remaining || next.kind || next.reliable === false || margin(next.relativeY) ||
          next.text.length > 135 || marker.test(normalized(next.text)) ||
          gap < line.height * 0.75 || gap > line.height * 1.65 ||
          indent < line.height * 0.6 || indent > line.height * 2.5 ||
          Math.abs(next.height - line.height) > line.height * 0.12) break;
      next.kind = "footnote";
      remaining -= 1;
      previous = next;
    }
  }
}

export function classifyPdfPages(pages) {
  const groups = new Map();
  function group(key, line, page) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ line, page });
  }

  for (const [page, { lines, height }] of pages.entries()) {
    if (!lines) continue;
    for (const line of lines) line.relativeY = line.y / height;
    const body = lines.filter(line => line.relativeY > 0.12 && line.relativeY < 0.77 &&
      /\p{L}/u.test(line.text));
    if (!body.length) continue;
    const lastBody = body.reduce((last, line) => Math.max(last, line.relativeY), 0);

    for (const area of ["header", "footer"]) {
      const edge = lines.filter(line => margin(line.relativeY) === area);
      const nearestBodyY = lines.reduce((closest, line) => {
        if (area === "header" && line.relativeY > 0.095) return Math.min(closest, line.y);
        if (area === "footer" && line.relativeY < 0.89) return Math.max(closest, line.y);
        return closest;
      }, area === "header" ? Infinity : -Infinity);
      edge.sort((a, b) => (area === "header" ? 1 : -1) * (a.relativeY - b.relativeY));
      for (const line of edge.slice(0, 2)) {
        if (line.reliable === false || Math.abs(line.y - nearestBodyY) < line.height * 1.4) continue;
        const value = normalized(line.text);
        if (/^page\s+\d{1,5}(?:\s+(?:of|\/)\s*\d{1,5})?$/iu.test(value) ||
            /^\d{1,5}\s+of\s+\d{1,5}$/iu.test(value)) {
          line.kind = "page-number";
        } else if (/^\d{1,5}$/u.test(value)) {
          group(`page-number|${area}|${Number(value) - page}`, line, page);
        } else if (value.length <= 100 && value.split(" ").length <= 14 && /\p{L}/u.test(value)) {
          group(`${area}|${value}`, line, page);
        }
      }
    }
    classifyNotes(lines, lastBody);
  }

  for (const [key, entries] of groups) {
    const kind = key.split("|", 1)[0];
    for (const { line, page } of entries) {
      if (!line.kind && entries.some(other => other.page !== page &&
          Math.abs(other.line.relativeY - line.relativeY) <= 0.018 &&
          Math.abs(other.line.height - line.height) <= Math.max(2, line.height * 0.2))) {
        line.kind = kind;
      }
    }
  }

  return pages.flatMap(({ lines, text }) => lines
    ? lines.map(({ text, kind }) => ({ text, kind })).concat({ text: "\n" })
    : [{ text: text + "\n\n" }]);
}
