import { sizeCache } from "./sizeCache.ts";

// Sampling a fragment at a UTF-16 boundary must not split a surrogate pair.
export function sampleText(text:string,limit:number) {
  return text.slice(0,limit+Number((text.codePointAt(limit-1)??0)>0xffff));
}

// Only send the possible YAML header over the native bridge. The solver
// still validates delimiters and computes offsets in the original UTF-16 text.
export function frontMatterPrefix(text: string): string | undefined {
  if (!/^---[ \t]*\n/.test(text)) return;
  const end = /\n(?:---|\.\.\.)[ \t]*(?=\n|$)/.exec(text);
  if (end) return text.slice(0, end.index + end[0].length);
}

// Store JSON, never the mutable objects the renderer attaches to the DOM.
const recent = sizeCache<string>({entries: 128, total: 1_500_000, perEntry: 500_000, refreshOnHit: true});
let generation = 0;
export function resetLayout() {
  recent.clear();
  generation++;
}

type Port = {postMessage(key:string):Promise<string>};
type Pending = {key:string; resolve:(result:string)=>void; reject:(error:unknown)=>void};
type Reply = {result:string; error?:string};
const queued = new Map<string,Promise<string>>();
let pending:Pending[] = [];
let length = 0;

async function flush(bridge:Port) {
  const jobs=pending;
  pending=[];
  length=0;
  if (!jobs.length) return;
  try {
    if (jobs.length===1) {
      jobs[0].resolve(await bridge.postMessage(jobs[0].key));
      return;
    }
    const replies:Reply[]=JSON.parse(await bridge.postMessage("batch:"+JSON.stringify(jobs.map(j=>j.key))));
    if (replies.length!==jobs.length) throw Error("原生排版响应不完整。");
    replies.forEach((reply,i)=>reply.error ? jobs[i].reject(Error(reply.error)) : jobs[i].resolve(reply.result));
  } catch (error) {
    for (const job of jobs) job.reject(error);
  }
}

function chartRequest(port:Port,key:string) {
  const shared=queued.get(key);
  if (shared) return shared;
  if (pending.length>=64 || length+key.length>1_000_000) void flush(port);
  const job=new Promise<string>((resolve,reject)=>{
    if (!pending.length) queueMicrotask(()=>void flush(port));
    pending.push({key,resolve,reject});
    length+=key.length;
  }).finally(()=>queued.delete(key));
  queued.set(key,job);
  return job;
}

const privateOperations = new Set([
  "findQuery","findPosition","frontSpan","blockText","suggestions","styleTargets","chartInput","write",
  "imageEdit","files","tableInsertion","inspectMath","resources","snapshot","snapshotEdit","tsv","point",
  "document","counts","edit","field","imageMapping","reconcile","grid","block","completion","layoutEdit",
  "textStyle","manifest","replacement"
]);
const chartOperations = new Set([
  "wrap","chartOptions","chartSheet","chartMetrics","chartLabels","timeline","labels","chartRows","traces",
  "frame","bars","axis","selection","plot","table","statistics"
]);

export async function compute<T>(operation: string, input: unknown): Promise<T> {
  const bridge = (window as any).webkit?.messageHandlers?.layoutBridge;
  if (!bridge) throw Error("无法连接原生排版引擎，请重新打开文档。");
  const key = operation + ":" + JSON.stringify(input);
  // An edit carries private, often unique text. Keep it out of the layout LRU.
  if (privateOperations.has(operation))
    return JSON.parse(await bridge.postMessage(key));
  const cached = recent.get(key);
  if (cached !== undefined) return JSON.parse(cached);
  const revision = generation;
  let result: string;
  try { result = await (chartOperations.has(operation)?chartRequest(bridge,key):bridge.postMessage(key)); }
  catch (e) { throw e instanceof Error ? e : new Error(String(e)); }
  const value = JSON.parse(result);
  if (generation === revision) recent.add(key, result);
  return value;
}
