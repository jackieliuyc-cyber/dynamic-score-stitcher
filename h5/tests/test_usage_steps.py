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


class StepTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name)/'test.sqlite3'
        usage.initialize(self.db)
        self.day = dt.datetime.now(usage.CST).date()
        self.date = str(self.day)

    def test_day_boundary_and_retries(self):
        stamp = dt.datetime.combine(self.day, dt.time(23,59,59),usage.CST).astimezone(dt.timezone.utc)
        after = stamp + dt.timedelta(seconds=1)
        for i,step in enumerate(usage.STEPS):
            usage.record(self.db,None,str(i),stamp if i<2 else after,step=step,selected=self.date)
            usage.record(self.db,None,str(i),after,step=step,selected=self.date)
        a = usage.report(self.db,self.day)
        b = usage.report(self.db,self.day+dt.timedelta(days=1))
        self.assertEqual(a['steps']['same_day'],dict(select=1,start=1,success=0,save=0))
        self.assertEqual(a['daily_successes'],0)
        self.assertEqual(b['steps']['off_day'],dict(select=0,start=0,success=1,save=1))
        self.assertEqual(sum(b['steps']['same_day'].values()),0)
        self.assertEqual(b['daily_successes'],1)
        self.assertEqual(b['regions']['recorded'],1)
        self.assertFalse(b['steps']['partial'])

    def test_migration(self):
        usage.record(self.db,None,'legacy',dt.datetime.now(usage.CST))
        with sqlite3.connect(str(self.db)) as c:
            c.execute('DROP TABLE score_steps')
            c.execute("DELETE FROM metadata WHERE key='steps_since'")
            c.execute("UPDATE metadata SET value='2026-01-01' WHERE key='since'")
        self.assertEqual(usage.report(self.db,self.day)['steps']['unavailable'],'before_start')
        usage.initialize(self.db)
        init = usage.report(self.db,self.day)['steps']
        self.assertTrue(init['partial'])
        self.assertEqual(init['uncovered_successes'],1)
        usage.initialize(self.db)
        self.assertEqual(usage.report(self.db,self.day)['steps'],init)
        self.assertEqual(usage.report(self.db,self.day-dt.timedelta(days=1))['steps']['unavailable'],'before_start')
        with sqlite3.connect(str(self.db)) as c:
            c.execute('DROP TABLE score_steps')
        r = usage.report(self.db,self.day)
        self.assertEqual(r['steps']['unavailable'],'read_error')
        self.assertEqual(r['daily_successes'],1)

    def test_contract_and_totals(self):
        server = usage.HTTPServer(('127.0.0.1',0),usage.Handler)
        server.database = self.db
        server.geo_reader = Mock()
        threading.Thread(target=server.serve_forever,args=(.02,),daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        def send(body,ua='Browser'):
            client = http.client.HTTPConnection(*server.server_address,timeout=3)
            payload=json.dumps(body,separators=(',',':'))
            self.assertLessEqual(len(payload),160)
            client.request('POST','/api/score-success',payload,{'Origin':'https://ordinarymuse.cn',
                           'Content-Type':'application/json','User-Agent':ua,'X-Real-IP':'8.8.8.8'})
            response=client.getresponse()
            response.read()
            client.close()
            return response.status
        base = dict(event='a'*32,step='select',selected=self.date)
        for change in (dict(step='oops'),dict(step=None),dict(selected='2026-02-29'),
                       dict(selected=None),dict(selected=1),dict(visitor='b'*32),
                       dict(day=self.date,daily=1,total=1),dict(title='private')):
            self.assertEqual(send(dict(base,**change)),400)
        self.assertEqual(send(dict(event='a'*32,step='start')),400)
        for ua in ('Ordinarymuse-Test','HeadlessChrome'):
            self.assertEqual(send(base,ua),204)
        self.assertEqual(sum(usage.report(self.db,self.day)['steps']['counts'].values()),0)
        for i,step in enumerate(('select','start','start','success','save','start','success','save')):
            body = dict(event=str(i)*32,step=step,selected=self.date if i in (0,1,3,4) else None)
            if i==3:
                body.update(day=self.date,daily=1,total=1)
                server.geo_reader.get.assert_not_called()
            for _ in range(2):
                self.assertEqual(send(body),204)
        self.assertEqual(send(dict(event='f'*32)),204)
        r=usage.report(self.db,self.day)
        self.assertEqual(r['steps']['counts'],dict(select=1,start=3,success=2,save=2))
        self.assertEqual(r['steps']['same_day'],dict.fromkeys(usage.STEPS,1))
        self.assertEqual((r['daily_successes'],r['daily_browsers'],r['regions']['recorded']),(3,1,3))
        self.assertEqual(r['steps']['uncovered_successes'],1)
        with sqlite3.connect(str(self.db)) as c:
            self.assertEqual([v[1] for v in c.execute('pragma table_info(score_steps)')],
                             ['day','step','n','same_day','off_day'])


if __name__=='__main__':
    unittest.main()
