"""One filesystem inventory per overlapping batch of observatory readers."""
import os
import stat
from concurrent.futures import Future
from threading import Lock

from history import HTML, WEB_FILES, is_asset


def entries(folder):
    """Only descend into physical directories, never junctions or links."""
    try:
        with os.scandir(folder) as iterator:
            for entry in iterator:
                try:
                    if entry.is_symlink() or getattr(entry, 'is_junction', lambda: False)():
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        yield entry.name, None
                    elif entry.is_file(follow_symlinks=False):
                        info = entry.stat(follow_symlinks=False)
                        if not getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                            yield entry.name, info
                except OSError:
                    continue
    except OSError:
        return


class Inventory:
    def __init__(self, folders, previous):
        self.folders = folders
        self.runs = {}
        self.run_files = {}
        self.files = {}
        self.archive = {}
        self.lock = Lock()
        for folder in folders:
            self._scan(folder, folder, 0)
        self.archive = dict(sorted(self.archive.items()))
        # A runtime-only scan must not evict the catalogue's cached evaluations.
        # Check stamps lazily when each loader is actually requested.
        self.cache = {key: value for key, value in previous.copy().items() if key[0] in self.files}

    def _scan(self, study, folder, depth):
        children = []
        files = {}
        for name, info in entries(folder):
            if info is None:
                if depth == 0 or (depth == 1 and (name == 'results' or folder.name in ('runs','results'))) or (
                        depth == 2 and folder.name == 'results'):
                    children.append(folder/name)
            else:
                files[name] = info
        run = depth and 'run.json' in files and (depth == 1 or
              (depth == 2 and folder.parent.name in ('runs','results')) or
              (depth == 3 and folder.parent.name == 'results'))
        if run:
            self.runs.setdefault(study, []).append(folder)
            self.run_files[folder] = files
        published = (depth == 0 or (depth == 1 and folder.name.startswith('completion-'))
                     or (run and depth <= 2))
        html = published and any((folder/name).suffix.lower() in HTML for name in files)
        if run or not depth or published:
            for name, info in files.items():
                path = folder/name
                self.files[path] = info
                if published and (path.suffix.lower() in HTML | {'.md'} or is_asset(path)
                                  or (html and path.suffix.lower() in WEB_FILES)):
                    self.archive.setdefault(study.name, {})[path.relative_to(study).as_posix()] = path
        if html:
            for name, info in entries(folder):
                if info is None and (name in ('assets','images','figures','css','js') or name.endswith('_files')):
                    self._resources(study, folder/name)
        for child in children:
            self._scan(study, child, depth+1)

    def _resources(self, study, folder):
        for name, info in entries(folder):
            path = folder/name
            if info is None:
                self._resources(study, path)
            elif path.suffix.lower() in WEB_FILES | HTML | {'.csv'}:
                self.files[path] = info
                self.archive[study.name][path.relative_to(study).as_posix()] = path

    def read(self, path, loader, default=None, *args):
        info = self.files.get(path)
        if info is None:
            return default
        key = (path, loader)
        stamp = (info.st_mtime_ns, info.st_size, info.st_ctime_ns, info.st_ino, args)
        with self.lock:
            saved = self.cache.get(key)
            if saved and saved[0] == stamp:
                return saved[1]
            value = loader(path, *args)
            if value:
                self.cache[key] = stamp, value
            else:
                self.cache.pop(key, None)
            return value


class InventoryReader:
    def __init__(self):
        self.lock = Lock()
        self.pending = None
        self.cache = {}

    def scan(self, directories, *, fresh=False):
        with self.lock:
            pending = None if fresh else self.pending
            if pending is None:
                self.pending = job = Future()
                previous = self.cache
        if pending is not None:
            return pending.result()
        try:
            snapshot = Inventory(list(directories()), previous)
            with self.lock:
                if self.pending is job:
                    self.cache = snapshot.cache
            job.set_result(snapshot)
            return snapshot
        except BaseException as exc:
            job.set_exception(exc)
            raise
        finally:
            with self.lock:
                if self.pending is job:
                    self.pending = None
