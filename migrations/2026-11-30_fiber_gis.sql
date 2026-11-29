-- Installation D1. Join a physical TJ and a numbered fiber core to a root splitter.
CREATE TABLE IF NOT EXISTS nms_fiber_joint_feeds (
  splitter_id INTEGER PRIMARY KEY REFERENCES nms_splitters(id) ON DELETE CASCADE,
  route_id INTEGER NOT NULL REFERENCES fiber_routes(id) ON DELETE CASCADE,
  core_number INTEGER NOT NULL CHECK(core_number>0),
  vertex_index INTEGER NOT NULL CHECK(vertex_index>=0),
  joint_name TEXT NOT NULL CHECK(length(trim(joint_name)) BETWEEN 1 AND 120),
  UNIQUE(route_id,core_number)
);
CREATE TABLE IF NOT EXISTS nms_gis_imagery (
  tenant_id TEXT PRIMARY KEY,
  template TEXT NOT NULL,
  attribution TEXT NOT NULL
);
