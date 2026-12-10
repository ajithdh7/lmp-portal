-- Free issue clearances post IMPORT costs; flag them so dashboards and reports can show free issue as its own stream.
ALTER TABLE cost_postings ADD COLUMN free_issue BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE cost_postings cp SET free_issue = TRUE
  FROM activities a JOIN clearances c ON c.id = a.clearance_id
  WHERE a.id = cp.activity_id AND c.fi_id IS NOT NULL;
