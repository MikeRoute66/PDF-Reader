import { connectContents, segmentContents } from "./contents.js";
import { downloadNaturalVoice, playNaturalSection, prepareNaturalSection, speechSectionEnd, synthesizeSection } from "./natural-voice.js";
import { connectPublicLibrary } from "./public-library.js";
import { listFiles, openFile, removeFile, saveFile, savePosition } from "./library.js";
import { streamText } from "./document-stream.js";
import { readArticle, readDocument } from "./documents.js";
import { readingWords } from "./reading-text.js";
import { cacheSpeech, playSpeech, speechWord } from "./audio.js";
import "./preferences.js";
import "./word-fullscreen.js";

const fileInput = document.querySelector("#file");
const word = document.querySelector("#word");
const wordDisplay = word.closest(".reader");
const mobileWordSize = matchMedia("(max-width: 36rem), (pointer: coarse) and (max-width: 64rem)");
const wordRange = document.createRange();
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
const voiceUpgrade = document.querySelector("#voice-upgrade");
const voiceButton = document.querySelector("#download-voice");
const voiceStatus = document.querySelector("#voice-status");
const audioStatus = document.querySelector("#audio-status");
const remaining = document.querySelector("#remaining");
const projectedSavings = document.querySelector("#projected-savings");
const timeSaved = document.querySelector("#time-saved");
const totalSaved = document.querySelector("#total-saved");
// Brysbaert (2019), mean adult English silent nonfiction reading rate.
const averageWordTime = 60 / 238;
const savingsKey = "pdf-reader-time-saved";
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
let sourceChunks = [];
let contents = [];
let explicitContents = false;
let sourceLength = 0;
let loading = false;
let waiting = false;
const selectedFilters = () => new Set(skipOptions.filter(option => option.checked).map(option => option.value));
let sourceTitle;
let libraryEntry;
let restoreOffset;
let libraryNotice = "";
let index = 0;
let timer = null;
let finished = false;
let currentLoad = 0;
let loadController;
let context;
const fastSections = new Map();
let naturalVoice;
let useNatural = false;
const naturalSections = new Map();
let stopSpeech;
let activeAudioEnd;
let audioCreditedThrough;
let starting = false;
let playbackVersion = 0;
let timeline;
let savedSeconds = storedSavings();
let pendingSavings = 0;
let readingSavings = 0;
const lengthDelays = new Map();
const isPlaying = () => timer !== null || Boolean(stopSpeech) || starting || waiting;

function fitWord() {
  word.style.removeProperty("--word-fit");
  if (!mobileWordSize.matches) return;

  const width = word.clientWidth;
  if (!width) return;
  const textWidth = element => {
    wordRange.selectNodeContents(element);
    return wordRange.getBoundingClientRect().width;
  };
  const needed = word.classList.contains("focused")
    ? textWidth(highlight) + 2 * Math.max(textWidth(before), textWidth(after))
    : textWidth(word);
  // Leave room for rounding and glyphs that overhang their advance width.
  if (needed > width - 4) word.style.setProperty("--word-fit", (width - 4) / needed);
}

function renderWord() {
  renderWordText();
  fitWord();
}

function renderWordText() {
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
  fitWord();
});
document.querySelector("#font-size").addEventListener("input", fitWord);
mobileWordSize.addEventListener("change", fitWord);
new ResizeObserver(fitWord).observe(wordDisplay);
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
  play.disabled = !total || restoreOffset !== undefined;
  play.textContent = restoreOffset !== undefined ? "Finding position" : isPlaying() ? "Pause" : finished ? "Replay" : "Play";
  renderRemaining();
  back.disabled = !total || index === 0;
  next.disabled = !total || index === total - 1;
}

function durationLabel(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  const clock = `${String(minutes).padStart(days || hours ? 2 : 1, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return `${days ? days + "d " : ""}${hours ? hours + "h " : ""}${clock}`;
}

function renderRemaining(elapsed = timeline?.offsets[finished || waiting ? words.length : index]) {
  const seconds = Math.max(0, (timeline?.offsets.at(-1) ?? 0) - (elapsed ?? 0));
  const label = words.length ? `${durationLabel(Math.ceil(seconds))} ${loading ? "loaded" : "left"}` : "";
  if (remaining.value !== label) remaining.value = label;
  const wordsLeft = finished || waiting ? 0 : words.length - index;
  const progress = wordsLeft ? Math.max(0, Math.min(1,
    ((elapsed ?? 0) - timeline.offsets[index]) / (timeline.offsets[index + 1] - timeline.offsets[index]))) : 0;
  const estimate = durationLabel(Math.floor(Math.max(0, (wordsLeft - progress) * averageWordTime - seconds)));
  projectedSavings.hidden = !words.length;
  if (timeSaved.value !== estimate) timeSaved.value = estimate;
}

function storedSavings() {
  try {
    const seconds = Number(localStorage.getItem(savingsKey));
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  } catch {
    return 0;
  }
}

function renderTotalSavings() {
  const label = durationLabel(Math.floor(Math.max(0, savedSeconds + pendingSavings)));
  if (totalSaved.value !== label) totalSaved.value = label;
}

function recordReading(first, end, seconds) {
  if (end <= first) return;
  const previous = Math.max(0, readingSavings);
  readingSavings += (end - first) * averageWordTime - seconds;
  pendingSavings += Math.max(0, readingSavings) - previous;
  renderTotalSavings();
}

function saveTotalSavings() {
  if (!pendingSavings) return;
  try {
    const next = Math.max(0, storedSavings() + pendingSavings);
    localStorage.setItem(savingsKey, next);
    savedSeconds = next;
    pendingSavings = 0;
    renderTotalSavings();
  } catch {
    // Keep the current total visible when persistence is unavailable.
  }
}

renderTotalSavings();
setInterval(saveTotalSavings, 2500);
window.addEventListener("pagehide", saveTotalSavings);
window.addEventListener("storage", event => {
  if (event.key !== savingsKey && event.key !== null) return;
  savedSeconds = storedSavings();
  renderTotalSavings();
});

function pause() {
  playbackVersion += 1;
  starting = false;
  waiting = false;
  clearTimeout(timer);
  timer = null;
  stopSpeech?.();
  stopSpeech = undefined;
  activeAudioEnd = undefined;
  saveTotalSavings();
}

function buildTimeline() {
  timeline = { offsets: [0], speech: [], durations: new Map() };
  extendTimeline();
}

function extendTimeline() {
  const { offsets, speech, durations } = timeline;
  const base = 60 / Number(speed.value);

  for (let i = speech.length; i < words.length; i += 1) {
    const value = words[i];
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
  }
}

function complete() {
  pause();
  finished = true;
  render();
}

function schedule() {
  const duration = timeline.offsets[index + 1] - timeline.offsets[index];
  timer = setTimeout(() => {
    recordReading(index, index + 1, duration);
    if (index === words.length - 1) {
      if (loading) {
        pause();
        waiting = true;
        renderLoadingStatus();
        render();
      } else {
        complete();
      }
    } else {
      index += 1;
      schedule();
      render();
    }
  }, duration * 1000);
}

function getNaturalSection(first) {
  for (const section of naturalSections.values()) {
    if (first >= section.first && first < section.end) return section;
  }
  const end = speechSectionEnd(words, first);
  const section = {
    first,
    end,
    ready: synthesizeSection(naturalVoice, context, words, first, end).then(narration => {
      section.controller.signal.throwIfAborted();
      prepareNaturalSection(context, narration, timeline, first, end);
      return narration;
    }).catch(async () => {
      section.controller.signal.throwIfAborted();
      const keys = section.keys;
      const fallback = await cacheSpeech(context, keys, section.controller.signal, () => {});
      return new Map(keys.map((key, i) => [first + i, fallback.get(key)]));
    }),
    keys: words.slice(first, end).map(speechWord),
    controller: new AbortController(),
  };
  section.ready.catch(() => {
    if (naturalSections.get(first) === section) naturalSections.delete(first);
  });
  if (naturalSections.size >= 4) naturalSections.delete(naturalSections.keys().next().value);
  naturalSections.set(first, section);
  return section;
}

function clearAudioSections() {
  for (const sections of [naturalSections, fastSections]) {
    for (const section of sections.values()) section.controller.abort();
    sections.clear();
  }
}

function getFastSection(first) {
  for (const section of fastSections.values()) {
    if (first >= section.first && first < section.end) return section;
  }
  let end = Math.min(words.length, first + 384);
  const current = wordOffsets[first];
  let boundary = Infinity;
  for (const entry of contents) {
    if (entry.offset > current && entry.offset < boundary) boundary = entry.offset;
  }
  if (boundary <= wordOffsets[end - 1]) {
    const stop = wordOffsets.slice(first, end).findIndex(offset => offset >= boundary);
    if (stop > 0) end = first + stop;
  }
  const keys = words.slice(first, end).map(speechWord);
  const controller = new AbortController();
  const section = { first, end, keys, controller, ready: cacheSpeech(context, keys, controller.signal, () => {}) };
  section.ready.catch(() => {
    if (fastSections.get(first) === section) fastSections.delete(first);
  });
  if (fastSections.size >= 4) fastSections.delete(fastSections.keys().next().value);
  fastSections.set(first, section);
  return section;
}

async function startAudioSection(version) {
  const first = index;
  const natural = useNatural;
  const getSection = natural ? getNaturalSection : getFastSection;
  const section = getSection(first);
  showAudioStatus("Preparing the next audio section...");
  const cache = await section.ready;
  if (version !== playbackVersion) return;
  starting = false;
  showAudioStatus(natural ? "Natural voice on." : "Fast voice on. Buffering ahead.");
  const keyAt = natural ? i => i : i => section.keys[i - section.first];
  activeAudioEnd = section.end;
  audioCreditedThrough = first;
  const finish = () => {
    creditAudioThrough(section.end);
    stopSpeech = undefined;
    activeAudioEnd = undefined;
    index = section.end - 1;
    if (section.end < words.length) {
      index = section.end;
      startPlayback();
    } else if (loading) {
      waiting = true;
      renderLoadingStatus();
      render();
    } else {
      complete();
    }
  };
  if (natural && cache.buffer) {
    stopSpeech = playNaturalSection(context, cache, timeline, section.first, first, section.end, showSpokenWord, finish);
  } else {
    stopSpeech = playSpeech(context, keyAt, cache, timeline, first, showSpokenWord, finish, section.end);
  }
  if (section.end < words.length) getSection(section.end);
  render();
}

function showSpokenWord(visible, elapsed) {
  creditAudioThrough(visible);
  if (index !== visible) {
    index = visible;
    render();
  }
  renderRemaining(elapsed);
}

function creditAudioThrough(end) {
  if (end <= audioCreditedThrough) return;
  recordReading(audioCreditedThrough, end, timeline.offsets[end] - timeline.offsets[audioCreditedThrough]);
  audioCreditedThrough = end;
}

async function startPlayback() {
  if (!words.length || restoreOffset !== undefined) return;
  if (!audioToggle.checked) {
    schedule();
    render();
    return;
  }
  const version = ++playbackVersion;
  starting = true;
  render();
  try {
    context ??= new AudioContext();
    await context.resume();
    if (version !== playbackVersion) return;
    await startAudioSection(version);
  } catch (error) {
    if (version !== playbackVersion) return;
    pause();
    audioStatus.textContent = "Audio playback could not start. Try Play again or turn audio off.";
    render();
  }
}

function seek(target) {
  restoreOffset = undefined;
  const resume = isPlaying();
  pause();
  index = Math.max(0, Math.min(target, words.length - 1));
  finished = false;
  if (resume) startPlayback();
  render();
  saveReadingPosition();
}

function showAudioStatus(message) {
  audioStatus.hidden = !message;
  audioStatus.textContent = message;
}

function describeAudio() {
  voiceUpgrade.hidden = !audioToggle.checked;
  if (audioToggle.checked && !isPlaying()) {
    if (useNatural && words[index]) getNaturalSection(index);
    showAudioStatus(useNatural
      ? "Natural voice on. Audio loads in short sections."
      : "Fast voice on. Audio loads as you read.");
  }
}

document.addEventListener("keydown", event => {
  if (event.code !== "Space" || event.repeat || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      play.disabled || document.querySelector("dialog[open]") ||
      event.target.closest?.("input, textarea, select, button, a[href], [contenteditable], [role=button]")) return;
  event.preventDefault();
  play.click();
});

play.addEventListener("click", () => {
  if (isPlaying()) {
    pause();
    render();
    saveReadingPosition();
    return;
  }
  if (finished) seek(0);
  startPlayback();
  if (autoFullscreen.checked && !document.fullscreenElement) {
    workspace.requestFullscreen?.().catch(() => {});
  }
});
back.addEventListener("click", () => seek(index - 10));
next.addEventListener("click", () => seek(index + 10));
position.addEventListener("input", () => seek(Number(position.value) - 1));

function refreshTiming() {
  if (waiting) {
    buildTimeline();
    renderRemaining();
    return;
  }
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
function selectVoice(natural) {
  const resume = isPlaying();
  pause();
  useNatural = natural;
  voiceButton.textContent = natural ? "Use fast voice" : "Use natural voice";
  voiceStatus.textContent = natural ? "Natural voice selected." : "Fast voice selected.";
  describeAudio();
  if (resume && audioToggle.checked) startPlayback();
  render();
}

voiceButton.addEventListener("click", async () => {
  if (naturalVoice) {
    selectVoice(!useNatural);
    return;
  }
  voiceButton.disabled = true;
  voiceStatus.textContent = "Downloading and setting up the natural voice...";
  try {
    context ??= new AudioContext();
    naturalVoice = await downloadNaturalVoice(context, progress => {
      if (progress.lengthComputable && progress.total > 0) {
        voiceStatus.textContent = `Downloading natural voice... ${Math.round(100 * progress.loaded / progress.total)}%`;
      }
    });
    selectVoice(true);
  } catch {
    voiceStatus.textContent = "Could not load the natural voice. Try again or use the fast voice.";
  } finally {
    voiceButton.disabled = false;
  }
});

audioToggle.addEventListener("change", () => {
  pause();
  voiceUpgrade.hidden = !audioToggle.checked;
  if (audioToggle.checked) {
    describeAudio();
  } else {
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

function appendChunk(segments, skip) {
  const result = readingWords(segments, skip);
  for (let i = 0; i < result.words.length; i += 1) {
    words.push(result.words[i]);
    wordOffsets.push(sourceLength + result.offsets[i]);
  }
  for (const segment of segments) sourceLength += segment.text.length;
}

function renderLoadingStatus() {
  if (words.length) {
    const suffix = waiting ? " loaded. Waiting for the next section." : loading ? " loaded so far" : "";
    status.textContent = `${sourceTitle} \u00b7 ${words.length.toLocaleString()} words${suffix}`;
  } else if (!loading) {
    status.textContent = "No readable text remains. Check the skip options or try a clearer copy.";
  }
}

function updateReadingStream(offset = 0) {
  clearAudioSections();
  const skip = selectedFilters();
  words = [];
  wordOffsets = [];
  sourceLength = 0;
  for (const segments of sourceChunks) appendChunk(segments, skip);
  const nextWord = wordOffsets.findIndex(position => position >= offset);
  index = nextWord < 0 ? Math.max(0, words.length - 1) : nextWord;
  finished = false;
  buildTimeline();
  renderLoadingStatus();
  render();
  describeAudio();
}

function restoreReadingPosition() {
  if (restoreOffset === undefined) return;
  const nextWord = wordOffsets.findIndex(offset => offset >= restoreOffset);
  if (nextWord < 0 && loading) return;
  index = nextWord < 0 ? Math.max(0, words.length - 1) : nextWord;
  restoreOffset = undefined;
}

const refreshContents = connectContents(() => ({ entries: contents, loading }), offset => {
  const target = wordOffsets.findIndex(position => position >= offset);
  if (target >= 0) {
    seek(target);
  } else if (loading) {
    pause();
    restoreOffset = offset;
    render();
  } else if (words.length) {
    seek(words.length - 1);
  }
});

function publishSection(segments) {
  sourceChunks.push(segments);
  if (!explicitContents) {
    const entries = segmentContents(segments, sourceLength);
    if (entries.length) {
      contents.push(...entries);
      refreshContents();
    }
  }
  appendChunk(segments, selectedFilters());
  extendTimeline();
  if (activeAudioEnd < words.length) {
    (useNatural ? getNaturalSection : getFastSection)(activeAudioEnd);
  }
  restoreReadingPosition();
  if (waiting && index + 1 < words.length) {
    waiting = false;
    index += 1;
    startPlayback();
  }
  renderLoadingStatus();
  render();
}

for (const option of skipOptions) {
  option.addEventListener("change", () => {
    if (!sourceChunks.length) return;
    const offset = wordOffsets[index] ?? 0;
    pause();
    showAudioStatus("");
    updateReadingStream(offset);
  });
}

async function loadSource(name, read, errorMessage, entry) {
  saveReadingPosition();
  libraryEntry = entry;
  restoreOffset = entry?.offset || undefined;
  const loadId = ++currentLoad;
  pause();
  readingSavings = 0;
  clearAudioSections();
  sourceChunks = [];
  contents = [];
  explicitContents = false;
  refreshContents();
  sourceLength = 0;
  sourceTitle = name;
  loading = true;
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
      if (!signal.aborted && !words.length) status.textContent = message;
    }, segments => {
      if (!signal.aborted) publishSection(segments);
    }, entries => {
      if (signal.aborted || !entries.length) return;
      explicitContents = true;
      contents = entries;
      refreshContents();
    });
    if (loadId !== currentLoad) return;
    loading = false;
    sourceTitle = result?.title || name;
    if (result?.segments) {
      const skip = selectedFilters();
      const provisional = sourceChunks.flat();
      if (!provisional.length && !explicitContents) contents = segmentContents(result.segments, 0);
      const reclassify = !provisional.length || result.segments.some((segment, i) =>
        skip.has(segment.kind) !== skip.has(provisional[i]?.kind));
      sourceChunks = [result.segments];
      if (reclassify) {
        const resume = isPlaying();
        const atEnd = waiting;
        const offset = atEnd ? sourceLength : wordOffsets[index] ?? 0;
        if (atEnd) pause();
        updateReadingStream(offset);
        if (atEnd && words.length) {
          complete();
        } else if (resume && !atEnd && (audioToggle.checked || wordOffsets[index] !== offset)) {
          pause();
          startPlayback();
        }
      } else if (waiting) {
        complete();
      }
    } else if (waiting) {
      complete();
    }
    restoreReadingPosition();
    refreshContents();
    renderLoadingStatus();
    render();
    describeAudio();
  } catch (error) {
    if (loadId !== currentLoad) return;
    loading = false;
    restoreReadingPosition();
    if (waiting) complete();
    refreshContents();
    status.textContent = words.length ? `${sourceTitle} \u00b7 Loaded sections are available. The rest could not be loaded.`
      : error.name === "IndirectDjvu"
      ? error.message
      : error.name === "PasswordException"
      ? "This PDF is password-protected. Choose an unlocked copy."
      : error.name === "UnsupportedFormat"
        ? "Choose a PDF, DjVu, DOCX, ODT, EPUB, TXT, or Markdown file."
        : errorMessage;
    render();
    describeAudio();
  }
}

function saveReadingPosition() {
  const entry = libraryEntry;
  const offset = wordOffsets[index];
  if (!entry || restoreOffset !== undefined || offset === undefined || offset === entry.offset) return;
  const previous = entry.offset;
  entry.offset = offset;
  savePosition(entry.id, offset).catch(() => {
    if (entry.offset === offset) entry.offset = previous;
  });
}

setInterval(saveReadingPosition, 2500);
window.addEventListener("pagehide", saveReadingPosition);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) saveReadingPosition();
});

function loadUploadedFile(file, entry) {
  loadSource(file.name, async (signal, report, publish, setContents) => ({
    segments: await readDocument(file, signal, report, publish, setContents),
  }), "Could not open this document. Check your connection or try another file.", entry);
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (!file) return;
  fileInput.value = "";
  loadUploadedFile(file);
  const loadId = currentLoad;
  libraryNotice = "";
  saveFile(file).then(entry => {
    if (currentLoad === loadId) {
      libraryEntry = entry;
      saveReadingPosition();
    }
    if (libraryDialog.open) refreshLibrary();
  }).catch(() => {
    libraryNotice = "This file could not be saved locally. You can still read the open copy.";
    if (libraryDialog.open) refreshLibrary();
  });
});

const libraryDialog = document.querySelector("#library-dialog");
const libraryStatus = document.querySelector("#library-status");
const libraryFiles = document.querySelector("#library-files");
let libraryView = 0;

async function refreshLibrary() {
  const view = ++libraryView;
  try {
    const entries = await listFiles();
    if (view !== libraryView) return;
    libraryFiles.replaceChildren();
    libraryStatus.textContent = libraryNotice || (entries.length ? "" : "No uploaded documents yet.");
    for (const entry of entries) {
      const row = document.createElement("li");
      const open = document.createElement("button");
      const remove = document.createElement("button");
      open.type = remove.type = "button";
      open.textContent = entry.name;
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${entry.name} from library`);
      open.addEventListener("click", async () => {
        open.disabled = true;
        try {
          const file = await openFile(entry.id);
          if (!file) throw new Error("Saved file missing");
          if (libraryDialog.open && view === libraryView) {
            if (libraryEntry?.id === entry.id) {
              libraryDialog.close();
              return;
            }
            libraryDialog.close();
            loadUploadedFile(file, entry);
          }
        } catch {
          libraryStatus.textContent = "Could not open this saved document.";
        } finally {
          open.disabled = false;
        }
      });
      remove.addEventListener("click", async () => {
        open.disabled = remove.disabled = true;
        try {
          await removeFile(entry.id);
          if (libraryEntry?.id === entry.id) libraryEntry = undefined;
          refreshLibrary();
        } catch {
          libraryStatus.textContent = "Could not remove this saved document.";
          open.disabled = remove.disabled = false;
        }
      });
      row.append(open, remove);
      libraryFiles.append(row);
    }
  } catch {
    if (view !== libraryView) return;
    libraryFiles.replaceChildren();
    libraryStatus.textContent = "Local storage is unavailable in this browser.";
  }
}

document.querySelector("#open-library").addEventListener("click", () => {
  saveReadingPosition();
  libraryDialog.showModal();
  refreshLibrary();
});
libraryDialog.addEventListener("close", () => { libraryView += 1; });

connectPublicLibrary((name, download) => {
  loadSource(name, async (signal, report, publish, setContents) => ({
    segments: await readDocument(await download(signal), signal, report, publish, setContents),
  }), "Could not open this public document. Try again.");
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
loadSource("King James Bible", async (signal, report, publish, setContents) => {
  fetch(new URL("./bible-contents.json", import.meta.url), { signal })
    .then(response => response.ok ? response.json() : [])
    .then(setContents).catch(() => {});
  const response = await fetch(new URL("./bible-kjv.txt", import.meta.url), { signal });
  if (!response.ok) throw new Error("Bible text unavailable");
  await streamText(response.body, signal, publish);
}, "Could not load the Bible. Reload the page to retry or choose another document.");
