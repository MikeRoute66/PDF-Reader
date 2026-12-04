import { createPdfOcr } from "./ocr.js";
import { yieldToReader } from "./document-stream.js";

let decoder;

function loadDecoder() {
  decoder ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://djvu.js.org/assets/dist/djvu.js";
    script.integrity = "sha384-2L4uchU1kPKhHq+pfHZRZC4Aa0iSaT8GV8fX1oUuvmIJJaBguw2+zwG1sheMRee4";
    script.crossOrigin = "anonymous";
    script.onload = () => resolve(globalThis.DjVu);
    script.onerror = () => {
      script.remove();
      reject(new Error("Could not download the DjVu decoder."));
    };
    document.head.append(script);
  }).catch(error => {
    decoder = undefined;
    throw error;
  });
  return decoder;
}

async function recognizeImage(image, ocr, signal) {
  const scale = Math.min(1, Math.sqrt(9_000_000 / (image.width * image.height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d", { alpha: false });
  try {
    if (scale === 1) {
      context.putImageData(image, 0, 0);
    } else {
      const bitmap = await createImageBitmap(image, { resizeWidth: canvas.width, resizeHeight: canvas.height });
      try {
        context.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
    }
    signal.throwIfAborted();
    const { data } = await ocr.recognize(canvas);
    signal.throwIfAborted();
    return data.text;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function readDjvu(file, signal, reportProgress, publish) {
  const [library, data] = await Promise.all([loadDecoder(), file.arrayBuffer()]);
  signal.throwIfAborted();
  const worker = new library.Worker();
  let ocr;
  let rejectCancellation;
  const cancelled = new Promise((resolve, reject) => { rejectCancellation = reject; });
  const cancel = () => rejectCancellation(signal.reason);
  const run = task => Promise.race([task, cancelled]);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await run(worker.createDocument(data));
    if (!await run(worker.doc.isBundled().run())) {
      throw new DOMException("This DjVu index needs its separate page files. Open a bundled DjVu document.", "IndirectDjvu");
    }
    const pages = await run(worker.doc.getPagesQuantity().run());
    let scanStatus;
    for (let index = 1; index <= pages; index += 1) {
      signal.throwIfAborted();
      reportProgress(`Reading DjVu page ${index} of ${pages}...`);
      const page = worker.doc.getPage(index);
      let text = (await run(page.getText().run()) ?? "").replace(/[\x1c-\x1f]/g, "\n");
      if (!/[\p{L}\p{N}]/u.test(text)) {
        scanStatus = `Recognizing DjVu scan ${index} of ${pages}`;
        reportProgress(`Decoding DjVu page ${index} of ${pages}...`);
        const image = await run(page.getImageData().run());
        reportProgress(scanStatus + "...");
        // Let initialization finish before handling cancellation so the OCR worker is cleaned up.
        ocr ??= await createPdfOcr(({ status, progress }) => {
          if (!signal.aborted && status === "recognizing text") {
            reportProgress(`${scanStatus} (${Math.round(progress * 100)}%)`);
          }
        });
        signal.throwIfAborted();
        text = await recognizeImage(image, ocr, signal);
      }
      publish([{ text: text + "\n\n", heading: { title: `Page ${index}`, level: 1 } }]);
      await yieldToReader();
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    worker.terminate();
    await ocr?.terminate();
  }
}
