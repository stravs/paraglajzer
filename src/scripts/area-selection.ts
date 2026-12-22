import { Bounds,type TerrainMap } from './terrain-map';
import { $ } from './weather';

type Rect={left:number;top:number;right:number;bottom:number};
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));

export function areaSelection(map:TerrainMap,count:(bounds:Bounds)=>number,apply:(bounds:Bounds)=>void){
  const dialog=$<HTMLDialogElement>('area-dialog'),frame=$('area-frame');
  const start=$('area-start'),confirm=$<HTMLButtonElement>('area-apply');
  const canvas=map.root;
  let rect:Rect;
  // Keep the frame off the list, which is always open on desktop.
  const limits=()=>({left:24+(innerWidth<768?0:$('list').offsetWidth),top:82,right:canvas.clientWidth-24,bottom:canvas.clientHeight-94});
  const bounds=()=>new Bounds(map.unproject([rect.left,rect.bottom]),map.unproject([rect.right,rect.top]));
  function update(){
    if(!dialog.open)return;
    const {left,top,right,bottom}=rect;
    Object.assign(frame.style,{left:left+'px',top:top+'px',width:right-left+'px',height:bottom-top+'px'});
    const n=count(bounds()),suffix=['postaj','postajo','postaji','postaje','postaje'][n%100]??'postaj';
    confirm.disabled=!n;
    confirm.textContent=n?`Prikaži ${n} ${suffix}`:'Ni postaj';
  }
  function open(x=canvas.clientWidth/2,y=canvas.clientHeight/2){
    map.stop();
    const area=limits();
    const w=Math.min(area.right-area.left,(canvas.clientWidth-area.left+24)*0.68);
    const h=Math.min(area.bottom-area.top,canvas.clientHeight*0.48);
    const left=clamp(x-w/2,area.left,area.right-w),top=clamp(y-h/2,area.top,area.bottom-h);
    rect={left,top,right:left+w,bottom:top+h};
    dialog.showModal();
    update();
  }
  start.hidden=false;
  start.addEventListener('click',()=>open());
  $('area-cancel').addEventListener('click',()=>dialog.close());
  confirm.addEventListener('click',()=>{dialog.close();apply(bounds());});
  map.on('resize',()=>{if(dialog.open)dialog.close();});

  // Only a stationary press on empty map starts selection. Leave drags and pinch zoom alone.
  let timer=0,origin={x:0,y:0};
  const cancel=()=>{clearTimeout(timer);timer=0;};
  canvas.addEventListener('pointerdown',event=>{
    cancel();
    if((event.target as Element).closest('.map-marker')||!event.isPrimary||event.button!==0||$('map-page').dataset.mode==='list')return;
    origin={x:event.clientX,y:event.clientY};
    timer=window.setTimeout(()=>{timer=0;open(origin.x,origin.y);},550);
  });
  window.addEventListener('pointermove',event=>{
    if(timer&&Math.hypot(event.clientX-origin.x,event.clientY-origin.y)>8)cancel();
  });
  for(const name of ['pointerup','pointercancel','blur'])window.addEventListener(name,cancel);
  canvas.addEventListener('contextmenu',event=>{if(timer||dialog.open)event.preventDefault();});

  function adjust(from:Rect,handle:string,dx:number,dy:number){
    const box=limits();
    const {left,right,top,bottom}=from;
    const min=Math.min(80,box.right-box.left,box.bottom-box.top);
    if(handle==='move'){
      dx=clamp(dx,box.left-left,box.right-right);
      dy=clamp(dy,box.top-top,box.bottom-bottom);
      rect={left:left+dx,right:right+dx,top:top+dy,bottom:bottom+dy};
    }else{
      rect={
        left:handle.includes('w')?clamp(left+dx,box.left,right-min):left,
        right:handle.includes('e')?clamp(right+dx,left+min,box.right):right,
        top:handle.includes('n')?clamp(top+dy,box.top,bottom-min):top,
        bottom:handle.includes('s')?clamp(bottom+dy,top+min,box.bottom):bottom
      };
    }
    update();
  }
  frame.addEventListener('pointerdown',event=>{
    if(!event.isPrimary||event.button!==0)return;
    const handle=(event.target as HTMLElement).closest<HTMLElement>('[data-handle]');
    if(!handle)return;
    const from=rect;
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove=e=>{
      if(e.pointerId===event.pointerId)adjust(from,handle.dataset.handle!,e.clientX-event.clientX,e.clientY-event.clientY);
    };
    handle.onlostpointercapture=()=>{handle.onpointermove=null;};
  });
  frame.addEventListener('keydown',event=>{
    const step=event.shiftKey?1:10;
    const delta={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[event.key];
    if(!delta)return;
    event.preventDefault();
    adjust(rect,(event.target as HTMLElement).dataset.handle!,delta[0],delta[1]);
  });
  return update;
}
