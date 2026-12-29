import test from 'node:test';
import assert from 'node:assert/strict';
import {planPages,parsePageRows,pageHeight} from '../dist/engine.js';
const row=(id,height=120,width=960)=>({id,height,width});
test('custom pages preserve all selected rows and order, with a shorter last page',()=>{
 const rows=[9,3,8,12,6,4,2].map(id=>row(id));
 const pages=planPages(rows,960,undefined,undefined,4);
 assert.deepEqual(pages.map(p=>p.length),[4,3]);assert.deepEqual(pages.flat(),rows);
});
test('only the original title takes one slot on the first page',()=>{
 const rows=[{...row(0,200),isHeader:true},...Array.from({length:8},(_,i)=>row(i+1))];
 const pages=planPages(rows,960,undefined,undefined,5);
 assert.deepEqual(pages.map(p=>p.filter(r=>!r.isHeader).length),[4,4]);
 assert.equal(pages[0][0],rows[0]);assert.deepEqual(pages.flat(),rows);
});
test('a multi-staff group is never split, memory safety may produce fewer rows',()=>{
 const rows=Array.from({length:9},(_,i)=>row(i,500,2560));
 const pages=planPages(rows,2560,4500000,7800,6);
 assert.deepEqual(pages.flat(),rows);
 for(const p of pages){assert.ok(p.length<=6);assert.ok(pageHeight(p)*2600<=4500000);}

});
test('blank auto mode and custom validation reject invalid input',()=>{
 assert.equal(parsePageRows(''),0);assert.equal(parsePageRows('   '),0);
 for(const n of [2,4,50])assert.equal(parsePageRows(String(n)),n);
 for(const s of ['0','1','-1','51','1.5','abc','1e1','Infinity'])assert.throws(()=>parsePageRows(s),/整数/);
 assert.throws(()=>planPages([row(1)],960,undefined,undefined,1.5),/无效/);
 const rows=Array.from({length:100},(_,i)=>row(i));
 assert.deepEqual(planPages(rows,960),planPages(rows,960,undefined,undefined,0));
 assert.deepEqual(planPages(rows,960).flat(),rows);
 assert.deepEqual(planPages([],960),[]);
});

test('12 rows per page: the footer never costs a slot, source title costs one',()=>{
 const rows=Array.from({length:25},(_,i)=>row(i+1));
 for(const header of [[],[{...row(0),isHeader:true}]]){
   const pages=planPages([...header,...rows],960,undefined,undefined,12);
   assert.deepEqual(pages.map(p=>p.filter(r=>!r.isHeader).length),header.length?[11,12,2]:[12,12,1]);
   assert.equal(pageHeight(pages[0]),20+12*(120+16)+40);
   assert.deepEqual(pages.flat(),[...header,...rows]);
 }
 assert.throws(()=>planPages([row(1,6000,2560)],2560,4500000),/单组谱面过大/);
});
