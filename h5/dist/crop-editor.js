// View offsets are in screen pixels. The crop stays in normalized video coordinates.
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const limit = (size, space) => Math.max(0, (size - space) / 2);

export function cropView(width, height, aspect, zoom, x, y) {
  zoom = clamp(zoom, 1, 4);
  const w = Math.min(width, height * aspect) * zoom, h = w / aspect;
  const dx = limit(w, width), dy = limit(h, height);
  return {w, h, zoom, x:clamp(x, -dx, dx), y:clamp(y, -dy, dy)};
}

export function zoomAt(view, from, to, ratio) {
  const zoom = clamp(view.zoom * ratio, 1, 4);
  return [zoom, to.x + (view.x - from.x) * zoom / view.zoom,
    to.y + (view.y - from.y) * zoom / view.zoom];
}

export function openCropEditor({original, cancelDrag, setCrop, redraw}) {
  const $ = id => document.getElementById(id);
  const dialog = $('crop-editor'), stage = $('crop-stage'), wrap = $('video-wrap');
  const video = $('video'), aspect = video.videoWidth / video.videoHeight;
  const placeholder = document.createElement('div');
  placeholder.style.height = wrap.getBoundingClientRect().height + 'px';
  wrap.before(placeholder);
  stage.append(wrap);
  const root = document.documentElement, oldOverflow = root.style.overflow;
  root.style.overflow = 'hidden';
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute('open','');
  const pointers = new Map();
  let view, gesture, pan = false;
  const center = {x:0, y:0};
  function render(zoom, x, y) {
    const next = cropView(stage.clientWidth - 24, stage.clientHeight - 24, aspect, zoom, x, y);
    const resized = next.w !== view?.w || next.h !== view?.h;
    view = next;
    wrap.style.width = view.w + 'px';
    wrap.style.height = view.h + 'px';
    wrap.style.transform = 'translate(' + (view.x-view.w/2) + 'px,' + (view.y-view.h/2) + 'px)';
    $('crop-scale').textContent = Math.round(view.zoom * 100) + '%';
    $('crop-minus').disabled = view.zoom <= 1;
    $('crop-plus').disabled = view.zoom >= 4;
    if (view.zoom === 1 && pan) setPan(false);
    $('crop-pan').disabled = view.zoom === 1;
    if (resized) redraw();
  }
  function setPan(on) {
    pan = on;
    stage.classList.toggle('panning', pan);
    $('crop-pan').setAttribute('aria-pressed', String(pan));
    $('crop-pan').textContent = pan ? '返回框选' : '移动画面';
    $('crop-tip').textContent = pan ? '单指拖动画面，点「返回框选」继续调整' : '从边框内侧拖动调框，双指缩放或移动画面';
  }
  function position() {
    const [a,b=a] = pointers.values();
    const r = stage.getBoundingClientRect();
    return {x:(a.x+b.x-r.width)/2-r.left, y:(a.y+b.y-r.height)/2-r.top,
      distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  function start(e) {
    if (e.button > 0 || pointers.size >= 2) { e.stopPropagation(); return; }
    pointers.set(e.pointerId, {x:e.clientX,y:e.clientY});
    if (pointers.size === 1 && !pan && e.target === $('overlay')) return;
    // A second finger turns a tentative handle drag into a pinch.
    cancelDrag();
    e.stopPropagation();
    stage.setPointerCapture(e.pointerId);
    gesture = {view, start:position()};
  }
  function move(e) {
    if (!pointers.has(e.pointerId) || !gesture) return;
    e.stopPropagation();
    pointers.set(e.pointerId, {x:e.clientX,y:e.clientY});
    const now = position();
    render(...zoomAt(gesture.view, gesture.start, now, now.distance/gesture.start.distance));
  }
  function end(e) {
    if (!pointers.delete(e.pointerId) || !gesture) return;
    e.stopPropagation();
    gesture = pointers.size ? {view, start:position()} : null;
  }
  const listeners = {pointerdown:start, pointermove:move, pointerup:end, pointercancel:end, lostpointercapture:end};
  for (const [name, fn] of Object.entries(listeners)) stage.addEventListener(name, fn, true);
  function resize() {
    cancelDrag();
    pointers.clear();
    gesture = null;
    render(view.zoom, view.x, view.y);
  }
  function close(save) {
    observer.disconnect();
    for (const [name, fn] of Object.entries(listeners)) stage.removeEventListener(name, fn, true);
    cancelDrag();
    if (!save) setCrop(original);
    wrap.style.width = wrap.style.height = wrap.style.transform = '';
    placeholder.replaceWith(wrap);
    root.style.overflow = oldOverflow;
    if (dialog.close) dialog.close();
    else dialog.removeAttribute('open');
    $('crop-expand').focus({preventScroll:true});
    redraw();
  }
  dialog.oncancel = e => { e.preventDefault(); close(false); };
  $('crop-cancel').onclick = () => close(false);
  $('crop-done').onclick = () => close(true);
  $('crop-pan').onclick = () => setPan(!pan);
  $('crop-fit').onclick = () => render(1,0,0);
  $('crop-all').onclick = () => { cancelDrag(); setCrop([0,0,1,1]); render(1,0,0); redraw(); };
  for (const [id, factor] of [['crop-minus',1/1.5],['crop-plus',1.5]]) {
    $(id).onclick = () => render(...zoomAt(view, center, center, factor));
  }
  setPan(false);
  render(1,0,0);
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
}
