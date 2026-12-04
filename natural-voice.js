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
  const clips = [];
  for (const { type, data } of messages) {
    if (type === "error") throw new Error(data.error);
    if (type !== "audio" || !data.audio) continue;
    const original = data.audio.getChannelData(0);
    const sampleRate = data.audio.sampleRate;
    data.words.forEach((word, i) => {
      const key = normalize(word);
      if (!key) return;
      const at = Math.round(data.wtimes[i] * sampleRate / 1000);
      const to = Math.round(Math.min(
        data.wtimes[i] + data.wdurations[i],
        data.wtimes[i + 1] ?? Infinity,
      ) * sampleRate / 1000);
      clips.push({ key, samples: original.slice(Math.max(0, at), Math.min(original.length, to)), sampleRate });
    });
  }

  const cache = new Map();
  let clipIndex = 0;
  for (let i = start; i < end; i += 1) {
    const key = normalize(words[i]);
    if (!key) continue;
    const pieces = [];
    let matched = "";
    do {
      const clip = clips[clipIndex++];
      if (!clip || !key.startsWith(matched + clip.key)) throw new Error("Could not align narration");
      matched += clip.key;
      pieces.push(clip);
    } while (matched !== key);
    const length = pieces.reduce((total, piece) => total + piece.samples.length, 0);
    if (!length) throw new Error("Empty narration clip");
    const buffer = context.createBuffer(1, length, pieces[0].sampleRate);
    let offset = 0;
    for (const piece of pieces) {
      buffer.copyToChannel(piece.samples, 0, offset);
      offset += piece.samples.length;
    }
    cache.set(i, buffer);
  }
  if (clipIndex !== clips.length) throw new Error("Could not align narration");
  return cache;
}
