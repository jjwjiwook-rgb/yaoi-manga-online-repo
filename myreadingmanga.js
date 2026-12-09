const mangayomiSources = [{
    id: 1649283718,
    name: "MyReadingManga",
    lang: "all",
    baseUrl: "https://myreadingmanga.info",
    iconUrl: "https://www.google.com/s2/favicons?sz=256&domain=myreadingmanga.info",
    version: "1.3.0",
    sourceCodeLanguage: 1,
    itemType: 0,
    isManga: true,
    isNsfw: true,
    hasCloudflare: true
}];

class DefaultExtension extends MProvider {
    get supportsLatest() {
        return true;
    }

    getHeaders(url) {
        // Manga images are served from hosts such as i6.myreadingmanga.info.
        // Their Referer must remain the reading site, not the image CDN origin.
        return {
            "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
            "Referer": this.source.baseUrl.replace(/\/$/, "") + "/"
        };
    }

    _absolute(url) {
        if (!url) return "";
        if (/^https?:\/\//i.test(url)) return url;
        if (url.indexOf("//") === 0) return "https:" + url;
        const base = this.source.baseUrl.replace(/\/$/, "");
        return url.charAt(0) === "/" ? base + url : base + "/" + url;
    }

    async _get(url) {
        const response = await new Client().get(url, this.getHeaders(url));
        if (!response || response.statusCode < 200 || response.statusCode >= 400) {
            throw new Error("MyReadingManga 요청 실패 (HTTP " +
                (response ? response.statusCode : "unknown") + ")");
        }
        return response.body || "";
    }

    _imageFromElement(element) {
        if (!element) return "";

        // MyReadingManga's actual reader images use img.img-myreadingmanga
        // and expose the usable CDN URL in src. Check src first so a lazy-load
        // placeholder in another attribute cannot replace the real image.
        const attrs = ["src", "data-src", "data-lazy-src", "data-original",
            "data-orig-file", "data-cfsrc"];
        for (let i = 0; i < attrs.length; i++) {
            const value = element.attr(attrs[i]);
            if (!value) continue;
            const candidate = value.trim();
            if (!candidate || /^(data:|about:blank|javascript:)/i.test(candidate)) continue;
            return this._absolute(candidate);
        }

        // Some templates provide the image only through srcset/data-srcset.
        const srcset = element.attr("data-srcset") || element.attr("srcset") || "";
        if (srcset) {
            const candidates = srcset.split(",");
            let selected = "";
            let selectedWidth = -1;
            for (let i = 0; i < candidates.length; i++) {
                const part = candidates[i].trim().split(/\s+/);
                if (!part[0]) continue;
                const widthMatch = /^(\d+)w$/.exec(part[1] || "");
                const width = widthMatch ? parseInt(widthMatch[1], 10) : i;
                if (width >= selectedWidth) {
                    selected = part[0];
                    selectedWidth = width;
                }
            }
            if (selected) return this._absolute(selected);
        }
        return "";
    }

    _cleanTitle(value) {
        return (value || "")
            .replace(/\[[^\]]*]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .replace(/\s+\([^)]*\)\s*$/, "")
            .trim();
    }

    _parseCards(document) {
        const articles = document.select("article");
        const list = [];
        const seen = {};
        for (let i = 0; i < articles.length; i++) {
            const article = articles[i];
            let titleLink = article.selectFirst("a[rel]");
            if (!titleLink) titleLink = article.selectFirst("h2 a, h3 a, .entry-title a");
            if (!titleLink) continue;

            const link = this._absolute(titleLink.attr("href"));
            const name = this._cleanTitle(titleLink.text);
            if (!link || !name || seen[link]) continue;
            seen[link] = true;

            const imageElement = article.selectFirst("a.entry-image-link img, .entry-image img, img");
            list.push({
                name: name,
                link: link,
                imageUrl: this._imageFromElement(imageElement)
            });
        }
        return list;
    }

    _readTagFilter(filters) {
        if (!filters) return "";
        // Mangayomi passes the selected filter objects to search().
        // This source currently has one TextFilter, so read its state
        // without relying on a runtime-specific filter.type property.
        const items = filters.filters && filters.filters.length !== undefined
            ? filters.filters
            : filters;
        if (items.length === undefined) return "";
        for (let i = 0; i < items.length; i++) {
            const filter = items[i];
            if (filter && filter.state !== undefined && filter.state !== null) {
                const value = String(filter.state).trim();
                if (value) return value;
            }
        }
        return "";
    }

    _tagSlugs(value) {
        if (!value) return [];
        const parts = String(value).split(/[,，]/);
        const tags = [];
        for (let i = 0; i < parts.length; i++) {
            const tag = parts[i].trim().toLowerCase()
                .replace(/\s+/g, "-")
                .replace(/[^a-z0-9가-힣_-]/g, "");
            if (tag && tags.indexOf(tag) < 0) tags.push(tag);
        }
        return tags;
    }

    async _listing(page, sort, query, tagFilter) {
        const currentPage = Math.max(1, parseInt(page, 10) || 1);
        const base = this.source.baseUrl.replace(/\/$/, "");

        // WordPress search page 1 is /?s=term, not /page/1/?s=term.
        // The latter commonly returns HTTP 404 on MyReadingManga.
        let url = base + (currentPage > 1 ? "/page/" + currentPage + "/" : "/");
        const params = [];
        if (query) params.push("s=" + encodeURIComponent(query));
        params.push("ep_sort=" + encodeURIComponent(sort || "date"));

        const tagSlugs = this._tagSlugs(tagFilter);
        if (tagSlugs.length) {
            params.push("tag_slug__in=" + encodeURIComponent(tagSlugs.join(",")));
        }
        url += "?" + params.join("&");

        const html = await this._get(url);
        const document = new Document(html);
        const list = this._parseCards(document);

        const countElement = document.selectFirst(".ep-search-count");
        const totalText = countElement ? countElement.text : "";
        const totalMatch = /([\d,]+)/.exec(totalText || "");
        const total = totalMatch ? parseInt(totalMatch[1].replace(/,/g, ""), 10) : 0;
        const nextElement = document.selectFirst(
            "a[rel='next'], .archive-pagination a.next, .entry-pagination a.next, li.pagination-next a"
        );
        const nextHref = nextElement ? nextElement.attr("href") : "";
        const pageNumbers = document.select(".entry-pagination a.page-numbers, a.page-numbers");
        let lastPage = currentPage;
        for (let i = 0; i < pageNumbers.length; i++) {
            const number = parseInt(pageNumbers[i].text.trim(), 10);
            if (!isNaN(number) && number > lastPage) lastPage = number;
        }
        const hasNextPage = total > 0
            ? currentPage * 20 < total
            : !!nextHref || lastPage > currentPage || list.length >= 20;

        return { list: list, hasNextPage: hasNextPage && list.length > 0 };
    }

    async getPopular(page) {
        return this._listing(page, "rand", "");
    }

    async getLatestUpdates(page) {
        return this._listing(page, "date", "");
    }

    async search(query, page, filters) {
        const tagFilter = this._readTagFilter(filters);
        return this._listing(page, "date", query ? query.trim() : "", tagFilter);
    }

    async getDetail(url) {
        const html = await this._get(this._absolute(url));
        const document = new Document(html);
        const heading = document.selectFirst("h1");
        const rawTitle = heading ? heading.text.trim() : "";
        if (!rawTitle) throw new Error("작품 제목을 찾을 수 없습니다.");

        const title = this._cleanTitle(rawTitle);
        const authorMatch = /\[([^\]]+)\]/.exec(rawTitle);
        const author = authorMatch ? authorMatch[1].trim() : "";

        let imageElement = document.selectFirst("article .entry-image img, article .entry-content img");
        if (!imageElement) imageElement = document.selectFirst("meta[property='og:image']");
        let imageUrl = "";
        if (imageElement) {
            imageUrl = imageElement.attr("content")
                ? this._absolute(imageElement.attr("content"))
                : this._imageFromElement(imageElement);
        }

        const descriptionParts = [];
        const content = document.selectFirst("article .entry-content");
        if (content) {
            const paragraphs = content.select("p");
            for (let i = 0; i < paragraphs.length; i++) {
                const text = paragraphs[i].text.trim();
                if (text && text.length > 20 && descriptionParts.indexOf(text) < 0) {
                    descriptionParts.push(text);
                }
            }
        }

        const genre = [];
        const genreLinks = document.select(
            ".entry-header p a[href*='/genre/'], .entry-terms a[href*='/genre/'], " +
            ".entry-header a[href*='/tag/'], .entry-terms a[href*='/tag/'], " +
            ".entry-tags a, a[rel='tag'], span.entry-categories a"
        );
        for (let i = 0; i < genreLinks.length; i++) {
            const value = genreLinks[i].text.trim();
            if (value && genre.indexOf(value) < 0) genre.push(value);
        }

        let status = 5;
        const statusLinks = document.select("a[href*='/status/']");
        for (let i = 0; i < statusLinks.length; i++) {
            const value = statusLinks[i].text.trim().toLowerCase();
            if (value === "ongoing") status = 0;
            else if (value === "completed" || value === "complete") status = 1;
            else if (value === "hiatus") status = 2;
            else if (value === "canceled" || value === "cancelled") status = 3;
        }

        const chapters = [];
        const canonicalElement = document.selectFirst("link[rel='canonical']");
        const canonical = canonicalElement && canonicalElement.attr("href")
            ? this._absolute(canonicalElement.attr("href"))
            : this._absolute(url);

        // MyReadingManga stores the readable pages of a post as numbered
        // pages of the same work rather than as conventional chapter posts.
        chapters.push({
            name: "Part 1",
            url: canonical,
            dateUpload: null,
            scanlator: null
        });

        const pageNumbers = document.select("a.page-numbers, span.page-numbers");
        let lastPage = 1;
        for (let i = 0; i < pageNumbers.length; i++) {
            const number = parseInt(pageNumbers[i].text.trim(), 10);
            if (!isNaN(number) && number > lastPage) lastPage = number;
        }
        for (let page = 2; page <= lastPage; page++) {
            chapters.push({
                name: "Part " + page,
                url: canonical.replace(/\/$/, "") + "/" + page + "/",
                dateUpload: null,
                scanlator: null
            });
        }
        chapters.reverse();

        return {
            name: title,
            link: canonical,
            imageUrl: imageUrl,
            description: descriptionParts.join("\n"),
            author: author,
            artist: author,
            genre: genre,
            status: status,
            chapters: chapters
        };
    }

    async getPageList(url) {
        const html = await this._get(this._absolute(url));
        const document = new Document(html);

        // The supplied page source confirms that comic pages use
        // img.img-myreadingmanga with CDN URLs under /images/YYYY/MM/DD/.
        // Avoid a broad entry-content fallback because that area also contains ads.
        let imageElements = document.select("div.entry-content img.img-myreadingmanga");
        if (!imageElements || imageElements.length === 0) {
            imageElements = document.select("div.entry-content img[src*='/images/']");
        }

        const pages = [];
        const seen = {};
        const chapterReferer = this._absolute(url);
        const imageHeaders = {
            "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
            "Referer": chapterReferer
        };

        for (let i = 0; i < imageElements.length; i++) {
            const element = imageElements[i];
            const imageUrl = this._imageFromElement(element);
            if (!imageUrl) continue;

            // Match the confirmed MyReadingManga image CDN path and file type.
            // This excludes wp-content ad banners and unrelated external images.
            const isMrmPageImage = /^https?:\/\/[^/]*myreadingmanga\.info\/images\//i.test(imageUrl) &&
                /(\.jpe?g|\.png|\.webp|\.gif|\.avif)(\?|#|$)/i.test(imageUrl);
            if (!isMrmPageImage || seen[imageUrl]) continue;
            seen[imageUrl] = true;
            pages.push({ url: imageUrl, headers: imageHeaders });
        }

        if (!pages.length) {
            throw new Error("이 페이지에서 만화 이미지를 찾지 못했습니다. img-myreadingmanga 또는 /images/ CDN 주소를 확인해야 합니다.");
        }
        return pages;
    }

    getFilterList() {
        return [
            TextFilter("TagFilter", "Tags (comma separated)")
        ];
    }
}
