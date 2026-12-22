-- User-defined account category/label (e.g. Home, Personal, Work) shown in Inbox and Calendar filters.
ALTER TABLE integration_settings ADD COLUMN label TEXT NOT NULL DEFAULT '';
