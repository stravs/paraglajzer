import { $ } from './weather';
import { context,view,world,type Position } from './relief';

const svg=document.getElementById('geography') as unknown as SVGSVGElement;
const labels=$('place-labels');
type Place=[name:string,x:number,y:number,rank:number,elevation:number];
const places:Place[]=[];
const tiles=new Map<string,HTMLImageElement>();
const names=new Map<Place,HTMLElement>();
let redraw:()=>void;
let fetching=false;
let details=false;
let timer=0;

export function regionPath(polygons:Position[][][]){
  return polygons.flatMap(poly=>poly.map(ring=>ring.map(([lon,lat],i)=>{
    const [x,y]=world(lon,lat);
    return (i?'L':'M')+Math.round(x*10000)+' '+Math.round(y*10000);
  }).join('')+'Z')).join('');
}

async function loadVectors(){
  if(fetching)return;
  fetching=true;
  try {
    if(!places.length){
      const response=await fetch('/geography.json');
      if(!response.ok)return;
      const data=await response.json() as {labels:Place[]}&Record<'lake'|'road'|'border'|'river',string>;
      for(const kind of ['lake','road','border','river'] as const){
        $('geo-'+kind).setAttribute('d',data[kind]);
      }
      places.push(...data.labels);
      $('relief').dataset.labels='true';
      redraw();
    }
    if(view.zoom>=10&&!details){
      const response=await fetch('/places.json',{priority:'low'});
      if(!response.ok)return;
      places.push(...await response.json() as Place[]);
      details=true;
      redraw();
    }
  }catch{/* The overview includes its own place labels. */}
  finally{fetching=false;}
}
export function prepareTerrain(render:()=>void){
  redraw=render;
  $('terrain').onload=render;
  window.addEventListener('online',()=>{
    for(const [key,image] of tiles)if(!image.naturalWidth)tiles.delete(key);
    loadVectors();
    redraw();
  });
  void loadVectors();
}

// Fetch only after a short pause. A fast pan should not download every crossed tile.
function requestVisible(paths:string[]){
  if(!details)void loadVectors();
  for(const path of paths){
    if(tiles.has(path))continue;
    const image=new Image();
    image.decoding='async';
    image.onload=redraw;
    image.src=path;
    tiles.set(path,image);
  }
  for(const key of tiles.keys()){
    if(tiles.size<=48)break;
    if(!paths.includes(key))tiles.delete(key);
  }
}
type Box={x:number;y:number;w:number;h:number};
let stations:Box[]=[];
export function avoidStations(boxes:Box[]){
  stations=boxes.filter(b=>b.x+b.w>0&&b.y+b.h>0&&b.x<innerWidth&&b.y<innerHeight);
  drawLabels();
}
function drawLabels(){
  const [cx,cy]=world(...view.center),unit=2**view.zoom;
  const x=innerWidth/2-cx*unit,y=innerHeight/2-cy*unit;
  const active=new Set<Place>();
  const occupied:{x:number;y:number;half:number}[]=[];
  for(const place of places){
    const [name,u,v,rank,elevation]=place;
    if(view.zoom<[0,7,8.5,10,10.5][rank])continue;
    const px=x+u*unit/10000,py=y+v*unit/10000;
    if(px<0||py<65||px>innerWidth||py>innerHeight)continue;
    const half=(name.length+(elevation?10:0))*3.6+7;
    if(stations.some(b=>px+half>b.x&&px-half<b.x+b.w&&py+11>b.y&&py-11<b.y+b.h))continue;
    if(occupied.some(p=>Math.abs(p.x-px)<half+p.half&&Math.abs(p.y-py)<21))continue;
    occupied.push({x:px,y:py,half});
    active.add(place);
    let node=names.get(place);
    if(!node){
      node=document.createElement('span');
      node.className='absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap text-shadow-[0_0_2px_white,0_0_4px_white,0_0_6px_white] '+
        (elevation?'text-[11px] font-medium text-stone-700':rank<=1?'text-[13px] font-semibold text-slate-700':'text-xs text-slate-600');
      node.textContent=elevation?`▲ ${name} ${elevation} m`:name;
      labels.appendChild(node);
      names.set(place,node);
    }
    node.style.transform=`translate(${Math.round(px)}px,${Math.round(py)}px)`;
  }
  for(const [place,node] of names)if(!active.has(place)){node.remove();names.delete(place);}
}
export function drawTerrain(padding:number){
  const [cx,cy]=world(...view.center),unit=2**view.zoom;
  const x=innerWidth/2-cx*unit,y=innerHeight/2-cy*unit;
  svg.setAttribute('viewBox',[-x-padding,-y-padding,innerWidth+2*padding,innerHeight+2*padding].map(n=>n*10000/unit).join(' '));
  drawLabels();
  clearTimeout(timer);
  if(view.zoom<9.5)return;
  const size=unit/4,visible:string[]=[];
  for(let i=Math.max(12,Math.floor(-x/size));i<=Math.min(33,Math.floor((innerWidth-x)/size));i++){
    for(let j=Math.max(3,Math.floor(-y/size));j<=Math.min(17,Math.floor((innerHeight-y)/size));j++){
      const path=`/terrain/${1086+i}-${718+j}.webp`;
      visible.push(path);
      const image=tiles.get(path);
      if(!image?.complete||!image.naturalWidth)continue;
      const left=Math.round(x+i*size),top=Math.round(y+j*size);
      context.drawImage(image,left,top,Math.round(x+(i+1)*size)-left,Math.round(y+(j+1)*size)-top);
    }
  }
  if(visible.some(path=>!tiles.has(path)))timer=window.setTimeout(()=>requestVisible(visible),120);
}
