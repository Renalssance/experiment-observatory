"""Pull the full-sample campaign's progress and epoch metrics over SSH."""
import math
import subprocess
import sys
import time
from pathlib import Path
from .recorder import atomic_json
from .store import strict_json


POLL_SECONDS = 12


class LiveExperiment:
    def __init__(self, directory, remote=None):
        self.remote = remote
        self.directory = Path(directory)
        self.cache = self.directory / 'results' / 'observatory-live.json'
        try:
            cached = strict_json(self.cache.read_text(encoding='utf-8'))
            self.validate(cached)
        except (OSError, ValueError):
            cached = {'status': {}, 'curves': {}, 'synced_at': None}
        self.snapshot = {**cached, 'connected': False, 'running': False}

    def read_remote(self):
        if not self.remote:
            return strict_json((self.directory/'live.json').read_text(encoding='utf-8'))
        import shlex
        host, path = self.remote
        result = subprocess.run(
            ['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5',
             '-o', 'StrictHostKeyChecking=yes', '--', host, 'cat -- ' + shlex.quote(path)],
            capture_output=True, encoding='utf-8', check=True, timeout=10,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        return strict_json(result.stdout)

    @staticmethod
    def validate(data):
        if (not isinstance(data, dict) or not isinstance(data.get('status'), dict)
                or not isinstance(data.get('curves'), dict) or type(data.get('running')) is not bool):
            raise ValueError('invalid snapshot')
        for points in data['curves'].values():
            if not isinstance(points, list):
                raise ValueError('invalid curve')
            for row in points:
                if (not isinstance(row, dict) or type(row.get('epoch')) is not int
                        or any(type(row.get(key)) not in (float, int) or not math.isfinite(row[key])
                               for key in ('train_loss', 'val_miou'))):
                    raise ValueError('invalid curve point')
        for key in ('time', 'batch', 'epoch'):
            value = data['status'].get(key)
            if value is not None and (type(value) not in (float, int) or not math.isfinite(value)):
                raise ValueError('invalid status timestamp or step')

    def refresh(self):
        try:
            data = self.read_remote()
            self.validate(data)
        except (OSError, TypeError, ValueError, subprocess.SubprocessError) as exc:
            reason = ('timeout' if isinstance(exc, subprocess.TimeoutExpired)
                      else 'invalid_snapshot' if isinstance(exc, (TypeError, ValueError)) else 'ssh_unavailable')
            self.snapshot = {**self.snapshot, 'connected': False, 'running': False,
                             'sync_error': reason, 'last_attempt_at': time.time()}
            return

        now = time.time()
        self.snapshot = {**data, 'connected': True, 'synced_at': now, 'last_attempt_at': now, 'sync_error': None}
        try:
            atomic_json(self.cache, self.snapshot)
        except OSError as exc:
            print(f'Cannot save live snapshot: {exc}', file=sys.stderr, flush=True)

    def poll(self, stop):
        while not stop.is_set():
            self.refresh()
            stop.wait(POLL_SECONDS)
