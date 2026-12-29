import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {planPages,parsePageRows} from '../dist/engine.js';
import {validCrop,videoProblem,capturePlan} from '../dist/input.js';
import {cropHandles,cropAction,adjustCrop,cropCursor} from '../dist/crop.js';
import {fileProblem,mediaBlob,mediaMessage,waitForMedia} from '../dist/media.js';
const html=fs.readFileSync(new URL('../dist/index.html',import.meta.url),'utf8');
const script=fs.readFileSync(new URL('../dist/app.js',import.meta.url),'utf8').replace(/^import .*;$/gm,'').replaceAll('import.meta.url',JSON.stringify(new URL('../dist/app.js',import.meta.url).href));
function setup(){
 const nodes=new Map();
 function node(){const listeners=new Map();return {value:'',disabled:false,hidden:false,style:{setProperty(k,v){this[k]=v;}},children:[],append(el){this.children.push(el);},attrs:{},getBoundingClientRect:()=>({left:0,top:0,width:640,height:360}),setPointerCapture(){},hasPointerCapture:()=>false,releasePointerCapture(){},getContext:()=>({fillRect(){},clearRect(){},beginPath(){},rect(){},ellipse(){},fill(){},stroke(){},strokeRect(){}}),classList:{toggle(){}},setAttribute(key,value){this.attrs[key]=value;},addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},removeEventListener(name,fn){listeners.get(name)?.delete(fn);},emit(name){for(const fn of [...(listeners.get(name)||[])])fn();},removeAttribute(name){delete this[name];},load(){this.readyState=0;this.error=null;if(this.src){queueMicrotask(()=>{if(this.mode==='reject'){this.error={code:4};this.emit('error');}else if(this.mode==='wait'){this.readyState=1;this.emit('loadedmetadata');}else{this.readyState=2;this.emit('canplay');}});}},scrollIntoView(){},insertBefore(){},replaceChildren(){},pause(){}};}
 for(const match of html.matchAll(/id="([^"]+)"/g))nodes.set(match[1],node());
 Object.assign(nodes.get('video'),{duration:24,videoWidth:1280,videoHeight:720,currentTime:0,readyState:0});
 const sandbox={cropHandles,cropAction,adjustCrop,cropCursor,fileProblem,mediaBlob,mediaMessage,waitForMedia,AbortController,planPages,parsePageRows,validCrop,videoProblem,capturePlan,URL,Map,Set,Number,Math,Promise,console,setTimeout,clearTimeout,requestAnimationFrame:callback=>setTimeout(callback,0),
  document:{getElementById:id=>{assert.ok(nodes.has(id),'Unknown DOM id '+id);return nodes.get(id);},createElement:()=>node(),querySelector:()=>node(),addEventListener(){},visibilityState:'visible'},
  navigator:{},window:{addEventListener(){}},Worker:class{constructor(){throw new Error('worker unavailable');}}};
 const context=vm.createContext(sandbox);vm.runInContext(script,context);
 return {nodes,context};
}
test('phone guide switches and exact crop updates match real page controls',()=>{
 const {nodes,context}=setup();
 nodes.get('android-guide-tab').onclick();
 assert.equal(nodes.get('android-guide-panel').hidden,false);
 assert.equal(nodes.get('ios-guide-panel').hidden,true);
 assert.equal(nodes.get('android-guide-tab').attrs['aria-selected'],'true');
 for(const [id,value] of [['crop-left',80],['crop-top',0],['crop-right',20],['crop-bottom',100]])nodes.get(id).value=value;
 nodes.get('crop-left').onchange();
 assert.match(nodes.get('error').textContent,/边界无效/);
 assert.deepEqual(Array.from(vm.runInContext('crop',context)),[0,0,1,1]);
});
test('original and white rows render with their actual pixel formats',()=>{
 const {context}=setup();let rendered;
 context.document.createElement=()=>({getContext:()=>({createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData:image=>{rendered=Array.from(image.data);}})});
 context.testRow={width:2,height:1,format:'rgba',pixels:new Uint8ClampedArray([12,35,79,255,220,170,90,255])};
 vm.runInContext('canvasFor(testRow)',context);assert.deepEqual(rendered,[12,35,79,255,220,170,90,255]);
 context.testRow={width:2,height:1,pixels:new Uint8Array([21,235])};
 vm.runInContext('canvasFor(testRow)',context);assert.deepEqual(rendered,[21,21,21,255,235,235,235,255]);
});
test('selected appearance reaches the worker and is locked during processing',async()=>{
 assert.match(html,/<option value="original">保留原始画面（默认）<\/option>/);
 for(const appearance of ['original','white']){
   const {nodes,context}=setup();let reset;
   nodes.get('appearance').value=appearance;nodes.get('start').value=0;nodes.get('end').value=1;nodes.get('interval').value=1;nodes.get('quality').value=960;
   Object.assign(nodes.get('video'),{currentTime:.001,readyState:2});
   context.Worker=class{postMessage(data){reset=data;assert.equal(nodes.get('appearance').disabled,true);this.onmessage({data:{id:data.id,ok:true}});}terminate(){}};
   vm.runInContext("source={title:'appearance test',kind:'local'}",context);
   await nodes.get('generate').onclick();assert.equal(reset.type,'reset');assert.equal(reset.appearance,appearance);assert.equal(nodes.get('appearance').disabled,false);
 }
});
test('crop edges and corners resize from a full selection, including touch hit areas',()=>{
 const full=[0,0,1,1];
 for(const [handle,x,y] of cropHandles){
   assert.equal(cropAction(full,[x,y],640,360),handle);
   const next=adjustCrop(full,[x,y],[.5,.5],handle);
   assert.equal(validCrop(next),true);
 }
 assert.equal(cropAction(full,[.5,.04],400,300,24),'n');
 assert.deepEqual(adjustCrop(full,[0,0],[.15,.2],'nw'),[.15,.2,1,1]);
 assert.deepEqual(adjustCrop(full,[1,1],[.01,.01],'se'),[0,0,.2,.12]);
});
test('moving a selection preserves its size and stops at video boundaries',()=>{
 const crop=[.2,.2,.8,.8];
 assert.equal(cropAction(crop,[.5,.5],640,360),'move');
 assert.equal(cropAction(crop,[.01,.01],640,360),'draw');
 const moved=adjustCrop(crop,[.5,.5],[1,1],'move');
 assert.ok(Math.abs(moved[2]-moved[0]-.6)<1e-8);
 assert.ok(Math.abs(moved[3]-moved[1]-.6)<1e-8);
 assert.equal(moved[2],1); assert.equal(moved[3],1);
});
test('pointer controls update crop fields, ignore other fingers, and restore cancelled edits',()=>{
 const {nodes,context}=setup();
 vm.runInContext("source={title:'crop test'}",context);
 const canvas=nodes.get('overlay');
 const event=(x,y,id=1)=>({clientX:x,clientY:y,pointerId:id,button:0,preventDefault(){}});
 canvas.onpointerdown(event(0,0));
 canvas.onpointermove(event(64,72));
 assert.equal(nodes.get('crop-left').value,10);
 assert.equal(nodes.get('crop-top').value,20);
 canvas.onpointermove(event(400,300,2));
 assert.equal(nodes.get('crop-left').value,10);
 canvas.onpointerup(event(64,72));
 assert.deepEqual(Array.from(vm.runInContext('crop',context)),[.1,.2,1,1]);
 canvas.onpointerdown(event(400,200));
 canvas.onpointermove(event(500,250));
 canvas.onpointercancel(event(500,250));
 assert.deepEqual(Array.from(vm.runInContext('crop',context)),[.1,.2,1,1]);
 nodes.get('reset').onclick();
 assert.deepEqual(Array.from(vm.runInContext('crop',context)),[0,0,1,1]);
});
test('worker initialization failure releases controls so a new attempt is possible',async()=>{
 const {nodes,context}=setup();
 nodes.get('start').value=0;nodes.get('end').value=24;nodes.get('interval').value=1;
 vm.runInContext("source={title:'test',kind:'local'}",context);
 await nodes.get('generate').onclick();
 assert.equal(nodes.get('file').disabled,false);
 assert.equal(nodes.get('generate').disabled,false);
 assert.equal(nodes.get('processing').hidden,true);
 assert.equal(vm.runInContext('running',context),false);
 assert.match(nodes.get('error').textContent,/无法启动图像处理/);
});

test('unsupported local import unlocks both pickers, then the same file can be selected again',async()=>{
 const {nodes,context}=setup();const file=new File(['video'],'IMG_1000.MOV',{type:'video/quicktime'});
 nodes.get('video').mode='reject';nodes.get('file').files=[file];nodes.get('file').value='chosen';
 await nodes.get('file').onchange();
 assert.equal(nodes.get('file').value,'');assert.equal(nodes.get('file').disabled,false);assert.equal(nodes.get('file-other').disabled,false);
 assert.equal(vm.runInContext('objectURL',context),null);assert.equal(nodes.get('setup').hidden,true);assert.match(nodes.get('error').textContent,/格式或编码/);
 nodes.get('video').mode='accept';nodes.get('file-other').files=[file];await nodes.get('file-other').onchange();
 assert.equal(nodes.get('setup').hidden,false);assert.equal(nodes.get('import-panel').hidden,true);assert.equal(vm.runInContext('source.kind',context),'local');
 vm.runInContext('releaseVideo()',context);
});
test('cancel reading clears local source and allows a new selection; dismissing picker preserves current source',async()=>{
 const {nodes,context}=setup();nodes.get('video').mode='wait';nodes.get('file').files=[new File(['x'],'clip.mp4')];
 const pending=nodes.get('file').onchange();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(nodes.get('file-other').disabled,true);nodes.get('cancel-import').onclick();await pending;
 assert.equal(nodes.get('file-other').disabled,false);assert.equal(nodes.get('import-panel').hidden,true);assert.equal(vm.runInContext('objectURL',context),null);
 vm.runInContext("source={title:'retained'}",context);nodes.get('file').files=[];await nodes.get('file').onchange();
 assert.equal(vm.runInContext('source.title',context),'retained');
});

test('pagination value survives blur/change before Apply, unlike a file input',()=>{
 const {nodes,context}=setup();
 const field=nodes.get('page-rows');
 vm.runInContext("result={rows:[]}",context);
 field.value='12';field.oninput();
 // Clicking Apply first commits the number field and fires change in real browsers.
 field.onchange?.();field.emit('change');
 assert.equal(field.value,'12');
 assert.equal(vm.runInContext('readPageRows()',context),12);
 assert.match(nodes.get('pagination-status').textContent,/设置已修改/);
 assert.equal(nodes.get('apply-pagination').onclick,nodes.get('rebuild').onclick);
 for(const id of ['file','file-other'])assert.equal(typeof nodes.get(id).onchange,'function');
 const rows=Array.from({length:25},(_,id)=>({id,width:960,height:100}));
 const pages=planPages(rows,960,undefined,undefined,vm.runInContext('readPageRows()',context));
 assert.deepEqual(pages.map(p=>p.length),[12,12,1]);
 field.value='';field.oninput();field.onchange?.();
 assert.equal(vm.runInContext('readPageRows()',context),0);
});

test('round handles stay centered on the four corners and edge midpoints',()=>{
 const {nodes,context}=setup();
 const anchors=nodes.get('crop-frame').children.map(dot=>[dot.style.left,dot.style.top]);
 assert.deepEqual(anchors,cropHandles.map(([,x,y])=>[x*100+'%',y*100+'%']));
 const overlay=nodes.get('overlay');
 vm.runInContext('crop=[0,0,1,1];drawCrop()',context);
 assert.equal(overlay.style['--crop-inset'],'0% 0% 0% 0%');
 vm.runInContext('crop=[.125,0,.75,.75];drawCrop()',context);
 assert.equal(overlay.style['--crop-inset'],'0% 25% 25% 12.5%');
 assert.equal(nodes.get('crop-frame').children.length,8);
});
