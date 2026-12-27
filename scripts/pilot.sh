#!/bin/sh
set -eu
umask 077
mkdir -p .local/pilot
curl --retry 3 --fail --max-time 90 -sSL https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797841775583-dellivery_pack_v1.1.zip -o .local/pilot.zip
unzip -oq .local/pilot.zip -d .local/pilot
wc -l .local/pilot/*.jsonl
