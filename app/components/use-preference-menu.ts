import {useEffect,useRef} from "react";
export function usePreferenceMenu(){
 const ref=useRef<HTMLDetailsElement>(null);
 function close(focus=false){const el=ref.current;if(!el?.open)return;el.open=false;if(focus)el.querySelector("summary")?.focus({preventScroll:true})}
 useEffect(()=>{const outside=(e:Event)=>{if(ref.current?.open&&!e.composedPath().includes(ref.current))close()};
  const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"&&ref.current?.open){e.preventDefault();close(true)}};
  document.addEventListener("pointerdown",outside,true);document.addEventListener("click",outside,true);document.addEventListener("keydown",escape);
  return()=>{document.removeEventListener("pointerdown",outside,true);document.removeEventListener("click",outside,true);document.removeEventListener("keydown",escape)}
 },[]);return {ref,close};
}
