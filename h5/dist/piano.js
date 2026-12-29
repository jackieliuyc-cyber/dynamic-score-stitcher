// A pair of sloping five-line staves, with dark ink on unevenly lit paper.
// Project only thin vertical contrast peaks. The backdrop, titles and keys
// should not vote for a direction just because they cover a large area.
function ridges(rgba,w,h){
  const rows=[],cols=[],weights=[];
  const step=Math.max(1,Math.round(w/144)),d=Math.max(2,Math.min(8,Math.round(w/220)));
  let count=0;
  for(let x=step;x<w-step;x+=step){
    count++;
    for(let y=d,p=(y*w+x)*4;y<h-d;y++,p+=4*w){
      const v=rgba[p],depth=Math.min(rgba[p-4*d*w],rgba[p+4*d*w])-v;
      if(depth<10||v>rgba[p-4*w]||v>=rgba[p+4*w])continue;
      cols.push(x/w-.5);rows.push(y);weights.push(Math.min(1,depth/40));
    }
  }
  const profile=new Float32Array(h);
  return rise=>{
    profile.fill(0);
    for(let k=0;k<rows.length;k++){
      const y=Math.round(rows[k]-rise*cols[k]);
      if(y>=0&&y<h)profile[y]+=weights[k];
    }
    const peaks=[];
    for(let y=2;y<h-2;y++){
      const score=(profile[y]+.6*(profile[y-1]+profile[y+1]))/count;
      if(score<.23||profile[y]<profile[y-1]||profile[y]<=profile[y+1])continue;
      const center=y+(profile[y+1]-profile[y-1])/(profile[y-1]+profile[y]+profile[y+1]);
      peaks.push({y:center,score});
    }
    return peaks;
  };
}

function fiveLines(peaks,w,h){
  const groups=[];
  if(peaks.length>100)return groups;
  for(let i=0;i<peaks.length;i++)for(let j=i+4;j<peaks.length;j++){
    const a=peaks[i],gap=(peaks[j].y-a.y)/4;
    if(gap>Math.min(w/22,h/11))break;
    if(gap<3)continue;
    let score=a.score+peaks[j].score,ok=true;
    for(let k=1;k<4;k++){
      const found=peaks.slice(i+1,j).find(p=>Math.abs(p.y-a.y-k*gap)<Math.max(1.2,gap*.1));
      if(!found){ok=false;break;}
      score+=found.score;
    }
    if(ok){
      const extra=peaks.some(p=>p.score>score*.12&&(Math.abs(p.y-(a.y-gap))<gap*.12||Math.abs(p.y-(a.y+5*gap))<gap*.12));
      groups.push({y:a.y,gap,score,extra});
    }
  }
  return groups;
}

export function detectPiano(rgba,w,h){
  const project=ridges(rgba,w,h);
  let best=null;
  function evaluate(rise){
    const groups=fiveLines(project(rise),w,h);
    for(const upper of groups)for(const lower of groups){
      const gap=(upper.gap+lower.gap)/2;
      const separation=(lower.y-upper.y)/gap;
      if(separation<7||separation>23||Math.abs(upper.gap-lower.gap)>gap*.12)continue;
      const score=upper.score+lower.score;
      if(score>3.5&&score>(best?.score||0))best={rise,upper,lower,gap,score};
    }
  }
  const max=Math.ceil(.16*w);
  for(let rise=-max;rise<=max;rise+=2)evaluate(rise);
  if(!best)return null;
  const center=best.rise;
  for(let i=-7;i<=7;i++)evaluate(center+i/4);
  // Leave level scores and vertical page layouts to the ordinary detector.
  if((best.upper.extra&&best.lower.extra)||Math.abs(best.rise)<Math.max(4,w*.008))return null;
  return best;
}

// Estimate paper brightness from an upper percentile in each tile. This handles
// the vignette without using the bright playback spark as a white reference.
function inkMap(red,w,h,gap){
  const tile=Math.max(12,Math.round(gap*2)),nx=Math.ceil(w/tile),ny=Math.ceil(h/tile);
  const paper=new Float32Array(nx*ny),hist=new Uint32Array(256);
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    hist.fill(0);let n=0;
    for(let y=j*tile;y<Math.min(h,(j+1)*tile);y+=2)
      for(let x=i*tile;x<Math.min(w,(i+1)*tile);x+=2){hist[red[y*w+x]]++;n++;}
    let k=0,left=n*.75;
    while(k<255&&(left-=hist[k])>0)k++;
    paper[j*nx+i]=k;
  }
  for(let y=0;y<h;y++){
    const v=Math.max(0,y/tile-.5),a=Math.floor(v),b=Math.min(ny-1,a+1),fy=v-a;
    for(let x=0;x<w;x++){
      const u=Math.max(0,x/tile-.5),l=Math.floor(u),r=Math.min(nx-1,l+1),fx=u-l;
      const bg=(paper[a*nx+l]*(1-fx)+paper[a*nx+r]*fx)*(1-fy)+(paper[b*nx+l]*(1-fx)+paper[b*nx+r]*fx)*fy;
      const contrast=(bg-red[y*w+x])/Math.max(40,bg);
      red[y*w+x]=255-Math.min(255,Math.max(0,Math.round((contrast-.085)*450)));
    }
  }
  return red;
}

// A cropped panorama can translate vertically as its tilted lines move left.
// Re-center both hands together and discard frames without the guide lines.
function follow(rgba,w,h,model){
  const peaks=ridges(rgba,w,h)(model.rise);
  const {upper,lower,gap}=model;
  let best=0,delta=null;
  for(const p of peaks){
    const dy=p.y-upper.y;
    if(Math.abs(dy)>gap*6)continue;
    const offsets=[];
    let score=0;
    for(const staff of [upper,lower])for(let i=0;i<5;i++){
      const target=staff.y+i*staff.gap;
      const hit=peaks.find(q=>Math.abs(q.y-target-dy)<Math.max(1.6,gap*.14));
      if(hit){offsets.push(hit.y-target);score+=hit.score;}
    }
    score-=.12*Math.abs(dy)/gap;
    if(offsets.length>=8&&score>best){
      best=score;
      delta=offsets.sort((a,b)=>a-b)[Math.floor(offsets.length/2)];
    }
  }
  return delta;
}

function rectify(rgba,w,h,model,top,height,original,time){
  const color=original?new Uint8ClampedArray(w*height*4):null,red=new Uint8Array(w*height);
  for(let x=0;x<w;x++){
    const offset=top+model.rise*(x/w-.5),base=Math.floor(offset),f=offset-base;
    for(let y=0;y<height;y++){
      const q=y*w+x,p=(Math.min(h-2,Math.max(0,base+y))*w+x)*4;
      red[q]=Math.round(rgba[p]*(1-f)+rgba[p+4*w]*f);
      if(color)for(let c=0;c<4;c++)color[q*4+c]=rgba[p+c]*(1-f)+rgba[p+4*w+c]*f;
    }
  }
  const gray=inkMap(red,w,height,model.gap);
  return {gray,pixels:color||gray,time};
}

// Compare notation between the lines, suppressing the stationary rules.
// The hands share one shift. A low-overlap pair is never joined by guessing.
function features(gray,w,h,model,top){
  const ys=[],gap=model.gap;
  for(const staff of [model.upper,model.lower]){
    const y0=staff.y-top;
    for(let k=-8;k<=16;k++){
      if(k>=0&&k<=8&&k%2===0)continue;
      const y=Math.round(y0+k*.5*staff.gap);
      if(y>0&&y<h-1)ys.push(y);
    }
  }
  const n=ys.length,data=new Uint8Array(w*n),energy=new Float64Array(w+1);
  for(let x=1;x<w-1;x++){
    let e=0;
    for(let j=0;j<n;j++){
      const p=ys[j]*w+x;
      const ink=255-((gray[p-1]+2*gray[p]+gray[p+1])>>2);
      data[x*n+j]=ink;e+=ink*ink;
    }
    energy[x+1]=energy[x]+e;
  }
  energy[w]=energy[w-1];
  return {data,energy,n,gap};
}
function displacement(a,b,w,expected){
  const {n,gap}=a,margin=Math.max(3,Math.round(gap*.5));
  function similarity(dx,stride){
    const end=w-dx-margin;
    const aa=a.energy[end+dx]-a.energy[margin+dx],bb=b.energy[end]-b.energy[margin];
    if(Math.min(aa,bb)<255*255*gap*2)return 0;
    let dot=0;
    for(let x=margin;x<end;x+=stride){
      for(let j=x*n,k=j+dx*n;j<(x+1)*n;j++,k++)dot+=a.data[k]*b.data[j];
    }
    return dot*stride/Math.sqrt(aa*bb);
  }
  if(a.energy[w]+b.energy[w]<255*255*gap*4)return 0;
  const zero=similarity(0,1);
  if(zero>.93)return 0;
  const limit=Math.floor(.78*w),step=Math.max(1,Math.floor(gap/7)),candidates=[];
  let best=zero,shift=0;
  for(let dx=1;dx<=limit;dx+=step){
    const score=similarity(dx,Math.min(4,step+1))-.06*dx/w;
    if(score>(candidates[4]?.score??0)){
      candidates.push({dx,score});candidates.sort((x,y)=>y.score-x.score);candidates.length=Math.min(5,candidates.length);
    }
  }
  for(const candidate of candidates){
    for(let dx=Math.max(1,candidate.dx-step);dx<=Math.min(limit,candidate.dx+step);dx++){
      const score=similarity(dx,1)-.06*dx/w-(expected ? .025*Math.min(1,Math.abs(dx-expected)/(gap*3)):0);
      if(score>best){best=score;shift=dx;}
    }
  }
  if(best<.53)return null;
  return shift<2||best<zero+.025?0:shift;
}

// Stream finalized rows through the same PNG archive as vertical scores.
// Keep a short, uncommitted tail so seams fall inside the shared viewport.
export class PianoRoll {
  constructor(model,w,h,original){
    this.model=model;this.w=w;this.sourceHeight=h;this.original=original;
    const {gap,upper,lower,rise}=model;
    this.top=Math.max(Math.ceil(Math.abs(rise)/2),Math.floor(upper.y-5.6*gap));
    this.h=Math.min(h-Math.ceil(Math.abs(rise)/2),Math.ceil(lower.y+4*lower.gap+12.7*gap))-this.top;
    this.channels=original?4:1;
    this.rows=[];this.frames=0;this.breaks=0;this.pending=[];this.width=0;
    this.position=0;this.segment=0;this.cursor=0;this.shift=0;
  }
  summary(){return {frames:this.frames,rows:this.rows.length+1,breaks:this.breaks};}
  add(rgba,w,h,time,archive){
    if(w!==this.w||h!==this.sourceHeight)throw new Error('视频画面尺寸发生变化，请分段处理。');
    this.frames++;
    const dy=this.prev?follow(rgba,w,h,this.model):0;
    if(dy===null){this.skipped=(this.skipped||0)+1;return this.summary();}
    const current=rectify(rgba,w,h,this.model,this.top+dy,this.h,this.original,time);
    current.features=features(current.gray,w,this.h,this.model,this.top);
    if(this.prev){
      let dx=displacement(this.prev.features,current.features,w,this.shift);
      // Wait one sample before accepting a break. A brief flash can hide notes,
      // but a real cut must retain the beginning of the new passage.
      if(dx===null&&this.unmatched){
        const first=this.unmatched;
        this.finishSegment(archive);
        this.prev=first;
        dx=displacement(first.features,current.features,w,0);
      }
      if(dx===null){this.unmatched=current;return this.summary();}
      this.unmatched=null;
      if(dx===0)return this.summary();
      const cursor=Math.round((w-dx)*.7);
      this.push(this.prev,this.cursor,dx+cursor,archive);
      this.cursor=cursor;this.shift=dx;
    }
    this.prev=current;
    return this.summary();
  }
  finishSegment(archive){
    this.push(this.prev,this.cursor,this.w,archive);
    this.emit(this.width,archive);
    this.cursor=this.shift=0;this.unmatched=null;
    this.breaks++;this.segment++;
  }
  push(frame,left,right,archive){
    if(right<=left)return;
    const {w,h,channels:c,model,top}=this;
    const len=right-left,data=new frame.pixels.constructor(len*h*c),cost=new Float32Array(len);
    const a=Math.round(model.upper.y-top),b=Math.round(model.lower.y-top+4*model.lower.gap);
    for(let y=0;y<h;y++){
      const start=y*w+left;
      data.set(frame.pixels.subarray(start*c,(start+len)*c),y*len*c);
      for(let i=0;i<len;i++)if(frame.gray[start+i]<160)cost[i]+=y>=a&&y<=b?1:.5;
    }
    // Vertical rules on rotated paper still lean after vertical shear.
    // Search along both candidate directions, avoiding cuts through the bar.
    const mid=Math.round((a+b)/2),slope=-model.rise/w;
    for(let i=0;i<len;i++){
      const x=left+i;
      if(frame.gray[mid*w+x]>185)continue;
      for(const dx of [slope,0]){
        let hits=0,total=0;
        for(let y=a;y<=b;y+=2){
          const xx=x+Math.round((y-mid)*dx);
          total++;
          if(xx>0&&xx<w-1&&Math.min(frame.gray[y*w+xx],frame.gray[y*w+xx-1],frame.gray[y*w+xx+1])<175)hits++;
        }
        if(hits>total*.86){cost[i]=Infinity;break;}
      }
    }
    this.pending.push({data,len,cost,offset:0,time:frame.time});
    this.width+=len;
    while(this.width>w)this.emit(this.cut(),archive);
  }
  cut(){
    const {w,model}=this,margin=Math.ceil(model.gap*.65);
    const cost=new Float32Array(w);
    let at=0;
    for(const p of this.pending){
      const n=Math.min(w-at,p.len-p.offset);
      cost.set(p.cost.subarray(p.offset,p.offset+n),at);at+=n;
      if(at===w)break;
    }
    // Prefer a shared bar. In long measures, break in a low-ink gap.
    let best=w,score=Infinity;
    for(let x=w-margin;x>w*.55;x--){
      if(cost[x]===Infinity){
        const inset=Math.ceil(Math.abs(model.rise/w)*(model.lower.y-model.upper.y+4*model.gap)/2+model.gap*.34);
        return x-inset;
      }
      const v=cost[x-1]+cost[x]+cost[x+1]+(w-x)/w*30;
      if(v<score){best=x;score=v;}
    }
    return best;
  }
  emit(width,archive){
    if(!width)return;
    const {w,h,channels:c}=this,first=this.pending[0];
    if(this.rows.length>=200||(!archive&&!this.archiving&&this.rows.length*w*h*c>96*1024*1024))throw new Error('横向谱面过长，请缩短时间范围，分段生成。');
    const pixels=new first.data.constructor(w*h*c);
    if(width<w){
      if(c===1)pixels.fill(255);
      else new Uint32Array(pixels.buffer).fill(new Uint32Array(first.data.buffer)[0]);
    }
    let at=0;
    while(at<width){
      const p=this.pending[0],len=Math.min(width-at,p.len-p.offset);
      for(let y=0;y<h;y++){
        const i=(y*p.len+p.offset)*c;
        pixels.set(p.data.subarray(i,i+len*c),(y*w+at)*c);
      }
      at+=len;p.offset+=len;
      if(p.offset===p.len)this.pending.shift();
    }
    const row={id:this.rows.length+1,position:this.position,segment:this.segment,time:first.time,width:w,height:h,format:this.original?'rgba':'gray',pixels};
    if(archive){this.archiving=true;archive.push({...row});row.pixels=null;}
    this.rows.push(row);this.width-=width;this.position+=width;
  }
  result(){
    if(this.prev){
      if(this.unmatched){const last=this.unmatched;this.finishSegment();this.prev=last;}
      this.push(this.prev,this.cursor,this.w);
      this.emit(this.width);this.prev=null;
    }
    const warnings=[];
    if(this.skipped)warnings.push('有 '+this.skipped+' 帧未找到两组稳定的五线谱，已跳过，请核对谱面。');
    if(this.breaks)warnings.push('部分钢琴谱画面缺少可靠重叠，已分组保留，请核对衔接或改用每 0.5 秒采样。');
    else if(!this.shift&&this.frames>1)warnings.push('未检测到明确的横向移动，请核对谱面是否完整。');
    return {rows:this.rows,header:null,frames:this.frames,breaks:this.breaks,warnings,layout:'horizontal',piano:true,original:this.original,dark:false};
  }
}
