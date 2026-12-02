export async function streamText(stream, signal, publish, encoding = "utf-8") {
  const reader = stream.pipeThrough(new TextDecoderStream(encoding)).getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  let pending = "";
  let published = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      pending += value;
      if (published && pending.length < 8192) continue;
      let boundary = 0;
      for (const match of pending.matchAll(/\r?\n[ \t]*\r?\n/g)) {
        boundary = match.index + match[0].length;
      }
      if (!boundary && pending.length >= 8192) {
        // Keep short parentheticals and an em dash attached to their surrounding text.
        let depth = 0;
        for (const match of pending.matchAll(/[()]|\s+(?=[^\s\u2014])/gu)) {
          if (match[0] === "(") depth += 1;
          else if (match[0] === ")") depth = Math.max(0, depth - 1);
          else if (!depth) boundary = match.index + match[0].length;
        }
      }
      if (boundary) {
        publish([{ text: pending.slice(0, boundary) }]);
        pending = pending.slice(boundary);
        published = true;
        await yieldToReader();
      }
    }
    if (pending) publish([{ text: pending }]);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function yieldToReader() {
  return new Promise(resolve => setTimeout(resolve, 0));
}
