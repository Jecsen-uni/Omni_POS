# Deploy Omni POS to a Linux VM

## Prepare the host

Use a Linux VM with Docker Engine, the Docker Compose plugin, Bash, and `flock`. Set up an SSH deployment account with access to Docker and ownership of `/opt/omni-pos`. Copy the files from this directory into that path. If the GitHub Container Registry package is private, sign in to `ghcr.io` as the deployment account using credentials with package read access.

Copy `.env.example` to `.env` on the VM, restrict its permissions to the deployment account, and replace the sample database password with the output of `openssl rand -hex 32`. Keep the URL-safe password in that file and out of Git.

Install Caddy on the host and adapt `Caddyfile.example` for your DNS name and `POS_PORT`. Point the DNS record at the VM and allow inbound HTTPS and HTTP for certificate issuance and redirection. The app listens on loopback and uses secure session cookies.

## Publish and deploy

Run **Publish and deploy** on the repository’s default branch. The workflow runs the checks and publishes a commit-tagged image to GHCR. Its summary contains the immutable image reference.

For a manual deployment, run on the VM:

```bash
cd /opt/omni-pos
bash deploy.sh 'ghcr.io/your-org/omni-pos@sha256:REPLACE_WITH_DIGEST'
```

For GitHub Actions deployment, configure a `production` environment with variables `DEPLOY_HOST` and `DEPLOY_USER` and secrets `DEPLOY_KEY` and `DEPLOY_KNOWN_HOSTS`. Set the known-hosts line from a verified SSH host key. Select **Deploy the published image to the Linux VM** when dispatching the workflow. The SSH step uses port 22 and the installation path shown above.

## Create the first owner

After the first deployment, run the one-time bootstrap on the VM. The password prompt keeps it out of command history.

```bash
cd /opt/omni-pos
read -r -p 'Owner name: ' OWNER_NAME
read -r -p 'Owner email: ' OWNER_EMAIL
read -r -s -p 'Owner password: ' OWNER_PASSWORD; printf '\n'
export OWNER_NAME OWNER_EMAIL OWNER_PASSWORD
APP_IMAGE="$(cat .active-image)" docker compose run --rm --no-deps \
  -e OWNER_NAME -e OWNER_EMAIL -e OWNER_PASSWORD app node src/bootstrap-owner.js
unset OWNER_NAME OWNER_EMAIL OWNER_PASSWORD
```

Sign in through the HTTPS URL. Add products in **Inventory** and employee accounts in **Team**. Confirm the HTTPS `/health` endpoint returns `{"status":"ready"}`.

## Verify rollback

`bash scripts/rollback-drill.sh` runs from the repository on a Linux Docker host. It starts an isolated registry and Compose project, deploys a healthy digest, records a sale, and then deploys an image that returns HTTP 503. The script checks that the release exits with status 1, the previous digest is running, and the receipt and stock balance still match. The drill cleans up its own containers and database volume.

On the VM, a failed candidate restores the image recorded in `.active-image` and returns status 1 when that image passes health checks. Status 2 signals that recovery also failed. Keep the previous image available on the host. Apply backward-compatible migrations so the previous app can operate against the updated schema during rollback. A single app container is replaced during deployment, so allow a brief service interruption.
