/**
 * 河南广播电视台（大象新闻）XPTV 插件 V20261205b
 *
 * 数据源（大象新闻公开接口，仅处理官方免费内容）：
 *  - 推荐：pubmod /mobile/cms/origins?channelId=1563699230823424002（全站聚合）
 *  - 河南新闻联播：web 栏目页 www.hntv.tv/hnxwlb/page/<n>/48 服务端渲染
 *  - 中国节日：官方大象号 1413156608060596224 的 articleType=11 奇妙游/春晚合集
 *  - 中国节气：官方大象号 1413156607494365184 的 articleType=11《不一样的中国节气》
 *  - 王牌栏目：CMS channelId=1876440581130223617（梨园春/百姓调解/百姓315 ...）
 *
 * 核心取流（关键突破）：
 *  articleType=11 是「视频专辑」页。share.hntv.tv/news/11/<id> 的
 *  __NEXT_DATA__.article.videosDTO.list[].videoAlbumDTO.episodeList[] 内嵌了
 *  完整剧集直链（url=mp4/m3u8），并有 episodeTagDTOList[].episodeDTOList[]
 *  子分组（如「纯享版」片段）。无需任何签名/额外接口，实测 HTTP 206 Range 可拉。
 *  这正是用户所说「中国节日只有片段」的片段来源。
 *
 * 播放源均为官方 CDN 直连（new-file.hntv.tv / media2.hndt.com / media2.hntv.tv），
 * 无签名、无鉴权，设备端可直接播放。
 *
 * 合规：仅用于授权范围内的协议还原与个人学习，仅处理官方免费公开内容。
 */

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const UA_MEDIA = 'AppleCoreMedia/1.0.0.22F76 (iPhone; U; CPU OS 18_5 like Mac OS X; zh_cn)';
const CMS = 'https://pubmod.hntv.tv';
const DXNUM = 'https://dxnum.hntv.tv';
const WEB = 'https://www.hntv.tv';
const SHARE = 'https://share.hntv.tv';
const PAGE_SIZE = 36;

// 官方大象号 ID（articleType=11 专辑入口）
const DX_FESTIVAL = '1413156608060596224';  // 中国节日（奇妙游/春晚合集）
const DX_SOLARTERM = '1413156607494365184'; // 中国节气（不一样的中国节气）
const CH_WANGBAI = '1876440581130223617';   // 王牌栏目频道
const CH_ORIGINS = '1563699230823424002';   // 推荐（全站聚合）
const HNXWLB_CID = '1274969872668954624';   // 河南新闻联播频道（备用）

// 中国节日/节气筛选关键词（从大象号合集里分）
const FESTIVAL_KW = /奇妙游|春晚|文化节|大联欢|杂技|红星|国宝|节|晚会/i;
const SOLARTERM_KW = /节气|霜降|立秋|立冬|冬至|夏至|春分|秋分|白露|寒露|小雪|大雪|惊蛰|谷雨|芒种|处暑/i;

let appConfig = {
    ver: 4,
    title: '河南广播电视台',
    site: 'https://www.hntv.tv',
    tabs: [
        { name: '推荐', ext: { src: 'tuijian' },ui:1},
        { name: '河南新闻联播', ext: { src: 'hnxwlb' },ui:1},
        { name: '中国节日', ext: { src: 'festival' },ui:1},
        { name: '中国节气', ext: { src: 'solarterm' },ui:1},
        { name: '王牌栏目', ext: { src: 'wangpai' },ui:1},
    ],
};

async function getConfig() { return JSON.stringify(appConfig); }

function safeJson(s, fb) {
    try {
        if (typeof s === 'object' && s !== null) return s;
        return JSON.parse(s);
    } catch (e) { return fb === undefined ? {} : fb; }
}
function absUrl(u) {
    u = String(u || '').trim();
    if (u.indexOf('//') === 0) return 'https:' + u;
    if (u.indexOf('http') === 0) return u;
    return WEB + (u.indexOf('/') === 0 ? u : '/' + u);
}

// 通用封面提取：兼容 CMS 的 coverImagesList 与大象号 search 的 coverImageList/coverImages
function pickPic(item) {
    if (!item) return '';
    let arr = item.coverImagesList || item.coverImageList || [];
    // coverImages 有时是 JSON 字符串
    if (!arr.length && typeof item.coverImages === 'string') {
        arr = safeJson(item.coverImages, []) || [];
    } else if (!arr.length && Array.isArray(item.coverImages)) {
        arr = item.coverImages;
    }
    const c = (arr.find(x => x && x.coverBool) || arr[0] || {});
    let u = c.url || '';
    if (!u) u = item.dxnumIconUrl || item.thumbnail || item.cover || '';
    return absUrl(u);
}

// 从 share 页 __NEXT_DATA__ 取 article
async function fetchArticle(id, type) {
    const url = SHARE + '/news/' + (type || 11) + '/' + id;
    const res = await $fetch.get(url, { headers: { 'User-Agent': UA } });
    const html = typeof res.data === 'string' ? res.data : '';
    const m = html.match(/id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) return null;
    const d = safeJson(m[1], {});
    try { return d.props.pageProps.article || null; } catch (e) { return null; }
}

// 把 episode 对象转成 track
function epToTrack(e) {
    if (!e) return null;
    const url = e.url || '';
    if (!url || (!url.includes('.mp4') && !url.includes('.m3u8'))) return null;
    return {
        name: e.videoTitle || e.episodeId || '视频',
        url: url,
        pic: e.videoCover || '',
        ext: { id: e.episodeId || '', url: url },
    };
}

function dedupTracks(tracks) {
    const seen = new Set();
    return tracks.filter(t => { if (!t || seen.has(t.url)) return false; seen.add(t.url); return true; });
}

// 解析 articleType=11 专辑：返回 [{title, tracks:[...]}]
// 主剧集与「拆分片段」分成两条线路，避免整期+几百条拆条混在一起
function parseAlbumLines(article) {
    const lines = [];
    if (!article) return lines;
    const vd = article.videosDTO || {};
    (vd.list || []).forEach(lst => {
        const va = lst.videoAlbumDTO || {};
        const tag = lst.tag || '';
        const album = va.albumName || article.articleTitle || '合集';
        const main = [];
        const subs = [];
        const baseTitle = album + (tag && tag !== album ? ' - ' + tag : '');

        const mainEp = epToTrack(va);
        if (mainEp) main.push(mainEp);
        (va.episodeList || []).forEach(ep => {
            const t = epToTrack(ep);
            if (t) main.push(t);
            // 拆条片段（videoType=2）单独归到子线路
            (ep.episodeTagDTOList || []).forEach(et => {
                const subTag = et.tag || '片段';
                (et.episodeDTOList || []).forEach(e => {
                    const st = epToTrack(e);
                    if (st) { st.name = '[' + subTag + '] ' + st.name; subs.push(st); }
                });
            });
        });
        const mainU = dedupTracks(main);
        const subU = dedupTracks(subs);
        if (mainU.length) lines.push({ title: baseTitle, tracks: mainU });
        if (subU.length) lines.push({ title: baseTitle + ' - 片段/拆条', tracks: subU });
    });
    return lines;
}

// 兼容旧调用：返回扁平 groups（供 albumToCard 计数）
function parseAlbum(article) {
    return parseAlbumLines(article).map(l => ({ tag: l.title, album: l.title, cover: '', tracks: l.tracks }));
}

function albumToCard(article) {
    const id = String(article.articleId || article.id || '');
    const groups = parseAlbum(article);
    const cnt = groups.reduce((s, g) => s + g.tracks.length, 0);
    let pic = pickPic(article);
    if (!pic && groups.length) pic = groups[0].cover || '';
    return {
        vod_id: JSON.stringify({ id, type: 11, album: 1 }),
        vod_name: article.articleTitle || '合集',
        vod_pic: pic,
        vod_remarks: '共' + cnt + '集',
        vod_content: (article.summary || article.articleIntro || '').slice(0, 120),
        ext: { id, type: 11, album: 1 },
    };
}

// ==================== 推荐 / 王牌栏目（CMS 列表）====================
async function getCardsCms(channelId, page, kw) {
    page = Math.max(1, page || 1);
    const url = CMS + '/mobile/cms/articles?channelId=' + channelId + '&tenantId=DXNews&pageNo=' + page + '&pageSize=' + PAGE_SIZE;
    const res = await $fetch.get(url, {
        headers: { 'User-Agent': UA, 'Accept': 'application/json, text/plain, */*', 'Origin': 'https://static.hntv.tv', 'Referer': 'https://static.hntv.tv/' },
    });
    const json = safeJson(res.data, {});
    const list = (json.result && json.result.content) || [];
    const cards = [];
    list.forEach(x => {
        const title = String(x.title || x.articleTitle || '').replace(/<[^>]+>/g, '').trim();
        if (!title) return;
        if (kw && !kw.test(title)) return;
        const id = String(x.realArticleId || x.id || '');
        if (!id) return;
        const type = String(x.articleType || 11);
        const pic = pickPic(x);
        cards.push({
            vod_id: JSON.stringify({ id, type, name: title }),
            vod_name: title,
            vod_pic: pic,
            vod_remarks: type === '11' ? '合集' : '视频',
            vod_content: String(x.summary || '').slice(0, 120),
            ext: { id, type, name: title },
        });
    });
    return cards;
}

// ==================== 推荐（origins 接口）====================
async function getCardsTuijian(page) {
    page = Math.max(1, page || 1);
    const url = CMS + '/mobile/cms/origins?channelId=' + CH_ORIGINS + '&tenantId=DXNews&pageNo=' + page + '&pageSize=50';
    const res = await $fetch.get(url, {
        headers: { 'User-Agent': UA, 'Accept': 'application/json, text/plain, */*', 'Origin': 'https://static.hntv.tv', 'Referer': 'https://static.hntv.tv/' },
    });
    const json = safeJson(res.data, {});
    const list = (json.result && json.result.content) || [];
    const cards = [];
    list.forEach(x => {
        const id = String(x.realArticleId || x.id || '');
        const title = String(x.articleOriginName || x.title || '').replace(/<[^>]+>/g, '').trim();
        if (!id || !title) return;
        const pic = pickPic(x);
        // 单集若已带 mp4，塞进 ext 便于直接播放
        let mp4 = '';
        const ats = x.articleAttachmentsList || [];
        const av = ats.find(a => a.category === 'VIDEO');
        if (av && av.url && av.url.includes('.mp4')) mp4 = av.url;
        cards.push({
            vod_id: JSON.stringify({ id, type: String(x.articleType || 11), name: title, mp4 }),
            vod_name: title,
            vod_pic: pic,
            vod_remarks: mp4 ? '可播放' : '合集/视频',
            vod_content: String(x.summary || '').slice(0, 120),
            ext: { id, type: String(x.articleType || 11), name: title, mp4 },
        });
    });
    return cards;
}

// ==================== 河南新闻联播（web 栏目页）====================
async function getCardsNews(page) {
    page = Math.max(1, page || 1);
    const cheerio = createCheerio();
    const url = WEB + '/hnxwlb/page/' + page + '/48';
    const res = await $fetch.get(url, { headers: { 'User-Agent': UA } });
    const html = typeof res.data === 'string' ? res.data : '';
    const $ = cheerio.load(html);
    const cards = [];
    $('li.age-b').each((i, el) => {
        const a = $(el).find('a').first();
        const href = a.attr('href') || '';
        const mm = href.match(/\/news\/(\d+)\/(\d+)/);
        if (!mm) return;
        const type = mm[1], id = mm[2];
        const img = $(el).find('img').first();
        const pic = absUrl(img.attr('data-original') || img.attr('src') || '');
        const title = (img.attr('alt') || a.text() || '').trim();
        if (!id || !title) return;
        cards.push({
            vod_id: JSON.stringify({ id, type, name: title }),
            vod_name: title,
            vod_pic: pic,
            vod_remarks: '新闻联播',
            ext: { id, type, name: title },
        });
    });
    return cards;
}

// ==================== 中国节日 / 中国节气（大象号 type11 专辑）====================
async function getCardsAlbum(src, page) {
    page = Math.max(1, page || 1);
    const dxnumId = src === 'festival' ? DX_FESTIVAL : DX_SOLARTERM;
    const url = DXNUM + '/dxnum/p/article/search/get?dxnumId=' + dxnumId + '&articleType=11&limit=50';
    const res = await $fetch.get(url, { headers: { 'User-Agent': UA } });
    const json = safeJson(res.data, {});
    const r = json.result;
    const items = (r && r.items) || (Array.isArray(r) ? r : []);
    const kw = src === 'festival' ? FESTIVAL_KW : SOLARTERM_KW;
    const cards = [];
    const seen = new Set();
    items.forEach(x => {
        const id = String(x.articleId || x.id || '');
        const title = String(x.articleTitle || x.title || '').replace(/<[^>]+>/g, '').trim();
        if (!id || seen.has(id)) return;
        if (kw && !kw.test(title)) return;
        seen.add(id);
        const pic = pickPic(x);
        cards.push({
            vod_id: JSON.stringify({ id, type: 11, album: 1, name: title }),
            vod_name: title,
            vod_pic: pic,
            vod_remarks: src === 'festival' ? '中国节日' : '中国节气',
            ext: { id, type: 11, album: 1, name: title },
        });
    });
    // 节气只有一个专辑，若被筛掉则强制补回
    if (src === 'solarterm' && !cards.length) {
        items.forEach(x => {
            const id = String(x.articleId || x.id || '');
            if (id === '1836327919034773505') {
                cards.push({
                    vod_id: JSON.stringify({ id, type: 11, album: 1, name: '不一样的中国节气' }),
                    vod_name: x.articleTitle || '不一样的中国节气',
                    vod_pic: pickPic(x), vod_remarks: '中国节气',
                    ext: { id, type: 11, album: 1, name: '不一样的中国节气' },
                });
            }
        });
    }
    return cards;
}

async function getCards(ext) {
    ext = typeof ext === 'string' ? safeJson(ext, {}) : (ext || {});
    const src = ext.src || 'tuijian';
    const page = ext.page || 1;
    let list = [];
    if (src === 'tuijian') list = await getCardsTuijian(page);
    else if (src === 'hnxwlb') list = await getCardsNews(page);
    else if (src === 'festival' || src === 'solarterm') list = await getCardsAlbum(src, page);
    else if (src === 'wangpai') list = await getCardsCms(CH_WANGBAI, page, null);
    return JSON.stringify({ list, filter: [] });
}

async function getTracks(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : ext; } catch (err) { e = { id: ext }; }

    // type11 专辑：抓 share 页展开内嵌剧集（主剧集 + 拆条分组）
    if (String(e.type) === '11' || e.album) {
        const article = await fetchArticle(e.id, 11);
        const lines = parseAlbumLines(article);
        // 剧集全部从专辑页 __NEXT_DATA__ 自动抓取，随官方更新，无硬编码
        if (!lines.length) lines.push({ title: '暂无剧集', tracks: [] });
        return JSON.stringify({ list: lines });
    }

    // 单集：ext 直接带 url
    if (e.mp4 || e.url) {
        const u = e.mp4 || e.url;
        return JSON.stringify({ list: [{ title: '播放', tracks: [{ name: e.name || '播放', url: u, ext: { id: e.id, url: u } }] }] });
    }

    // 从 article 里提取视频源（附件 + contentBody）
    const extractFromArticle = (article, label) => {
        const tracks = [];
        if (!article) return tracks;
        const ats = article.articleAttachmentsList || [];
        ats.forEach(a => {
            const u = a.url || '';
            if (u && (u.includes('.mp4') || u.includes('.m3u8'))) {
                tracks.push({ name: a.name || a.category || label || '播放', url: u, ext: { id: e.id, url: u } });
            }
        });
        const cb = article.contentBody || '';
        const re = /(?:src|href)=["'](https?:\/\/[^"']+\.(?:mp4|m3u8)[^"']*)["']/g;
        let m;
        while ((m = re.exec(cb)) !== null) {
            tracks.push({ name: label || e.name || '播放', url: m[1], ext: { id: e.id, url: m[1] } });
        }
        return tracks;
    };

    let article = await fetchArticle(e.id, e.type);
    let tracks = extractFromArticle(article, e.name);
    let lineTitle = '播放';

    // 专题(type8)无直链时：从 specialDTO 找子文章（栏目页链接写死 type0，实际是 type8 专题）
    if (!tracks.length && article) {
        const sd = article.specialDTO || {};
        const subArticles = [];
        (sd.list || []).forEach(lst => {
            (lst.articleDTOList || []).forEach(ad => {
                if (String(ad.articleType) === '0' || String(ad.articleType) === '1') subArticles.push(ad);
            });
        });
        for (const sub of subArticles.slice(0, 12)) {
            const subId = String(sub.id || sub.articleId || '');
            if (!subId) continue;
            const subArt = await fetchArticle(subId, sub.articleType);
            const subTracks = extractFromArticle(subArt, sub.title || sub.articleTitle || e.name);
            subTracks.forEach(t => tracks.push(t));
        }
        if (tracks.length) lineTitle = e.name || '节目';
    }

    const uniq = dedupTracks(tracks);
    return JSON.stringify({ list: [{ title: lineTitle, tracks: uniq }] });
}

async function getPlayinfo(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : ext; } catch (err) { e = { url: ext || '' }; }
    const u = e.url || e.mp4 || '';
    if (!u) return JSON.stringify({ urls: [] });
    const isMedia = u.includes('new-file.hntv.tv') || u.includes('.mp4');
    const headers = {
        'User-Agent': isMedia ? UA_MEDIA : UA,
        'Referer': 'https://www.hntv.tv/',
        'Origin': 'https://www.hntv.tv',
        'Accept': '*/*',
    };
    return JSON.stringify({ urls: [u], headers });
}

async function search(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : ext; } catch (err) { e = {}; }
    const kw = String(e.keyword || e.key || '').trim();
    if (!kw) return JSON.stringify({ list: [] });
    // 用大象号搜索接口按关键词找合集
    const list = [];
    const seen = new Set();
    const addItem = (id, title, pic) => {
        if (!id || seen.has(id) || !title || title.indexOf(kw) < 0) return;
        seen.add(id);
        list.push({ vod_id: JSON.stringify({ id, type: 11, album: 1 }), vod_name: title, vod_pic: pic || '', vod_remarks: '合集', ext: { id, type: 11, album: 1 } });
    };
    for (const dxId of [DX_FESTIVAL, DX_SOLARTERM]) {
        try {
            const url = DXNUM + '/dxnum/p/article/search/get?dxnumId=' + dxId + '&articleType=11&limit=50';
            const res = await $fetch.get(url, { headers: { 'User-Agent': UA } });
            const json = safeJson(res.data, {});
            const r = json.result;
            const items = (r && r.items) || (Array.isArray(r) ? r : []);
            items.forEach(x => addItem(String(x.articleId || x.id || ''), String(x.articleTitle || x.title || ''), pickPic(x)));
        } catch (err) {}
    }
    // 王牌栏目（CMS channel）
    try {
        const url = CMS + '/mobile/cms/articles?channelId=' + CH_WANGBAI + '&tenantId=DXNews&pageNo=1&pageSize=100';
        const res = await $fetch.get(url, { headers: { 'User-Agent': UA } });
        const json = safeJson(res.data, {});
        const items = (json.result && json.result.content) || [];
        items.forEach(x => {
            addItem(String(x.realArticleId || x.id || ''), String(x.title || ''), pickPic(x));
        });
    } catch (err) {}
    return JSON.stringify({ list });
}
