-- Additive: store video duration so Shorts (vertical/square, <= 3 min) can be detected.
-- width/height already exist on media_files. Incomplete chunked uploads live as files on disk,
-- not in this table. Existing rows are unchanged (duration_ms is NULL until re-probed).

ALTER TABLE media_files ADD COLUMN duration_ms INTEGER;
