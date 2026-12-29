import test from 'node:test';
import assert from 'node:assert/strict';
import {detectPiano} from '../dist/piano.js';
import {ScoreEngine} from '../dist/engine.js';

// Abstract registration marks on two ruled bands. No visitor images in tests.
const w=480,h=600;
function frame(left=0,rise=-22,count=2,lines=5){
  const raw=new Uint8ClampedArray(w*h*4);
  for(let x=0;x<w;x++){
    const offset=Math.round((x/w-.5)*rise);
    for(let y=0;y<h;y++){
      const p=(y*w+x)*4;
      const v=85+Math.round(80*Math.sin(Math.PI*x/w));
      raw.set([v,v*.55,36,255],p);
    }
    const col=left+x;
    const paint=y=>raw.set([15,10,7,255],((y+offset)*w+x)*4);
    for(let k=0;k<count;k++){
      const top=184+k*116;
      for(let i=0;i<lines;i++)paint(top+i*8);
      const id=Math.floor(col/39)+k*17;
      const center=top-25+(id*17%72);
      if(col%39<4+id%10)for(let y=center;y<center+12;y++)paint(y);
    }
    if(col%189<2)for(let y=184;y<=332;y++)paint(y);
  }
  return raw;
}
test('sloping grand staff works in either direction and keeps both hands together',()=>{
  for(const rise of [-22,33]){
    const a=frame(0,rise);
    const model=detectPiano(a,w,h);
    assert.ok(Math.abs(model.rise-rise)<1.5);
    const e=new ScoreEngine({appearance:'original'});
    e.add(a,w,h,0);
    const result=e.result();
    assert.ok(result.piano);assert.equal(result.rows.length,1);
    const row=result.rows[0];
    assert.equal(row.format,'rgba');
    for(const y of [184,300])for(let i=0;i<5;i++){
      let hits=0;
      for(let x=0;x<w;x++)if(row.pixels[((y+i*8-e.piano.top)*w+x)*4]<85)hits++;
      assert.ok(hits>w*.92);
    }
  }
});
test('overlaps, pauses, transient blank frame, final short shift, and PNG archive',()=>{
  const e=new ScoreEngine(),archive=[];
  for(const dx of [0,99,99,223,390,510,690,753,810,888,1050,1063]){
    e.add(frame(dx),w,h,dx,archive);
    if(dx===223)e.add(new Uint8ClampedArray(w*h*4),w,h,dx+.5,archive);
  }
  const r=e.result();
  assert.equal(e.piano.position,1063+w);
  assert.equal(r.breaks,0);
  assert.ok(archive.length>=2);
  assert.equal(r.rows.length,archive.length+1);
  assert.equal(r.rows[0].pixels,null);
  assert.equal(r.rows.at(-1).format,'gray');
  assert.equal(r.rows.at(-1).pixels.length,w*e.piano.h);
  assert.ok(r.warnings.some(x=>x.includes('跳过')));
});
test('flat scores, isolated staff, six-line tracks and blanks do not activate piano',()=>{
  for(const a of [frame(0,0),frame(0,-22,1),frame(0,-22,2,6),new Uint8ClampedArray(w*h*4)])
    assert.equal(detectPiano(a,w,h),null);
});
