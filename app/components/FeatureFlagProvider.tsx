import {createContext,useContext,useMemo,type ReactNode} from "react";
import type {StaffUi} from "../lib/ui-catalog";
import {projectFeatureConfig,isFeatureEnabled,type FeatureConfig} from "../lib/feature-config";
const Context=createContext<FeatureConfig>(Object.freeze(Object.create(null)));
export function FeatureFlagProvider({ui,children}:{ui:StaffUi|null|undefined;children:ReactNode}){
 const config=useMemo(()=>projectFeatureConfig(ui),[ui]);
 return <Context.Provider value={config}>{children}</Context.Provider>;
}
export function useFeatureConfig(){
 const config=useContext(Context);
 return {isFeatureEnabled:(key:string)=>isFeatureEnabled(config,key)};
}
export function FeatureGate({feature,children}:{feature:string;children:ReactNode}){
 const {isFeatureEnabled:enabled}=useFeatureConfig();
 return enabled(feature)?<>{children}</>:null;
}
