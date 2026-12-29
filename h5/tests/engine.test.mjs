import test from 'node:test';import assert from 'node:assert/strict';
import {ScoreEngine,detectStaves,estimateScroll,planPages,pageHeight} from '../dist/engine.js';
function paper(rows=8){const w=640,h=1200,a=new Uint8Array(w*h).fill(250);for(let r=0;r<rows;r++){const y=130+r*110;for(let k=0;k<5;k++)for(let x=20;x<620;x++)a[(y+k*6)*w+x]=60;for(let x=45;x<610;x+=40){for(let yy=y-17;yy<y+20;yy++)a[yy*w+x]=0;for(let yy=y+15;yy<y+20;yy++)for(let xx=x-4;xx<x+2;xx++)a[yy*w+xx]=0;}for(let yy=y-20;yy<y-13;yy++)for(let x=20;x<24+r;x++)a[yy*w+x]=0;}return {a,w,h};}
function rgba(gray){const a=new Uint8ClampedArray(gray.length*4);for(let i=0;i<gray.length;i++){a[i*4]=a[i*4+1]=a[i*4+2]=gray[i];a[i*4+3]=255;}return a;}
test('five-line systems and complete margins',()=>{const {a,w}=paper();const rows=detectStaves(a.slice(0,w*450),w,450).filter(s=>s.complete);assert.equal(rows.length,3);assert.equal(rows[0].gap,6);});
test('repeated grooves align to the actual forward scroll',()=>{const {a,w}=paper();const x=a.slice(0,w*450),y=a.slice(w*65,w*515);assert.equal(estimateScroll(x,y,w,450,detectStaves(x,w,450),detectStaves(y,w,450)),65);});
test('full stream retains all eight repeated score rows',()=>{const {a,w}=paper(),e=new ScoreEngine();for(let offset=0;offset<=660;offset+=55){const frame=rgba(a.slice(offset*w,(offset+450)*w));e.add(frame,w,450,offset/55);}const r=e.result();assert.equal(r.rows.length,8);assert.equal(r.breaks,0);assert.ok(r.rows.every(row=>row.pixels.length===row.width*row.height));});
test('no notation gives an actionable error',()=>{const e=new ScoreEngine();e.add(rgba(new Uint8Array(640*450).fill(255)),640,450,0);assert.throws(()=>e.result(),/五线谱/);});
test('long scores split within mobile canvas budget',()=>{const rows=Array.from({length:100},(_,i)=>({id:i,height:120,width:960}));const pages=planPages(rows,960);assert.ok(pages.length>1);assert.deepEqual(pages.flat(),rows);for(const p of pages){const h=pageHeight(p);assert.ok(h<=7800);assert.ok(h*1000<=6500000);}});

test('short meter-change row and final bar survive alongside full-width staves',()=>{
 const w=960,h=540,a=new Uint8Array(w*h).fill(250),ys=[100,240,380];
 for(let index=0;index<ys.length;index++){
  const right=index===0?930:500;
  for(let line=0;line<5;line++)for(let x=25;x<right;x++)a[(ys[index]+line*7)*w+x]=55;
  // A distinct stem in each row prevents an accidental identical-row assertion.
  for(let y=ys[index]-20;y<ys[index]+20;y++)a[y*w+100+index*30]=0;
 }
 const staves=detectStaves(a,w,h).filter(row=>row.complete);assert.deepEqual(staves.map(row=>row.y),ys);
 const engine=new ScoreEngine();engine.add(rgba(a),w,h,0);engine.add(rgba(a),w,h,1);
 const result=engine.result();assert.equal(result.rows.length,3);assert.deepEqual(result.rows.map(row=>row.position),ys);
 assert.ok(result.rows[2].pixels.some(pixel=>pixel<100));
});
test('short beams with four lines or unequal spacing do not become a staff',()=>{
 const w=960,h=540,a=new Uint8Array(w*h).fill(250);
 for(const y of [100,107,114,121,240,247,254,270,277])for(let x=25;x<500;x++)a[y*w+x]=50;
 assert.equal(detectStaves(a,w,h).length,0);
});

test('dense disconnected beams do not merge into the first staff line',()=>{
 const w=640,h=240,gray=new Uint8Array(w*h).fill(255);
 for(let k=0;k<5;k++)for(let x=25;x<615;x++)gray[(80+k*6)*w+x]=45;
 for(let y=74;y<80;y++)for(let x=30;x<610;x++)if(x%40<27)gray[y*w+x]=20;
 const systems=detectStaves(gray,w,h).filter(row=>row.complete);
 assert.equal(systems.length,1);assert.equal(systems[0].y,80);
 const engine=new ScoreEngine();engine.add(rgba(gray),w,h,0);
 assert.equal(engine.result().rows.length,1);
});

test('edge rows with clear notation are retained, while clipped ink stays incomplete',()=>{
 const w=640,h=180,gray=new Uint8Array(w*h).fill(255);
 // Black video sidebars must not count as cropped musical notation.
 for(let y=0;y<h;y++)for(let x=0;x<35;x++){gray[y*w+x]=0;gray[y*w+w-x-1]=0;}
 for(const first of [34,140]) {
   for(let k=0;k<5;k++)for(let x=50;x<590;x++)gray[(first+k*6)*w+x]=40;
   for(let y=first-25;y<first+30;y++)gray[y*w+100]=20;
 }
 let systems=detectStaves(gray,w,h);
 assert.equal(systems.length,2);assert.ok(systems.every(row=>row.complete));
 assert.equal(systems[0].top,0);assert.equal(systems[1].bottom,h);
 const engine=new ScoreEngine();engine.add(rgba(gray),w,h,0);
 assert.equal(engine.result().rows.length,2);
 for(let y=0;y<10;y++)gray[y*w+100]=20;
 for(let y=170;y<h;y++)gray[y*w+100]=20;
 systems=detectStaves(gray,w,h);
 assert.ok(systems.every(row=>!row.complete));
});

test('black sidebars do not make unrelated pages align as repeated rows',()=>{
 const inner=paper(3),w=960,h=450;
 const frames=[0,1].map(page=>{
   const gray=new Uint8Array(w*h);
   for(let y=0;y<h;y++)gray.set(inner.a.subarray(y*inner.w,(y+1)*inner.w),y*w+160);
   for(let row=0;row<3;row++){
     const y=130+row*110;
     // Distinct labels and note clusters on each page, with identical staff positions.
     for(let yy=y-24;yy<y-8;yy++)for(let x=180;x<204;x++)gray[yy*w+x]=page?(x%6<3?0:250):(yy%6<3?0:250);
     for(let yy=y-14;yy<y-2;yy++)for(let x=220;x<760;x++)if((x+(page?19:0))%43<8)gray[yy*w+x]=page?15:210;
   }
   return gray;
 });
 const systems=frames.map(frame=>detectStaves(frame,w,h));
 assert.equal(estimateScroll(...frames,w,h,...systems),null);
 const engine=new ScoreEngine();frames.forEach((frame,i)=>engine.add(rgba(frame),w,h,i));
 assert.equal(engine.result().rows.length,6);assert.equal(engine.result().breaks,1);
});

test('close score rows retain high cymbal marks and tuplets above the next staff',()=>{
 const w=640,h=240,gray=new Uint8Array(w*h).fill(250);
 for(let y=0;y<h;y++)for(let x=0;x<30;x++){gray[y*w+x]=0;gray[y*w+w-x-1]=0;}
 for(const first of [70,150])for(let k=0;k<5;k++)for(let x=40;x<600;x++)gray[(first+k*6)*w+x]=45;
 // The old midpoint at y=122 cuts these disconnected marks in half.
 for(const left of [280,530])for(let y=118;y<125;y++)for(let x=left;x<left+6;x++)
   if(y===118||y===124||x===left||x===left+5)gray[y*w+x]=30;
 const systems=detectStaves(gray,w,h);
 assert.equal(systems.length,2);assert.ok(systems.every(s=>s.complete));
 assert.ok(systems[1].top<=116,'leave background above the complete marks');
 const engine=new ScoreEngine({appearance:'original'}),frame=rgba(gray);engine.add(frame,w,h,0);
 const row=engine.result().rows[1],top=systems[1].top;
 for(let y=118;y<125;y++)for(const left of [280,530])for(let x=left;x<left+6;x++)
   assert.equal(row.pixels[((y-top)*w+x)*4],gray[y*w+x]);
});

test('without a blank gutter, keep overlapping margins instead of cutting notation',()=>{
 const w=640,h=240,gray=new Uint8Array(w*h).fill(250);
 for(const first of [70,150])for(let k=0;k<5;k++)for(let x=30;x<610;x++)gray[(first+k*6)*w+x]=45;
 for(let y=110;y<128;y++)for(let x=280;x<284;x++)gray[y*w+x]=20;
 const systems=detectStaves(gray,w,h);
 assert.equal(systems.length,2);
 assert.equal(systems[0].bottom,117);assert.equal(systems[1].top,112);
});

test('a separator between closely stacked staves never cuts through a staff line',()=>{
 const w=640,h=220,gray=new Uint8Array(w*h).fill(250);
 for(const first of [70,110])for(let k=0;k<5;k++)for(let x=30;x<610;x++)gray[(first+k*6)*w+x]=45;
 const systems=detectStaves(gray,w,h);
 assert.equal(systems.length,2);
 assert.ok(systems[0].bottom>94);assert.ok(systems[1].top<110);
});

test('single-row strip retains section labels and disconnected hi-hat symbols above 6.3 spaces',()=>{
 const w=960,h=140,gray=new Uint8Array(w*h).fill(248);
 for(let i=0;i<5;i++)gray.fill(60,(72+i*8)*w+40,(72+i*8)*w+920);
 const staff=()=>detectStaves(gray,w,h)[0];
 assert.equal(staff().top,22);
 // An isolated plus above the normal crop, with no connecting stem.
 for(let y=8;y<=16;y++)gray[y*w+372]=20;
 gray.fill(20,12*w+368,12*w+377);
 assert.ok(staff().top<=5);
 // Boxed label overlapping the normal crop. The dense performance strip must stay out.
 for(let y=10;y<=35;y++)for(let x=53;x<=110;x++)
   if(y===10||y===35||x===53||x===110)gray[y*w+x]=20;
 gray.fill(40,0,5*w);
 const s=staff();
 assert.ok(s.complete && s.top>=5 && s.top<=7);
 const engine=new ScoreEngine({appearance:'original'});
 engine.add(rgba(gray),w,h,0);
 const row=engine.result().rows[0];
 for(const [x,y] of [[372,8],[368,12],[53,10],[110,35]])
   assert.equal(row.pixels[((y-s.top)*w+x)*4],20);
});
test('extra headroom does not take notes from the preceding staff',()=>{
 const w=640,h=300,gray=new Uint8Array(w*h).fill(250);
 for(const y of [72,165])for(let i=0;i<5;i++)gray.fill(60,(y+i*6)*w+20,(y+i*6)*w+620);
 for(let y=100;y<118;y++)gray[y*w+230]=20;
 const [first,second]=detectStaves(gray,w,h);
 assert.ok(first.bottom>117 && second.top>=first.bottom);
 assert.equal(second.top,127);
});

test('a new single-row rest with a shifted staff and changed label is not merged',()=>{
 const w=960,h=136;
 function rest(left,label,cursor){
   const a=new Uint8Array(w*h).fill(250);
   for(let k=0;k<5;k++)a.fill(65,(70+7*k)*w+left,(70+7*k)*w+left+870);
   for(let y=28;y<45;y++)for(let x=left+15;x<left+15+label;x++)a[y*w+x]=50;
   for(let y=51;y<120;y++)for(let x=cursor;x<cursor+20;x++)a[y*w+x]=Math.min(205,a[y*w+x]);
   return a;
 }
 const original=rest(40,60,100);
 const scroll=b=>estimateScroll(original,b,w,h,detectStaves(original,w,h),detectStaves(b,w,h));
 assert.equal(scroll(rest(64,3,230)),null);
 assert.equal(scroll(rest(40,60,440)),0);
 assert.equal(scroll(rest(42,60,300)),0);
 const engine=new ScoreEngine();
 for(const [time,frame] of [original,rest(40,60,150),rest(64,3,230),rest(64,3,255)].entries())
   engine.add(rgba(frame),w,h,time);
 assert.equal(engine.result().rows.length,2);
});
