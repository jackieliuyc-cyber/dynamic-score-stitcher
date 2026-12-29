import datetime as dt
import http.client
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import usage


class UsageTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)/'test.sqlite3'
        usage.initialize(self.path)
        self.day = dt.datetime.now(usage.CST).date()

    def test_boundary_and_repeat(self):
        t = dt.datetime.combine(self.day,dt.time(23,59,59),usage.CST).astimezone(dt.timezone.utc)
        for i in range(3):
            usage.record(self.path,'a'*32,str(i)*32,t)
        t2 = t + dt.timedelta(seconds=1)
        usage.record(self.path,'a'*32,'2'*32,t2)
        usage.record(self.path,'a'*32,'3'*32,t2)
        for i in range(4):
            usage.record(self.path,'b'*32,str(i)*32,t2)
        usage.record(self.path,'c'*32,'8'*32,t2)
        usage.record(self.path,'a'*32,'4'*32,t2+dt.timedelta(days=1))
        self.assertEqual(usage.report(self.path,self.day)['daily_successes'],3)
        r = usage.report(self.path,t2.astimezone(usage.CST).date())
        self.assertEqual([r[k] for k in ('daily_successes','daily_browsers','daily_four_plus',
            'first_fourth_today','cumulative_successes','cumulative_browsers',
            'cumulative_four_plus','cumulative_four_plus_pct')],[6,3,1,2,9,3,2,66.67])
        self.assertEqual(usage.report(self.path,self.day+dt.timedelta(days=2))['first_fourth_today'],0)
        self.assertFalse(b'a'*32 in self.path.read_bytes())

    def test_missing_not_zero(self):
        self.assertRaises(sqlite3.OperationalError,usage.report,self.path.parent/'missing',self.day)
        self.assertIn('unavailable',usage.report(self.path,self.day-dt.timedelta(days=1)))
        self.assertIsNone(usage.report(self.path,self.day)['cumulative_four_plus_pct'])

    def test_automatic_without_browser_tag(self):
        stamp = dt.datetime.combine(self.day, dt.time(23,59,59), usage.CST)
        tomorrow = stamp + dt.timedelta(seconds=1)
        for i in range(5):
            usage.record(self.path, None, str(i)*32, stamp)
        usage.record(self.path, None, '4'*32, tomorrow)
        usage.record(self.path, None, '5'*32, tomorrow)
        usage.initialize(self.path)
        today = usage.report(self.path, self.day)
        self.assertEqual(today['daily_successes'],5)
        self.assertEqual(today['daily_anonymous_successes'],5)
        self.assertEqual(today['daily_browsers'],0)
        self.assertEqual(today['cumulative_four_plus'],0)
        self.assertIsNone(today['cumulative_four_plus_pct'])
        usage.record(self.path,'a'*32,'7'*32,tomorrow)
        result=usage.report(self.path,tomorrow.date())
        self.assertEqual(result['daily_successes'],2)
        self.assertEqual(result['daily_opt_in_successes'],1)
        self.assertEqual(result['daily_anonymous_successes'],1)
        self.assertEqual(result['cumulative_successes'],7)
        self.assertEqual(result['cumulative_browsers'],1)
        self.assertEqual(result['cumulative_anonymous_successes'],6)
        self.assertEqual(result['automatic_since'],today['automatic_since'])

    def test_local_milestones_and_retry(self):
        first = dt.datetime.combine(self.day,dt.time(23,59,59),usage.CST)
        second = first + dt.timedelta(seconds=1)
        def emit(stamp, key, daily, total):
            usage.record(self.path,None,str(key)*32,stamp,(stamp.date().isoformat(),daily,total))
        for i,n in enumerate([1,2,0]):
            emit(first,i,n,n)
        emit(second,2,0,0)
        for i,n in enumerate([1,2,0,4,0]):
            emit(second,i+3,n,4 if i==0 else 0)
        r=usage.report(self.path,self.day)
        self.assertEqual((r['daily_successes'],r['daily_repeat_browsers'],r['daily_four_plus']),(3,1,0))
        r=usage.report(self.path,second.date())
        self.assertEqual((r['daily_successes'],r['daily_browsers'],r['daily_four_plus'],r['first_fourth_today']),(5,1,1,1))
        self.assertEqual((r['cumulative_successes'],r['cumulative_browsers'],r['cumulative_repeat_browsers'],r['cumulative_four_plus_pct']),(8,1,1,100))
        usage.record(self.path,None,'8'*32,second,(first.date().isoformat(),1,1))
        r=usage.report(self.path,second.date())
        self.assertEqual((r['daily_day_mismatches'],r['daily_browsers'],r['cumulative_browsers'],r['cumulative_four_plus_pct']),(1,1,2,50))
        usage.record(self.path,'f'*32,'9'*32,second)
        usage.record(self.path,None,'e'*32,second)
        r=usage.report(self.path,second.date())
        self.assertEqual((r['cumulative_successes'],r['cumulative_browsers'],r['cumulative_four_plus_pct']),(11,3,33.33))

    def test_api(self):
        server=usage.HTTPServer(('127.0.0.1',0),usage.Handler)
        server.database=self.path
        thread=threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        def send(ua='Browser', origin='https://ordinarymuse.cn', extra=None, ip='192.0.2.1', anonymous=False):
            client=http.client.HTTPConnection(*server.server_address,timeout=3)
            body={'visitor':'a'*32,'event':'b'*32}
            if anonymous:
                body.pop('visitor')
            body.update(extra or {})
            client.request('POST','/api/score-success',json.dumps(body),
                         {'Origin':origin,'Content-Type':'application/json','User-Agent':ua,'X-Real-IP':ip})
            response=client.getresponse()
            self.assertEqual(response.read(),b'')
            client.close()
            return response.status
        self.assertEqual(send(origin='https://example.org'),403)
        self.assertEqual(send(extra={'title':'secret'}),400)
        self.assertEqual(send(extra={'visitor':'bad'}),400)
        self.assertEqual(send(ua='Ordinarymuse-Test'),204)
        self.assertEqual(send(ua='HeadlessChrome'),204)
        self.assertEqual(send(ip='127.0.0.1'),204)
        self.assertEqual(usage.report(self.path,self.day)['daily_successes'],0)
        self.assertEqual(send(),204)
        self.assertEqual(send(),204)
        self.assertEqual(usage.report(self.path,self.day)['daily_successes'],1)
        self.assertEqual(send(anonymous=True, extra={'event':'bad'}),400)
        self.assertEqual(send(anonymous=True, extra={'visitor':None}),400)
        self.assertEqual(send(anonymous=True, ua='Ordinarymuse-Verify'),204)
        self.assertEqual(usage.report(self.path,self.day)['daily_successes'],1)
        for _ in range(2):
            self.assertEqual(send(anonymous=True),204)
        result=usage.report(self.path,self.day)
        self.assertEqual(result['daily_successes'],2)
        self.assertEqual(result['daily_anonymous_successes'],1)
        self.assertEqual(result['daily_browsers'],1)

        flags={'day':self.day.isoformat(),'daily':1,'total':1,'event':'c'*32}
        for bad in [dict(day='2026-02-30'),dict(daily=True),dict(total=5),dict(visitor='a'*32),dict(daily=4)]:
            self.assertEqual(send(anonymous=True,extra=dict(flags,**bad)),400)
        self.assertEqual(send(anonymous=True,extra=flags,ua='Ordinarymuse-Verify'),204)
        self.assertEqual(usage.report(self.path,self.day)['daily_milestone_successes'],0)
        for _ in range(2):
            self.assertEqual(send(anonymous=True,extra=flags),204)
        stats=usage.report(self.path,self.day)
        self.assertEqual((stats['daily_successes'],stats['daily_milestone_successes'],stats['daily_browsers']),(3,1,2))


if __name__ == '__main__':
    unittest.main()
