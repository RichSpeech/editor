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
