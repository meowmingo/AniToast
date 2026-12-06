/// <reference path="./online-streaming-provider.d.ts" />
/// <reference path="./core.d.ts" />

/*
 * AnimeToast (animetoast.cc) online streaming provider for Seanime.
 *
 * AnimeToast serves two page layouts; this provider reads whichever a show has:
 *   - Server tabs ("Voe", "FMoon", "VidM", "DoodStream", "Mp4Upload"): every
 *     tab lists episode links ("?link=N" labelled "Ep. 1"); the link's page
 *     holds the hoster's embed. Some shows group episodes in one link
 *     ("Ep.1-12", "S2:E21-41") or put the embed on an in-between AnimeToast
 *     page (".../16971-2/?link=0"), which lists the episodes in its own tabs.
 *   - The newer player (<div class="simple-iframe-player" data-title=...>):
 *     episodes and embeds come from admin-ajax.php ("get_episode_data") with a
 *     server id from the player's dropdown. Most dropdowns only show "1".."4",
 *     so the hoster behind an id is told by the link it returns.
 *
 * Servers: voe, byse (Filemoon's player), vidmoly, doodstream, mp4upload.
 *
 * Based on Pal's AnimeToast provider (https://github.com/Pal-droid/Seanime-Providers),
 * whose search, newer-player, VOE, Vidmoly and Byse code this still uses:
 *
 *   MIT License
 *
 *   Copyright (c) 2025 Pal
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 */

/**
 * One server tab of the tab layout and its episode links. A link usually holds
 * one episode (number === to); a grouped link ("Ep.1-12", "S2:E21-41") holds
 * number..to, listed on an in-between AnimeToast page.
 */
type Tab = { name: string; links: TabLink[] };
type TabLink = { number: number; to: number; href: string };

/** What the newer player needs for its AJAX calls. */
type PlayerMeta = { title: string; nonce: string; ajaxUrl: string; servers: { id: string; name: string }[] };

/** Playable sources plus the referer the hoster expects. */
type Resolved = { videoSources: VideoSource[]; referer: string };

class Provider {
  // Shown in the log lines, so a log tells which version Seanime actually ran.
  version: string = "1.2.7";

  base: string = "https://www.animetoast.cc";
  userAgent: string =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  // Server name -> how it is labelled in the tabs / the player's dropdown.
  serverLabels: { [server: string]: RegExp } = {
    voe: /\bvoe\b/i,
    byse: /byse|fmoon|filemoon/i,
    vidmoly: /vidm/i,
    doodstream: /dood/i,
    mp4upload: /mp4/i,
  };

  // Server -> the hoster's host names, to tell which hoster a link leads to.
  hosterPatterns: { [server: string]: RegExp } = {
    voe: /voe/i,
    byse: /byse|filemoon/i,
    vidmoly: /vidmoly/i,
    doodstream: /dood|d0o0d|d000d|ds2play|playmogo/i,
    mp4upload: /mp4upload/i,
  };

  // The newer player's usual server ids, tried first when its dropdown only
  // shows numbers ("1", "2", "3", "4").
  defaultServerIds: { [server: string]: string } = { voe: "1", byse: "2", vidmoly: "3", mp4upload: "4" };

  // Newer player: embed links already asked for (page|server id|episode),
  // so trying the servers of one episode doesn't repeat AJAX requests.
  playerLinks: { [key: string]: URL | null } = {};

  getSettings(): Settings {
    return {
      episodeServers: ["voe", "byse", "vidmoly", "doodstream", "mp4upload"],
      supportsDub: true,
    };
  }

  // ================================================================== search

  async search(query: SearchOptions): Promise<SearchResult[]> {
    const url = `${this.base}/?s=${encodeURIComponent(query.query)}`;
    const res = await fetch(url);
    const html = await res.text();

    const results: SearchResult[] = [];
    const regex = /<div id="post-\d+"[^>]*>[\s\S]*?<h3><a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g;
    let match;

    while ((match = regex.exec(html)) !== null) {
      const resultUrl = match[1];
      const rawTitle = match[2];
      const cleanedTitle = rawTitle.replace(/\s*Ger\s*(Sub|Dub)\s*/gi, "").trim();
      const id = resultUrl.replace(this.base, "").replace(/^\//, "").replace(/\/$/, "");
      const isDub = rawTitle.toLowerCase().includes("dub");

      results.push({
        id,
        title: cleanedTitle,
        url: resultUrl,
        subOrDub: isDub ? "dub" : "sub",
      });
    }

    if (!results.length) {
      throw new Error("No anime found");
    }

    if (query.dub) {
      results.sort((a, b) => {
        if (a.subOrDub === "dub" && b.subOrDub !== "dub") return -1;
        if (a.subOrDub !== "dub" && b.subOrDub === "dub") return 1;
        return 0;
      });
    }

    return results;
  }

  // ================================================================ episodes

  async findEpisodes(id: string): Promise<EpisodeDetails[]> {
    try {
      const seriesUrl = `${this.base}/${String(id).replace(/^\/+|\/+$/g, "")}/`;
      console.log(`[AniToast] v${this.version}: fetching episode list for ${seriesUrl}`);
      const pageHtml = await this.fetchPage(seriesUrl, `${this.base}/`);

      // Server tabs: the episode numbers from the "Ep. N" links of all tabs.
      const tabs = this.parseTabs(pageHtml);
      if (tabs.length > 0) {
        console.log(`[AniToast] Tab layout: ${tabs.map(tab => `${tab.name} (${tab.links.length})`).join(", ")}`);
        const numbers: number[] = [];
        for (const tab of tabs) {
          for (const link of tab.links) {
            for (let n = link.number; n <= link.to; n++) {
              if (numbers.indexOf(n) === -1) numbers.push(n);
            }
          }
        }
        numbers.sort((a, b) => a - b);
        if (numbers.length === 0) throw new Error("No episodes found in the server tabs");
        console.log(`[AniToast] Found ${numbers.length} episodes in the server tabs`);
        return numbers.map(number => ({ id: `${id}-${number}`, title: `Episode ${number}`, number, url: seriesUrl }));
      }

      // The newer player: the episode list comes from the AJAX endpoint.
      const metadata = this.parseSeriesMetadata(pageHtml, seriesUrl);
      const serverId = metadata.servers.length > 0 ? metadata.servers[0].id : "1";
      console.log(`[AniToast] Player layout; requesting episode list via AJAX: server=${serverId}, title=${JSON.stringify(metadata.title)}`);
      const episodesData = await this.ajaxEpisodeData(metadata, seriesUrl, serverId, null);
      if (episodesData?.success !== true || !Array.isArray(episodesData?.data?.episodes)) {
        const message = episodesData?.data?.message || episodesData?.message || "episodes array missing";
        console.error(`[AniToast] Episode-list AJAX request failed: success=${String(episodesData?.success)}, message=${message}`);
        throw new Error(`AniToast episode-list request failed: ${message}`);
      }

      const seen = new Set();
      const episodes = episodesData.data.episodes.flatMap((item: any) => {
        const number = Number(item?.number);
        if (!Number.isInteger(number) || number < 1 || seen.has(number)) return [];
        seen.add(number);
        const title = typeof item.title === "string" && item.title.trim()
          ? this.decodeHtmlEntities(item.title).trim()
          : `Episode ${number}`;
        return [{ id: `${id}-${number}`, title, number, url: seriesUrl }];
      });
      if (episodes.length === 0) {
        throw new Error("No episodes found");
      }

      console.log(`[AniToast] Found ${episodes.length} episodes via AJAX`);
      return episodes;
    } catch (error: any) {
      console.error(`[AniToast] findEpisodes failed for ${id}:`, error);
      throw new Error(`Failed to fetch episodes: ${error.message}`);
    }
  }

  // ================================================================= servers

  async findEpisodeServer(episode: EpisodeDetails, server: string): Promise<EpisodeServer> {
    const requestedServer = String(server || "voe").trim().toLowerCase();
    console.log(`[AniToast] v${this.version}: resolving episode ${episode?.number ?? "?"} with requested server "${requestedServer}"`);
    if (!this.serverLabels[requestedServer]) {
      throw new Error(`Server ${server} is not supported`);
    }

    const episodeNumber = Number(episode?.number);
    if (!Number.isInteger(episodeNumber) || episodeNumber < 1) {
      throw new Error("Invalid episode number");
    }

    const seriesUrl = this.seriesUrlForEpisode(episode);
    console.log(`[AniToast] Fetching series page for episode ${episodeNumber}: ${seriesUrl}`);
    const pageHtml = await this.fetchPage(seriesUrl, `${this.base}/`);

    const tabs = this.parseTabs(pageHtml);
    const embedUrl = tabs.length > 0
      ? await this.embedFromTabs(tabs, requestedServer, episodeNumber, seriesUrl)
      : await this.embedFromPlayer(pageHtml, requestedServer, episodeNumber, seriesUrl);

    console.log(`[AniToast] ${requestedServer} embed: ${embedUrl.origin}${embedUrl.pathname}`);
    if (embedUrl.protocol !== "https:") {
      throw new Error(`AniToast returned an insecure ${requestedServer} URL`);
    }

    let result: Resolved;
    if (requestedServer === "voe") result = await this.resolveVoe(embedUrl, seriesUrl, episodeNumber);
    else if (requestedServer === "byse") result = { videoSources: await this.extractByseSources(embedUrl.toString()), referer: embedUrl.toString() };
    else if (requestedServer === "vidmoly") result = await this.resolveVidmoly(embedUrl, seriesUrl);
    else if (requestedServer === "doodstream") result = await this.resolveDoodStream(embedUrl, seriesUrl);
    else result = await this.resolveMp4Upload(embedUrl, seriesUrl);

    const videoSources = result.videoSources;
    console.log(`[AniToast] ${requestedServer} payload decoded: ${videoSources.length} playable source(s)${videoSources.length ? ` (${videoSources.map(source => source.type).join(", ")})` : ""}`);
    if (!videoSources.length) {
      console.error(`[AniToast] No playable source found for episode ${episodeNumber} on ${requestedServer}`);
      throw new Error(`${requestedServer} stream data could not be decoded`);
    }

    return {
      server: requestedServer,
      headers: {
        Referer: result.referer,
        "User-Agent": this.userAgent,
      },
      videoSources,
    };
  }

  /** Tab layout: the episode's link in the server's tab, then the embed on that link's page. */
  async embedFromTabs(tabs: Tab[], requestedServer: string, episodeNumber: number, seriesUrl: string): Promise<URL> {
    const tab = tabs.find(t => this.serverLabels[requestedServer].test(t.name));
    if (!tab) {
      throw new Error(`${requestedServer} is not offered for this anime (servers: ${tabs.map(t => t.name).join(", ")})`);
    }
    const link =
      tab.links.find(l => l.number === episodeNumber && l.to === episodeNumber) ||
      tab.links.find(l => l.number <= episodeNumber && episodeNumber <= l.to);
    if (!link) {
      throw new Error(`Episode ${episodeNumber} is not available on ${tab.name}`);
    }
    let grouped = link.to > link.number;

    let linkUrl = new URL(link.href, seriesUrl).toString();
    console.log(`[AniToast] Tab "${tab.name}", episode ${episodeNumber}: ${linkUrl}`);
    let linkHtml = await this.fetchPage(linkUrl, seriesUrl);

    // Some shows link from the player area to an in-between AnimeToast page
    // (e.g. /16971-2/?link=0) that holds the actual hoster player.
    for (let hop = 0; hop < 2; hop++) {
      const next = this.innerPlayerPage(linkHtml, linkUrl);
      if (!next) break;
      console.log(`[AniToast] Player is on another AnimeToast page: ${next}`);
      linkHtml = await this.fetchPage(next, linkUrl);
      linkUrl = next;
      if (grouped) {
        // "Ep.1-12" etc.: that page lists the group's episodes in its own tabs.
        const picked = await this.episodeInGroup(linkHtml, linkUrl, link.number, episodeNumber, requestedServer);
        linkHtml = picked.html;
        linkUrl = picked.url;
        grouped = false;
        break;
      }
    }
    if (grouped && episodeNumber !== link.number && link.to - link.number > 1) {
      throw new Error(`Episode ${episodeNumber} is only in a combined file on ${tab.name}`);
    }

    const embed = this.findEmbed(linkHtml, requestedServer);
    if (embed) return new URL(embed, linkUrl);

    // The link's page may use the newer player instead of a plain embed.
    if (/simple-iframe-player/.test(linkHtml)) {
      return this.embedFromPlayer(linkHtml, requestedServer, episodeNumber, linkUrl);
    }

    const area = this.playerArea(linkHtml);
    console.error(`[AniToast] No embed found on ${linkUrl}; player area: ${area ? area.slice(0, 400).replace(/\s+/g, " ") : "missing"}`);
    throw new Error(`No ${requestedServer} embed found for episode ${episodeNumber}`);
  }

  /** Newer player: the embed URL from the AJAX endpoint, with the server id from the page's dropdown. */
  async embedFromPlayer(pageHtml: string, requestedServer: string, episodeNumber: number, pageUrl: string): Promise<URL> {
    const metadata = this.parseSeriesMetadata(pageHtml, pageUrl);
    const notOffered = () =>
      new Error(`${requestedServer} is not offered for this anime (servers: ${metadata.servers.map(s => s.name).join(", ") || "unknown"})`);

    // A named dropdown says which id is which hoster. Most shows list the
    // servers only as "1", "2", "3", "4", and the hoster behind a number differs
    // per show (server 3 is Vidmoly on most, Mp4Upload on some), so then each id
    // is asked and the one whose link leads to the requested hoster is used.
    const named = metadata.servers.filter(s => !/^\d+$/.test(s.name));
    const listed = named.find(s => this.serverLabels[requestedServer].test(s.name));
    let candidates: string[];
    if (listed) {
      candidates = [listed.id];
    } else if (named.length > 0) {
      throw notOffered();
    } else {
      const ids = metadata.servers.length > 0 ? metadata.servers.map(s => s.id) : ["1", "2", "3", "4"];
      const usual = this.defaultServerIds[requestedServer];
      candidates = usual && ids.indexOf(usual) !== -1 ? [usual, ...ids.filter(id => id !== usual)] : ids;
    }

    let lastMessage = "";
    for (const serverId of candidates) {
      const url = await this.playerEmbedUrl(metadata, pageUrl, serverId, episodeNumber);
      if (!url) {
        lastMessage = `server ${serverId} returned no link`;
        continue;
      }
      if (listed || this.hosterPatterns[requestedServer].test(url.hostname)) {
        console.log(`[AniToast] Server ${serverId} is ${requestedServer} (${url.hostname})`);
        return url;
      }
      console.log(`[AniToast] Server ${serverId} is ${url.hostname}, not ${requestedServer}`);
    }
    if (lastMessage && listed) {
      throw new Error(`AniToast could not resolve ${requestedServer} for episode ${episodeNumber}: ${lastMessage}`);
    }
    throw notOffered();
  }

  /** The embed link AniToast's AJAX gives for one server id and episode (null if none); cached per page. */
  async playerEmbedUrl(metadata: PlayerMeta, pageUrl: string, serverId: string, episodeNumber: number): Promise<URL | null> {
    const key = `${pageUrl}|${serverId}|${episodeNumber}`;
    if (this.playerLinks[key] !== undefined) return this.playerLinks[key];
    if (Object.keys(this.playerLinks).length > 200) this.playerLinks = {};

    console.log(`[AniToast] Requesting AJAX episode data: episode=${episodeNumber}, server=${serverId}, title=${JSON.stringify(metadata.title)}`);
    const ajaxData = await this.ajaxEpisodeData(metadata, pageUrl, serverId, episodeNumber);
    let url: URL | null = null;
    if (ajaxData?.success === true && ajaxData?.data?.url) {
      url = new URL(String(ajaxData.data.url), this.base);
    } else {
      const message = ajaxData?.data?.message || ajaxData?.message || "no URL";
      console.log(`[AniToast] AJAX gave no link for server ${serverId}, episode ${episodeNumber}: success=${String(ajaxData?.success)}, message=${message}`);
    }
    if (url) this.playerLinks[key] = url;
    return url;
  }

  // ============================================================ page reading

  /** GET a page the way a browser would (HTML accept header, referer, 35 s timeout). */
  getPage(url: string, referer: string): Promise<FetchResponse> {
    return fetch(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: referer,
        "User-Agent": this.userAgent,
      },
      timeout: 35,
    });
  }

  /** An AniToast page's HTML; throws on an HTTP error. */
  async fetchPage(url: string, referer: string): Promise<string> {
    const response = await this.getPage(url, referer);
    console.log(`[AniToast] Page response: HTTP ${response.status} ${response.statusText || ""}`.trim());
    if (!response.ok) {
      throw new Error(`AniToast page request failed: ${response.status} ${response.statusText}`);
    }
    return await response.text();
  }

  /**
   * The server tabs of the tab layout, in page order:
   * [{ name: "Mp4Upload", links: [{ number: 1, href: ".../?link=24" }, ...] }, ...]
   */
  parseTabs(html: string): Tab[] {
    const names: { [tab: string]: string } = {};
    const headerRegex = /<a[^>]*data-toggle="tab"[^>]*href="[^"]*#multi_link_tab(\d+)"[^>]*>([^<]+)<\/a>/gi;
    let match;
    while ((match = headerRegex.exec(html)) !== null) {
      names[match[1]] = this.decodeHtmlEntities(match[2]).trim();
    }

    const parsed: { name: string; links: (TabLink & { special: boolean })[] }[] = [];
    const paneRegex = /<div[^>]*id="multi_link_tab(\d+)"[^>]*>([\s\S]*?)<\/div>/gi;
    while ((match = paneRegex.exec(html)) !== null) {
      const links = [];
      const linkRegex = /<a[^>]*href="([^"]*\?link=\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
      let link;
      while ((link = linkRegex.exec(match[2])) !== null) {
        const label = this.parseEpisodeLabel(this.decodeHtmlEntities(link[2].replace(/<[^>]+>/g, " ")));
        if (label) links.push({ number: label.from, to: label.to, special: label.special, href: this.decodeHtmlEntities(link[1]) });
      }
      parsed.push({ name: names[match[1]] || `Tab ${match[1]}`, links });
    }

    // Specials ("OVA", "Movie 1") only count when the page has no numbered
    // episodes at all, e.g. a movie whose only link is labelled "Movie 1".
    const numbered = parsed.some(tab => tab.links.some(link => !link.special));
    const tabs: Tab[] = [];
    for (const tab of parsed) {
      const links = tab.links
        .filter(link => !numbered || !link.special)
        .map(link => ({ number: link.number, to: link.to, href: link.href }));
      if (links.length > 0) tabs.push({ name: tab.name, links });
    }
    return tabs;
  }

  /**
   * The episodes an episode link holds, from its label:
   *   "Ep. 5" -> 5, "Ep.5/OVA" -> 5, "Ep.5/Ep.6" -> 5-6,
   *   "Ep.1-12", "Ep.1-25+OVA", "S2:E21-41", "S8:152-167" -> a group,
   *   "OVA", "OVA 2", "OVA Ep.1", "Movie 1", "Film 2", "Sp.3" -> a special,
   *   "Ep.12.5" (recap) -> null.
   */
  parseEpisodeLabel(label: string): { from: number; to: number; special: boolean } | null {
    const text = label.replace(/\s+/g, " ").trim();
    if (/^(?:OVA|OAD|Sp\b|Sp\.|Special|Movie|Film)/i.test(text) && !/\/\s*Ep\.?\s*\d/i.test(text)) {
      const n = text.match(/(\d+)\s*$/);
      const number = n ? parseInt(n[1], 10) : 1;
      return { from: number, to: number, special: true };
    }
    if (/^Ep\.?\s*\d+\.\d/i.test(text)) return null;

    const group = text.match(/^(?:S\d+\s*:\s*)?(?:Ep?\.?\s*)?0*(\d+)\s*-\s*(?:Ep?\.?\s*)?0*(\d+)/i);
    if (group) {
      const from = parseInt(group[1], 10);
      const to = parseInt(group[2], 10);
      return { from, to: to >= from && to - from <= 2000 ? to : from, special: false };
    }
    const pair = text.match(/^Ep\.?\s*0*(\d+)\s*\/\s*Ep\.?\s*0*(\d+)/i);
    if (pair && +pair[2] === +pair[1] + 1) return { from: +pair[1], to: +pair[2], special: false };

    const single = text.match(/^(?:S\d+\s*:\s*)?E\s*0*(\d+)\b/i) || text.match(/Ep\.?\s*0*(\d+)/i);
    return single ? { from: parseInt(single[1], 10), to: parseInt(single[1], 10), special: false } : null;
  }

  /**
   * A grouped link ("Ep.1-12") opened an in-between page that lists the group's
   * episodes in its own server tabs. That page is numbered either like the show
   * (One Piece: "Ep. 62") or from 1 (Bleach "S2:E21-41": "Ep. 1" is episode 21);
   * the entry the group link opened tells which. Returns the episode's page.
   */
  async episodeInGroup(html: string, pageUrl: string, groupFrom: number, episodeNumber: number, server: string): Promise<{ html: string; url: string }> {
    const linkNo = (href: string) => {
      const m = href.match(/[?&]link=(\d+)/);
      return m ? Number(m[1]) : -1;
    };
    const current = linkNo(pageUrl);
    const tabs = this.parseTabs(html);
    let firstLabel = -1;
    let home: Tab | undefined;
    for (const tab of tabs) {
      for (const link of tab.links) {
        if (link.number === link.to && linkNo(link.href) === current) {
          firstLabel = link.number;
          home = tab;
        }
      }
    }
    if (!home) {
      if (episodeNumber === groupFrom) return { html, url: pageUrl };
      throw new Error(`Could not read the episode list for episode ${episodeNumber} on ${pageUrl}`);
    }

    const target = episodeNumber - groupFrom + firstLabel;
    const tab = tabs.find(t => this.serverLabels[server].test(t.name)) || home;
    const link = tab.links.find(l => l.number === target && l.to === target);
    if (!link) {
      throw new Error(`Episode ${episodeNumber} is not available on ${tab.name}`);
    }
    const url = new URL(link.href, pageUrl).toString();
    console.log(`[AniToast] Episode ${episodeNumber} is "${tab.name}" Ep. ${target} there: ${url}`);
    if (linkNo(url) === current) return { html, url: pageUrl };
    return { html: await this.fetchPage(url, pageUrl), url };
  }

  /**
   * The hoster embed URL on an episode page ("" if none). The player area holds
   * an iframe, or on some shows only a link to the hoster with a preview image
   * (<a href="https://voe.sx/abc123"><img ...></a>).
   */
  findEmbed(html: string, server: string): string {
    const hostPatterns: { [server: string]: RegExp } = {
      voe: /voe|\/e\/[a-z0-9]+/i,
      byse: /byse|filemoon|\/[a-z]\/[a-z0-9]+/i,
      vidmoly: /vidmoly/i,
      doodstream: /dood|d0o0d|d000d|ds2play/i,
      mp4upload: /mp4upload/i,
    };
    const candidates: string[] = [];
    const collect = (text: string, re: RegExp) => {
      let match;
      while ((match = re.exec(text)) !== null) {
        let src = this.decodeHtmlEntities(match[1]).trim();
        if (src.startsWith("//")) src = `https:${src}`;
        if (!/^https?:\/\//i.test(src) || /animetoast\./i.test(src) || /\.(?:png|jpe?g|gif|webp)(?:$|\?)/i.test(src)) continue;
        if (candidates.indexOf(src) === -1) candidates.push(src);
      }
    };
    const iframes = () => /<iframe\b[^>]*?\b(?:data-src|src)\s*=\s*["']([^"']+)["']/gi;

    const area = this.playerArea(html);
    if (area) {
      collect(area, iframes());
      collect(area, /<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["']/gi);
    }
    if (candidates.length === 0 && !this.innerPlayerPage(html, this.base)) collect(html, iframes());

    const pick = candidates.find(src => hostPatterns[server].test(src)) || candidates[0] || "";
    return pick ? this.embedForm(pick, server) : "";
  }

  /** The contents of the #player-embed area ("" if the page has none). */
  playerArea(html: string): string {
    const at = html.indexOf('id="player-embed"');
    if (at < 0) return "";
    return (html.slice(at).match(/^[^>]*>([\s\S]*?)<\/div>/) || ["", html.slice(at, at + 3000)])[1];
  }

  /**
   * An AnimeToast page that the player area links to instead of a hoster
   * (<a href="https://www.animetoast.cc/16971-2/?link=0"><img ...></a>), or "".
   */
  innerPlayerPage(html: string, pageUrl: string): string {
    const area = this.playerArea(html);
    const re = /<(?:a|iframe)\b[^>]*?\b(?:href|data-src|src)\s*=\s*["']([^"']+)["']/gi;
    let match;
    while ((match = re.exec(area)) !== null) {
      try {
        const url = new URL(this.decodeHtmlEntities(match[1]).trim(), pageUrl);
        if (!/(^|\.)animetoast\.[a-z]+$/i.test(url.hostname) || !/[?&]link=\d+/.test(url.search)) continue;
        url.protocol = "https:";
        const target = url.toString();
        if (target !== pageUrl) return target;
      } catch (_error) {
        // not a URL
      }
    }
    return "";
  }

  /** Hoster page URL -> its embed URL: voe.sx/<id> -> voe.sx/e/<id>, dood.../d/<id> -> .../e/<id>. */
  embedForm(link: string, server: string): string {
    if (server === "voe") return link.replace(/^(https?:\/\/[^/]+)\/(?!e\/)([a-z0-9]+)\/?(?=$|[?#])/i, "$1/e/$2");
    if (server === "doodstream") return link.replace(/^(https?:\/\/[^/]+)\/d\//i, "$1/e/");
    return link;
  }

  /** The <title> of a page ("" if none). */
  pageTitle(html: string): string {
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? this.decodeHtmlEntities(m[1]).replace(/\s+/g, " ").trim() : "";
  }

  /** A hoster's "this video is gone" message (page title or first heading), or "". */
  removedNotice(html: string): string {
    const heading = (html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i) || ["", ""])[1];
    for (const text of [this.pageTitle(html), this.decodeHtmlEntities(heading.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()]) {
      if (/\b(?:video|file)\b[^.]{0,40}\b(?:removed|deleted|not found|no longer available|unavailable|expired)\b|\bnot found\b/i.test(text)) return text;
    }
    return "";
  }

  /** Destination of a meta refresh or script redirect ("location = ..."), or "" if none. */
  pageRedirect(html: string, base: string): string {
    const meta = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*?url=['"]?([^"'>\s;]+)/i);
    const script = html.match(/location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']/i);
    const target = meta ? meta[1] : script ? script[1] || script[2] : "";
    if (!target) return "";
    try {
      const url = new URL(this.decodeHtmlEntities(target), base);
      return url.protocol === "https:" && url.toString() !== base ? url.toString() : "";
    } catch (_error) {
      return "";
    }
  }

  decodeHtmlEntities(value: any): string {
    return String(value)
      .replace(/&#x([0-9a-f]+);/gi, (_match, code) => String.fromCharCode(parseInt(code, 16)))
      .replace(/&#(\d+);/g, (_match, code) => String.fromCharCode(parseInt(code, 10)))
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }

  /** Title, nonce, AJAX URL and server dropdown of the newer player. */
  parseSeriesMetadata(pageHtml: string, seriesUrl: string): PlayerMeta {
    const loaderMatch = pageHtml.match(/(?:var|let|const)\s+iframe_loader\s*=\s*(\{[\s\S]*?\})\s*;/);
    if (!loaderMatch) {
      throw new Error("AniToast iframe_loader configuration not found");
    }

    let loaderConfig;
    try {
      loaderConfig = JSON.parse(loaderMatch[1]);
    } catch (_error) {
      throw new Error("AniToast iframe_loader configuration was invalid");
    }

    const divTags = pageHtml.match(/<div\b[^>]*>/gi) || [];
    const playerTag = divTags.find(tag => {
      const classMatch = tag.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      if (!classMatch) return false;
      const classValue = classMatch[1] ?? classMatch[2] ?? classMatch[3] ?? "";
      return /(?:^|\s)simple-iframe-player(?:\s|$)/.test(classValue);
    });
    const titleMatch = playerTag?.match(/\bdata-title\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawTitle = titleMatch ? (titleMatch.slice(1).find(value => value !== undefined) || "") : "";
    const title = this.decodeHtmlEntities(rawTitle).trim();
    const nonce = String(loaderConfig?.nonce || "").trim();

    // The server dropdown: <select class="server-select"><option value="1">Voe</option>...
    const servers = [];
    const select = pageHtml.match(/<select\b[^>]*class\s*=\s*["'][^"']*\bserver-select\b[^"']*["'][^>]*>([\s\S]*?)<\/select>/i);
    if (select) {
      const optionRegex = /<option\b[^>]*value\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/option>/gi;
      let option;
      while ((option = optionRegex.exec(select[1])) !== null) {
        servers.push({ id: option[1].trim(), name: this.decodeHtmlEntities(option[2].replace(/<[^>]+>/g, "")).trim() });
      }
    }

    console.log(`[AniToast] Player metadata: player div=${playerTag ? "found" : "missing"}, title=${title ? JSON.stringify(title) : "missing"}, nonce=${nonce ? "found" : "missing"}, servers=${servers.length ? servers.map(s => `${s.id}=${s.name}`).join(", ") : "not listed"}`);
    if (!title || !nonce) {
      throw new Error("AniToast page has neither server tabs nor the episode player");
    }

    const ajaxUrl = new URL(loaderConfig.ajax_url || `${this.base}/wp-admin/admin-ajax.php`, seriesUrl);
    if (ajaxUrl.origin !== new URL(this.base).origin) {
      throw new Error("AniToast AJAX endpoint was not on the expected site");
    }
    return { title, nonce, ajaxUrl: ajaxUrl.toString(), servers };
  }

  /** POST get_episode_data: the episode list (episode null) or one episode's embed URL. */
  async ajaxEpisodeData(metadata: PlayerMeta, referer: string, serverId: string, episode: number | null): Promise<any> {
    const fields: { [key: string]: string } = { action: "get_episode_data", title: metadata.title, server: String(serverId) };
    if (episode !== null) fields.episode = String(episode);
    fields.nonce = metadata.nonce;
    const body = Object.keys(fields).map(key => `${encodeURIComponent(key)}=${encodeURIComponent(fields[key])}`).join("&");

    const response = await fetch(metadata.ajaxUrl, {
      method: "POST",
      headers: {
        Accept: "application/json, */*;q=0.8",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Origin: new URL(this.base).origin,
        Referer: referer,
        "User-Agent": this.userAgent,
        "X-Requested-With": "XMLHttpRequest",
      },
      body,
      timeout: 35,
    });
    const text = await response.text();
    console.log(`[AniToast] AJAX response: HTTP ${response.status} ${response.statusText || ""}; body length=${text.length}`.trim());
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`AniToast episode API returned invalid JSON (HTTP ${response.status})`);
    }
  }

  seriesUrlForEpisode(episode: EpisodeDetails): string {
    const seriesUrl = episode?.url || "";
    if (seriesUrl) {
      const parsed = new URL(seriesUrl, this.base);
      if (parsed.origin !== new URL(this.base).origin) {
        throw new Error("Episode URL is not on AniToast");
      }
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}/`;
    }

    const match = String(episode?.id || "").match(/^(.*)-(\d+)$/);
    if (!match || !match[1]) {
      throw new Error("Could not determine AniToast series URL from episode");
    }
    return `${this.base}/${match[1].replace(/^\/+|\/+$/g, "")}/`;
  }

  // ===================================================================== VOE

  async resolveVoe(embedUrl: URL, seriesUrl: string, episodeNumber: number): Promise<Resolved> {
    const voeResponse = await this.getPage(embedUrl.toString(), seriesUrl);
    console.log(`[AniToast] Voe embed response: HTTP ${voeResponse.status} ${voeResponse.statusText || ""}`.trim());
    if (!voeResponse.ok) {
      throw new Error(`Voe request failed: ${voeResponse.status} ${voeResponse.statusText}`);
    }

    let readerHtml = await voeResponse.text();
    let readerUrl = voeResponse.url || embedUrl.toString();
    if (!/<script\b[^>]*type=["']application\/json["']/i.test(readerHtml)) {
      const redirectMatch = readerHtml.match(/(?:window\.)?location(?:\.href)?\s*=\s*(["'])(https?:\/\/[^"']+)\1/i);
      if (!redirectMatch) {
        throw new Error("Voe redirect page did not contain a destination URL");
      }

      const redirectUrl = new URL(redirectMatch[2], embedUrl.toString());
      console.log(`[AniToast] Following Voe JavaScript redirect to ${redirectUrl.origin}${redirectUrl.pathname}`);
      if (redirectUrl.protocol !== "https:") {
        throw new Error("Voe redirect used an unsupported URL scheme");
      }
      const readerResponse = await this.getPage(redirectUrl.toString(), embedUrl.toString());
      console.log(`[AniToast] Voe reader response: HTTP ${readerResponse.status} ${readerResponse.statusText || ""}`.trim());
      if (!readerResponse.ok) {
        throw new Error(`Voe reader request failed: ${readerResponse.status} ${readerResponse.statusText}`);
      }
      readerHtml = await readerResponse.text();
      readerUrl = readerResponse.url || redirectUrl.toString();
    }

    try {
      return { videoSources: this.extractVoeSources(readerHtml), referer: readerUrl };
    } catch (error) {
      console.error(`[AniToast] Voe payload extraction failed for episode ${episodeNumber}:`, error);
      throw error;
    }
  }

  padBase64(value: any): string {
    const standard = String(value).replace(/-/g, "+").replace(/_/g, "/");
    return standard + "===".slice((standard.length + 3) % 4);
  }

  unpackVoe(packed: any): string {
    let text = String(packed).replace(/[a-zA-Z]/g, (character) => {
      const base = character <= "Z" ? 65 : 97;
      return String.fromCharCode((character.charCodeAt(0) - base + 13) % 26 + base);
    });

    for (const marker of ["@$", "^^", "~@", "%?", "*~", "!!", "#&"]) {
      text = text.split(marker).join("");
    }

    const shifted = CryptoJS.enc.Latin1.stringify(CryptoJS.enc.Base64.parse(this.padBase64(text)));
    let reversed = "";
    for (let index = shifted.length - 1; index >= 0; index--) {
      reversed += String.fromCharCode(shifted.charCodeAt(index) - 3);
    }
    return CryptoJS.enc.Utf8.stringify(CryptoJS.enc.Base64.parse(this.padBase64(reversed)));
  }

  extractVoeSources(html: string): VideoSource[] {
    const packedMatch = html.match(/<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!packedMatch) {
      throw new Error("Voe application/json payload not found");
    }

    const packedValue = JSON.parse(packedMatch[1].trim());
    const packed = Array.isArray(packedValue) ? packedValue[0] : packedValue;
    if (typeof packed !== "string" || !packed) {
      throw new Error("Voe payload was empty or had an unexpected format");
    }

    const info = JSON.parse(this.unpackVoe(packed));
    if (typeof info?.source === "string" && info.source) {
      return [{ url: info.source, type: "m3u8", quality: "auto", subtitles: [] }];
    }
    if (typeof info?.direct_access_url === "string" && info.direct_access_url) {
      return [{ url: info.direct_access_url, type: "mp4", quality: "auto", subtitles: [] }];
    }
    return [];
  }

  // ================================================================ VidMoly

  async resolveVidmoly(embedUrl: URL, seriesUrl: string): Promise<Resolved> {
    const vidmolyResponse = await this.getPage(embedUrl.toString(), seriesUrl);
    console.log(`[AniToast] Vidmoly embed response: HTTP ${vidmolyResponse.status} ${vidmolyResponse.statusText || ""}`.trim());
    if (!vidmolyResponse.ok) {
      throw new Error(`Vidmoly request failed: ${vidmolyResponse.status} ${vidmolyResponse.statusText}`);
    }
    return {
      videoSources: this.extractVidmolySources(await vidmolyResponse.text()),
      referer: vidmolyResponse.url || embedUrl.toString(),
    };
  }

  extractVidmolySources(html: string): VideoSource[] {
    const sourcesBlock = String(html).match(/\bsources\s*:\s*\[([\s\S]*?)\]/i);
    if (!sourcesBlock) {
      throw new Error("Vidmoly JWPlayer sources array not found");
    }

    const filePattern = /\bfile\s*:\s*(["'])(.*?)\1/g;
    const videoSources: VideoSource[] = [];
    let match;
    while ((match = filePattern.exec(sourcesBlock[1])) !== null) {
      const url = this.decodeHtmlEntities(match[2].replace(/\\\//g, "/"));
      if (!/^https?:\/\//i.test(url)) continue;
      const path = url.split(/[?#]/, 1)[0];
      const type = /\.m3u8$/i.test(path) ? "m3u8" : /\.mp4$/i.test(path) ? "mp4" : "unknown";
      videoSources.push({ url, type, quality: "auto", subtitles: [] });
    }
    if (!videoSources.length) {
      throw new Error("Vidmoly JWPlayer sources did not contain a playable file URL");
    }
    return videoSources;
  }

  // ============================================================= DoodStream

  /**
   * DoodStream: the embed page names a "/pass_md5/..." URL that returns the
   * file's base URL; the playable URL is that base + 10 random characters +
   * "?token=<last part of the pass_md5 path>&expiry=<now>".
   */
  async resolveDoodStream(embedUrl: URL, seriesUrl: string): Promise<Resolved> {
    const pageUrl = embedUrl.toString();
    const response = await this.getPage(pageUrl, seriesUrl);
    console.log(`[AniToast] DoodStream embed response: HTTP ${response.status} ${response.statusText || ""}`.trim());
    if (!response.ok) {
      throw new Error(`DoodStream request failed: ${response.status} ${response.statusText}`);
    }
    let html = await response.text();
    let finalUrl = response.url || pageUrl;

    // Some DoodStream mirrors answer with a small page that forwards to another
    // DoodStream domain (meta refresh or script); follow that once.
    if (!/\/pass_md5\//.test(html)) {
      const next = this.pageRedirect(html, finalUrl);
      if (next) {
        console.log(`[AniToast] DoodStream: following redirect to ${new URL(next).origin}`);
        const forwarded = await this.getPage(next, finalUrl);
        if (forwarded.ok) {
          html = await forwarded.text();
          finalUrl = forwarded.url || next;
        }
      }
    }
    const origin = new URL(finalUrl).origin;

    const pass = html.match(/\/pass_md5\/[^'"\s<>]+/);
    if (!pass) {
      const gone = this.removedNotice(html);
      if (gone) {
        console.error(`[AniToast] DoodStream: the video is not available there ("${gone}")`);
      } else {
        const sample = html.replace(/<(style|svg)[\s\S]*?<\/\1>/gi, " ").replace(/\s+/g, " ").slice(0, 400);
        console.error(`[AniToast] DoodStream: no pass_md5 link in the embed page (length ${html.length}, title "${this.pageTitle(html)}"): ${sample}`);
      }
      return { videoSources: [], referer: `${origin}/` };
    }

    const passResponse = await fetch(origin + pass[0], {
      headers: { Referer: finalUrl, "User-Agent": this.userAgent },
      timeout: 35,
    });
    const base = String(await passResponse.text()).trim();
    if (!/^https?:\/\//i.test(base)) {
      console.error(`[AniToast] DoodStream: pass_md5 returned no URL (HTTP ${passResponse.status}): ${base.slice(0, 80)}`);
      return { videoSources: [], referer: `${origin}/` };
    }

    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let random = "";
    for (let i = 0; i < 10; i++) random += chars.charAt(Math.floor(Math.random() * chars.length));
    const token = pass[0].split("/").pop() || "";
    const url = `${base}${random}?token=${token}&expiry=${Date.now()}`;
    console.log(`[AniToast] DoodStream file: ${url.split("?")[0].replace(/^(https?:\/\/[^/]+).*/, "$1")}/...`);
    return {
      videoSources: [{ url, type: "mp4", quality: "auto", subtitles: [] }],
      // DoodStream only serves the file with its own site as referer.
      referer: `${origin}/`,
    };
  }

  // ============================================================== Mp4Upload

  async resolveMp4Upload(embedUrl: URL, seriesUrl: string): Promise<Resolved> {
    const response = await this.getPage(embedUrl.toString(), seriesUrl);
    console.log(`[AniToast] Mp4Upload embed response: HTTP ${response.status} ${response.statusText || ""}`.trim());
    if (!response.ok) {
      throw new Error(`Mp4Upload request failed: ${response.status} ${response.statusText}`);
    }
    const html = await response.text();

    // The player setup is often packed (eval(function(p,a,c,k,e,d)...)): unpack it.
    const unpacked = this.unpackPacked(html);
    const url = this.findMp4File(html + "\n" + unpacked);
    if (!url) {
      const gone = this.removedNotice(html);
      if (gone) {
        console.error(`[AniToast] Mp4Upload: the video is not available there ("${gone}")`);
      } else {
        const at = Math.max(0, html.search(/player\.src|\bsources\b|eval\(function\(p,a,c,k/));
        console.error(
          `[AniToast] Mp4Upload: no video file found (page length ${html.length}, packed scripts ${unpacked ? "yes" : "no"}): ` +
            html.slice(at, at + 400).replace(/\s+/g, " ")
        );
      }
      return { videoSources: [], referer: "https://www.mp4upload.com/" };
    }

    console.log(`[AniToast] Mp4Upload file: ${url.split("?")[0]}`);
    return {
      videoSources: [{ url, type: "mp4", quality: "auto", subtitles: [] }],
      // Mp4Upload only serves the file with its own site as referer.
      referer: "https://www.mp4upload.com/",
    };
  }

  /**
   * The video file in a player page: a full URL whose path ends in ".mp4"
   * (followed by a quote, "?" or the end, so "www.mp4upload.com" itself never
   * counts). Mp4Upload's file servers look like a4.mp4upload.com:183/d/.../video.mp4.
   */
  findMp4File(text: string): string {
    const found: string[] = [];
    const re = /https?:(?:\\?\/){2}[^"'\s<>()]+?\.mp4(?=[?#"'\s<>\\,);]|$)(?:\?[^"'\s<>\\)]*)?/gi;
    let match;
    while ((match = re.exec(text)) !== null) {
      const url = this.decodeHtmlEntities(match[0].replace(/\\\//g, "/"));
      if (found.indexOf(url) === -1) found.push(url);
    }
    const score = (url: string) =>
      (/\/d\//.test(url) ? 2 : 0) + (/^https?:\/\/[^/]+:\d+\//.test(url) ? 1 : 0) + (/\/video\.mp4(?:$|\?)/.test(url) ? 1 : 0) -
      (/^https?:\/\/(?:www\.)?mp4upload\.com\/(?!d\/)/i.test(url) ? 5 : 0);
    let best = "";
    for (const url of found) if (!best || score(url) > score(best)) best = url;
    return best;
  }

  /** Unpacks Dean Edwards' packer: eval(function(p,a,c,k,e,d){...}('code',radix,count,'words'.split('|'))). */
  unpackPacked(html: string): string {
    const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const re = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\(\s*'([\s\S]*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\.split\('\|'\)/g;
    let out = "";
    let match;
    while ((match = re.exec(html)) !== null) {
      const code = match[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
      const radix = parseInt(match[2], 10);
      const words = match[4].split("|");
      if (!radix || radix > 62) continue;
      const decode = (word: string) => {
        let n = 0;
        for (const ch of word) {
          const digit = alphabet.indexOf(ch);
          if (digit < 0 || digit >= radix) return -1;
          n = n * radix + digit;
        }
        return n;
      };
      out += code.replace(/\b\w+\b/g, (word: string) => {
        const index = decode(word);
        return index >= 0 && index < words.length && words[index] ? words[index] : word;
      }) + "\n";
    }
    return out;
  }

  // =================================================================== Byse

  async extractByseSources(embedUrl: string): Promise<VideoSource[]> {
    const match = String(embedUrl).match(/^(https?:\/\/[^/]+)\/[a-z]\/([A-Za-z0-9]+)/i);
    if (!match) {
      throw new Error("AniToast Byse URL did not match the expected /<letter>/<id> format");
    }

    const apiUrl = `${match[1]}/api/videos/${match[2]}`;
    console.log(`[AniToast] Requesting Byse playback API: ${apiUrl}`);
    const response = await fetch(apiUrl, {
      headers: { "User-Agent": this.userAgent },
      timeout: 35,
    });
    console.log(`[AniToast] Byse API response: HTTP ${response.status} ${response.statusText || ""}`.trim());
    if (!response.ok) {
      throw new Error(`Byse API request failed: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    const playback = data?.playback;
    if (!playback || !Array.isArray(playback.key_parts) || !playback.iv || !playback.payload) {
      throw new Error("Byse playback API returned an incomplete payload");
    }

    const keyHex = this.byseKeyParts(playback).map(part => this.base64ToHex(part)).join("");
    const plain = this.decryptAesGcm(keyHex, this.base64ToHex(playback.iv), this.base64ToHex(playback.payload));
    if (!plain) {
      throw new Error("Byse playback payload could not be decrypted");
    }

    const decoded = JSON.parse(plain);
    const sources = Array.isArray(decoded.sources) ? decoded.sources : [];
    const videoSources: VideoSource[] = [];
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index];
      if (!source || typeof source.url !== "string") continue;
      const quality = source.label || (source.height ? `${source.height}p` : `auto ${index + 1}`);
      const type = String(source.mime_type || "").includes("mpegurl") || /\.m3u8(?:$|[?#])/i.test(source.url) ? "m3u8" : "mp4";
      for (const edge of this.byseEdgeUrls(source.url)) {
        videoSources.push({ url: edge.url, type, quality: edge.label ? `${quality} (${edge.label})` : quality, subtitles: [] });
      }
    }
    console.log(`[AniToast] Byse decrypted ${videoSources.length} source(s)`);
    return videoSources;
  }

  base64ToHex(value: string): string {
    return CryptoJS.enc.Hex.stringify(CryptoJS.enc.Base64.parse(this.padBase64(value)));
  }

  decryptAesGcm(keyHex: string, ivHex: string, dataHex: string): string {
    if (ivHex.length !== 24 || dataHex.length <= 32) return "";
    const key = CryptoJS.enc.Hex.parse(keyHex);
    const body = dataHex.slice(0, -32);
    let plain = "";
    for (let block = 0; block * 32 < body.length; block++) {
      const counter = ivHex + (`0000000${(block + 2).toString(16)}`).slice(-8);
      const iv = CryptoJS.enc.Hex.parse(this.xorHex(counter, "10101010101010101010101010101010"));
      const keystream = CryptoJS.AES.encrypt("", key, { iv }).toString(CryptoJS.enc.Hex);
      plain += this.xorHex(body.slice(block * 32, block * 32 + 32), keystream);
    }
    return CryptoJS.enc.Utf8.stringify(CryptoJS.enc.Hex.parse(plain));
  }

  xorHex(a: string, b: string): string {
    let output = "";
    for (let index = 0; index < a.length; index += 2) {
      const byte = parseInt(a.slice(index, index + 2), 16) ^ parseInt(b.slice(index, index + 2), 16);
      output += (byte < 16 ? "0" : "") + byte.toString(16);
    }
    return output;
  }

  byseKeyParts(playback: any): string[] {
    const parts = playback.key_parts;
    const version = String(playback.version || "").trim();
    const first = /^\d+$/.test(version) ? parseInt(version, 10) : 0;
    const second = 31 - first;
    if (first < 1 || first > 20 || first > parts.length || second > parts.length) return parts;
    return [parts[first - 1], parts[second - 1]];
  }

  byseEdgeUrls(url: string): { url: string; label?: string }[] {
    const fallback = "https://edge1-frankfurt-sprintcdn.owphbf24.com";
    const match = String(url).match(/^https?:\/\/[^/]+/);
    if (!match) return [{ url }];
    const path = String(url).slice(match[0].length);
    return [
      { url },
      ...(match[0] === fallback ? [] : [{ url: fallback + path, label: "Frankfurt" }]),
    ];
  }
}
