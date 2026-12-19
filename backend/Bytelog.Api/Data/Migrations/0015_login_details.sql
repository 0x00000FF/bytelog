-- Sign-in details: where the address is (GeoIP, looked up at sign-in time) and what the browser
-- reported about itself (fingerprint signals and their hash), plus the session it opened.
ALTER TABLE login_events
    ADD COLUMN accept_language  text,
    ADD COLUMN client_hints     jsonb,
    ADD COLUMN geo              jsonb,
    ADD COLUMN fingerprint      jsonb,
    ADD COLUMN fingerprint_hash text,
    ADD COLUMN session_id       uuid;
CREATE INDEX login_events_fingerprint_idx ON login_events (fingerprint_hash) WHERE fingerprint_hash IS NOT NULL;
CREATE INDEX login_events_ip_idx ON login_events (client_ip);
