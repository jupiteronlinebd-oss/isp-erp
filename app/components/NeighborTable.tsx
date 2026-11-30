import type {NeighborPage} from "../lib/mikrotik-neighbors";

export function NeighborTable({data}:{data:NeighborPage}){
  return <section aria-label="Connected neighbors"><h3>Connected neighbors</h3>
    {data.agent&&<p>Agent observations from the native neighbor table. Each link shows its last report.</p>}
    {data.state?.observed_at && <small>Last observation · {data.state.observed_at} UTC</small>}
    {!data.state ? <p>Awaiting first discovery.</p> : !data.state.available ? <p role="status">Neighbor table unavailable on the last poll.</p> :
      !data.rows.length && <p>No neighbors reported on this page.</p>}
    {!!data.rows.length && <div className="mk-w-table"><table><thead><tr><th>Identity / platform</th><th>Local → remote port</th><th>IP / MAC</th><th>Protocol</th></tr></thead>
    <tbody>{data.rows.map(n=><tr key={n.key}><td>{n.name}<small>{[n.platform,n.board,n.version].filter(Boolean).join(" · ")}</small></td>
    <td>{n.port}{n.seen&&<small>{n.seen} UTC</small>}{n.remotePort && " → "+n.remotePort}</td><td>{[n.address,n.address6,n.mac].filter(Boolean).join(" · ") || "—"}</td><td>{n.protocols.join(", ") || "Unreported"}</td></tr>)}</tbody></table></div>}
  </section>;
}
