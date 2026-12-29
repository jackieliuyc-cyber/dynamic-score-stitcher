import base64
import json
import re
import sqlite3
import sys
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import feedback_media as media
from feedback import FeedbackHandler, FeedbackServer, prepare_database
from feedback_mail import deliver_next

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
MP4 = (Path(__file__).resolve().parents[1] / 'dist/demo.mp4').read_bytes()


def packet(files, message='测试附件', sizes=None):
    header = {'message': message, 'sizes': sizes if sizes is not None else list(map(len, files))}
    return (json.dumps(header, ensure_ascii=False) + '\n').encode() + b''.join(files)


class MediaTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db = Path(directory.name) / 'feedback.sqlite3'
        prepare_database(self.db, notify=True)
        self.server = FeedbackServer(('127.0.0.1', 0), FeedbackHandler)
        self.server.feedback_database = self.db
        self.server.feedback_mail_enabled = True
        thread = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, content, expected, content_type='application/octet-stream'):
        conn = HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        try:
            conn.request('POST', '/api/feedback', content, {'Content-Type': content_type})
            r = conn.getresponse()
            self.assertEqual(r.status, expected, r.read())
        finally:
            conn.close()

    def test_combined_upload_and_mail(self):
        self.request(packet([PNG, MP4, PNG], '测试\n换行'), 201)
        with sqlite3.connect(str(self.db)) as db:
            self.assertEqual(db.execute('SELECT message FROM feedback').fetchall(), [('测试\n换行',)])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM feedback_media').fetchone(), (3,))
        config = dict(host='smtp.example.com', port=465, security='ssl', username='test',
                      password='test', sender='test@example.com', recipient='owner@example.com')
        with patch('feedback_mail.smtplib.SMTP_SSL') as smtp:
            self.assertTrue(deliver_next(self.db, config))
            mail = smtp.return_value.send_message.call_args[0][0]
            parts = list(mail.iter_attachments())
            self.assertEqual([p.get_payload(decode=True) for p in parts], [PNG, MP4, PNG])
            self.assertEqual([p.get_content_type() for p in parts], ['image/png','video/mp4','image/png'])
            self.assertFalse(deliver_next(self.db, config))

    def test_invalid_input_and_partial_rollback(self):
        for body, status in [(packet([PNG,b'<html>']),415), (packet([PNG]*4),400),
                             (packet([b'']),400), (packet([PNG], ' '),400),
                             (packet([PNG], sizes=[len(PNG)+1]),400),
                             (packet([PNG], sizes=[True]),400), (b'not-json\n',400),
                             (packet([PNG], sizes=[media.MAX_BYTES+1]),413)]:
            self.request(body,status)
        with patch.object(media, 'QUOTA', 1):
            self.request(packet([PNG]),507)
        with patch('feedback.store_feedback', side_effect=sqlite3.OperationalError()):
            self.request(packet([PNG]),503)
        self.assertFalse(list(media.media_dir(self.db).iterdir()))
        with sqlite3.connect(str(self.db)) as db:
            for table in ('feedback', 'feedback_media', 'feedback_mail'):
                self.assertEqual(db.execute('SELECT COUNT(*) FROM '+table).fetchone(), (0,))
        self.request(b'{"message":"test"}',201,'application/json')

    def test_link_only_mail_range_and_expiration(self):
        with patch.object(media, 'MAIL_BYTES', len(PNG)):
            self.request(packet([PNG, MP4]),201)
        config = dict(host='smtp.example.com', port=465, security='ssl', username='test',
                      password='test', sender='test@example.com', recipient='owner@example.com')
        with patch('feedback_mail.smtplib.SMTP_SSL') as smtp:
            self.assertTrue(deliver_next(self.db, config))
            mail = smtp.return_value.send_message.call_args[0][0]
            self.assertFalse(list(mail.iter_attachments()))
            keys = re.findall(r'feedback-file[?]key=([a-zA-Z0-9_-]{43})', mail.get_content())
            self.assertEqual(len(set(keys)), 2)
        def get(key, status, headers=None):
            conn = HTTPConnection('127.0.0.1', self.server.server_port, timeout=4)
            try:
                conn.request('GET', '/api/feedback-file?key='+key, headers=headers or {})
                r = conn.getresponse()
                self.assertEqual(r.status,status)
                if status in (200,206):
                    self.assertIn('attachment',r.getheader('Content-Disposition'))
                    self.assertIn('no-store',r.getheader('Cache-Control'))
                return r.read()
            finally:
                conn.close()
        self.assertEqual(get(keys[0],200), PNG)
        self.assertEqual(get(keys[1],206,{'Range':'bytes=1-100'}),MP4[1:101])
        get(keys[1],416,{'Range':'bytes=99999999-'})
        get('0'*43,404)
        with patch.object(media.time,'time',return_value=4102444800):
            get(keys[0],404)
            media.expire(self.db)
        self.assertFalse(list(media.media_dir(self.db).iterdir()))
        with sqlite3.connect(str(self.db)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM feedback').fetchone(),(1,))

    def test_storage_limit_preserves_previous_feedback(self):
        with patch.object(media, 'QUOTA', len(PNG)):
            self.request(packet([PNG]),201)
            self.request(packet([PNG]),507)
        self.assertEqual([p.read_bytes() for p in media.media_dir(self.db).iterdir()], [PNG])


if __name__ == '__main__':
    unittest.main()
