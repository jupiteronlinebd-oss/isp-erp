import { useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

export type NetworkLocationOptions = {
  branches: { id: number; name: string; branch_code?: string; whole_branch?: number; can_unassign?: number }[];
  pops: { id: number; name: string; branch_id: number }[];
};

const labelStyle = {display:"grid", gap:5, fontSize:13, fontWeight:600};
const selectStyle = {minWidth:0, width:"100%", minHeight:40, padding:"6px 10px", borderRadius:8,
  border:"1px solid var(--erp-border,#cbd5e1)", color:"var(--erp-text,inherit)", background:"var(--erp-card,#fff)"};

export function NetworkLocationFields({branches, pops, initial, allowUnassigned = false, form}: NetworkLocationOptions & {
  initial?: {branch_id: number | null; pop_id: number | null};
  allowUnassigned?: boolean;
  form?: string;
}) {
  const { t } = useUiLanguage();
  const [chosen, setChosen] = useState<number | null | undefined>(undefined);
  const branchId = chosen === undefined
    ? initial ? initial.branch_id : branches.length === 1 ? branches[0].id : null
    : chosen;
  const branch = branches.find(item => item.id === branchId);
  const locations = pops.filter(item => item.branch_id === branchId);
  const wholeBranch = branch?.whole_branch !== 0;
  const initialPop = initial && chosen === undefined ? initial.pop_id
    : !wholeBranch && locations.length === 1 ? locations[0].id : null;
  return <>
    <label style={labelStyle}>{t("Branch")}<select style={selectStyle} name="branch_id" form={form} required={!allowUnassigned} value={branchId ?? ""}
      onChange={event => setChosen(Number(event.currentTarget.value) || null)}>
      <option value="">{t(allowUnassigned ? "Main / Unassigned" : "Select branch")}</option>
      {branches.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    <label style={labelStyle}>{t("POP")}<select style={selectStyle} key={String(branchId) + ":" + String(initialPop)} name="pop_id" form={form}
      defaultValue={initialPop ?? ""} disabled={!branch} required={Boolean(branch) && !wholeBranch}>
      <option value="">{t(wholeBranch ? "Whole Branch" : "Select POP")}</option>
      {locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
  </>;
}
