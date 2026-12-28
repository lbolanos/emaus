#!/bin/bash
#
# Manual Deployment Script for Emaus
# Use this when GitHub Actions is unavailable or experiencing outages.
#
# Same order as .github/workflows/deploy-production.yml: nothing that is being
# served changes until the migrations pass, and the web is published last. Any
# failure stops the script there, with a non-zero exit code and a line saying
# what is live.
#
# Prerequisites:
#   - SSH key at ~/.ssh/lightsail-emaus.pem (or SSH_KEY)
#   - A clean checkout that contains the commit production runs today
#
# Usage: ./scripts/manual-deploy.sh
# Tests: bash scripts/tests/manual-deploy.test.sh
#

set -euo pipefail

# Direct Lightsail IP: it works whether or not Cloudflare proxies the domain
EC2_HOST="${EC2_HOST:-18.116.102.104}"
EC2_USER="${EC2_USER:-ubuntu}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/lightsail-emaus.pem}"
REMOTE_PATH="${REMOTE_PATH:-/var/www/emaus}"
SITE_URL="${SITE_URL:-https://emaus.cc}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

step() { echo -e "${YELLOW}[$1/7] $2${NC}"; }
ok() { echo -e "${GREEN}✓ $1${NC}"; }
fail() {
	echo -e "${RED}ERROR: $1${NC}" >&2
	exit 1
}

LIVE="the previous version, untouched"
on_exit() {
	local rc=$?
	[ "$rc" -eq 0 ] || echo -e "${RED}✗ Deployment stopped (exit $rc). Live now: $LIVE${NC}" >&2
}
trap on_exit EXIT

upload() { # upload <rsync options...> <local path> <path under REMOTE_PATH>
	local dest="${*: -1}"
	rsync -az --no-perms --no-owner --no-group -e "ssh -i $SSH_KEY -o BatchMode=yes" \
		"${@:1:$#-1}" "$EC2_USER@$EC2_HOST:$REMOTE_PATH/$dest"
}

# Runs the script given on stdin on the server. Each one is a function called on
# its last line, so bash reads it whole before running anything: otherwise a
# command that reads stdin swallows the steps that follow, and ssh returns 0.
remote() {
	ssh -i "$SSH_KEY" -o ConnectTimeout=10 -o BatchMode=yes "$EC2_USER@$EC2_HOST" \
		"env REMOTE_PATH='$REMOTE_PATH' RELEASE_ID='$RELEASE_ID' COMMIT='$COMMIT' bash -s"
}

cd "$(dirname "$0")/.."

step 1 "Checking the local checkout..."
[ -f "$SSH_KEY" ] || fail "SSH key not found at $SSH_KEY"
[ -z "$(git status --porcelain)" ] ||
	fail "the checkout has uncommitted changes and they would be deployed. Use a clean worktree."
COMMIT=$(git rev-parse HEAD)
RELEASE_ID="${COMMIT:0:12}-manual-$(date -u +%Y%m%d%H%M%S)"
ok "Clean checkout at ${COMMIT:0:12}"

step 2 "Checking the server..."
DEPLOYED=$(
	remote <<-'REMOTE'
		sed -n 's/^commit=//p' "$REMOTE_PATH/DEPLOYED_VERSION"
	REMOTE
) || fail "cannot read the deployed version from $EC2_HOST"
# An older checkout would put old code on a newer database
git merge-base --is-ancestor "$DEPLOYED" HEAD 2>/dev/null ||
	fail "production runs '$DEPLOYED' and this checkout does not contain it. Update the branch first."
ok "Production runs ${DEPLOYED:0:12}, contained in this checkout"

step 3 "Building..."
VITE_API_URL="$SITE_URL/api" pnpm build
[ -f apps/api/dist/index.js ] || fail "apps/api/dist/index.js not found"
[ -f apps/web/dist/index.html ] || fail "apps/web/dist/index.html not found"
ok "Build finished"

step 4 "Saving the rollback snapshot and uploading..."
remote <<'REMOTE'
main() {
	set -euo pipefail
	cd "$REMOTE_PATH"
	# Same layout the automatic deploy leaves for `pnpm prod:rollback`
	rm -rf previous
	mkdir -p previous "apps/web/releases/$RELEASE_ID"
	cp -r apps/api/dist previous/api-dist
	readlink apps/web/dist > previous/web-release.txt
	cp apps/api/package.json previous/api-package.json
	cp apps/web/package.json previous/web-package.json
	cp package.json previous/root-package.json
	cp pnpm-lock.yaml pnpm-workspace.yaml previous/
	sed -n 's/^commit=//p' DEPLOYED_VERSION > previous/git-commit.txt
	date -u > previous/snapshot-timestamp.txt
}
main
REMOTE
# Neither build is live yet: the API waits in dist.next, the web in its own release
upload --delete apps/api/dist/ apps/api/dist.next/
upload apps/web/dist/ "apps/web/releases/$RELEASE_ID/"
# migration:run reads the migrations from src/, not from dist/
upload apps/api/src/ apps/api/src/
upload -R package.json pnpm-lock.yaml pnpm-workspace.yaml ecosystem.config.js \
	apps/api/package.json apps/web/package.json packages/*/package.json ./
ok "Uploaded"

step 5 "Backing up the database and running migrations..."
LIVE="the previous version; some of the new migrations may have been applied"
remote <<'REMOTE'
main() {
	set -euo pipefail
	cd "$REMOTE_PATH"
	local backup rc=0 log
	backup="${BACKUP_DIR:-/var/backups/emaus}/emaus_$(date +%Y%m%d_%H%M%S).sqlite"
	sqlite3 apps/api/database.sqlite ".backup $backup"
	gzip "$backup"
	echo "  Backup: $backup.gz"

	# The exit code is captured apart from the output: piped into `tail`, it
	# would be the code of `tail`, always 0.
	log=$(pnpm install --frozen-lockfile 2>&1) || rc=$?
	echo "$log" | tail -5
	if [ "$rc" -ne 0 ]; then
		echo "❌ Dependencies failed (exit $rc)"
		exit 1
	fi

	# NODE_ENV: the migrations that seed test data only skip themselves with it
	log=$(NODE_ENV=production pnpm --filter api migration:run 2>&1) || rc=$?
	echo "$log" | tail -20
	if [ "$rc" -ne 0 ]; then
		echo "❌ Migrations failed (exit $rc)"
		echo "   Those that did pass stay applied. The database as it was: $backup.gz"
		exit 1
	fi
}
main
REMOTE
ok "Migrations passed"

step 6 "Switching the API to the new version..."
LIVE="the previous web and possibly the new API. To go back: pnpm prod:rollback"
remote <<'REMOTE'
main() {
	set -euo pipefail
	cd "$REMOTE_PATH"
	rm -rf apps/api/dist.old
	mv apps/api/dist apps/api/dist.old
	mv apps/api/dist.next apps/api/dist
	rm -rf apps/api/dist.old
	pm2 startOrReload ecosystem.config.js --update-env
	pm2 save

	local i code
	for i in 1 2 3 4 5 6; do
		sleep 3
		code=$(curl -s -o /dev/null -w '%{http_code}' http://localhost:3001/api/health || true)
		[ "$code" = 200 ] && break
		echo "  Attempt $i: HTTP $code"
	done
	if [ "$code" != 200 ]; then
		echo "❌ The API does not answer"
		pm2 logs emaus-api --lines 30 --nostream || true
		exit 1
	fi
	printf 'commit=%s\nref=manual\nrun_id=manual\ndeployed_at=%s\n' \
		"$COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > DEPLOYED_VERSION
}
main
REMOTE
ok "The API is healthy"

step 7 "Publishing the web..."
LIVE="the new API with the previous web. To go back: pnpm prod:rollback"
remote <<'REMOTE'
main() {
	set -euo pipefail
	cd "$REMOTE_PATH/apps/web"
	local release="releases/$RELEASE_ID" asset
	# The automatic deploy writes this file from its secrets; the live one has them
	cp dist/runtime-config.js "$release/runtime-config.js"
	for asset in $(grep -oE 'assets/[^"]*\.(js|css)' "$release/index.html" | sort -u); do
		if [ ! -f "$release/$asset" ]; then
			echo "❌ Incomplete web upload, missing $asset"
			exit 1
		fi
	done
	# dist is a symlink to the live release: swap it, never write through it
	ln -sfn "$release" dist.next
	mv -T dist.next dist
}
main
REMOTE
LIVE="the new version, but $SITE_URL does not answer from here"
curl -sf --max-time 15 "$SITE_URL/api/health" >/dev/null
ok "Deployed ${COMMIT:0:12} to $SITE_URL"
echo "To go back: pnpm prod:rollback"
