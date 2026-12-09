import test from 'node:test';
import assert from 'node:assert/strict';
import { wavSampleRate, loadAudio } from '../web/js/wav.js';
function wavHeader(sampleRate = 16000) {
  const bytes = new Uint8Array(44);
  const view = new DataView(bytes.buffer);
  const tag = (at,s) => bytes.set(new TextEncoder().encode(s),at);
  tag(0,'RIFF');tag(8,'WAVE');tag(12,'fmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);
  return bytes.buffer;
}
test('finds native WAV sample rates and tolerates non-WAV or truncated headers',()=>{
  assert.equal(wavSampleRate(wavHeader()),16000);
  assert.equal(wavSampleRate(wavHeader(44100)),44100);
  assert.equal(wavSampleRate(wavHeader(0)),undefined);
  assert.equal(wavSampleRate(new ArrayBuffer(2)),undefined);
  assert.equal(wavSampleRate(new ArrayBuffer(32)),undefined);
});
test('decodes long low-rate WAVs at their native rate without duplicating the encoded buffer',async()=>{
  const previous=globalThis.window;
  const buffer=wavHeader();let closed=false;
  globalThis.window={AudioContext:class{
    constructor(options){assert.deepEqual(options,{sampleRate:16000});}
    decodeAudioData(actual,resolve){assert.equal(actual,buffer);resolve({duration:4600,sampleRate:16000});}
    async close(){closed=true;}
  }};
  try{assert.deepEqual(await loadAudio({arrayBuffer:async()=>buffer}),{duration:4600,sampleRate:16000});assert.equal(closed,true);}
  finally{globalThis.window=previous;}
});
test('closes decoder resources when audio decoding fails',async()=>{
  const previous=globalThis.window;let closed=false;
  globalThis.window={AudioContext:class{decodeAudioData(_data,_resolve,reject){reject(new Error('Unsupported audio'));}async close(){closed=true;}}};
  try{await assert.rejects(loadAudio({arrayBuffer:async()=>new ArrayBuffer(1)}),/Unsupported audio/);assert.equal(closed,true);}
  finally{globalThis.window=previous;}
});
