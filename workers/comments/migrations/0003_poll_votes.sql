CREATE TABLE IF NOT EXISTS poll_votes (poll_id TEXT NOT NULL, voter TEXT NOT NULL, choice TEXT NOT NULL CHECK(choice IN ('sleep','midnight','party')), PRIMARY KEY(poll_id,voter)) WITHOUT ROWID;
