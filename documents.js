import { loadParsedPdf, saveParsedPdf } from "./library.js";
import { readDjvu } from "./djvu.js";
import { classifyPdfPages, pdfLines } from "./pdf-layout.js";
import { createPdfOcr, recognizePdfPage } from "./ocr.js";

import { streamText, yieldToReader } from "./document-stream.js";

const pdfJsBase = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438";
const zipModule = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm";

export async function readDocument(file, signal, reportProgress, publish, setContents) {
  const signature = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  signal.throwIfAborted();
  if (String.fromCharCode(...signature.subarray(0, 8)) === "AT&TFORM" &&
      /^(DJVU|DJVM)$/u.test(String.fromCharCode(...signature.subarray(12, 16)))) {
    return readDjvu(file, signal, reportProgress, publish);
  }
  const extension = file.name.split(".").pop().toLowerCase();
  switch (extension) {
    case "djvu":
    case "djv":
      return readDjvu(file, signal, reportProgress, publish);
    case "pdf":
      return readCachedPdf(file, signal, reportProgress, publish, setContents);
    case "epub":
      return readEpub(file, signal, publish, setContents);
    case "docx":
    case "odt":
      return readOfficeDocument(file, extension, signal, publish);
    case "txt":
    case "md":
    case "markdown": {
      const data = new Uint8Array(await file.slice(0, 2).arrayBuffer());
      const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le"
        : data[0] === 0xfe && data[1] === 0xff ? "utf-16be"
        : "utf-8";
      signal.throwIfAborted();
      return streamText(file.stream(), signal, publish, encoding);
    }
    default:
      throw new DOMException("Unsupported document format", "UnsupportedFormat");
  }
}

async function readCachedPdf(file, signal, reportProgress, publish, setContents) {
  const data = new Uint8Array(await file.arrayBuffer());
  let key;
  let cached;
  try {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    key = "pdf-v1:" + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    cached = await loadParsedPdf(key);
  } catch {
    // Parsing still works when storage is unavailable.
  }
  signal.throwIfAborted();
  if (cached) {
    setContents(cached.contents);
    for (const [i, page] of cached.pages.entries()) {
      signal.throwIfAborted();
      publish(page);
      if (i === 0 || i % 32 === 0) await yieldToReader();
    }
    return cached.classified;
  }

  const pages = [];
  let contents = [];
  const classified = await readPdf(data, signal, reportProgress, page => {
    pages.push(page);
    publish(page);
  }, entries => {
    contents = entries;
    setContents(entries);
  });
  signal.throwIfAborted();
  if (key && pages.some(page => page.some(segment => /[\p{L}\p{N}]/u.test(segment.text)))) {
    await saveParsedPdf(key, { pages, contents, classified }).catch(() => {});
  }
  return classified;
}

async function readPdf(data, signal, reportProgress, publish, setContents) {
  const pdfjs = await import(`${pdfJsBase}/legacy/build/pdf.mjs`);
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf-worker.js", import.meta.url).href;
  const task = pdfjs.getDocument({
    data,
    cMapUrl: `${pdfJsBase}/cmaps/`,
    standardFontDataUrl: `${pdfJsBase}/standard_fonts/`,
    wasmUrl: `${pdfJsBase}/wasm/`,
  });
  let cleanup;
  let ocr;
  let scanProgress;
  const destroy = () => {
    cleanup ??= task.destroy().catch(console.warn);
    return cleanup;
  };
  signal.addEventListener("abort", destroy, { once: true });
  try {
    const pdf = await task.promise;
    const pages = [];
    const pageOffsets = [];
    let offset = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const { items } = await page.getTextContent();
      signal.throwIfAborted();
      const viewport = page.getViewport({ scale: 1 });
      const lines = pdfLines(items, viewport);
      if (lines.some(line => /[\p{L}\p{N}]/u.test(line.text))) {
        pages.push({ lines, height: viewport.height });
      } else {
        scanProgress = `Recognizing scan on page ${pageNumber} of ${pdf.numPages}`;
        reportProgress(`${scanProgress}…`);
        ocr ??= await createPdfOcr(({ status, progress }) => {
          if (!signal.aborted && status === "recognizing text") {
            reportProgress(`${scanProgress} (${Math.round(progress * 100)}%)…`);
          }
        });
        signal.throwIfAborted();
        pages.push(await recognizePdfPage(page, ocr, signal));
      }
      const segments = classifyPdfPages([pages.at(-1)]);
      pageOffsets.push(offset);
      for (const segment of segments) offset += segment.text.length;
      segments[0].heading = { title: `Page ${pageNumber}`, level: 1 };
      publish(segments);
      await yieldToReader();
      page.cleanup();
      reportProgress(`Reading page ${pageNumber} of ${pdf.numPages}…`);
    }
    try {
      setContents(await pdfContents(pdf, pageOffsets, signal));
    } catch {
      signal.throwIfAborted();
      // Page links already exist if the bookmark metadata cannot be read.
    }
    const classified = classifyPdfPages(pages);
    // Repetition and page-number sequences need evidence from multiple pages.
    if (classified.some(segment => segment.kind)) return classified;
  } finally {
    signal.removeEventListener("abort", destroy);
    await Promise.all([destroy(), ocr?.terminate()]);
  }
}

async function pdfContents(pdf, pageOffsets, signal) {
  const entries = [];
  async function visit(items, level) {
    for (const item of items) {
      signal.throwIfAborted();
      let nextLevel = level;
      try {
        const destination = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
        const reference = destination?.[0];
        const page = Number.isInteger(reference) ? reference : reference ? await pdf.getPageIndex(reference) : -1;
        if (item.title?.trim() && pageOffsets[page] !== undefined) {
          entries.push({ title: item.title.trim(), offset: pageOffsets[page], level });
          nextLevel += 1;
        }
      } catch {
        // A broken bookmark can still have valid children.
      }
      if (item.items?.length) await visit(item.items, nextLevel);
    }
  }
  await visit(await pdf.getOutline() ?? [], 1);
  return entries;
}

async function readOfficeDocument(file, extension, signal, publish) {
  const { default: JSZip } = await import(zipModule);
  const archive = await JSZip.loadAsync(await file.arrayBuffer());
  const isWord = extension === "docx";
  const entry = archive.file(isWord ? "word/document.xml" : "content.xml");
  if (!entry) throw new Error("Missing document text");
  const xml = new DOMParser().parseFromString(await entry.async("string"), "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("Invalid document XML");

  const textNamespaces = isWord
    ? ["http://schemas.openxmlformats.org/wordprocessingml/2006/main",
       "http://purl.oclc.org/ooxml/wordprocessingml/main"]
    : ["urn:oasis:names:tc:opendocument:xmlns:text:1.0"];
  const body = isWord
    ? xml.getElementsByTagNameNS("*", "body")[0]
    : xml.getElementsByTagNameNS("urn:oasis:names:tc:opendocument:xmlns:office:1.0", "text")[0];
  if (!body) throw new Error("Missing document body");

  const parts = [];
  const references = new Set();
  const attr = (node, name) => textNamespaces.map(ns => node.getAttributeNS(ns, name)).find(value => value !== null);
  const append = (text, kind) => {
    if (!text) return;
    const previous = parts.at(-1);
    if (previous && previous.kind === kind && !previous.heading) previous.text += text;
    else parts.push({ text, kind });
  };

  function visit(node, kind) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!isWord || node.parentElement.localName === "t") append(node.data, kind);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = textNamespaces.includes(node.namespaceURI) ? node.localName : "";
    const style = tag === "p" && isWord
      ? Array.from(node.getElementsByTagNameNS("*", "pStyle"), child => attr(child, "val"))[0]
      : "";
    const wordLevel = /^Heading[ ]?([1-9])$/iu.exec(style)?.[1];
    if (!kind && (tag === "h" || wordLevel)) {
      const title = isWord
        ? Array.from(node.getElementsByTagNameNS("*", "t"), text => text.textContent).join("").trim()
        : node.textContent.trim();
      const level = Number(wordLevel || attr(node, "outline-level") || 1);
      if (title) parts.push({ text: "", heading: { title, level } });
    }
    if (tag === "footnoteReference") {
      references.add(attr(node, "id"));
      return;
    }
    if (tag === "note" && attr(node, "note-class") === "footnote") kind = "footnote";
    if (tag === "page-number" || (tag === "fldSimple" && /^\s*PAGE\b/iu.test(attr(node, "instr") ?? ""))) {
      kind = "page-number";
    }
    if (["tab", "br", "cr", "s", "line-break"].includes(tag)) {
      append(" ", kind);
      return;
    }
    if (tag === "note") append(" ", kind);
    for (const child of node.childNodes) visit(child, kind);
    if (tag === "note-citation") append(" ", kind);
    if (["p", "h", "note"].includes(tag)) append("\n", kind);
  }
  let sections = 0;
  let published = false;
  for (const child of body.childNodes) {
    visit(child);
    sections += 1;
    if ((!published || sections % 32 === 0) && parts.at(-1)?.text.endsWith("\n") &&
        parts.some(part => /\S/u.test(part.text))) {
      published = true;
      publish(parts.splice(0));
      await yieldToReader();
      signal.throwIfAborted();
    }
  }

  const footnotes = references.size && archive.file("word/footnotes.xml");
  if (footnotes) {
    const notesXml = new DOMParser().parseFromString(await footnotes.async("string"), "application/xml");
    const notes = new Map(Array.from(notesXml.getElementsByTagNameNS("*", "footnote"), node => [attr(node, "id"), node]));
    append("\n\n");
    for (const id of references) {
      if (id != null && notes.has(id)) visit(notes.get(id), "footnote");
    }
  }
  signal.throwIfAborted();
  if (parts.length) publish(parts);
}

export async function readArticle(address, signal) {
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Unsupported article URL");
  const response = await fetch(url, { signal, credentials: "omit" });
  if (!response.ok) throw new Error("Article request failed");
  const { Readability } = await import("https://cdn.jsdelivr.net/npm/@mozilla/readability@0.6.0/+esm");
  const doc = document.implementation.createHTMLDocument();
  const template = doc.createElement("template");
  template.innerHTML = await response.text();
  doc.body.append(template.content);
  const article = new Readability(doc).parse();
  if (!article) throw new Error("No article text found");
  return { title: article.title || url.hostname, segments: markupSegments(article.content) };
}

async function readEpub(file, signal, publish, setContents) {
  const { default: JSZip } = await import(zipModule);
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const parse = async path => {
    const entry = zip.file(path);
    if (!entry) throw new Error("Missing EPUB entry");
    return new DOMParser().parseFromString(await entry.async("string"), "application/xml");
  };
  const container = await parse("META-INF/container.xml");
  const packagePath = container.getElementsByTagNameNS("*", "rootfile")[0]?.getAttribute("full-path");
  if (!packagePath) throw new Error("Missing EPUB package");
  const book = await parse(packagePath);
  const manifest = new Map(Array.from(book.getElementsByTagNameNS("*", "item"), item => [
    item.getAttribute("id"), item.getAttribute("href"),
  ]));
  const origin = "https://epub.invalid";
  const base = new URL(packagePath, origin);
  let chapterNumber = 0;
  let offset = 0;
  const locationOffsets = new Map();
  const entryKey = url => decodeURIComponent(url.pathname.slice(1));
  function archiveUrl(href, relative) {
    const url = new URL(href, relative);
    return url.origin === origin ? url : null;
  }
  for (const item of book.getElementsByTagNameNS("*", "itemref")) {
    signal.throwIfAborted();
    if (item.getAttribute("linear") === "no") continue;
    const href = manifest.get(item.getAttribute("idref"));
    if (!href) continue;
    const path = archiveUrl(href, base);
    if (!path) continue;
    const key = entryKey(path);
    const entry = zip.file(key);
    if (entry) {
      const chapter = markupSegments(await entry.async("string"));
      chapterNumber += 1;
      if (!chapter.some(segment => segment.heading)) {
        chapter.unshift({ text: "", heading: { title: `Chapter ${chapterNumber}`, level: 1 } });
      }
      signal.throwIfAborted();
      chapter.push({ text: "\n\n" });
      if (!locationOffsets.has(key)) locationOffsets.set(key, offset);
      for (const segment of chapter) {
        if (segment.anchor) {
          const anchor = key + "#" + segment.anchor;
          if (!locationOffsets.has(anchor)) locationOffsets.set(anchor, offset);
        }
        offset += segment.text.length;
      }
      publish(chapter);
      await yieldToReader();
    }
  }
  const nav = Array.from(book.getElementsByTagNameNS("*", "item")).find(
    item => (item.getAttribute("properties") ?? "").split(/\s+/u).includes("nav"),
  );
  if (nav?.getAttribute("href")) {
    try {
      const navPath = archiveUrl(nav.getAttribute("href"), base);
      const entry = navPath && zip.file(entryKey(navPath));
      if (!entry) return;
      const template = document.createElement("template");
      template.innerHTML = await entry.async("string");
      const toc = Array.from(template.content.querySelectorAll("nav")).find(node =>
        (node.getAttribute("epub:type") ?? "").split(/\s+/u).includes("toc") ||
        node.getAttribute("role") === "doc-toc");
      if (!toc) return;
      const entries = [];
      for (const link of toc.querySelectorAll("a[href]")) {
        const target = archiveUrl(link.getAttribute("href"), navPath);
        if (!target) continue;
        const key = entryKey(target);
        const address = target.hash ? key + "#" + decodeURIComponent(target.hash.slice(1)) : key;
        const offset = locationOffsets.get(address);
        const title = link.textContent.trim().replace(/\s+/gu, " ");
        if (offset === undefined || !title) continue;
        let level = 0;
        for (let node = link.parentElement; node && node !== toc; node = node.parentElement) {
          if (node.localName === "ol" || node.localName === "ul") level += 1;
        }
        entries.push({ title, level: Math.max(1, level), offset });
      }
      signal.throwIfAborted();
      setContents(entries);
    } catch {
      signal.throwIfAborted();
      // The chapter headings remain usable if navigation metadata is malformed.
    }
  }
}

function markupSegments(html) {
  // Template content stays inert, including resources embedded in books and articles.
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  for (const node of content.querySelectorAll("script, style, noscript, template, head, svg, nav")) node.remove();
  const parts = [];
  const blocks = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "div", "li", "td",
    "br", "blockquote", "section", "pre", "aside"]);
  function collect(node, kind, inline = false) {
    if (node.nodeType === Node.TEXT_NODE) {
      const previous = parts.at(-1);
      if (previous && previous.kind === kind && previous.inline === inline && !previous.heading && !previous.anchor) previous.text += node.data;
      else parts.push({ text: node.data, kind, inline });
      return;
    }
    const anchor = node.getAttribute?.("id");
    if (anchor) parts.push({ text: "", anchor });
    const semantics = (node.getAttribute?.("epub:type") ?? "").split(/\s+/u);
    const role = node.getAttribute?.("role");
    const noteReference = semantics.includes("noteref") || role === "doc-noteref";
    if (noteReference && node.textContent.trim().length <= 20) {
      kind = "footnote";
      inline = true;
    }
    if ((semantics.includes("footnote") || role === "doc-footnote") &&
        node.textContent.trim().length <= 2000) kind = "footnote";
    if ((semantics.includes("pagebreak") || role === "doc-pagebreak") &&
        node.textContent.trim().length <= 20) kind = "page-number";
    if (!kind && /^h[1-6]$/u.test(node.localName ?? "")) {
      const title = node.textContent.trim().replace(/\s+/gu, " ");
      if (title) parts.push({ text: "", heading: { title, level: Number(node.localName[1]) } });
    }
    const boundary = blocks.has(node.localName) || kind === "page-number";
    if (boundary) parts.push({ text: "\n" });
    for (const child of node.childNodes) collect(child, kind, inline);
    if (boundary) parts.push({ text: "\n\n" });
  }
  collect(content);
  return parts;
}
