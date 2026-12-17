/** Sample rate the bot's transcriber is sent, and the one the Stream Deck key
 *  records at. 16 kHz mono is all speech recognition uses. */
export const VOICE_SAMPLE_RATE = 16_000;

/**
 * Mono float samples at `inputRate` -> a 16-bit PCM WAV at 16 kHz.
 *
 * Browsers capture at the device's rate (44.1 or 48 kHz); sending that would
 * triple the upload for nothing. Downsampling averages each run of input
 * samples that maps to one output sample — a crude low-pass, which is what
 * keeps consonants from aliasing into noise.
 */
export function encodeWav(
  chunks: Float32Array[],
  inputRate: number,
  targetRate: number = VOICE_SAMPLE_RATE,
): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const input = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    input.set(chunk, offset);
    offset += chunk.length;
  }

  const ratio = inputRate > targetRate ? inputRate / targetRate : 1;
  const rate = ratio === 1 ? Math.round(inputRate) : targetRate;
  const length = Math.floor(total / ratio);
  const bytes = new Uint8Array(44 + length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // bytes per second
  view.setUint16(32, 2, true); // bytes per sample frame
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, length * 2, true);

  for (let i = 0; i < length; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.min(total, Math.max(from + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j];
    const sample = Math.max(-1, Math.min(1, sum / (to - from)));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return bytes;
}
