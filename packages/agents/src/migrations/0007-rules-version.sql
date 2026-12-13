-- Persisted version of the instructions (+ skills & access mode) last
-- confirmed delivered to each agent's open conversation, so an unchanged
-- restart can skip re-injecting the rules note into Codex history.
ALTER TABLE agents ADD COLUMN rules_version TEXT;
