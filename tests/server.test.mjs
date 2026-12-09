import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { createAppServer, isPublicAddress, publicTarget, openRemote } from '../server/serve.mjs';

const dns = async () => [{address:'8.8.8.8',family:4}];
function remote(body = ['he','llo'], headers = {'content-length':'5','content-type':'audio/wav'}, statusCode = 200) {
  return Object.assign(Readable.from(body.map((s) => Buffer.from(s))), {headers,statusCode});
}
async function withServer(options, run) {
  const server = createAppServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}
const headers = {'X-Rich-Speech-Import':'1'};

test('blocks non-public IPv4, IPv6, and mapped loopback addresses', () => {
  for (const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','172.16.1.1','192.168.1.1','100.64.0.1','0.0.0.0','224.0.0.1','::1','fc00::1','fe80::1','::ffff:127.0.0.1','2001:db8::1']) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
});
test('validates protocols, credentials, ports, and all DNS answers', async () => {
  for (const url of ['file:///etc/passwd','https://user:pass@example.com/a','http://example.com:3000/a']) await assert.rejects(publicTarget(url,dns));
  await assert.rejects(publicTarget('https://example.com', async () => [{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]), /public internet/);
  const result = await publicTarget('https://example.com/file',dns);
  assert.equal(result.address,'8.8.8.8');
  assert.equal(result.url.hostname,'example.com');
});
test('rechecks redirects before opening another connection', async () => {
  const visited = [];
  await assert.rejects(openRemote('https://example.com/file', undefined,
    async (hostname) => [{address:hostname === 'example.com' ? '8.8.8.8' : '127.0.0.1',family:4}],
    async (target) => { visited.push(target.url.href); return remote([], {location:'http://localhost/private'},302); }), /public internet/);
  assert.deepEqual(visited,['https://example.com/file']);
});
test('streams file bytes, metadata, and completion through a real HTTP endpoint', async () => {
  await withServer({remote:async () => remote()}, async (base) => {
    const response = await fetch(`${base}/api/import?url=https://example.com/file&progress=1`, {headers});
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/ndjson/);
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.equal(events[0].total,5);
    assert.equal(Buffer.concat(events.filter((e) => e.type==='chunk').map((e) => Buffer.from(e.data,'base64'))).toString(),'hello');
    assert.deepEqual(events.at(-1),{type:'done'});
  });
});
test('reports upstream denial, size limits, and truncated streams', async () => {
  for (const [options, status, error] of [
    [{remote:async () => remote([],{},403)},502,/HTTP 403/],
    [{remote:async () => remote(),maxBytes:2},400,/512 MB/],
    [{remote:async () => remote(['oversize'],{}),maxBytes:2},200,/512 MB/],
    [{remote:async () => remote(['h'])},200,/interrupted/],
  ]) await withServer(options, async (base) => {
    const response = await fetch(`${base}/api/import?url=https://example.com/file`,{headers});
    assert.equal(response.status,status);
    const text = await response.text();
    assert.match(text,error);
    if(status===200) assert.doesNotMatch(text,/"type":"done"/);
  });
});
test('rejects cross-site or unmarked requests and serves app modules as JavaScript', async () => {
  await withServer({remote:async () => { throw new Error('Must not fetch'); }}, async (base) => {
    assert.equal((await fetch(`${base}/api/import?url=x`)).status,400);
    assert.equal((await fetch(`${base}/api/import?url=x`,{headers:{...headers,'Sec-Fetch-Site':'cross-site'}})).status,403);
    const module = await fetch(`${base}/js/urlImport.js`);
    assert.match(module.headers.get('content-type'),/javascript/);
    assert.match(await module.text(),/fetchLinkedFile/);
    const html = await fetch(base);
    assert.match(await html.text(),/Rich Speech Editor/);
  });
});

test('follows Google Drive large-file confirmation to the actual audio download', async () => {
  const visited = [];
  const html = `<html><form id="download-form" action="https://drive.usercontent.google.com/download?export=download&amp;confirm=t" method="get">
    <input value="file123" name="id" type="hidden">
    <input type="hidden" name="uuid" value="download-token">
  </form></html>`;
  const result = await openRemote('https://drive.google.com/uc?export=download&id=file123', undefined, dns, async (target) => {
    visited.push(target.url);
    return visited.length === 1 ? remote([html], {'content-type':'text/html'}) : remote(['audio'], {'content-type':'audio/wav'});
  });
  assert.equal(visited.length,2);
  assert.equal(visited[1].hostname,'drive.usercontent.google.com');
  assert.equal(visited[1].searchParams.get('id'),'file123');
  assert.equal(visited[1].searchParams.get('confirm'),'t');
  assert.equal(visited[1].searchParams.get('uuid'),'download-token');
  assert.equal(result.headers['content-type'],'audio/wav');
  result.destroy();
});

test('does not follow arbitrary forms, login pages, or confirmation URLs for another file', async () => {
  for (const html of [
    '<form id="download-form" action="http://127.0.0.1/download"><input type="hidden" name="id" value="file123"></form>',
    '<form id="download-form" action="https://attacker.example/download"><input type="hidden" name="id" value="file123"></form>',
    '<form id="download-form" action="https://drive.usercontent.google.com/download"><input type="hidden" name="id" value="different"></form>',
    '<html><form id="login" action="https://accounts.google.com/login"></form></html>',
  ]) {
    let calls=0;
    await assert.rejects(openRemote('https://drive.google.com/uc?id=file123',undefined,dns, async () => {
      calls++; return remote([html], {'content-type':'text/html'});
    }), /Google Drive did not provide a download/);
    assert.equal(calls,1);
  }
});

test('bounds confirmation page reads and confirmation loops', async () => {
  await assert.rejects(openRemote('https://drive.google.com/uc?id=file123',undefined,dns,async()=>remote(['x'.repeat(256*1024+1)],{'content-type':'text/html'})),/oversized confirmation/);
  let calls=0;
  await assert.rejects(openRemote('https://drive.google.com/uc?id=file123',undefined,dns, async()=>{
    calls++;
    return remote([`<form id="download-form" action="https://drive.usercontent.google.com/download"><input type="hidden" name="id" value="file123"><input type="hidden" name="uuid" value="token${calls}"></form>`], {'content-type':'text/html'});
  }), /did not provide a download/);
  assert.equal(calls,3);
});
