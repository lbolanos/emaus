#!/bin/bash
# Moves the server to another Node version, with a way back.
#
#   upgrade-node.sh prepare 24.24.0   downloads and tries everything; the API keeps running
#   upgrade-node.sh switch            changes Node and restarts; undoes itself if the API does not answer
#   upgrade-node.sh rollback          returns to the version that `prepare` found installed
#
# Changing the nodejs package alone takes the API down: better-sqlite3 is built
# for one Node ABI and does not load on another. `pnpm install` does not notice,
# and building it here needs more memory than the server has, so `prepare`
# downloads the prebuilt binary and loads it with the new Node beforehand.
set -euo pipefail

APP_DIR=${APP_DIR:-/var/www/emaus}
STATE=${STATE:-$HOME/node-upgrade}
API_URL=${API_URL:-http://127.0.0.1:3001/api}
SOURCES=/etc/apt/sources.list.d/nodesource.sources
PM2_UNIT=pm2-$(id -un)

die() { echo "❌ $*" >&2; exit 1; }

sqlite_module() {
	local found
	found=$(ls -d "$APP_DIR"/node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3)
	[ "$(wc -l <<<"$found")" = 1 ] || die "expected one better-sqlite3, found: $found"
	echo "$found"
}

# Loads the three native modules of the API with a given Node; the binary of
# better-sqlite3 can be one that is not installed yet.
try_modules() {
	local node=$1 binary=$2
	(cd "$APP_DIR/apps/api" && "$node" -e '
		const Database = require("better-sqlite3");
		new Database(":memory:", { nativeBinding: process.argv[1] }).prepare("select 1").get();
		require("sqlite3");
		require("bcrypt").hashSync("probe", 4);
	' "$binary")
}

# /health does not touch the database; the public directory does.
api_answers() {
	local i
	for i in $(seq 1 60); do
		if curl -sf -o /dev/null --max-time 5 "$API_URL/health" &&
			curl -sf -o /dev/null --max-time 5 "$API_URL/communities/public"; then
			echo "API answers after ${i}s"
			return 0
		fi
		sleep 1
	done
	return 1
}

# mv replaces the directory entry: the running API keeps the file it has loaded.
install_binary() {
	local target
	target=$(sqlite_module)/build/Release/better_sqlite3.node
	cp "$1" "$target.next"
	chmod 755 "$target.next"
	mv -f "$target.next" "$target"
}

# The pm2 daemon itself has to move to the new Node, not only the API.
restart_pm2() {
	if systemctl is-active --quiet "$PM2_UNIT"; then
		sudo systemctl restart "$PM2_UNIT"
	else
		pm2 update >/dev/null
	fi
}

apply() {
	local deb=$1 binary=$2 major=$3
	sudo dpkg -i "$deb" >/dev/null
	install_binary "$binary"
	sudo sed -i -E "s#node_[0-9]+\.x#node_$major.x#" "$SOURCES"
	restart_pm2
}

prepare() {
	local version=${1:?version, for example 24.24.0}
	local major=${version%%.*} arch installed module abi
	arch=$(dpkg --print-architecture)
	installed=$(dpkg-query -W -f='${Version}' nodejs)
	module=$(sqlite_module)
	[ "$installed" != "$version-1nodesource1" ] || die "nodejs $installed is already installed"

	rm -rf "$STATE"
	mkdir -p "$STATE"/{sources.d,lists/partial,cache/archives/partial,new}
	chmod 700 "$STATE"
	cd "$STATE"

	# The way back: the installed package and the binary in use.
	apt-get download "nodejs=$installed" 2>/dev/null
	mv nodejs_*.deb old.deb
	cp "$module/build/Release/better_sqlite3.node" old.node
	grep -oE 'node_[0-9]+' "$SOURCES" | head -1 | cut -d_ -f2 >old.major

	# The new package through apt, so its signature is checked, but with private
	# lists: the server's own configuration does not change yet.
	sed -E "s#node_[0-9]+\.x#node_$major.x#" "$SOURCES" >sources.d/nodesource.sources
	local apt=(-o "Dir::Etc::sourcelist=/dev/null" -o "Dir::Etc::sourceparts=$STATE/sources.d"
		-o "Dir::State::lists=$STATE/lists" -o "Dir::Cache=$STATE/cache")
	apt-get "${apt[@]}" update -qq
	apt-get "${apt[@]}" download "nodejs=$version-1nodesource1" 2>/dev/null
	mv nodejs_*.deb new.deb
	echo "$major" >new.major
	dpkg-deb -x new.deb new
	abi=$(new/usr/bin/node -p process.versions.modules)

	local release
	release=$(node -p "require('$module/package.json').version")
	curl -sSfL --max-time 120 -o binary.tgz \
		"https://github.com/WiseLibs/better-sqlite3/releases/download/v$release/better-sqlite3-v$release-node-v$abi-linux-${arch/amd64/x64}.tar.gz"
	tar xzf binary.tgz build/Release/better_sqlite3.node
	mv build/Release/better_sqlite3.node new.node

	try_modules "$STATE/new/usr/bin/node" "$STATE/new.node"
	echo "✅ Ready: nodejs $installed → $version (ABI $abi). Nothing has changed on the server."
}

switch() {
	[ -s "$STATE/new.deb" ] && [ -s "$STATE/new.node" ] && [ -s "$STATE/old.deb" ] && [ -s "$STATE/old.node" ] ||
		die "run prepare first"
	echo "Switching from $(node -v)…"
	if apply "$STATE/new.deb" "$STATE/new.node" "$(cat "$STATE/new.major")" && api_answers; then
		echo "✅ API running on $(node -v)"
		return 0
	fi
	echo "❌ The API does not answer on the new version; going back" >&2
	rollback
	return 1
}

rollback() {
	[ -s "$STATE/old.deb" ] && [ -s "$STATE/old.node" ] || die "nothing to go back to"
	apply "$STATE/old.deb" "$STATE/old.node" "$(cat "$STATE/old.major")"
	api_answers || die "the API does not answer after going back: pm2 logs emaus-api"
	echo "✅ Back on $(node -v)"
}

case "${1:-}" in
	prepare) prepare "${2:-}" ;;
	switch) switch ;;
	rollback) rollback ;;
	*) sed -n '2,6p' "$0"; exit 2 ;;
esac
