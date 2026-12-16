const mangayomiSources = [{
    id: 1649283718,
    name: "MyReadingManga",
    lang: "all",
    baseUrl: "https://myreadingmanga.info",
    iconUrl: "https://www.google.com/s2/favicons?sz=256&domain=myreadingmanga.info",
    version: "1.5.5",
    sourceCodeLanguage: 1,
    itemType: 0,
    isManga: true,
    isNsfw: true,
    hasCloudflare: true
}];

class DefaultExtension extends MProvider {
    get supportsLatest() { return true; }

    getHeaders(url) {
        const origin = /^https?:\/\/[^/?#]+/i.exec(url || "");
        return {
            "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
            "Referer": origin ? origin[0] + "/" : this.source.baseUrl + "/",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9"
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
        let response;
        try {
            response = await new Client().get(url, this.getHeaders(url));
        } catch (e) {
            throw new Error("MyReadingManga 연결 실패: " + String(e));
        }
        if (!response) throw new Error("MyReadingManga 응답이 없습니다.");

        const status = response.statusCode || 0;
        const body = response.body || "";
        if (status === 403 || status === 503 ||
            /cf-chl-|challenge-platform|Just a moment\.\.\.|Attention Required!|Cloudflare Ray ID/i.test(body)) {
            throw new Error("Cloudflare 인증 또는 요청 차단이 감지되었습니다. Mangayomi에서 사이트 인증을 완료한 뒤 다시 시도하세요.");
        }
        if (status < 200 || status >= 400) {
            // Include the exact failing URL so a remaining pagination issue
            // can be identified without guessing from the visible list.
            throw new Error("MyReadingManga 요청 실패 (HTTP " + status + "): " + url);
        }
        return body;
    }

    _imageFromElement(element) {
        if (!element) return "";
        const attrs = ["data-orig-file", "data-original", "data-lazy-src", "data-src", "data-cfsrc", "src"];
        for (let i = 0; i < attrs.length; i++) {
            const value = element.attr(attrs[i]);
            if (value && value.trim() && !value.trim().startsWith("data:")) return this._absolute(value.trim());
        }
        const srcsetAttrs = ["data-lazy-srcset", "data-srcset", "srcset"];
        for (let i = 0; i < srcsetAttrs.length; i++) {
            const srcset = element.attr(srcsetAttrs[i]);
            if (!srcset) continue;
            const candidates = srcset.split(",");
            const candidate = candidates[candidates.length - 1].trim().split(/\s+/)[0];
            if (candidate && !candidate.startsWith("data:")) return this._absolute(candidate);
        }
        return "";
    }

    _cleanTitle(value) {
        return (value || "").replace(/\[[^\]]*]/g, "").replace(/\s+/g, " ").trim()
            .replace(/\s+\([^)]*\)\s*$/, "").trim();
    }

    _isVideoEntry(element) {
        if (!element) return false;
        const className = (element.attr("class") || "").toLowerCase();
        const classes = className.split(/\s+/).filter(Boolean);

        // MyReadingManga marks video posts with the WordPress taxonomy class
        // "category-video" on the article element. Exclude that taxonomy only;
        // ordinary manga posts may contain words such as "animation" in titles.
        return classes.indexOf("category-video") !== -1 ||
            classes.indexOf("post-format-video") !== -1 ||
            classes.indexOf("format-video") !== -1;
    }

    _parseCards(document) {
        const articles = document.select("article.post, article.entry, article");
        const list = [];
        const seen = {};
        for (let i = 0; i < articles.length; i++) {
            const article = articles[i];
            if (this._isVideoEntry(article)) continue;
            let titleLink = article.selectFirst("h2.entry-title a, .entry-title a, h2 a, h3 a, a[rel='bookmark']");
            if (!titleLink) continue;

            const link = this._absolute(titleLink.attr("href"));
            const name = this._cleanTitle(titleLink.text);
            if (!link || !name || seen[link]) continue;
            seen[link] = true;

            const imageElement = article.selectFirst("a.entry-image-link img, .entry-image img, img");
            list.push({ name: name, link: link, imageUrl: this._imageFromElement(imageElement) });
        }
        return list;
    }

    _pageUrl(path, page, query) {
        const base = this.source.baseUrl.replace(/\/$/, "");
        const currentPage = Math.max(1, Number(page) || 1);
        let route = path || "/";
        if (!route.startsWith("/")) route = "/" + route;

        // WordPress search pages use ?paged=N. Appending /page/N/ to a
        // search URL can produce a 404 on this site's permalink structure.
        if (query) {
            if (!route.endsWith("/")) route += "/";
            return base + route + "?s=" + encodeURIComponent(query) +
                (currentPage > 1 ? "&paged=" + currentPage : "");
        }

        if (currentPage > 1) {
            route = route.replace(/\/$/, "") + "/page/" + currentPage + "/";
        } else if (!route.endsWith("/")) {
            route += "/";
        }
        return base + route;
    }

    async _listing(path, page, query) {
        const cleanQuery = (query || "").trim();
        const currentPage = Math.max(1, Number(page) || 1);
        let route = path || "/";
        if (!route.startsWith("/")) route = "/" + route;
        const cacheKey = route + "|" + cleanQuery;

        // Prefer the site's own rel=next/pagination URL for scroll loading.
        // This avoids assuming that every WordPress archive uses /page/N/.
        if (!this._paginationCache) this._paginationCache = {};
        let url = currentPage > 1 && this._paginationCache[cacheKey + "|" + currentPage]
            ? this._paginationCache[cacheKey + "|" + currentPage]
            : this._pageUrl(route, currentPage, cleanQuery);

        const html = await this._get(url);
        const document = new Document(html);
        const list = this._parseCards(document);

        const next = document.selectFirst(
            ".archive-pagination > ul > li.pagination-next a, " +
            ".archive-pagination .pagination-next a, .pagination-next a, " +
            ".pagination a.next, .nav-links a.next, a.next.page-numbers, " +
            ".page-numbers.next"
        );
        const nextHref = next ? (next.attr("href") || "").trim() : "";
        let nextUrl = "";

        // A disabled WordPress "Next" control can still contain href="#" or
        // point back to the current archive. Neither should enable infinite
        // scrolling or trigger a request for a non-existent page.
        if (nextHref && nextHref !== "#" && !/^javascript:/i.test(nextHref)) {
            nextUrl = this._absolute(nextHref);
        }

        // Reject pagination links that point outside the source domain.
        const baseHost = /^https?:\/\/([^/?#]+)/i.exec(this.source.baseUrl);
        const nextHost = /^https?:\/\/([^/?#]+)/i.exec(nextUrl);
        if (nextHost && baseHost && nextHost[1].toLowerCase() !== baseHost[1].toLowerCase()) {
            nextUrl = "";
        }

        // The next control must lead to a genuinely later page. This also
        // catches themes that leave a stale "Next" href visible on the last
        // page, which otherwise makes Mangayomi show its load-more option
        // after every available work has already been loaded.
        if (nextUrl) {
            const currentUrl = this._absolute(url).replace(/[?#].*$/, "").replace(/\/$/, "");
            const candidateUrl = nextUrl.replace(/[?#].*$/, "").replace(/\/$/, "");
            if (candidateUrl === currentUrl) nextUrl = "";

            const pageMatch = /\/page\/(\d+)\/?(?:[?#].*)?$/i.exec(nextUrl) ||
                /[?&]paged=(\d+)/i.exec(nextUrl);
            if (pageMatch && Number(pageMatch[1]) <= currentPage) nextUrl = "";
        }

        // If numbered pagination is present, it provides a second check for
        // the final page. Only use it when a number beyond the current page
        // is actually present; some layouts show only the current page number.
        let highestPage = 0;
        const numberedLinks = document.select(
            ".archive-pagination a, .pagination a, .page-numbers"
        );
        for (let i = 0; i < numberedLinks.length; i++) {
            const label = (numberedLinks[i].text || "").trim();
            const number = parseInt(label, 10);
            if (!isNaN(number) && number > highestPage) highestPage = number;
        }
        if (nextUrl && highestPage > 0 && highestPage <= currentPage) nextUrl = "";

        const hasNextPage = !!nextUrl && list.length > 0;
        if (hasNextPage) {
            this._paginationCache[cacheKey + "|" + (currentPage + 1)] = nextUrl;
        } else {
            delete this._paginationCache[cacheKey + "|" + (currentPage + 1)];
        }

        return { list: list, hasNextPage: hasNextPage };
    }

    _parsePopular(document) {
        // Popular's Trending Now list uses WordPress Popular Posts markup,
        // not the article.post cards used by ordinary archive pages.
        const list = [];
        const seen = {};
        const trending = document.selectFirst(".entry-content .trending");
        if (!trending) return list;
        const items = trending.select("ul.wpp-list li");
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (this._isVideoEntry(item)) continue;
            const titleLink = item.selectFirst("a.wpp-post-title");
            if (!titleLink) continue;
            const link = this._absolute(titleLink.attr("href"));
            const name = this._cleanTitle(titleLink.text);
            if (!link || !name || seen[link]) continue;
            seen[link] = true;
            const imageElement = item.selectFirst("img.wpp-thumbnail, img");
            list.push({
                name: name,
                link: link,
                imageUrl: this._imageFromElement(imageElement)
            });
        }
        return list;
    }

    async getPopular(page) {
        // /popular/ is a static page with one Trending Now list, not an archive.
        if (page > 1) return { list: [], hasNextPage: false };
        const html = await this._get(this._absolute("/popular/"));
        const document = new Document(html);
        return { list: this._parsePopular(document), hasNextPage: false };
    }

    async getLatestUpdates(page) {
        // Keep the latest route that was confirmed working in the user's app.
        return this._listing("/", page, "");
    }

    _filterItems(filters) {
        if (!filters) return [];
        if (filters.filters && filters.filters.length !== undefined) {
            return filters.filters;
        }
        return filters;
    }

    _selectedFilter(filters, name) {
        const items = this._filterItems(filters);
        for (let i = 0; i < items.length; i++) {
            const filter = items[i];
            if (!filter || filter.name !== name) continue;
            if (typeof filter.state === "string") return filter.state.trim();
            const index = parseInt(filter.state, 10);
            if (!isNaN(index) && filter.values && filter.values[index]) {
                return String(filter.values[index].value || "").trim();
            }
        }
        return "";
    }

    _archiveSlug(value) {
        if (!value) return "";
        let input = String(value).trim();
        if (!input) return "";
        const urlMatch = /https?:\/\/[^/]+\/(.*?)(?:[?#].*)?$/.exec(input);
        if (urlMatch) input = urlMatch[1];
        input = input.replace(/^\/+|\/+$/g, "");
        input = input.replace(/^tag\//i, "");
        input = input.replace(/^artist\//i, "");
        input = input.replace(/\/page\/\d+$/i, "");
        return input.replace(/\s+/g, "-").toLowerCase();
    }

    async search(query, page, filters) {
        const tag = this._selectedFilter(filters, "Tag");
        const category = this._selectedFilter(filters, "Category");
        const artist = this._selectedFilter(filters, "Artist");

        // MyReadingManga archive URL patterns:
        // tag: /tag/{slug}/ ; category: /{slug}/ ; artist: /artist/{slug}/
        let path = "/";
        if (artist) {
            const slug = this._archiveSlug(artist);
            if (slug) path = "/artist/" + slug + "/";
        } else if (category) {
            const slug = this._archiveSlug(category);
            if (slug) path = "/" + slug + "/";
        } else if (tag) {
            const slug = this._archiveSlug(tag);
            if (slug) path = "/tag/" + slug + "/";
        }
        return this._listing(path, page, query ? query.trim() : "");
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
                const value = paragraphs[i].text.trim();
                if (value && value.length > 20 && descriptionParts.indexOf(value) < 0) {
                    descriptionParts.push(value);
                }
            }
        }

        const genres = [];
        const genreLinks = document.select(
            ".entry-header p a, .entry-terms a, .entry-tags a, a[rel='tag'], span.entry-categories a"
        );
        for (let i = 0; i < genreLinks.length; i++) {
            const value = genreLinks[i].text.trim();
            if (value && genres.indexOf(value) < 0) genres.push(value);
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

        const canonicalElement = document.selectFirst("link[rel='canonical']");
        const canonical = canonicalElement && canonicalElement.attr("href")
            ? this._absolute(canonicalElement.attr("href")) : this._absolute(url);

        const chapters = [{ name: "Part 1", url: canonical, dateUpload: null, scanlator: null }];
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
            genre: genres,
            status: status,
            chapters: chapters
        };
    }

    async getPageList(url) {
        const html = await this._get(this._absolute(url));
        const document = new Document(html);
        const imageElements = document.select(
            ".entry-content img, .entry-content picture source, .entry-content noscript img, " +
            ".entry-content figure img, .separator img, img[data-srcset], img[data-lazy-srcset]"
        );
        const pages = [];
        const seen = {};
        for (let i = 0; i < imageElements.length; i++) {
            const element = imageElements[i];
            const imageUrl = this._imageFromElement(element);
            if (!imageUrl || seen[imageUrl] || !/^https?:\/\//i.test(imageUrl)) continue;
            if (/\.(svg|ico)(\?|#|$)/i.test(imageUrl)) continue;
            const width = parseInt(element.attr("width") || "0", 10);
            const height = parseInt(element.attr("height") || "0", 10);
            if ((width > 0 && width < 100) || (height > 0 && height < 100)) continue;
            seen[imageUrl] = true;
            pages.push(imageUrl);
        }
        if (!pages.length) throw new Error("이 페이지에서 만화 이미지를 찾지 못했습니다.");
        return pages;
    }

    getFilterList() {
        // Tag options are taken from the supplied /tags/ map HTML.
        // Category and Artist use text input: their archive slugs cannot
        // reliably be reconstructed from display names alone.
        return [
            {
                type_name: "SelectFilter",
                name: "Tag",
                state: 0,
                values: [
                    { type_name: "SelectOption", name: "All tags", value: "" },
                    { type_name: "SelectOption", name: "❄️ Christmas", value: "christmas" },
                    { type_name: "SelectOption", name: "🤖 AI generated", value: "ai-generate" },
                    { type_name: "SelectOption", name: "👻 Halloween", value: "halloween" },
                    { type_name: "SelectOption", name: "🎆 New Year", value: "new-year" },
                    { type_name: "SelectOption", name: "💘 Valentine", value: "valentine" },
                    { type_name: "SelectOption", name: "adult baby/ ABDL", value: "adult-baby" },
                    { type_name: "SelectOption", name: "Age Gap", value: "age-gap" },
                    { type_name: "SelectOption", name: "Ahegao", value: "ahegao" },
                    { type_name: "SelectOption", name: "Amputee", value: "amputee" },
                    { type_name: "SelectOption", name: "Android", value: "android" },
                    { type_name: "SelectOption", name: "Angel", value: "angel" },
                    { type_name: "SelectOption", name: "Animal Characteristic", value: "animal-characteristic" },
                    { type_name: "SelectOption", name: "Anime/ Animation", value: "anime" },
                    { type_name: "SelectOption", name: "Apocalypse", value: "apocalypse" },
                    { type_name: "SelectOption", name: "Aquaman", value: "aquaman" },
                    { type_name: "SelectOption", name: "Arabian", value: "arabian" },
                    { type_name: "SelectOption", name: "Armpit licking", value: "armpit-licking" },
                    { type_name: "SelectOption", name: "AssPlay", value: "assplay" },
                    { type_name: "SelectOption", name: "Bald", value: "bald" },
                    { type_name: "SelectOption", name: "Bathroom", value: "bathroom-sex" },
                    { type_name: "SelectOption", name: "Batman", value: "batman" },
                    { type_name: "SelectOption", name: "BDSM", value: "bdsm" },
                    { type_name: "SelectOption", name: "Beastality", value: "beastality" },
                    { type_name: "SelectOption", name: "Belly Inflation", value: "belly-inflation" },
                    { type_name: "SelectOption", name: "Big ass", value: "big-ass" },
                    { type_name: "SelectOption", name: "Big Balls", value: "big-balls" },
                    { type_name: "SelectOption", name: "Big Breasts", value: "big-breasts" },
                    { type_name: "SelectOption", name: "Big Nipples", value: "big-nipples" },
                    { type_name: "SelectOption", name: "Big Penis", value: "big-penis" },
                    { type_name: "SelectOption", name: "Bisexual", value: "bisexual" },
                    { type_name: "SelectOption", name: "Blackmail", value: "blackmail" },
                    { type_name: "SelectOption", name: "Blindfold", value: "blindfold" },
                    { type_name: "SelectOption", name: "Blood", value: "blood" },
                    { type_name: "SelectOption", name: "Blowjob", value: "blowjob" },
                    { type_name: "SelectOption", name: "Bodysuit", value: "bodysuit" },
                    { type_name: "SelectOption", name: "Bondage", value: "bondage" },
                    { type_name: "SelectOption", name: "Brain Fuck", value: "brain-fuck" },
                    { type_name: "SelectOption", name: "Breast expansion", value: "breast-expansion" },
                    { type_name: "SelectOption", name: "Bromance", value: "bromance" },
                    { type_name: "SelectOption", name: "Brother", value: "brother" },
                    { type_name: "SelectOption", name: "Bullying", value: "loving-bully" },
                    { type_name: "SelectOption", name: "Buried penis", value: "buried-penis" },
                    { type_name: "SelectOption", name: "Business suit", value: "business-suit" },
                    { type_name: "SelectOption", name: "Butler", value: "butler" },
                    { type_name: "SelectOption", name: "Cannibalism", value: "cannibalism" },
                    { type_name: "SelectOption", name: "Captain America", value: "captain-america" },
                    { type_name: "SelectOption", name: "Car Sex", value: "car-sex" },
                    { type_name: "SelectOption", name: "Chastity Belt", value: "chastity-belt" },
                    { type_name: "SelectOption", name: "Chibi", value: "chibi" },
                    { type_name: "SelectOption", name: "Chubby/ Fat", value: "chubby" },
                    { type_name: "SelectOption", name: "Cock and ball torture (CBT)", value: "cock-and-ball-torture-cbt" },
                    { type_name: "SelectOption", name: "Cock ring", value: "cock-ring" },
                    { type_name: "SelectOption", name: "Collar", value: "collar" },
                    { type_name: "SelectOption", name: "Coming-of-age", value: "coming-of-age" },
                    { type_name: "SelectOption", name: "Condom", value: "condom" },
                    { type_name: "SelectOption", name: "Cousin", value: "cousin" },
                    { type_name: "SelectOption", name: "Cross-dressing", value: "cross-dressing" },
                    { type_name: "SelectOption", name: "Cuntboy", value: "cuntboy" },
                    { type_name: "SelectOption", name: "Dark skin", value: "dark-skin" },
                    { type_name: "SelectOption", name: "Dating Show", value: "dating-show" },
                    { type_name: "SelectOption", name: "Deepthroat", value: "deepthroat" },
                    { type_name: "SelectOption", name: "Delinquent", value: "delinquent" },
                    { type_name: "SelectOption", name: "Demon", value: "demon" },
                    { type_name: "SelectOption", name: "Detective", value: "detective" },
                    { type_name: "SelectOption", name: "DILF", value: "dilf" },
                    { type_name: "SelectOption", name: "Disney", value: "disney" },
                    { type_name: "SelectOption", name: "docking", value: "docking" },
                    { type_name: "SelectOption", name: "Double Blowjob", value: "double-blowjob" },
                    { type_name: "SelectOption", name: "Double Penetration", value: "double-penetration" },
                    { type_name: "SelectOption", name: "Double penis", value: "diphallia-double-penis" },
                    { type_name: "SelectOption", name: "Dragon", value: "dragon" },
                    { type_name: "SelectOption", name: "Drug", value: "drugged" },
                    { type_name: "SelectOption", name: "Drunk", value: "drunk" },
                    { type_name: "SelectOption", name: "Dry orgasm", value: "dry-orgasm" },
                    { type_name: "SelectOption", name: "Dubbed In English", value: "dubbed-in-english" },
                    { type_name: "SelectOption", name: "Eggs", value: "eggs" },
                    { type_name: "SelectOption", name: "Egypt", value: "egypt" },
                    { type_name: "SelectOption", name: "Elf", value: "elf" },
                    { type_name: "SelectOption", name: "Enema", value: "enema" },
                    { type_name: "SelectOption", name: "Fairy Tale", value: "fairytail" },
                    { type_name: "SelectOption", name: "Fart", value: "fart" },
                    { type_name: "SelectOption", name: "Father", value: "father" },
                    { type_name: "SelectOption", name: "Female Futanari", value: "futanari" },
                    { type_name: "SelectOption", name: "Femboy", value: "femboy" },
                    { type_name: "SelectOption", name: "Filming", value: "filming" },
                    { type_name: "SelectOption", name: "Fisting", value: "fisting" },
                    { type_name: "SelectOption", name: "Foot fetish", value: "foot-fetish" },
                    { type_name: "SelectOption", name: "Footjob", value: "footjob" },
                    { type_name: "SelectOption", name: "Frottage", value: "frottage" },
                    { type_name: "SelectOption", name: "Fudanshi", value: "fudanshi" },
                    { type_name: "SelectOption", name: "Fujoshi", value: "fujoshi" },
                    { type_name: "SelectOption", name: "Full Color", value: "full-color" },
                    { type_name: "SelectOption", name: "Fundoshi", value: "fundoshi" },
                    { type_name: "SelectOption", name: "GangRape", value: "gangrape" },
                    { type_name: "SelectOption", name: "Gay adoption", value: "gay-adoption" },
                    { type_name: "SelectOption", name: "Gay Marriage", value: "gay-marriage" },
                    { type_name: "SelectOption", name: "Gay Porn with Plot", value: "gay-porn-with-plot" },
                    { type_name: "SelectOption", name: "Gay Short Films", value: "short-films" },
                    { type_name: "SelectOption", name: "Gender Bender", value: "gender-bender" },
                    { type_name: "SelectOption", name: "Ghost", value: "ghost" },
                    { type_name: "SelectOption", name: "Giant", value: "giant" },
                    { type_name: "SelectOption", name: "GIF", value: "gif" },
                    { type_name: "SelectOption", name: "Glasses", value: "glasses" },
                    { type_name: "SelectOption", name: "Glory hole", value: "glory-hole" },
                    { type_name: "SelectOption", name: "Goblin", value: "goblin" },
                    { type_name: "SelectOption", name: "Green Lantern", value: "green-lantern" },
                    { type_name: "SelectOption", name: "Group", value: "group-sex" },
                    { type_name: "SelectOption", name: "Guro/ Gore", value: "guro" },
                    { type_name: "SelectOption", name: "Gym", value: "gym" },
                    { type_name: "SelectOption", name: "Hairy", value: "hairy" },
                    { type_name: "SelectOption", name: "Handjob", value: "handjobs" },
                    { type_name: "SelectOption", name: "Hardcore", value: "hardcore" },
                    { type_name: "SelectOption", name: "Hidden Sex", value: "hidden" },
                    { type_name: "SelectOption", name: "HIV/ AIDS", value: "hiv-aids" },
                    { type_name: "SelectOption", name: "Huge Penis", value: "huge-penis" },
                    { type_name: "SelectOption", name: "Human pet", value: "human-pet" },
                    { type_name: "SelectOption", name: "Hypnosis/ Mind Control", value: "hypnosis" },
                    { type_name: "SelectOption", name: "Incest", value: "incest" },
                    { type_name: "SelectOption", name: "Incubus", value: "incubus" },
                    { type_name: "SelectOption", name: "Insect", value: "insect" },
                    { type_name: "SelectOption", name: "Isekai", value: "isekai" },
                    { type_name: "SelectOption", name: "Justice League", value: "justice-league" },
                    { type_name: "SelectOption", name: "Kimono", value: "kimono" },
                    { type_name: "SelectOption", name: "Kissing", value: "kissing" },
                    { type_name: "SelectOption", name: "Lesbian Character", value: "lesbian-character" },
                    { type_name: "SelectOption", name: "LGBT Parent", value: "lgbt-parent" },
                    { type_name: "SelectOption", name: "Lifetime", value: "lifetime" },
                    { type_name: "SelectOption", name: "Live Action", value: "live-action" },
                    { type_name: "SelectOption", name: "Live streaming", value: "live-streaming" },
                    { type_name: "SelectOption", name: "Long Penis", value: "long-penis" },
                    { type_name: "SelectOption", name: "Love Triangle", value: "love-triangle" },
                    { type_name: "SelectOption", name: "Mafia/ Yakuza", value: "mafia" },
                    { type_name: "SelectOption", name: "Maid", value: "maid" },
                    { type_name: "SelectOption", name: "Male Futanari", value: "male-futanari" },
                    { type_name: "SelectOption", name: "Male Lactation", value: "male-lactation" },
                    { type_name: "SelectOption", name: "Manly Gay Couple", value: "manly-gay-couple" },
                    { type_name: "SelectOption", name: "Maskman", value: "maskman" },
                    { type_name: "SelectOption", name: "Massage", value: "massage" },
                    { type_name: "SelectOption", name: "Masturbation", value: "masturbation" },
                    { type_name: "SelectOption", name: "Merman", value: "merman" },
                    { type_name: "SelectOption", name: "Mind break", value: "mind-break" },
                    { type_name: "SelectOption", name: "MiniGuy", value: "miniguy" },
                    { type_name: "SelectOption", name: "Mobster", value: "mobster" },
                    { type_name: "SelectOption", name: "Monster", value: "monster" },
                    { type_name: "SelectOption", name: "Movie", value: "movie" },
                    { type_name: "SelectOption", name: "Muscle growth", value: "muscle-growth" },
                    { type_name: "SelectOption", name: "Muscular Bottom", value: "muscular-bottom" },
                    { type_name: "SelectOption", name: "Necrophilia", value: "necrophilia" },
                    { type_name: "SelectOption", name: "Ninja", value: "ninja" },
                    { type_name: "SelectOption", name: "Nipple clamp", value: "nipple-clamp" },
                    { type_name: "SelectOption", name: "Nipple Fuck", value: "nipple-fuck" },
                    { type_name: "SelectOption", name: "Nipple play", value: "nipple-play" },
                    { type_name: "SelectOption", name: "NTR/ Adultery", value: "netorare" },
                    { type_name: "SelectOption", name: "Nun", value: "nun" },
                    { type_name: "SelectOption", name: "Office Worker", value: "office-worker" },
                    { type_name: "SelectOption", name: "Old man", value: "old-man" },
                    { type_name: "SelectOption", name: "Onahole", value: "onahole" },
                    { type_name: "SelectOption", name: "Onsen", value: "onsen" },
                    { type_name: "SelectOption", name: "Orc", value: "orc" },
                    { type_name: "SelectOption", name: "Outdoor", value: "outdoor" },
                    { type_name: "SelectOption", name: "Phone sex", value: "phone-sex" },
                    { type_name: "SelectOption", name: "Piercing", value: "piercing" },
                    { type_name: "SelectOption", name: "Pilot", value: "pilot" },
                    { type_name: "SelectOption", name: "Piss/ urination", value: "urination" },
                    { type_name: "SelectOption", name: "Policeman", value: "policeman" },
                    { type_name: "SelectOption", name: "Political", value: "political" },
                    { type_name: "SelectOption", name: "Pregnancy", value: "mpregmale-pregnancy" },
                    { type_name: "SelectOption", name: "Priest", value: "priest" },
                    { type_name: "SelectOption", name: "Prison", value: "prison" },
                    { type_name: "SelectOption", name: "Prostate play", value: "prostate-massage" },
                    { type_name: "SelectOption", name: "Prostitution", value: "prostitution" },
                    { type_name: "SelectOption", name: "Public bath", value: "public-bath" },
                    { type_name: "SelectOption", name: "Public Sex/ Exhibitionism", value: "outdoor-sex" },
                    { type_name: "SelectOption", name: "Rape", value: "rape" },
                    { type_name: "SelectOption", name: "Rape play", value: "rape-play" },
                    { type_name: "SelectOption", name: "Reincarnation", value: "reincarnation" },
                    { type_name: "SelectOption", name: "Revenge", value: "revenge" },
                    { type_name: "SelectOption", name: "Reversible", value: "reversible-couple" },
                    { type_name: "SelectOption", name: "Rimjob", value: "butt-licking" },
                    { type_name: "SelectOption", name: "Robot", value: "robot" },
                    { type_name: "SelectOption", name: "Sandwich", value: "sandwich" },
                    { type_name: "SelectOption", name: "Sauna", value: "sauna" },
                    { type_name: "SelectOption", name: "Scat", value: "scat" },
                    { type_name: "SelectOption", name: "Selfcest", value: "selfcest" },
                    { type_name: "SelectOption", name: "sex room", value: "sex-room" },
                    { type_name: "SelectOption", name: "Sex toy", value: "sex-toy" },
                    { type_name: "SelectOption", name: "Shaved head", value: "shaved-head" },
                    { type_name: "SelectOption", name: "Shaving", value: "shaving" },
                    { type_name: "SelectOption", name: "Size difference", value: "size-difference" },
                    { type_name: "SelectOption", name: "Slave", value: "master-slave" },
                    { type_name: "SelectOption", name: "Sleeping", value: "somnophilia" },
                    { type_name: "SelectOption", name: "Slime", value: "slime" },
                    { type_name: "SelectOption", name: "small penis", value: "small-penis" },
                    { type_name: "SelectOption", name: "Small Top", value: "small-top" },
                    { type_name: "SelectOption", name: "Smegma", value: "smegma" },
                    { type_name: "SelectOption", name: "smell fetish", value: "smell-fetish" },
                    { type_name: "SelectOption", name: "snuff/ death", value: "snuff-death" },
                    { type_name: "SelectOption", name: "Soldier", value: "soldiers" },
                    { type_name: "SelectOption", name: "Spanking", value: "spanking" },
                    { type_name: "SelectOption", name: "Stockholm syndrome", value: "stockholm-syndrome" },
                    { type_name: "SelectOption", name: "Straight Seme/ Uke", value: "straight-seme" },
                    { type_name: "SelectOption", name: "Stuck in wall", value: "stuck-in-wall" },
                    { type_name: "SelectOption", name: "Suicide", value: "suicide" },
                    { type_name: "SelectOption", name: "SuperHero", value: "superhero" },
                    { type_name: "SelectOption", name: "Superman", value: "superman" },
                    { type_name: "SelectOption", name: "Swimsuit", value: "swimsuit" },
                    { type_name: "SelectOption", name: "Taiwan", value: "taiwan" },
                    { type_name: "SelectOption", name: "Tall Man", value: "tall-man" },
                    { type_name: "SelectOption", name: "Tattoo", value: "tattoo" },
                    { type_name: "SelectOption", name: "Teacher", value: "teacher" },
                    { type_name: "SelectOption", name: "Teen Titans", value: "teen-titans" },
                    { type_name: "SelectOption", name: "Tentacle", value: "tentacle" },
                    { type_name: "SelectOption", name: "the Flash", value: "the-flash" },
                    { type_name: "SelectOption", name: "Thigh Job", value: "interfemoral-sex" },
                    { type_name: "SelectOption", name: "Threesome", value: "threesome-yaoi" },
                    { type_name: "SelectOption", name: "Tickling", value: "tickling" },
                    { type_name: "SelectOption", name: "Time stop", value: "time-stop" },
                    { type_name: "SelectOption", name: "Time travel", value: "time-travel" },
                    { type_name: "SelectOption", name: "Toilet", value: "toilet" },
                    { type_name: "SelectOption", name: "Torture", value: "torture" },
                    { type_name: "SelectOption", name: "Train", value: "train-molester" },
                    { type_name: "SelectOption", name: "Transformation", value: "transformation" },
                    { type_name: "SelectOption", name: "Trapped", value: "trapped" },
                    { type_name: "SelectOption", name: "Triple Penetration", value: "triple-penetration" },
                    { type_name: "SelectOption", name: "true story", value: "true-story" },
                    { type_name: "SelectOption", name: "TV Series", value: "tv-series" },
                    { type_name: "SelectOption", name: "Twins", value: "twins" },
                    { type_name: "SelectOption", name: "Twist Ending", value: "twist-ending" },
                    { type_name: "SelectOption", name: "Uncensored", value: "uncensored" },
                    { type_name: "SelectOption", name: "Uncle", value: "uncle" },
                    { type_name: "SelectOption", name: "Urethra Insertion", value: "urethra-insertion" },
                    { type_name: "SelectOption", name: "Vampire", value: "vampire" },
                    { type_name: "SelectOption", name: "Violence", value: "violence" },
                    { type_name: "SelectOption", name: "Vomit", value: "vomit" },
                    { type_name: "SelectOption", name: "Vore", value: "vore" },
                    { type_name: "SelectOption", name: "Voyeurism", value: "voyeurism" },
                    { type_name: "SelectOption", name: "VR", value: "vr" },
                    { type_name: "SelectOption", name: "Werewolf", value: "werewolf" },
                    { type_name: "SelectOption", name: "Western", value: "western" },
                    { type_name: "SelectOption", name: "Whip", value: "whip-2" },
                    { type_name: "SelectOption", name: "Wholesome", value: "wholesome" },
                    { type_name: "SelectOption", name: "Womb tattoo", value: "womb-tattoo" },
                    { type_name: "SelectOption", name: "Wrestling", value: "wrestling" },
                    { type_name: "SelectOption", name: "X-ray", value: "x-ray" },
                    { type_name: "SelectOption", name: "Young Justice", value: "young-justice" },
                    { type_name: "SelectOption", name: "Zombie", value: "zombie" }
                ]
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
            }
        ];
    }
}
