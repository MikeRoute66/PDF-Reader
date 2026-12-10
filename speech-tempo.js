const compressedClips = new WeakMap();

export function fitSpeechClip(context, clip, seconds, stretch = false) {
  const length = Math.max(1, Math.floor(seconds * clip.sampleRate + 1e-6));
  if (clip.length === length || (!stretch && clip.length < length)) return clip;

  let cached = compressedClips.get(clip);
  if (!cached) {
    cached = new Map();
    compressedClips.set(clip, cached);
  }
  if (!cached.has(length)) {
    const samples = resizeSpeech(clip.getChannelData(0), clip.sampleRate, length, stretch);
    const buffer = context.createBuffer(1, length, clip.sampleRate);
    buffer.copyToChannel(samples, 0);
    // Keep recent speed settings without retaining clips for every slider position.
    if (cached.size >= 3) cached.delete(cached.keys().next().value);
    cached.set(length, buffer);
  }
  return cached.get(length);
}

// Waveform-similarity overlap-add compresses time by joining unresampled
// waveform grains at matching phases.
export function compressSpeech(input, sampleRate, length) {
  return input.length <= length ? input : resizeSpeech(input, sampleRate, length);
}

function resizeSpeech(input, sampleRate, length, stretch = false) {
  if (input.length < 2) return new Float32Array(length).fill(input[0] ?? 0);
  const grain = Math.min(input.length, Math.round(sampleRate * 0.026), Math.max(2, Math.floor(length / 2)));
  const hop = Math.max(1, Math.floor(grain / 2));
  const radius = Math.round(sampleRate * 0.008);
  const lastInput = input.length - grain;
  const lastOutput = length - grain;
  const output = new Float32Array(length);
  output.set(input.subarray(0, Math.min(grain, length)));

  let previousOutput = 0;
  for (let pos = Math.min(hop, lastOutput); pos > previousOutput; pos = Math.min(pos + hop, lastOutput)) {
    const overlap = grain - (pos - previousOutput);
    const predicted = Math.round(pos * lastInput / lastOutput);
    const from = Math.max(0, predicted - radius);
    const to = Math.min(lastInput, predicted + radius);
    let best = predicted;
    let bestScore = -Infinity;
    for (let candidate = from; candidate <= to; candidate += stretch ? 3 : 1) {
      let product = 0;
      let energy = 0;
      for (let i = 0; i < overlap; i += 2) {
        const incoming = input[candidate + i];
        product += output[pos + i] * incoming;
        energy += incoming * incoming;
      }
      const score = product / Math.sqrt(energy + 1e-7);
      if (score > bestScore + 1e-8 ||
          (Math.abs(score - bestScore) <= 1e-8 && Math.abs(candidate - predicted) < Math.abs(best - predicted))) {
        bestScore = score;
        best = candidate;
      }
    }
    for (let i = 0; i < grain; i += 1) {
      const mix = Math.min(1, (i + 1) / (overlap + 1));
      output[pos + i] += (input[best + i] - output[pos + i]) * mix;
    }
    previousOutput = pos;
  }

  const fade = Math.min(Math.floor(length / 4), Math.round(sampleRate * 0.003));
  for (let i = 0; i < fade; i += 1) output[length - 1 - i] *= i / fade;
  return output;
}
