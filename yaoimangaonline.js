const mangayomiSources = [{
    id: 1649283717,
    name: "YaoiMangaOnline",
    lang: "en",
    baseUrl: "https://yaoimangaonline.com",
    iconUrl: "",
    version: "1.0.1",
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
            throw new Error("YaoiMangaOnline 요청 실패 (HTTP " + (response ? response.statusCode : "unknown") + ")");
        }
        return response.body || "";
    }

    async _json(url) {
        const body = await this._get(url);
        try {
            return JSON.parse(body);
        } catch (_) {
            throw new Error("사이트 API 응답을 읽을 수 없습니다.");
        }
    }

    async _categoryId(slug) {
        const categories = await this._json(this.source.baseUrl + "/wp-json/wp/v2/categories?slug=" + encodeURIComponent(slug));
        if (!categories || !categories.length || !categories[0].id) {
            throw new Error("Yaoi Webtoons 카테고리를 찾을 수 없습니다.");
        }
        return categories[0].id;
    }

    _postCard(post) {
        let image = "";
        try {
            image = post._embedded["wp:featuredmedia"][0].source_url || "";
        } catch (_) {}
        if (!image && post.jetpack_featured_media_url) image = post.jetpack_featured_media_url;
        const name = post.title && post.title.rendered ? post.title.rendered : "";
        const link = post.link || "";
        if (!name || !link) return null;
        const doc = new Document("<div>" + name + "</div>");
        return { name: doc.selectFirst("div").text, link: link, imageUrl: image };
    }

    async _posts(page, searchQuery, latestOnly) {
        const perPage = 20;
        let endpoint = this.source.baseUrl + "/wp-json/wp/v2/posts?per_page=" + perPage + "&page=" + page + "&_embed=1";
        if (searchQuery) {
            endpoint += "&search=" + encodeURIComponent(searchQuery);
        } else {
            const categoryId = await this._categoryId("yaoi-webtoons");
            endpoint += "&categories=" + categoryId + "&orderby=" + (latestOnly ? "modified" : "date") + "&order=desc";
        }
        const response = await new Client().get(endpoint, this.getHeaders(endpoint));
        if (!response || response.statusCode < 200 || response.statusCode >= 400) {
            if (response && response.statusCode === 400) return { list: [], hasNextPage: false };
            throw new Error("목록을 불러오지 못했습니다 (HTTP " + (response ? response.statusCode : "unknown") + ")");
        }
        let posts;
        try { posts = JSON.parse(response.body || "[]"); }
        catch (_) { throw new Error("목록 API 응답을 해석할 수 없습니다."); }
        const list = [];
        for (let i = 0; i < posts.length; i++) {
            const card = this._postCard(posts[i]);
            if (card) list.push(card);
        }
        const totalPages = Number(response.headers && (response.headers["x-wp-totalpages"] || response.headers["X-WP-TotalPages"] || 0));
        return { list: list, hasNextPage: totalPages ? page < totalPages : posts.length === perPage };
    }

    async getPopular(page) {
        // WordPress REST API exposes date/modified ordering, but no confirmed popularity metric.
        return this._posts(page, "", false);
    }

    async getLatestUpdates(page) {
        return this._posts(page, "", true);
    }

    async search(query, page, filters) {
        if (!query || !query.trim()) return this._posts(page, "", true);
        return this._posts(page, query.trim(), false);
    }

    async getDetail(url) {
        const html = await this._get(this._absolute(url));
        const doc = new Document(html);
        const titleEl = doc.selectFirst("article .entry-title");
        const name = titleEl ? titleEl.text.trim() : "";
        if (!name) throw new Error("작품 제목을 찾을 수 없습니다.");

        const coverEl = doc.selectFirst("article .herald-post-thumbnail-single img");
        const imageUrl = coverEl ? this._absolute(coverEl.attr("src") || coverEl.attr("data-src")) : "";
        const content = doc.selectFirst("article .entry-content");
        let description = "";
        if (content) {
            const paragraphs = content.select("p");
            for (let i = 0; i < paragraphs.length; i++) {
                const text = paragraphs[i].text.trim();
                if (text.length > 160) { description = text; break; }
            }
        }

        const article = doc.selectFirst("article");
        const articleClass = article ? article.attr("class") : "";
        const genre = [];
        const classNames = articleClass.split(/\s+/);
        for (let i = 0; i < classNames.length; i++) {
            if (classNames[i].indexOf("tag-") === 0) {
                genre.push(classNames[i].substring(4).replace(/-yaoi$/, "").replace(/-/g, " "));
            }
        }

        let author = "";
        const authorLinks = doc.select('article .meta-category a[href*="/mangaka/"]');
        if (authorLinks.length) author = authorLinks[0].text.trim();

        let status = 5;
        const categoryLinks = doc.select("article .meta-category a");
        for (let i = 0; i < categoryLinks.length; i++) {
            const label = categoryLinks[i].text.trim().toLowerCase();
            if (label === "ongoing") status = 0;
            else if (label === "completed") status = 1;
            else if (label === "hiatus") status = 2;
        }
       
        let canonical = this._absolute(url);
        const canonicalEl = doc.selectFirst('link[rel="canonical"]');
        if (canonicalEl && canonicalEl.attr("href")) {
            canonical = this._absolute(canonicalEl.attr("href"));
        }

        const chapters = [];
        const seenChapters = {};

        const chapterLinks = doc.select(
            ".mpp-toc-container .mpp-toc a"
        );

        for (let i = 0; i < chapterLinks.length; i++) {
            const chapterName = chapterLinks[i].text.trim();
            const chapterUrl = this._absolute(
                chapterLinks[i].attr("href")
            );

            if (
                chapterName &&
                chapterUrl &&
                !seenChapters[chapterUrl]
            ) {
                seenChapters[chapterUrl] = true;
                chapters.push({
                    name: chapterName,
                    url: chapterUrl,
                    dateUpload: null,
                    scanlator: null
                });
            }
        }

        // 목차가 없는 단일 회차 작품은 현재 작품 페이지를 회차로 등록
        if (chapters.length === 0 && canonical) {
            chapters.push({
                name: name || "Chapter 1",
                url: canonical,
                dateUpload: null,
                scanlator: null
            });
        }

        return {
            name: name,
            link: canonical,
            imageUrl: imageUrl,
            description: description,
            author: author,
            artist: author,
            genre: genre,
            status: status,
            chapters: chapters
        };
    }

    async getPageList(url) {
        const html = await this._get(this._absolute(url));
        const doc = new Document(html);
        const images = doc.select("article .entry-content img");
        const pages = [];
        const seen = {};
        for (let i = 0; i < images.length; i++) {
            let src = images[i].attr("src") || images[i].attr("data-src") || images[i].attr("data-lazy-src");
            src = this._absolute(src);
            if (!src || src.indexOf("/wp-content/uploads/") < 0 || seen[src]) continue;
            seen[src] = true;
            pages.push(src);
        }
        if (!pages.length) throw new Error("이 페이지에서 만화 이미지를 찾지 못했습니다.");
        return pages;
    }
}
