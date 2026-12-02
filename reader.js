import { readArticle, readDocument } from "./documents.js";
import { readingWords } from "./reading-text.js";
import { cacheSpeech, playSpeech, speechWord } from "./audio.js";
import "./preferences.js";
import "./word-fullscreen.js";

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
const punctuationPause = document.querySelector("#punctuation-pause");
const wordDelay = document.querySelector("#word-delay");
const audioToggle = document.querySelector("#audio");
const audioStatus = document.querySelector("#audio-status");
const remaining = document.querySelector("#remaining");
const optionsDialog = document.querySelector("#options-dialog");
const fullscreen = document.querySelector("#fullscreen");
const autoFullscreen = document.querySelector("#auto-fullscreen");
const skipOptions = [...document.querySelectorAll(".skip-options input")];
const workspace = document.querySelector("main");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const before = document.createElement("span");
const highlight = document.createElement("mark");
const after = document.createElement("span");
before.className = "before";
after.className = "after";
before.dir = highlight.dir = after.dir = "auto";

let words = [];
let wordOffsets = [];
let sourceSegments;
let sourceTitle;
let index = 0;
let timer = null;
let finished = false;
let currentLoad = 0;
let loadController;
let speechController;
let context;
let audioCache;
let audioKeys = [];
let preparing = false;
let stopSpeech;
let starting = false;
let playbackVersion = 0;
let timeline;
const lengthDelays = new Map();
const isPlaying = () => timer !== null || Boolean(stopSpeech) || starting;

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
  play.disabled = !total || preparing;
  play.textContent = preparing ? "Preparing audio" : isPlaying() ? "Pause" : finished ? "Replay" : "Play";
  renderRemaining();
  back.disabled = !total || index === 0;
  next.disabled = !total || index === total - 1;
}

function renderRemaining(elapsed = timeline?.offsets[finished ? words.length : index]) {
  const seconds = Math.max(0, Math.ceil((timeline?.offsets.at(-1) ?? 0) - (elapsed ?? 0)));
  const label = words.length
    ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`
    : "";
  if (remaining.value !== label) remaining.value = label;
}

function pause() {
  playbackVersion += 1;
  starting = false;
  clearTimeout(timer);
  timer = null;
  stopSpeech?.();
  stopSpeech = undefined;
}

function buildTimeline() {
  const offsets = new Float64Array(words.length + 1);
  const speech = new Float64Array(words.length);
  const durations = new Map();
  const base = 60 / Number(speed.value);

  words.forEach((value, i) => {
    if (!durations.has(value)) {
      const end = value.replace(/[\p{Pe}\p{Pf}"']+$/u, "");
      let gap = end.endsWith("\u2014") ? 0.5 : 0;
      if (punctuationPause.checked) {
        if (/[.!?\u2026]$/u.test(end)) gap += 0.75;
        else if (/[,;:]$/u.test(end)) gap += 0.35;
      }
      let extra = 0;
      if (wordDelay.checked) {
        if (!lengthDelays.has(value)) {
          const length = Array.from(graphemes.segment(value))
            .filter(({ segment }) => /[\p{L}\p{N}]/u.test(segment)).length;
          lengthDelays.set(value, Math.min(0.8, Math.max(0, length - 6) * 0.08));
        }
        extra = lengthDelays.get(value);
      }
      durations.set(value, { speech: base * (1 + extra), gap: base * gap });
    }
    const duration = durations.get(value);
    speech[i] = duration.speech;
    offsets[i + 1] = offsets[i] + duration.speech + duration.gap;
  });

  timeline = { offsets, speech };
}

function complete() {
  pause();
  finished = true;
  render();
}

function schedule() {
  const duration = timeline.offsets[index + 1] - timeline.offsets[index];
  timer = setTimeout(() => {
    if (index === words.length - 1) {
      complete();
    } else {
      index += 1;
      schedule();
      render();
    }
  }, duration * 1000);
}

async function startPlayback() {
  if (!words.length || preparing) return;
  if (!audioToggle.checked || !audioCache) {
    schedule();
    render();
    return;
  }
  const version = ++playbackVersion;
  starting = true;
  render();
  try {
    await context.resume();
    if (version !== playbackVersion) return;
    starting = false;
    stopSpeech = playSpeech(context, audioKeys, audioCache, timeline, index, (visible, elapsed) => {
      if (index !== visible) {
        index = visible;
        render();
      }
      renderRemaining(elapsed);
    }, () => {
      index = words.length - 1;
      complete();
    });
    render();
  } catch (error) {
    if (version !== playbackVersion) return;
    pause();
    audioStatus.textContent = "Audio playback could not start. Try Play again or turn audio off.";
    render();
  }
}

function seek(target) {
  const resume = isPlaying();
  pause();
  index = Math.max(0, Math.min(target, words.length - 1));
  finished = false;
  if (resume) startPlayback();
  render();
}

function showAudioStatus(message) {
  audioStatus.hidden = !message;
  audioStatus.textContent = message;
}

async function prepareAudio() {
  if (!words.length || !audioToggle.checked || preparing) return;
  if (!audioKeys.length) audioKeys = words.map(speechWord);
  if (audioCache && audioKeys.every(key => !key || audioCache.has(key))) {
    showAudioStatus("Audio ready.");
    return;
  }
  const controller = new AbortController();
  speechController = controller;
  preparing = true;
  showAudioStatus("Preparing audio for the whole document…");
  render();
  try {
    context ??= new AudioContext();
    const cached = await cacheSpeech(context, audioKeys, controller.signal, progress => {
      if (!controller.signal.aborted) showAudioStatus(`Preparing audio… ${Math.floor(progress * 100)}%`);
    }, audioCache);
    if (controller.signal.aborted) return;
    audioCache = cached;
    showAudioStatus("Audio ready.");
  } catch {
    if (controller.signal.aborted) return;
    audioToggle.checked = false;
    showAudioStatus("Audio could not be prepared. Turn it on again to retry.");
  } finally {
    if (speechController === controller) {
      preparing = false;
      render();
    }
  }
}

play.addEventListener("click", () => {
  if (isPlaying()) {
    pause();
    render();
    return;
  }
  if (finished) seek(0);
  if (autoFullscreen.checked && !document.fullscreenElement) {
    workspace.requestFullscreen?.().catch(() => {});
  }
  startPlayback();
});
back.addEventListener("click", () => seek(index - 10));
next.addEventListener("click", () => seek(index + 10));
position.addEventListener("input", () => seek(Number(position.value) - 1));

function refreshTiming() {
  const resume = isPlaying();
  pause();
  buildTimeline();
  if (resume) startPlayback();
  renderRemaining();
}
speed.addEventListener("input", () => {
  rate.value = `${speed.value} WPM`;
  refreshTiming();
});
rate.value = `${speed.value} WPM`;
punctuationPause.addEventListener("change", refreshTiming);
wordDelay.addEventListener("change", refreshTiming);
audioToggle.addEventListener("change", () => {
  pause();
  if (audioToggle.checked) {
    prepareAudio();
  } else {
    speechController?.abort();
    speechController = undefined;
    preparing = false;
    showAudioStatus("");
  }
  render();
});
document.querySelector("#open-options").addEventListener("click", () => optionsDialog.showModal());
fullscreen.disabled = !document.fullscreenEnabled;
fullscreen.addEventListener("click", () => {
  optionsDialog.close();
  const action = document.fullscreenElement ? document.exitFullscreen() : workspace.requestFullscreen();
  action.catch(() => {});
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit fullscreen" : "Fullscreen";
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && isPlaying()) {
    pause();
    render();
  }
});

function updateReadingStream(offset = 0) {
  const skip = new Set(skipOptions.filter(option => option.checked).map(option => option.value));
  ({ words, offsets: wordOffsets } = readingWords(sourceSegments, skip));
  const nextWord = wordOffsets.findIndex(position => position >= offset);
  index = nextWord < 0 ? Math.max(0, words.length - 1) : nextWord;
  finished = false;
  audioKeys = [];
  buildTimeline();
  status.textContent = words.length
    ? `${sourceTitle} · ${words.length.toLocaleString()} words`
    : "No readable text remains. Check the skip options or try a clearer copy.";
  render();
  prepareAudio();
}

for (const option of skipOptions) {
  option.addEventListener("change", () => {
    if (!sourceSegments) return;
    const offset = wordOffsets[index] ?? 0;
    pause();
    speechController?.abort();
    speechController = undefined;
    preparing = false;
    showAudioStatus("");
    updateReadingStream(offset);
  });
}

async function loadSource(name, read, errorMessage) {
  const loadId = ++currentLoad;
  pause();
  speechController?.abort();
  speechController = undefined;
  preparing = false;
  audioCache = undefined;
  audioKeys = [];
  sourceSegments = undefined;
  lengthDelays.clear();
  wordOffsets = [];
  showAudioStatus("");
  words = [];
  index = 0;
  finished = false;
  buildTimeline();
  render();
  word.textContent = "Reading document…";
  status.textContent = `Opening ${name}…`;
  loadController?.abort();
  loadController = new AbortController();
  const { signal } = loadController;
  try {
    const result = await read(signal, message => {
      if (!signal.aborted) status.textContent = message;
    });
    if (loadId !== currentLoad) return;
    sourceTitle = result.title || name;
    sourceSegments = result.segments;
    updateReadingStream();
  } catch (error) {
    if (loadId !== currentLoad) return;
    status.textContent = error.name === "PasswordException"
      ? "This PDF is password-protected. Choose an unlocked copy."
      : error.name === "UnsupportedFormat"
        ? "Choose a PDF, DOCX, ODT, EPUB, TXT, or Markdown file."
        : errorMessage;
    render();
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (!file) return;
  fileInput.value = "";
  loadSource(file.name, async (signal, report) => ({
    segments: await readDocument(file, signal, report),
  }), "Could not open this document. Check your connection or try another file.");
});

const importDialog = document.querySelector("#import-dialog");
const pasteText = document.querySelector("#paste-text");
const articleUrl = document.querySelector("#article-url");
const importStatus = document.querySelector("#import-status");
document.querySelector("#open-import").addEventListener("click", () => {
  importStatus.textContent = "";
  importDialog.showModal();
});
document.querySelector("#close-import").addEventListener("click", () => importDialog.close());
document.querySelector("#import-form").addEventListener("submit", event => {
  event.preventDefault();
  const text = pasteText.value.trim();
  const address = articleUrl.value.trim();
  if (!text && !address) {
    importStatus.textContent = "Paste text or enter an article URL.";
    return;
  }
  importDialog.close();
  event.target.reset();
  if (text) {
    loadSource("Pasted text", async () => ({ segments: [{ text }] }), "Could not read the pasted text.");
  } else {
    loadSource(address, signal => readArticle(address, signal),
      "Could not import this URL. Some sites block browser imports. Try pasting the article text.");
  }
});

// Public-domain King James Version, Project Gutenberg eBook 10.
// https://www.gutenberg.org/ebooks/10
loadSource("King James Bible", async signal => {
  const response = await fetch(new URL("./bible-kjv.txt", import.meta.url), { signal });
  if (!response.ok) throw new Error("Bible text unavailable");
  return { segments: [{ text: await response.text() }] };
}, "Could not load the Bible. Reload the page to retry or choose another document.");
