#!/bin/sh
# Bundles the page into H:/spectrix-phase0/web/dist
set -e; here=$(cd "$(dirname "$0")" && pwd); cd /h/spectrix-phase0/web; mkdir -p src dist
cp "$here"/*.js src/; cp "$here"/index.html dist/
node_modules/.bin/esbuild src/app.js --bundle --minify --format=iife --target=es2020,safari15 --outfile=dist/app.js
node_modules/.bin/esbuild node_modules/livekit-client/dist/livekit-client.fm.worker.mjs --bundle --minify --format=iife --target=es2020,safari15 --outfile=dist/fm-worker.js
