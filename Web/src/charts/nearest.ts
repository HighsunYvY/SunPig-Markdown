import { compute } from "../layoutBridge";

export type Hit = {index:number;close:number[]};

// Keep the projection in Swift until the chart leaves the native cache.
// Coalesce concurrent registration without caching individual pointer moves.
export function nearest(xs:number[], ys:(i:number)=>number[], scatter:boolean, radius?:(i:number)=>number) {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  let registered = false, pending:Promise<Hit|null>|undefined;
  return async (x:number,y:number):Promise<Hit>=>{
    if (pending) await pending;
    if (registered) {
      const hit = await compute<Hit|null>("point",{id,x,y});
      if (hit) return hit;
    }
    const geometry = {xs,ys:xs.map((_,i)=>ys(i)),scatter,radii:radius && xs.map((_,i)=>radius(i))};
    pending = compute<Hit|null>("point",{id,x,y,geometry});
    try {
      const hit = await pending;
      registered = !!hit;
      return hit ?? {index:-1,close:[]};
    } finally { pending = undefined; }
  };
}
