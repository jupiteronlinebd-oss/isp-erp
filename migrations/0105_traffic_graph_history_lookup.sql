-- Additional graph history lookup index. No samples are rewritten or deleted.
-- Support historical range grouping for one explicitly selected router/interface.
CREATE INDEX IF NOT EXISTS idx_network_traffic_samples_graph_history
 ON network_traffic_samples(router_id,interface_name,source_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_olt_connector_samples_graph_history
 ON olt_connector_samples(device_id,item_key,source_timestamp DESC);
