#!/usr/bin/env python3
"""Operator-only readiness pin for a fixed, verified PostgreSQL replay store.

Uses libpq environment/PGSERVICE configuration. Never run from application startup.
The caller must coordinate isolation and the recovery wait across all replicas.
"""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import urlsplit

SQL = """SELECT CASE WHEN pg_is_in_recovery() THEN NULL ELSE
(pg_control_system()).system_identifier::text || '/' ||
COALESCE(inet_server_addr()::text,'local') || '/' ||
COALESCE(inet_server_port()::text,'local') || '/' ||
EXTRACT(EPOCH FROM pg_postmaster_start_time())::text || '/' ||
current_database() || '/' || current_schema() || '/' ||
to_regclass('service_delegation_proof_replays')::oid::text END"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--issuer', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--verified-deployment', action='store_true', required=True,
                        help='Confirm durable single-writer storage and all-replica recovery procedure have been verified')
    args = parser.parse_args()
    issuer = urlsplit(args.issuer)
    if issuer.scheme != 'https' or not issuer.hostname or issuer.path or issuer.query or issuer.fragment or issuer.username or issuer.password:
        parser.error('issuer must be an HTTPS origin')
    if args.output.exists() or Path(str(args.output) + '.fault').exists():
        parser.error('readiness/fault marker already exists; complete manual recovery before replacing it')
    try:
        authority = subprocess.check_output(['psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', SQL], text=True, timeout=10).strip()
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        parser.error('psql failed; verify the fixed libpq connection and replay table')
    if not authority or '\n' in authority:
        parser.error('PostgreSQL primary or replay table could not be verified')
    # The directory must be provisioned by the operator on durable shared storage.
    with tempfile.NamedTemporaryFile(mode='w', dir=args.output.parent, delete=False) as out:
        temp = Path(out.name)
        out.write(args.issuer + '\n' + authority + '\n')
        out.flush()
        os.fsync(out.fileno())
    try:
        os.link(temp, args.output)  # exclusive publication; never overwrite a pin
        directory = os.open(args.output.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        temp.unlink()
    print(f'Readiness pinned at {args.output}; application startup must never regenerate it.')


if __name__ == '__main__':
    main()
