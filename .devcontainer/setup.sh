#!/usr/bin/env bash
# One-time setup: local PostgreSQL, dependencies, schema and demo data.
set -euo pipefail
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql >/dev/null
sudo service postgresql start
sudo -u postgres psql -qc "CREATE ROLE lmp LOGIN PASSWORD 'lmp' SUPERUSER" || true
sudo -u postgres psql -qc "CREATE DATABASE lmp OWNER lmp" || true
sudo -u postgres psql -qc "CREATE DATABASE lmp_test OWNER lmp" || true
npm run install:all
npm --prefix server run seed:demo
