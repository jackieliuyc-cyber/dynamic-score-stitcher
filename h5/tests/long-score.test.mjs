import test from 'node:test';
import assert from 'node:assert/strict';
import {ScoreEngine} from '../dist/engine.js';

test('long native scores release raw rows without changing pixels, dimensions, or order',()=>{
 const w=2100,h=380, frame=new Uint8ClampedArray(w*h*4).fill(255);
 for(let i=0;i<5;i++){
  const y=140+16*i;
  for(let x=32;x<w-32;x++)frame.fill(70,(y*w+x)*4,(y*w+x)*4+3);
 }
 const e=new ScoreEngine({appearance:'original'}),cached=new Map();
 for(let i=0;i<18;i++){
  // Independent scenes isolate pixel retention from the scroll detector.
  e.previous=null;e.segment=i;
  frame[(142*w+75)*4]=i;
  const archived=[];
  e.add(frame,w,h,i,archived);
  for(const r of archived)cached.set(r.id,structuredClone(r,{transfer:[r.pixels.buffer]}));
  assert.ok(e.bytes<=12*1024*1024);
  assert.equal(e.bytes,e.rows.reduce((sum,r)=>sum+(r.pixels?.byteLength??0),0));
 }
 const result=e.result();
 assert.ok(cached.size>0);
 assert.equal(result.rows.length,18);
 for(const [i,row] of result.rows.entries()){
   const saved=row.pixels?row:cached.get(row.id);
   assert.equal(saved.id,i+1);
   assert.equal(saved.width,w);
   assert.equal(saved.height,row.height);
   assert.equal(saved.pixels.length,w*row.height*4);
   assert.equal(saved.pixels[((142-39)*w+75)*4],i);
 }
 assert.ok(result.rows.reduce((n,r)=>n+r.width*r.height*4,0)>24*1024*1024);
});
test('a better observation replaces an archived row rather than duplicating it',()=>{
 const w=640,h=220,frame=new Uint8ClampedArray(w*h*4).fill(255);
 for(let i=0;i<5;i++){
   for(let x=20;x<610;x++)frame.fill(60,((90+i*7)*w+x)*4,((90+i*7)*w+x)*4+3);
 }
 const e=new ScoreEngine({appearance:'original'}),archive=[];
 const pos=(92*w+67)*4;
 frame.set([100,130,255,255],pos);
 e.add(frame,w,h,0,archive);
 const row=e.rows[0];
 e.bytes-=row.pixels.byteLength;
 row.pixels=null;
 frame.set([240,240,240,255],pos);
 e.add(frame,w,h,1,archive);
 assert.equal(e.rows.length,1);
 assert.equal(row.time,1);
 assert.ok(row.pixels);
 assert.equal(e.bytes,row.pixels.byteLength);
});
