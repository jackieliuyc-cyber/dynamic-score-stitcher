"""First-party score workflow and success counters. No media, account, IP or user-agent storage."""
import argparse
from contextlib import closing
import datetime as dt
import hashlib
import ipaddress
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import re
import sqlite3

CST = dt.timezone(dt.timedelta(hours=8))
ID = re.compile(r'[a-f0-9]{32}')
TOOLS = re.compile(r'bot|spider|crawler|curl|python|wget|scanner|headless|go-http-client|httpclient|zgrab|nmap', re.I)
INTERNAL = {'127.0.0.1', '::1', '8.136.96.185'}
DB = Path('/var/lib/ordinarymuse-usage/usage.sqlite3')


UNKNOWN = (None, None, None)
COUNTRIES = {'CN':'中国', 'HK':'中国香港', 'MO':'中国澳门', 'TW':'中国台湾',
             'US':'美国', 'CA':'加拿大', 'SG':'新加坡', 'AU':'澳大利亚', 'JP':'日本',
             'KR':'韩国', 'GB':'英国', 'NL':'荷兰', 'DE':'德国', 'FR':'法国',
             'RU':'俄罗斯', 'IN':'印度', 'ID':'印度尼西亚', 'BE':'比利时'}


def open_reader(path):
    try:
        import maxminddb
        import feedback_region
        return maxminddb.open_database(str(path), maxminddb.MODE_MMAP)
    except Exception:
        # Keep counting even when the optional local database cannot be opened.
        print('Region lookup unavailable. Recording unknown regions.', flush=True)
        return None


def lookup(reader, address):
    """Only names from the offline database may leave this function."""
    if not reader:
        return UNKNOWN
    try:
        import feedback_region as names
        ip = ipaddress.ip_address(address)
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        if not ip.is_global or ip.is_multicast or ip.is_reserved:
            return UNKNOWN
        data = reader.get(str(ip)) or {}
        country = data.get('country') or {}
        code = country.get('iso_code')
        label = COUNTRIES.get(code) or next(iter(names.localized_names(country)), code)
        subdivisions = data.get('subdivisions') or []
        provinces = names.localized_names(subdivisions[0]) if subdivisions else []
        cities = names.localized_names(data.get('city') or {})
        if code == 'CN' or code in names.SPECIAL_REGIONS:
            region = names.chinese_region(provinces, cities, code) or ''
            for province in names.CITIES_BY_PROVINCE:
                if region.startswith(province):
                    city = region[len(province):] or None
                    if not city and province in ('北京市', '天津市', '上海市', '重庆市'):
                        city = province
                    return label, province, city
            return label, None, None
        return label, next(iter(provinces), None), next(iter(cities), None)
    except Exception:
        # No exception text: the lookup library can include its input in errors.
        return UNKNOWN


def region_report(conn, start, end):
    row = conn.execute("SELECT value FROM metadata WHERE key='regions_since'").fetchone()
    if not row or row[0][:10] > start:
        return dict(since=row[0] if row else None, unavailable='before_start')
    since = row[0]
    window = (start, end)
    hours = dict(conn.execute("""
        SELECT substr(generated_at,12,2),count(*) FROM success_regions
        WHERE generated_at>=? AND generated_at<? GROUP BY 1 ORDER BY 1
    """, window))

    def distribution(columns):
        # Bound the size of the daily report without dropping missing locations.
        query = ('SELECT '+','.join(columns)+',count(*) AS n FROM success_regions '
                 'WHERE generated_at>=? AND generated_at<? GROUP BY '+','.join(columns)+
                 ' ORDER BY n DESC,'+','.join(columns))
        top, other, unknown = [], 0, 0
        for item in conn.execute(query, window):
            if not any(item[c] for c in columns):
                unknown += item['n']
            elif len(top) < 10:
                top.append(dict(item))
            else:
                other += item['n']
        return dict(top=top, other=other, unknown=unknown)

    return dict(since=since, partial=since[:10]==start, recorded=sum(hours.values()),
                hours=hours, countries=distribution(['country']),
                locations=distribution(['country','province','city']))


STEPS = ('select', 'start', 'success', 'save')


def step_report(conn, day):
    row = conn.execute("SELECT value FROM metadata WHERE key='steps_since'").fetchone()
    if not row or day < row[0][:10]:
        return dict(since=row[0] if row else None, unavailable='before_start')
    counts = dict.fromkeys(STEPS, 0)
    same_day = counts.copy()
    off_day = counts.copy()
    for key, n, first, other in conn.execute(
            'SELECT step,n,same_day,off_day FROM score_steps WHERE day=?', (day,)):
        counts[key], same_day[key], off_day[key] = n, first, other
    return dict(since=row[0], partial=day==row[0][:10], counts=counts,
                same_day=same_day, off_day=off_day)


FAILURE_CODES = ('worker','video','timeout','frame','crop','no_score','limit',
                 'recognition','row','export','unknown')
OPERATIONS = ('generate','rebuild')


def failure_report(conn, day):
    row = conn.execute("SELECT value FROM metadata WHERE key='failures_since'").fetchone()
    if not row or day < row[0][:10]:
        return dict(since=row[0] if row else None, unavailable='before_start')
    breakdown = {op:{} for op in OPERATIONS}
    for op, code, count in conn.execute(
            'SELECT operation,code,n FROM score_failures WHERE day=? ORDER BY n DESC,code', (day,)):
        if op not in OPERATIONS or code not in FAILURE_CODES or count < 1:
            return dict(unavailable='invalid_data')
        breakdown[op][code] = count
    return dict(since=row[0], partial=day==row[0][:10],
                **{op:dict(total=sum(items.values()),by_code=items) for op,items in breakdown.items()})


def initialize(path):
    with closing(sqlite3.connect(str(path))) as conn, conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS counts (
                day TEXT NOT NULL, visitor BLOB NOT NULL, n INTEGER NOT NULL,
                PRIMARY KEY (day,visitor)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS seen (event BLOB PRIMARY KEY, day TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS anonymous_daily (
                day TEXT PRIMARY KEY, n INTEGER NOT NULL
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS milestones (
                day TEXT PRIMARY KEY, n INTEGER NOT NULL,
                daily_first INTEGER NOT NULL, daily_second INTEGER NOT NULL, daily_fourth INTEGER NOT NULL,
                first INTEGER NOT NULL, second INTEGER NOT NULL, fourth INTEGER NOT NULL,
                mismatched_day INTEGER NOT NULL
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS success_regions (
                generated_at TEXT NOT NULL, country TEXT, province TEXT, city TEXT
            );
            CREATE INDEX IF NOT EXISTS success_time ON success_regions(generated_at);
            CREATE TABLE IF NOT EXISTS score_steps (
                day TEXT NOT NULL, step TEXT NOT NULL, n INTEGER NOT NULL,
                same_day INTEGER NOT NULL, off_day INTEGER NOT NULL,
                PRIMARY KEY (day,step)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS score_failures (
                day TEXT NOT NULL, operation TEXT NOT NULL, code TEXT NOT NULL, n INTEGER NOT NULL,
                PRIMARY KEY (day, operation, code)
            ) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS expiry ON seen(day);
        """)
        conn.execute("INSERT OR IGNORE INTO metadata VALUES ('since',?)",
                     (dt.datetime.now(CST).isoformat(),))

        conn.execute("INSERT OR IGNORE INTO metadata VALUES ('automatic_since',?)",
                     (dt.datetime.now(CST).isoformat(),))

        conn.execute("INSERT OR IGNORE INTO metadata VALUES ('milestones_since',?)",
                     (dt.datetime.now(CST).isoformat(),))
        conn.execute("INSERT OR IGNORE INTO metadata VALUES ('failures_since',?)",
                     (dt.datetime.now(CST).isoformat(),))
        conn.execute("INSERT OR IGNORE INTO metadata VALUES ('steps_since',?)",
                     (dt.datetime.now(CST).isoformat(),))
        conn.execute("INSERT OR IGNORE INTO metadata VALUES ('regions_since',?)",
                     (dt.datetime.now(CST).isoformat(),))


def record(path, visitor, event, now, milestones=None, region=UNKNOWN, step=None, selected=None, failure=None):
    # Retries reuse the event even across midnight. Keep only recent replay keys.
    day = now.astimezone(CST).date()
    token = hashlib.sha256(((visitor or '') + event).encode('ascii')).digest()
    with closing(sqlite3.connect(str(path))) as conn, conn:
        conn.execute('DELETE FROM seen WHERE day < ?', ((day-dt.timedelta(days=2)).isoformat(),))
        if not conn.execute('INSERT OR IGNORE INTO seen VALUES (?,?)', (token,day.isoformat())).rowcount:
            return
        if failure is not None:
            operation, code = failure
            if operation not in OPERATIONS or code not in FAILURE_CODES:
                raise ValueError('Unknown failure category')
            key = (day.isoformat(),operation,code)
            conn.execute('INSERT OR IGNORE INTO score_failures VALUES (?,?,?,0)', key)
            conn.execute('UPDATE score_failures SET n=n+1 WHERE day=? AND operation=? AND code=?',key)
            return
        # A retry must never increment either counter twice. Only daily aggregates
        # survive here. The selection date is used for comparison, never as an ID.
        if step is not None:
            key = (day.isoformat(), step)
            conn.execute('INSERT OR IGNORE INTO score_steps VALUES (?,?,0,0,0)', key)
            conn.execute("""UPDATE score_steps SET n=n+1,same_day=same_day+?,off_day=off_day+?
                            WHERE day=? AND step=?""",
                         (selected == key[0], selected is not None and selected != key[0], *key))
            if step != 'success':
                return
        # Existing clients still report successes without step metadata.
        conn.execute('INSERT INTO success_regions(generated_at,country,province,city) VALUES (?,?,?,?)',
                     (now.astimezone(CST).isoformat(timespec='seconds'), *region))
        if milestones is not None:
            client_day, daily, total = milestones
            mismatch = client_day != day.isoformat()
            if mismatch:
                daily = 0  # Never move a client-day threshold into a different server day.
            conn.execute('INSERT OR IGNORE INTO milestones VALUES (?,0,0,0,0,0,0,0,0)',(day.isoformat(),))
            conn.execute("""
                UPDATE milestones SET n=n+1,
                    daily_first=daily_first+?,daily_second=daily_second+?,daily_fourth=daily_fourth+?,
                    first=first+?,second=second+?,fourth=fourth+?,mismatched_day=mismatched_day+?
                WHERE day=?
            """,(daily==1,daily==2,daily==4,total==1,total==2,total==4,mismatch,day.isoformat()))
            return
        if visitor is None:
            conn.execute('INSERT OR IGNORE INTO anonymous_daily VALUES (?,0)', (day.isoformat(),))
            conn.execute('UPDATE anonymous_daily SET n=n+1 WHERE day=?', (day.isoformat(),))
            return
        uid = hashlib.sha256(visitor.encode('ascii')).digest()
        key = (day.isoformat(),uid)
        conn.execute('INSERT OR IGNORE INTO counts VALUES (?,?,0)', key)
        conn.execute('UPDATE counts SET n=n+1 WHERE day=? AND visitor=?', key)


def report(path, day):
    start = day.isoformat()
    end = (day + dt.timedelta(days=1)).isoformat()
    with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro', uri=True)) as conn:
        since = conn.execute("SELECT value FROM metadata WHERE key='since'").fetchone()[0]
        if since[:10] > start:
            return dict(day=start, since=since, unavailable='before_start')
        conn.execute('BEGIN')
        automatic_since = conn.execute("SELECT value FROM metadata WHERE key='automatic_since'").fetchone()[0]
        anon_day, anon_total = conn.execute("""
            SELECT COALESCE(SUM(CASE WHEN day=? THEN n ELSE 0 END),0),
                   COALESCE(SUM(n),0) FROM anonymous_daily WHERE day < ?
        """, (start,end)).fetchone()
        conn.row_factory = sqlite3.Row
        milestones_since = conn.execute("SELECT value FROM metadata WHERE key='milestones_since'").fetchone()[0]
        try:
            regions = region_report(conn, start, end)
        except sqlite3.Error:
            regions = dict(unavailable='read_error')
        try:
            steps = step_report(conn, start)
        except sqlite3.Error:
            steps = dict(unavailable='read_error')
        try:
            failures = failure_report(conn, start)
        except sqlite3.Error:
            failures = dict(unavailable='read_error')
        local = conn.execute("""
            SELECT COALESCE(SUM(CASE WHEN day=?1 THEN n ELSE 0 END),0) AS today,
                   COALESCE(SUM(CASE WHEN day=?1 THEN daily_first ELSE 0 END),0) AS browsers,
                   COALESCE(SUM(CASE WHEN day=?1 THEN daily_second ELSE 0 END),0) AS repeats,
                   COALESCE(SUM(CASE WHEN day=?1 THEN daily_fourth ELSE 0 END),0) AS fours,
                   COALESCE(SUM(CASE WHEN day=?1 THEN fourth ELSE 0 END),0) AS first_fourth,
                   COALESCE(SUM(CASE WHEN day=?1 THEN mismatched_day ELSE 0 END),0) AS mismatches,
                   COALESCE(SUM(n),0) AS successes, COALESCE(SUM(first),0) AS all_first,
                   COALESCE(SUM(second),0) AS all_second, COALESCE(SUM(fourth),0) AS all_fourth
              FROM milestones WHERE day < ?2
        """,(start,end)).fetchone()
        numbers = conn.execute("""
            WITH totals AS (
              SELECT visitor, SUM(n) AS total,
                     SUM(CASE WHEN day=? THEN n ELSE 0 END) AS today
              FROM counts WHERE day < ? GROUP BY visitor
            )
            SELECT COALESCE(SUM(today),0) AS daily_successes,
                   COUNT(CASE WHEN today>0 THEN 1 END) AS daily_browsers,
                   COUNT(CASE WHEN today>=2 THEN 1 END) AS daily_repeat_browsers,
                   COUNT(CASE WHEN today>=4 THEN 1 END) AS daily_four_plus,
                   COUNT(CASE WHEN total>=4 AND total-today<4 THEN 1 END) AS first_fourth_today,
                   COALESCE(SUM(total),0) AS cumulative_successes,
                   COUNT(*) AS cumulative_browsers,
                   COUNT(CASE WHEN total>=2 THEN 1 END) AS cumulative_repeat_browsers,
                   COUNT(CASE WHEN total>=4 THEN 1 END) AS cumulative_four_plus
            FROM totals
        """, (start,end)).fetchone()
    result = dict(numbers, day=start, since=since, partial_start_day=since[:10]==start,
                  automatic_since=automatic_since, daily_anonymous_successes=anon_day,
                  cumulative_anonymous_successes=anon_total)
    result.update(milestones_since=milestones_since, daily_day_mismatches=local['mismatches'],
                  daily_milestone_successes=local['today'],cumulative_milestone_successes=local['successes'])
    for period, anonymous in [('daily', anon_day), ('cumulative', anon_total)]:
        result[period+'_opt_in_successes'] = result[period+'_successes']
        result[period+'_successes'] += anonymous + result[period+'_milestone_successes']
    for field, column in [('daily_browsers','browsers'),('daily_repeat_browsers','repeats'),
                          ('daily_four_plus','fours'),('first_fourth_today','first_fourth'),
                          ('cumulative_browsers','all_first'),('cumulative_repeat_browsers','all_second'),
                          ('cumulative_four_plus','all_fourth')]:
        result[field] += local[column]
    if 'recorded' in regions:
        regions['uncovered'] = result['daily_successes'] - regions['recorded']
    result['regions'] = regions
    if 'counts' in steps:
        steps['uncovered_successes'] = result['daily_successes'] - steps['counts']['success']
    result['steps'] = steps
    result['failures'] = failures
    browsers = result['cumulative_browsers']
    result['cumulative_four_plus_pct'] = round(100.0*result['cumulative_four_plus']/browsers,2) if browsers else None
    return result


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status):
        self.send_response(status)
        self.send_header('Content-Length','0')
        self.send_header('Cache-Control','no-store')
        self.end_headers()

    def do_POST(self):
        if self.path != '/api/score-success':
            return self.reply(404)
        if self.headers.get('Origin') not in ('https://ordinarymuse.cn','https://www.ordinarymuse.cn'):
            return self.reply(403)
        if self.headers.get_content_type() != 'application/json':
            return self.reply(415)
        try:
            size = int(self.headers.get('Content-Length','0'))
            if not 0 < size <= 160:
                return self.reply(413)
            body = json.loads(self.rfile.read(size).decode('ascii'))
            if not isinstance(body,dict) or not isinstance(body.get('event'),str) or not ID.fullmatch(body['event']):
                return self.reply(400)
            milestones = None
            step = selected = None
            failure = None
            if 'failure' in body:
                if (set(body)!={'event','operation','failure'} or
                        body['operation'] not in OPERATIONS or body['failure'] not in FAILURE_CODES):
                    return self.reply(400)
                failure = (body.pop('operation'),body.pop('failure'))
            elif 'step' in body:
                step = body.pop('step')
                if step not in STEPS or 'selected' not in body:
                    return self.reply(400)
                selected = body.pop('selected')
                if selected is not None:
                    if not isinstance(selected,str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}',selected):
                        return self.reply(400)
                    dt.datetime.strptime(selected,'%Y-%m-%d')
                if step=='select' and selected is None:
                    return self.reply(400)
                if 'visitor' in body or (step!='success' and set(body)!={'event'}):
                    return self.reply(400)
            if set(body)=={'event','day','daily','total'}:
                day, daily, total = body['day'], body['daily'], body['total']
                if (not isinstance(day,str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}',day)
                    or any(type(n) is not int or n not in (0,1,2,4) for n in (daily,total))
                    or (total==1 and daily!=1) or (total==2 and daily not in (1,2))):
                    return self.reply(400)
                dt.datetime.strptime(day,'%Y-%m-%d')
                milestones=(day,daily,total)
            elif set(body)=={'event','visitor'}:
                if not isinstance(body['visitor'],str) or not ID.fullmatch(body['visitor']):
                    return self.reply(400)
            elif set(body)!={'event'}:
                return self.reply(400)
        except ValueError:
            return self.reply(400)
        ua = self.headers.get('User-Agent','')
        if (self.headers.get('X-Real-IP','') in INTERNAL or
                ua.lower().startswith('ordinarymuse-') or TOOLS.search(ua)):
            return self.reply(204)
        try:
            now = dt.datetime.now(CST)
            addresses = self.headers.get_all('X-Real-IP', [])
            region = UNKNOWN
            if failure is None and step in (None,'success') and self.client_address[0] == '127.0.0.1' and len(addresses) == 1:
                region = lookup(getattr(self.server, 'geo_reader', None), addresses[0].strip())
            record(self.server.database, body.get('visitor'), body['event'], now, milestones, region, step, selected, failure)
        except sqlite3.Error:
            return self.reply(503)
        self.reply(204)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--database', type=Path, default=DB)
    parser.add_argument('--geoip-db', type=Path, default=Path(__file__).with_name('city.mmdb'))
    parser.add_argument('--report', choices=['yesterday','today'])
    args = parser.parse_args()
    if args.report:
        day = dt.datetime.now(CST).date() - dt.timedelta(days=int(args.report=='yesterday'))
        print(json.dumps(report(args.database,day)))
    else:
        initialize(args.database)
        with HTTPServer(('127.0.0.1',8791),Handler) as server:
            server.database = args.database
            server.geo_reader = open_reader(args.geoip_db)
            try:
                server.serve_forever()
            finally:
                if server.geo_reader is not None:
                    server.geo_reader.close()
