import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { byDashboardOrder } from "../lib/dashboard-layout";

type RowProps = {className:string; label?:string; heading?:ReactNode; children:ReactNode};
type CardProps = {"data-dash-card":string; hidden?:boolean};

export function CardRow({className,label,children,heading}:RowProps) {
  const grid=<div className={className} aria-label={label}>{children}</div>;
  return heading ? <section className="jbd-panel jbd-ops-row"><div className="jbd-panel-head">{heading}</div>{grid}</section> : grid;
}

// Keep matching neighbours in the same responsive grid, including after a move between sections.
export function DashboardCardRows({children,order}:{children:ReactNode;order:string[]}) {
  const entries=Children.toArray(children).flatMap(row=>{
    if(!isValidElement<RowProps>(row)) return [];
    return Children.toArray(row.props.children).flatMap(card=>
      isValidElement<CardProps>(card) && !card.props.hidden ? [{row:row.props,card}] : []);
  });
  const runs:{row:RowProps;cards:ReactElement<CardProps>[]}[]=[];
  for(const entry of byDashboardOrder(entries,order,entry=>entry.card.props["data-dash-card"])) {
    const last=runs[runs.length-1];
    if(last?.row===entry.row) last.cards.push(entry.card);
    else runs.push({row:entry.row,cards:[entry.card]});
  }
  const headings=new Set<string>();
  return <>{runs.map(({row,cards})=>{
    const heading=headings.has(row.className)?undefined:row.heading;
    headings.add(row.className);
    return <CardRow key={cards[0].props["data-dash-card"]} {...row} heading={heading}>
      {cards.map(card=><Fragment key={card.props["data-dash-card"]}>{card}</Fragment>)}
    </CardRow>;
  })}</>;
}
