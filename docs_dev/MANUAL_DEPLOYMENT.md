# Manual Deployment Guide

For when GitHub Actions is down (check [githubstatus.com](https://www.githubstatus.com)) or its queue is
stuck and the deploy cannot wait. Otherwise, merge to `master`: the automatic deploy also runs the linter
and keeps the logs.

```bash
./scripts/manual-deploy.sh
```

It needs the SSH key at `~/.ssh/lightsail-emaus.pem` and a clean checkout that contains the commit production
runs today. If the main checkout has changes from other work, use a worktree of the commit to deploy.

## What it does

| Step | Action                                                                             | If it fails, what is live                                              |
| ---- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1    | Refuses a checkout with uncommitted changes                                        | The previous version                                                   |
| 2    | Refuses a checkout older than what production runs                                 | The previous version                                                   |
| 3    | Builds locally                                                                     | The previous version                                                   |
| 4    | Saves the snapshot for `pnpm prod:rollback` and uploads next to the live builds    | The previous version                                                   |
| 5    | Backs up the database, installs dependencies and runs the migrations               | The previous version; some of the new migrations may have been applied |
| 6    | Switches the API to the new build, restarts it and waits for `/api/health`         | The previous web and possibly the new API                              |
| 7    | Points `apps/web/dist` at the new release                                          | The new API with the previous web                                      |

Every failure exits non-zero and prints what is live. From step 6 on, `pnpm prod:rollback` goes back to the
previous version. It does not undo migrations: step 5 prints the path of the backup taken just before them.

## Settings

| Variable   | Default                      |
| ---------- | ---------------------------- |
| `EC2_HOST` | `18.116.102.104` (Lightsail) |
| `EC2_USER` | `ubuntu`                     |
| `SSH_KEY`  | `~/.ssh/lightsail-emaus.pem` |

## Changing the script

Do not try it against production. `bash scripts/tests/manual-deploy.test.sh` runs it in a few seconds against a
fake server in a temporary directory, including a failed migration, a failed install, an API that does not
start and an incomplete web upload.

The order must stay the same as in `.github/workflows/deploy-production.yml`. Two things that look like
shortcuts and are not:

- `apps/web/dist` is a symlink to the live release. Copying into it overwrites the running site.
- `migration:run` reads `apps/api/src`, not `dist`. Without uploading `src`, new migrations are invisible and it
  answers "No pending migrations".

## See also

- [`infra/README.md`](../infra/README.md)
- [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md)
