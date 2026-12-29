import test from 'node:test';
import assert from 'node:assert/strict';
import {capturePlan} from '../dist/input.js';
import {planPages} from '../dist/engine.js';

test('native output uses integer source bounds with no resampling for the band recording',()=>{
 const crop=[145/2622,115/1206,2465/2622,915/1206];
 const plan=capturePlan(2622,1206,crop,'original');
 assert.deepEqual(plan,{x:145,y:115,sourceWidth:2320,sourceHeight:800,width:2320,height:800,limited:false});
 const hd=capturePlan(2622,1206,crop,'1920');assert.equal(hd.width,1920);assert.equal(hd.height,662);
});
test('quality presets never upscale low resolution and cap large or portrait frames',()=>{
 for(const quality of ['720','960','1280','1920','original']){
  const small=capturePlan(640,360,[0,0,1,1],quality);assert.equal(small.width,640);assert.equal(small.height,360);
  for(const [w,h] of [[3840,2160],[2160,3840],[8000,8000],[7680,4320]]){
   const plan=capturePlan(w,h,[0,0,1,1],quality);
   assert.ok(plan.width<=2560&&plan.height<=2560);assert.ok(plan.width*plan.height<=4000000);
   assert.ok(Math.abs(plan.width/plan.height-w/h)<.005);
   if(quality==='original')assert.equal(plan.limited,true);
  }
 }
});
test('high-resolution pagination preserves all whole systems and source pixel widths',()=>{
 for(const [width,height] of [[1920,662],[2320,800],[2560,1562]]){
  const rows=Array.from({length:12},(_,i)=>({id:i,width,height}));const pages=planPages(rows,width);
  assert.deepEqual(pages.flat(),rows);assert.ok(pages.length>=4);
  for(const page of pages){const h=150+page.reduce((n,r)=>n+r.height+16,0);assert.ok((width+40)*h<=4500000);}
 }
 assert.throws(()=>planPages([{width:2560,height:2000}],2560),/单组谱面过大/);
});
