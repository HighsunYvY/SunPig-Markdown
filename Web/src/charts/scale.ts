import { compute } from "../layoutBridge";
import type { Options } from "./data";

export type Axis = { ticks: number[]; at: (value: number) => number };

type Domain = {low:number;high:number;ticks:number[]};
export async function axis(min:number,max:number,count:number,exact=false,log=false):Promise<Axis> {
  const {low,high,ticks}=await compute<Domain>("axis",{min,max,count,exact,log});
  return {ticks,at:n=>((log?Math.log10(n):n)-low)/(high-low)};
}

export async function formatter(o:Pick<Options,"format"|"digits">,series:{values:(number|null|undefined)[]}[]) {
  const values=Array.from(new Set(series.flatMap(s=>s.values.filter((n):n is number=>n!=null))));
  const labels=await compute<string[]>("labels",{format:o.format,digits:o.digits,values,ticks:false});
  const index=new Map(values.map((n,i)=>[n,labels[i]]));
  return (n:number)=>index.get(n)!;
}

export function ticks(axis:Axis,percent=false,pp=false,digits?:number) {
  return compute<string[]>("labels",{values:axis.ticks,format:pp?"pp":percent?"percent":"number",digits,ticks:true});
}
