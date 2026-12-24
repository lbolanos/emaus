#!/bin/bash
# Reads a database backup back from S3 and proves it is usable: download, decrypt, decompress,
# integrity_check and a few row counts. It never touches production nor the development database:
# it writes ONE new file, where you say, and refuses to overwrite.
#
#   bash scripts/db-backup-restore.sh list                      # the last 10 backups
#   bash scripts/db-backup-restore.sh latest  /path/new.sqlite  # the newest one
#   bash scripts/db-backup-restore.sh <key>   /path/new.sqlite  # that one (as printed by `list`)
#
# Needs: the AWS profile of the account owner (the app's key cannot read backups) and, for the
# encrypted ones (.age), the private key. It also reads the older plain .gz ones.
#   BACKUP_AGE_KEY   private key file (default ~/emaus-secrets/db-backup-age-key.txt)
#   AWS_PROFILE      default emaus
set -euo pipefail

BUCKET="${S3_BUCKET:-emaus-media}"
PREFIX="backups/database/"
AGE_KEY="${BACKUP_AGE_KEY:-$HOME/emaus-secrets/db-backup-age-key.txt}"
export AWS_PROFILE="${AWS_PROFILE:-emaus}"

die() { echo "❌ $*" >&2; exit 1; }
keys() {
    aws s3api list-objects-v2 --bucket "$BUCKET" --prefix "$PREFIX" \
        --query 'sort_by(Contents,&LastModified)[].[Key,Size]' --output text
}

WHAT="${1:-}"
if [ "$WHAT" = "list" ]; then
    keys | tail -10
    exit 0
fi
OUT="${2:-}"
[ -n "$WHAT" ] && [ -n "$OUT" ] || die "usage: $0 list | latest <new.sqlite> | <key> <new.sqlite>"
[ ! -e "$OUT" ] || die "$OUT already exists; give a new file"
[ -d "$(dirname "$OUT")" ] || die "no such directory: $(dirname "$OUT")"

KEY="$WHAT"
if [ "$WHAT" = "latest" ]; then
    KEY=$(keys | tail -1 | cut -f1)
    [ -n "$KEY" ] && [ "$KEY" != "None" ] || die "no backups in s3://$BUCKET/$PREFIX"
fi

# The database holds personal data: private from the first byte.
umask 077
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "⬇️  s3://$BUCKET/$KEY"
aws s3 cp "s3://$BUCKET/$KEY" "$TMP/backup" --only-show-errors

case "$KEY" in
*.gz.age)
    command -v age >/dev/null 2>&1 || die "'age' is not installed"
    [ -f "$AGE_KEY" ] || die "private key not found: $AGE_KEY (set BACKUP_AGE_KEY)"
    age -d -i "$AGE_KEY" -o "$TMP/backup.gz" "$TMP/backup"
    ;;
*.gz) mv "$TMP/backup" "$TMP/backup.gz" ;;
*) die "unexpected file name: $KEY" ;;
esac
gunzip -c "$TMP/backup.gz" > "$TMP/db.sqlite"

RESULT=$(sqlite3 "$TMP/db.sqlite" "PRAGMA integrity_check;" 2>&1 | head -1)
[ "$RESULT" = "ok" ] || die "integrity_check: $RESULT"
echo "✅ integrity_check: ok"
for table in users participants retreat payments migrations; do
    n=$(sqlite3 "$TMP/db.sqlite" "SELECT count(*) FROM \"$table\";" 2>/dev/null) || n="(no such table)"
    echo "   $table: $n"
done

# integrity_check can leave -wal/-shm next to the file; only the database itself is moved.
mv "$TMP/db.sqlite" "$OUT"
echo "✅ $OUT"
