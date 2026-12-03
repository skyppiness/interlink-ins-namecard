Curated word lists for the name score (read by build.mjs, baked into score-data.mjs).

Format of every *.txt file here:
  # comment                    ignored
  @bonus N                     default bonus for the words that follow (until the next @bonus or @group)
  @group G                     the bonus of group G of this list, taken from WEIGHTS in build.mjs
                               (interlink.txt, crypto.txt, ai.txt, brands.txt and celeb.txt use groups; the other lists use @bonus;
                               ai.txt uses both)
  word word:N word             words separated by spaces; word:N gives that word its own bonus
Words are lowercase a-z and 0-9 only (no accents, no spaces): "phatloc", not "phát lộc".

Theme files (a name takes the largest bonus among the themes, so themes do not add up):
  crypto.txt ai.txt finance.txt game.txt myth.txt place.txt power.txt vn.txt abbr.txt interlink.txt brands.txt celeb.txt
(mixed.txt and lucky.txt are not themes: see below)
  interlink.txt   InterLink: public names of its products, tokens and entities. A fixed level per group
                  (core, product, word, related); the core names (itl, itlg, itlx, vitlg, interlink) lead their lengths.
  crypto.txt      crypto terms, people and wallets by groups (core, major, common, minor, niche). Coins and exchanges are
                  NOT listed here: they are scored by their CoinGecko rank (source/crypto.tsv, source/exchanges.tsv).
  brands.txt      brands, apps, sites and games known in many countries, in three groups: global, major, regional (Vietnam,
                  South-East Asia, big Asian consumer brands). Only names that are mainly the brand; a name that every other use
                  shares (an everyday word, a very common first name or surname) is worth less (WEIGHTS.shared).
  celeb.txt       celebrities that the Wikipedia reading statistics see badly (K-pop and other Asian stars, Vietnamese stars,
                  creators of the new platforms), in three groups by how well known they are worldwide.
  ai.txt          AI and technology: @bonus groups of words, and the groups leader and major for the labs, models and apps.
Lists that are built from the files in data/name-scores/source/ and have no .txt here:
  coins (CoinGecko), fame, fameorg, fameplace and famechar (Wikipedia reading statistics: people, organisations and brands,
  places, characters), web (Tranco list of the most visited sites), stock and brand (NASDAQ/NYSE), city (GeoNames, Vietnamese
  provinces), tech (Stack Overflow tags, PyPI), person and surname (US census, Faker), country, currency, countryname.
Information files (never change a score):
  trademark.txt   registered brands. Flag "trademark", for information only: since 1.2.0 brands are scored like any other
                  proper name (by how famous they are) and may be in packs.
  sensitive.txt   offensive or adult words. Flag "sensitive": the owner keeps them out of packs. The score is not lowered.
Other special files:
  weak.txt        English function words (the, of, which, would...): popularity capped so that they rank
                  below strong nouns and verbs of the same length.
  numbers.txt     famous numbers with their own bonus (007, 911, 168...), added to the number rules.
  mixed.txt       letter+digit names that people know (cr7, ps5, gta5, f35, mp3, ak47, a380, xbox360, h264, iphone15, m16, r2d2...), in three
                  groups by how far the name is known: global (all over the world), major (everybody in the field), notable (the fans);
                  WEIGHTS.mixed in build.mjs. The group is one more source of points for the theme of the name: a name that is also in a theme
                  list (web3 is a crypto term) takes the larger of the two and a quarter of the smaller (WEIGHTS.alnum.agree). What Wikipedia says
                  about a code (source/mixed.tsv, build_mixed.py) is added to this list by build.mjs, the larger of the two for a name in both.
                  A whole family goes in, not only the names somebody asked for.
  lucky.txt       the lucky numbers (888, 999, 666, 168, 8888...) that a famous word is paired with (pay999, 888bet, vip168): the group of a number
                  says how much it adds (WEIGHTS.lucky). The pairs themselves are made by a rule of score-engine.mjs (WEIGHTS.pair), not listed.
Any word in a list counts as meaningful even when it is not in the frequency data.
