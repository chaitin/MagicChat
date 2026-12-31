"""Exercise the real iOS authenticated file transport without a device or keychain."""
import http.server
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import time
import unittest

SOURCE = r'''
import Foundation
final class SessionVault {
    static var cleared = Set<String>()
    let key: String
    init(key: String) { self.key = key }
    func read() throws -> Data { Data() }
    func save(_ data: Data) throws {}
    func clear() { Self.cleared.insert(key) }
}
final class FileProgress: NSObject, URLSessionTaskDelegate {}
@main struct Check {
    static func main() async throws {
        let base = CommandLine.arguments[1]
        let root = URL(fileURLWithPath: CommandLine.arguments[2])
        let scenarios = [
            ("ok", ""),
            ("retry", ""),
            ("403", "forbidden"),
            ("404", "not_found"),
            ("500", "network"),
            ("302", "network"),
            ("401", "unauthorized"),
            ("mismatch", "account_mismatch"),
            ("large", "request_too_large"),
            ("declared", "request_too_large"),
            ("chunked", "request_too_large"),
            ("retry-large-error", ""),
            ("401-large", "unauthorized"),
            ("boundary", ""),
            ("multiple-buffers", ""),
        ]
        for (scenario, expected) in scenarios {
            let transport = try Transport(key: scenario, server: base + "/" + scenario, user: "alice", sessionJSON: #"{"token":"old","refresh_token":"refresh"}"#)
            let file = root.appendingPathComponent(scenario + ".download")
            do {
                let limit: Int64
                switch scenario {
                case "large": limit = 2
                case "boundary": limit = 10
                case "multiple-buffers": limit = 256 * 1024
                default: limit = 64 * 1024
                }
                try await transport.downloadApplicationFile(path: "/documents/document/download", destination: file, maxBytes: limit)
                precondition(expected.isEmpty, scenario + " unexpectedly succeeded")
                let content = try Data(contentsOf: file)
                let expectedContent = scenario == "multiple-buffers"
                    ? Data(repeating: 120, count: 2 * 65536 + 17) : Data("file-bytes".utf8)
                precondition(content == expectedContent)
            } catch let error as TransportError {
                precondition(error.code == expected, scenario + ": " + error.code)
                precondition(!FileManager.default.fileExists(atPath: file.path))
            }
            precondition(SessionVault.cleared.contains(scenario) == ["401", "401-large", "mismatch"].contains(scenario), scenario + " vault state")
            await transport.close()
        }
        // Two requests on one account must keep independent limits.
        let parallel = try Transport(key: "parallel", server: base + "/parallel", user: "alice", sessionJSON: #"{"token":"old"}"#)
        let allowed = root.appendingPathComponent("parallel-allowed.download")
        let denied = root.appendingPathComponent("parallel-denied.download")
        async let first: Void = parallel.downloadApplicationFile(path: "/documents/document/download", destination: allowed, maxBytes: 128 * 1024)
        do {
            try await parallel.downloadApplicationFile(path: "/documents/document/download", destination: denied, maxBytes: 16 * 1024)
            preconditionFailure("parallel oversized download succeeded")
        } catch let error as TransportError {
            precondition(error.code == "request_too_large")
            precondition(!FileManager.default.fileExists(atPath: denied.path))
        }
        try await first
        let allowedBytes = try Data(contentsOf: allowed).count
        precondition(allowedBytes == 64 * 1024)
        await parallel.close()
        print("download checks passed")
    }
}
'''


@unittest.skipUnless(sys.platform == "darwin", "Requires the macOS Swift SDK")
class DownloadTest(unittest.TestCase):
    def test_transport(self):
        attempts = {}
        transferred = {}
        finished = {}
        total_bytes = 8 * 1024 * 1024

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_GET(self):
                scenario = self.path.split('/')[1]
                path = self.path.split('/api/client')[1]
                status = 200
                if path == '/me':
                    user = 'bob' if scenario == 'mismatch' else 'alice'
                    body = ('{"data":{"user":{"id":"' + user + '"}}}').encode()
                else:
                    attempts[scenario] = attempts.get(scenario, 0) + 1
                    if scenario in ('retry', 'retry-large-error'):
                        status = 200 if self.headers.get('Authorization') == 'Bearer new' else 401
                    elif scenario == '401-large':
                        status = 401
                    elif scenario.isdigit():
                        status = int(scenario)
                    body = b'file-bytes' if status == 200 else b'{"success":false}'
                if path != '/me' and (scenario in ('declared', 'chunked', '401-large') or
                                           (scenario == 'retry-large-error' and status == 401)):
                    counter = (scenario, attempts[scenario])
                    transferred[counter] = 0
                    finished[counter] = threading.Event()
                    self.send_response(status)
                    chunked = scenario == 'chunked'
                    if chunked:
                        self.send_header('Transfer-Encoding', 'chunked')
                    else:
                        self.send_header('Content-Length', str(total_bytes))
                    self.end_headers()
                    block = b'x' * (16 * 1024)
                    try:
                        while transferred[counter] < total_bytes:
                            packet = (b'%x\r\n' % len(block) + block + b'\r\n') if chunked else block
                            self.wfile.write(packet)
                            self.wfile.flush()
                            transferred[counter] += len(block)
                            time.sleep(0.003)
                        if chunked:
                            self.wfile.write(b'0\r\n\r\n')
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    finally:
                        finished[counter].set()
                    return
                if scenario == 'parallel' and path != '/me':
                    body = b'x' * (64 * 1024)
                if scenario == 'multiple-buffers' and path != '/me':
                    body = b'x' * (2 * 65536 + 17)
                self.send_response(status)
                if status == 302:
                    self.send_header('Location', '/ok/api/client/documents/document/download')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                self.rfile.read(int(self.headers.get('Content-Length', 0)))
                body = b'{"data":{"token":"new","refresh_token":"refresh"}}'
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory(prefix='magicchat-download-') as directory:
                root = pathlib.Path(directory)
                source = root / 'Check.swift'
                source.write_text(SOURCE)
                transport = pathlib.Path(__file__).resolve().parents[2] / 'native/ios/Sources/MagicChatSDK/Transport.swift'
                subprocess.run(['swiftc', '-swift-version', '5', '-parse-as-library', str(transport), str(source), '-o', str(root / 'check')], check=True, capture_output=True, text=True)
                result = subprocess.run([str(root / 'check'), 'http://127.0.0.1:' + str(server.server_port), directory], check=True, capture_output=True, text=True, timeout=30, env={**os.environ, 'TMPDIR': directory + '/'})
                self.assertIn('download checks passed', result.stdout)
                self.assertEqual({path.name for path in root.glob('*.download')}, {
                    'ok.download', 'retry.download', 'retry-large-error.download',
                    'boundary.download', 'parallel-allowed.download', 'multiple-buffers.download',
                }, 'failed and oversized transfers must leave no temporary files')
                self.assertEqual(attempts['retry'], 2)
                self.assertEqual(attempts['401'], 2)
                self.assertNotIn('mismatch', attempts)
                self.assertEqual(attempts['ok'], 1, 'download delegates must reject redirects')
                self.assertEqual(attempts['retry-large-error'], 2)
                self.assertEqual(attempts['401-large'], 2)
                self.assertEqual(len(finished), 5)
                for counter, complete in finished.items():
                    self.assertTrue(complete.wait(5), counter)
                    self.assertLess(transferred[counter], total_bytes // 2, counter)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == '__main__':
    unittest.main()
