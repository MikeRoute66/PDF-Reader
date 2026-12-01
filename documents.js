import { createPdfOcr, recognizePdfPage } from "./ocr.js";

const pdfJsBase = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438";
const zipModule = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm";

export async function readDocument(file, signal, reportProgress) {
  const extension = file.name.split(".").pop().toLowerCase();
  let text;
  switch (extension) {
    case "pdf":
      return readPdf(file, signal, reportProgress);
    case "docx":
    case "odt":
      text = await readOfficeDocument(file, extension);
      break;
    case "txt":
    case "md":
    case "markdown": {
      const data = new Uint8Array(await file.arrayBuffer());
      const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le"
        : data[0] === 0xfe && data[1] === 0xff ? "utf-16be"
        : "utf-8";
      text = new TextDecoder(encoding).decode(data);
      break;
    }
    default:
      throw new DOMException("Unsupported document format", "UnsupportedFormat");
  }
  signal.throwIfAborted();
  return tokenize(text);
}

function tokenize(text) {
  // Keep em dashes with the preceding word, even when the source surrounds them with spaces.
  return text.match(/[^\s\u2014]+(?:[ \t]*\u2014+)?|\u2014+/gu)
    ?.map(token => token.replace(/[ \t]+(?=\u2014)/u, "")) ?? [];
}

async function readPdf(file, signal, reportProgress) {
  const pdfjs = await import(`${pdfJsBase}/legacy/build/pdf.mjs`);
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = `${pdfJsBase}/legacy/build/pdf.worker.mjs`;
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
    const words = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const { items } = await page.getTextContent();
      signal.throwIfAborted();
      let text = "";
      for (const item of items) {
        if ("str" in item) text += item.str + (item.hasEOL ? "\n" : "");
      }
      if (!/[\p{L}\p{N}]/u.test(text)) {
        scanProgress = `Recognizing scan on page ${pageNumber} of ${pdf.numPages}`;
        reportProgress(`${scanProgress}…`);
        ocr ??= await createPdfOcr(({ status, progress }) => {
          if (!signal.aborted && status === "recognizing text") {
            reportProgress(`${scanProgress} (${Math.round(progress * 100)}%)…`);
          }
        });
        signal.throwIfAborted();
        text = await recognizePdfPage(page, ocr, signal);
      }
      for (const token of tokenize(text)) words.push(token);
      page.cleanup();
      reportProgress(`Reading page ${pageNumber} of ${pdf.numPages}…`);
    }
    return words;
  } finally {
    signal.removeEventListener("abort", destroy);
    await Promise.all([destroy(), ocr?.terminate()]);
  }
}

async function readOfficeDocument(file, extension) {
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
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!isWord || node.parentElement.localName === "t") parts.push(node.data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = textNamespaces.includes(node.namespaceURI) ? node.localName : "";
    if (tag === "tab" || tag === "br" || tag === "cr" || tag === "s" || tag === "line-break") {
      parts.push(" ");
      return;
    }
    for (const child of node.childNodes) visit(child);
    if (tag === "p" || tag === "h") parts.push("\n");
  }
  visit(body);
  return parts.join("");
}
