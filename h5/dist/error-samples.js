import {waitForMedia} from './media.js';

const labels = {
  worker:'图像处理模块加载失败', video:'视频读取或解码失败', timeout:'读取视频超时',
  frame:'提取画面失败', crop:'框选区域过小', no_score:'未识别到完整谱面',
  limit:'谱面尺寸或容量超限', recognition:'谱面识别失败', row:'谱行处理失败',
  export:'图片导出失败'
};
const cleanName = value => value.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,255);
const stamp = seconds => Math.floor(seconds/60) + ' 分 ' + (seconds%60).toFixed(2) + ' 秒';

// Decode separately so previewing a report never changes the user's video position.
async function sampleFrames(job, signal, add) {
  const media = document.createElement('video');
  const canvas = document.createElement('canvas');
  media.muted = true;
  media.playsInline = true;
  media.preload = 'auto';
  if (job.kind === 'url') media.crossOrigin = 'anonymous';
  const options = {kind:job.kind,signal,timeoutMs:10000};
  try {
    await waitForMedia(media,{...options,start:()=>{media.src=job.url;media.load();}});
    const [l,t,r,b] = job.crop;
    const w = media.videoWidth, h = media.videoHeight;
    const x = Math.ceil(l*w), y = Math.ceil(t*h);
    const sw = Math.floor(r*w)-x, sh = Math.floor(b*h)-y;
    if (sw<1 || sh<1) return;
    const scale = Math.min(1,1280/Math.max(sw,sh));
    canvas.width = Math.max(1,Math.round(sw*scale));
    canvas.height = Math.max(1,Math.round(sh*scale));
    const ctx = canvas.getContext('2d');
    for (const fraction of [0.01,0.50]) {
      if (signal.aborted) return;
      const time = job.start+(job.end-job.start)*fraction;
      try {
        await waitForMedia(media,{...options,
          start:()=>{media.currentTime=time;},
          condition:()=>!media.seeking && media.readyState>=2 && Math.abs(media.currentTime-time)<.15});
        ctx.drawImage(media,x,y,sw,sh,0,0,canvas.width,canvas.height);
        const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.88));
        if (!signal.aborted && blob?.size && blob.size<5*1024*1024) add(blob,time);
      } catch (e) {
        if (signal.aborted || e?.name==='SecurityError') return;
      }
    }
  } finally {
    media.removeAttribute('src');
    media.load();
    canvas.width=canvas.height=1;
  }
}

// Re-encode just the visible pixels. Never attach the original photo or its metadata.
async function photoJPEG(file,signal){
  if(!file.size || file.size>25*1024*1024)throw new Error('size');
  if(!/^image\/(jpeg|png|webp|gif|heic|heif|avif)$/i.test(file.type) &&
     (file.type || !/\.(jpe?g|png|webp|gif|heic|heif|avif)$/i.test(file.name)))throw new Error('format');
  const url=URL.createObjectURL(file), img=new Image(), canvas=document.createElement('canvas');
  try{
    img.src=url;
    await img.decode();
    if(signal.aborted)return;
    const ratio=Math.min(1,2048/Math.max(img.naturalWidth,img.naturalHeight));
    canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));
    canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
    if(!jpeg?.size)throw new Error('format');
    return jpeg;
  }finally{
    URL.revokeObjectURL(url);
    img.removeAttribute('src');
    canvas.width=canvas.height=1;
  }
}

function validSource(value){
  if(!/^https?:\/\//i.test(value)||/[\s\\\x00-\x1f\x7f-\x9f]/.test(value))return false;
  try{
    const url=new URL(value);
    return !!url.hostname&&!url.username&&!url.password;
  }catch{return false;}
}

export function preview(job,signal,finish) {
  const el=id=>document.getElementById(id);
  const dialog=el('failure-dialog'), status=el('samples-status'), send=el('samples-send');
  const name=el('samples-name'), list=el('samples-list'), skip=el('samples-skip');
  const remote=el('samples-fetch'), close=el('samples-close'), dismiss=el('samples-dismiss');
  // Older pages may still import the latest module with the previous dialog markup.
  const link=el('samples-link')||document.createElement('input');
  const add=el('samples-add')||document.createElement('button');
  const picker=el('samples-files')||document.createElement('input');
  const custom=el('samples-custom')||document.createElement('div');
  const photos=[];
  let reading=false;
  const operation=job.operation==='rebuild'?'重新分页':'生成乐谱';
  const reason=labels[job.code]||'图像处理失败';
  const duration=seconds=>{
    const t=Math.round(seconds*100);
    const fraction=t%100?'.'+String(t%100).padStart(2,'0'):'';
    return Math.floor(t/6000)+':'+String(Math.floor(t/100)%60).padStart(2,'0')+fraction;
  };
  const info=[job.kind==='local'?'本地视频':'视频直链',job.width+' × '+job.height,duration(job.duration)].join(' · ');
  const range=duration(job.start)+' – '+duration(job.end)+' · '+Math.round(job.width*(job.crop[2]-job.crop[0]))+' × '+Math.round(job.height*(job.crop[3]-job.crop[1]));
  const title=el('samples-heading');
  title.textContent=job.operation==='rebuild'?'重新分页失败':'乐谱生成失败';
  el('samples-reason').textContent=reason;
  el('samples-info').textContent=info;
  el('samples-range').textContent=range;
  el('samples-naming').hidden=job.kind!=='local';
  name.value=job.kind==='local'?cleanName(job.filename):'';
  const items=[];
  let sampling=null, uploading=null;
  function note(text,error=false){
    status.textContent=text;
    status.toggleAttribute('data-error',error);
  }
  function resetImages(){
    sampling?.abort();
    sampling=null;
    for(const item of items)URL.revokeObjectURL(item.url);
    items.length=0;
    list.replaceChildren();
  }
  function release(){
    resetImages();
    uploading?.abort();
    for(const item of photos)URL.revokeObjectURL(item.url);
    photos.length=0;
    custom.replaceChildren();
    link.value=picker.value='';
    link.oninput=add.onclick=picker.onchange=null;
    name.value='';
    dialog.oncancel=dialog.onclose=null;
    close.onclick=dismiss.onclick=send.onclick=remote.onclick=skip.onclick=null;
    if(dialog.open&&dialog.close)dialog.close();
    dialog.removeAttribute('open');
    dialog.classList.remove('fallback');
  }
  signal.addEventListener('abort',release,{once:true});
  close.onclick=dismiss.onclick=()=>{if(!uploading)finish(false);};
  dialog.oncancel=e=>{e.preventDefault();dismiss.click();};
  dialog.onclose=()=>{if(!dialog.open)finish(false);};
  const chosen=()=>items.filter(i=>i.check.checked);
  function refresh(){
    const n=chosen().length+photos.length;
    send.disabled=n>3||!!sampling||!!uploading||reading;
    add.disabled=picker.disabled=photos.length>=3||!!sampling||!!uploading||reading;
    send.textContent=n?'确认上传（'+n+' 张图）':'确认上传信息';
    if(n>3)return note('最多上传 3 张，请取消勾选采样图或移除自选图片。',true);
    note(n?'请检查所选内容，避免上传私人信息。':'只提交上方文字信息，不上传截图。');
  }
  function busy(on){
    send.disabled=dismiss.disabled=close.disabled=name.disabled=remote.disabled=link.disabled=on;
    lockImages(on);
  }
  function lockImages(on){
    add.disabled=picker.disabled=on||photos.length>=3;
    for(const item of items)item.check.disabled=on;
    for(const item of photos)item.remove.disabled=on;
  }
  function attach(blob){
    const url=URL.createObjectURL(blob);
    const row=document.createElement('div'), remove=document.createElement('button'), img=new Image();
    img.src=url;
    img.alt='自选谱面截图';
    remove.type='button';
    remove.textContent='移除图片';
    const photo={blob,url,remove};
    remove.onclick=()=>{
      if(reading||uploading||sampling)return;
      photos.splice(photos.indexOf(photo),1);
      URL.revokeObjectURL(url);
      row.remove();
      refresh();
    };
    row.append(img,remove);
    custom.append(row);
    photos.push(photo);
  }
  link.value='';
  link.removeAttribute('aria-invalid');
  link.oninput=()=>{
    if(link.hasAttribute('aria-invalid')){
      link.removeAttribute('aria-invalid');
      if(!reading&&!sampling&&!uploading)refresh();
    }
  };
  add.onclick=()=>picker.click();
  picker.onchange=async()=>{
    const files=Array.from(picker.files);
    picker.value='';
    if(!files.length||reading||sampling||uploading||signal.aborted)return;
    if(files.length+photos.length>3)return note('自选图片最多 3 张，还可以选择 '+(3-photos.length)+' 张。',true);
    reading=true;
    lockImages(true);
    remote.disabled=send.disabled=true;
    send.textContent='读取图片…';
    note('正在本机处理图片。');
    let failed=false;
    for(const file of files){
      try{
        const blob=await photoJPEG(file,signal);
        if(signal.aborted)return;
        attach(blob);
      }catch{failed=true;}
      if(signal.aborted)return;
    }
    reading=remote.disabled=false;
    lockImages(false);
    refresh();
    if(failed&&!send.disabled)note('有图片无法读取，请改选 25 MB 以内的 JPG 或 PNG。',true);
    if(photos.length)custom.lastElementChild.scrollIntoView({block:'nearest'});
  };
  busy(false);
  remote.hidden=job.kind!=='url';
  skip.hidden=true;
  if(dialog.showModal)dialog.showModal();
  else{dialog.classList.add('fallback');dialog.setAttribute('open','');}
  title.focus({preventScroll:true});
  el('samples-body').scrollTop=0;
  async function prepare(){
    remote.hidden=true;
    skip.hidden=false;
    lockImages(true);
    send.disabled=true;
    send.textContent='正在取图…';
    note('正在提取所选时段 1% 和 50% 处的画面。');
    sampling=new AbortController();
    const token=sampling.signal;
    const images=[];
    try{
      await sampleFrames(job,token,(blob,time)=>images.push({blob,time}));
    }catch{/* Keep text feedback available even when the video cannot be read. */}
    for(const item of images){
      if(token.aborted)return;
      const img=new Image();
      const url=URL.createObjectURL(item.blob);
      img.src=url;
      img.alt=stamp(item.time)+' 的框选区域';
      try{await img.decode();}
      catch{URL.revokeObjectURL(url);continue;}
      if(token.aborted){URL.revokeObjectURL(url);return;}
      const label=document.createElement('label'), line=document.createElement('span');
      const check=document.createElement('input');
      check.type='checkbox';
      check.checked=items.length+photos.length<3;
      check.disabled=true;
      check.onchange=refresh;
      line.append(check,document.createTextNode(stamp(item.time)));
      label.append(img,line);
      list.append(label);
      items.push({...item,url,check});
    }
    if(token.aborted)return;
    sampling=null;
    skip.hidden=true;
    busy(false);
    refresh();
    if(!items.length)note('无法读取截图，可自行选择图片或仅提交文字。');
    else if(items.length===1)note('只提取到一张截图，可自行补充图片。');
  }
  skip.onclick=()=>{
    resetImages();
    skip.hidden=true;
    busy(false);
    refresh();
  };
  remote.onclick=prepare;
  if(job.kind==='local')void prepare();
  else refresh();

  send.onclick=async()=>{
    if(signal.aborted||send.disabled||sampling||uploading||reading)return;
    const samples=chosen(), pics=[...samples,...photos];
    const source=link.value.trim();
    if(source&&!validSource(source)){
      link.setAttribute('aria-invalid','true');
      link.focus();
      note('请填写不含账号密码的完整 HTTP 或 HTTPS 链接，或留空。',true);
      return;
    }
    const filename=job.kind==='local'?cleanName(name.value):'';
    const lines=['【乐谱报错反馈】'+operation+' · '+reason,'视频信息：'+info,'处理范围：'+range];
    if(filename)lines.push('视频文件名：'+filename);
    if(source)lines.push('视频源链接：'+source);
    if(photos.length)lines.push('自选图片：'+photos.length+' 张');
    if(samples.length)lines.push('采样时刻：'+samples.map(i=>stamp(i.time)).join('、'));
    const message=lines.join('\n');
    if(Array.from(message).length>2000){
      link.setAttribute('aria-invalid','true');
      link.focus();
      note('链接过长，请缩短链接或留空后再提交。',true);
      return;
    }
    const body=pics.length
      ? new Blob([JSON.stringify({message,sizes:pics.map(i=>i.blob.size)}),'\n',...pics.map(i=>i.blob)],
          {type:'application/octet-stream'})
      : new Blob([JSON.stringify({message})],{type:'application/json'});
    busy(true);
    note('正在提交，请保持页面打开。');
    send.textContent='正在上传…';
    uploading=new AbortController();
    const request=uploading;
    const timer=setTimeout(()=>request.abort(),60000);
    try{
      const response=await fetch(el('feedback-form').action,{method:'POST',body,signal:request.signal,
        credentials:'omit',mode:'same-origin',redirect:'error',referrerPolicy:'no-referrer'});
      if(response.status===201&&(await response.json()).result==='saved'){
        if(!signal.aborted)finish(true);
        return;
      }
      if(!signal.aborted)note(response.status===429?'提交频繁，请稍后再试。':'上传失败，请稍后重试。',true);
    }catch{
      if(!signal.aborted)note('暂未确认是否送达，请检查网络。',true);
    }finally{
      clearTimeout(timer);
      uploading=null;
      if(!signal.aborted){busy(false);send.textContent='重新上传';}
    }
  };
}
