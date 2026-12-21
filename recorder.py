"""Optional training-side telemetry. Never imports torch or contacts a service."""
import json
import os
from pathlib import Path
import socket
import threading
import time
import uuid
import warnings


def atomic_json(path, value):
    path = Path(path)
    payload = json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2).encode('utf-8')
    try:
        if not path.is_symlink() and path.stat().st_size == len(payload) and path.read_bytes() == payload:
            return
    except (FileNotFoundError, PermissionError):
        # A reader may hold the destination briefly on Windows. Retry the replace below.
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        temp.write_bytes(payload)
        for retry in range(5):
            try:
                os.replace(temp, path)
                break
            except PermissionError:
                if retry == 4:
                    raise
                time.sleep(.02 * 2**retry)
    finally:
        temp.unlink(missing_ok=True)


class Recorder:
    def __init__(self, output, config, interval=10):
        self.output = Path(output)
        self.output.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.warned = False
        self.state = dict(session=uuid.uuid4().hex, pid=os.getpid(), host=socket.gethostname(),
                          status='RUNNING', phase='preparing', step=0, config=config,
                          started=time.time(), heartbeat=time.time())
        self.update()
        self.thread = threading.Thread(target=self._heartbeat, args=(interval,), daemon=True)
        self.thread.start()

    def _write(self, sample=False):
        try:
            self.state['heartbeat'] = time.time()
            atomic_json(self.output/'monitor.json', self.state)
            if sample:
                row = {k: v for k, v in self.state.items() if k != 'config'}
                with (self.output/'telemetry.jsonl').open('a', encoding='utf-8') as f:
                    f.write(json.dumps(row, allow_nan=False)+'\n')
        except (OSError, ValueError, TypeError) as exc:
            if not self.warned:
                warnings.warn(f'Monitoring unavailable; training continues: {exc}')
                self.warned = True

    def _heartbeat(self, interval):
        while not self.stop.wait(interval):
            with self.lock:
                self._write()

    def update(self, **values):
        with self.lock:
            self.state.update(values)
            self._write(sample=bool(values))

    def close(self, status, **values):
        self.stop.set()
        self.thread.join(timeout=2)
        self.update(status=status, finished=time.time(), **values)
