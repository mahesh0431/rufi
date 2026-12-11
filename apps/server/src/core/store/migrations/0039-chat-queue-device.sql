-- Which kind of device sent a queued message ('mobile' or 'desktop'), so
-- Rufi can tell the AI when the message is handed over.
ALTER TABLE chat_queue ADD COLUMN device TEXT CHECK (device IN ('mobile', 'desktop'));
