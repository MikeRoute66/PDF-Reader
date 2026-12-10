const tesseractBase = "https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist";
let library;

export async function createPdfOcr(logger) {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${tesseractBase}/tesseract.min.js`;
    script.onload = () => resolve(globalThis.Tesseract);
    script.onerror = () => {
      script.remove();
      reject(new Error("Could not download Tesseract.js"));
    };
    document.head.append(script);
  }).catch(error => {
    library = undefined;
    throw error;
  });

  const { createWorker, OEM, PSM } = await library;
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: new URL("./ocr-worker.js", import.meta.url).href,
    workerBlobURL: false,
    logger,
    errorHandler: console.warn,
  }, {
    // Sauvola binarization compensates for uneven scan backgrounds.
    thresholding_method: "2",
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
    return worker;
  } catch (error) {
    await worker.terminate();
    throw error;
  }
}

export async function recognizePdfPage(page, worker, signal) {
  const base = page.getViewport({ scale: 1 });
  // Aim for 300 DPI and cap pixels to keep large pages within a practical memory budget.
  const scale = Math.min(300 / 72, Math.sqrt(9_000_000 / (base.width * base.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const render = page.render({ canvas, viewport, background: "#fff", intent: "print" });
  const cancelRender = () => render.cancel();
  signal.addEventListener("abort", cancelRender, { once: true });
  try {
    await render.promise;
    signal.throwIfAborted();
    const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
    signal.throwIfAborted();
    const lines = (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(
      paragraph => paragraph.lines.map(line => ({
        text: line.text.trim() + "\n",
        x: line.bbox.x0 / scale,
        y: line.bbox.y1 / scale,
        height: (line.bbox.y1 - line.bbox.y0) / scale,
        reliable: line.confidence >= 85,
        runs: [],
      })),
    ));
    const normalized = text => text.trim().replace(/\s+/gu, " ");
    // Ignore OCR coordinates if they fail to account for the full recognized stream.
    return normalized(lines.map(line => line.text).join("")) === normalized(data.text)
      ? { lines, height: base.height }
      : { text: data.text };
  } finally {
    signal.removeEventListener("abort", cancelRender);
    canvas.width = canvas.height = 0;
  }
}
