"""Run the local experiment observatory on loopback port 8790."""
import argparse
import errno
import os
import signal
import socket
import subprocess
import sys
from contextlib import ExitStack
from tempfile import TemporaryDirectory
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import mimetypes
from pathlib import Path
import re
from string import Template
from threading import Event, Thread
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

from store import Store
from charts import attach_charts
from history import archive_content, is_asset, publication_updates, url as archive_url
from live import LiveExperiment
from runtime import RuntimeRecords
from experiments import Experiments, RevisionConflict


MONITOR_DIR = Path(__file__).parent
LOG = logging.getLogger(__name__)


class ObservatoryServer(ThreadingHTTPServer):
    allow_reuse_address = os.name != 'nt'

    def server_bind(self):
        if os.name == 'nt':
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def demo_directory(resources):
    if os.name != 'nt':
        return Path(resources.enter_context(TemporaryDirectory(prefix='experiment-demo-')))
    # Windows TerminateProcess skips Python cleanup. Let a separate owner clean
    # its own temporary directory when the server's end of the pipe closes.
    owner = resources.enter_context(subprocess.Popen(
        [sys.executable, '-X', 'utf8', str(MONITOR_DIR/'demo.py'), '--own-directory'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding='utf-8',
        creationflags=subprocess.CREATE_NO_WINDOW))
    name = owner.stdout.readline().strip()
    if not name:
        raise OSError('无法创建演示目录')
    return Path(name)


STATIC_FILES = {
    '/preview.css': 'preview/preview.css',
    '/campaign.js': 'preview/campaign.js',
    '/preview.js': 'preview/preview.js',
    '/style.css': 'static/style.css',
    '/app.js': 'static/app.js',
}
PAGE_ROUTE = re.compile(r'/(?:lineage|recent|roadmap|runs(?:/[^/]+)?|history(?:/[^/]+)?'
                        r'|experiments/[^/]+(?:/(?:summary|results|records|ancestry|runs|progress|curves))?|questions/[^/]+)?/?')


def workspace(demo=False):
    shell = Template((MONITOR_DIR/'preview'/'index.html').read_text(encoding='utf-8'))
    return shell.substitute(source_label="模拟数据" if demo else "本机观测台", runtime_template=(MONITOR_DIR/'static'/'index.html').read_text(encoding='utf-8'))


def make_handler(store, studies_root=None, *, live=None, demo=False):
    history_roots = (studies_root,) if studies_root else ()
    experiments = Experiments(history_roots, live)
    runtime = RuntimeRecords(store, live, experiments)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            request = urlsplit(self.path)
            route = unquote(request.path)
            try:
                if route == '/favicon.ico':
                    self.respond_headers('image/x-icon', 0, 204)
                    return
                if route in ('/api/history', '/history/file'):
                    snapshot = experiments.scan()
                    studies = snapshot.archive
                    query = parse_qs(request.query)
                    study = query.get('study', [''])[0]
                    doc = query.get('doc', [''])[0]
                    if route.endswith('/file'):
                        path = studies.get(study, {}).get(doc)
                        if not path or not is_asset(path):
                            raise ValueError('Unknown attachment')
                        return self.file(path)
                    index = experiments.index(snapshot, aggregate=False)
                    main = archive_content(studies, study, doc, live_study=live.directory.name if live else None,
                                           runtime_links=runtime.archive_links(snapshot, index), snapshot=snapshot)
                    return self.json({'html': main,
                                      'dates': {k: v['date'] for k, v in index['studies'].items()},
                                      'names': {k: {'name': v['name']} for k, v in index['studies'].items()}})
                if route == '/legacy':
                    query = parse_qs(request.query)
                    run = query.get('run', [''])[0]
                    study = query.get('study', [''])[0]
                    if run:
                        return self.redirect('/runs/' + quote(run, safe=''))
                    return self.redirect('/runs' + ('?' + urlencode({'study': study}) if study else ''))
                if route == '/history':
                    query = parse_qs(request.query)
                    study = query.get('study', [''])[0]
                    if study:
                        return self.redirect(archive_url(study, query.get('doc', [''])[0]))
                if PAGE_ROUTE.fullmatch(route):
                    return self.html(workspace(demo))
                if route == '/api/health':
                    index = 'ok'
                    try:
                        with runtime.lock:
                            runtime._deleted()
                    except (OSError, ValueError):
                        index = 'degraded'
                    return self.json({'ok': True, 'demo': demo, 'read_only': False, 'experiment_data_read_only': True,
                                      'runtime_index': index, 'experiment_metadata_editable': True,
                                      'remote': {key: live.snapshot.get(key) for key in ('connected', 'synced_at', 'sync_error')} if live else None})
                if route == '/api/experiments':
                    return self.json(experiments.index())
                if route.startswith('/api/experiments/'):
                    return self.json(experiments.detail(route[len('/api/experiments/'):], store=store))
                if route == '/api/runtime':
                    return self.json(runtime.list())
                if route == '/api/study-updates':
                    snapshot = experiments.scan()
                    return self.json(publication_updates(snapshot.archive, snapshot))
                if live and route == f'/api/live/{live.directory.name}':
                    return self.json(live.snapshot)
                if route == '/api/runs':
                    return self.json(runtime.runs())
                if route.startswith('/api/runs/'):
                    run_id = route[len('/api/runs/'):]
                    registered = None

                    def resolve_source(source_id):
                        entries = registered if registered is not None else experiments.run_entries()
                        if source_id not in entries:
                            return store.source_detail(source_id)
                        source, folder = entries[source_id]
                        prior = experiments.native_store(folder).detail(folder.name, include_source=False)
                        return {**prior, 'id': source['id']}

                    try:
                        detail = store.detail(run_id, resolve_source=resolve_source)
                    except ValueError:
                        snapshot = experiments.scan()
                        registered = experiments.run_entries(snapshot=snapshot)
                        run, directory = registered[run_id]
                        study = next(folder for folder in snapshot.folders if folder in directory.parents)
                        if run['native_series']:
                            detail = experiments.native_run(run, directory, resolve_source=resolve_source)
                        else:
                            detail = next(item for item in experiments.detail(run['study_id'], snapshot=snapshot)['runs'] if item['id'] == run_id)
                    else:
                        directory = store.run_path(run_id)
                        run = store.read(directory, 'run.json', [])
                        study = None
                    attach_charts(detail, directory, study, run)
                    return self.json(detail)
                if route.startswith('/api/artifacts/'):
                    parts = route[len('/api/artifacts/'):].split('/')
                    if len(parts) != 2:
                        raise ValueError('Invalid image path')
                    try:
                        path = store.artifact(*parts)
                    except ValueError:
                        _, directory = experiments.run_entries()[parts[0]]
                        path = experiments.native_store(directory).artifact(directory.name, parts[1])
                    return self.file(path)
                if route in STATIC_FILES:
                    return self.file(MONITOR_DIR/STATIC_FILES[route])
                return self.error(404, 'not_found', '没有找到对应记录')
            except KeyError:
                return self.error(404, 'not_found', '没有找到对应记录')
            except ValueError:
                if route.startswith('/api/artifacts/') or route in ('/api/history', '/history/file'):
                    return self.error(404, 'not_found', '没有找到对应档案或附件')
                LOG.exception('观测台读到非法数据')
                return self.error(500, 'invalid_data', '观测台数据格式无效')
            except ConnectionError:
                return
            except (OSError, TypeError):
                LOG.exception('观测台读取失败')
                return self.error(503, 'unavailable', '暂时无法读取数据')

        def do_PUT(self):
            parts = unquote(urlsplit(self.path).path).split('/')
            visibility = len(parts) == 5 and parts[1:3] == ['api', 'runtime'] and parts[4] == 'visibility'
            edit = len(parts) == 4 and parts[1:3] == ['api', 'experiments']
            if not visibility and not edit:
                return self.error(404, 'not_found', '没有找到对应记录')
            port = self.server.server_port
            host = self.headers.get('Host')
            if host not in (f'127.0.0.1:{port}', f'localhost:{port}') or self.headers.get('Origin') != f'http://{host}':
                return self.error(403, 'forbidden', '此操作需要从本机观测台发起')
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= (128 if visibility else 65536) or self.headers.get_content_type() != 'application/json':
                    raise ValueError
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict) or (visibility and type(data.get('visible')) is not bool):
                    raise ValueError
            except ValueError:
                return self.error(400, 'invalid_request', '请求格式有误')
            try:
                if edit:
                    return self.json(experiments.edit(parts[3], data))
                runtime.set_visible(parts[3], data['visible'])
            except KeyError:
                return self.error(404, 'not_found', '没有找到可编辑或操作的记录')
            except RevisionConflict as exc:
                return self.error(409, 'revision_conflict', str(exc))
            except ValueError as exc:
                if visibility:
                    return self.error(503, 'invalid_runtime_index', '隐藏记录索引无法读取')
                return self.error(400, 'invalid_edit', str(exc))
            except OSError:
                return self.error(503, 'save_failed', '暂时无法保存')
            return self.json({'ok': True})

        def error(self, status, code, message):
            if urlsplit(self.path).path.startswith('/api/'):
                return self.json({'error': {'code': code, 'message': message}}, status=status)
            title = f'{status} · {message}'
            return self.html(f'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>{escape(title)}</title>'
                             f'<h1>{escape(title)}</h1><a href="/">返回实验观测台</a></html>', status=status)

        def redirect(self, location):
            self.send_response(302)
            self.send_header('Location', location)
            self.send_header('Content-Length', '0')
            self.end_headers()

        def respond_headers(self, content_type, length, status=200, *, download=None):
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(length))
            if download:
                self.send_header('Content-Disposition', "attachment; filename*=UTF-8''" + quote(download, safe=''))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'")
            self.end_headers()

        def json(self, value, status=200):
            body = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
            self.respond_headers('application/json; charset=utf-8', len(body), status)
            self.wfile.write(body)

        def html(self, value, status=200):
            body = value.encode()
            self.respond_headers('text/html; charset=utf-8', len(body), status)
            self.wfile.write(body)

        def file(self, path):
            body = path.read_bytes()
            content_type = mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
            download = None
            if path.suffix == '.js':
                content_type = 'text/javascript'
            elif path.suffix.lower() == '.csv':
                content_type = 'text/csv; charset=utf-8'
                download = path.name
            self.respond_headers(content_type, len(body), download=download)
            self.wfile.write(body)

        def log_message(self, *args):
            pass
    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--root')
    source.add_argument('--demo', action='store_true', help='Preview with synthetic records')
    parser.add_argument('--port', type=int, default=8790)
    parser.add_argument('--studies', type=Path, help='Directory containing experiment manifests and reports')
    parser.add_argument('--live-study', help='Study directory containing live.json')
    parser.add_argument('--live-ssh', nargs=2, metavar=('SSH_ALIAS','SNAPSHOT_PATH'))
    args = parser.parse_args()
    with ExitStack() as resources:
        if args.demo:
            if args.studies:
                parser.error('--demo supplies its own study directory')
            from demo import populate
            folder = demo_directory(resources)
            args.root, args.studies = populate(folder)
        store = Store(args.root)
        if not store.root.is_dir():
            parser.error('Results root must exist')
        if args.studies and not args.studies.is_dir():
            parser.error('Studies directory must exist')
        live = None
        key = 'classification' if args.demo else args.live_study
        if args.live_ssh and (args.demo or not key):
            parser.error('--live-ssh requires a real --live-study')
        if key:
            if not args.studies or not re.fullmatch(r'[A-Za-z0-9_-]+', key) or not (args.studies/key/'experiment.json').is_file():
                parser.error('--live-study must identify a registered experiment')
            live = LiveExperiment(args.studies/key, args.live_ssh)
            stop = Event()
            resources.callback(stop.set)
            live.refresh()
            Thread(target=live.poll, args=(stop,), daemon=True).start()
        try:
            server = ObservatoryServer(('127.0.0.1', args.port), make_handler(store, args.studies, live=live, demo=args.demo))
        except OSError as exc:
            if exc.errno in (errno.EADDRINUSE, errno.EACCES) or getattr(exc, 'winerror', None) in (10048, 10013):
                parser.error(f'端口 {args.port} 已被占用或禁止监听，请用 --port 指定其他端口。')
            raise
        print(f'Monitor: http://127.0.0.1:{server.server_port}', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()



if __name__ == '__main__':
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    main()
