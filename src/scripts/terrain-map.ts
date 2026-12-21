import { $,save } from './weather';
import { drawRelief,project,world,view,unproject,type Position } from './relief';
import { drawTerrain,prepareTerrain } from './terrain';

export type {Position};
export class Bounds {
  constructor(private sw:Position,private ne:Position){}
  contains([lon,lat]:Position){
    return lon>=this.sw[0]&&lon<=this.ne[0]&&lat>=this.sw[1]&&lat<=this.ne[1];
  }
}

// Small distances only, for grouping cameras with a weather station.
export function meters([x,y]:Position,[lon,lat]:Position){
  return 111195*Math.hypot((x-lon)*Math.cos((y+lat)*Math.PI/360),y-lat);
}

export class Marker {
  offset=0;
  constructor(readonly element:HTMLElement,public at:Position,top=false){
    element.classList.add('map-marker','absolute','top-0','left-0','w-max','-translate-x-1/2');
    if(!top)element.classList.add('-translate-y-1/2');
  }
  addTo(map:TerrainMap){
    pins.add(this);
    map.scene.appendChild(this.element);
    this.draw();
    return this;
  }
  draw(){
    const {x,y}=project(...this.at);
    this.element.style.transform=`translate(${Math.round(x)}px,${Math.round(y+this.offset)}px)`;
  }
  remove(){
    pins.delete(this);
    this.element.remove();
  }
}

const pins=new Set<Marker>();
type Point={x:number;y:number};
const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(v,hi));
function gesture(points:Point[]){
  const [a,b]=points;
  return b?{x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))}:{...a,d:1};
}

export class TerrainMap {
  readonly root=$('map');
  readonly scene=document.createElement('div');
  // Keep view at the rendered coordinates while the compositor moves the scene.
  private camera={...view};
  private padding=0;
  private scaleAtRest=0;
  private animation=0;
  private wheelTimer=0;
  private frame=0;
  constructor(){
    this.scene.className='absolute inset-0 will-change-transform';
    for(const id of ['relief','geography','place-labels'])this.scene.appendChild($(id));
    this.root.appendChild(this.scene);
    this.resize();
    this.set(view.center,view.zoom);
    this.scaleAtRest=this.camera.zoom;
    this.draw();
    prepareTerrain(()=>this.schedule());
    this.inputs();
    window.addEventListener('resize',()=>{
      this.resize();
      this.set(this.camera.center,this.camera.zoom);
      this.root.dispatchEvent(new Event('resize'));
      this.finish();
    });
  }
  on(name:'resize'|'moveend'|'zoomend',listener:()=>void){this.root.addEventListener(name,listener);}
  project(at:Position){return project(...at);}
  unproject(p:Position){return unproject(...p);}
  private resize(){
    // Extra overview pixels cover the edges during a drag without fetching more tiles.
    this.padding=Math.min(448,Math.ceil(Math.max(innerWidth,innerHeight)/2));
    for(const id of ['relief','geography']){
      Object.assign($(id).style,{
        position:'absolute',left:-this.padding+'px',top:-this.padding+'px',
        width:innerWidth+2*this.padding+'px',height:innerHeight+2*this.padding+'px',
      });
    }
  }
  private draw(){
    this.frame=0;
    this.scene.style.transform='';
    drawRelief(this.camera.center,this.camera.zoom,this.padding);
    drawTerrain(this.padding);
    for(const pin of pins)pin.draw();
  }
  private schedule(){
    if(!this.frame&&!this.scene.style.transform)this.frame=requestAnimationFrame(()=>this.draw());
  }
  private set(center:Position,zoom:number){
    const min=Math.log2(Math.max(innerWidth/8.34,innerHeight/5.34));
    zoom=clamp(zoom,min,14);
    const [x,y]=world(...center);
    const w=innerWidth/(2*2**zoom),h=innerHeight/(2*2**zoom);
    this.camera={center:unproject(innerWidth/2,innerHeight/2,[clamp(x,.32+w,8.66-w),clamp(y,.34+h,5.68-h)],zoom),zoom};
  }
  private move(){
    cancelAnimationFrame(this.frame);
    this.frame=0;
    const [x,y]=world(...view.center),[cx,cy]=world(...this.camera.center);
    const unit=2**this.camera.zoom,scale=unit/2**view.zoom;
    const dx=(x-cx)*unit,dy=(y-cy)*unit;
    // Rebase only when the viewport would expose the edge of the buffered image.
    if(Math.abs(dx)+innerWidth/2>(innerWidth/2+this.padding)*scale||
       Math.abs(dy)+innerHeight/2>(innerHeight/2+this.padding)*scale){
      this.draw();
      return;
    }
    this.scene.style.transform=`translate3d(${dx}px,${dy}px,0) scale(${scale})`;
  }
  private finish(){
    cancelAnimationFrame(this.frame);
    this.draw();
    save('mapView',{center:view.center,zoom:view.zoom});
    if(view.zoom!==this.scaleAtRest){
      this.scaleAtRest=view.zoom;
      this.root.dispatchEvent(new Event('zoomend'));
    }
    this.root.dispatchEvent(new Event('moveend'));
  }
  private cancel(){
    cancelAnimationFrame(this.animation);
    clearTimeout(this.wheelTimer);
  }
  stop(){
    this.cancel();
    if(this.scene.style.transform)this.finish();
  }
  // Keep the point under the fingers fixed when the scale changes.
  private shift(from:Point,to:Point,delta:number){
    const anchor=world(...unproject(from.x,from.y,world(...this.camera.center),this.camera.zoom));
    const zoom=clamp(this.camera.zoom+delta,Math.log2(Math.max(innerWidth/8.34,innerHeight/5.34)),14);
    this.set(unproject(innerWidth-to.x,innerHeight-to.y,anchor,zoom),zoom);
    this.move();
  }
  zoomAt(point:Point,delta:number){
    this.stop();
    this.shift(point,point,delta);
    this.finish();
  }
  easeTo({center,zoom,offset}:{center:Position;zoom:number;offset:Position}){
    this.stop();
    const target=unproject(innerWidth/2-offset[0],innerHeight/2-offset[1],world(...center),zoom);
    const [x,y]=view.center,z=view.zoom,start=performance.now();
    const step=(now:number)=>{
      const t=matchMedia('(prefers-reduced-motion: reduce)').matches?1:1-(1-clamp((now-start)/300,0,1))**3;
      this.set([x+(target[0]-x)*t,y+(target[1]-y)*t],z+(zoom-z)*t);
      if(t<1){this.move();this.animation=requestAnimationFrame(step);}
      else this.finish();
    };
    this.animation=requestAnimationFrame(step);
  }
  private inputs(){
    const root=this.root,points=new Map<number,Point>();
    let moved=false;
    const point=(e:MouseEvent)=>({x:e.clientX,y:e.clientY});
    root.addEventListener('pointerdown',e=>{
      if(e.button!==0)return;
      if(!points.size)this.stop();
      moved=points.size>0;
      points.set(e.pointerId,point(e));
      (e.target as Element).setPointerCapture(e.pointerId);
    });
    root.addEventListener('pointermove',e=>{
      const last=points.get(e.pointerId);
      if(!last)return;
      if(!moved&&Math.hypot(e.clientX-last.x,e.clientY-last.y)<5)return;
      moved=true;
      const before=gesture([...points.values()]);
      points.set(e.pointerId,point(e));
      const after=gesture([...points.values()]);
      this.shift(before,after,Math.log2(after.d/before.d));
    });
    const up=(e:PointerEvent)=>{
      if(points.delete(e.pointerId)&&!points.size&&moved)this.finish();
    };
    root.addEventListener('pointerup',up);
    root.addEventListener('pointercancel',up);
    root.addEventListener('lostpointercapture',up);
    root.addEventListener('click',e=>{
      if(moved&&e.detail){e.stopImmediatePropagation();e.preventDefault();}
    },true);
    root.addEventListener('wheel',e=>{
      e.preventDefault();
      this.cancel();
      const dy=e.deltaY*(e.deltaMode===1?16:1);
      this.shift(point(e),point(e),clamp(-dy/(e.ctrlKey?70:320),-1,1));
      this.wheelTimer=window.setTimeout(()=>this.finish(),120);
    },{passive:false});
    root.addEventListener('dblclick',e=>{
      if((e.target as Element).closest('.map-marker'))return;
      this.zoomAt(point(e),e.shiftKey?-1:1);
    });
    root.addEventListener('keydown',e=>{
      if(e.target!==root)return;
      const delta={ArrowLeft:[80,0],ArrowRight:[-80,0],ArrowDown:[0,-80],ArrowUp:[0,80],'+':[0,0,1],'=':[0,0,1],'-':[0,0,-1]}[e.key];
      if(!delta)return;
      e.preventDefault();
      const x=innerWidth/2,y=innerHeight/2;
      this.shift({x,y},{x:x+delta[0],y:y+delta[1]},delta[2]??0);
      this.finish();
    });
  }
}
