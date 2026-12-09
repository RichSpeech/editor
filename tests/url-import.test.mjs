import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchDirectFile, readLinkedDownload, resolveFileUrl, fetchLinkedFile } from '../web/js/urlImport.js';
import { configToText, splitOffConfig, textToConfig } from '../web/js/configText.js';

test('normalizes Drive sharing links and preserves resource keys', () => {
  for (const link of ['https://drive.google.com/file/d/abc_123/view?resourcekey=key', 'https://drive.google.com/open?id=abc_123&resourcekey=key', 'https://drive.google.com/uc?id=abc_123&resourcekey=key']) {
    assert.equal(resolveFileUrl(link).href, 'https://drive.google.com/uc?export=download&id=abc_123&resourcekey=key');
  }
  assert.equal(resolveFileUrl('https://example.org/audio.wav?token=x').href, 'https://example.org/audio.wav?token=x');
});
test('rejects unsafe schemes, embedded credentials, and Drive folders', () => {
  for (const link of ['javascript:alert(1)', 'file:///tmp/a', 'https://user:secret@example.org/a', 'https://drive.google.com/drive/folders/abc', 'not a url']) assert.throws(() => resolveFileUrl(link));
});
test('downloads a transcript with its original filename and no credentials', async () => {
  const file = await fetchLinkedFile('https://example.org/download', 'transcript', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(url, 'https://example.org/download');
    assert.equal(options.headers, undefined);
    assert.ok(options.signal);
    return new Response('1\n00:00:00,000 --> 00:00:01,000\nHello', { headers: { 'content-type': 'text/plain', 'content-disposition': "attachment; filename*=UTF-8''hello%20world.srt" } });
  });
  assert.equal(file.name, 'hello world.srt');
  assert.match(await file.text(), /Hello/);
});
test('downloads audio and supplies a name for Drive downloads', async () => {
  const file = await fetchLinkedFile('https://drive.google.com/file/d/abc/view', 'audio', async () => new Response(new Uint8Array([1,2,3]), { headers: { 'content-type': 'audio/wav' } }));
  assert.equal(file.name, 'linked-audio');
  assert.equal(file.type, 'audio/wav');
});
test('reports blocked, missing, empty, and HTML downloads', async () => {
  const cases = [
    [async () => { throw new TypeError('Failed to fetch'); }, /download service/],
    [async () => new Response('', {status: 403}), /HTTP 403/],
    [async () => new Response(''), /empty/],
    [async () => new Response('<html>sign in</html>', {headers: {'content-type': 'text/html'}}), /web page/],
    [async () => new Response('<!doctype html><html>confirm</html>'), /download page/],
    [async () => new Response('text', {headers: {'content-type': 'text/plain'}}), /audio file/],
    [async () => { throw new DOMException('aborted', 'AbortError'); }, /timed out/],
  ];
  for (const [fetcher, message] of cases) await assert.rejects(fetchLinkedFile('https://example.org/file', 'audio', fetcher), message);
});
test('writes the new brand and accepts both old and new RSML config markers', () => {
  const text = configToText({ versions: { rich_speech_editor: '1.0.9', rsml: '3.3.3' }, speakers: [], tagSets: {} }).join('\n');
  assert.match(text, /^# Rich Speech Editor config/);
  assert.match(text, /rich_speech_editor = 1.0.9/);
  for (const marker of ['# Rich Speech Editor config', '# BhashaCheck config']) {
    const result = splitOffConfig('transcript\n\n' + text.replace('# Rich Speech Editor config', marker));
    assert.equal(result.rest, 'transcript\n\n');
    assert.equal(result.configText, text.replace('# Rich Speech Editor config', marker));
    assert.deepEqual(textToConfig(result.configText).defaultCodeMixLanguage, null);
  }
});

function streamedResponse(events, splitAt = 17) {
  const encoded = new TextEncoder().encode(events.map((e) => JSON.stringify(e) + '\n').join(''));
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < encoded.length; i += splitAt) controller.enqueue(encoded.slice(i, i + splitAt));
    controller.close();
  } }), { headers: { 'content-type': 'application/x-ndjson' } });
}

test('reports actual byte progress and reconstructs binary chunks across stream boundaries', async () => {
  const updates = [];
  const response = streamedResponse([
    {type:'metadata', total:4, contentType:'audio/wav', disposition:'attachment; filename="sound.wav"'},
    {type:'chunk', data:btoa(String.fromCharCode(0,255))},
    {type:'chunk', data:btoa(String.fromCharCode(128,1))},
    {type:'done'},
  ]);
  const file = await fetchLinkedFile('https://example.org/file', 'audio', async () => response, (p) => updates.push(p));
  assert.equal(file.name, 'sound.wav');
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0,255,128,1]);
  assert.deepEqual(updates, [{loaded:0,total:4}, {loaded:2,total:4}, {loaded:4,total:4}]);
});
test('shows byte counts without inventing a percentage for unknown sizes', async () => {
  const updates = [];
  const {blob} = await readLinkedDownload(streamedResponse([
    {type:'metadata', total:null, contentType:'text/plain'},
    {type:'chunk', data:btoa('hello')}, {type:'done'},
  ]), (p) => updates.push(p));
  assert.equal(await blob.text(), 'hello');
  assert.deepEqual(updates.at(-1), {loaded:5,total:null});
});
test('rejects truncated streams and server errors after streaming starts', async () => {
  for (const events of [
    [{type:'metadata', total:null, contentType:'text/plain'}],
    [{type:'metadata', total:100, contentType:'text/plain'}, {type:'done'}],
    [{type:'error', error:'Download failed'}],
  ]) await assert.rejects(readLinkedDownload(streamedResponse(events), () => {}), /interrupted|Download failed/);
});


test('uses Node.js fallback when CORS blocks a direct browser download', async () => {
  const calls = [];
  const progress = [];
  const file = await fetchLinkedFile('https://example.org/transcript.srt', 'transcript', async (url, options) => {
    calls.push(url);
    assert.equal(options.credentials,'omit');
    if (url.startsWith('https:')) throw new TypeError('CORS blocked');
    assert.equal(options.headers['X-Rich-Speech-Import'],'1');
    return streamedResponse([
      {type:'metadata',total:5,contentType:'text/plain'},
      {type:'chunk',data:btoa('hello')},{type:'done'},
    ]);
  }, (p) => progress.push(p));
  assert.equal(await file.text(),'hello');
  assert.equal(calls.length,2);
  assert.match(calls[1],/^\/api\/import\?url=/);
  assert.deepEqual(progress.at(-1),{loaded:5,total:5});
});
test('direct browser download reports progress without calling a server', async () => {
  const updates = [];
  let calls = 0;
  const file = await fetchLinkedFile('https://example.org/transcript.srt','transcript',async (url) => {
    calls++;
    assert.ok(url.startsWith('https://example.org/'));
    return new Response('hello',{headers:{'content-type':'text/plain','content-length':'5'}});
  },(p)=>updates.push(p));
  assert.equal(calls,1);
  assert.equal(await file.text(),'hello');
  assert.deepEqual(updates.at(-1),{loaded:5,total:5});
});


test('abandons a stalled direct browser request so the Node.js fallback can run', async () => {
  const parent = new AbortController();
  let aborted = false;
  const result = await fetchDirectFile('https://example.org/audio', (_url, options) => new Promise((_resolve,reject) => {
    options.signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted','AbortError')); }, {once:true});
  }), parent.signal, 5);
  assert.equal(result,null);
  assert.equal(aborted,true);
  assert.equal(parent.signal.aborted,false);
});
test('preserves cancellation and real failures in direct browser requests', async () => {
  const parent = new AbortController();
  await assert.rejects(fetchDirectFile('https://example.org/audio', async () => { throw new Error('Unexpected failure'); }, parent.signal, 5), /Unexpected failure/);
  parent.abort();
  await assert.rejects(fetchDirectFile('https://example.org/audio', async (_url, options) => {
    assert.equal(options.signal.aborted,true);
    throw new DOMException('Aborted','AbortError');
  }, parent.signal, 5), /Aborted/);
});


test('Drive imports go straight to the deployed endpoint without a cross-origin browser attempt', async () => {
  const calls = [];
  await fetchLinkedFile('https://drive.google.com/file/d/abc/view', 'audio', async (url) => {
    calls.push(url);
    return streamedResponse([{type:'metadata',total:3,contentType:'audio/mpeg',disposition:'attachment; filename="音声.mp3"'},
      {type:'chunk',data:btoa('abc')},{type:'done'}]);
  });
  assert.equal(calls.length,1);
  assert.match(calls[0],/^\/api\/import/);
});
test('retries a dropped deployed download and reports the retry', async () => {
  let attempts = 0;
  const updates = [];
  const file = await fetchLinkedFile('https://drive.google.com/file/d/abc/view','audio',async () => {
    attempts++;
    if(attempts===1) return new Response(new ReadableStream({start(c){c.error(new TypeError('Network connection lost'));}}), {headers:{'content-type':'application/x-ndjson'}});
    return streamedResponse([{type:'metadata',total:3,contentType:'audio/mpeg'}, {type:'chunk',data:btoa('abc')}, {type:'done'}]);
  }, (p)=>updates.push(p));
  assert.equal(attempts,2);
  assert.equal(await file.text(),'abc');
  assert.ok(updates.some((p)=>p.retrying));
});
