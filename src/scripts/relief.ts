import { $,read } from './weather';

// The two local relief images cover the same rectangle in Web Mercator,
// from tile (271.5,179.5) to (280.5,185.5) at zoom 9.
type Center=[number,number];
const towns:[string,number,number][]=[
  ['Ljubljana',14.505,46.057],['Maribor',15.646,46.555],['Kranj',14.355,46.239],
  ['Bled',14.114,46.369],['Tržič',14.309,46.363],['Radovljica',14.174,46.344],
  ['Jesenice',14.063,46.436],['Kranjska Gora',13.785,46.484],['Bohinjska Bistrica',13.954,46.272],
  ['Kamnik',14.612,46.226],['Škofja Loka',14.307,46.166],['Vrba',14.146,46.387],
  ['Bovec',13.553,46.338],['Tolmin',13.734,46.182],['Nova Gorica',13.649,45.956],
  ['Koper',13.73,45.548],['Postojna',14.214,45.775],['Novo mesto',15.169,45.804],
  ['Celje',15.267,46.239],['Ptuj',15.87,46.42],['Murska Sobota',16.167,46.662],
  ['Velenje',15.11,46.36],['Slovenj Gradec',15.08,46.51],['Krško',15.49,45.96],
  ['Celovec',14.31,46.62],['Beljak',13.85,46.61],['Trst',13.77,45.65],['Reka',14.44,45.33]
];
const mercatorY=(lat:number)=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2;
export const savedView=read<{center:Center;zoom:number}|null>('mapView',null);
export const hasSavedView=Array.isArray(savedView?.center)&&savedView.center.length===2&&
  savedView.center.every(Number.isFinite)&&Number.isFinite(savedView.zoom);

const canvas=$<HTMLCanvasElement>('relief');
const context=canvas.getContext('2d')!;
const image=$<HTMLImageElement>('terrain');
let center:Center,zoom:number;

export function project(lon:number,lat:number){
  const scale=512*2**zoom;
  return {x:innerWidth/2+(lon-center[0])/360*scale,y:innerHeight/2+(mercatorY(lat)-mercatorY(center[1]))*scale};
}
export function drawRelief(at:Center,level:number){
  center=at;zoom=level;
  const w=innerWidth,h=innerHeight;
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  context.clearRect(0,0,w,h);
  const unit=2**level;
  const x=w/2+(271.5-(at[0]+180)/360*512)*unit;
  const y=h/2+(179.5-mercatorY(at[1])*512)*unit;
  if(image.naturalWidth)context.drawImage(image,x,y,9*unit,6*unit);
  context.font='500 12px system-ui';context.textAlign='center';
  context.lineWidth=3;context.strokeStyle='rgba(255,255,255,0.9)';context.fillStyle='#414b46';
  const labels:{x:number;y:number}[]=[];
  for(const [name,lon,lat] of towns){
    const p=project(lon,lat);
    if(p.x<0||p.y<65||p.x>w||p.y>h||labels.some(l=>Math.abs(p.x-l.x)<82&&Math.abs(p.y-l.y)<18))continue;
    labels.push(p);
    context.strokeText(name,p.x,p.y);context.fillText(name,p.x,p.y);
  }
}
image.onload=()=>drawRelief(center,zoom);
export function firstView(){
  if(hasSavedView)return drawRelief(savedView!.center,savedView!.zoom);
  const phone=innerWidth<768;
  const span=phone?0.17:3.22;
  const level=Math.log2(Math.max(100,Math.min(innerWidth-120,(innerHeight-(phone?230:150))*(phone?1.16:1.52)))*360/span/512);
  drawRelief(phone?[14.255,46.39]:[14.99,46.22],level);
}

// Upgrade instantly on repeat visits without competing with live readings on a cold start.
if('caches' in window){
  void caches.match('/relief-detail.webp').then(response=>{
    if(response)image.src='/relief-detail.webp';
  }).catch(()=>{});
}
