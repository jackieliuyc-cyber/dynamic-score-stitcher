import test from 'node:test';
import assert from 'node:assert/strict';
import {cropView, zoomAt} from '../dist/crop-editor.js';

test('fit preserves the video aspect in either phone orientation', () => {
  for (const [width,height] of [[366,640],[645,352],[296,372]]) {
    for (const aspect of [16/9,9/16,1,3]) {
      const v = cropView(width,height,aspect,1,500,-500);
      assert.ok(Math.abs(v.w/v.h-aspect)<1e-9);
      assert.ok(Math.abs(v.w-width)<1e-9 || Math.abs(v.h-height)<1e-9);
      assert.ok(v.w<=width+1e-9 && v.h<=height+1e-9);
      assert.ok(Math.abs(v.x)+Math.abs(v.y)<1e-9);
    }
  }
});
test('zoom follows the fingers and keeps the video point under their midpoint', () => {
  const from={x:-65,y:20}, to={x:-18,y:31};
  const v=cropView(300,300,1,2,-25,38);
  for (const factor of [1,1.3,2,5]) {
    const [zoom,x,y]=zoomAt(v,from,to,factor);
    assert.ok(zoom<=4);
    assert.ok(Math.abs((from.x-v.x)/v.zoom-(to.x-x)/zoom)<1e-9);
    assert.ok(Math.abs((from.y-v.y)/v.zoom-(to.y-y)/zoom)<1e-9);
  }
});
test('pan reaches every edge without pushing the video off the screen', () => {
  for (const sign of [-1,1]) {
    const v=cropView(320,640,16/9,9,sign*2000,sign*2000);
    assert.equal(v.zoom,4);
    assert.equal(v.x,sign*480);
    assert.equal(v.y,sign*40);
    const fit=cropView(320,640,16/9,.2,v.x,v.y);
    assert.equal(fit.zoom,1);
    assert.ok(fit.x===0 && fit.y===0);
  }
});
