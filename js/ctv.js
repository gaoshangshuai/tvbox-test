/**
 * CCTV 节目官网 · 片库  XPTV 插件 清晰度360P  V20261207c
 *
 * 目标页面：https://tv.cctv.cn/yxg/index.shtml（片库）
 * 四个 tab：电视剧 / 动画片 / 纪录片 / 特别节目
 *
 * ── 逆向链路（均为官方公开、无签名、无鉴权） ─────────────────────────────
 * 1) 列表（游标按页）
 *    GET https://zy.api.cntv.cn/list/getVideoAlbumList
 *        ?channelid=<CHAL>&area=&sc=&fc=<分类>&year=&letter=&p=<页>&n=24
 *        &serviceId=tvcctv&topv=1
 *    → data.list[] / data.total
 *      字段：title / image2(海报) / count(集数) / year / actors / brief / id(VIDA…)
 *            video.image 内含 32 位 hex guid（fmspic/<guid>-1.jpg）
 *    channelid：电视剧 CHAL1460955853485115、动画片 CHAL1460955899450127、
 *                纪录片 CHAL1460955924871139、特别节目 CHAL1460955953877151
 *
 * 2) 剧集（一次拿全，带 guid）
 *    GET https://api.cntv.cn/NewVideo/getVideoListByAlbumIdNew
 *        ?id=<VIDA…>&serviceId=tvcctv&p=<页>&n=100&sort=asc&pub=1
 *    → data.list[]: title / guid / id(VIDE…) / part
 *
 * 3) 取流（清晰度与加密的真实结论，务必先读）
 *
 *    明文档（可解码，第三方播放器唯一可用）：
 *      https://hls.cntv.lxdns.com/asp/hls/450/0303000a/3/default/<guid>/450.m3u8
 *      → 480x270 / 450kbps。master main.m3u8 里只声明这一档。
 *
 *    高清档全部加密（2026-12 实测）：
 *      asp/h5e/hls/<br>/  · asp/enc/hls/<br>/  · asp/enc2/hls/<br>/
 *      以及 dh5wswx01|02.v.cntv.cn 上的同名路径，目录含 850/1200/2000：
 *        · 850  → 640x360
 *        · 1200 → 1280x720
 *        · 2000 → 1280x720
 *      坑：这些分片 ffprobe 能读出 h264/1280x720，播放也有声音，但**画面全灰**
 *      （解码满屏 "top block unavailable for requested intra mode"）——
 *      因为 h5e 的 e = encrypted，视频层加密、音频层明文，网页靠
 *      HTML5_VOD_DRM_PLAYER 解密。第三方播放器拿到就是「只有声音没画面」。
 *      接口字段 column 里带「高清地域保护」也印证了高清属版权分级保护。
 *
 *    明文 1200/2000 目录（asp/hls/1200 等）在任何 CDN 上都是回落成 450 分片，
 *    抽样 10 部剧（含 2016 老剧）无一例外；mp4videoXX 明文直链也全 404。
 *    即：**央视免费源在第三方播放器里的上限就是 480x270**，无 1080p、无明文 720p。
 *
 * 合规：仅处理央视官网公开免费内容，不涉及任何鉴权/DRM 绕过。
 */

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const UA_MEDIA = 'AppleCoreMedia/1.0.0.22F76 (iPhone; U; CPU OS 18_5 like Mac OS X; zh_cn)';

const LIST_API = 'https://zy.api.cntv.cn/list/getVideoAlbumList';
const EP_API = 'https://api.cntv.cn/NewVideo/getVideoListByAlbumIdNew';
const PLAY_API = 'http://vdn.apps.cntv.cn/api/getHttpVideoInfo.do';

// 明文链路：唯一可解码的档位（450 / 480x270）
const HLS_BASE = 'https://hls.cntv.lxdns.com/asp/hls/';
// 同内容的备用明文域名（同样只回落 450，用于线路容灾）
const HLS_ALT = 'https://newcntv.qcloudcdn.com/asp/hls/';
const HLS_MASTER = 'https://hls.cntv.lxdns.com/asp/hls/main/0303000a/3/default/';
const REFERER = 'https://tv.cctv.cn/';
const PAGE_SIZE = 24;
// 明文最高档
const BR = 450;

// 四个 tab 的频道与分类
const TABS = {
    dsj:  { cid: 'CHAL1460955853485115', fc: '电视剧',  name: '电视剧' },
    dhp:  { cid: 'CHAL1460955899450127', fc: '动画片',  name: '动画片' },
    jlp:  { cid: 'CHAL1460955924871139', fc: '纪录片',  name: '纪录片' },
    tbjm: { cid: 'CHAL1460955953877151', fc: '特别节目', name: '特别节目' },
};

let appConfig = {
    ver: 1,
    title: 'CCTV片库',
    site: 'https://tv.cctv.cn/yxg/',
    tabs: [
        { name: '电视剧',   ext: { src: 'dsj' } },
        { name: '动画片',   ext: { src: 'dhp' } },
        { name: '纪录片',   ext: { src: 'jlp' } },
        { name: '特别节目', ext: { src: 'tbjm' } },
    ],
};

async function getConfig() { return JSON.stringify(appConfig); }

function safeJson(s, fb) {
    try {
        if (s && typeof s === 'object') return s;
        return JSON.parse(s);
    } catch (e) { return fb; }
}

// 从 fmspic/<md5>-1.jpg 里取 32 位 guid（部分为 -2743.jpg，同样适用）
function pickGuid(img) {
    const m = String(img || '').match(/\/([a-f0-9]{32})[-_.]/i);
    return m ? m[1] : '';
}

async function fetchJson(url) {
    const res = await $fetch.get(url, { headers: { 'User-Agent': UA, 'Referer': REFERER } });
    return safeJson(res.data, {});
}

async function fetchText(url, ua) {
    const res = await $fetch.get(url, { headers: { 'User-Agent': ua || UA_MEDIA, 'Referer': REFERER } });
    return typeof res.data === 'string' ? res.data : String(res.data || '');
}

// 由 guid 构造明文 450 档的 media playlist（直接给分片列表，不经 master）
function buildM3u8(guid, host) {
    const base = host || HLS_BASE;
    return base + BR + '/0303000a/3/default/' + guid + '/' + BR + '.m3u8';
}

// ── 列表 ────────────────────────────────────────────────────────────────
async function getCardsList(src, page, filter) {
    const t = TABS[src] || TABS.dsj;
    page = Math.max(1, parseInt(page, 10) || 1);
    filter = filter || {};
    const area = filter.area || '';
    const year = filter.year || '';
    const sc = filter.type || '';         // 类型（如 谍战/悬疑）
    const letter = filter.letter || '';
    const url = LIST_API + '?channelid=' + t.cid +
        '&area=' + encodeURIComponent(area) +
        '&sc=' + encodeURIComponent(sc) +
        '&fc=' + encodeURIComponent(t.fc) +
        '&year=' + encodeURIComponent(year) +
        '&letter=' + encodeURIComponent(letter) +
        '&p=' + page + '&n=' + PAGE_SIZE + '&serviceId=tvcctv&topv=1';

    let json = {};
    try { json = await fetchJson(url); } catch (e) { json = {}; }
    const lst = (json.data && json.data.list) || [];
    const cards = [];
    lst.forEach(x => {
        const title = String(x.title || '').trim();
        const id = String(x.id || '');
        if (!title || !id) return;
        const guid = pickGuid(x.video && x.video.image);
        const cnt = x.count ? String(x.count) : '';
        let remark = cnt ? ('全 ' + cnt + ' 集') : '';
        if (!remark && x.year) remark = String(x.year);
        cards.push({
            vod_id: JSON.stringify({ id: id, g: guid, name: title }),
            vod_name: title,
            vod_pic: String(x.image2 || x.image || ''),
            vod_remarks: remark,
            vod_content: String(x.brief || ''),
            vod_actor: String(x.actors || ''),
            ext: { id: id, g: guid, name: title },
        });
    });
    return cards;
}

async function getCards(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = {}; }
    const src = e.src || 'dsj';
    const page = e.page || e.pg || 1;
    const filter = { area: e.area, year: e.year, type: e.type, letter: e.letter };
    let list = [];
    try { list = await getCardsList(src, page, filter); } catch (err) { list = []; }
    return JSON.stringify({ list: list, filter: [] });
}

// ── 剧集 ────────────────────────────────────────────────────────────────
async function getEpisodeList(albumId) {
    const out = [];
    const seen = new Set();
    for (let p = 1; p <= 8; p++) {
        const url = EP_API + '?id=' + encodeURIComponent(albumId) +
            '&serviceId=tvcctv&p=' + p + '&n=100&sort=asc&pub=1';
        let json = {};
        try { json = await fetchJson(url); } catch (e) { break; }
        const d = json.data || {};
        const lst = d.list || [];
        if (!lst.length) break;
        lst.forEach(it => {
            const title = String(it.title || '').trim();
            const guid = String(it.guid || '');
            if (!title || !guid || seen.has(guid)) return;
            seen.add(guid);
            out.push({ title: title, guid: guid, part: it.part });
        });
        const total = parseInt(d.total, 10) || out.length;
        if (out.length >= total || lst.length < 100) break;
    }
    // 正片过滤：接口会把「花絮/片段/相关推荐」一并返回（part 为 null），
    // 正片带 part=1..N。只保留正片；若整部都没有 part（如特别节目），则保留全部。
    const withPart = out.filter(x => x.part !== null && x.part !== undefined && x.part !== '' && Number(x.part) >= 1);
    if (withPart.length) {
        withPart.sort((a, b) => Number(a.part) - Number(b.part));
        return withPart;
    }
    return out;
}

async function getTracks(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = {}; }
    const albumId = e.id || '';
    const fallbackGuid = e.g || '';
    const name = e.name || '';

    let eps = [];
    if (albumId) {
        try { eps = await getEpisodeList(albumId); } catch (err) { eps = []; }
    }

    const tracks = [];
    eps.forEach(ep => {
        const u = buildM3u8(ep.guid);
        tracks.push({
            name: ep.title,
            url: u,
            ext: { guid: ep.guid, name: ep.title },
        });
    });

    // 无剧集时退回卡片自带的 guid（单集/专辑首集）
    if (!tracks.length && fallbackGuid) {
        const u = buildM3u8(fallbackGuid);
        tracks.push({ name: name || '播放', url: u, ext: { guid: fallbackGuid, name: name || '播放' } });
    }

    if (!tracks.length) return JSON.stringify({ list: [{ title: '暂无剧集', tracks: [] }] });
    return JSON.stringify({ list: [{ title: name || '剧集', tracks: tracks }] });
}

// ── 取流 ────────────────────────────────────────────────────────────────
function absUrl(base, ref) {
    if (/^https?:\/\//i.test(ref)) return ref;
    const m = base.match(/^(https?:\/\/[^\/]+)/i);
    const origin = m ? m[1] : '';
    if (ref.charAt(0) === '/') return origin + ref;
    const dir = base.replace(/[^\/]*$/, '');
    return dir + ref;
}

// 展开 master playlist → 返回 media playlist 的绝对地址；若展开则选带宽最高的一路
// （历史坑：master 第一条往往是最低档 450，取第一条等于自废画质）
async function resolveMedia(m3u8Url) {
    try {
        const text = await fetchText(m3u8Url, UA_MEDIA);
        if (!text || text.length < 20) return '';
        if (text.indexOf('#EXT-X-STREAM-INF') >= 0) {
            const lines = text.split(/\r?\n/);
            let best = '';
            let bestBw = -1;
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].indexOf('#EXT-X-STREAM-INF') !== 0) continue;
                const mBw = lines[i].match(/BANDWIDTH=(\d+)/i);
                const bw = mBw ? parseInt(mBw[1], 10) : 0;
                for (let j = i + 1; j < lines.length; j++) {
                    const s = lines[j].trim();
                    if (!s) continue;
                    if (s.charAt(0) === '#') break;
                    if (bw > bestBw) { bestBw = bw; best = absUrl(m3u8Url, s); }
                    break;
                }
            }
            return best;
        }
        if (text.indexOf('#EXTINF') >= 0) return m3u8Url; // 本身就是 media playlist
        return '';
    } catch (e) { return ''; }
}

async function getPlayinfo(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = { url: ext || '' }; }
    if (e.ext && typeof e.ext === 'object' && !e.guid) e.guid = e.ext.guid;

    const guid = e.guid || e.g || '';
    const headers = {
        'User-Agent': UA_MEDIA,
        'Referer': REFERER,
        'Origin': 'https://tv.cctv.cn',
        'Accept': '*/*',
    };

    // 候选地址：track 自带 → 明文 450（主）→ 备用域名 → lxdns master
    const candidates = [];
    if (e.url && String(e.url).indexOf('.m3u8') >= 0) candidates.push(String(e.url));
    if (guid) {
        candidates.push(buildM3u8(guid));
        candidates.push(buildM3u8(guid, HLS_ALT));
        candidates.push(HLS_MASTER + guid + '/main.m3u8?maxbr=2048');
    }
    for (const c of candidates) {
        const m = await resolveMedia(c);
        if (m) return JSON.stringify({ urls: [m], headers: headers });
    }

    // 兜底：官方接口（走 http，规避部分环境对 vdn 老 TLS 的拒绝）
    // 只用它的 hls_url（明文 master，展开后仍是 450）；hls_h5e_url / hls_enc_url 是
    // 加密高清流，取回来会「只有声音没画面」，故刻意不碰。
    if (guid) {
        try {
            const j = await fetchJson(PLAY_API + '?pid=' + guid);
            if (j && j.ack === 'yes' && j.hls_url) {
                const m = await resolveMedia(j.hls_url) || j.hls_url;
                return JSON.stringify({ urls: [m], headers: headers });
            }
        } catch (err) { /* ignore */ }
    }

    const fallback = candidates[0] || '';
    return JSON.stringify({ urls: fallback ? [fallback] : [], headers: headers });
}

// ── 搜索（片库接口无 keyword，退化为本地筛选 + 搜索页解析） ────────────
async function search(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = {}; }
    const kw = String(e.keyword || e.key || e.wd || '').trim();
    if (!kw) return JSON.stringify({ list: [] });

    const cards = [];
    const seen = new Set();
    const push = (title, id, pic, remark) => {
        if (!title || !id || seen.has(id)) return;
        seen.add(id);
        cards.push({
            vod_id: JSON.stringify({ id: id, name: title }),
            vod_name: title,
            vod_pic: pic || '',
            vod_remarks: remark || 'CCTV',
            ext: { id: id, name: title },
        });
    };

    // 1) 在四个 tab 的前几页里按标题匹配（官方列表接口不支持关键词）
    const srcs = ['dsj', 'dhp', 'jlp', 'tbjm'];
    for (const src of srcs) {
        for (let p = 1; p <= 3; p++) {
            let list = [];
            try { list = await getCardsList(src, p, {}); } catch (err) { break; }
            if (!list.length) break;
            list.forEach(c => {
                if (String(c.vod_name).indexOf(kw) >= 0) {
                    push(c.vod_name, (c.ext && c.ext.id) || '', c.vod_pic, c.vod_remarks);
                }
            });
        }
    }

    // 2) 搜索页补一条（解析 tv.cctv.cn 的 VIDA 链接）
    try {
        const html = await fetchText('https://search.cctv.cn/search.php?qtext=' + encodeURIComponent(kw) + '&type=video&page=1', UA);
        const re = /<a[^>]+href="(https?:\/\/tv\.cctv\.cn\/[^"]+\/(VID[AE][A-Za-z0-9]{15,})\.shtml)"[^>]*>([^<]{2,60})<\/a>/g;
        let m;
        let n = 0;
        while ((m = re.exec(html)) !== null && n < 20) {
            const id = m[2];
            const title = String(m[3] || '').replace(/<[^>]+>/g, '').trim();
            if (title && title.indexOf(kw) >= 0) { push(title, id, '', 'CCTV'); n++; }
        }
    } catch (err) { /* ignore */ }

    return JSON.stringify({ list: cards });
}
