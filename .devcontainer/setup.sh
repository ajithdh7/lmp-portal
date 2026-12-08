#!/usr/bin/env bash
# One-time setup: local PostgreSQL, dependencies, schema and demo data.
set -euo pipefail
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql >/dev/null
sudo service postgresql start
# The node user may sudo to root only, so switch to postgres through root.
pg() { sudo su postgres -c "cd /tmp && psql -qc \"$1\"" < /dev/null || true; }
pg "CREATE ROLE lmp LOGIN PASSWORD 'lmp' SUPERUSER"
pg "CREATE DATABASE lmp OWNER lmp"
pg "CREATE DATABASE lmp_test OWNER lmp"
npm run install:all
npm --prefix server run seed:demo
