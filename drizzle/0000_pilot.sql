CREATE TABLE tenants (
  id TEXT PRIMARY KEY, secret TEXT NOT NULL, purpose TEXT NOT NULL,
  next_page INTEGER DEFAULT 1, last_sync INTEGER, next_sync INTEGER DEFAULT 0,
  lease_until INTEGER DEFAULT 0, error TEXT, pages INTEGER DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE settings (
  tenant TEXT NOT NULL, brand TEXT NOT NULL, config TEXT NOT NULL,
  PRIMARY KEY (tenant,brand)
);
--> statement-breakpoint
CREATE TABLE conversations (
  id TEXT PRIMARY KEY, tenant TEXT NOT NULL, ndr TEXT NOT NULL,
  awb TEXT NOT NULL, token TEXT UNIQUE NOT NULL, brand TEXT NOT NULL,
  reason TEXT NOT NULL, opened INTEGER NOT NULL, updated INTEGER NOT NULL,
  version TEXT NOT NULL, due INTEGER, summary TEXT NOT NULL, data TEXT NOT NULL,
  UNIQUE(tenant,ndr)
);
--> statement-breakpoint
CREATE INDEX desk_latest ON conversations(tenant,updated DESC);
--> statement-breakpoint
CREATE INDEX shipment ON conversations(tenant,awb);
--> statement-breakpoint
CREATE INDEX reminders ON conversations(due) WHERE due IS NOT NULL;
--> statement-breakpoint
CREATE TABLE operations (
  id TEXT PRIMARY KEY, tenant TEXT NOT NULL, conversation TEXT NOT NULL,
  awb TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','in_flight','succeeded','failed','uncertain')),
  attempts INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
  UNIQUE(tenant,conversation,revision)
);
--> statement-breakpoint
CREATE INDEX recoverable ON operations(status,updated);
--> statement-breakpoint
CREATE TABLE requests (bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, hits INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE tms_limits (
  account TEXT NOT NULL, cooldown INTEGER NOT NULL, expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX limits_expiry ON tms_limits(expires);
--> statement-breakpoint
CREATE INDEX limits_account ON tms_limits(account, cooldown, expires);
--> statement-breakpoint
CREATE TABLE suppression (
  tenant TEXT NOT NULL, contact TEXT NOT NULL, PRIMARY KEY(tenant,contact)
);
