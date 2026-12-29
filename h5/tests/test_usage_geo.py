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


class RegionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)/'usage.sqlite3'
        usage.initialize(self.path)
        self.day = dt.datetime.now(usage.CST).date()
        self.now = dt.datetime.combine(self.day, dt.time(23,59,59), usage.CST)
        self.reader = Mock()
        self.reader.get.return_value = {
            'country': {'iso_code': 'CN'},
            'subdivisions': [{'names': {'en':'Zhejiang'}}],
            'city': {'names': {'en':'Hangzhou'}}}

    def test_local_and_international(self):
        self.assertEqual(usage.lookup(self.reader,'::ffff:8.8.8.8'), ('中国','浙江省','杭州市'))
        self.reader.get.assert_called_once_with('8.8.8.8')
        self.reader.get.return_value['subdivisions'] = [{'names':{'en':'Shanghai'}}]
        self.reader.get.return_value.pop('city')
        self.assertEqual(usage.lookup(self.reader,'8.8.8.8'), ('中国','上海市','上海市'))
        self.reader.get.return_value = {'country':{'iso_code':'US'},
            'subdivisions':[{'names':{'en':'California'}}], 'city':{'names':{'en':'Mountain View'}}}
        self.assertEqual(usage.lookup(self.reader,'2001:4860:4860::8888'), ('美国','California','Mountain View'))
        self.reader.get.return_value = {'country':{'iso_code':'CN'}}
        self.assertEqual(usage.lookup(self.reader,'8.8.8.8'), ('中国',None,None))

    def test_unknown_and_failure(self):
        for ip in ('127.0.0.1','192.168.1.10','::1','bad',''):
            self.assertEqual(usage.lookup(self.reader,ip),usage.UNKNOWN)
        self.reader.get.assert_not_called()
        self.reader.get.side_effect = OSError()
        self.assertEqual(usage.lookup(self.reader,'8.8.8.8'), usage.UNKNOWN)

    def test_boundary_and_sum(self):
        now = self.now.astimezone(dt.timezone.utc)
        tomorrow = now+dt.timedelta(seconds=1)
        for i in range(12):
            usage.record(self.path,None,str(i),now,region=('Country'+str(i),None,None))
        usage.record(self.path,None,'0',tomorrow)
        usage.record(self.path,None,'unknown',now)
        usage.record(self.path,None,'new',tomorrow)
        r = usage.report(self.path,self.day)['regions']
        self.assertEqual((r['hours'],r['recorded'],r['uncovered']),({'23':13},13,0))
        for key in ('countries','locations'):
            self.assertEqual((len(r[key]['top']),r[key]['other'],r[key]['unknown']),(10,2,1))
        self.assertEqual(usage.report(self.path,self.day+dt.timedelta(days=1))['regions']['hours'],{'00':1})

    def test_existing_database_and_idempotent_upgrade(self):
        with sqlite3.connect(str(self.path)) as db:
            db.execute('DROP TABLE success_regions')
            db.execute("DELETE FROM metadata WHERE key='regions_since'")
            db.execute("UPDATE metadata SET value='2026-01-01' WHERE key='since'")
            db.execute('INSERT INTO anonymous_daily VALUES (?,3)', (self.day.isoformat(),))
        usage.initialize(self.path)
        usage.initialize(self.path)
        usage.record(self.path,None,'one',self.now)
        r=usage.report(self.path,self.day)
        self.assertEqual((r['daily_successes'],r['regions']['recorded'],r['regions']['uncovered']),(4,1,3))
        self.assertTrue(r['regions']['partial'])
        previous = usage.report(self.path,self.day-dt.timedelta(days=1))
        self.assertEqual(previous['regions']['unavailable'],'before_start')

    def test_real_http_contract_and_privacy(self):
        server=usage.HTTPServer(('127.0.0.1',0),usage.Handler)
        server.database=self.path
        server.geo_reader=self.reader
        thread=threading.Thread(target=server.serve_forever,args=(0.03,),daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        def post(body,ua='Browser'):
            client=http.client.HTTPConnection(*server.server_address,timeout=3)
            client.request('POST','/api/score-success',json.dumps(body),{'Origin':'https://ordinarymuse.cn',
                'Content-Type':'application/json','User-Agent':ua,'X-Real-IP':'8.8.8.8','X-Forwarded-For':'9.9.9.9'})
            res=client.getresponse()
            self.assertEqual(res.read(),b'')
            client.close()
            return res.status
        self.assertEqual(post(dict(event='0'*32),'Ordinarymuse-Test'),204)
        self.assertEqual(post(dict(event='0'*32,city='spoofed')),400)
        self.reader.get.assert_not_called()
        for body in [dict(event='a'*32),dict(event='b'*32,visitor='f'*32),
                     dict(event='c'*32,day=self.day.isoformat(),daily=1,total=1)]:
            for _ in range(2):
                self.assertEqual(post(body),204)
        self.reader.get.assert_called_with('8.8.8.8')
        self.reader.get.side_effect = OSError()
        self.assertEqual(post(dict(event='d'*32)),204)
        with sqlite3.connect(str(self.path)) as db:
            self.assertEqual([c[1] for c in db.execute('PRAGMA table_info(success_regions)')],
                             ['generated_at','country','province','city'])
            self.assertEqual(db.execute("SELECT count(*) FROM success_regions WHERE generated_at LIKE '%+08:00'").fetchone()[0],4)
        for marker in (b'8.8.8.8',b'9.9.9.9',b'Browser',b'spoofed',b'f'*32):
            self.assertNotIn(marker,self.path.read_bytes())
        r=usage.report(self.path,self.day)
        self.assertEqual((r['daily_successes'],r['regions']['recorded']),(4,4))
        self.assertEqual(r['regions']['locations']['top'],[dict(country='中国',province='浙江省',city='杭州市',n=3)])
        self.assertEqual(r['regions']['locations']['unknown'],1)


if __name__=='__main__':
    unittest.main()
