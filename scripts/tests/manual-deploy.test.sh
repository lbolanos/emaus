#!/usr/bin/env bash
# Tests for scripts/manual-deploy.sh against a fake server.
#
# Nothing here reaches production: `ssh` runs the remote script on this machine,
# in a temporary directory laid out like the server, and pnpm, pm2 and curl are
# stand-ins that record what they were asked. rsync, git and sqlite3 are real.
#
# Usage: bash scripts/tests/manual-deploy.test.sh
#        SCRIPT=/path/to/other.sh bash scripts/tests/manual-deploy.test.sh
set -uo pipefail

SCRIPT="${SCRIPT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/manual-deploy.sh}"
TMP="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT
PASS=0
FAIL=0

check() { # check <description> <command...>
	local desc="$1"
	shift
	if "$@"; then
		PASS=$((PASS + 1))
	else
		FAIL=$((FAIL + 1))
		echo "  FAIL [$CASE] $desc"
	fi
}
is() { [ "$1" = "$2" ] || { echo "    expected '$2', got '$1'"; return 1; }; }
has() { grep -qF -- "$2" "$1"; }
lacks() { ! grep -qF -- "$2" "$1"; }
gone() { [ ! -e "$1" ]; }

make_stubs() {
	local bin="$TMP/bin" real
	mkdir -p "$bin"
	cat > "$bin/ssh" <<-'STUB'
		#!/bin/bash
		# The last argument is the remote command; stdin is its script
		exec bash -c "${*: -1}"
	STUB
	real="$(command -v rsync)"
	cat > "$bin/rsync" <<-STUB
		#!/bin/bash
		# Drops the ssh transport and the user@host: prefix
		args=()
		while [ \$# -gt 0 ]; do
			case "\$1" in
				-e) shift ;;
				*@*:*) args+=("\${1#*:}") ;;
				*) args+=("\$1") ;;
			esac
			shift
		done
		echo "rsync" >> "\$LOG"
		exec "$real" "\${args[@]}"
	STUB
	cat > "$bin/pnpm" <<-'STUB'
		#!/bin/bash
		cat > /dev/null   # like any tool that drains stdin
		case "$*" in
			build)
				echo "build api=$VITE_API_URL" >> "$LOG"
				mkdir -p apps/api/dist apps/web/dist/assets
				echo api-new > apps/api/dist/index.js
				echo '<script src="/assets/app-new.js"></script>' > apps/web/dist/index.html
				echo "window.config = 'local'" > apps/web/dist/runtime-config.js
				[ "$BREAK" = web ] || echo web-new > apps/web/dist/assets/app-new.js
				;;
			install*)
				echo install >> "$LOG"
				[ "$BREAK" != install ] || { echo ERR_PNPM_OUTDATED_LOCKFILE; exit 1; }
				;;
			*migration:run)
				echo "migrate env=$NODE_ENV sees=$(ls apps/api/src/migrations | tr '\n' ' ')" >> "$LOG"
				[ "$BREAK" != migration ] || { echo "no such column"; exit 1; }
				;;
		esac
	STUB
	printf '#!/bin/bash\necho "pm2 $1 api=$(cat apps/api/dist/index.js)" >> "$LOG"\n' > "$bin/pm2"
	cat > "$bin/curl" <<-'STUB'
		#!/bin/bash
		case "$*" in
			*localhost*) [ "$BREAK" = health ] && printf 000 || printf 200 ;;
			*) echo "public $(readlink "$REMOTE_PATH/apps/web/dist")" >> "$LOG" ;;
		esac
	STUB
	printf '#!/bin/bash\n:\n' > "$bin/sleep"
	# The server's `mv -T` is GNU; BSD spells the same no-follow rename `mv -h`
	if ! mv --version > /dev/null 2>&1; then
		printf '#!/bin/bash\n[ "$1" = -T ] && { shift; exec /bin/mv -h "$@"; }\nexec /bin/mv "$@"\n' > "$bin/mv"
	fi
	chmod +x "$bin"/*
}

git_quiet() { git -C "$TMP/repo" -c user.name=t -c user.email=t@example.test -c core.hooksPath=/dev/null "$@" > /dev/null 2>&1; }

# A checkout one commit ahead of what the fake server runs
setup() {
	CASE="$1"
	rm -rf "$TMP/repo" "$TMP/server" "$TMP/backups"
	: > "$TMP/log"
	mkdir -p "$TMP/repo"/{scripts,apps/api/src/migrations,apps/web,packages/types} "$TMP/backups"
	cp "$SCRIPT" "$TMP/repo/scripts/manual-deploy.sh"
	(
		cd "$TMP/repo" || exit
		echo dist > .gitignore
		echo old > apps/api/src/migrations/1_old.ts
		for f in package.json pnpm-lock.yaml pnpm-workspace.yaml ecosystem.config.js apps/{api,web}/package.json packages/types/package.json; do echo old > "$f"; done
	)
	git_quiet init -b master
	git_quiet add -A
	git_quiet commit -m old
	OLD=$(git -C "$TMP/repo" rev-parse HEAD)

	local s="$TMP/server"
	mkdir -p "$s"/apps/{api/dist,web/releases/old/assets}
	cp -R "$TMP/repo/apps/api/src" "$s/apps/api/"
	(cd "$TMP/repo" && tar cf - package.json pnpm-lock.yaml pnpm-workspace.yaml ecosystem.config.js apps/*/package.json) | tar xf - -C "$s"
	echo api-old > "$s/apps/api/dist/index.js"
	echo '<script src="/assets/app-old.js"></script>' > "$s/apps/web/releases/old/index.html"
	echo web-old > "$s/apps/web/releases/old/assets/app-old.js"
	echo "window.config = 'production'" > "$s/apps/web/releases/old/runtime-config.js"
	ln -s releases/old "$s/apps/web/dist"
	printf 'commit=%s\nref=master\n' "$OLD" > "$s/DEPLOYED_VERSION"
	sqlite3 "$s/apps/api/database.sqlite" "CREATE TABLE t(x); INSERT INTO t VALUES (7);"

	echo new > "$TMP/repo/apps/api/src/migrations/2_new.ts"
	echo new-lockfile > "$TMP/repo/pnpm-lock.yaml"
	git_quiet add -A
	git_quiet commit -m new
	NEW=$(git -C "$TMP/repo" rev-parse HEAD)
	touch "$TMP/key"
}

deploy() { # deploy [what breaks]
	env PATH="$TMP/bin:$PATH" LOG="$TMP/log" BREAK="${1:-}" BACKUP_DIR="$TMP/backups" SSH_KEY="$TMP/key" \
		EC2_HOST=server.invalid SITE_URL=https://site.invalid REMOTE_PATH="$TMP/server" \
		bash "$TMP/repo/scripts/manual-deploy.sh" > "$TMP/out" 2>&1 < /dev/null
	RC=$?
}

S="$TMP/server"
order() { grep -oE '^(build|install|migrate|pm2 startOrReload|public)' "$TMP/log" | tr '\n' ' '; }
stopped() { check "exits with an error" [ "$RC" -ne 0 ]; check "never claims success" lacks "$TMP/out" "Deployed "; }
web_is_old() {
	check "the web still points at the old release" is "$(readlink "$S/apps/web/dist")" releases/old
	check "the old release was not written to" is "$(cat "$S"/apps/web/releases/old/index.html)" '<script src="/assets/app-old.js"></script>'
	check "nor its runtime config" has "$S/apps/web/releases/old/runtime-config.js" production
}
nothing_live_changed() {
	stopped
	web_is_old
	check "the API build is the old one" is "$(cat "$S/apps/api/dist/index.js")" api-old
	check "the API was not restarted" lacks "$TMP/log" pm2
	check "the recorded version is the old one" has "$S/DEPLOYED_VERSION" "$OLD"
}

make_stubs

setup "a good deploy"
deploy
check "succeeds" is "$RC" 0
check "in order" is "$(order)" "build install migrate pm2 startOrReload public "
check "the API restarts on the new build" has "$TMP/log" "pm2 startOrReload api=api-new"
check "migrations see the new file and production" has "$TMP/log" "migrate env=production sees=1_old.ts 2_new.ts"
check "the web is built for the public address" has "$TMP/log" "build api=https://site.invalid/api"
check "the lockfile is the new one" is "$(cat "$S/pnpm-lock.yaml")" new-lockfile
check "a package the server did not have arrives" is "$(cat "$S/packages/types/package.json")" old
check "the web is the new release" has "$S/apps/web/dist/index.html" app-new.js
check "with the production runtime config" has "$S/apps/web/dist/runtime-config.js" production
check "the old release is kept intact" is "$(ls "$S/apps/web/releases/old/assets")" app-old.js
check "the recorded version is the new one" has "$S/DEPLOYED_VERSION" "commit=$NEW"
check "the snapshot has the old API" is "$(cat "$S/previous/api-dist/index.js")" api-old
check "the snapshot names the old release" is "$(cat "$S/previous/web-release.txt")" releases/old
check "the snapshot names the old commit" is "$(cat "$S/previous/git-commit.txt")" "$OLD"
gunzip -c "$TMP"/backups/*.gz > "$TMP/restored.sqlite"
check "the backup opens and has the data" is "$(sqlite3 "$TMP/restored.sqlite" 'SELECT x FROM t')" 7

setup "a migration fails"
deploy migration
nothing_live_changed
check "says so" has "$TMP/out" "Migrations failed"
check "there is a backup" ls "$TMP"/backups/*.gz > /dev/null

setup "the install fails"
deploy install
nothing_live_changed
check "migrations do not run" lacks "$TMP/log" migrate

setup "the API does not come up"
deploy health
stopped
web_is_old
check "the recorded version is the old one" has "$S/DEPLOYED_VERSION" "$OLD"
check "points at the rollback" has "$TMP/out" "pnpm prod:rollback"

setup "the web upload is incomplete"
deploy web
stopped
web_is_old

setup "uncommitted changes"
echo draft >> "$TMP/repo/apps/api/package.json"
deploy
nothing_live_changed
check "nothing is built" lacks "$TMP/log" build
check "nothing is uploaded" gone "$S/previous"

setup "a checkout behind production"
git_quiet checkout "$OLD"
printf 'commit=%s\n' "$NEW" > "$S/DEPLOYED_VERSION"
deploy
stopped
check "nothing is built" lacks "$TMP/log" build
check "nothing is uploaded" gone "$S/previous"

echo "passed $PASS, failed $FAIL"
[ "$FAIL" -eq 0 ]
