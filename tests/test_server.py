import importlib.util
import socket
import io
import json
import base64
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('serve', 'server/serve.py')
serve = importlib.util.module_from_spec(spec)
spec.loader.exec_module(serve)


class ImportServerTests(unittest.TestCase):
    def test_rejects_unsafe_urls(self):
        for url in ['file:///etc/passwd', 'https://user:pass@example.com/a', 'http://example.com:3000/a']:
            with self.subTest(url=url), self.assertRaises(ValueError):
                serve.public_target(url)

    def test_rejects_private_and_mixed_dns(self):
        for addresses in [['127.0.0.1'], ['10.0.0.1'], ['169.254.169.254'], ['::1'], ['::ffff:127.0.0.1'], ['8.8.8.8', '192.168.1.1']]:
            result = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (ip, 443)) for ip in addresses]
            with self.subTest(addresses=addresses), patch.object(socket, 'getaddrinfo', return_value=result), self.assertRaises(ValueError):
                serve.public_target('https://example.com/file')

    def test_public_destination_is_pinned(self):
        with patch.object(socket, 'getaddrinfo', return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 443))]):
            url, port, address = serve.public_target('https://example.com/file')
            self.assertEqual((url.hostname, port, address), ('example.com', 443, '8.8.8.8'))

    def test_redirect_is_revalidated(self):
        from unittest.mock import MagicMock
        conn = MagicMock()
        response = conn.getresponse.return_value
        response.status = 302
        response.getheader.return_value = 'http://127.0.0.1/secret'
        with patch.object(serve, 'public_target', side_effect=[(serve.urlsplit('http://example.com/a'), 80, '8.8.8.8'), ValueError('private address')]) as check, patch.object(serve.http.client, 'HTTPConnection', return_value=conn), patch.object(socket, 'create_connection'):
            with self.assertRaisesRegex(ValueError, 'private address'):
                serve.open_remote('http://example.com/a')
            self.assertEqual(check.call_args.args[0], 'http://127.0.0.1/secret')
            conn.close.assert_called()

    def test_streams_remote_bytes_and_completion(self):
        from unittest.mock import MagicMock
        handler = serve.Handler.__new__(serve.Handler)
        handler.path = '/api/import?url=https%3A%2F%2Fexample.com%2Fa&progress=1'
        handler.headers = {'X-Rich-Speech-Import': '1'}
        handler.wfile = io.BytesIO()
        handler.send_response = MagicMock()
        handler.send_header = MagicMock()
        handler.end_headers = MagicMock()
        remote = MagicMock()
        remote.status = 200
        remote.getheader.side_effect = lambda name: {'Content-Length':'5', 'Content-Type':'audio/wav'}.get(name)
        remote.read1.side_effect = [b'he', b'llo', b'']
        conn = MagicMock()
        with patch.object(serve, 'open_remote', return_value=(conn, remote)):
            handler.do_GET()
        events = [json.loads(line) for line in handler.wfile.getvalue().splitlines()]
        self.assertEqual(events[0]['total'], 5)
        self.assertEqual(b''.join(base64.b64decode(e['data']) for e in events if e['type'] == 'chunk'), b'hello')
        self.assertEqual(events[-1], {'type':'done'})
        conn.close.assert_called_once()

    def test_stream_reports_size_limit_error_without_completion(self):
        from unittest.mock import MagicMock
        handler = serve.Handler.__new__(serve.Handler)
        handler.path = '/api/import?url=https%3A%2F%2Fexample.com%2Fa&progress=1'
        handler.headers = {'X-Rich-Speech-Import': '1'}
        handler.wfile = io.BytesIO()
        handler.send_response = handler.send_header = handler.end_headers = MagicMock()
        remote = MagicMock()
        remote.status = 200
        remote.getheader.return_value = None
        remote.read1.side_effect = [b'oversized', b'']
        with patch.object(serve, 'open_remote', return_value=(MagicMock(), remote)), patch.object(serve, 'MAX_BYTES', 2):
            handler.do_GET()
        events = [json.loads(line) for line in handler.wfile.getvalue().splitlines()]
        self.assertEqual(events[-1]['type'], 'error')
        self.assertNotIn({'type':'done'}, events)


if __name__ == '__main__':
    unittest.main()
