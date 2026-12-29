// Normalize dark notation locally so translucent video backgrounds do not become ink.
export function prepareNotation(rgba,w,h) {
  const gray=new Uint8Array(w*h),blue=new Uint8Array(w*h);
  let darkSamples=0,samples=0;
  for(let i=0;i<gray.length;i++){
    const p=i*4,r=rgba[p],g=rgba[p+1],b=rgba[p+2];gray[i]=r;
    blue[i]=b-r>14&&b-g>4?(r>100?5:1):0;
    if(i%19===0){samples++;if(r<110)darkSamples++;}
  }
  const dark=darkSamples>samples*.5;
  if(dark){
    const stride=w+1,sums=new Uint32Array(stride*(h+1));
    for(let y=0;y<h;y++){let sum=0;for(let x=0;x<w;x++){sum+=gray[y*w+x];sums[(y+1)*stride+x+1]=sums[y*stride+x+1]+sum;}}
    const normalized=new Uint8Array(gray.length),radius=12;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const l=Math.max(0,x-radius),r=Math.min(w,x+radius+1),t=Math.max(0,y-radius),b=Math.min(h,y+radius+1);
      const background=(sums[b*stride+r]-sums[t*stride+r]-sums[b*stride+l]+sums[t*stride+l])/((r-l)*(b-t));
      normalized[y*w+x]=255-Math.max(0,Math.min(255,(gray[y*w+x]-background-1)*20));
    }
    return {gray:normalized,blue,dark};
  }
  return {gray,blue,dark};
}
