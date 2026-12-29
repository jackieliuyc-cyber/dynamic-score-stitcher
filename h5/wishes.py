"""Moderated feature wishes. Public API has no management endpoints."""
import argparse
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from socketserver import ThreadingMixIn
from urllib.parse import urlsplit, parse_qs

PUBLIC = ('open', 'planned', 'doing', 'done')
STATES = ('pending', 'hidden') + PUBLIC

def connect(path):
    c = sqlite3.connect(str(path), timeout=10)
    c.row_factory = sqlite3.Row
    return c

def prepare(path):
    with closing(connect(path)) as c, c:
        c.execute('PRAGMA journal_mode=WAL')
        c.execute('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
        c.execute("INSERT OR IGNORE INTO settings VALUES ('salt', ?)", (secrets.token_hex(32),))
        c.execute('CREATE TABLE IF NOT EXISTS wishes (id INTEGER PRIMARY KEY, title TEXT NOT NULL, detail TEXT NOT NULL, status TEXT NOT NULL DEFAULT "pending", submitted_at TEXT NOT NULL, updated_at TEXT NOT NULL, visitor TEXT NOT NULL, source TEXT NOT NULL, day TEXT NOT NULL)')
        c.execute('CREATE TABLE IF NOT EXISTS votes (wish_id INTEGER NOT NULL REFERENCES wishes(id), visitor TEXT NOT NULL, source TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY(wish_id, visitor))')
        c.execute('CREATE INDEX IF NOT EXISTS wishes_day ON wishes(day, source)')
        c.execute('CREATE INDEX IF NOT EXISTS votes_day ON votes(day, source)')

def identity(c, token, address, day):
    if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{32}', token):
        raise ValueError('invalid_visitor')
    salt = c.execute("SELECT value FROM settings WHERE key='salt'").fetchone()[0].encode()
    def digest(s): return hmac.new(salt, s.encode(), hashlib.sha256).hexdigest()
    return digest('visitor:' + token), digest('source:' + day + ':' + address)

def text(value, maximum, minimum=0):
    if not isinstance(value, str): raise ValueError('invalid_text')
    value = value.strip()
    if not minimum <= len(value) <= maximum or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]', value):
        raise ValueError('invalid_text')
    return value

def submit(path, data, address):
    title = text(data.get('title'), 80, 2)
    detail = text(data.get('detail', ''), 1000)
    now = datetime.now(timezone.utc).isoformat(timespec='seconds')
    day = now[:10]
    with closing(connect(path)) as c, c:
        c.execute('BEGIN IMMEDIATE')
        visitor, source = identity(c, data.get('visitor'), address, day)
        count = c.execute('SELECT COUNT(*) FROM wishes WHERE day=? AND (visitor=? OR source=?)', (day, visitor, source)).fetchone()[0]
        if count >= 5: raise OverflowError('rate_limited')
        duplicate = c.execute('SELECT id FROM wishes WHERE visitor=? AND title=? AND detail=? AND status != "hidden"', (visitor,title,detail)).fetchone()
        if duplicate: return duplicate[0]
        cur = c.execute('INSERT INTO wishes (title,detail,submitted_at,updated_at,visitor,source,day) VALUES (?,?,?,?,?,?,?)', (title,detail,now,now,visitor,source,day))
        return cur.lastrowid

def listing(path, token, address, offset=0, sort='popular'):
    with closing(connect(path)) as c:
        visitor, _ = identity(c, token, address, '')
        total=c.execute("SELECT COUNT(*) FROM wishes WHERE status IN ('open','planned','doing','done')").fetchone()[0]
        order = 'w.submitted_at DESC, w.id DESC' if sort == 'newest' else 'votes DESC, w.id DESC'
        rows=c.execute("SELECT w.id,w.title,w.detail,w.status,w.submitted_at,w.updated_at, COUNT(v.visitor) AS votes, MAX(CASE WHEN v.visitor=? THEN 1 ELSE 0 END) AS voted FROM wishes w LEFT JOIN votes v ON v.wish_id=w.id WHERE w.status IN ('open','planned','doing','done') GROUP BY w.id ORDER BY " + order + ' LIMIT 20 OFFSET ?', (visitor,offset)).fetchall()
        return {'items':[dict(r) for r in rows], 'next_offset': offset+20 if offset+20 < total else None}

def vote(path, wish_id, data, address):
    if not isinstance(data.get('enabled'), bool): raise ValueError('invalid_vote')
    now=datetime.now(timezone.utc).date().isoformat()
    with closing(connect(path)) as c, c:
        c.execute('BEGIN IMMEDIATE')
        visitor,source=identity(c,data.get('visitor'),address,now)
        row=c.execute('SELECT status FROM wishes WHERE id=?',(wish_id,)).fetchone()
        if not row or row['status'] not in PUBLIC: raise LookupError('wish_not_found')
        exists=c.execute('SELECT 1 FROM votes WHERE wish_id=? AND visitor=?',(wish_id,visitor)).fetchone()
        if data['enabled'] and not exists:
            count=c.execute('SELECT COUNT(*) FROM votes WHERE day=? AND (visitor=? OR source=?)',(now,visitor,source)).fetchone()[0]
            if count >= 60: raise OverflowError('rate_limited')
            c.execute('INSERT INTO votes VALUES (?,?,?,?)',(wish_id,visitor,source,now))
        elif not data['enabled']:
            c.execute('DELETE FROM votes WHERE wish_id=? AND visitor=?',(wish_id,visitor))
        count=c.execute('SELECT COUNT(*) FROM votes WHERE wish_id=?',(wish_id,)).fetchone()[0]
        return {'votes':count,'voted':data['enabled']}

class Handler(BaseHTTPRequestHandler):
    def wish_address(self):
        if self.client_address[0]=='127.0.0.1':
            # Only trust X-Real-IP set by our loopback Nginx proxy.
            values=self.headers.get_all('X-Real-IP',[])
            if len(values)==1: return values[0]
        return self.client_address[0]
    def wish_reply(self,status,data):
        body=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(status)
        for k,v in [('Content-Type','application/json; charset=utf-8'),('Cache-Control','no-store'),('X-Content-Type-Options','nosniff'),('Content-Length',str(len(body)))]: self.send_header(k,v)
        self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        u=urlsplit(self.path)
        if u.path!='/api/wishes': return self.wish_reply(404,{'error':'not_found'})
        if getattr(self.server, 'database', None) is None: return self.wish_reply(503,{'error':'unavailable'})
        try:
            q=parse_qs(u.query); offset=int(q.get('offset',['0'])[0])
            if not 0 <= offset <= 10000: raise ValueError()
            data=listing(self.server.database,self.headers.get('X-Wish-Visitor',''),self.wish_address(),offset,q.get('sort',['popular'])[0])
            return self.wish_reply(200,data)
        except (ValueError,TypeError): return self.wish_reply(400,{'error':'invalid_request'})
        except sqlite3.Error: return self.wish_reply(503,{'error':'unavailable'})
    def do_POST(self):
        path=urlsplit(self.path).path
        match=re.fullmatch(r'/api/wishes/([1-9][0-9]{0,9})/vote',path)
        if path!='/api/wishes' and not match: return self.wish_reply(404,{'error':'not_found'})
        if getattr(self.server, 'database', None) is None: return self.wish_reply(503,{'error':'unavailable'})
        # JSON only, no CORS: browser cross-site forms cannot submit to this API.
        if self.headers.get_content_type()!='application/json': return self.wish_reply(415,{'error':'json_required'})
        origin=self.headers.get('Origin')
        if origin and urlsplit(origin).netloc != self.headers.get('Host'): return self.wish_reply(403,{'error':'origin_mismatch'})
        try:
            length=self.headers.get('Content-Length','')
            if not re.fullmatch('[0-9]{1,5}',length): raise ValueError()
            if int(length)>8192: return self.wish_reply(413,{'error':'too_long'})
            raw=self.rfile.read(int(length))
            if len(raw)!=int(length): raise ValueError()
            data=json.loads(raw.decode('utf-8'))
            if not isinstance(data,dict): raise ValueError()
            if match: return self.wish_reply(200,vote(self.server.database,int(match[1]),data,self.wish_address()))
            wish_id=submit(self.server.database,data,self.wish_address())
            return self.wish_reply(201,{'result':'pending','id':wish_id})
        except (ValueError,TypeError,UnicodeError): return self.wish_reply(400,{'error':'invalid_request'})
        except LookupError: return self.wish_reply(404,{'error':'not_found'})
        except OverflowError: return self.wish_reply(429,{'error':'rate_limited'})
        except (sqlite3.Error,OSError): return self.wish_reply(503,{'error':'unavailable'})

class Server(ThreadingMixIn,HTTPServer):
    daemon_threads=True
    def get_request(self):
        connection,address=super().get_request();connection.settimeout(10);return connection,address

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--database',type=Path,required=True)
    p.add_argument('--port',type=int,default=8782)
    p.add_argument('--list',action='store_true')
    p.add_argument('--set-status',choices=STATES)
    p.add_argument('--id',type=int)
    args=p.parse_args()
    if args.list:
        with closing(sqlite3.connect(args.database.resolve().as_uri()+'?mode=ro',uri=True)) as c:
            c.row_factory=sqlite3.Row
            for row in c.execute('SELECT id,title,detail,status,submitted_at FROM wishes ORDER BY id DESC'): print(json.dumps(dict(row),ensure_ascii=False))
        return
    if args.set_status:
        if args.id is None: p.error('--set-status requires --id')
        with closing(connect(args.database)) as c,c:
            cur=c.execute('UPDATE wishes SET status=?,updated_at=? WHERE id=?',(args.set_status,datetime.now(timezone.utc).isoformat(timespec='seconds'),args.id))
            if cur.rowcount!=1: p.error('wish not found')
        print('Updated wish %s to %s'%(args.id,args.set_status));return
    prepare(args.database)
    server=Server(('127.0.0.1',args.port),Handler);server.database=args.database
    try: server.serve_forever()
    finally: server.server_close()

if __name__=='__main__': main()
