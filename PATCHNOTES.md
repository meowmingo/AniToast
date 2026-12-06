# AniToast — Patch Notes

Online streaming extension for Seanime, for animetoast.cc (German dub and sub).

---

## At a glance

### Matching and episode lists
- Search results give Seanime clean titles ("Ger Dub/Sub" removed,
  apostrophes like "Darwin’s Game" shown correctly), with dub entries first
  when the dub is selected. This applies to auto and manual matching.
- Shows that matched but showed no episodes now load:
  - all **65 dub shows with the newer player** (Black Clover, Dorohedoro, …)
  - shows with **grouped episode links** ("Ep.1-12", "S2:E21-41"), now with
    every episode: Bleach, One Piece, The Quintessential Quintuplets, My Hero
    Academia and more
  - shows whose player sits on an **in-between AnimeToast page**: Blue Lock,
    Chainsaw Man, 86, Code Geass, Horimiya and more
  - **movie pages** labelled "Movie 1"
- Specials and recaps ("OVA Ep.1", "Ep.12.5") no longer take the place of
  real episodes.

### Servers
- **Voe, Byse (Filemoon), Vidmoly, DoodStream and Mp4Upload.**
- Both AnimeToast layouts are supported: the server tabs and the newer player.
- On the newer player, servers that are only numbered ("1"–"4") are told apart
  by where they lead, since the numbering differs per show.
- Deleted videos are named as such in the log, and DoodStream's moves to new
  domains are followed.

### Under the hood
- Cleaner, more consistent code.
- Patch notes show in Seanime's extension details.
- The log line `[AniToast] vX.Y.Z` shows which code version is running.

---

## Version history

### 1.0.2 · 6 Dec 2026 · current (code 1.2.8)
- Cleaner, more consistent code. Nothing changes in what plays.
- Byse lists each stream once.
- Version numbering reset from 1.0.6 to 1.0.2.

### Builds of 6 Dec 2026 (1.0.1 – 1.0.6, code 1.2.3 – 1.2.7)
- Newer-player shows work again, with numbered servers told apart by their
  links.
- Grouped episode links list and play every episode (Bleach and One Piece
  load again).
- Episodes on in-between AnimeToast pages play again.
- Movie pages labelled "Movie 1" show their episode.
- Deleted Mp4Upload and DoodStream videos are reported clearly, and DoodStream
  redirects are followed.
- Description fixed and patch notes added to Seanime's extension details.

### 1.0.0 · 4 Dec 2026 (code 1.2.2)
- First version.
- Reads both AnimeToast layouts: the server tabs and the newer player.
- Servers: Voe, Byse, Vidmoly, Mp4Upload (with its packed player unpacked)
  and DoodStream.
- Voe embeds that are only a link with a preview image are found, and tab
  links work whether absolute or relative.
