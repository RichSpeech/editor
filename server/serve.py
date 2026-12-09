"""Serve Rich Speech Editor and fetch public files without browser CORS restrictions."""
import argparse
import base64
import http.client
import ipaddress
import json
from pathlib import Path
import socket
import ssl
import tempfile
import shutil
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, urljoin, parse_qs

WEB = Path(__file__).resolve().parents[1] / 'web'
MAX_BYTES = 512 * 1024 * 1024


def public_target(value):
    url = urlsplit(value)
    if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password:
        raise ValueError('Use a public HTTP or HTTPS file URL without credentials.')
    port = url.port or (443 if url.scheme == 'https' else 80)
    if port not in (80, 443):
        raise ValueError('File URLs must use port 80 or 443.')
    addresses = socket.getaddrinfo(url.hostname, port, type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
        raise ValueError('Only public internet file URLs are supported.')
    return url, port, addresses[0][4][0]


def open_remote(value):
    for _ in range(6):
        url, port, address = public_target(value)
        # Pin the connection to the address we validated, including every redirect.
        conn = http.client.HTTPConnection(url.hostname, port, timeout=45)
        sock = socket.create_connection((address, port), timeout=45)
        if url.scheme == 'https':
            try:
                sock = ssl.create_default_context().wrap_socket(sock, server_hostname=url.hostname)
            except Exception:
                sock.close()
                raise
        conn.sock = sock
        try:
            conn.request('GET', url.path + ('?' + url.query if url.query else '') or '/', headers={'User-Agent': 'RichSpeechEditor/1.0', 'Accept-Encoding': 'identity'})
            response = conn.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                location = response.getheader('Location')
                if not location:
                    raise ValueError('The file server returned an invalid redirect.')
                value = urljoin(value, location)
                conn.close()
                continue
            return conn, response
        except Exception:
            conn.close()
            raise
    raise ValueError('The file URL redirected too many times.')


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB), **kwargs)

    def do_GET(self):
        route = urlsplit(self.path)
        if route.path != '/api/import':
            return super().do_GET()
        # Don't expose the local fetcher to requests initiated by another website.
        if self.headers.get('Sec-Fetch-Site') == 'cross-site':
            return self.error_json(403, 'Cross-site import requests are not allowed.')
        if self.headers.get('X-Rich-Speech-Import') != '1':
            return self.error_json(400, 'Missing import request header.')
        conn = None
        started = False
        download = None
        streaming = False
        try:
            value = parse_qs(route.query).get('url', [''])[0]
            conn, response = open_remote(value)
            if response.status != 200:
                return self.error_json(502, f'The file server returned HTTP {response.status}. Check sharing permissions.')
            length = response.getheader('Content-Length')
            if length and int(length) > MAX_BYTES:
                raise ValueError('The file exceeds the 512 MB import limit.')
            if parse_qs(route.query).get('progress') == ['1']:
                self.send_response(200)
                self.send_header('Content-Type', 'application/x-ndjson')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.send_header('Connection', 'close')
                self.end_headers()
                started = streaming = True
                self.close_connection = True
                self.send_event({'type': 'metadata', 'total': int(length) if length else None,
                                 'contentType': response.getheader('Content-Type') or 'application/octet-stream',
                                 'disposition': response.getheader('Content-Disposition') or ''})
                total = 0
                while chunk := response.read1(64 * 1024):
                    total += len(chunk)
                    if total > MAX_BYTES:
                        raise ValueError('The file exceeds the 512 MB import limit.')
                    self.send_event({'type': 'chunk', 'data': base64.b64encode(chunk).decode('ascii')})
                if length and total != int(length):
                    raise ValueError('The download was interrupted. Please try again.')
                self.send_event({'type': 'done'})
                return
            download = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
            total = 0
            while chunk := response.read(64 * 1024):
                total += len(chunk)
                if total > MAX_BYTES:
                    raise ValueError('The file exceeds the 512 MB import limit.')
                download.write(chunk)
            if length and total != int(length):
                raise ValueError('The download was interrupted. Please try again.')
            download.seek(0)
            self.send_response(200)
            self.send_header('Content-Length', str(total))
            self.send_header('Content-Type', response.getheader('Content-Type') or 'application/octet-stream')
            for header in ('Content-Disposition',):
                value = response.getheader(header)
                if value:
                    self.send_header(header, value)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Connection', 'close')
            self.end_headers()
            started = True
            self.close_connection = True
            shutil.copyfileobj(download, self.wfile)
        except (ValueError, OSError, http.client.HTTPException) as error:
            if streaming:
                try:
                    self.send_event({'type': 'error', 'error': str(error)})
                except OSError:
                    pass
            elif not started:
                self.error_json(400, str(error))
            self.close_connection = True
        finally:
            if download:
                download.close()
            if conn:
                conn.close()

    def send_event(self, event):
        self.wfile.write((json.dumps(event) + '\n').encode())
        self.wfile.flush()

    def error_json(self, status, message):
        body = json.dumps({'error': message}).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=3000)
    parser.add_argument('--host', default='127.0.0.1')
    args = parser.parse_args()
    print(f'Rich Speech Editor: http://{args.host}:{args.port}', flush=True)
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()
