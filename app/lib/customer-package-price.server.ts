// The public-facing quote contains only the amount billable to this customer.
export const retailPriceJoins=`
 LEFT JOIN pops owner_pop ON owner_pop.id=r.pop_id AND owner_pop.branch_id IS r.branch_id
 LEFT JOIN package_tariff_rates pop_rate ON pop_rate.package_id=p.id AND pop_rate.scope='pop:'||r.pop_id
 LEFT JOIN package_tariff_rates branch_rate ON branch_rate.package_id=p.id AND branch_rate.scope='branch:'||r.branch_id
 LEFT JOIN package_tariff_rates global_rate ON global_rate.package_id=p.id AND global_rate.scope='global'`;
export const retailPriceSql=`CASE WHEN owner_pop.pop_mode IN ('mac_reseller','bw_reseller','sub_isp')
 THEN CASE WHEN COALESCE(pop_rate.use_global,branch_rate.use_global,0)=1 THEN COALESCE(global_rate.sell_minor/100.0,p.price) ELSE COALESCE(pop_rate.sell_minor/100.0,branch_rate.sell_minor/100.0,global_rate.sell_minor/100.0,p.price) END
 ELSE CASE WHEN COALESCE(pop_rate.use_global,branch_rate.use_global,0)=1 THEN p.price ELSE COALESCE(pop_rate.monthly_minor/100.0,branch_rate.monthly_minor/100.0,p.price) END END`;
export function customerPackageQuote(db:D1Database,packageId:number,routerId:number|null=null){
 return db.prepare(`SELECT ${retailPriceSql} AS price FROM packages p
 LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(?,p.mikrotik_router_id) AND r.is_active=1
 ${retailPriceJoins} WHERE p.id=? AND p.is_active=1`).bind(routerId,packageId).first<{price:number}>();
}
