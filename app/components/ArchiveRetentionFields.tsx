import {defaultArchiveDays,retentionChoices,type ArchiveMode,type ArchivePolicy} from "../lib/local-archive-policy";

export function ArchiveRetentionFields({value,onChange,allowInherit=false}:{value:ArchivePolicy;onChange:(patch:Partial<ArchivePolicy>)=>void;allowInherit?:boolean}){
  const preset=retentionChoices.some(p=>p.days===value.retention_days);
  const mode=value.retention_mode==="legacy"?(preset?"preset":"custom"):value.retention_mode;
  const selection=mode==="preset"?String(value.retention_days):mode;
  function choose(raw:string){
    if(/^\d+$/.test(raw)){onChange({retention_mode:"preset",retention_days:Number(raw)});return}
    onChange({retention_mode:raw as ArchiveMode,retention_days:value.retention_days||defaultArchiveDays});
  }
  return <fieldset data-menu-key="archive-retention" style={{display:"grid",gap:8,minWidth:0,border:"1px solid var(--line)",borderRadius:8}}>
    <legend>Archive retention</legend>
    <label>Retention period<select value={selection} onChange={e=>choose(e.currentTarget.value)}>
      {retentionChoices.map(p=><option key={p.days} value={p.days}>{p.label}</option>)}
      <option value="lifetime">Lifetime (until disk threshold or storage limit)</option><option value="custom">Custom days</option>
      {allowInherit&&<option value="inherit">Use ISP disk settings</option>}
    </select></label>
    {mode==="custom"&&<label>Custom retention days<input type="number" required min={1} max={3650} value={value.retention_days||""} onChange={e=>onChange({retention_mode:"custom",retention_days:Number(e.target.value)})}/></label>}
    {mode==="custom"&&value.retention_days<548&&<p role="alert">BTRC compliance warning · Selected retention is below the 548-day policy minimum.</p>}
    {mode!=="inherit"&&<label>Disk usage threshold (%)<input type="number" required min={50} max={95} value={value.disk_threshold_percent||""} onChange={e=>onChange({disk_threshold_percent:Number(e.target.value)})}/></label>}
    <small>At the threshold, the collector reclaims its oldest completed local log archives first. Available disk space can shorten local history.</small>
  </fieldset>;
}
