const mangayomiSources = [{
    id: 1649283718,
    name: "MyReadingManga",
    lang: "all",
    baseUrl: "https://myreadingmanga.info",
    iconUrl: "https://www.google.com/s2/favicons?sz=256&domain=myreadingmanga.info",
    version: "1.4.1",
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
        const origin = /^https?:\/\/[^/?#]+/i.exec(url || "");
        return {
            "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
            "Referer": origin ? origin[0] + "/" : this.source.baseUrl + "/"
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

        const attrs = [
            "data-orig-file", "data-original", "data-lazy-src",
            "data-src", "data-cfsrc", "src"
        ];
        for (let i = 0; i < attrs.length; i++) {
            const value = element.attr(attrs[i]);
            if (value && value.trim() && !value.trim().startsWith("data:")) {
                return this._absolute(value.trim());
            }
        }

        const srcsetAttrs = ["data-lazy-srcset", "data-srcset", "srcset"];
        for (let i = 0; i < srcsetAttrs.length; i++) {
            const srcset = element.attr(srcsetAttrs[i]);
            if (!srcset) continue;
            const candidates = srcset.split(",");
            if (!candidates.length) continue;
            const candidate = candidates[candidates.length - 1].trim().split(/\s+/)[0];
            if (candidate && !candidate.startsWith("data:")) {
                return this._absolute(candidate);
            }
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

    _readFilters(filters) {
        const result = {
            tag: "",
            genre: "",
            category: "",
            artist: "",
            pairing: "",
            status: "",
            sort: "date"
        };

        if (!filters) return result;
        const items = filters.filters && filters.filters.length !== undefined
            ? filters.filters
            : filters;
        if (!items || items.length === undefined) return result;

        const map = {
            "Tag": "tag",
            "Genre": "genre",
            "Category": "category",
            "Artist": "artist",
            "Pairing": "pairing",
            "Status": "status",
            "Sort": "sort"
        };

        for (let i = 0; i < items.length; i++) {
            const filter = items[i];
            if (!filter || !filter.name || map[filter.name] === undefined) continue;
            const key = map[filter.name];
            let value = filter.state;

            // Mangayomi SelectFilter state is an option index, not its URL value.
            if (filter.type_name === "SelectFilter" || key === "sort") {
                const index = parseInt(value, 10);
                if (filter.values && !isNaN(index) && filter.values[index]) {
                    value = filter.values[index].value;
                }
            }

            if (value === undefined || value === null) continue;
            value = String(value).trim();
            if (!value || value === "0" && key !== "sort") continue;

            // TextFilter expects the site's term slug (not its display label).
            if (key !== "sort") {
                value = value.toLowerCase().replace(/\s+/g, "-");
            }
            result[key] = value;
        }
        return result;
    }

    async _listing(page, sort, query, filters) {
        const base = this.source.baseUrl.replace(/\/$/, "");
        const params = [];

        if (query) {
            params.push("s=" + encodeURIComponent(query));
        }

        if (page > 1) {
            params.push("paged=" + page);
        }

        const selected = filters || {};

        const finalSort = selected.sort || sort || "date";
        params.push("ep_sort=" + encodeURIComponent(finalSort));

        const filterParams = {
            tag: "ep_filter_post_tag",
            genre: "ep_filter_genre",
            category: "ep_filter_category",
            artist: "ep_filter_artist",
            pairing: "ep_filter_pairing",
            status: "ep_filter_status"
        };

        for (const key in filterParams) {
            const value = selected[key];
            if (value && String(value).trim()) {
                params.push(
                    filterParams[key] + "=" +
                    encodeURIComponent(String(value).trim())
                );
            }
        }

        const url = base + "/?" + params.join("&");
        const html = await this._get(url);
        const document = new Document(html);
        const list = this._parseCards(document);

        const nextLink = document.selectFirst("a.next, a[rel='next']");
        const hasNextPage = !!nextLink || list.length >= 20;

        return {
            list: list,
            hasNextPage: hasNextPage && list.length > 0
        };
    }
    
    async getPopular(page) {
        return this._listing(page, "rand", "", null);
    }

    async getLatestUpdates(page) {
        return this._listing(page, "date", "", null);
    }

    async search(query, page, filters) {
        const selected = this._readFilters(filters);

        return this._listing(
            page,
            "date",
            query ? query.trim() : "",
            selected
        );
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
        const imageElements = document.select(
            ".entry-content img, .entry-content picture source, " +
            ".entry-content noscript img, .entry-content figure img, " +
            ".separator img, img[data-srcset], img[data-lazy-srcset]"
        );
        const pages = [];
        const seen = {};

        for (let i = 0; i < imageElements.length; i++) {
            const element = imageElements[i];
            const imageUrl = this._imageFromElement(element);
            if (!imageUrl || seen[imageUrl]) continue;
            if (!/^https?:\/\//i.test(imageUrl)) continue;
            if (/\.(svg|ico)(\?|#|$)/i.test(imageUrl)) continue;

            const width = parseInt(element.attr("width") || "0", 10);
            const height = parseInt(element.attr("height") || "0", 10);
            if ((width > 0 && width < 100) || (height > 0 && height < 100)) continue;

            seen[imageUrl] = true;
            pages.push(imageUrl);
        }

        if (!pages.length) {
            throw new Error("이 페이지에서 만화 이미지를 찾지 못했습니다. 이미지 지연 로딩 또는 사이트 차단 여부를 확인해야 합니다.");
        }
        return pages;
    }


   
    getFilterList() {
        return [
            {
                type_name: "TextFilter",
                name: "Tag",
                state: ""
            },
            {
                type_name: "TextFilter",
                name: "Genre",
                state: ""
            },
            {
                type_name: "TextFilter",
                name: "Category",
                state: ""
            },
            {
                type_name: "TextFilter",
                name: "Artist",
                state: ""
            },
            {
                type_name: "TextFilter",
                name: "Pairing",
                state: ""
            },
            {
                type_name: "TextFilter",
                name: "Status",
                state: ""
            },
            {
                type_name: "SelectFilter",
                name: "Sort",
                state: 0,
                values: [
                    {
                        type_name: "SelectOption",
                        name: "Date",
                        value: "date"
                    },
                    {
                        type_name: "SelectOption",
                        name: "Modified",
                        value: "modified"
                    },
                    {
                        type_name: "SelectOption",
                        name: "Random",
                        value: "rand"
                    }
                ]
            }
        ];
    }
}
