const mangayomiSources = [
  {
    name: 'BlackToon',
    langs: ['ko'],
    baseUrl: 'https://blacktoon571.com',
    apiUrl: '',
    iconUrl: 'https://sc.gotubex.com/style/img/b-16.ico',
    typeSource: 'single',
    itemType: 0,
    version: '1.0.0',
    dateFormat: 'yyyy-MM-dd',
    dateFormatLocale: 'ko',
    pkgPath: 'manga/src/ko/blacktoon.js',
  },
];

// Mangayomi loader entry point: the class must be named DefaultExtension.
class DefaultExtension extends MProvider {
  constructor(source) {
    super(source);
    this.baseUrl = 'https://blacktoon571.com';
    this.catalogCache = null;
    this.catalogCacheAt = 0;
    this.catalogCacheDuration = 5 * 60 * 1000;
    this.pageSize = 30;
    this.imageHost = 'https://ads325.gotubex.com/';
    this.dataHost = 'https://bjst.gotubex.com';
  }

  get Headers() {
    return {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: this.baseUrl + '/',
    };
  }

  async request(url) {
    const response = await this.client.get(url, { headers: this.Headers });
    return response;
  }

  absoluteUrl(url, base = this.baseUrl) {
    if (!url) return '';
    const value = String(url).trim();
    if (/^https?:\/\//i.test(value)) return value;
    if (value.startsWith('//')) return 'https:' + value;
    return new URL(value, base).toString();
  }

  cleanText(value) {
    return String(value || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, ' ')
      .trim();
  }

  parseDataArray(source, variableName) {
    const text = String(source || '');
    const expression = new RegExp(
      '(?:var|let|const)\\s+' + variableName + '\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;',
    );
    const match = text.match(expression);
    if (!match) return [];
    try {
      return JSON.parse(match[1]);
    } catch (_) {
      return [];
    }
  }

  async loadCatalog() {
    const now = Date.now();
    if (
      this.catalogCache &&
      now - this.catalogCacheAt < this.catalogCacheDuration
    ) {
      return this.catalogCache;
    }

    let data1 = [];
    let data0 = [];
    const scriptUrls = [];

    try {
      const home = await this.request(this.baseUrl + '/');
      const html = home.body || '';
      const scriptPattern =
        /<script[^>]+src=["']([^"']*webtoon_[01]\.js(?:\?[^"']*)?)["'][^>]*>/gi;
      let match;
      while ((match = scriptPattern.exec(html)) !== null) {
        scriptUrls.push(this.absoluteUrl(match[1], this.baseUrl));
      }
    } catch (_) {}

    const candidates = [
      ...scriptUrls,
      this.dataHost + '/webtoon_1.js',
      this.dataHost + '/webtoon_0.js',
    ];

    for (const url of [...new Set(candidates)]) {
      try {
        const response = await this.request(url);
        const body = response.body || '';
        if (url.includes('webtoon_1.js')) {
          const parsed = this.parseDataArray(body, 'data1');
          if (parsed.length) data1 = parsed;
        } else if (url.includes('webtoon_0.js')) {
          const parsed = this.parseDataArray(body, 'data0');
          if (parsed.length) data0 = parsed;
        }
      } catch (_) {}
    }

    // If script URLs were not discovered, try the site's configured CDN paths.
    if (!data1.length) {
      try {
        const response = await this.request(
          'https://bjst.gotubex.com/webtoon_1.js',
        );
        data1 = this.parseDataArray(response.body || '', 'data1');
      } catch (_) {}
    }
    if (!data0.length) {
      try {
        const response = await this.request(
          'https://bjst.gotubex.com/webtoon_0.js',
        );
        data0 = this.parseDataArray(response.body || '', 'data0');
      } catch (_) {}
    }

    this.catalogCache = { data1, data0 };
    this.catalogCacheAt = now;
    return this.catalogCache;
  }

  itemToManga(item) {
    const rawPath = String(item.p || '')
      .replace(/_x[34]/g, '')
      .replace(/^\/+/, '');
    const imageUrl = rawPath
      ? this.absoluteUrl(rawPath, this.imageHost)
      : this.imageHost + 'blacktoon.png';

    return {
      name: String(item.t || ''),
      link: this.baseUrl + '/webtoon/' + item.x + '.html',
      imageUrl,
      description: String(item.nt || ''),
      author: String(item.au || ''),
    };
  }

  async getPopular(page) {
    const { data1 } = await this.loadCatalog();
    const sorted = [...data1].sort((a, b) => {
      const av = Number(a.h || 0);
      const bv = Number(b.h || 0);
      return bv - av;
    });
    const start = (page - 1) * this.pageSize;
    const list = sorted
      .slice(start, start + this.pageSize)
      .map((item) => this.itemToManga(item));
    return {
      list,
      hasNextPage: start + this.pageSize < sorted.length,
    };
  }

  async getLatestUpdates(page) {
    const { data1 } = await this.loadCatalog();
    const sorted = [...data1].sort((a, b) => {
      const av = String(a.g || a.d || '');
      const bv = String(b.g || b.d || '');
      return bv.localeCompare(av);
    });
    const start = (page - 1) * this.pageSize;
    const list = sorted
      .slice(start, start + this.pageSize)
      .map((item) => this.itemToManga(item));
    return {
      list,
      hasNextPage: start + this.pageSize < sorted.length,
    };
  }

  async search(keyword, page, filters) {
    const { data1, data0 } = await this.loadCatalog();
    const query = String(keyword || '')
      .replace(/\s+/g, '')
      .toLocaleUpperCase();
    const all = [...data1, ...data0];
    const filtered = query
      ? all.filter((item) => {
          const title = String(item.t || '')
            .replace(/\s+/g, '')
            .toLocaleUpperCase();
          const author = String(item.au || '')
            .replace(/\s+/g, '')
            .toLocaleUpperCase();
          return title.includes(query) || author.includes(query);
        })
      : all;

    const start = (page - 1) * this.pageSize;
    const list = filtered
      .slice(start, start + this.pageSize)
      .map((item) => this.itemToManga(item));
    return {
      list,
      hasNextPage: start + this.pageSize < filtered.length,
    };
  }

  async getDetail(url) {
    const detailUrl = this.absoluteUrl(url);
    const response = await this.request(detailUrl);
    const html = response.body || '';
    const doc = new Document(html);

    const titleElement =
      doc.selectFirst('h3') ||
      doc.selectFirst('.toon-title') ||
      doc.selectFirst('title');
    const name = this.cleanText(titleElement ? titleElement.text : '');

    const coverElement =
      doc.selectFirst('img.thumb2') ||
      doc.selectFirst('.toon_img img') ||
      doc.selectFirst('img');
    let imageUrl = '';
    if (coverElement) {
      imageUrl = this.absoluteUrl(
        coverElement.attr('o_src') ||
          coverElement.attr('data-original') ||
          coverElement.attr('src') ||
          '',
        detailUrl,
      );
    }

    const descriptionMeta = doc.selectFirst('meta[name=description]');
    const description = descriptionMeta
      ? descriptionMeta.attr('content') || ''
      : '';

    const bodyText = this.cleanText(html);
    const authorMatch = bodyText.match(/작가\s*[:：]\s*([^|·]+)/);
    const author = authorMatch ? authorMatch[1].trim() : '';

    const genre = [];
    const genreMatch = bodyText.match(/장르\s*[:：]\s*([^<]+)/);
    if (genreMatch) {
      genre.push(
        ...genreMatch[1]
          .split(/[,|/·]/)
          .map((value) => this.cleanText(value))
          .filter(Boolean),
      );
    }

    const chapters = [];
    const chapterLinks = doc.select('#toon_list a[href*="/webtoons/"]');
    for (const element of chapterLinks) {
      const href = element.attr('href');
      if (!href) continue;

      const chapterName = this.cleanText(element.text);
      const dateNode =
        element.selectFirst('.text-muted') ||
        element.selectFirst('.date') ||
        null;
      const dateText = dateNode ? this.cleanText(dateNode.text) : '';
      const chapterDateMatch = dateText.match(/\d{4}-\d{2}-\d{2}/);

      chapters.push({
        name: chapterName || '회차',
        url: this.absoluteUrl(href, detailUrl),
        dateUpload: chapterDateMatch ? chapterDateMatch[0] : '',
      });
    }

    return {
      name: name || 'BlackToon',
      link: detailUrl,
      description: this.cleanText(description),
      imageUrl,
      author,
      artist: author,
      genre: [...new Set(genre)],
      status: '',
      chapters,
    };
  }

  async getPageList(chapterUrl) {
    const url = this.absoluteUrl(chapterUrl);
    const response = await this.request(url);
    const doc = new Document(response.body || '');
    const images = doc.select('img[data-original], img[o_src], img[src]');
    const result = [];
    const seen = new Set();

    for (const image of images) {
      let imageUrl =
        image.attr('data-original') ||
        image.attr('o_src') ||
        image.attr('src') ||
        '';
      if (!imageUrl || imageUrl.startsWith('data:')) continue;

      imageUrl = this.absoluteUrl(imageUrl, this.imageHost);

      // Reader sample uses dated image paths on the image CDN.
      if (!/^https?:\/\/[^/]+\/\d{4}\/\d{2}\/\d{2}\//i.test(imageUrl)) {
        continue;
      }
      if (seen.has(imageUrl)) continue;
      seen.add(imageUrl);

      result.push({
        url: imageUrl,
        headers: {
          'User-Agent': this.Headers['User-Agent'],
          Referer: url,
        },
      });
    }

    return result;
  }

  getFilterList() {
    // The supplied site scripts expose tag IDs but do not provide a complete,
    // reliable ID-to-label map. Avoid presenting guessed genre filters.
    return [];
  }
}
