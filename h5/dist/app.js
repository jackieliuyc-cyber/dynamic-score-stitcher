import {openCropEditor} from './crop-editor.js?v=1.0.1';
import {planPages, parsePageRows, pageLayout, pageHeight} from './engine.js?v=1.8.1';
import {validCrop, videoProblem, capturePlan} from './input.js?v=1.1.0';
import {cropHandles, cropAction, adjustCrop, cropCursor} from './crop.js?v=1.0.0';
import {fileProblem, mediaBlob, mediaMessage, waitForMedia} from './media.js';
const $=id=>document.getElementById(id),show=(id,on=true)=>$(id).hidden=!on;
const video=$('video'),overlay=$('overlay'),scratch=document.createElement('canvas');
const capture=scratch.getContext('2d',{willReadFrequently:true});
let importController=null,mediaKind='local';
let source=null,objectURL=null,crop=[0,0,1,1],drag=null,running=false,paused=false,cancelled=false,loading=false,exporting=false,unsaved=false;
let worker=null,rpcId=0,requests=new Map(),wake=null,result=null,rows=[],chosen=new Set(),exports=[],previewURLs=[];
const stamp=t=>`${Math.floor(t/60).toString().padStart(2,'0')}:${Math.floor(t%60).toString().padStart(2,'0')}`;
function error(message){$('error').textContent=message;show('error');}
function notice(message){$('notice').textContent=message;show('notice',!!message);}
function lock(on){for(const id of ['page-rows','apply-pagination','file','file-other','demo','url','generate','reset','crop-expand','seek','title','start','end','quality','interval','appearance','layout','crop-left','crop-top','crop-right','crop-bottom'])$(id).disabled=on;document.querySelector('#url-form button').disabled=on;}
function clearExports(){exports.forEach(p=>URL.revokeObjectURL(p.url));previewURLs.forEach(URL.revokeObjectURL);exports=[];previewURLs=[];}
async function seekTo(time){
  const t=Math.max(.001,Math.min(video.duration-.06,time));
  if(Math.abs(video.currentTime-t)>.015||video.readyState<2){
    await waitForMedia(video,{kind:mediaKind,signal:importController?.signal,timeoutMs:20000,
      start:()=>{video.currentTime=t;},
      condition:()=>!video.seeking&&video.readyState>=2&&Math.abs(video.currentTime-t)<.2});
  }
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
}
function releaseVideo(){
  video.pause();video.removeAttribute('src');video.load();
  if(objectURL)URL.revokeObjectURL(objectURL);objectURL=null;
}
async function loadVideo(url,title,kind,filename=''){
  if(running||loading||exporting){if(kind==='local')URL.revokeObjectURL(url);return;}
  clearSamples();
  sampleSource=null;
  // Count an accepted import attempt even if the decoder later rejects it.
  savePending=false;
  selection=kind==='demo'?null:{day:beijingDay(),reached:new Set()};
  void reportStep('select');
  loading=true;importController=new AbortController();mediaKind=kind;lock(true);show('error',false);show('setup',false);show('import-panel');$('import-panel').insertBefore($('video-wrap'),$('import-status'));show('resume-import',false);$('import-status').textContent='正在读取 '+title;notice('正在确认视频能否解码…');
  try{
    clearExports();$('images').replaceChildren();$('rows').replaceChildren();show('result',false);result=null;rows=[];unsaved=false;
    releaseVideo();objectURL=kind==='local'?url:null;
    video.muted=true;video.playsInline=true;video.preload='auto';
    await waitForMedia(video,{kind,signal:importController.signal,
      start:()=>{if(kind==='local')video.removeAttribute('crossorigin');else video.crossOrigin='anonymous';video.src=url;video.load();},
      onWaiting:state=>{show('resume-import',state>=1);if(state>=1)$('import-status').textContent='已读到视频信息，正在等待画面。若停在这里，可点击继续读取。';}});
    video.pause();
    const problem=videoProblem(video.duration,video.videoWidth,video.videoHeight);if(problem)throw new Error(problem);
    source={title,kind,filename};$('title').value=title;$('start').value=0;$('end').value=Math.floor(video.duration*10)/10;
    $('seek').max=Math.max(0,video.duration-.1);$('seek').value=0;$('time').textContent='00:00';
    $('video-meta').textContent=`${stamp(video.duration)} · ${video.videoWidth}×${video.videoHeight}`;
    crop=[0,0,1,1];
    show('setup');await seekTo(.02);drawCrop();notice('');
    $('setup').scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){source=null;releaseVideo();show('setup',false);if(e.name==='AbortError'){notice(e.message);}else{notice('');error(e.message);}}
  finally{video.pause();$('setup').insertBefore($('video-wrap'),document.querySelector('.preview-controls'));importController=null;loading=false;show('import-panel',false);lock(false);if(source)drawCrop();}
}
async function importFile(file){
  if(!file||running||loading||exporting)return;
  show('error',false);const problem=fileProblem(file);if(problem)return error(problem);
  try{const url=URL.createObjectURL(mediaBlob(file));await loadVideo(url,(file.name||'我的乐谱').replace(/\.[^.]+$/,''),'local',file.name||'');}
  catch(e){error('无法读取所选文件。请先将云端原视频下载到手机，再从「文件」重新选择。');}
}
for(const id of ['file','file-other'])$(id).onchange=()=>{const file=$(id).files?.[0];$(id).value='';return importFile(file);};
$('cancel-import').onclick=()=>importController?.abort();
$('resume-import').onclick=()=>{
  if(!loading)return;
  video.muted=true;
  const attempt=video.play();
  attempt?.then(()=>{if(!loading)video.pause();}).catch(e=>{
    if(!loading)return;
    if(e.name==='NotAllowedError')notice('浏览器阻止了播放，请再点击「继续读取画面」，或使用 Safari / Chrome 打开网页。');
    else if(e.name==='NotSupportedError')error(mediaMessage(4,{kind:mediaKind}));
  });
};
$('demo').onclick=()=>loadVideo(new URL('./demo.mp4',location.href).href,'乐谱拼接练习 · 样例','demo');
$('url-form').onsubmit=e=>{e.preventDefault();let url;try{url=new URL($('url').value);}catch{return error('请输入有效的视频文件地址。');}if(!['https:','http:'].includes(url.protocol))return error('仅支持 HTTP(S) 视频直链。');if(/(^|\.)(bilibili\.com|b23\.tv|youtube\.com|youtu\.be)$/.test(url.hostname))return error('这是视频页面链接。纯浏览器版不能解析它，请先保存视频，再从手机相册或文件选择。');loadVideo(url.href,'我的乐谱','url');};
function updateQuality(){
  if(!source)return;
  const p=capturePlan(video.videoWidth,video.videoHeight,crop,$('quality').value);
  $('quality-hint').textContent=`框选区域 ${p.sourceWidth} × ${p.sourceHeight} → 输出谱面 ${p.width} × ${p.height}。${p.limited?'已按设备处理上限等比缩小。':''}高清长谱会分成更多张 PNG，保留细节；点开原图查看，预览会缩小。`;
}
$('quality').onchange=updateQuality;
// Use the same anchors for rendering and hit testing, including at the video edges.
for (const [,fx,fy] of cropHandles) {
  const dot = document.createElement('span');
  dot.className = 'crop-handle';
  dot.style.left = fx*100+'%';
  dot.style.top = fy*100+'%';
  $('crop-frame').append(dot);
}
function drawCrop() {
  updateQuality();
  ['crop-left','crop-top','crop-right','crop-bottom'].forEach((id,i) => $(id).value = Math.round(crop[i]*1000)/10);
  const [left,top,right,bottom] = crop;
  overlay.style.setProperty('--crop-inset',
    `${top*100}% ${(1-right)*100}% ${(1-bottom)*100}% ${left*100}%`);
}
$('crop-expand').onclick = () => {
  if (!source || running || loading || exporting || drag) return;
  openCropEditor({
    original:[...crop], redraw:drawCrop,
    setCrop:next => { crop = next; },
    cancelDrag:() => {
      if (!drag) return;
      crop = drag.original;
      drag = null;
      drawCrop();
    }
  });
};
function point(e) {
  const rect = overlay.getBoundingClientRect();
  return [Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)),
    Math.max(0,Math.min(1,(e.clientY-rect.top)/rect.height))];
}
function actionAt(e) {
  const rect = overlay.getBoundingClientRect();
  return cropAction(crop,point(e),rect.width,rect.height,e.pointerType === 'touch' ? 24 : 16);
}
overlay.onpointerdown = e => {
  if (!source || running || loading || exporting || drag || e.isPrimary === false || e.button > 0) return;
  e.preventDefault();
  drag = {pointerId:e.pointerId, start:point(e), original:[...crop], action:actionAt(e)};
  overlay.setPointerCapture(e.pointerId);
  overlay.style.cursor = cropCursor(drag.action);
};
overlay.onpointermove = e => {
  if (running || loading || exporting) return;
  if (!drag) {
    overlay.style.cursor = cropCursor(actionAt(e));
    return;
  }
  if (e.pointerId !== drag.pointerId) return;
  e.preventDefault();
  crop = adjustCrop(drag.original,drag.start,point(e),drag.action);
  drawCrop();
};
function finishCrop(e,cancelled = false) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const previous = drag.original;
  if (!cancelled) crop = adjustCrop(previous,drag.start,point(e),drag.action);
  drag = null;
  if (cancelled || !validCrop(crop)) crop = previous;
  if (overlay.hasPointerCapture(e.pointerId)) overlay.releasePointerCapture(e.pointerId);
  overlay.style.cursor = cropCursor(actionAt(e));
  drawCrop();
}
overlay.onpointerup = e => finishCrop(e);
overlay.onpointercancel = e => finishCrop(e,true);
overlay.onlostpointercapture = e => finishCrop(e,true);
window.addEventListener('resize', () => { if (source) drawCrop(); });
for(const id of ['crop-left','crop-top','crop-right','crop-bottom'])$(id).onchange=()=>{const next=['crop-left','crop-top','crop-right','crop-bottom'].map(id=>Number($(id).value)/100);if(validCrop(next)){crop=next;show('error',false);drawCrop();}else{error('边界无效：左要小于右，上要小于下，谱面区域不能过小。');drawCrop();}};
for(const platform of ['ios','android'])$(platform+'-guide-tab').onclick=()=>{for(const type of ['ios','android']){$(type+'-guide-tab').setAttribute('aria-selected',String(platform===type));show(type+'-guide-panel',platform===type);}};
$('reset').onclick=()=>{crop=[0,0,1,1];drawCrop();notice('');};
$('seek').oninput=()=>{$('time').textContent=stamp(Number($('seek').value));};
$('seek').onchange=async()=>{if(running)return;try{await seekTo(Number($('seek').value));}catch(e){error(e.message);}};
function rpc(type,payload={},transfer=[]){const id=++rpcId;return new Promise((resolve,reject)=>{requests.set(id,{resolve,reject});worker.postMessage({type,id,...payload},transfer);});}
function createWorker(){try{worker=new Worker(new URL('./worker.js?v=1.8.1',import.meta.url),{type:'module'});}catch{throw new Error('浏览器无法启动图像处理。请用 Safari / Chrome 通过网页地址打开，或刷新后重试。');}worker.onmessage=({data})=>{const call=requests.get(data.id);if(!call)return;requests.delete(data.id);data.error?call.reject(new Error(data.error)):call.resolve(data);};worker.onerror=()=>{for(const call of requests.values())call.reject(new Error('图像分析模块加载失败。请刷新页面后重试，或换用 Safari / Chrome。'));requests.clear();};}
async function acquireWake(){try{if(navigator.wakeLock&&document.visibilityState==='visible')wake=await navigator.wakeLock.request('screen');}catch{/* Screen lock support is optional. */}}
async function releaseWake(){try{await wake?.release();}catch{}wake=null;}
function setPaused(value){paused=value;$('pause').textContent=value?'继续处理':'暂停';$('progress-title').textContent=value?'已暂停':'正在寻找谱行';if(value)releaseWake();else acquireWake();}
$('layout').onchange=()=>{if($('layout').value==='band'&&Number($('quality').value)<1920)$('quality').value='1920';updateQuality();};
$('pause').onclick=()=>{if(running)setPaused(!paused);};
$('cancel').onclick=()=>{cancelled=true;paused=false;$('progress-title').textContent='正在取消…';};
document.addEventListener('visibilitychange',()=>{if(running&&document.visibilityState==='hidden'){setPaused(true);notice('离开页面后已暂停。返回后点击「继续处理」。');}});
async function waitIfPaused(){while(paused&&!cancelled)await new Promise(r=>setTimeout(r,150));if(cancelled)throw new Error('已取消处理。可以调整范围后重新生成。');}
// Only aggregate milestones leave the device. No persistent browser identifier.
const usageEnabled=['https://ordinarymuse.cn','https://www.ordinarymuse.cn'].includes(window.location?.origin);
const usageKey='score.success.milestones.v2';
let selection=null,savePending=false;
const beijingDay=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
if(usageEnabled){
  $('usage-option').hidden=false;
  $('step-info').hidden=false;
  try{localStorage.removeItem('score.success.visitor.v1');}catch{}
}
function usageId(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
}
function nextMilestones(){
  const day=beijingDay();
  let state;
  try{state=JSON.parse(localStorage.getItem(usageKey));}catch{}
  const valid=n=>Number.isInteger(n)&&n>=0&&n<=4;
  if(!valid(state?.total)||!valid(state?.daily)||state.daily>state.total)state={total:0,daily:0};
  const daily=(state.day===day?state.daily:0)+1,total=state.total+1;
  try{
    localStorage.setItem(usageKey,JSON.stringify({day,daily:Math.min(4,daily),total:Math.min(4,total)}));
  }catch{return {};}
  const mark=n=>[1,2,4].includes(n)?n:0;
  return {day,daily:mark(daily),total:mark(total)};
}
function countSave(){
  if(!savePending)return;
  savePending=false;
  void reportStep('save');
}
async function reportStep(step){
  if(!usageEnabled||!selection)return;
  try{
    const event=usageId();
    // Mark the first occurrence in memory, separately from repeat actions.
    const selected=selection.reached.has(step)?null:selection.day;
    selection.reached.add(step);
    let flags={};
    if(step==='success')try{
      // Serialize the read + increment across tabs without waiting for network I/O.
      flags=navigator.locks?.request?await navigator.locks.request(usageKey,nextMilestones):nextMilestones();
    }catch{/* Restricted storage still allows a success count. */}
    await sendUsage({event,step,selected,...flags});
  }catch{/* Reporting must never block image export. */}
}

// Classify locally. Never include browser messages, stacks, URLs or file names.
function failureCode(message,stage){
  if(/^(未识别到完整|未找到清晰的多声部)/.test(message))return 'no_score';
  if(message.startsWith('谱面区域太小'))return 'crop';
  if(/^(已超过 200 行|谱行像素缓存已满|横向谱面过长|单组谱面过大)/.test(message))return 'limit';
  if(message.startsWith('读取视频超时'))return 'timeout';
  if(message.startsWith('图像分析模块加载失败'))return 'worker';
  if(message.startsWith('图片导出失败'))return 'export';
  return stage;
}
let sampleSource=null,sampleSession=null;
function clearSamples(){
  sampleSession?.abort();
  sampleSession=null;
  $('samples-open').onclick=null;
  $('samples-result').textContent='';
  show('samples',false);
}
function offerSamples(operation,code){
  if(!sampleSource)return;
  clearSamples();
  const job={...sampleSource,operation,code};
  const open=$('samples-open');
  show('samples');
  show('samples-open');
  open.disabled=false;
  open.onclick=async()=>{
    if(sampleSession)return;
    sampleSession=new AbortController();
    const {signal}=sampleSession;
    open.disabled=true;
    $('samples-result').textContent='';
    const finish=sent=>{
      if(signal.aborted)return;
      sampleSession.abort();
      sampleSession=null;
      open.disabled=false;
      if(sent){
        open.onclick=null;
        show('samples-open',false);
        $('samples-result').textContent='已收到反馈，谢谢你的帮助！';
      }
    };
    try{
      const {preview}=await import('./error-samples.js?v=1.3.0');
      if(!signal.aborted)preview(job,signal,finish);
    }catch{
      if(signal.aborted)return;
      finish(false);
      $('samples-result').textContent='无法打开反馈弹框，请稍后重试或使用下方意见反馈。';
    }
  };
  requestAnimationFrame(()=>{
    if(open.hidden||!open.onclick||$('samples').hidden)return;
    $('error').scrollIntoView({block:'start'});
    open.onclick();
  });
}
function reportFailure(operation,stage,err){
  if(!selection)return;
  try{
    const message=typeof err?.message==='string'?err.message:'';
    if(/^(每页谱行数|请至少保留一行乐谱)/.test(message))return;
    const failure=failureCode(message,stage);
    if(usageEnabled)void sendUsage({event:usageId(),operation,failure});
    offerSamples(operation,failure);
  }catch{/* Keep the original error visible even if reporting fails. */}
}
async function sendUsage(payload){
  try{
    const body=JSON.stringify(payload);
    for(let attempt=0;attempt<2;attempt++){
      try{
        const response=await fetch('/score/api/score-success',{
          method:'POST',headers:{'Content-Type':'application/json'},body,
          keepalive:true,credentials:'omit',mode:'same-origin',referrerPolicy:'origin',redirect:'error'
        });
        if(response.status<500&&response.status!==408&&response.status!==429)return;
      }catch{/* Retry the very same event, never increment the counters again. */}
      if(!attempt)await new Promise(resolve=>setTimeout(resolve,1500));
    }
  }catch{/* Reporting must never block image export. */}
}
$('generate').onclick=async()=>{
  if(!source||running||loading||exporting)return;
  const start=Number($('start').value),end=Number($('end').value),interval=Number($('interval').value);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>video.duration+.05)return error('请设置视频长度以内的有效时间范围。');
  if((end-start)/interval>1200)return error('采样画面过多，请选择每 1 秒，或缩短时间范围。');
  show('error',false);show('result',false);notice('');clearExports();rows=[];result=null;chosen.clear();$('images').replaceChildren();$('rows').replaceChildren();running=true;cancelled=false;paused=false;lock(true);show('processing');$('pause').textContent='暂停';$('progress-title').textContent='正在寻找谱行';$('progress').value=0;$('percent').textContent='0%';$('processing').scrollIntoView({behavior:'smooth',block:'center'});
  $('processing').insertBefore($('video-wrap'),$('progress'));
  $('processing').scrollIntoView({behavior:'smooth',block:'center'});
  video.pause();
  clearSamples();
  // Keep the original selection for a possible re-export failure, even after edits.
  sampleSource=selection?{start,end,crop:[...crop],url:video.currentSrc||video.src,
    kind:source.kind,filename:source.filename,width:video.videoWidth,height:video.videoHeight,duration:video.duration}:null;
  savePending=false;
  void reportStep('start');
  let stage='worker';
  try{
    const archive=new Map();
    createWorker();await acquireWake();
    await rpc('reset',{appearance:$('appearance').value,layout:$('layout').value});
    const plan=capturePlan(video.videoWidth,video.videoHeight,crop,$('quality').value);
    scratch.width=plan.width;scratch.height=plan.height;capture.imageSmoothingQuality='high';
    for(let time=start;time<end-.04;time+=interval){
      stage='video';
      await waitIfPaused();await seekTo(time);await waitIfPaused();
      stage='frame';
      capture.drawImage(video,plan.x,plan.y,plan.sourceWidth,plan.sourceHeight,0,0,plan.width,plan.height);
      let pixels;try{pixels=capture.getImageData(0,0,scratch.width,scratch.height);}catch{throw new Error('这个视频直链不允许浏览器读取画面。请下载视频后，从本地选择。');}
      stage='recognition';
      const reply=await rpc('frame',{buffer:pixels.data.buffer,width:scratch.width,height:scratch.height,time},[pixels.data.buffer]);
      // Finish encoding before requesting another frame to limit peak memory.
      stage='row';
      for(const row of reply.archived){
        archive.set(row.id,await rowPNG(row));
        row.pixels=null;
      }
      const percent=Math.min(96,Math.round((time-start+interval)/(end-start)*96));$('progress').value=percent;$('percent').textContent=`${percent}%`;
      $('progress-text').textContent=`${stamp(time)} / ${stamp(end)} · ${reply.summary.frames} 帧`;$('row-count').textContent=`${reply.summary.rows} 行`;
      $('seek').value=time;$('time').textContent=stamp(time);
    }
    stage='recognition';
    await waitIfPaused();$('progress-title').textContent='正在排列谱行';result=(await rpc('finish')).result;
    worker.terminate();worker=null;scratch.width=scratch.height=1;
    stage='row';
    rows=result.rows;
    for(const row of rows){
      if(row.pixels)continue;
      row.png=archive.get(row.id);
      if(!row.png)throw new Error('无法读取已处理的谱行，请重新生成。');
    }
    archive.clear();
    chosen=new Set(rows.map(r=>r.id));
    stage='export';
    await buildImages();unsaved=true;show('processing',false);show('result');
    stage=null;
    if(!cancelled&&mediaKind!=='demo'&&exports.length){
      savePending=true;
      void reportStep('success');
    }
    $('result').scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){
    if(stage&&!cancelled)reportFailure('generate',stage,e);
    error(e?.message||'处理失败，请尝试缩短视频或降低输出宽度。');show('processing',false);
  }
  finally{$('setup').insertBefore($('video-wrap'),document.querySelector('.preview-controls'));running=false;lock(false);worker?.terminate();worker=null;requests.clear();await releaseWake();scratch.width=1;scratch.height=1;}
};
function canvasFor(row){const canvas=document.createElement('canvas');canvas.width=row.width;canvas.height=row.height;const ctx=canvas.getContext('2d');const image=ctx.createImageData(row.width,row.height);if(row.format==='rgba')image.data.set(row.pixels);else for(let i=0;i<row.pixels.length;i++){const v=row.pixels[i],p=i*4;image.data[p]=v;image.data[p+1]=v;image.data[p+2]=v;image.data[p+3]=255;}ctx.putImageData(image,0,0);return canvas;}
function toBlob(canvas){return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('图片导出失败。请降低输出宽度或缩短视频。')),'image/png'));}
async function rowPNG(row){
  if(row.png)return row.png;
  const canvas=canvasFor(row);
  try{return await toBlob(canvas);}
  finally{canvas.width=canvas.height=1;}
}
async function drawRow(ctx,row,y){
  if(!row.png){
    const canvas=canvasFor(row);
    try{ctx.drawImage(canvas,20,y);}
    finally{canvas.width=canvas.height=1;}
    return;
  }
  // Decode only the current row. Release the decoded surface before the next.
  if(typeof createImageBitmap==='function'){
    const bitmap=await createImageBitmap(row.png);
    try{ctx.drawImage(bitmap,20,y);}
    finally{bitmap.close();}
    return;
  }
  const image=new Image(),url=URL.createObjectURL(row.png);
  try{
    image.src=url;
    await image.decode();
    ctx.drawImage(image,20,y);
  }finally{image.removeAttribute('src');URL.revokeObjectURL(url);}
}
async function buildImages(){
  const rowLimit=readPageRows();const picked=rows.filter(r=>chosen.has(r.id));if(!picked.length)throw new Error('请至少保留一行乐谱。');
  const width=picked[0].width,withHeader=result.header?[{...result.header,id:0,isHeader:true},...picked]:picked,pages=planPages(withHeader,width,undefined,undefined,rowLimit);
  clearExports();
  const title=($('title').value||source.title||'完整乐谱').trim();
  const images=$('images');images.replaceChildren();
  for(let i=0;i<pages.length;i++){
    const page=pages[i],canvas=document.createElement('canvas');canvas.width=width+40;canvas.height=pageHeight(page);
    const ctx=canvas.getContext('2d'),darkPaper=result.original&&result.dark;
    ctx.fillStyle=darkPaper?'#171717':'#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    let y=pageLayout.top;
    for(const row of page){
      await drawRow(ctx,row,y);
      y+=row.height+pageLayout.gap;
    }
    const pageNumber=`${i+1} / ${pages.length}`;
    const footerY=canvas.height-20;
    ctx.fillStyle=darkPaper?'#b5b5b5':'#667568';
    ctx.font=`${Math.min(21,Math.max(11,width/64))}px -apple-system, sans-serif`;
    const numberWidth=Math.min(width*.25,ctx.measureText(pageNumber).width);
    ctx.fillText(`不同凡响 · ${$('score-link').href}`,20,footerY,Math.max(1,width-numberWidth-12));
    ctx.textAlign='right';
    ctx.fillText(pageNumber,canvas.width-20,footerY,numberWidth);
    const blob=await toBlob(canvas),url=URL.createObjectURL(blob),name=`${title.replace(/[\\/:*?"<>|]/g,'-')}${pages.length>1?'-'+(i+1):''}.png`;
    exports.push({blob,url,name,width:canvas.width,height:canvas.height});canvas.width=canvas.height=1;
    const card=document.createElement('div');card.className='image-card';const info=document.createElement('div');info.className='caption';const text=document.createElement('span');text.textContent=`第 ${i+1} 张 · ${page.filter(r=>!r.isHeader).length} 行谱面${page[0].isHeader?' + 原谱标题 1 行':''} · ${exports.at(-1).width} × ${exports.at(-1).height}`;
    const save=document.createElement('a');save.textContent='保存此图';save.href=url;save.download=name;save.className='download';save.addEventListener('click',countSave);info.append(text,save);
    const anchor=document.createElement('a');anchor.href=url;anchor.target='_blank';anchor.rel='noopener';const image=document.createElement('img');image.src=url;image.alt=`完整乐谱第 ${i+1} 张`;image.loading='lazy';anchor.append(image);card.append(info,anchor);images.append(card);
  }
  $('result-meta').textContent=`${picked.length} ${result.piano?'组钢琴双谱表 · 已校正倾斜':result.layout==='horizontal'?'组谱面 · 横向拼接并按小节换行':'行谱面'} · ${exports.length===1?'完整长图':exports.length+' 张分图'} · ${result.original?'原始画面':'白底图片'} · ${width} px 谱面宽度 · 视频未上传`;
  $('save').textContent=exports.length===1?'保存图片 ↓':'查看分图并保存 ↓';
  const messages=[...result.warnings];if(exports.length>1&&!rowLimit)messages.push('为适应手机内存，长谱已自动分图。可以分别保存。');
  if(rowLimit&&pages.some((p,i)=>i<pages.length-1&&p.length<rowLimit))messages.push('部分页面已达到图片大小上限，提前分页以保留清晰度。');
  $('pagination-status').textContent=rowLimit?`已按每页最多 ${rowLimit} 行导出，共 ${pages.length} 张。`:`已自动分页，共 ${pages.length} 张。`;
  $('warnings').textContent=messages.join(' ');show('warnings',messages.length>0);switchTab('preview');
  const shareFiles=exports.map(p=>new File([p.blob],p.name,{type:'image/png'}));$('share').disabled=!(navigator.canShare&&navigator.canShare({files:shareFiles}));
}
$('save').onclick=()=>{if(exports.length===1){const a=document.createElement('a');a.href=exports[0].url;a.download=exports[0].name;document.body.append(a);a.click();a.remove();countSave();notice('若没有自动保存，请点开原图，长按保存到相册或文件。');}else{$('images').scrollIntoView({behavior:'smooth',block:'start'});notice('请使用每张图片上方的「保存此图」。');}};
$('share').onclick=async()=>{try{await navigator.share({files:exports.map(p=>new File([p.blob],p.name,{type:'image/png'}))});}catch(e){if(e.name!=='AbortError')error('分享不可用，请使用「保存图片」或长按原图。');}};
function switchTab(view){show('images',view==='preview');show('rows-view',view==='rows');$('preview-tab').classList.toggle('selected',view==='preview');$('rows-tab').classList.toggle('selected',view==='rows');}
$('preview-tab').onclick=()=>switchTab('preview');$('rows-tab').onclick=async()=>{switchTab('rows');try{await renderRows();}catch(e){error(e.message);}};
async function renderRows(){
  const list=$('rows');list.replaceChildren();previewURLs.forEach(URL.revokeObjectURL);previewURLs=[];
  for(let index=0;index<rows.length;index++){
    const row=rows[index],card=document.createElement('div');card.className='row-card'+(chosen.has(row.id)?'':' excluded');
    const head=document.createElement('div');head.className='row-head';const label=document.createElement('label'),check=document.createElement('input');check.type='checkbox';check.checked=chosen.has(row.id);check.onchange=()=>{check.checked?chosen.add(row.id):chosen.delete(row.id);card.classList.toggle('excluded',!check.checked);countSelection();};label.append(check,document.createTextNode(`第 ${index+1} 行 · ${stamp(row.time)}`));head.append(label);
    for(const direction of [-1,1]){const b=document.createElement('button');b.textContent=direction<0?'↑':'↓';b.setAttribute('aria-label',`第${index+1}行${direction<0?'上':'下'}移`);b.disabled=index+direction<0||index+direction>=rows.length;b.onclick=()=>{[rows[index],rows[index+direction]]=[rows[index+direction],rows[index]];renderRows().catch(e=>error(e.message));};head.append(b);}
    const blob=await rowPNG(row),url=URL.createObjectURL(blob);previewURLs.push(url);const image=document.createElement('img');image.src=url;image.alt=`第 ${index+1} 行`;image.loading='lazy';card.append(head,image);list.append(card);
  }countSelection();
}
function countSelection(){$('selection-count').textContent=`保留 ${chosen.size} / ${rows.length} 行`;$('rebuild').disabled=chosen.size===0;}
function readPageRows(){
  if($('page-rows').validity?.badInput)throw new Error('每页谱行数请输入 2 到 50 的整数，或留空自动分页。');
  return parsePageRows($('page-rows').value);
}
async function rebuildImages(){
  if(exporting||running||loading||!result)return;
  try{readPageRows();}catch(e){error(e.message);$('page-rows').focus({preventScroll:true});return;}
  clearSamples();
  exporting=true;lock(true);$('rebuild').disabled=true;show('error',false);
  $('pagination-status').textContent='正在重新分页…';
  try{await buildImages();unsaved=true;}
  catch(e){
    reportFailure('rebuild','export',e);
    error(e?.message||'图片导出失败。');$('pagination-status').textContent='分页未完成，请调整设置后重试。';return;
  }
  finally{exporting=false;lock(false);countSelection();}
  $('result').scrollIntoView({behavior:'smooth',block:'start'});
}
$('rebuild').onclick=rebuildImages;
$('apply-pagination').onclick=rebuildImages;
$('page-rows').oninput=()=>{if(result)$('pagination-status').textContent='分页设置已修改，点「应用分页」更新图片。';};
$('again').onclick=()=>{$('setup').scrollIntoView({behavior:'smooth',block:'start'});notice('可以修改时间、清晰度或框选区域，再重新生成。');};
window.addEventListener('beforeunload',event=>{if(running||exporting||unsaved){event.preventDefault();event.returnValue='';}});
window.addEventListener('pagehide',()=>{clearSamples();if(running){cancelled=true;worker?.terminate();}releaseWake();});
