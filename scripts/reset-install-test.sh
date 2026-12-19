#!/bin/sh
# Puts the install-test server (API :5100, web :3100, database bytelog_install) back to "not installed":
# empties its database, its storage and its Redis database, and starts it again with a new setup token.
# The development server and its database are never touched. See scripts/install-test.sh.
exec "$(dirname "$0")/install-test.sh" reset
