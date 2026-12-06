# AniToast patch notes

Versions are the manifest version that Seanime shows. The log line
`[AniToast] vX.Y.Z` names the provider code's own version.

## 1.0.6 (6 Dec 2026, code 1.2.8)
- The whole provider was rewritten from the ground up: search, episode lists,
  the newer player and the Voe, Vidmoly and Byse decoding are new code, and
  the tab, grouped-link, in-between, DoodStream and Mp4Upload parts were
  restructured around shared helpers. Behaviour is unchanged (all 130 test
  checks pass, including new ones for search).
- Byse no longer lists a second copy of each stream on a backup server.

## 1.0.5 (6 Dec 2026, code 1.2.7)
- Tidier code: one helper for the browser-style page requests, and an
  updated header describing both page layouts.
- Description fixed, and these notes added to the manifest so Seanime shows
  them in the extension's details.

## 1.0.4 (6 Dec 2026, code 1.2.6)
- Newer-player shows: their server dropdown only shows "1", "2", "3", "4",
  and the hoster behind a number differs per show (server 3 is Vidmoly on
  most, Mp4Upload on some). Each server is now told apart by the link it
  returns.
- Links already asked for are remembered, so trying all servers of an
  episode doesn't repeat requests.

## 1.0.3 (6 Dec 2026, code 1.2.5)
- Grouped episode links ("Ep.1-12", "S2:E21-41", "Ep.1-25+OVA") list every
  episode in the group and play each one, whether the group page numbers its
  episodes like the show (One Piece) or from 1 (Bleach). Bleach and One Piece
  load again.
- The 65 dub shows with the newer player work again: their numbered servers
  are Voe, Byse, Vidmoly and Mp4Upload.
- Pages whose only link is a special ("Movie 1", "Film 1") show it as
  episode 1. Specials and recaps ("OVA Ep.1", "Ep.12.5") no longer take the
  place of real episodes.

## 1.0.2 (6 Dec 2026, code 1.2.4)
- Episodes whose player sits on an in-between AnimeToast page
  (".../16971-2/?link=0") are followed to that page and play again. This
  affects Blue Lock, Bleach, Chainsaw Man, Code Geass, 86, Horimiya and
  others.

## 1.0.1 (6 Dec 2026, code 1.2.3)
- Mp4Upload and DoodStream pages that say a video was removed or not found
  are logged as such.
- A DoodStream page that forwards to another domain is followed.
- An unrecognised DoodStream page logs its title and a short sample.

## 1.0.0 (4 Dec 2026, code 1.2.2)
- First version.
- Reads both AnimeToast layouts: the server tabs and the newer player.
- Servers: Voe, Byse (Filemoon), Vidmoly, Mp4Upload (back again, with its
  packed player unpacked) and DoodStream (new).
- Voe embeds that are only a link with a preview image are found, and tab
  links work whether they are absolute or relative.
