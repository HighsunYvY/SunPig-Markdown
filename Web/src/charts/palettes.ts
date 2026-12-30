// A categorical palette preserves identities by index. A continuous palette
// samples the whole strip, including both endpoints, for the visible count.
export const palettes = [
  {id:"sea-salt-coral", name:"海盐珊瑚", gradient:false,
    // U米 · 科研配色｜海盐珊瑚篇. The ninth accent is for scatter only.
    colors:["#5878A6","#F4A7AE","#A6D0C6","#FBD9C9","#A7C7E7","#DADDE3","#CFEAF6","#F7FAFC","#B26070"]},
  {id:"blue-pink", name:"蓝粉渐变", gradient:true,
    colors:["#1F3B73","#3A5A96","#5C7FB8","#8AA6CE","#B3C4E0","#D4C2D2","#E3AEBE","#EFA5B4"]}
] as const;

export type Palette = typeof palettes[number]["id"];
export const defaultPalette: Palette = palettes[0].id;

// Piecewise sRGB interpolation keeps all eight supplied colours exact when
// there are eight categories. No values, ranks or observation order change.
export function paletteColors(id: Palette, count: number, byRow = false) {
  const {colors,gradient} = palettes.find(item=>item.id===id)!;
  return Array.from({length:count},(_,i)=>{
    if (!gradient) return colors[byRow ? 0 : i];
    const t = i * (colors.length-1) / Math.max(1,count-1);
    const j = Math.floor(t);
    if (j===t) return colors[j];
    const channel = (hex:string,k:number)=>parseInt(hex.slice(k,k+2),16);
    return "#" + [1,3,5].map(k=>{
      const a = channel(colors[j],k), b = channel(colors[j+1],k);
      return Math.round(a+(b-a)*(t-j)).toString(16).padStart(2,"0");
    }).join("").toUpperCase();
  });
}

// Choose the higher-contrast text for an opaque stacked segment. Keep this
// independent of system appearance and support WebViews without contrast-color().
export function segmentText(ink:string) {
  const [r,g,b] = [1,3,5].map(i=>{
    const c = parseInt(ink.slice(i,i+2),16)/255;
    return c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4;
  });
  const luminance = .2126*r + .7152*g + .0722*b;
  return 1.05/(luminance+.05) > (luminance+.05)/.05 ? "#fff" : "#000";
}

// Each panel and its legend use one small set of CSS tokens. Previewing a
// palette never touches the Markdown, reloads the file or rebuilds SVG paths.
const scopes = new WeakMap<HTMLElement,{count:number;byRow:boolean}>();
function paint(scope:HTMLElement,id:Palette) {
  const shape = scopes.get(scope);
  if (!shape) return;
  paletteColors(id,shape.count,shape.byRow).forEach((ink,i)=>{
    scope.style.setProperty("--series-"+i,ink);
    scope.style.setProperty("--on-series-"+i,segmentText(ink));
    // On dark paper lift the navy end of thin lines gradually. A single
    // brighter first stroke would reverse the order of neighbouring blues.
    const t = 2*i/(shape.count-1);
    if (id==="blue-pink" && !shape.byRow && t<1) {
      const lift = Math.round(33*(1-t*t));
      scope.style.setProperty("--trace-"+i,`light-dark(${ink},color-mix(in srgb,${ink} ${100-lift}%,white))`);
    } else scope.style.removeProperty("--trace-"+i);
  });
}

export function colorScope(scope:HTMLElement, count:number, byRow = false) {
  scopes.set(scope,{count:Math.max(2,count),byRow});
  const figure = scope.closest<HTMLElement>("figure.sp-chart");
  paint(scope,(figure?.dataset.palette ?? defaultPalette) as Palette);
}

export function applyPalette(figure:HTMLElement, id:Palette) {
  figure.dataset.palette = id;
  paint(figure,id);
  for (const panel of figure.querySelectorAll<HTMLElement>(".sp-panel")) paint(panel,id);
}
