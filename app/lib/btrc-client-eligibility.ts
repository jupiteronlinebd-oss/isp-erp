// Shared current subscriber eligibility. Customers have installation-local IDs;
// the exclusion key is derived from the existing installation authority rather
// than assuming a customers.tenant_id column. Existing snapshots never use a
// mutable setting during reads.
export const confirmedSyntheticKeyPrefix="btrc.confirmed-synthetic.v1.";
export const confirmedSyntheticExclusionSql=`NOT EXISTS(
 SELECT 1 FROM json_each(COALESCE((
  SELECT s.value FROM reseller_wallet_installation authority
  JOIN settings s ON s.key='${confirmedSyntheticKeyPrefix}'||authority.tenant_id
  WHERE authority.singleton=1
 ),'[]')) verified
 WHERE json_extract(verified.value,'$.customer_id')=c.id
 AND json_extract(verified.value,'$.client_code')=c.client_code COLLATE BINARY
)`;
export const validActivationSql="length(c.connection_date)=10 AND date(c.connection_date,'+0 days')=c.connection_date";

// Legacy tariffs have no persisted VAT breakdown. Only an explicit verified
// installation-level tax-exclusive tariff designation allows them to populate
// the regulator's net-price field. Never guess a VAT rate or coerce unknown to zero.
export const netTariffKeyPrefix="btrc.verified-net-tariff.v1.";
export const verifiedNetTariffSql=`CASE WHEN EXISTS(
 SELECT 1 FROM reseller_wallet_installation authority
 JOIN settings s ON s.key='${netTariffKeyPrefix}'||authority.tenant_id AND s.value='1'
 WHERE authority.singleton=1
) THEN c.monthly_bill ELSE NULL END`;
