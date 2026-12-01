const pdfJsBase = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438";
const fileInput = document.querySelector("#file");
const word = document.querySelector("#word");
const status = document.querySelector("#status");
const count = document.querySelector("#count");
const position = document.querySelector("#position");
const speed = document.querySelector("#speed");
const rate = document.querySelector("#rate");
const play = document.querySelector("#play");
const back = document.querySelector("#back");
const next = document.querySelector("#next");

let words = [];
let index = 0;
let timer = null;
let finished = false;
let currentLoad = 0;
let loadingTask;

function render() {
  const total = words.length;
  word.textContent = words[index] ?? "Ready?";
  count.textContent = total ? `${index + 1} / ${total}` : "0 / 0";
  position.max = Math.max(1, total);
  position.value = index + 1;
  position.disabled = !total || total === 1;
  play.disabled = !total;
  play.textContent = timer !== null ? "Pause" : finished ? "Replay" : "Play";
  back.disabled = !total || index === 0;
  next.disabled = !total || index === total - 1;
}

function pause() {
  clearTimeout(timer);
  timer = null;
}

function schedule() {
  timer = setTimeout(() => {
    if (index === words.length - 1) {
      timer = null;
      finished = true;
    } else {
      index += 1;
      schedule();
    }
    render();
  }, 60000 / Number(speed.value));
}

function seek(target) {
  index = Math.max(0, Math.min(target, words.length - 1));
  finished = false;
  if (timer !== null) {
    pause();
    schedule();
  }
  render();
}

play.addEventListener("click", () => {
  if (timer !== null) {
    pause();
  } else {
    if (finished) seek(0);
    schedule();
  }
  render();
});
back.addEventListener("click", () => seek(index - 10));
next.addEventListener("click", () => seek(index + 10));
position.addEventListener("input", () => seek(Number(position.value) - 1));
speed.addEventListener("input", () => {
  rate.value = `${speed.value} WPM`;
  if (timer !== null) {
    pause();
    schedule();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && timer !== null) {
    pause();
    render();
  }
});

fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;
  fileInput.value = "";
  const loadId = ++currentLoad;
  pause();
  words = [];
  index = 0;
  finished = false;
  render();
  word.textContent = "Reading PDF…";
  status.textContent = `Opening ${file.name}…`;
  let task;
  try {
    const previous = loadingTask;
    loadingTask = undefined;
    if (previous) await previous.destroy();
    const pdfjs = await import(`${pdfJsBase}/legacy/build/pdf.mjs`);
    const data = new Uint8Array(await file.arrayBuffer());
    if (loadId !== currentLoad) return;
    pdfjs.GlobalWorkerOptions.workerSrc = `${pdfJsBase}/legacy/build/pdf.worker.mjs`;
    task = loadingTask = pdfjs.getDocument({
      data,
      cMapUrl: `${pdfJsBase}/cmaps/`,
      standardFontDataUrl: `${pdfJsBase}/standard_fonts/`,
      wasmUrl: `${pdfJsBase}/wasm/`,
    });
    const pdf = await task.promise;
    const extracted = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const { items } = await page.getTextContent();
      if (loadId !== currentLoad) return;
      let text = "";
      for (const item of items) {
        if ("str" in item) text += item.str + (item.hasEOL ? "\n" : "");
      }
      for (const token of text.match(/\S+/gu) ?? []) extracted.push(token);
      page.cleanup();
      status.textContent = `Reading page ${pageNumber} of ${pdf.numPages}…`;
    }
    words = extracted;
    status.textContent = words.length
      ? `${file.name} · ${words.length.toLocaleString()} words`
      : "No selectable text found. Try a text-based PDF or an OCR copy.";
    render();
  } catch (error) {
    if (loadId !== currentLoad) return;
    status.textContent = error.name === "PasswordException"
      ? "This PDF is password-protected. Choose an unlocked copy."
      : "Could not open this PDF. Check your connection or try another file.";
    render();
  } finally {
    if (task && loadingTask === task) {
      loadingTask = undefined;
      await task.destroy().catch(console.warn);
    }
  }
});
