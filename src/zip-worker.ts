import {Zip,ZipDeflate,strToU8} from 'fflate';

// Hand off compressed bytes to browser-managed Blob storage in bounded blocks.
const blocks:Blob[]=[];
let chunks:BlobPart[]=[];
let buffered=0;
const zip=new Zip((error,chunk,final)=>{
  if(error)throw error;
  chunks.push(chunk.slice().buffer);
  buffered+=chunk.byteLength;
  if(final || buffered>=4*1024*1024){
    blocks.push(new Blob(chunks));chunks=[];buffered=0;
  }
  if(final)self.postMessage(new Blob(blocks,{type:'application/zip'}));
});

self.onmessage=({data}:MessageEvent<{name:string,text:string}|undefined>)=>{
  if(!data){zip.end();return;}
  const stream=new ZipDeflate(data.name,{level:3});
  zip.add(stream);
  const content=data.text;
  let start=0;
  while(start+262144<content.length){
    let end=start+262144;
    if(/[\uD800-\uDBFF]/.test(content[end-1]))end--;
    stream.push(strToU8(content.slice(start,end)),false);
    start=end;
  }
  stream.push(strToU8(content.slice(start)),true);
  self.postMessage(null);
};
