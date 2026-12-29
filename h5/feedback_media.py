"""Private media storage for feedback. No client-supplied names or paths."""
import json
import logging
import os
import re
import sqlite3
import time
from contextlib import closing
import secrets
import shutil
import tempfile
import threading
from pathlib import Path

MB = 1024 * 1024
MAX_BYTES = 200 * MB
MAIL_BYTES = 15 * MB
LIFETIME = 7 * 86400
QUOTA = 4096 * MB
RESERVE = 2048 * MB
MAX_HEADER = 12 * 1024
UPLOADS = threading.BoundedSemaphore(2)


class UploadError(Exception):
    def __init__(self, status, reason):
        self.status = status
        self.reason = reason
        super().__init__(reason)


def prepare(connection):
    connection.execute(
        'CREATE TABLE IF NOT EXISTS feedback_media ('
        'feedback_id INTEGER NOT NULL REFERENCES feedback(id), '
        'position INTEGER NOT NULL, name TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, '
        'size INTEGER NOT NULL, token TEXT UNIQUE, expires INTEGER NOT NULL, '
        'PRIMARY KEY(feedback_id,position))'
    )


def media_dir(database):
    return Path(database).parent / 'feedback-media'


def check_quota(connection, size):
    used = connection.execute('SELECT coalesce(sum(size),0) FROM feedback_media').fetchone()[0]
    if used + size > QUOTA:
        raise UploadError(507, 'storage_full')


def identify(stream, size):
    # Inspect container signatures without decoding untrusted media on the server.
    stream.seek(0)
    head = stream.read(64)
    stream.seek(max(0, size - 32))
    tail = stream.read(32)
    if head.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR') and tail.endswith(b'IEND\xaeB`\x82'):
        return 'image/png', 'png'
    if head.startswith(b'\xff\xd8\xff') and size > 32 and b'\xff\xd9' in tail:
        return 'image/jpeg', 'jpg'
    if head.startswith((b'GIF87a', b'GIF89a')) and size > 20 and tail.endswith(b';'):
        return 'image/gif', 'gif'
    if head[:4] == b'RIFF' and head[8:16] in (b'WEBPVP8 ', b'WEBPVP8L', b'WEBPVP8X') and size > 24:
        return 'image/webp', 'webp'
    if head.startswith(b'\x1aE\xdf\xa3') and b'webm' in head and size > 64:
        return 'video/webm', 'webm'
    if head[4:8] == b'ftyp' and size > 32:
        brand = head[8:12]
        if brand in (b'heic', b'heix', b'hevc', b'hevx', b'mif1', b'msf1') and b'avif' not in head:
            return ('image/heif', 'heif') if brand in (b'mif1', b'msf1') else ('image/heic', 'heic')
        # MOV and MP4 can have the movie metadata at either end.
        offset = 0
        video = data = False
        for _ in range(4096):
            if size - offset < 8:
                break
            stream.seek(offset)
            box = stream.read(16)
            length = int.from_bytes(box[:4], 'big') or size - offset
            header = 8
            if length == 1:
                header = 16
                length = int.from_bytes(box[8:16], 'big')
            if length < header or offset + length > size:
                break
            if box[4:8] == b'mdat' and length > header:
                data = True
            if box[4:8] == b'moov':
                stream.seek(offset + header)
                video = b'vide' in stream.read(min(length - header, 4 * MB))
            if video and data:
                return ('video/quicktime', 'mov') if brand == b'qt  ' else ('video/mp4', 'mp4')
            offset += length
    raise UploadError(415, 'unsupported_media')


def read_upload(stream, length, database, cleanup):
    if length > MAX_BYTES + MAX_HEADER:
        raise UploadError(413, 'too_large')
    header = stream.readline(min(length, MAX_HEADER))
    if not header.endswith(b'\n'):
        raise UploadError(400, 'invalid_header')
    info = json.loads(header.decode('utf-8'))
    sizes = info.get('sizes') if isinstance(info, dict) else None
    if not isinstance(sizes, list) or not 1 <= len(sizes) <= 3 or any(
            type(n) is not int or n <= 0 for n in sizes):
        raise UploadError(400, 'invalid_files')
    if sum(sizes) > MAX_BYTES:
        raise UploadError(413, 'too_large')
    if sum(sizes) + len(header) != length:
        raise UploadError(400, 'invalid_length')
    folder = media_dir(database)
    folder.mkdir(mode=0o700, exist_ok=True)
    if shutil.disk_usage(str(folder)).free < RESERVE + sum(sizes):
        raise UploadError(507, 'storage_full')
    with closing(sqlite3.connect(str(database))) as db:
        check_quota(db, sum(sizes))
    items = []
    for size in sizes:
        with tempfile.NamedTemporaryFile(dir=str(folder)) as tmp:
            left = size
            while left:
                chunk = stream.read(min(left, 128 * 1024))
                if not chunk:
                    raise UploadError(400, 'incomplete')
                tmp.write(chunk)
                left -= len(chunk)
            tmp.flush()
            mime, ext = identify(tmp, size)
            os.fsync(tmp.fileno())
            name = secrets.token_hex(20) + '.' + ext
            target = folder / name
            os.link(tmp.name, str(target))
            cleanup.callback(os.unlink, str(target))
            items.append((name, mime, size))
    return info.get('message'), items


def register(connection, feedback_id, items):
    # Serialize quota checks with the parent INSERT in the same transaction.
    size = sum(item[2] for item in items)
    check_quota(connection, size)
    expires = int(time.time()) + LIFETIME
    for position, (name, mime, length) in enumerate(items, 1):
        token = secrets.token_urlsafe(32) if size > MAIL_BYTES else None
        connection.execute(
            'INSERT INTO feedback_media(feedback_id,position,name,mime,size,token,expires) '
            'VALUES (?,?,?,?,?,?,?)', (feedback_id, position, name, mime, length, token, expires))


def expire(database):
    with closing(sqlite3.connect(str(database))) as db:
        for name, in db.execute('SELECT name FROM feedback_media WHERE expires<=?', (int(time.time()),)).fetchall():
            if not re.fullmatch(r'[a-f0-9]{40}\.[a-z0-9]{3,4}', name):
                continue
            try:
                (media_dir(database) / name).unlink()
            except FileNotFoundError:
                pass
            with db:
                db.execute('DELETE FROM feedback_media WHERE name=?', (name,))


def cleanup_worker(database, stop):
    while not stop.is_set():
        try:
            expire(database)
        except (OSError, sqlite3.Error) as exc:
            logging.warning('Feedback media cleanup deferred (%s)', type(exc).__name__)
        stop.wait(3600)


def download(handler):
    # The bearer token is never returned in the submission response or logged.
    match = re.fullmatch(r'/api/feedback-file\?key=([A-Za-z0-9_-]{43})', handler.path)
    database = getattr(handler.server, 'feedback_database', None)
    if not match or not database:
        return handler.send_error(404)
    with closing(sqlite3.connect(Path(database).resolve().as_uri() + '?mode=ro', uri=True)) as db:
        row = db.execute(
            'SELECT feedback_id,position,name,size FROM feedback_media WHERE token=? AND expires>?',
            (match[1], int(time.time()))).fetchone()
    if not row:
        return handler.send_error(404)
    feedback_id, position, name, size = row
    try:
        stream = (media_dir(database) / name).open('rb')
    except FileNotFoundError:
        return handler.send_error(404)
    with stream:
        start, end = 0, size - 1
        requested = handler.headers.get('Range')
        if requested:
            part = re.fullmatch(r'bytes=(\d{0,12})-(\d{0,12})', requested)
            if part and any(part.groups()):
                left, right = part.groups()
                start = int(left) if left else max(0, size - int(right))
                end = min(end, int(right)) if left and right else end
            else:
                start = size
            if start > end:
                handler.send_response(416)
                handler.send_header('Content-Range', 'bytes */{}'.format(size))
                handler.end_headers()
                return
        handler.send_response(206 if requested else 200)
        if requested:
            handler.send_header('Content-Range', 'bytes {}-{}/{}'.format(start, end, size))
        handler.send_header('Accept-Ranges', 'bytes')
        handler.send_header('Cache-Control', 'private, no-store')
        handler.send_header('Referrer-Policy', 'no-referrer')
        handler.send_header('X-Content-Type-Options', 'nosniff')
        handler.send_header('Content-Type', 'application/octet-stream')
        handler.send_header('Content-Disposition', 'attachment; filename="feedback-{}-{}{}"'.format(
            feedback_id, position, Path(name).suffix))
        remaining = end - start + 1
        handler.send_header('Content-Length', str(remaining))
        handler.end_headers()
        if handler.command == 'HEAD':
            return
        stream.seek(start)
        handler.connection.settimeout(60)
        try:
            while remaining:
                chunk = stream.read(min(remaining, 128 * 1024))
                if not chunk:
                    return
                handler.wfile.write(chunk)
                remaining -= len(chunk)
        except OSError:
            pass
