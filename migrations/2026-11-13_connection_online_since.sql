-- Keep the first verified online transition; do not infer historical start times.
ALTER TABLE customer_connection_state ADD COLUMN online_since TEXT;
