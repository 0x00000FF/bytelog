# Browser end-to-end test

Drives the real UI in headless Google Chrome (`playwright-core`, no browser
download): plain-text rendering, KoPubWorld fonts, protected entries
(encrypt → unlock → encrypted attachment → encrypted reply → edit), private
and unlisted visibility, mobile layout.

Needs the API, Next.js and an admin account. On an empty database, the API
smoke test (`tests/smoke`) creates `owner` / `correct horse battery`;
otherwise set `BYTELOG_USER` / `BYTELOG_PASSWORD`.

```sh
cd tests/e2e && npm install && npm test   # screenshots land in ./screenshots
```
