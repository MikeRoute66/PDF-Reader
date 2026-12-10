import { fitSpeechClip } from "./speech-tempo.js";

const base = "https://cdn.jsdelivr.net/npm/@met4citizen/headtts@1.4.0";

export async function downloadNaturalVoice(context, report) {
  const { HeadTTS } = await import(`${base}/modules/headtts.mjs`);
  const voice = new HeadTTS({
    audioCtx: context,
    workerModule: `${base}/modules/worker-tts.mjs`,
    dictionaryURL: `${base}/dictionaries/`,
    endpoints: navigator.gpu ? ["webgpu", "wasm"] : ["wasm"],
    dtypeWebgpu: "q8",
    dtypeWasm: "q8",
    voices: ["af_bella"],
    splitSentences: false,
  });
  await voice.connect(null, report);
  return voice;
}

export function speechSectionEnd(words, start) {
  let characters = 0;
  let end = start;
  while (end < words.length && end - start < 24) {
    const word = words[end];
    if (end > start && characters + word.length > 220) break;
    characters += word.length + 1;
    end += 1;
    if (/[.!?…][\p{Pe}\p{Pf}"']*$/u.test(word)) break;
  }
  return end;
}

const normalize = value => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export async function synthesizeSection(voice, context, words, start, end) {
  const messages = await voice.synthesize({ input: words.slice(start, end).join(" ") });
  const buffers = [];
  const marks = [];
  let duration = 0;
  for (const { type, data } of messages) {
    if (type === "error") throw new Error(data.error);
    if (type !== "audio" || !data.audio) continue;
    buffers.push(data.audio);
    for (const [i, word] of data.words.entries()) {
      const key = normalize(word);
      if (key && Number.isFinite(data.wtimes[i]) && Number.isFinite(data.wdurations[i])) {
        marks.push({ key, time: duration + data.wtimes[i] / 1000,
          end: duration + (data.wtimes[i] + data.wdurations[i]) / 1000 });
      }
    }
    duration += data.audio.duration;
  }
  if (!marks.length || !buffers.length) throw new Error("No timed narration");

  const starts = [];
  let markIndex = 0;
  let lastTime = marks[0].time;
  for (let i = start; i < end; i += 1) {
    const key = normalize(words[i]);
    if (!key) {
      starts.push(marks[markIndex]?.time ?? lastTime);
      continue;
    }
    const time = marks[markIndex]?.time;
    let matched = "";
    do {
      const mark = marks[markIndex++];
      if (!mark || !key.startsWith(matched + mark.key)) throw new Error("Could not align narration");
      matched += mark.key;
      lastTime = mark.end;
    } while (matched !== key);
    starts.push(time);
  }
  if (markIndex !== marks.length) throw new Error("Could not align narration");

  const sampleRate = buffers[0].sampleRate;
  let clip = buffers[0];
  if (buffers.length > 1) {
    clip = context.createBuffer(1, buffers.reduce((size, buffer) => size + buffer.length, 0), sampleRate);
    let offset = 0;
    for (const buffer of buffers) {
      clip.copyToChannel(buffer.getChannelData(0), 0, offset);
      offset += buffer.length;
    }
  }
  // Keep the audio between all the words and trim only the model's outer padding.
  const from = Math.max(0, Math.floor((starts[0] - 0.025) * sampleRate));
  const to = Math.min(clip.length, Math.ceil((lastTime + 0.06) * sampleRate));
  if (to <= from || starts.at(-1) >= to / sampleRate) throw new Error("Invalid narration timing");
  const buffer = context.createBuffer(1, to - from, sampleRate);
  buffer.copyToChannel(clip.getChannelData(0).subarray(from, to), 0);
  return { buffer, starts: starts.map(time => Math.max(0, time - from / sampleRate)) };
}

export function prepareNaturalSection(context, narration, timeline, start, end) {
  const target = timeline.offsets[end] - timeline.offsets[start];
  return fitSpeechClip(context, narration.buffer, target, true);
}

export function playNaturalSection(context, narration, timeline, start, first, end, update, finish) {
  const target = timeline.offsets[end] - timeline.offsets[start];
  const buffer = prepareNaturalSection(context, narration, timeline, start, end);
  const scale = buffer.duration / narration.buffer.duration;
  const offset = first === start ? 0 : narration.starts[first - start] * scale;
  const begin = context.currentTime + 0.035;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start(begin, offset);

  let visible = first;
  let frame;
  let ended = false;
  function stop() {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame);
    source.stop();
    source.disconnect();
  }
  function tick() {
    const clock = context.getOutputTimestamp?.().contextTime || context.currentTime;
    const position = Math.max(0, clock - begin) + offset;
    while (visible + 1 < end && position >= narration.starts[visible + 1 - start] * scale) visible += 1;
    if (position >= buffer.duration) {
      stop();
      finish();
      return;
    }
    update(visible, timeline.offsets[start] + target * position / buffer.duration);
    frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);
  return stop;
}
