// Decode the working audio once and keep the AudioBuffer in memory, for the
// waveform and for the client-side VAD pass over the whole clip.

import { readFile } from "./importProgress.js";

let _buffer = null;
let _decoding = null;

// Preserve a WAV's native rate instead of upsampling long 16 kHz recordings
// to the device's usual 48 kHz (which triples the decoded audio's memory).
export function wavSampleRate(arrayBuf) {
  const view = new DataView(arrayBuf);
  const tag = (at) => String.fromCharCode(...new Uint8Array(arrayBuf, at, 4));
  if (view.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'fmt ' && size >= 16 && at + 24 <= view.byteLength) {
      const rate = view.getUint32(at + 12, true);
      return rate >= 8000 && rate <= 192000 ? rate : undefined;
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

function audioCtx(sampleRate) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (sampleRate) {
    try { return new AC({ sampleRate }); } catch { /* Browser/device may not support this rate. */ }
  }
  return new AC();
}

export async function loadAudio(blob, onProgress) {
  _buffer = null;
  const arrayBuf = onProgress
    ? await readFile(blob, "arrayBuffer", (transfer) => onProgress("reading", transfer))
    : await blob.arrayBuffer();
  if (onProgress) await onProgress("decoding");
  const ctx = audioCtx(wavSampleRate(arrayBuf));
  _decoding = new Promise((resolve, reject) => {
    // callback form for the widest browser support
    // Decoding consumes this buffer; no other caller needs a duplicate copy.
    ctx.decodeAudioData(arrayBuf, (buf) => resolve(buf), (err) => reject(err));
  });
  try { _buffer = await _decoding; }
  finally { try { await ctx.close(); } catch {} }
  return { duration: _buffer.duration, sampleRate: _buffer.sampleRate };
}

export function hasAudio() {
  return !!_buffer;
}

export function getDuration() {
  return _buffer ? _buffer.duration : 0;
}

function downmixMono(buffer, startSample, endSample) {
  const len = Math.max(0, endSample - startSample);
  const out = new Float32Array(len);
  const chans = buffer.numberOfChannels;
  for (let c = 0; c < chans; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += data[startSample + i] / chans;
  }
  return out;
}

// The whole clip, downmixed to mono, at its native sample rate - what the
// client-side VAD library needs (it resamples to 16kHz internally).
export function getMonoSamples() {
  if (!_buffer) return null;
  return { data: downmixMono(_buffer, 0, _buffer.length), sampleRate: _buffer.sampleRate };
}
