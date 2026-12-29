import {detectPiano,PianoRoll} from './piano.js?v=1.0.0';
export function parsePageRows(value){
  const text=String(value??'').trim();
  if(!text)return 0;
  if(!/^[0-9]+$/.test(text)||Number(text)<2||Number(text)>50)throw new Error('每页谱行数请输入 2 到 50 的整数，或留空自动分页。');
  return Number(text);
}
// Pixel-based staff extraction. No OCR service, uploaded video, or generative notation.
import {prepareNotation} from './tone.js?v=1.0.0';
import {HorizontalScore} from './horizontal.js?v=1.3.0';
function horizontalRun(gray,w,y) {
  let start=8,last=7,count=0,best={start:8,end:8,length:0,count:0};
  for(let x=8;x<w-8;x++) {
    if(gray[y*w+x]>=195) continue;
    if(x-last>3){start=x;count=0;}
    last=x;count++;
    if(x-start+1>best.length) best={start,end:x+1,length:x-start+1,count};
  }
  return best;
}
function clearFrameEdge(gray,w,h,run,bottom) {
  const first=bottom?h-3:0,last=bottom?h:3;
  for(let y=first;y<last;y++)for(let x=run.start;x<run.end;x++) {
    if(gray[y*w+x]<160) return false;
  }
  return true;
}
function staffRun(gray,w,y) {
  return [Math.floor(y),Math.ceil(y)].map(line=>horizontalRun(gray,w,line)).sort((a,b)=>b.length-a.length)[0];
}
function separateSystems(gray,w,a,b) {
  // Never move a crop outside the overlap just to reach the geometric midpoint:
  // high cymbal marks, accents, and tuplets can occupy that midpoint.
  const from=Math.max(b.top,Math.floor(a.y+(a.lineCount-1)*a.gap)+1);
  const to=Math.min(a.bottom,Math.ceil(b.y));
  if(from>=to)return;
  const runs=[staffRun(gray,w,a.y),staffRun(gray,w,b.y)];
  const left=Math.max(0,Math.min(...runs.map(r=>r.start))-4);
  const right=Math.min(w,Math.max(...runs.map(r=>r.end))+4);
  const minimum=Math.max(2,Math.ceil(Math.min(a.gap,b.gap)*.5));
  const bands=[];let start=from;
  for(let y=from;y<=to;y++) {
    let ink=y===to;
    if(!ink)for(let x=left;x<right;x++)if(gray[y*w+x]<195){ink=true;break;}
    if(ink){if(y-start>=minimum)bands.push({start,end:y});start=y+1;}
  }
  if(!bands.length)return; // Preserve both margins when there is no safe gutter.
  const middle=(from+to)/2;
  bands.sort((x,y)=>(y.end-y.start)-(x.end-x.start)||Math.abs((x.start+x.end)/2-middle)-Math.abs((y.start+y.end)/2-middle));
  const cut=Math.round((bands[0].start+bands[0].end)/2);
  a.bottom=cut;b.top=cut;
}
// Section labels and open/closed hi-hat marks may sit beyond the normal crop.
// Search inside the staff span only, stopping at a gutter, the previous system
// or a dense video strip. Do not change staff detection or scroll alignment.
function extendUpperMargin(gray,w,staff,previous) {
  const {top,y,gap}=staff;
  const floor=Math.max(0,previous?.bottom??0,Math.floor(y-9.5*gap));
  if(!staff.complete || staff.lineCount!==5 || top<=floor)return;
  const run=staffRun(gray,w,y+2*gap);
  if(run.length<w*.28)return;
  const padding=Math.ceil(gap*.5);
  let first=top+padding, blank=0, boundary=floor;
  for(let line=first-1;line>=floor;line--){
    let ink=0;
    for(let x=run.start;x<run.end;x++)if(gray[line*w+x]<195)ink++;
    if(ink>run.length*.32){boundary=line+1;break;}
    if(ink){
      first=line;
      blank=0;
    }else if(++blank>=Math.ceil(gap*2))break;
  }
  staff.top=Math.min(top,Math.max(boundary,first-padding));
}
export function detectStaves(gray, w, h) {
  // Continuous horizontal runs separate staff lines from dense, disconnected beams.
  const strength = new Float32Array(h); let peak = 0;
  for(let y=0;y<h;y++) {
    const run=horizontalRun(gray,w,y);
    strength[y]=run.count>run.length*.82?run.length/Math.max(1,w-16):0;
    peak=Math.max(peak,strength[y]);
  }
  const threshold=Math.max(.30,peak*.35),groups=[];
  for(let y=0;y<h;y++)if(strength[y]>threshold){const last=groups.at(-1);if(last&&y-last.at(-1)<=2)last.push(y);else groups.push([y]);}
  const lines=groups.map(g=>g.reduce((a,b)=>a+b,0)/g.length), systems=[];
  for(let i=0;i+4<lines.length;){
    const ys=lines.slice(i,i+5),gaps=ys.slice(1).map((v,j)=>v-ys[j]);
    const sorted=[...gaps].sort((a,b)=>a-b),gap=(sorted[1]+sorted[2])/2;
    if(gap>=2.5&&gap<h/16&&gaps.every(g=>Math.abs(g-gap)<=Math.max(1.3,gap*.21))){
      const six=i+5<lines.length&&Math.abs(lines[i+5]-ys[4]-gap)<=Math.max(1.3,gap*.21);
      const lineCount=six?6:5,last=six?lines[i+5]:ys[4];
      const desiredTop=Math.round(ys[0]-gap*6.3),desiredBottom=Math.round(last+gap*3.8);
      const run=staffRun(gray,w,ys[2]);
      const topFits=desiredTop>=3 || (ys[0]>gap*3 && clearFrameEdge(gray,w,h,run,false));
      const bottomFits=desiredBottom<=h-3 || (last<h-gap && clearFrameEdge(gray,w,h,run,true));
      systems.push({y:ys[0],gap,lineCount,top:Math.max(0,desiredTop),bottom:Math.min(h,desiredBottom),complete:topFits&&bottomFits});i+=lineCount;
    }else i++;
  }
  for(let i=0;i<systems.length-1;i++)separateSystems(gray,w,systems[i],systems[i+1]);
  for(let i=0;i<systems.length;i++)extendUpperMargin(gray,w,systems[i],systems[i-1]);
  return systems;
}
function blur(gray,w,h){
  const out=new Uint8Array(gray.length);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const p=y*w+x;out[p]=(gray[p]*4+gray[p-1]+gray[p+1]+gray[p-w]+gray[p+w])/8;}
  return out;
}
function labelChange(a,b,w,systems){
  let changes=0;
  for(const s of systems.filter(s=>s.complete)){
    // Measure numbers sit beside the staff, even when the video has sidebars.
    const run=staffRun(b,w,s.y);
    const left=Math.max(0,run.start-4),right=Math.min(w,left+Math.max(25,Math.round(run.length*.065)));
    let union=0,xor=0,na=0,nb=0;
    for(let y=Math.max(0,Math.round(s.y-s.gap*4));y<Math.round(s.y-s.gap);y++)for(let x=left;x<right;x++){
      const aa=a[y*w+x]<150,bb=b[y*w+x]<150;union+=aa||bb;xor+=aa!==bb;na+=aa;nb+=bb;
    }
    if(na>5&&nb>5&&union>10&&xor/union>.18)changes++;
  }
  return changes>=2;
}
// A single-line overlay can switch between nearly identical measures of rest.
// Require a consistent jump of both ends of several staff lines AND a change
// in the label area. A playback cursor crossing one line isn't a page turn.
function stripChanged(a,b,w,old,cur) {
  const gap=Math.max(old.gap,cur.gap);
  if(!old.complete || !cur.complete || old.lineCount!==5 || cur.lineCount!==5 ||
     Math.abs(old.y-cur.y)>gap*.5)return false;
  let moved=0, left=w;
  for(let i=0;i<5;i++){
    const prev=staffRun(a,w,old.y+i*old.gap), next=staffRun(b,w,cur.y+i*cur.gap);
    if(Math.min(prev.length,next.length)<w*.55)continue;
    const dx=next.start-prev.start, endDx=next.end-prev.end;
    if(Math.abs(dx)>1.5*gap && Math.abs(dx-endDx)<gap){
      moved+=Math.sign(dx);
      left=Math.min(left,prev.start,next.start);
    }
  }
  if(Math.abs(moved)<3)return false;
  const right=Math.min(w,left+Math.round(w*.2));
  let oldInk=0,newInk=0;
  for(let y=Math.max(old.top,cur.top);y<Math.min(old.y,cur.y)-gap;y++){
    for(let x=left;x<right;x++){
      oldInk+=a[y*w+x]<140;
      newInk+=b[y*w+x]<140;
    }
  }
  return Math.abs(oldInk-newInk)>gap*gap && Math.min(oldInk,newInk)<Math.max(oldInk,newInk)*.45;
}
export function estimateScroll(a,b,w,h,oldSystems,systems){
  if(oldSystems.length===1 && systems.length===1 &&
     stripChanged(a,b,w,oldSystems[0],systems[0]))return null;
  const runs=systems.map(s=>staffRun(b,w,s.y));
  const oldRuns=oldSystems.map(s=>staffRun(a,w,s.y));
  const spans=[...runs,...oldRuns].filter(run=>run.length>w*.28);
  const left=spans.length?Math.max(8,Math.min(...spans.map(run=>run.start))-4):8;
  const right=spans.length?Math.min(w-8,Math.max(...spans.map(run=>run.end))+4):w-8;
  let diff=0,count=0;for(let y=10;y<h-10;y+=3)for(let x=8;x<w-8;x+=4){diff+=Math.abs(a[y*w+x]-b[y*w+x]);count++;}
  const changedLabels=labelChange(a,b,w,systems);
  if(diff/count<2.8&&!changedLabels)return 0;
  const candidates=new Set([0]);
  for(const old of oldSystems)for(const cur of systems){const delta=Math.round(old.y-cur.y);if(delta>=0&&delta<h*.75)for(let d=-2;d<=2;d++)if(delta+d>=0)candidates.add(delta+d);}
  const aa=blur(a,w,h),bb=blur(b,w,h),margin=Math.max(4,Math.round(h*.065));
  let best={rank:Infinity,loss:Infinity,shift:0};
  for(const shift of candidates){
    if(shift===0&&changedLabels)continue;
    const end=h-margin-shift;if(end-margin<h*.28)continue;
    let loss=0,active=0,leftLoss=0,leftCount=0;
    for(let y=margin;y<end;y+=2)for(let x=left;x<right;x+=4){
      const av=aa[(y+shift)*w+x],bv=bb[y*w+x];if(av<225||bv<225){const d=Math.abs(av-bv);loss+=d;active++;if(x<left+(right-left)*.08){leftLoss+=d;leftCount++;}}
    }
    if(active<50)continue;
    const error=loss/active/255+(leftCount>10?.3*leftLoss/leftCount/255:0);
    const rank=error+.12*shift/h;
    if(rank<best.rank)best={rank,loss:error,shift};
  }
  if(best.loss>.21)return null;
  if(best.shift<2&&labelChange(a,b,w,systems))return null;
  return best.shift;
}
export class ScoreEngine {
  constructor({appearance='white',layout='auto'}={}){this.layout=layout;this.original=appearance==='original';this.dark=false;this.rows=[];this.previous=null;this.oldSystems=[];this.offset=0;this.segment=0;this.breaks=0;this.frames=0;this.blankFrames=0;this.header=null;this.bytes=0;}
  add(rgba,w,h,time,archived=null){
    if(this.piano)return this.piano.add(rgba,w,h,time,archived);
    if(w<120||h<60)throw new Error('谱面区域太小，请扩大框选范围。');
    let {gray,blue,dark}=prepareNotation(rgba,w,h);
    if(this.layout==='band'){
      if(this.horizontal)return this.horizontal.add(gray,w,h,time,this.original?rgba:null);
      // Analysis contrast only; original RGBA pixels remain unchanged.
      const detection=dark?gray:gray.map((v,i)=>{
        const p=i*4,r=rgba[p],g=rgba[p+1],b=rgba[p+2];
        // Colored playback columns are not notation or measure labels.
        if(Math.max(r,g,b)-Math.min(r,g,b)>24)return 255;
        return Math.max(0,Math.min(255,255-(245-v)*4));
      });
      const guides=detectStaves(detection,w,h);this.frames++;
      if(guides.length<2)return this.tryPiano(rgba,w,h,time,archived);
      this.horizontal=new HorizontalScore(gray,w,h,guides,time,{original:this.original?rgba:null,dark,wholeFrame:true});
      return this.horizontal.summary();
    }
    if(this.horizontal)return this.horizontal.add(gray,w,h,time,this.original?rgba:null);
    const systems=detectStaves(gray,w,h);this.frames++;
    const complete=systems.filter(s=>s.complete);if(!complete.length)return this.tryPiano(rgba,w,h,time,archived);
    this.dark=dark;
    if(complete.some(s=>s.lineCount===6)){
      this.horizontalCandidates??=[];this.horizontalCandidates.push({gray,systems:complete,time,w,h,original:this.original?Uint8ClampedArray.from(rgba):null});
      if(this.horizontalCandidates.length<4)return {rows:0,frames:this.frames,breaks:0};
      this.startHorizontal(w,h);return this.horizontal.summary();
    }
    if(this.previous){const shift=estimateScroll(this.previous,gray,w,h,this.oldSystems,systems);if(shift===null){this.segment++;this.offset=0;this.breaks++;}else this.offset+=shift;}
    this.previous=gray;this.oldSystems=systems;
    if(!this.rows.length){
      const end=Math.max(0,complete[0].top-8);let first=end,last=0;
      if(!systems.some(s=>s.y<complete[0].y)&&end>30){
        for(let y=0;y<end;y++){let ink=0;for(let x=0;x<w;x++)if(gray[y*w+x]<155)ink++;if(ink>w*.003){first=Math.min(first,y);last=y;}}
        if(last>first){const top=Math.max(0,first-6),bottom=Math.min(end,last+8);this.header={width:w,height:bottom-top,format:this.original?'rgba':'gray',pixels:this.original?Uint8ClampedArray.from(rgba.subarray(top*w*4,bottom*w*4)):gray.slice(top*w,bottom*w)};}
      }
    }
    for(const s of complete){
      const position=s.y+this.offset;
      let row;for(let index=this.rows.length-1;index>=0;index--){const candidate=this.rows[index];if(candidate.segment===this.segment&&Math.abs(candidate.position-position)<s.gap*3.3){row=candidate;break;}}
      let penalty=0;for(let y=s.top;y<s.bottom;y++)for(let x=0;x<w;x++)penalty+=blue[y*w+x];
      let replace=false;
      if(!row){row={id:this.rows.length+1,position,segment:this.segment,time,penalty:Infinity,seen:0,width:w,height:s.bottom-s.top,pixels:null};this.rows.push(row);replace=true;}
      row.seen++;row.position=row.position*.8+position*.2;
      if(replace||penalty<row.penalty){
        if(row.pixels)this.bytes-=row.pixels.byteLength;
        row.penalty=penalty;row.time=time;row.height=s.bottom-s.top;row.format=this.original?'rgba':'gray';
        row.pixels=this.original?Uint8ClampedArray.from(rgba.subarray(s.top*w*4,s.bottom*w*4)):gray.slice(s.top*w,s.bottom*w);
        if(!this.original)for(let i=0;i<row.pixels.length;i++)row.pixels[i]=Math.max(0,Math.min(255,(row.pixels[i]-10)*255/237));
        this.bytes+=row.pixels.byteLength;
      }
    }
    if(this.rows.length>200)throw new Error('已超过 200 行谱面，请缩短时间范围，分段生成。');
    if(archived)this.archiveRows(archived);
    else if(this.bytes>24*1024*1024)throw new Error('谱行像素缓存已满，请分段生成。');
    return this.summary();
  }
  tryPiano(rgba,w,h,time,archived){
    this.blankFrames++;
    if(!this.rows.length&&!this.horizontalCandidates?.length){
      const model=detectPiano(rgba,w,h);
      if(model){
        this.piano=new PianoRoll(model,w,h,this.original);
        return this.piano.add(rgba,w,h,time,archived);
      }
    }
    return this.summary();
  }
  archiveRows(archived){
    // Keep recent candidates raw while the playhead moves. Older rows can still
    // be replaced by a better frame: matching uses metadata, not their pixels.
    const budget=12*1024*1024;
    if(this.bytes<=budget)return;
    for(const row of this.rows){
      if(!row.pixels)continue;
      const {id,width,height,format,pixels}=row;
      archived.push({id,width,height,format,pixels});
      this.bytes-=pixels.byteLength;
      row.pixels=null;
      if(this.bytes<=budget)break;
    }
  }
  summary(){if(this.piano)return this.piano.summary();return this.horizontal?this.horizontal.summary():{rows:this.rows.length,frames:this.frames,breaks:this.breaks};}
  startHorizontal(w,h){
    const candidates=this.horizontalCandidates,best=candidates.reduce((a,b)=>b.systems.length>a.systems.length?b:a);
    const first=candidates[0];
    this.horizontal=new HorizontalScore(first.gray,w,h,best.systems,first.time,{original:first.original,dark:this.dark});
    for(const frame of candidates.slice(1))this.horizontal.add(frame.gray,w,h,frame.time,frame.original);
    this.horizontalCandidates=null;
  }
  result(){
    if(this.piano)return this.piano.result();
    if(this.horizontalCandidates?.length){const frame=this.horizontalCandidates[0];this.startHorizontal(frame.w,frame.h);}
    if(this.horizontal)return this.horizontal.result();
    if(!this.rows.length&&this.layout==='band')throw new Error('未找到清晰的多声部谱面。请框住完整总谱区域，排除工具栏和底部音轨，并选择 1920 px 清晰度。');
    if(!this.rows.length)throw new Error('未识别到完整五线谱或六线谱。请框选清晰谱面，保留上下空白，横向乐队总谱请切换「谱面类型」后重试。');
    const warnings=[];
    if(this.breaks)warnings.push(`有 ${this.breaks} 处画面无法连续对齐，请在「检查谱行」中核对。`);
    if(this.rows.some(r=>r.penalty>350))warnings.push(this.original?'部分彩色播放标记保留于原始画面中。':'部分彩色播放标记无法完全避开，已转为灰度。');
    if(this.rows.length===1)warnings.push('只找到一行谱面。横向滚动视频暂不支持，请检查是否完整。');
    return {rows:this.rows.sort((a,b)=>a.segment-b.segment||a.position-b.position),header:this.header,warnings,frames:this.frames,breaks:this.breaks,original:this.original,dark:this.dark};
  }
}
// Top margin, footer and inter-row spacing are shared with the PNG renderer.
export const pageLayout = {top:20, footer:40, gap:16};
export function pageHeight(rows) {
  return rows.reduce((h,row)=>h+row.height+pageLayout.gap, pageLayout.top+pageLayout.footer);
}
export function planPages(rows,width,maxPixels=width>1280?4500000:6500000,maxHeight=7800,rowsPerPage=0){
  if(!Number.isInteger(rowsPerPage)||(rowsPerPage!==0&&rowsPerPage<2)||rowsPerPage>50)throw new Error('每页谱行数无效。');
  const limit=Math.min(maxHeight,Math.floor(maxPixels/(width+40))), pages=[];
  let page=[], height=pageHeight([]);
  for(const row of rows){
    const needed=row.height+pageLayout.gap;
    if(pageHeight([])+needed>limit)throw new Error('单组谱面过大，请降低输出宽度或缩小框选区域后重试。');
    // An extracted source title is one real block on the first page only.
    if(page.length && (height+needed>limit || (rowsPerPage && page.length>=rowsPerPage))){
      pages.push(page);
      page=[];
      height=pageHeight([]);
    }
    page.push(row);
    height+=needed;
  }
  if(page.length)pages.push(page);
  return pages;
}
