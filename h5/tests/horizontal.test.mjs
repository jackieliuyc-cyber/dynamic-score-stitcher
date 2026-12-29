import test from 'node:test';
import assert from 'node:assert/strict';
import {ScoreEngine,detectStaves} from '../dist/engine.js';
import {prepareNotation} from '../dist/tone.js';
import {HorizontalScore,horizontalShift} from '../dist/horizontal.js';
function rgba(gray){const out=new Uint8ClampedArray(gray.length*4);for(let i=0;i<gray.length;i++){out[i*4]=out[i*4+1]=out[i*4+2]=gray[i];out[i*4+3]=255;}return out;}
function notation(width=2400){
 const h=260,gray=new Uint8Array(width*h).fill(255),systems=[60,170].map(y=>({y,gap:5,lineCount:6,top:y-30,bottom:y+45,complete:true}));
 for(const s of systems){
   for(let k=0;k<6;k++)for(let x=0;x<width;x++)gray[(s.y+k*5)*width+x]=100;
   for(let bar=0;bar<Math.ceil(width/100);bar++){
     const x=bar*100+12;
     for(let y=s.y;y<=s.y+25;y++)gray[y*width+x]=0;
     for(let yy=0;yy<7;yy++)for(let xx=0;xx<16;xx++)if((xx*11+yy*7+bar*13)%19<7)gray[(s.y-8+yy)*width+x+xx]=0;
     for(let n=0;n<7;n++){const xx=x+20+n*10;if(xx>=width)continue;for(let yy=s.y-12+(bar+n)%7;yy<s.y+32;yy++)gray[yy*width+xx]=0;}
   }
 }
 return {gray,systems,width,h};
}
function viewport(gray,total,w,h,left){const out=new Uint8Array(w*h);for(let y=0;y<h;y++)out.set(gray.subarray(y*total+left,y*total+left+w),y*w);return out;}
test('dark paper becomes light paper and retains both six-line tracks',()=>{
 const {gray,width,h}=notation(640),dark=Uint8Array.from(gray,x=>x===255?24:x===100?64:235);
 const normalized=prepareNotation(rgba(dark),width,h);
 assert.equal(normalized.dark,true);
 const systems=detectStaves(normalized.gray,width,h);
 assert.equal(systems.length,2);assert.ok(systems.every(s=>s.lineCount===6&&s.complete));
 assert.ok(normalized.gray.filter(p=>p>240).length>gray.length*.7);
 assert.equal(prepareNotation(rgba(gray),width,h).dark,false);
});
test('dark five-line scores keep the vertical extraction path',()=>{
 const w=640,h=450,gray=new Uint8Array(w*h).fill(24);
 for(const y of [100,240,365]){
   for(let k=0;k<5;k++)for(let x=25;x<615;x++)gray[(y+k*6)*w+x]=235;
   for(let yy=y-18;yy<y+20;yy++)gray[yy*w+105]=245;
 }
 const engine=new ScoreEngine();engine.add(rgba(gray),w,h,0);
 assert.equal(engine.result().rows.length,3);assert.equal(engine.result().layout,undefined);
});
test('single-pixel horizontal matches preserve an odd jump and a shorter final jump',()=>{
 const {gray,systems,width,h}=notation(),w=640;
 const a=viewport(gray,width,w,h,0),b=viewport(gray,width,w,h,311),c=viewport(gray,width,w,h,527);
 assert.equal(horizontalShift(a,b,w,h,systems).shift,311);
 assert.equal(horizontalShift(b,c,w,h,systems,311).shift,216);
});
test('horizontal wrapping preserves both tracks and every source column in order',()=>{
 const {gray,systems,width,h}=notation(),w=640;
 const engine=new HorizontalScore(viewport(gray,width,w,h,0),w,h,systems,0);
 const offsets=[311,622,933,1244,1555,1760];
 offsets.forEach((left,i)=>engine.add(viewport(gray,width,w,h,left),w,h,i+1));
 assert.equal(engine.length,width);assert.equal(engine.breaks,0);
 const result=engine.result();assert.ok(result.rows.length>3);
 for(let i=0;i<result.rows.length;i++){
   const row=result.rows[i],end=result.rows[i+1]?.position??width;
   for(let y=0;y<row.height;y++)assert.deepEqual(row.pixels.subarray(y*w,y*w+end-row.position),gray.subarray((y+engine.top)*width+row.position,(y+engine.top)*width+end));
 }
});
test('short six-line clips finish during calibration and blank tails do not add rows',()=>{
 const {gray,width,h}=notation(640),engine=new ScoreEngine();
 engine.add(rgba(gray),width,h,0);
 const result=engine.result();assert.equal(result.layout,'horizontal');assert.equal(result.rows.length,1);
 engine.add(rgba(new Uint8Array(width*h).fill(255)),width,h,1);
 assert.equal(engine.result().rows.length,1);assert.equal(engine.result().breaks,0);
});

test('original horizontal export preserves every RGBA byte through wrapping',()=>{
 const {gray,systems,width,h}=notation(),w=640,color=new Uint8ClampedArray(width*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<width;x++){const p=(y*width+x)*4;color.set([gray[y*width+x],x%251,y%251,255],p);}
 function cropColor(left){const a=new Uint8ClampedArray(w*h*4);for(let y=0;y<h;y++)a.set(color.subarray((y*width+left)*4,(y*width+left+w)*4),y*w*4);return a;}
 const engine=new HorizontalScore(viewport(gray,width,w,h,0),w,h,systems,0,{original:cropColor(0),dark:true});
 [311,622,933,1244,1555,1760].forEach((left,i)=>engine.add(viewport(gray,width,w,h,left),w,h,i+1,cropColor(left)));
 const result=engine.result();assert.equal(result.original,true);assert.equal(result.dark,true);assert.equal(engine.length,width);
 for(let i=0;i<result.rows.length;i++){
   const row=result.rows[i],end=result.rows[i+1]?.position??width;assert.equal(row.format,'rgba');assert.equal(row.pixels.length,w*row.height*4);
   for(let y=0;y<row.height;y++)assert.deepEqual(row.pixels.subarray(y*w*4,(y*w+end-row.position)*4),color.subarray(((y+engine.top)*width+row.position)*4,((y+engine.top)*width+end)*4));
 }
});
test('original colors survive short six-line calibration and transferred input reuse',()=>{
 const {gray,width,h}=notation(640),raw=rgba(gray),expected=raw.slice(),engine=new ScoreEngine({appearance:'original'});
 raw[55*width*4+200*4+1]=80;expected.set(raw);
 engine.add(raw,width,h,0);raw.fill(0);
 const result=engine.result();assert.equal(result.original,true);assert.equal(result.rows[0].format,'rgba');
 const first=result.rows[0],top=engine.horizontal.top;
 assert.deepEqual(first.pixels,expected.subarray(top*width*4,(top+first.height)*width*4));
});
test('original five-line rows and title retain source colors without contrast changes',()=>{
 const w=640,h=450,gray=new Uint8Array(w*h).fill(24);
 for(const y of [100,240,365]){for(let k=0;k<5;k++)for(let x=25;x<615;x++)gray[(y+k*6)*w+x]=235;for(let yy=y-18;yy<y+20;yy++)gray[yy*w+105]=245;}
 const raw=rgba(gray);for(let y=8;y<16;y++)for(let x=40;x<200;x++){const p=(y*w+x)*4;raw.set([240,80,130,255],p);}
 const systems=detectStaves(prepareNotation(raw,w,h).gray,w,h),engine=new ScoreEngine({appearance:'original'});engine.add(raw,w,h,0);
 const result=engine.result();assert.equal(result.rows.length,3);assert.equal(result.original,true);
 result.rows.forEach((row,i)=>assert.deepEqual(row.pixels,raw.subarray(systems[i].top*w*4,systems[i].bottom*w*4)));
 assert.equal(result.header.format,'rgba');assert.ok(result.header.pixels.some((p,i)=>i%4===1&&p===80));
});
