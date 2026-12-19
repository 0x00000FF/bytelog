-- External identities (SNS and OpenID Connect) linked to accounts. Any account may have them and
-- sign in with them; an "external" account is one that was created by its first SNS sign-in.
-- provider_key is the provider's stable user id (for OpenID Connect: "{issuer}#{sub}").
CREATE TABLE user_identities (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider     text        NOT NULL,
    provider_key text        NOT NULL,
    email        text,
    display_name text,
    linked_at    timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    UNIQUE (provider, provider_key),
    UNIQUE (user_id, provider)          -- one identity per provider and account
);

INSERT INTO user_identities (user_id, provider, provider_key, email, display_name, linked_at, last_used_at)
SELECT u.id, u.provider, u.provider_key, u.email, u.display_name, u.created_at,
       (SELECT max(l.at) FROM login_events l WHERE l.user_id = u.id AND l.method = 'sns' AND l.result = 'success')
FROM users u
WHERE u.kind = 'external';

-- users.provider stays: for external accounts it is the provider the account came from (shown with
-- their name, and what decides whether they may comment). The key now lives in user_identities.
DROP INDEX users_provider_key;
ALTER TABLE users
    DROP CONSTRAINT users_external_shape,
    ADD CONSTRAINT users_external_shape CHECK ((kind = 'external') = (provider IS NOT NULL)),
    DROP COLUMN provider_key;

-- Which provider an "sns" sign-in went through.
ALTER TABLE login_events ADD COLUMN provider text;
