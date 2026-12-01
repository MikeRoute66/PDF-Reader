import { readDocument } from "./documents.js";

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
const font = document.querySelector("#font");
const focus = document.querySelector("#focus");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const before = document.createElement("span");
const highlight = document.createElement("mark");
const after = document.createElement("span");
before.className = "before";
after.className = "after";
before.dir = highlight.dir = after.dir = "auto";

let words = [];
let index = 0;
let timer = null;
let finished = false;
let currentLoad = 0;
let loadController;

function renderWord() {
  const value = words[index];
  word.classList.remove("focused", "rtl");
  if (!value || !focus.checked) {
    word.textContent = value ?? "Ready?";
    return;
  }

  const letters = Array.from(graphemes.segment(value), ({ segment }) => segment);
  const candidates = letters.map((letter, offset) => /[\p{L}\p{N}]/u.test(letter) ? offset : -1)
    .filter(offset => offset >= 0);
  if (!candidates.length) {
    word.textContent = value;
    return;
  }

  const pivot = candidates[Math.floor(candidates.length * 0.3)];
  before.textContent = letters.slice(0, pivot).join("");
  highlight.textContent = letters[pivot];
  after.textContent = letters.slice(pivot + 1).join("");
  word.textContent = value;
  word.classList.toggle("rtl", getComputedStyle(word).direction === "rtl");
  word.classList.add("focused");
  word.replaceChildren(before, highlight, after);
}

font.addEventListener("change", () => {
  word.style.setProperty("--reader-font", `"${font.value}", ${font.value === "Courier New" ? "monospace" : ["Arial", "Verdana"].includes(font.value) ? "sans-serif" : "serif"}`);
});
focus.addEventListener("change", () => {
  if (words.length) renderWord();
});

function render() {
  const total = words.length;
  renderWord();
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
  const pauseMultiplier = words[index].endsWith("\u2014") ? 1.5 : 1;
  timer = setTimeout(() => {
    if (index === words.length - 1) {
      timer = null;
      finished = true;
    } else {
      index += 1;
      schedule();
    }
    render();
  }, pauseMultiplier * 60000 / Number(speed.value));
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
  word.textContent = "Reading document…";
  status.textContent = `Opening ${file.name}…`;
  loadController?.abort();
  loadController = new AbortController();
  const { signal } = loadController;
  try {
    const extracted = await readDocument(file, signal, message => {
      status.textContent = message;
    });
    if (loadId !== currentLoad) return;
    words = extracted;
    status.textContent = words.length
      ? `${file.name} · ${words.length.toLocaleString()} words`
      : "No readable text found. For scans, try a clearer copy with printed English text.";
    render();
  } catch (error) {
    if (loadId !== currentLoad) return;
    status.textContent = error.name === "PasswordException"
      ? "This PDF is password-protected. Choose an unlocked copy."
      : error.name === "UnsupportedFormat"
        ? "Choose a PDF, DOCX, ODT, TXT, or Markdown file."
        : "Could not open this document. Check your connection or try another file.";
    render();
  }
});
