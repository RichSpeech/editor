// Dependency-free JavaScript server for static assets and public URL imports.
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '../web');
export const MAX_BYTES = 512 * 1024 * 1024;
const blocked = new BlockList();
for (const [address, prefix] of [['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3]]) blocked.addSubnet(address, prefix, 'ipv4');
// Only globally routed IPv6 unicast; also exclude special-purpose ranges.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [['2001::',23], ['2001:db8::',32], ['2002::',16], ['3fff::',20]]) blocked.addSubnet(address, prefix, 'ipv6');

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export async function publicTarget(value, resolveHost = lookup) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use a public HTTP or HTTPS file URL without credentials.');
  if (url.port && !['80', '443'].includes(url.port)) throw new Error('File URLs must use port 80 or 443.');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await resolveHost(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw new Error('Only public internet file URLs are supported.');
  return { url, ...addresses[0] };
}

function requestRemote(target, signal) {
  return new Promise((resolveResponse, reject) => {
    const request = (target.url.protocol === 'https:' ? https : http).get(target.url, {
      signal,
      headers: { 'User-Agent': 'RichSpeechEditor/1.0', 'Accept-Encoding': 'identity' },
      // Pin DNS to the public address that was checked; TLS still uses the hostname.
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, [{ address: target.address, family: target.family }]);
        else callback(null, target.address, target.family);
      },
    }, resolveResponse);
    request.setTimeout(45000, () => request.destroy(new Error('The download timed out.')));
    request.on('error', reject);
  });
}

export async function openRemote(value, signal, resolveHost = lookup, request = requestRemote) {
  for (let redirects = 0; redirects < 6; redirects++) {
    const target = await publicTarget(value, resolveHost);
    const response = await request(target, signal);
    if ([301,302,303,307,308].includes(response.statusCode)) {
      const location = response.headers.location;
      response.destroy();
      if (!location) throw new Error('The file server returned an invalid redirect.');
      value = new URL(location, target.url).href;
      continue;
    }
    return response;
  }
  throw new Error('The file URL redirected too many times.');
}

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.json':'application/json', '.png':'image/png', '.ico':'image/x-icon', '.wav':'audio/wav', '.mp3':'audio/mpeg', '.srt':'text/plain; charset=utf-8', '.rsml':'text/plain; charset=utf-8' };
function errorJson(response, status, error) {
  response.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store' });
  response.end(JSON.stringify({ error }));
}
async function sendEvent(response, event, signal) {
  if (response.destroyed || signal.aborted) throw new Error('Download cancelled.');
  if (!response.write(JSON.stringify(event) + '\n')) await once(response, 'drain', { signal });
}

export function createAppServer({ remote = openRemote, maxBytes = MAX_BYTES } = {}) {
  return http.createServer(async (request, response) => {
    let upstream;
    const controller = new AbortController();
    // Allow long active downloads; requestRemote still enforces a 45s idle limit.
    const timer = setTimeout(() => controller.abort(), 600000);
    response.on('close', () => controller.abort());
    try {
      const url = new URL(request.url, 'http://localhost');
      if (!['GET', 'HEAD'].includes(request.method)) return errorJson(response, 405, 'Method not allowed.');
      if (url.pathname !== '/api/import') {
        const path = resolve(WEB, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
        if (!path.startsWith(WEB + sep)) return errorJson(response, 403, 'Forbidden.');
        let info;
        try { info = await stat(path); } catch { return errorJson(response, 404, 'File not found.'); }
        if (!info.isFile()) return errorJson(response, 404, 'File not found.');
        response.writeHead(200, { 'Content-Type':MIME[extname(path)] || 'application/octet-stream', 'Content-Length':info.size, 'Cache-Control':'no-cache', 'X-Content-Type-Options':'nosniff' });
        if (request.method === 'HEAD') return response.end();
        const file = createReadStream(path);
        file.on('error', () => response.destroy());
        response.on('close', () => file.destroy());
        file.pipe(response);
        return;
      }
      if (request.method !== 'GET') return errorJson(response, 405, 'Use GET for imports.');
      if (request.headers['sec-fetch-site'] === 'cross-site') return errorJson(response, 403, 'Cross-site import requests are not allowed.');
      if (request.headers['x-rich-speech-import'] !== '1') return errorJson(response, 400, 'Missing import request header.');
      upstream = await remote(url.searchParams.get('url') || '', controller.signal);
      if (upstream.statusCode !== 200) return errorJson(response, 502, `The file server returned HTTP ${upstream.statusCode}. Check sharing permissions.`);
      const rawLength = upstream.headers['content-length'];
      const total = rawLength == null ? null : Number(rawLength);
      if (total != null && (!Number.isSafeInteger(total) || total < 0)) throw new Error('The file server returned an invalid file size.');
      if (total > maxBytes) throw new Error('The file exceeds the 512 MB import limit.');
      response.writeHead(200, { 'Content-Type':'application/x-ndjson', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' });
      await sendEvent(response, { type:'metadata', total, contentType:upstream.headers['content-type'] || 'application/octet-stream', disposition:upstream.headers['content-disposition'] || '' }, controller.signal);
      let loaded = 0;
      for await (const chunk of upstream) {
        loaded += chunk.length;
        if (loaded > maxBytes) throw new Error('The file exceeds the 512 MB import limit.');
        await sendEvent(response, { type:'chunk', data:Buffer.from(chunk).toString('base64') }, controller.signal);
      }
      if (total != null && loaded !== total) throw new Error('The download was interrupted. Please try again.');
      await sendEvent(response, { type:'done' }, controller.signal);
      response.end();
    } catch (error) {
      const message = controller.signal.aborted ? 'The download timed out or was cancelled.' : error.message;
      if (!response.headersSent) errorJson(response, 400, message);
      else if (!response.destroyed) response.end(JSON.stringify({ type:'error', error:message }) + '\n');
    } finally {
      clearTimeout(timer);
      upstream?.destroy();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
  const host = option('--host', process.env.HOST || '127.0.0.1');
  const port = Number(option('--port', process.env.PORT || 3000));
  const server = createAppServer();
  server.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, host, () => console.log(`Rich Speech Editor: http://${host}:${server.address().port}`));
}
