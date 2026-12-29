const form = document.getElementById('wish-form');
const title = document.getElementById('wish-title');
const detail = document.getElementById('wish-detail');
const submitStatus = document.getElementById('submit-status');
const poolStatus = document.getElementById('pool-status');
const list = document.getElementById('wish-list');
const sort = document.getElementById('wish-sort');
const more = document.getElementById('load-more');
const retry = document.getElementById('retry');
const api = new URL('./api/wishes', location.href);
let visitor;
try { visitor = localStorage.getItem('ordinarymuse-wish-visitor'); } catch {}
if (!/^[a-f0-9]{32}$/.test(visitor || '')) {
  visitor = [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
  try { localStorage.setItem('ordinarymuse-wish-visitor', visitor); } catch {}
}
let next = null;
let loading = false;
let submitting = false;
const states = {open: '收集中', planned: '计划中', doing: '开发中', done: '已实现'};
function status(el, text, state = '') { el.textContent = text; el.dataset.state = state; }
async function request(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {...options, signal: controller.signal, headers: {'X-Wish-Visitor': visitor, ...options.headers}});
    if (!response.ok) throw Object.assign(new Error('request_failed'), {status: response.status});
    return await response.json();
  } finally { clearTimeout(timer); }
}
function renderWish(wish) {
  const card = document.createElement('article'); card.className = 'wish';
  const head = document.createElement('div'); head.className = 'wish-head';
  const badge = document.createElement('span'); badge.className = 'badge'; badge.dataset.state = wish.status;
  badge.textContent = states[wish.status] || '收集中';
  const time = document.createElement('time'); time.dateTime = wish.submitted_at;
  time.textContent = new Date(wish.submitted_at).toLocaleDateString('zh-CN');
  head.append(badge, time);
  const heading = document.createElement('h3'); heading.textContent = wish.title;
  const desc = document.createElement('p'); desc.className = 'wish-detail'; desc.textContent = wish.detail;
  const button = document.createElement('button'); button.type = 'button'; button.className = 'vote';
  let voted = Boolean(wish.voted);
  const update = count => { button.setAttribute('aria-pressed', String(voted)); button.textContent = `${voted ? '♥ 已支持' : '♡ 我也想要'} · ${count}`; button.setAttribute('aria-label', `${wish.title}：${voted ? '取消支持' : '支持'}，${count} 人支持`); };
  update(wish.votes);
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const data = await request(`${api.href}/${wish.id}/vote`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({visitor, enabled: !voted})});
      voted = data.voted; update(data.votes); status(poolStatus, voted ? '已支持这个愿望。' : '已取消支持。');
    } catch (error) { status(poolStatus, error.status === 429 ? '操作较频繁，请稍后再试。' : '点赞未保存，请稍后重试。', 'error'); }
    finally { button.disabled = false; }
  });
  card.append(head, heading, desc, button); list.append(card);
}
async function load(append = false) {
  if (loading) return;
  loading = true; more.disabled = true; sort.disabled = true; retry.hidden = true;
  status(poolStatus, '正在捞起大家的愿望…');
  try {
    const url = new URL(api); url.searchParams.set('sort', sort.value); url.searchParams.set('offset', append ? next || 0 : 0);
    const data = await request(url);
    if (!Array.isArray(data.items)) throw new Error('invalid_response');
    if (!append) list.replaceChildren();
    data.items.forEach(renderWish); next = data.next_offset; more.hidden = next === null;
    if (!append && !data.items.length) {
      const empty = document.createElement('div'); empty.className = 'empty';
      const strong = document.createElement('strong'); strong.textContent = '第一颗愿望，等你放进来。';
      const text = document.createElement('p'); text.textContent = '审核通过的愿望会展示在这里。'; empty.append(strong, text); list.append(empty);
    }
    status(poolStatus, '');
  } catch {
    status(poolStatus, '愿望列表暂时没能加载，请重试。', 'error'); retry.hidden = false;
  } finally { loading = false; more.disabled = false; sort.disabled = false; }
}
form.addEventListener('submit', async event => {
  event.preventDefault(); if (submitting || !form.reportValidity()) return;
  const cleanTitle = title.value.trim();
  if (cleanTitle.length < 2) { status(submitStatus, '请写一个至少 2 字的愿望标题。', 'error'); title.focus({preventScroll: true}); return; }
  submitting = true; const button = form.querySelector('button[type=submit]'); button.disabled = true; title.readOnly = detail.readOnly = true;
  status(submitStatus, '正在放入许愿池…');
  try {
    const data = await request(api, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({title: cleanTitle, detail: detail.value.trim(), visitor})});
    if (data.result !== 'pending') throw new Error('invalid_response');
    title.value = detail.value = ''; status(submitStatus, '愿望已收到，等待审核后展示。谢谢你的想法！', 'success');
  } catch (error) { status(submitStatus, error.status === 429 ? '今天提交得有点多，请明天再来。内容已保留。' : '愿望暂时没能保存，内容已保留，请稍后重试。', 'error'); }
  finally { button.disabled = false; title.readOnly = detail.readOnly = false; submitting = false; }
});
form.querySelector('button[type=submit]').disabled = false;
more.addEventListener('click', () => load(true)); retry.addEventListener('click', () => load(Boolean(list.querySelector('.wish')) && next !== null)); sort.addEventListener('change', () => load());
load();
