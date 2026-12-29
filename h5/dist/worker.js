import {ScoreEngine} from './engine.js?v=1.8.1';
let engine=new ScoreEngine();
self.onmessage=({data})=>{
  try{
    if(data.type==='reset'){engine=new ScoreEngine({appearance:data.appearance,layout:data.layout});self.postMessage({id:data.id,ok:true});}
    if(data.type==='frame'){
      const archived=[];
      const summary=engine.add(new Uint8ClampedArray(data.buffer),data.width,data.height,data.time,archived);
      self.postMessage({id:data.id,summary,archived},archived.map(row=>row.pixels.buffer));
    }
    if(data.type==='finish'){
      const result=engine.result();
      engine=new ScoreEngine();
      const buffers=result.rows.filter(r=>r.pixels).map(r=>r.pixels.buffer);
      if(result.header)buffers.push(result.header.pixels.buffer);
      self.postMessage({id:data.id,result},buffers);
    }
  }catch(error){self.postMessage({id:data.id,error:error.message||'画面分析失败。'});}
};
