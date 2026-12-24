#!/bin/bash
# Daily backup of the production database (cron 3:00, and by hand with `make db-backup`).
#
#   1. consistent snapshot with SQLite's `.backup`, compressed, kept 7 days on this server;
#   2. the copy that leaves the server is ENCRYPTED first, with a public key (`age`). The private
#      key is not on this server, so neither the server nor the app's AWS key can read what is in S3;
#   3. upload. The app's AWS key can only PUT here: it does not list, read or delete backups. Old
#      copies expire by a lifecycle rule of the bucket (90 days), not from this script.
#
# If it cannot encrypt it does NOT upload: the local backup stays and the script exits 1.
# Reading one back: scripts/db-backup-restore.sh (on a machine that has the private key).
set -euo pipefail

# Configuration (the environment overrides are for tests)
DB_PATH="${DB_PATH:-/var/www/emaus/apps/api/database.sqlite}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/emaus}"
RECIPIENT_FILE="${RECIPIENT_FILE:-/etc/emaus/backup-recipient.txt}"
S3_BUCKET="${S3_BUCKET:-emaus-media}"
S3_PREFIX="backups/database"
LOCAL_RETENTION_DAYS=7

# Snapshots hold personal data: readable by their owner only.
umask 077

TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_NAME="emaus_$TIMESTAMP.sqlite"
BACKUP_FILE="$BACKUP_DIR/$BACKUP_NAME"
BACKUP_GZ="$BACKUP_FILE.gz"
ENCRYPTED="$BACKUP_GZ.age"

echo "💾 Creating database backup for Emaus"

mkdir -p "$BACKUP_DIR"

if [ ! -f "$DB_PATH" ]; then
    echo "⚠️ Database file not found: $DB_PATH"
    exit 0
fi

# The encrypted copy only exists to be uploaded.
trap 'rm -f "$ENCRYPTED"' EXIT

echo "📦 Creating SQLite backup..."
# A `.backup` that fails on a lock can leave an empty file behind: do not count it as a backup.
if ! sqlite3 "$DB_PATH" ".backup $BACKUP_FILE" || [ ! -s "$BACKUP_FILE" ]; then
    rm -f "$BACKUP_FILE"
    echo "❌ The snapshot failed (database locked?). Nothing saved, nothing uploaded."
    exit 1
fi

echo "🗜️ Compressing backup..."
gzip "$BACKUP_FILE"
echo "✅ Local backup: $BACKUP_GZ ($(du -h "$BACKUP_GZ" | cut -f1))"

echo "🧹 Cleaning local backups older than $LOCAL_RETENTION_DAYS days..."
find "$BACKUP_DIR" -name "emaus_*.gz" -type f -mtime +$LOCAL_RETENTION_DAYS -delete

if ! command -v age >/dev/null 2>&1; then
    echo "❌ 'age' is not installed: the backup stays on this server only, NOT uploaded."
    exit 1
fi
if ! grep -qE '^age1[a-z0-9]+$' "$RECIPIENT_FILE" 2>/dev/null; then
    echo "❌ No public key in $RECIPIENT_FILE: the backup stays on this server only, NOT uploaded."
    exit 1
fi
if ! command -v aws >/dev/null 2>&1; then
    echo "❌ AWS CLI not found: the backup stays on this server only, NOT uploaded."
    exit 1
fi

echo "🔐 Encrypting..."
age -R "$RECIPIENT_FILE" -o "$ENCRYPTED" "$BACKUP_GZ"

echo "📤 Uploading to S3..."
aws s3 cp "$ENCRYPTED" "s3://$S3_BUCKET/$S3_PREFIX/$BACKUP_NAME.gz.age" \
    --storage-class STANDARD_IA \
    --only-show-errors
echo "✅ S3 upload: s3://$S3_BUCKET/$S3_PREFIX/$BACKUP_NAME.gz.age"

echo "💾 Backup completed successfully!"
