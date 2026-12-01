import { createEspeak } from "https://cdn.jsdelivr.net/npm/@spelling-creator/spellophone@0.2.1/dist/browser.js";

self.onmessage = async ({ data: words }) => {
  try {
    const voice = await createEspeak({ cdn: "jsdelivr" });
    voice.setVoice("en-us");
    for (let start = 0; start < words.length; start += 64) {
      const clips = words.slice(start, start + 64).map(word => {
        const { samples, sampleRate, events } = voice.synthesize(word);
        // Drop any engine-added silence at the end of the utterance.
        const end = events.findLast(event => event.type === "end");
        let length = end ? Math.min(samples.length, Math.ceil(end.audioPosition * sampleRate / 1000)) : samples.length;
        while (length > 0 && Math.abs(samples[length - 1]) < 24) length -= 1;
        return { word, samples: samples.slice(0, length), sampleRate };
      });
      self.postMessage({ clips }, clips.map(clip => clip.samples.buffer));
    }
    self.postMessage({ done: true });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
