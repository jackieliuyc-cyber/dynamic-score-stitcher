export const cropHandles = [
  ['nw', 0, 0], ['n', .5, 0], ['ne', 1, 0], ['e', 1, .5],
  ['se', 1, 1], ['s', .5, 1], ['sw', 0, 1], ['w', 0, .5],
];

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function cropAction(crop, point, width, height, radius = 18) {
  const [left, top, right, bottom] = crop;
  const [x, y] = point;
  let closest = radius;
  let action = null;
  for (const [handle, fx, fy] of cropHandles) {
    const distance = Math.hypot((x - left - (right - left) * fx) * width,
      (y - top - (bottom - top) * fy) * height);
    if (distance <= closest) {
      closest = distance;
      action = handle;
    }
  }
  if (action) return action;
  if (y >= top && y <= bottom) {
    if (Math.abs(x - left) * width <= radius) return 'w';
    if (Math.abs(x - right) * width <= radius) return 'e';
  }
  if (x >= left && x <= right) {
    if (Math.abs(y - top) * height <= radius) return 'n';
    if (Math.abs(y - bottom) * height <= radius) return 's';
  }
  return x >= left && x <= right && y >= top && y <= bottom ? 'move' : 'draw';
}

export function adjustCrop(original, start, point, action) {
  const [left, top, right, bottom] = original;
  const dx = point[0] - start[0], dy = point[1] - start[1];
  if (action === 'draw') {
    return [Math.min(start[0], point[0]), Math.min(start[1], point[1]),
      Math.max(start[0], point[0]), Math.max(start[1], point[1])];
  }
  if (action === 'move') {
    const x = clamp(dx, -left, 1 - right), y = clamp(dy, -top, 1 - bottom);
    return [left + x, top + y, right + x, bottom + y];
  }
  return [
    action.includes('w') ? clamp(left + dx, 0, right - .2) : left,
    action.includes('n') ? clamp(top + dy, 0, bottom - .12) : top,
    action.includes('e') ? clamp(right + dx, left + .2, 1) : right,
    action.includes('s') ? clamp(bottom + dy, top + .12, 1) : bottom,
  ];
}

export function cropCursor(action) {
  if (action === 'move') return 'move';
  if (action === 'draw') return 'crosshair';
  return action + '-resize';
}
