import { fitSpeechClip } from "./speech-tempo.js";

export function speechWord(word) {
  const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  return clean.toLowerCase();
}

export function cacheSpeech(context, keys, signal, report, existing) {
  const cache = new Map(existing);
  const tokens = [...new Set(keys.filter(key => key && !cache.has(key)))];
  const originalSize = cache.size;
  if (!tokens.length) return Promise.resolve(cache);

  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./audio-worker.js", import.meta.url), { type: "module" });
    const cleanup = () => {
      worker.terminate();
      signal.removeEventListener("abort", abort);
    };
    const fail = reason => {
      cleanup();
      reject(reason);
    };
    const abort = () => fail(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = event => fail(new Error(event.message || "Speech worker failed"));
    worker.onmessage = ({ data }) => {
      try {
        if (data.error) {
          fail(new Error(data.error));
        } else if (data.done) {
          cleanup();
          resolve(cache);
        } else {
          for (const { word, samples, sampleRate } of data.clips) {
            let buffer = null;
            if (samples.length) {
              buffer = context.createBuffer(1, samples.length, sampleRate);
              buffer.getChannelData(0).set(Float32Array.from(samples, value => value / 32768));
            }
            cache.set(word, buffer);
          }
          report((cache.size - originalSize) / tokens.length);
        }
      } catch (error) {
        fail(error);
      }
    };
    worker.postMessage(tokens);
  });
}

export function playSpeech(context, keys, cache, timeline, first, update, finish, end = keys.length) {
  const keyAt = typeof keys === "function" ? keys : index => keys[index];
  const startTime = context.currentTime + 0.06;
  const baseline = timeline.offsets[first];
  const sources = new Set();
  let next = first;
  let visible = first;
  let frame;
  let pump;

  function enqueue() {
    const horizon = context.currentTime + 0.3;
    while (next < end) {
      const time = startTime + timeline.offsets[next] - baseline;
      if (time > horizon) break;
      const buffer = cache.get(keyAt(next));
      const slot = timeline.speech[next];
      // If a suspended tab missed this slot, skip it instead of playing late.
      if (buffer && time >= context.currentTime) {
        const source = context.createBufferSource();
        source.buffer = fitSpeechClip(context, buffer, slot);
        source.connect(context.destination);
        sources.add(source);
        source.onended = () => {
          sources.delete(source);
          source.disconnect();
        };
        source.start(time);
      }
      next += 1;
    }
  }

  function stop() {
    clearInterval(pump);
    cancelAnimationFrame(frame);
    for (const source of sources) source.stop();
    sources.clear();
  }

  function show() {
    const heard = context.getOutputTimestamp?.().contextTime || context.currentTime;
    const elapsed = heard - startTime + baseline;
    while (visible < end && elapsed >= timeline.offsets[visible + 1]) {
      visible += 1;
    }
    if (visible === end) {
      stop();
      finish();
      return;
    }
    update(visible, Math.max(baseline, elapsed));
    frame = requestAnimationFrame(show);
  }

  enqueue();
  pump = setInterval(enqueue, 80);
  frame = requestAnimationFrame(show);
  return stop;
}
