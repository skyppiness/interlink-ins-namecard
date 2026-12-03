#!/bin/sh
# Rebuild the name scores from the sources, in order: data for the game, CSV, Excel, the page that shows the Excel,
# tests. (Until 1.3.0 a step wrote game-names.csv, the score of every name of the old pool of 1,499 names; the pool is now the score table
# itself, 130,000 names and more, so that step is gone: data/name-scores/game-names.csv stays as the last one it wrote.)
#   tools/name-score/rebuild.sh                   use the source files already in data/name-scores/source/
#   tools/name-score/rebuild.sh --sources         first re-read wordfreq, census and Faker names, ISO codes, CoinGecko
#                                                 (coins and exchanges), NASDAQ/NYSE symbols, GeoNames, Stack Overflow
#                                                 tags, PyPI and the Tranco list of the most visited sites (a few minutes)
#   tools/name-score/rebuild.sh --fame            first re-read the Wikipedia reading statistics (build_fame.py: 36 monthly
#                                                 top lists; Wikimedia answers a few requests per minute, so allow an hour or
#                                                 more; raw answers are cached in $NAME_SCORE_CACHE, so a second run is quick)
#   tools/name-score/rebuild.sh --mixed           first re-read what Wikipedia knows about the codes of letters and digits (build_mixed.py: the
#                                                 list of the titles of English Wikipedia, one download of 110 MB, then about a thousand
#                                                 requests, a few hours the first time; the answers are cached in $NAME_SCORE_CACHE, and the
#                                                 title list is kept in its folder `dump/`)
#   (the flags can be given together)
# Python: $NAME_SCORE_PYTHON, a Python with wordfreq 3.1.1, openpyxl 3.1.5, pycountry 24.6.1, names 0.3.0 and faker
# (see build_words.py). Every step stops the script on error; nothing falls back silently.
# After this, the game page still holds the old scorer: run `npm run embed-scores`, then `npm test`.
set -eu
cd "$(dirname "$0")/../.."
PY="${NAME_SCORE_PYTHON:-python3}"
for arg in "$@"; do
  case "$arg" in
    --sources) "$PY" tools/name-score/build_words.py; "$PY" tools/name-score/build_sources.py ;;
    --fame) if [ -n "${NAME_SCORE_CACHE:-}" ]; then "$PY" tools/name-score/build_fame.py --cache "$NAME_SCORE_CACHE"; else "$PY" tools/name-score/build_fame.py; fi ;;
    --mixed) if [ -n "${NAME_SCORE_CACHE:-}" ]; then "$PY" tools/name-score/build_mixed.py --cache "$NAME_SCORE_CACHE"; else "$PY" tools/name-score/build_mixed.py; fi ;;
    *) echo "usage: $0 [--sources] [--fame] [--mixed]" >&2; exit 2 ;;
  esac
done
node tools/name-score/build.mjs
"$PY" tools/name-score/write_xlsx.py
"$PY" tools/name-score/xlsx_to_html.py
node --test tools/name-score/test/
echo "rebuild: done. The page index.html still holds the previous scorer: run 'npm run embed-scores' and then 'npm test'."
