// Align moving notation, retain both synchronized tracks, and wrap at shared bars.
export function horizontalShift(a,b,w,h,systems,expected=0,{inkThreshold=210,labels=true}={}) {
  function smooth(gray){const out=new Uint8Array(gray.length).fill(255);for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const p=y*w+x;out[p]=(gray[p]*4+gray[p-1]+gray[p+1]+gray[p-w]+gray[p+w])/8;}return out;}
  const aa=smooth(a),bb=smooth(b),stride=Math.max(1,Math.ceil(w/1280));
  const ys=[];
  for(const s of systems)for(let y=Math.max(2,Math.round(s.y-s.gap*3));y<Math.min(h-2,s.y+(s.lineCount+2)*s.gap);y+=3*stride){
    if(Array.from({length:s.lineCount},(_,i)=>Math.abs(y-s.y-i*s.gap)).every(d=>d>1.4))ys.push(y);
  }
  function loss(shift){
    let error=0,active=0;
    for(const y of ys)for(let x=8;x<w-shift-8;x+=4*stride){
      const av=aa[y*w+x+shift],bv=bb[y*w+x];
      if(av<inkThreshold||bv<inkThreshold){error+=Math.abs(av-bv);active++;}
    }
    let labelError=0,labelActive=0;
    const first=systems[0];
    if(labels)for(let y=Math.max(1,Math.round(first.y-first.gap*1.3));y<Math.round(first.y-1);y+=stride)for(let x=8;x<w-shift-8;x+=2*stride){
      const av=aa[y*w+x+shift],bv=bb[y*w+x];
      if(av<inkThreshold||bv<inkThreshold){labelError+=Math.abs(av-bv);labelActive++;}
    }
    return active>35?error/active/255+(labelActive>8?.75*labelError/labelActive/255:0):1;
  }
  const zero=loss(0);let best={shift:0,loss:zero,rank:zero};
  if(zero<.12)return {...best,zero};
  const rankFor=(error,shift)=>error+.005*shift/w+(expected&&shift>2?.1*Math.min(1,Math.abs(shift-expected)/(w*.1)):0);
  // Thin digits have single-pixel alignment peaks; a stride of two can skip them.
  for(let shift=1;shift<w*.9;shift++){const error=loss(shift),rank=rankFor(error,shift);if(rank<best.rank)best={shift,loss:error,rank};}
  return {...best,zero};
}
// Save only bar coordinates for layout; original exports need no second gray panorama.
function barColumns(gray,w,systems,left=0){
  const bars=[];
  for(let x=left;x<w;x++)if(systems.every(s=>{
    let ink=0,total=0;
    for(let y=Math.round(s.y);y<=Math.round(s.y+(s.lineCount-1)*s.gap);y++){total++;if(gray[y*w+x]<150)ink++;}
    return ink>total*.87;
  }))bars.push(x-left);
  return bars;
}
export class HorizontalScore {
  constructor(gray,w,h,systems,time,{original=null,dark=false,wholeFrame=false}={}){
    this.w=w;this.top=Math.max(0,Math.min(...systems.map(s=>s.top)));this.bottom=Math.min(h,Math.max(...systems.map(s=>s.bottom)));
    this.wholeFrame=wholeFrame;if(wholeFrame){this.top=0;this.bottom=h;}
    this.h=this.bottom-this.top;this.systems=systems.map(s=>({...s,y:s.y-this.top}));this.firstTime=time;
    this.original=!!original;this.dark=dark;
    this.previous=gray.slice(this.top*w,this.bottom*w);this.parts=[{start:0,end:w,width:w,pixels:original?null:this.previous.slice(),bars:barColumns(this.previous,w,this.systems),time,original:original?Uint8ClampedArray.from(original.subarray(this.top*w*4,this.bottom*w*4)):null}];
    this.length=w;this.frames=1;this.breaks=0;this.lastShift=0;
  }
  add(gray,w,h,time,original=null){
    if(w!==this.w||this.bottom>h)throw new Error('视频画面尺寸发生变化，请分段处理。');
    if(this.original&&(!original||original.length!==w*h*4))throw new Error('原始画面数据缺失，请重新生成。');
    const current=gray.slice(this.top*w,this.bottom*w);
    this.frames++;
    let ink=0,oldInk=0;for(let i=0;i<current.length;i+=5){ink+=current[i]<160;oldInk+=this.previous[i]<160;}
    if(ink<oldInk*.15)return this.summary();
    const match=horizontalShift(this.previous,current,w,this.h,this.systems,this.lastShift,this.wholeFrame?{inkThreshold:150,labels:false}:undefined);
    this.lastMatch=match;
    if(match.loss>.85){
      if(this.parts.length===1){this.previous=current;this.parts[0].pixels=this.original?null:current.slice();this.parts[0].bars=barColumns(current,w,this.systems);if(this.original)this.parts[0].original=Uint8ClampedArray.from(original.subarray(this.top*w*4,this.bottom*w*4));return this.summary();}
      this.breaks++;this.previous=current;return this.summary();
    }
    const shift=match.shift<2?0:match.shift;
    if(shift>0){
      if((this.length+shift)*this.h*(this.original?4:1)>(this.wholeFrame?96:24)*1024*1024)throw new Error('横向谱面过长，请缩短时间范围，分段生成，或降低输出宽度。');
      const pixels=this.original?null:new Uint8Array(shift*this.h);
      if(pixels)for(let y=0;y<this.h;y++)pixels.set(current.subarray(y*w+w-shift,(y+1)*w),y*shift);
      let color=null;if(this.original){color=new Uint8ClampedArray(shift*this.h*4);for(let y=0;y<this.h;y++)color.set(original.subarray(((y+this.top)*w+w-shift)*4,((y+this.top+1)*w)*4),y*shift*4);}
      this.parts.push({start:this.length,end:this.length+shift,width:shift,pixels,bars:barColumns(current,w,this.systems,w-shift),time,original:color});this.length+=shift;if(shift>3)this.lastShift=shift;
    }
    this.previous=current;return this.summary();
  }
  summary(){return {rows:Math.ceil(this.length/this.w),frames:this.frames,breaks:this.breaks};}
  result(){
    const cuts=[0];let start=0;
    // Each bar was checked in all guide tracks while its source frame was in memory.
    const bars=this.parts.flatMap(part=>part.bars.map(x=>x+part.start)).filter(x=>x>=6&&x<this.length-6);
    while(this.length-start>this.w){
      const options=bars.filter(x=>x>start+this.w*.55&&x<=start+this.w-8);
      let end=options.at(-1)??start+this.w;
      while(bars.includes(end+1)&&end+1<start+this.w-4)end++;
      // Put the next measure's number and bar together at the start of its row.
      if(options.length)end-=7;
      cuts.push(end);start=end;
    }
    cuts.push(this.length);
    const rows=[];
    for(let i=0;i<cuts.length-1;i++){
      const left=cuts[i],right=cuts[i+1],pixels=this.original?new Uint8ClampedArray(this.w*this.h*4):new Uint8Array(this.w*this.h).fill(255);
      if(this.original){
        const background=this.parts[0].original.subarray(0,4);
        for(let p=0;p<pixels.length;p+=4)pixels.set(background,p);
        for(const part of this.parts){
          const a=Math.max(left,part.start),b=Math.min(right,part.end);if(b<=a)continue;
          for(let y=0;y<this.h;y++)pixels.set(part.original.subarray((y*part.width+a-part.start)*4,(y*part.width+b-part.start)*4),(y*this.w+a-left)*4);
        }
      }else for(const part of this.parts){
        const a=Math.max(left,part.start),b=Math.min(right,part.end);if(b<=a)continue;
        for(let y=0;y<this.h;y++)pixels.set(part.pixels.subarray(y*part.width+a-part.start,y*part.width+b-part.start),(y*this.w+a-left));
      }
      rows.push({id:i+1,position:left,segment:0,time:this.parts.find(p=>p.end>left)?.time??this.firstTime,penalty:0,seen:1,width:this.w,height:this.h,format:this.original?'rgba':'gray',pixels});
    }
    const warnings=this.breaks?[`有 ${this.breaks} 帧横向画面无法对齐，已跳过，请检查乐谱连续性。`]:[];
    if(this.wholeFrame&&this.frames>10&&this.length===this.w)warnings.push('未检测到横向移动，只保留了一组画面。若视频在滚动，请排除固定工具栏、侧栏和底部音轨后重新框选。');
    return {rows,header:null,frames:this.frames,breaks:this.breaks,warnings,layout:'horizontal',original:this.original,dark:this.dark};
  }
}
