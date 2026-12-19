// Compass labels used by both vetr and Skytech tables; the wind comes from this direction.
export const degrees:Record<string,number>={S:0,SV:45,V:90,JV:135,J:180,JZ:225,Z:270,SZ:315};
export const speed=(n:number|null)=>n===null?'—':n.toFixed(1);
// Arrow points downwind. Average inside, gust on the rim.
export function arrowShape(deg:number|undefined,inner:string,outer=inner) {
  const shape=deg===undefined?'<circle r="7"':'<path d="M0 -14 L8 11 L0 7 L-8 11 Z" transform="rotate('+(deg+180)+')"';
  const halo=deg===undefined?'<circle r="7" fill="white" stroke="white" stroke-width="7"/>':'';
  return halo+shape+' fill="'+inner+'" stroke="'+outer+'" stroke-width="3.5" stroke-linejoin="round"/>';
}
