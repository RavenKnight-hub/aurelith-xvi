-- QoL upgrades and Astral ViP. Perks are stored as a JSON array of perk keys.
CREATE TABLE IF NOT EXISTS "qol_vip" (
  "user_id" BIGINT PRIMARY KEY,
  "vip" BIGINT NOT NULL DEFAULT 0,
  "vip_since" BIGINT,
  "perks" TEXT NOT NULL DEFAULT '[]',
  "updated" BIGINT NOT NULL DEFAULT 0
);
