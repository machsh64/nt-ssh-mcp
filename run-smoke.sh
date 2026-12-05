#!/bin/sh
# One-shot acceptance test for the deployed gateway. Deletes its temp key file afterwards.
set -e
cd /home/dockerapp/mcp-docker/nt-mcp-gateway

docker cp .smoke.env nt-mcp-gateway:/tmp/smoke.env
docker compose exec -T nt-mcp-gateway sh -c 'set -a; . /tmp/smoke.env; set +a; node scripts/mcp-smoke.mjs'
docker exec nt-mcp-gateway rm -f /tmp/smoke.env
rm -f /home/dockerapp/mcp-docker/nt-mcp-gateway/.smoke.env
echo SMOKE_SCRIPT_DONE
