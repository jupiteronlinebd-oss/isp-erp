type Color = number[];
const clear: Color = [0,0,0,0];
const dark: Color = [0,0,0,1];
const light: Color = [255,255,255,1];

function rgb(value: string): Color | undefined {
  if (!/^rgba?\(/.test(value)) return;
  const parts = value.match(/[\d.]+/g)?.map(Number);
  return parts && parts.length>=3 ? [parts[0],parts[1],parts[2],parts[3]??1] : undefined;
}
function over(fg: Color, bg: Color): Color {
  return fg.slice(0,3).map((channel,i)=>channel*fg[3]+bg[i]*(1-fg[3])).concat(1);
}
function luminance(color: Color) {
  const linear=color.slice(0,3).map(value=>{const n=value/255;return n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4;});
  return 0.2126*linear[0]+0.7152*linear[1]+0.0722*linear[2];
}
function contrast(a:Color,b:Color) {
  const x=luminance(a),y=luminance(b);
  return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);
}

// Custom fields and older route components can supply their own surface and ink.
// Only correct visible text that is too close to its effective background.
export function watchReadableInk(root: HTMLElement) {
  // Optional contrast correction must not reject the dark-mode effect on older WebViews.
  if (typeof MutationObserver !== "function") return () => {};
  const marker="data-erp-ink";
  let pending=0;
  const marked=new Set<Element>();
  const options: MutationObserverInit={subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:["class","style","open","hidden","data-state","aria-expanded"]};
  const observer=new MutationObserver(schedule);
  function schedule(){if(!pending)pending=window.setTimeout(refresh,70);}
  function refresh(){
    pending=0;
    observer.disconnect();
    for(const node of marked)node.removeAttribute(marker);
    marked.clear();
    const cache=new Map<Element,Color[]>();
    function surfaces(el:Element|null):Color[] {
      if(!el)return [light];
      const saved=cache.get(el);
      if(saved)return saved;
      const style=getComputedStyle(el);
      const fill=rgb(style.backgroundColor)??clear;
      const base=fill[3]===1?[fill]:surfaces(el.parentElement).map(bg=>over(fill,bg));
      const stops=style.backgroundImage.includes("gradient(")?(style.backgroundImage.match(/rgba?\([^)]*\)/g)??[]).map(rgb).filter((c):c is Color=>!!c):[];
      const result=stops.length?stops.flatMap(stop=>base.map(bg=>over(stop,bg))):base;
      cache.set(el,result);return result;
    }
    const corrections:Array<[Element,string]>=[];
    // A viewport scan skips off-screen and closed menu trees, including long ledgers.
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT,{acceptNode(el){
      const {top,bottom,width,height}=(el as Element).getBoundingClientRect();
      if(width&&height&&(bottom < -80||top>innerHeight+80))return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }});
    while(walker.nextNode()){
      const el=walker.currentNode as HTMLElement;
      if(!(el instanceof HTMLElement)||!el.getClientRects().length)continue;
      if(!el.matches("input:not([type=hidden],[type=checkbox],[type=radio],[type=color]),textarea,select")&&
         !Array.from(el.childNodes).some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent?.trim()))continue;
      const style=getComputedStyle(el), fg=rgb(style.color);
      if(!fg||style.visibility!=="visible")continue;
      const bgs=surfaces(el);
      const score=(ink:Color)=>Math.min(...bgs.map(bg=>contrast(over(ink,bg),bg)));
      const required=parseFloat(style.fontSize)>=24||(parseFloat(style.fontSize)>=18.67&&Number(style.fontWeight)>=700)?3:4.5;
      const original=score(fg);
      if(original>=required)continue;
      const white=score(light),black=score(dark);
      if(Math.max(white,black)>original)corrections.push([el,white>=black?"light":"dark"]);
    }
    for(const [el,ink] of corrections){el.setAttribute(marker,ink);marked.add(el);}
    observer.observe(root,options);
  }
  schedule();
  window.addEventListener("resize",schedule);
  document.addEventListener("scroll",schedule,true);
  return ()=>{clearTimeout(pending);observer.disconnect();window.removeEventListener("resize",schedule);document.removeEventListener("scroll",schedule,true);for(const el of marked)el.removeAttribute(marker);};
}

