/// <reference path="./online-streaming-provider.d.ts" />
/// <reference path="./core.d.ts" />

/*
 * AnimeToast (animetoast.cc) online streaming provider for Seanime.
 *
 * Search: AnimeToast's own search page (/?s=...). Every show exists as a
 * "... Ger Sub" and a "... Ger Dub" page; the result id is the page's slug.
 *
 * A show page comes in one of two layouts:
 *   - Server tabs ("Voe", "FMoon", "VidM", "DoodStream", "Mp4Upload"): each
 *     tab lists episode links ("?link=N" labelled "Ep. 1"), and the link's page
 *     shows the hoster's embed. Some links hold a group of episodes ("Ep.1-12",
 *     "S2:E21-41"), and some embeds sit on an in-between AnimeToast page
 *     (".../16971-2/?link=0") that has tabs of its own.
 *   - The newer player (<div class="simple-iframe-player" data-title="...">):
 *     the episode list and each embed link come from admin-ajax.php
 *     (action "get_episode_data"), asked per server id. Most players number
 *     their servers "1".."4" without names, so the hoster behind an id is told
 *     by the link it returns.
 *
 * Servers: voe, byse (Filemoon's player), vidmoly, doodstream, mp4upload.
 */

/** An episode link of a server tab: episodes from..to (from === to for one episode). */
type EpisodeLink = { from: number; to: number; href: string };

/** A server tab of the tab layout. */
type ServerTab = { name: string; links: EpisodeLink[] };

/** What the newer player's AJAX calls need. */
type Player = { title: string; nonce: string; endpoint: string; servers: { id: string; label: string }[] };

/** Playable sources and the referer the hoster wants for them. */
type Stream = { videoSources: VideoSource[]; referer: string };

/** How a server shows up: its tab/dropdown label, its embed links, its host names and the newer player's usual id. */
type ServerSpec = { label: RegExp; embed: RegExp; host: RegExp; playerId: string };

class Provider {
  // Printed in the log, so a log shows which version Seanime actually ran.
  version: string = "1.3.0";

  base: string = "https://www.animetoast.cc";
  userAgent: string =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  servers: { [name: string]: ServerSpec } = {
    voe: { label: /\bvoe\b/i, embed: /voe|\/e\/[a-z0-9]+/i, host: /voe/i, playerId: "1" },
    byse: { label: /byse|fmoon|filemoon/i, embed: /byse|filemoon|\/[a-z]\/[a-z0-9]+/i, host: /byse|filemoon/i, playerId: "2" },
    vidmoly: { label: /vidm/i, embed: /vidmoly/i, host: /vidmoly/i, playerId: "3" },
    doodstream: { label: /dood/i, embed: /dood|d0o0d|d000d|ds2play|playmogo/i, host: /dood|d0o0d|d000d|ds2play|playmogo/i, playerId: "" },
    mp4upload: { label: /mp4/i, embed: /mp4upload/i, host: /mp4upload/i, playerId: "4" },
  };

  // Newer player: links already returned, by "page|server id|episode", so
  // trying every server of an episode asks AnimeToast only once per id.
  playerLinks: { [key: string]: URL } = {};

  getSettings(): Settings {
    return { episodeServers: Object.keys(this.servers), supportsDub: true };
  }

  log(message: string): void {
    console.log("[AniToast] " + message);
  }

  warn(message: string): void {
    console.error("[AniToast] " + message);
  }

  // ================================================================== search

  /** AnimeToast's search page: one <h3><a href="/slug/">Name Ger Dub</a></h3> per result. */
  async search(options: SearchOptions): Promise<SearchResult[]> {
    const html = await this.fetchPage(this.base + "/?s=" + encodeURIComponent(options.query), this.base + "/");
    const found: SearchResult[] = [];
    for (const m of this.matches(/<h3\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/gi, html)) {
      const page = this.siteUrl(this.attribute(m[1], "href"));
      const slug = page ? this.slug(page.pathname) : "";
      if (!slug || slug.indexOf("/") !== -1 || found.some(r => r.id === slug)) continue;

      const name = this.plainText(m[2]);
      const dub = /\bdub\b/i.test(name) || /-dub(?:-|$)/i.test(slug);
      const title = name.replace(/\s*\bGer\s*(?:Sub|Dub)\b.*$/i, "").trim() || name;
      found.push({ id: slug, title, url: this.showUrl(slug), subOrDub: dub ? "dub" : "sub" });
    }
    this.log(`search "${options.query}": ${found.length} result(s)`);

    // Automatic match: keep only shows whose name fits one of the media's
    // titles, so a missing show doesn't turn into a similar-sounding one
    // ("Shin Chan" must not become "Jashin-chan Dropkick").
    const media: any = (options as any).media;
    let kept = found;
    if (media && media.id) {
      const titles = [options.query, media.romajiTitle, media.englishTitle].concat(media.synonyms || []).filter(Boolean);
      kept = found.filter(r => titles.some((t: string) => this.nameFits(r.title, t)));
      if (kept.length < found.length) this.log(`search: ${found.length - kept.length} result(s) left out, their names don't fit`);
    }
    // Sub and dub pages of a show carry the same title, and Seanime keeps the
    // first of equally good titles: put the wanted version first, and for an
    // automatic match leave out the other version when the wanted one is there.
    const want = options.dub ? "dub" : "sub";
    if (media && media.id) {
      kept = kept.filter(r => r.subOrDub === want || !kept.some(o => o.subOrDub === want && o.title.toLowerCase() === r.title.toLowerCase()));
    }
    return kept.filter(r => r.subOrDub === want).concat(kept.filter(r => r.subOrDub !== want));
  }

  /** Whether a show name fits a title: most words shared, or all of its words in it. */
  nameFits(name: string, title: string): boolean {
    const own = this.words(name);
    const other = this.words(title);
    if (own.length === 0 || other.length === 0) return false;
    const shared = own.filter(w => other.indexOf(w) !== -1).length;
    return (2 * shared) / (own.length + other.length) >= 0.5 || shared === own.length;
  }

  /** Meaningful lower-case words of a title, filler words left out. */
  words(text: string): string[] {
    const stop = ["the", "a", "an", "of", "and", "to", "in", "on", "no", "wo", "ni", "wa", "ga", "ger", "sub", "dub", "tv", "season", "staffel"];
    let s = String(text || "").toLowerCase();
    try {
      s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    } catch (e) {
      // no String.normalize
    }
    const out: string[] = [];
    for (const w of s.replace(/['’`]/g, "").split(/[^a-z0-9]+/)) if (w && stop.indexOf(w) === -1 && out.indexOf(w) === -1) out.push(w);
    return out;
  }

  // ================================================================ episodes

  async findEpisodes(id: string): Promise<EpisodeDetails[]> {
    const showUrl = this.showUrl(id);
    this.log(`v${this.version}: episode list for ${showUrl}`);
    try {
      const html = await this.fetchPage(showUrl, this.base + "/");
      const tabs = this.parseTabs(html);
      if (tabs.length > 0) {
        this.log("server tabs: " + tabs.map(t => `${t.name} (${t.links.length})`).join(", "));
        const numbers: number[] = [];
        for (const tab of tabs) {
          for (const link of tab.links) {
            for (let n = link.from; n <= link.to; n++) if (numbers.indexOf(n) === -1) numbers.push(n);
          }
        }
        if (numbers.length === 0) throw new Error("the server tabs list no episodes");
        return numbers.sort((a, b) => a - b).map(n => ({ id: `${id}-${n}`, number: n, title: `Episode ${n}`, url: showUrl }));
      }

      // The newer player: AnimeToast's AJAX endpoint lists the episodes.
      const player = this.readPlayer(html, showUrl);
      const answer = await this.askPlayer(player, showUrl, player.servers.length > 0 ? player.servers[0].id : "1", 0);
      const list: any[] = answer && answer.success === true && answer.data && Array.isArray(answer.data.episodes) ? answer.data.episodes : [];
      const episodes: EpisodeDetails[] = [];
      for (const item of list) {
        const n = Number(item && item.number);
        if (!(n >= 1) || n % 1 !== 0 || episodes.some(e => e.number === n)) continue;
        const named = item && typeof item.title === "string" ? this.unescapeHtml(item.title).trim() : "";
        episodes.push({ id: `${id}-${n}`, number: n, title: named || `Episode ${n}`, url: showUrl });
      }
      if (episodes.length === 0) throw new Error(`the player lists no episodes (${this.playerMessage(answer)})`);
      this.log(`player: ${episodes.length} episodes`);
      return episodes;
    } catch (error: any) {
      const reason = error && error.message ? error.message : String(error);
      this.warn(`episode list failed for ${id}: ${reason}`);
      throw new Error("AniToast could not list the episodes: " + reason);
    }
  }

  // ================================================================= servers

  async findEpisodeServer(episode: EpisodeDetails, server: string): Promise<EpisodeServer> {
    const name = (server ? String(server) : "voe").toLowerCase().trim();
    this.log(`v${this.version}: episode ${episode && episode.number} on "${name}"`);
    const spec = this.servers[name];
    if (!spec) throw new Error(`"${server}" is not supported by AniToast`);

    const number = Number(episode && episode.number);
    if (!(number >= 1) || number % 1 !== 0) throw new Error("Invalid episode number");

    const showUrl = this.episodeShowUrl(episode);
    const html = await this.fetchPage(showUrl, this.base + "/");
    const tabs = this.parseTabs(html);
    const embed = tabs.length > 0
      ? await this.embedFromTabs(tabs, name, number, showUrl)
      : await this.embedFromPlayer(html, name, number, showUrl);
    this.log(`${name} embed: ${embed.origin}${embed.pathname}`);
    if (embed.protocol !== "https:") throw new Error(`AniToast gave an insecure ${name} link`);

    // AniToast sometimes files a link under the wrong tab (a VOE link in the
    // FMoon tab): resolve it by the hoster it actually points to.
    const actual = Object.keys(this.servers).find(k => this.servers[k].host.test(embed.hostname)) || name;
    if (actual !== name) this.log(`${name} tab holds a ${actual} link, resolving it as ${actual}`);

    let stream: Stream;
    if (actual === "voe") stream = await this.resolveVoe(embed, showUrl);
    else if (actual === "byse") stream = await this.resolveByse(embed);
    else if (actual === "vidmoly") stream = await this.resolveVidmoly(embed, showUrl);
    else if (actual === "doodstream") stream = await this.resolveDoodStream(embed, showUrl);
    else stream = await this.resolveMp4Upload(embed, showUrl);

    const kinds = stream.videoSources.map(s => s.type).join(", ");
    this.log(`${name}: ${stream.videoSources.length} source(s)${kinds ? " " + kinds : ""}`);
    if (stream.videoSources.length === 0) throw new Error(`No playable ${name} video for episode ${number}`);
    const headers = { Referer: stream.referer, "User-Agent": this.userAgent };
    // HLS links sometimes hand back an error page instead of a playlist (VOE's CDN especially);
    // check before offering the server, so Seanime picks another one instead of the player failing.
    const first = stream.videoSources[0];
    if (first.type === "m3u8" && !(await this.hlsWorks(first.url, headers))) {
      this.log(`${name}: stream doesn't answer right now, leaving ${name} out for episode ${number}`);
      throw new Error(`The ${name} stream isn't available right now. Try another server.`);
    }
    return { server: name, headers, videoSources: stream.videoSources };
  }

  /** Resolve a playlist entry against the playlist's address (absolute, root-relative or relative). */
  joinUrl(base: string, ref: string): string {
    if (/^https?:\/\//i.test(ref)) return ref;
    const origin = (base.match(/^(https?:\/\/[^\/?#]+)/i) || ["", ""])[1];
    if (ref.charAt(0) === "/") return ref.charAt(1) === "/" ? base.split(":")[0] + ":" + ref : origin + ref;
    const path = base.replace(/[?#].*$/, "");
    return path.slice(0, path.lastIndexOf("/") + 1) + ref;
  }

  /** The HLS playlist and its first variant both answer as real playlists. */
  async hlsWorks(url: string, headers: { [k: string]: string }): Promise<boolean> {
    try {
      const master = await fetch(url, { headers, timeout: 12 } as any);
      const text = await master.text();
      if (!master.ok || text.indexOf("#EXTM3U") === -1) return false;
      const line = text.split("\n").map((l: string) => l.trim()).find((l: string) => l && l.charAt(0) !== "#");
      if (!line || !/\.m3u8/i.test(line)) return true;
      // Seanime's URL helper drops the folder for some CDN paths (e.g. VOE's "_,h,n,l,.urlset/"), so resolve by hand.
      // Only a clearly broken variant (a 4xx/5xx or a non-playlist answer) counts as "not working"; a failed request doesn't.
      let variant: any;
      try { variant = await fetch(this.joinUrl(url, line), { headers, timeout: 12 } as any) } catch (e) { return true }
      if (!variant.ok) return variant.status < 400;
      return (await variant.text()).indexOf("#EXTM3U") !== -1;
    } catch (e) {
      return false;
    }
  }

  /** Tab layout: the episode's link in the server's tab, then the embed on that link's page. */
  async embedFromTabs(tabs: ServerTab[], name: string, number: number, showUrl: string): Promise<URL> {
    const tab = tabs.find(t => this.servers[name].label.test(t.name));
    if (!tab) throw new Error(`${name} is not offered for this anime (servers: ${tabs.map(t => t.name).join(", ")})`);
    const link =
      tab.links.find(l => l.from === number && l.to === number) ||
      tab.links.find(l => l.from <= number && number <= l.to);
    if (!link) throw new Error(`Episode ${number} is not available on ${tab.name}`);

    let pageUrl = new URL(link.href, showUrl).toString();
    this.log(`tab "${tab.name}", episode ${number}: ${pageUrl}`);
    let html = await this.fetchPage(pageUrl, showUrl);
    let group = link.to > link.from;

    // The player area may only link to an in-between AnimeToast page.
    for (let hop = 0; hop < 2; hop++) {
      const next = this.innerPlayerPage(html, pageUrl);
      if (!next) break;
      this.log(`player is on another AnimeToast page: ${next}`);
      html = await this.fetchPage(next, pageUrl);
      pageUrl = next;
      if (group) {
        // A grouped link's page lists the group's episodes in its own tabs.
        const picked = await this.episodeInGroup(html, pageUrl, link.from, number, name);
        html = picked.html;
        pageUrl = picked.url;
        group = false;
        break;
      }
    }
    if (group && number !== link.from && link.to - link.from > 1) {
      throw new Error(`Episode ${number} is only in a combined file on ${tab.name}`);
    }

    const embed = this.findEmbed(html, name);
    if (embed) return new URL(embed, pageUrl);
    if (html.indexOf("simple-iframe-player") !== -1) return this.embedFromPlayer(html, name, number, pageUrl);

    this.warn(`no embed on ${pageUrl}; player area: ${this.playerArea(html).slice(0, 400).replace(/\s+/g, " ") || "missing"}`);
    throw new Error(`No ${name} embed found for episode ${number}`);
  }

  /**
   * Newer player: the embed link from AnimeToast's AJAX endpoint. A named
   * dropdown says which id to ask; with an unnamed one ("1".."4"), the ids are
   * asked in turn (the usual one first) until a link leads to the wanted hoster.
   */
  async embedFromPlayer(html: string, name: string, number: number, pageUrl: string): Promise<URL> {
    const player = this.readPlayer(html, pageUrl);
    const spec = this.servers[name];
    const missing = () =>
      new Error(`${name} is not offered for this anime (servers: ${player.servers.map(s => s.label).join(", ") || "unknown"})`);

    const named = player.servers.filter(s => !/^\d+$/.test(s.label));
    const listed = named.find(s => spec.label.test(s.label));
    let ids: string[];
    if (listed) {
      ids = [listed.id];
    } else if (named.length > 0) {
      throw missing();
    } else {
      const all = player.servers.length > 0 ? player.servers.map(s => s.id) : ["1", "2", "3", "4"];
      ids = spec.playerId && all.indexOf(spec.playerId) !== -1 ? [spec.playerId].concat(all.filter(id => id !== spec.playerId)) : all;
    }

    for (const id of ids) {
      const url = await this.playerLink(player, pageUrl, id, number);
      if (!url) continue;
      if (listed || spec.host.test(url.hostname)) {
        this.log(`server ${id} is ${name} (${url.hostname})`);
        return url;
      }
      this.log(`server ${id} is ${url.hostname}, not ${name}`);
    }
    if (listed) throw new Error(`AniToast has no ${name} link for episode ${number}`);
    throw missing();
  }

  /** One server id's embed link for an episode (null if AnimeToast gives none). */
  async playerLink(player: Player, pageUrl: string, id: string, number: number): Promise<URL | null> {
    const key = [pageUrl, id, number].join("|");
    if (this.playerLinks[key]) return this.playerLinks[key];
    if (Object.keys(this.playerLinks).length > 200) this.playerLinks = {};

    const answer = await this.askPlayer(player, pageUrl, id, number);
    const link = answer && answer.success === true && answer.data ? String(answer.data.url || "") : "";
    if (!link) {
      this.log(`server ${id} has no link for episode ${number} (${this.playerMessage(answer)})`);
      return null;
    }
    this.playerLinks[key] = new URL(link, this.base);
    return this.playerLinks[key];
  }

  // ============================================================== tab layout

  /** The server tabs in page order, with the episodes of each link. */
  parseTabs(html: string): ServerTab[] {
    // Tab headers: <a data-toggle="tab" href="...#multi_link_tab3">Voe</a>
    const names: { [index: string]: string } = {};
    for (const m of this.matches(/<a\b([^>]*)>([^<]*)<\/a>/gi, html)) {
      const href = this.attribute(m[1], "href");
      const cut = href.indexOf("#multi_link_tab");
      if (cut !== -1 && this.attribute(m[1], "data-toggle") === "tab") names[href.slice(cut + 15)] = this.unescapeHtml(m[2]).trim();
    }

    // Tab panes: <div id="multi_link_tab3" ...> episode links </div>
    const raw: { name: string; links: (EpisodeLink & { special: boolean })[] }[] = [];
    const marker = 'id="multi_link_tab';
    for (let at = html.indexOf(marker); at !== -1; at = html.indexOf(marker, at + marker.length)) {
      const index = html.slice(at + marker.length, html.indexOf('"', at + marker.length));
      const open = html.indexOf(">", at);
      const close = html.indexOf("</div>", open);
      if (!/^\d+$/.test(index) || open === -1 || close === -1) continue;

      const links: (EpisodeLink & { special: boolean })[] = [];
      for (const a of this.matches(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, html.slice(open + 1, close))) {
        const href = this.attribute(a[1], "href");
        if (!/\?link=\d+/.test(href)) continue;
        const label = this.parseEpisodeLabel(this.plainText(a[2]));
        if (label) links.push({ from: label.from, to: label.to, special: label.special, href });
      }
      raw.push({ name: names[index] || "Tab " + index, links });
    }

    // Specials ("OVA", "Movie 1") count only on pages without numbered
    // episodes, e.g. a movie whose single link is labelled "Movie 1".
    const numbered = raw.some(t => t.links.some(l => !l.special));
    const tabs: ServerTab[] = [];
    for (const t of raw) {
      const links = t.links.filter(l => !numbered || !l.special).map(l => ({ from: l.from, to: l.to, href: l.href }));
      if (links.length > 0) tabs.push({ name: t.name, links });
    }
    return tabs;
  }

  /**
   * The episodes a link's label stands for:
   *   "Ep. 5" -> 5, "Ep.5/OVA" -> 5, "Ep.5/Ep.6" -> 5-6,
   *   "Ep.1-12", "Ep.1-25+OVA", "S2:E21-41", "S8:152-167" -> a group,
   *   "OVA", "OVA 2", "OVA Ep.1", "Movie 1", "Film 2", "Sp.3" -> a special,
   *   "Ep.12.5" (a recap) -> null.
   */
  parseEpisodeLabel(label: string): { from: number; to: number; special: boolean } | null {
    const text = label.replace(/\s+/g, " ").trim();
    if (/^(?:OVA|OAD|Sp\b|Sp\.|Special|Movie|Film)/i.test(text) && !/\/\s*Ep\.?\s*\d/i.test(text)) {
      const last = text.match(/(\d+)\s*$/);
      const n = last ? parseInt(last[1], 10) : 1;
      return { from: n, to: n, special: true };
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
   * A grouped link ("Ep.1-12") opened an in-between page whose tabs list the
   * group's episodes. Those are numbered like the show (One Piece: "Ep. 62")
   * or from 1 (Bleach "S2:E21-41": "Ep. 1" is episode 21); the entry the
   * group link opened shows which. Returns the wanted episode's page.
   */
  async episodeInGroup(html: string, pageUrl: string, groupFrom: number, number: number, name: string): Promise<{ html: string; url: string }> {
    const linkNumber = (href: string) => {
      const m = href.match(/[?&]link=(\d+)/);
      return m ? Number(m[1]) : -1;
    };
    const opened = linkNumber(pageUrl);
    const tabs = this.parseTabs(html);
    let openedLabel = -1;
    let openedTab: ServerTab | undefined;
    for (const tab of tabs) {
      for (const link of tab.links) {
        if (link.from === link.to && linkNumber(link.href) === opened) {
          openedLabel = link.from;
          openedTab = tab;
        }
      }
    }
    if (!openedTab) {
      if (number === groupFrom) return { html, url: pageUrl };
      throw new Error(`Could not read the episode list for episode ${number} on ${pageUrl}`);
    }

    const label = number - groupFrom + openedLabel;
    const tab = tabs.find(t => this.servers[name].label.test(t.name)) || openedTab;
    const link = tab.links.find(l => l.from === label && l.to === label);
    if (!link) throw new Error(`Episode ${number} is not available on ${tab.name}`);
    const url = new URL(link.href, pageUrl).toString();
    this.log(`episode ${number} is "${tab.name}" Ep. ${label} there: ${url}`);
    if (linkNumber(url) === opened) return { html, url: pageUrl };
    return { html: await this.fetchPage(url, pageUrl), url };
  }

  /**
   * The hoster embed on an episode page ("" if none): an iframe in the player
   * area, or a hoster link with a preview image (<a href="https://voe.sx/x"><img></a>).
   */
  findEmbed(html: string, name: string): string {
    const candidates: string[] = [];
    const collect = (text: string, tag: RegExp, attributes: string[]) => {
      for (const m of this.matches(tag, text)) {
        let src = "";
        for (const attribute of attributes) src = src || this.attribute(m[1], attribute).trim();
        if (src.indexOf("//") === 0) src = "https:" + src;
        if (!/^https?:\/\//i.test(src) || /animetoast\./i.test(src) || /\.(?:png|jpe?g|gif|webp)(?:$|\?)/i.test(src)) continue;
        if (candidates.indexOf(src) === -1) candidates.push(src);
      }
    };

    const area = this.playerArea(html);
    if (area) {
      collect(area, /<iframe\b([^>]*)>/gi, ["data-src", "src"]);
      collect(area, /<a\b([^>]*)>/gi, ["href"]);
    }
    if (candidates.length === 0 && !this.innerPlayerPage(html, this.base)) collect(html, /<iframe\b([^>]*)>/gi, ["data-src", "src"]);

    const pick = candidates.find(src => this.servers[name].embed.test(src)) || candidates[0] || "";
    return pick ? this.embedForm(pick, name) : "";
  }

  /** The inside of the page's #player-embed element ("" if there is none). */
  playerArea(html: string): string {
    const at = html.indexOf('id="player-embed"');
    if (at < 0) return "";
    const open = html.indexOf(">", at);
    const close = html.indexOf("</div>", open);
    return open === -1 ? "" : close === -1 ? html.slice(open + 1, open + 3000) : html.slice(open + 1, close);
  }

  /** An AnimeToast page the player area links to instead of a hoster (".../16971-2/?link=0"), or "". */
  innerPlayerPage(html: string, pageUrl: string): string {
    for (const m of this.matches(/<(?:a|iframe)\b([^>]*)>/gi, this.playerArea(html))) {
      const target = this.attribute(m[1], "href") || this.attribute(m[1], "data-src") || this.attribute(m[1], "src");
      const url = this.siteUrl(target, pageUrl);
      if (!url || !/[?&]link=\d+/.test(url.search)) continue;
      url.protocol = "https:";
      if (url.toString() !== pageUrl) return url.toString();
    }
    return "";
  }

  /** A hoster's page link as its embed link: voe.sx/<id> -> voe.sx/e/<id>, dood.../d/<id> -> .../e/<id>. */
  embedForm(link: string, name: string): string {
    let url: URL;
    try {
      url = new URL(link);
    } catch (_error) {
      return link;
    }
    if (name === "voe" && /^\/[a-z0-9]+\/?$/i.test(url.pathname) && url.pathname.indexOf("/e/") !== 0) {
      url.pathname = "/e/" + url.pathname.split("/")[1];
    } else if (name === "doodstream" && url.pathname.indexOf("/d/") === 0) {
      url.pathname = "/e/" + url.pathname.slice(3);
    } else {
      return link;
    }
    return url.toString();
  }

  // =========================================================== newer player

  /** The newer player's title, AJAX endpoint, nonce and server dropdown. */
  readPlayer(html: string, pageUrl: string): Player {
    // var iframe_loader = {"ajax_url": "...", "nonce": "..."};
    let loader: any = {};
    const assigned = html.search(/iframe_loader\s*=\s*\{/);
    if (assigned !== -1) {
      const start = html.indexOf("{", assigned);
      try {
        loader = JSON.parse(html.slice(start, html.indexOf("}", start) + 1)) || {};
      } catch (_error) {
        loader = {};
      }
    }
    const tag = (html.match(/<div\b[^>]*simple-iframe-player[^>]*>/i) || [""])[0];
    const title = this.attribute(tag, "data-title").trim();
    const nonce = String(loader.nonce || "").trim();

    const servers: { id: string; label: string }[] = [];
    const list = (html.match(/<select\b[^>]*server-select[^>]*>([\s\S]*?)<\/select>/i) || ["", ""])[1];
    for (const m of this.matches(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi, list)) {
      const id = this.attribute(m[1], "value").trim();
      if (id) servers.push({ id, label: this.plainText(m[2]) });
    }
    this.log("player " + JSON.stringify({ title, nonce: nonce !== "", servers: servers.map(s => s.id + "=" + s.label) }));
    if (title === "" || nonce === "") throw new Error("AniToast page has neither server tabs nor the episode player");

    const endpoint = this.siteUrl(String(loader.ajax_url || "/wp-admin/admin-ajax.php"), pageUrl);
    if (!endpoint) throw new Error("AniToast's player endpoint is on another site");
    return { title, nonce, endpoint: endpoint.toString(), servers };
  }

  /** POST get_episode_data: episode 0 asks for the episode list, any other for that episode's embed link. */
  async askPlayer(player: Player, referer: string, server: string, episode: number): Promise<any> {
    const form = [["action", "get_episode_data"], ["title", player.title], ["server", server], ["nonce", player.nonce]];
    if (episode > 0) form.push(["episode", String(episode)]);
    const response = await this.request(player.endpoint, {
      Accept: "application/json, */*;q=0.8",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: this.base,
      Referer: referer,
    }, form.map(pair => encodeURIComponent(pair[0]) + "=" + encodeURIComponent(pair[1])).join("&"));
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch (_error) {
      throw new Error(`AniToast's player answered no JSON (HTTP ${response.status})`);
    }
  }

  /** The reason in a failed player answer. */
  playerMessage(answer: any): string {
    if (answer && answer.data && answer.data.message) return answer.data.message;
    return answer && answer.message ? answer.message : "no details";
  }

  // ============================================================ page helpers

  /** A request with the browser user agent (35 s timeout); a body makes it a POST. */
  request(url: string, headers: { [name: string]: string }, body?: string): Promise<FetchResponse> {
    const all: { [name: string]: string } = { "User-Agent": this.userAgent };
    for (const key of Object.keys(headers)) all[key] = headers[key];
    return body === undefined
      ? fetch(url, { headers: all, timeout: 35 })
      : fetch(url, { method: "POST", headers: all, body, timeout: 35 });
  }

  /** GET a page like a browser does: HTML accept header and a referer. */
  getPage(url: string, referer: string): Promise<FetchResponse> {
    return this.request(url, { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", Referer: referer });
  }

  /** An AnimeToast page's HTML; throws on an HTTP error. */
  async fetchPage(url: string, referer: string): Promise<string> {
    const response = await this.getPage(url, referer);
    this.log(`page ${url}: HTTP ${response.status}`);
    if (!response.ok) throw new Error(`AniToast page request failed: HTTP ${response.status}`);
    return response.text();
  }

  /** Every match of a global regex in a text. */
  matches(re: RegExp, text: string): RegExpExecArray[] {
    const all: RegExpExecArray[] = [];
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      all.push(m);
      if (m[0] === "") re.lastIndex++;
    }
    return all;
  }

  /** A link as a URL on AnimeToast (relative links are resolved), or null for other sites. */
  siteUrl(link: string, from?: string): URL | null {
    try {
      const url = new URL(link, from || this.base);
      return /(^|\.)animetoast\.[a-z]+$/i.test(url.hostname) ? url : null;
    } catch (_error) {
      return null;
    }
  }

  /** A path without its leading and trailing slashes. */
  slug(path: string): string {
    return String(path).split("/").filter(part => part !== "").join("/");
  }

  /** A show's page URL from its id (the page slug). */
  showUrl(id: string): string {
    return this.base + "/" + this.slug(id) + "/";
  }

  /** The show page an episode belongs to: its url, else the slug in its id ("<slug>-<number>"). */
  episodeShowUrl(episode: EpisodeDetails): string {
    if (episode && episode.url) {
      const url = this.siteUrl(episode.url);
      if (!url) throw new Error("The episode's page is not on AniToast");
      return this.showUrl(url.pathname);
    }
    const id = String((episode && episode.id) || "");
    const cut = id.lastIndexOf("-");
    if (cut <= 0 || !/^\d+$/.test(id.slice(cut + 1))) throw new Error("Could not tell the AniToast show from the episode");
    return this.showUrl(id.slice(0, cut));
  }

  /** An attribute's value in a tag or a tag's attribute text ("" if missing). */
  attribute(tag: string, name: string): string {
    const found = new RegExp("(?:^|[\\s<\"'])" + name + "\\s*=\\s*", "i").exec(tag);
    if (!found) return "";
    const rest = tag.slice(found.index + found[0].length);
    const quote = rest.charAt(0);
    const value = quote === '"' || quote === "'" ? rest.slice(1, rest.indexOf(quote, 1)) : rest.split(/[\s>]/)[0];
    return this.unescapeHtml(value);
  }

  /** HTML as plain text: tags dropped, entities decoded, spaces collapsed. */
  plainText(html: string): string {
    return this.unescapeHtml(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  }

  /** The <title> of a page ("" if none). */
  pageTitle(html: string): string {
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? this.plainText(m[1]) : "";
  }

  /** A hoster's "this video is gone" message (page title or first heading), or "". */
  removedNotice(html: string): string {
    const heading = (html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i) || ["", ""])[1];
    for (const text of [this.pageTitle(html), this.plainText(heading)]) {
      if (/\b(?:video|file)\b[^.]{0,40}\b(?:removed|deleted|not found|no longer available|unavailable|expired)\b|\bnot found\b/i.test(text)) return text;
    }
    return "";
  }

  /** Where a meta refresh or a script ("location = ...") sends the page, or "". */
  pageRedirect(html: string, base: string): string {
    const meta = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*?url=['"]?([^"'>\s;]+)/i);
    const script = html.match(/location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']/i);
    const target = meta ? meta[1] : script ? script[1] || script[2] : "";
    if (!target) return "";
    try {
      const url = new URL(this.unescapeHtml(target), base);
      return url.protocol === "https:" && url.toString() !== base ? url.toString() : "";
    } catch (_error) {
      return "";
    }
  }

  /** HTML entities to characters: &amp; &quot; &#39; &#8217; &#x2019; ... */
  unescapeHtml(text: string): string {
    const named: { [name: string]: string } = {
      amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘",
    };
    return String(text == null ? "" : text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, code: string) => {
      if (code.charAt(0) === "#") {
        const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
      }
      const value = named[code.toLowerCase()];
      return value !== undefined ? value : whole;
    });
  }

  /** A playable source; the quality must be unique per episode server. */
  source(url: string, type: VideoSourceType, quality: string = "auto"): VideoSource {
    return { url, type, quality, subtitles: [] };
  }

  /** A video URL's type from its file extension. */
  typeOf(url: string): VideoSourceType {
    const path = url.split("?")[0].split("#")[0].toLowerCase();
    if (path.slice(-5) === ".m3u8") return "m3u8";
    return path.slice(-4) === ".mp4" ? "mp4" : "unknown";
  }

  /** Base64 or base64url text as hex (padding added when missing). */
  base64Hex(text: string): string {
    let value = String(text).split("-").join("+").split("_").join("/").replace(/\s+/g, "");
    while (value.length % 4 !== 0) value += "=";
    const bytes = CryptoJS.enc.Base64.parse(value);
    return CryptoJS.enc.Hex.stringify(bytes);
  }

  /** Hex as text: one character per byte, or UTF-8. */
  hexText(hex: string, utf8: boolean): string {
    const bytes = CryptoJS.enc.Hex.parse(hex);
    return utf8 ? CryptoJS.enc.Utf8.stringify(bytes) : CryptoJS.enc.Latin1.stringify(bytes);
  }

  // ===================================================================== VOE

  /** VOE: the embed page forwards to VOE's current player domain, whose page carries the encoded stream data. */
  async resolveVoe(embed: URL, referer: string): Promise<Stream> {
    let response = await this.getPage(embed.toString(), referer);
    this.log(`voe page: HTTP ${response.status}`);
    if (!response.ok) throw new Error(`Voe request failed: HTTP ${response.status}`);
    let html = await response.text();
    let pageUrl = response.url || embed.toString();

    if (!this.voeData(html)) {
      const next = this.pageRedirect(html, pageUrl);
      if (!next) throw new Error("Voe page has neither stream data nor a forward link");
      this.log(`voe forwards to ${new URL(next).origin}`);
      response = await this.getPage(next, embed.toString());
      if (!response.ok) throw new Error(`Voe player request failed: HTTP ${response.status}`);
      html = await response.text();
      pageUrl = response.url || next;
    }

    const data = this.voeData(html);
    if (!data) throw new Error("Voe page has no stream data");
    const info = JSON.parse(this.decodeVoe(data)) || {};
    const hls = typeof info.source === "string" ? info.source : "";
    const file = typeof info.direct_access_url === "string" ? info.direct_access_url : "";
    const videoSources = hls ? [this.source(hls, "m3u8")] : file ? [this.source(file, "mp4")] : [];
    return { videoSources, referer: pageUrl };
  }

  /** The encoded string in VOE's <script type="application/json">["..."]</script>, or "". */
  voeData(html: string): string {
    const marker = html.search(/type=["']application\/json["']/i);
    if (marker === -1) return "";
    const open = html.indexOf(">", marker);
    const close = html.indexOf("</script>", open);
    if (open === -1 || close === -1) return "";
    try {
      const value = JSON.parse(html.slice(open + 1, close).trim());
      const text = Array.isArray(value) ? value[0] : value;
      return typeof text === "string" ? text : "";
    } catch (_error) {
      return "";
    }
  }

  /**
   * VOE's stream data, decoded: letters rotated by 13, filler pairs removed,
   * Base64, every character moved back by 3 and the order reversed, Base64
   * again; the result is JSON.
   */
  decodeVoe(data: string): string {
    const plain = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    const turned = "NOPQRSTUVWXYZABCDEFGHIJKLMnopqrstuvwxyzabcdefghijklm";
    let rotated = "";
    for (const ch of data) {
      const at = plain.indexOf(ch);
      rotated += at === -1 ? ch : turned[at];
    }
    for (const filler of "@$ ^^ ~@ %? *~ !! #&".split(" ")) rotated = rotated.split(filler).join("");

    const once = this.hexText(this.base64Hex(rotated), false);
    const back: string[] = [];
    for (let i = 0; i < once.length; i++) back.push(String.fromCharCode(once.charCodeAt(i) - 3));
    return this.hexText(this.base64Hex(back.reverse().join("")), true);
  }

  // ================================================================= Vidmoly

  /** Vidmoly: a JW Player page whose setup lists the files ("sources: [{file: "..."}]"). */
  async resolveVidmoly(embed: URL, referer: string): Promise<Stream> {
    const response = await this.getPage(embed.toString(), referer);
    this.log(`vidmoly page: HTTP ${response.status}`);
    if (!response.ok) throw new Error(`Vidmoly request failed: HTTP ${response.status}`);
    const html = await response.text();

    const start = html.search(/sources\s*:\s*\[/i);
    if (start === -1) throw new Error("Vidmoly page has no player sources");
    const setup = html.slice(start, html.indexOf("]", start) + 1);
    const videoSources: VideoSource[] = [];
    for (const m of this.matches(/\bfile\s*:\s*["']([^"']+)["']/g, setup)) {
      const url = this.unescapeHtml(m[1].split("\\/").join("/"));
      if (url.indexOf("http") !== 0) continue;
      videoSources.push(this.source(url, this.typeOf(url), videoSources.length === 0 ? "auto" : "auto " + (videoSources.length + 1)));
    }
    if (videoSources.length === 0) throw new Error("Vidmoly's player sources have no file");
    return { videoSources, referer: response.url || embed.toString() };
  }

  // ==================================================================== Byse

  /**
   * Byse (Filemoon's player): an /e/<id> page loads /api/videos/<id>, whose
   * "playback" object holds the sources encrypted with AES-256-GCM.
   */
  async resolveByse(embed: URL): Promise<Stream> {
    const path = embed.pathname.split("/");
    const id = path.length >= 3 && path[1].length === 1 && /^[A-Za-z0-9]+$/.test(path[2]) ? path[2] : "";
    if (!id) throw new Error("Byse link has no video id");
    const response = await this.request(`${embed.origin}/api/videos/${id}`, {});
    this.log(`byse api: HTTP ${response.status}`);
    if (!response.ok) throw new Error(`Byse request failed: HTTP ${response.status}`);

    const answer = await response.json();
    const decrypted = answer && answer.playback ? this.decryptByse(answer.playback) : "";
    if (!decrypted) throw new Error("Byse's playback data could not be decrypted");

    const found: any[] = JSON.parse(decrypted).sources || [];
    const videoSources = found
      .filter(entry => entry && typeof entry.url === "string")
      .map((entry, i) => {
        const hls = /mpegurl/i.test(String(entry.mime_type || "")) || this.typeOf(entry.url) === "m3u8";
        const quality = entry.label ? String(entry.label) : entry.height ? entry.height + "p" : "auto " + (i + 1);
        return this.source(entry.url, hls ? "m3u8" : "mp4", quality);
      });
    return { videoSources, referer: embed.toString() };
  }

  /**
   * Byse's playback data: the AES key is the two key parts named by "version"
   * (the v-th and the (31-v)-th) or, without a usable version, all parts in
   * order; the payload is GCM ciphertext with a 16-byte tag at the end (not
   * checked). GCM encrypts with a counter that starts at 2 after the 12-byte
   * IV, so the keystream is AES(IV + counter) for counters 2, 3, ...
   */
  decryptByse(playback: any): string {
    const parts: string[] = Array.isArray(playback.key_parts) ? playback.key_parts : [];
    if (parts.length === 0 || typeof playback.iv !== "string" || typeof playback.payload !== "string") return "";
    const v = Number(playback.version);
    const pair = v % 1 === 0 && v >= 1 && v <= 20 && v <= parts.length && 31 - v <= parts.length;
    const key = (pair ? [parts[v - 1], parts[30 - v]] : parts).map(p => this.base64Hex(p)).join("");

    const iv = this.base64Hex(playback.iv);
    const sealed = this.base64Hex(playback.payload);
    if (iv.length !== 24 || sealed.length <= 32) return "";
    const cipher = sealed.slice(0, -32);

    const out: string[] = [];
    for (let at = 0, counter = 2; at < cipher.length; at += 32, counter++) {
      const chunk = cipher.slice(at, at + 32);
      out.push(this.xorHex(chunk, this.aesBlock(key, iv + ("00000000" + counter.toString(16)).slice(-8))));
    }
    return this.hexText(out.join(""), true);
  }

  /**
   * AES of one 16-byte block (hex in, hex out). CryptoJS here only does
   * AES-CBC with PKCS#7 padding; an empty message encrypts to
   * AES(IV xor padding block), so the block is xored with the padding block
   * and passed as the IV.
   */
  aesBlock(keyHex: string, blockHex: string): string {
    const padding = "10".repeat(16);
    const encrypted = CryptoJS.AES.encrypt("", CryptoJS.enc.Hex.parse(keyHex), { iv: CryptoJS.enc.Hex.parse(this.xorHex(blockHex, padding)) });
    return encrypted.toString(CryptoJS.enc.Hex).slice(0, 32);
  }

  /** Two hex strings xored byte by byte, as long as the first. */
  xorHex(a: string, b: string): string {
    const bytes: string[] = [];
    for (let i = 0; i + 1 < a.length; i += 2) {
      const x = parseInt(a.substr(i, 2), 16) ^ parseInt(b.substr(i, 2), 16);
      bytes.push((x < 16 ? "0" : "") + x.toString(16));
    }
    return bytes.join("");
  }

  // ============================================================== DoodStream

  /**
   * DoodStream: the embed page names a "/pass_md5/..." URL that answers the
   * file's base URL; the playable URL is that base + 10 random characters +
   * "?token=<last part of the pass_md5 path>&expiry=<now>".
   */
  async resolveDoodStream(embed: URL, referer: string): Promise<Stream> {
    const response = await this.getPage(embed.toString(), referer);
    this.log(`doodstream page: HTTP ${response.status}`);
    if (!response.ok) throw new Error(`DoodStream request failed: HTTP ${response.status}`);
    let html = await response.text();
    let pageUrl = response.url || embed.toString();

    // Some DoodStream domains answer with a page forwarding to another one.
    if (html.indexOf("/pass_md5/") === -1) {
      const next = this.pageRedirect(html, pageUrl);
      if (next) {
        this.log(`doodstream forwards to ${new URL(next).origin}`);
        const forwarded = await this.getPage(next, pageUrl);
        if (forwarded.ok) {
          html = await forwarded.text();
          pageUrl = forwarded.url || next;
        }
      }
    }
    const origin = new URL(pageUrl).origin;
    // DoodStream serves the file only with its own site as referer.
    const failed = { videoSources: [], referer: origin + "/" };

    const pass = html.match(/\/pass_md5\/[^'"\s<>]+/);
    if (!pass) {
      const gone = this.removedNotice(html);
      if (gone) this.warn(`doodstream: the video is not available there ("${gone}")`);
      else this.warn(`doodstream: no pass_md5 link (length ${html.length}, title "${this.pageTitle(html)}"): ${html.replace(/<(style|svg)[\s\S]*?<\/\1>/gi, " ").replace(/\s+/g, " ").slice(0, 400)}`);
      return failed;
    }

    const passResponse = await this.request(origin + pass[0], { Referer: pageUrl });
    const base = String(await passResponse.text()).trim();
    if (!/^https?:\/\//i.test(base)) {
      this.warn(`doodstream: pass_md5 gave no URL (HTTP ${passResponse.status}): ${base.slice(0, 80)}`);
      return failed;
    }

    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let random = "";
    for (let i = 0; i < 10; i++) random += letters.charAt(Math.floor(Math.random() * letters.length));
    const url = `${base}${random}?token=${pass[0].split("/").pop() || ""}&expiry=${Date.now()}`;
    this.log(`doodstream file on ${new URL(url).origin}`);
    return { videoSources: [this.source(url, "mp4")], referer: failed.referer };
  }

  // =============================================================== Mp4Upload

  /** Mp4Upload: the player setup, often packed, names the .mp4 file. */
  async resolveMp4Upload(embed: URL, referer: string): Promise<Stream> {
    const response = await this.getPage(embed.toString(), referer);
    this.log(`mp4upload page: HTTP ${response.status}`);
    if (!response.ok) throw new Error(`Mp4Upload request failed: HTTP ${response.status}`);
    const html = await response.text();

    const unpacked = this.unpackPacked(html);
    const url = this.findMp4File(html + "\n" + unpacked);
    // Mp4Upload serves the file only with its own site as referer.
    const site = "https://www.mp4upload.com/";
    if (!url) {
      const gone = this.removedNotice(html);
      if (gone) {
        this.warn(`mp4upload: the video is not available there ("${gone}")`);
      } else {
        const at = Math.max(0, html.search(/player\.src|\bsources\b|eval\(function\(p,a,c,k/));
        this.warn(`mp4upload: no video file (page length ${html.length}, packed ${unpacked ? "yes" : "no"}): ${html.slice(at, at + 400).replace(/\s+/g, " ")}`);
      }
      return { videoSources: [], referer: site };
    }
    this.log("mp4upload file: " + url.split("?")[0]);
    return { videoSources: [this.source(url, "mp4")], referer: site };
  }

  /**
   * The video file in a player page: a full URL whose path ends in ".mp4"
   * (then a quote, "?" or the end, so "www.mp4upload.com" itself never
   * counts). Mp4Upload's file servers look like a4.mp4upload.com:183/d/.../video.mp4.
   */
  findMp4File(text: string): string {
    const found: string[] = [];
    for (const m of this.matches(/https?:(?:\\?\/){2}[^"'\s<>()]+?\.mp4(?=[?#"'\s<>\\,);]|$)(?:\?[^"'\s<>\\)]*)?/gi, text)) {
      const url = this.unescapeHtml(m[0].split("\\/").join("/"));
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
    const digits = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const packed = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\(\s*'([\s\S]*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\.split\('\|'\)/g;
    let out = "";
    for (const m of this.matches(packed, html)) {
      const code = m[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
      const radix = parseInt(m[2], 10);
      const words = m[4].split("|");
      if (!radix || radix > 62) continue;
      const index = (word: string) => {
        let n = 0;
        for (const ch of word) {
          const d = digits.indexOf(ch);
          if (d < 0 || d >= radix) return -1;
          n = n * radix + d;
        }
        return n;
      };
      out += code.replace(/\b\w+\b/g, (word: string) => {
        const i = index(word);
        return i >= 0 && i < words.length && words[i] ? words[i] : word;
      }) + "\n";
    }
    return out;
  }
}
