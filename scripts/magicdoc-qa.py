#!/usr/bin/env python3
"""Probe an independently deployed MagicDoc without starting local services."""
import argparse
import json
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://10.10.4.141:18084')
    args = parser.parse_args()
    base = args.url.rstrip('/')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    results = []
    for path in ['/healthcheck', '/studio/', '/studio/api/markdown/', '/studio/api/documents/', '/web-apps/apps/api/documents/api.js']:
        with opener.open(base + path, timeout=15) as response:
            data = response.read()
            if path == '/healthcheck' and data.strip() != b'true':
                raise RuntimeError('MagicDoc editor healthcheck failed')
            if path.endswith('/markdown/') or path.endswith('/documents/'):
                if not isinstance(json.loads(data), list):
                    raise RuntimeError('Unexpected workspace response: ' + path)
            results.append({'path': path, 'status': response.status})
    print(json.dumps({'service': base, 'checks': results, 'identity': 'remote workspace has no account authentication yet'}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
