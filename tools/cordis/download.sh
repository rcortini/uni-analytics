#!/usr/bin/env bash
# Download CORDIS's bulk project files (FP7, H2020, Horizon Europe) and unzip
# their organization CSVs into $1 (default: .cordis). Used by the Pages workflow.
set -euo pipefail
dest="${1:-.cordis}"
mkdir -p "$dest"
for prog in fp7 h2020 HORIZON; do
  zip="$dest/$prog.zip"
  url="https://cordis.europa.eu/data/cordis-${prog}projects-csv.zip"
  echo "downloading $url" >&2
  curl -fsSL --retry 4 --retry-delay 10 -o "$zip" "$url"
  mkdir -p "$dest/$prog"
  unzip -o -q "$zip" -d "$dest/$prog"
  rm "$zip"
  ls -la "$dest/$prog" >&2
done
