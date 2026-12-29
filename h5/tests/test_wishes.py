import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

spec=importlib.util.spec_from_file_location('wishes',Path(__file__).resolve().parents[1]/'wishes.py')
w=importlib.util.module_from_spec(spec);spec.loader.exec_module(w)
A='a'*32
B='b'*32
class WishesTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.db=Path(self.tmp.name)/'wishes.db';w.prepare(self.db)
    def tearDown(self): self.tmp.cleanup()
    def data(self,**kw):
        d={'title':'支持导出 PDF','detail':'希望可以选择纸张大小','visitor':A};d.update(kw);return d
    def approve(self,id,status='open'):
        with sqlite3.connect(str(self.db)) as c:c.execute('UPDATE wishes SET status=? WHERE id=?',(status,id))
    def test_pending_is_private_and_public_fields_are_safe(self):
        id=w.submit(self.db,self.data(),'1.2.3.4')
        self.assertEqual(w.listing(self.db,A,'')['items'],[])
        self.approve(id)
        row=w.listing(self.db,A,'')['items'][0]
        self.assertEqual(row['title'],'支持导出 PDF')
        self.assertFalse(set(row)&{'visitor','source','day'})
    def test_vote_idempotency_unvote_and_hidden(self):
        id=w.submit(self.db,self.data(),'address');self.approve(id)
        for _ in range(2):self.assertEqual(w.vote(self.db,id,{'visitor':A,'enabled':True},'address')['votes'],1)
        self.assertEqual(w.vote(self.db,id,{'visitor':B,'enabled':True},'other')['votes'],2)
        self.assertEqual(w.vote(self.db,id,{'visitor':A,'enabled':False},'address')['votes'],1)
        self.assertEqual(w.listing(self.db,A,'')['items'][0]['voted'],0)
        self.approve(id,'hidden')
        self.assertEqual(w.listing(self.db,A,'')['items'],[])
        with self.assertRaises(LookupError):w.vote(self.db,id,{'visitor':A,'enabled':True},'address')
    def test_input_deduplication_and_submit_limit(self):
        id=w.submit(self.db,self.data(),'address')
        self.assertEqual(w.submit(self.db,self.data(),'address'),id)
        for i in range(4):w.submit(self.db,self.data(title='不同愿望'+str(i)),'address')
        with self.assertRaises(OverflowError):w.submit(self.db,self.data(title='第六个愿望'),'address')
        for bad in [self.data(title=' '), self.data(title='x'*81),self.data(detail='x'*1001),self.data(visitor='bad'),self.data(title='\ud800xx')]:
            with self.assertRaises(ValueError):w.submit(self.db,bad,'address')
    def test_api_moderation_origin_and_validation(self):
        server=w.Server(('127.0.0.1',0),w.Handler);server.database=self.db
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        base='http://127.0.0.1:'+str(server.server_port)
        def req(path,data=None,headers=None):
            r=urllib.request.Request(base+path,data=json.dumps(data).encode() if data is not None else None,headers={'Content-Type':'application/json','X-Wish-Visitor':A,**(headers or {})})
            try:
                with urllib.request.urlopen(r) as res:return res.status,json.load(res)
            except urllib.error.HTTPError as e:return e.code,json.load(e)
        try:
            code,result=req('/api/wishes',self.data());self.assertEqual(code,201)
            self.assertEqual(req('/api/wishes')[1]['items'],[])
            self.assertEqual(req('/api/wishes',self.data(),{'Origin':'https://evil.example'})[0],403)
            self.assertEqual(req('/api/wishes/1/vote',{'visitor':A,'enabled':True})[0],404)
            self.assertEqual(req('/api/wishes/admin',{})[0],404)
            self.approve(result['id'],'doing')
            self.assertEqual(req('/api/wishes')[1]['items'][0]['status'],'doing')
            self.assertEqual(req('/api/wishes/1/vote',{'visitor':A,'enabled':True})[1]['votes'],1)
            self.assertEqual(req('/api/wishes/1/vote',{'visitor':A,'enabled':'yes'})[0],400)
        finally:server.shutdown();server.server_close();thread.join()
if __name__=='__main__':unittest.main()
