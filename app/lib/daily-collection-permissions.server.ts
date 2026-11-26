import {hasPermission,type StaffSession} from "./auth.server";
export const isGlobalCollectionAdmin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
export const canDeleteCollection=(s:StaffSession)=>hasPermission(s,"payments.approve")&&hasPermission(s,"payments.collection.delete");
export const canReverseCollection=(s:StaffSession)=>hasPermission(s,"payments.collection.reverse");
export const isScopedCollectionAdmin=(s:StaffSession)=>!isGlobalCollectionAdmin(s)&&hasPermission(s,"payments.collection.delete");
