import { describe, expect, it } from "vitest";
import { encodeWav } from "./wav";

const text = (bytes: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...bytes.slice(at, at + n));

describe("encodeWav", () => {
  it("writes a 16 kHz mono 16-bit PCM header the transcriber will accept", () => {
    const wav = encodeWav([new Float32Array(48_000)], 48_000);
    const view = new DataView(wav.buffer);
    expect(text(wav, 0, 4)).toBe("RIFF");
    expect(text(wav, 8, 8)).toBe("WAVEfmt ");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(wav, 36, 4)).toBe("data");
    // One second in, one second out — a third of the samples.
    expect(view.getUint32(40, true)).toBe(16_000 * 2);
    expect(wav.length).toBe(44 + 16_000 * 2);
    expect(view.getUint32(4, true)).toBe(wav.length - 8);
  });

  it("joins chunks in order and averages when downsampling", () => {
    // 3:1 — each output sample is the mean of three inputs.
    const wav = encodeWav(
      [new Float32Array([0.3, 0.3, 0.3, -0.6]), new Float32Array([-0.6, -0.6])],
      48_000,
    );
    const view = new DataView(wav.buffer);
    expect(view.getInt16(44, true)).toBe(Math.trunc(0.3 * 0x7fff));
    expect(view.getInt16(46, true)).toBe(Math.trunc(-0.6 * 0x8000));
  });

  it("clamps out-of-range samples instead of wrapping them", () => {
    const wav = encodeWav([new Float32Array([2, -2])], 16_000);
    const view = new DataView(wav.buffer);
    expect(view.getInt16(44, true)).toBe(0x7fff);
    expect(view.getInt16(46, true)).toBe(-0x8000);
  });

  it("keeps a clip that is already at or below 16 kHz at its own rate", () => {
    const wav = encodeWav([new Float32Array(8000)], 8000);
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(8000);
    expect(wav.length).toBe(44 + 8000 * 2);
  });

  it("produces a valid empty file for no audio", () => {
    expect(encodeWav([], 48_000).length).toBe(44);
  });
});
