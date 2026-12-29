import datetime as dt
import http.client
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import usage


class FailureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name)/'test.sqlite3'
        usage.initialize(self.db)
        self.day = dt.datetime.now(usage.CST).date()

    def test_contract_filter_and_privacy(self):
        server = usage.HTTPServer(('127.0.0.1',0), usage.Handler)
        server.database = self.db
        server.geo_reader = Mock()
        threading.Thread(target=server.serve_forever,args=(.02,),daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def post(payload, ua='Browser', ip='192.0.2.8'):
            conn = http.client.HTTPConnection(*server.server_address,timeout=4)
            conn.request('POST','/api/score-success',json.dumps(payload),
                         {'Origin':'https://ordinarymuse.cn','Content-Type':'application/json',
                          'User-Agent':ua,'X-Real-IP':ip})
            response=conn.getresponse()
            response.read()
            conn.close()
            return response.status

        body=dict(event='a'*32,operation='generate',failure='no_score')
        for fields in (dict(failure='private.mov'),dict(failure='cancel'),dict(failure=None),
                       dict(operation='preview'),dict(message='private.mov'),dict(visitor='b'*32),
                       dict(step='success',selected=None),dict(operation=[]),dict(event='bad')):
            self.assertEqual(post(dict(body,**fields)),400)
        self.assertEqual(post(dict(event='c'*32,operation='generate')),400)
        self.assertEqual(post(body,'Ordinarymuse-Test'),204)
        self.assertEqual(post(body,'HeadlessChrome'),204)
        self.assertEqual(post(body,ip='127.0.0.1'),204)
        self.assertEqual(usage.report(self.db,self.day)['failures']['generate']['total'],0)
        for _ in range(2):
            self.assertEqual(post(body),204)
            self.assertEqual(post(dict(event='b'*32,operation='rebuild',failure='export')),204)
        server.geo_reader.get.assert_not_called()
        report = usage.report(self.db,self.day)
        self.assertEqual(report['failures']['generate'],dict(total=1,by_code={'no_score':1}))
        self.assertEqual(report['failures']['rebuild'],dict(total=1,by_code={'export':1}))
        self.assertEqual(report['daily_successes'],0)
        self.assertEqual(report['regions']['recorded'],0)
        self.assertEqual(sum(report['steps']['counts'].values()),0)
        self.assertNotIn(b'private.mov', self.db.read_bytes())
        with sqlite3.connect(str(self.db)) as c:
            self.assertEqual([r[1] for r in c.execute('PRAGMA table_info(score_failures)')],
                             ['day','operation','code','n'])

    def test_midnight_replay_and_counts(self):
        a = dt.datetime.combine(self.day,dt.time(23,59,59),usage.CST).astimezone(dt.timezone.utc)
        b = a + dt.timedelta(seconds=1)
        for stamp, event in ((a,'a'),(b,'a'),(b,'b'),(b,'c')):
            usage.record(self.db,None,event,stamp,failure=('generate','limit'))
        self.assertEqual(usage.report(self.db,self.day)['failures']['generate']['total'],1)
        tomorrow=usage.report(self.db,self.day+dt.timedelta(days=1))['failures']
        self.assertFalse(tomorrow['partial'])
        self.assertEqual(tomorrow['generate'],dict(total=2,by_code={'limit':2}))
        self.assertEqual(tomorrow['rebuild']['total'],0)

    def test_upgrade_and_unavailable(self):
        usage.record(self.db,None,'a',dt.datetime.now(usage.CST),step='success')
        with sqlite3.connect(str(self.db)) as c:
            c.execute("UPDATE metadata SET value='2026-01-01' WHERE key='since'")
            c.execute("DELETE FROM metadata WHERE key='failures_since'")
            c.execute('DROP TABLE score_failures')
        before=usage.report(self.db,self.day)
        self.assertEqual(before.pop('failures')['unavailable'],'before_start')
        usage.initialize(self.db)
        first=usage.report(self.db,self.day)
        self.assertTrue(first['failures']['partial'])
        usage.initialize(self.db)
        self.assertEqual(first,usage.report(self.db,self.day))
        first.pop('failures')
        self.assertEqual(before,first)
        self.assertEqual(usage.report(self.db,self.day-dt.timedelta(days=1))['failures']['unavailable'],'before_start')
        with sqlite3.connect(str(self.db)) as c:
            c.execute('DROP TABLE score_failures')
        stats=usage.report(self.db,self.day)
        self.assertEqual(stats.pop('failures')['unavailable'],'read_error')
        self.assertEqual(before,stats)


if __name__=='__main__':
    unittest.main()
