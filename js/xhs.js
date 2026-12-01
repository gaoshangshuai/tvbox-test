// 小红书直播 —— XPTV 插件
// 逆向结论（2026-11-24）：
//   ① PC 端直播间接口（live-room.xiaohongshu.com/api/sns/red/live/web/v1/...）有 x-s/x-t 签名风控（406），不可用
//   ② 移动端 H5 直播间页 SSR（www.xiaohongshu.com/livestream/<roomId>，iPhone UA，免登录免 token）
//      直接内嵌 roomData.roomInfo：标题/封面/观众数/pullConfig（嵌套 JSON 字符串，含 4 条免签名流）
//   ③ 流直链规律：http://live-source-play.xhscdn.com/live/<roomId>.m3u8（主），
//      flv 备份在 live-source-play-bak-tx（腾讯云）/ live-source-play-hw（华为云），全部无签名
//   ④ 直播状态 status=2 表示在播；观众数 displayViewerCount 形如 "1万+"
//   ⑤ roomId 是「场次 ID」，主播每次重新开播必换新号；主播固定 ID（host_id，24 位 hex）
//      在房间页 SSR 的 host_id=... 里能拿到。但免登录网页端无法用 host_id 反查当前房间
//      （主页=验证码墙，全部直播 API=签名墙，已实测），所以「按主播收藏」依赖自动跟随记忆：
//      在搜索框粘贴一次该主播的新直播链接，会话内 host_id 条目即自动跟到新房间。
// 使用：只需要动下面「★★★ 用户配置区 ★★★」，引擎代码不用看。
//      也可在插件搜索框粘贴直播间链接或纯数字 roomId，即搜即播。

// ============================================================
//            ★★★ 用户配置区（只改这里） ★★★
// ============================================================

// 一、登录 cookie（可选，建议填：房间信息/流地址改走官方接口，比抓网页稳；不填也能播）
// 获取：电脑 Chrome 登录小红书 → F12 → Network → 点 edith.xiaohongshu.com 请求
//       → 复制 Request Headers 里 Cookie: 整行 → 粘贴到下面两个引号之间。
//       （或在插件搜索框粘贴，效果一样；文件里填的优先级更高）
// 说明：cookie 不能自动发现「主播新场次的 roomId」——小红书网页端没有任何
//       「按主播查当前直播间」的接口（已实测全部接口 + 前端 bundle），roomId 必须换。
const XHS_COOKIE = '';

// 二、直播间清单：每行 [roomId, 固定标题]，标题填了就固定显示（进详情页也是它）
//     roomId = 链接 livestream/ 后面那串数字；主播重开播后，复制新链接里的数字换上即可
const ROOMS = [
    ['570565677213466897', '少年包青天直播间', 'https://wsrv.nl/?url=so1.360tres.com/t0198aef8a70bd914d3.jpg'],['570564139365588861', '武林外传直播间']          // [roomId, 固定标题]（重开播后把数字换成新链接里的 roomId）
];

// ============================================================
//          用户配置区结束，以下为引擎代码（无需修改）
// ============================================================

// ==================== 小红书 x-s 签名（纯 JS 移植自 Spider_XHS，本地已逐字节验证）====================
// 小红书 x-s 签名 —— 纯 JS 移植版（移植自 cv-cat/Spider_XHS 的 mns.js + sign.js + xs_common.js）
// 目标环境：XPTV 插件（无 Buffer/crypto/BigInt/Node），全部改为纯 JS 实现。
// 2026-11-24 移植，与原版 sign.js 对同一输入逐字节比对验证。
//
// 逆向结论（Spider_XHS，2026-09 版算法）：
//   x-s = "XYS_" + 自定义Base64( utf8(JSON({x0:版本, x1:appId, x2:平台, x3:mns签名, x4:data类型, x5:md5hex})) )
//   x3  = "mns0301_" + 自定义Base64( pack(明文TLV) XOR 固定密钥流 )   // 指纹就绪档
//         "mns0201_" + ...XXTEA...  /  "mns0101_" + 自定义Base58(...)
//   x-t = Date.now()
//   X-S-Common = 自定义Base64( utf8(JSON({s0..x12})) )，x9 = 变体CRC32(b1)
//
// 用法：
//   const sig = xhsSign(cookieStr, api, data, signState);
//   // cookieStr 须含 a1=...；signState = {loadts, seq, envConst, envFpTail(14字节数组), webBuild?, b1?, dslPair?}
//   // 返回 { 'x-s', 'x-t', 'x-s-common'? }

'use strict';

// ==================== 基础工具 ====================

// UTF-8 字符串 → 字节数组
function utf8Bytes(s) {
    s = String(s);
    const r = encodeURIComponent(s), a = [];
    for (let i = 0; i < r.length; i++) {
        const c = r.charAt(i);
        if (c === '%') { a.push(parseInt(r.charAt(i + 1) + r.charAt(i + 2), 16)); i += 2; }
        else a.push(c.charCodeAt(0));
    }
    return a;
}

function hexToBytes(hex) {
    const out = [];
    for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
}
function bytesToHex(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
}

// ---- 纯 JS MD5（字节级）----
const MD5_K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
];
const MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];
function md5(inputBytes) {
    const msg = inputBytes.slice();
    const bitLen = msg.length * 8;
    msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    msg.push(bitLen & 255, (bitLen >>> 8) & 255, (bitLen >>> 16) & 255, (bitLen >>> 24) & 255, 0, 0, 0, 0);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let off = 0; off < msg.length; off += 64) {
        const M = [];
        for (let i = 0; i < 16; i++) {
            const o = off + i * 4;
            M[i] = msg[o] | (msg[o + 1] << 8) | (msg[o + 2] << 16) | (msg[o + 3] << 24);
        }
        let A = a0, B = b0, C = c0, D = d0;
        for (let i = 0; i < 64; i++) {
            let F, g;
            if (i < 16) { F = (B & C) | (~B & D); g = i; }
            else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
            else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
            else { F = C ^ (B | ~D); g = (7 * i) % 16; }
            F = (F + A + MD5_K[i] + M[g]) | 0;
            A = D; D = C; C = B;
            B = (B + ((F << MD5_S[i]) | (F >>> (32 - MD5_S[i])))) | 0;
        }
        a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    const out = [];
    const words = [a0, b0, c0, d0];
    for (let w = 0; w < 4; w++) {
        out.push(words[w] & 255, (words[w] >>> 8) & 255, (words[w] >>> 16) & 255, (words[w] >>> 24) & 255);
    }
    return out;
}
function md5Hex(s) { return bytesToHex(md5(utf8Bytes(s))); }
function md5BytesOf(s) { return md5(utf8Bytes(s)); }

// ---- CRC32（标准 + 变体）----
const CRC_TABLE = (function () {
    const a = 0xedb88320, s = [];
    for (let d = 0; d < 256; d++) {
        let r = d;
        for (let c = 8; c > 0; c--) r = (r & 1) ? ((r >>> 1) ^ a) : (r >>> 1);
        s[d] = r >>> 0;
    }
    return s;
})();
function crc32(str) {
    let c = -1;
    for (let r = 0; r < str.length; r++) c = CRC_TABLE[(255 & c) ^ str.charCodeAt(r)] ^ (c >>> 8);
    return ((-1 ^ c) >>> 0);
}
// xs_common 的 x9 变体：末值 ^ 0xedb88320，带符号 int32
function gens9(str) {
    let c = -1;
    for (let r = 0; r < str.length; r++) c = CRC_TABLE[(255 & c) ^ str.charCodeAt(r)] ^ (c >>> 8);
    return ((-1 ^ c) ^ 0xedb88320) | 0;
}

// ---- 自定义 Base64（两套字母表）----
const MNS_ALPHABET = 'MfgqrsbcyzPQRStuvC7mn501HIJBo2DEFTKdeNOwxWXYZap89+/A4UVLhijkl63G';
const MNS0101_ALPHABET = 'NOPQRStuvwxWXYZabcyz012DEFTKLMdefghijkl4563GHIJBC7mnop89+/';
const XS_ALPHABET = 'ZmserbBoHQtNP+wOcza/LpngG8yJq42KWYj0DSfdikx3VT16IlUAFM97hECvuRX5';

function b64Custom(bytes, alphabet) {
    const A = alphabet, d = [];
    const a = bytes.length, c = a % 3;
    for (let u = 0; u < a - c; u += 3) {
        const t = (bytes[u] << 16) + (bytes[u + 1] << 8) + bytes[u + 2];
        d.push(A[(t >> 18) & 63], A[(t >> 12) & 63], A[(t >> 6) & 63], A[t & 63]);
    }
    if (c === 1) { const t = bytes[a - 1]; d.push(A[t >> 2] + A[(t << 4) & 63] + '=='); }
    else if (c === 2) { const t = (bytes[a - 2] << 8) + bytes[a - 1]; d.push(A[t >> 10] + A[(t >> 4) & 63] + A[(t << 2) & 63] + '='); }
    return d.join('');
}
const base64Custom = function (bytes) { return b64Custom(bytes, MNS_ALPHABET); };
const base64XS = function (bytes) { return b64Custom(bytes, XS_ALPHABET); };

// ---- 自定义 Base58（0101 档；数组实现 bignum，不用 BigInt）----
function base58Custom(bytes) {
    // 前导零计数
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
    // bignum：高位在前，反复除以 58
    const digits = bytes.slice();
    let body = '';
    function divmod58(arr) {
        let rem = 0;
        for (let i = 0; i < arr.length; i++) {
            const cur = rem * 256 + arr[i];
            arr[i] = Math.floor(cur / 58);
            rem = cur % 58;
        }
        let z = 0;
        while (z < arr.length && arr[z] === 0) z++;
        if (z) arr.splice(0, z);
        return rem;
    }
    // 跳过全零判断
    let allZero = true;
    for (let i = 0; i < digits.length; i++) if (digits[i] !== 0) { allZero = false; break; }
    while (!allZero) {
        body = MNS0101_ALPHABET[divmod58(digits)] + body;
        allZero = digits.length === 0 || (digits.length === 1 && digits[0] === 0);
        if (digits.length === 0) break;
    }
    return '1'.repeat(zeros) + body;
}

// ==================== mns 签名核心（mns.js 移植） ====================

function le32(n) {
    n = (n === undefined ? 0 : Number(n)) >>> 0;
    return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}
function le64(n) {
    const out = [];
    let b = Number(n) || 0;
    for (let i = 0; i < 8; i++) { out.push(b % 256); b = Math.floor(b / 256); }
    return out;
}

// ds 设备签名：自定义 4-lane ARX 哈希
function rotl(x, r) {
    return (((x << r) | 0) + (x >>> (32 - r))) | 0;
}
function dsf(data) {
    const len = data.length;
    const rd = (o) => (data[o] | (data[o + 1] << 8) | (data[o + 2] << 16) | (data[o + 3] << 24)) | 0;
    let h1 = (0x6d2b79f5 ^ len) | 0;
    let h2 = (0x1b873593 ^ (len << 8)) | 0;
    let h3 = (0x85ebca6b ^ (len << 16)) | 0;
    let h4 = (0xc2b2ae35 ^ (len << 24)) | 0;
    for (let i = 0; i + 8 <= len; i += 8) {
        const w0 = rd(i), w1 = rd(i + 4);
        h1 = rotl((((h1 + w0) | 0) ^ h3) | 0, 7);
        h2 = rotl((((h2 ^ w0) | 0) + h4) | 0, 11);
        h3 = rotl((((h3 + w1) | 0) ^ h1) | 0, 13);
        h4 = rotl((((h4 ^ w1) | 0) + h2) | 0, 17);
    }
    h1 = (h1 ^ len) | 0;
    h2 = (h2 ^ h1) | 0;
    h3 = (h3 + h2) | 0;
    h4 = (h4 ^ h3) | 0;
    h1 = rotl(h1, 9); h2 = rotl(h2, 13); h3 = rotl(h3, 17); h4 = rotl(h4, 19);
    h1 = (h1 + h3) | 0;
    h2 = (h2 ^ h4) | 0;
    h3 = (h3 + h1) | 0;
    h4 = (h4 ^ h2) | 0;
    const out = [];
    const hs = [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
    for (let i = 0; i < 4; i++) out.push(hs[i] & 255, (hs[i] >>> 8) & 255, (hs[i] >>> 16) & 255, (hs[i] >>> 24) & 255);
    return out;
}

function envFp(versionKey, tail) {
    return [1, versionKey ^ 115].concat(tail);
}

// 固定密钥流（0301/0101 档，来自 mns_keystreams.json / mns_0101_keystream.json）
const KS301_HEX = '71a302257793271ddd273bcee3e4b98d9d7935e1da33f5765e2ea8afb6dc77a51a499d23b67c20660025860cbf13d4540d92497f58686c574e508f46e1956344f39139bf4faf22a3eef120b79258145b2feb5193b6478669961298e79bedca646e1a693a926154a5a7a1bd1cf0dedb742f917a747a1e388b234f2277516db7116035439730fa61e9822a0eca7bff72d8ba2c83ccd026ecaedbd0cf0f13eab119c7ed71d1e4112d611a84cc7aa20ee4838af5b01dc99f546bcea991060c76ed9c2a29242520818fafc6cdde338dc7b5f6ceb2bd7f033e3e7123ebd003807d61eace9d839f297c32c57935bd1fa9651724e60d7b341fee9aae5651d4f46eb737d9d43fbc438ad963ecf6798ddcdfcb13f42486f0ec04caf85348ba4c58d9a8f324936a855e3d9088c34a725168cdff84c05e12f067f2a58734ef51c334ece7fba13b3de6dcde85f6b503ff048a5187472dcb1ba78c9d172da344982f0aefe5eaed0a8820f4ffa5c68f3bf47137597d8ff17944fdf044156842affe724921cd11d7de946cae45d831e2e6fd8ac60954e038d529ae14135e218706dee5a977c965edac89f375349fd8ec01421cbc87a45694389ca725047687bc45aa0ae8ae8351f7aaa86e0497f70b7358acbbb6e5c963f7e8512319acd2827740f0b0975e350413fc0c552895744b690fc91603f05d1cf34ea422e3b28e016d888317b7f97dce29ca89421e011abdf60292f80d3306eb317e0ce618a46e534c70533374a430680b6b772891c5c64dc90f03609d222b29dfb1294c26daa62e4dd9e74a71fc07d2f636b14f494a8f6979a6d6407e905245e9455a5904dd7e071708d4c046a8c29e8e1f230693411db250319c2d6de3c1f483e6447912abd2ba8c18415d8a96bd9ba1a09c6ea7e99494da8509afe3f9230a0b1d19eff3cc07b914bf15e6beaeab464e5edfa1b0ebbecc696e73806dbc745ffa6979eb5cfa4038f21e987d79b3f8e92ddb1b5c45ed818bf7b8bb94629d87e800e005c3251aa0d53c80ff7e7f9f63d38ead9119cdbb0d0ab0a56ec8834da1d9e9d8aab1bbbe77fafe8fcd1aec08a88e862b3f7b260899dbb604ee1dffac66b4903090443016e0adbbe38e59e74790532309d208aed090f19aac5b894071d45cb72af44d2e7e847dfed111eec8dbaf4b0759e6b174436aae8db76c0ad3644bd29572f95d5a20f08a46eedcbd2c6f7747ede0b909ef6d68158eeb5c571d8b43936a2f1ce8d479e8dbe1f1553f2abb7671e827cd72e8cea564e33c9fe34bd52dd15f6349be19cd9b01c4839f0aa7f5f03209b0595d201cc49a5fa3f6274a54ac25fb51a737f94f2af243085c1b57c744a275af024b83338aa4a80510ca2b0ed92580184a67347b65a134f794f9554d710f6f245d0041592b5f26b30a966d6b20e86b3f8eac21c5303eb9281a8e9405583b9523ae7b6933024e4001d7825a9953de422c5278704c1ccbb3b2c4a4447c20c1308cc1f77064d2814e9eafa252e936d74670cf7712740776403cb5b9fdd9769d14f5ba44e68cc2ff11837929f70ad1e927c97c4917badb71633d6b891802b8b60674885be689cd8dc9065438cef1df6c3cfaa1060d29c36021bf44a86e7f79941fe738776728e95e960c2f1e9edbcd52fa24be369842bab0e1c1d804c0bd7f272c54ecd436e6e6f485989a26449569b24f1eeaebcfd6dcc8e099026d5477c027f4ffadf6255ec4743ceb31ab017a969fd024e37d959ac3d53a6bb249eb32f49ea3c8efc4552acbfc0292e2f1777765d3d5579cef498a863452158d47dc84020beb724b9385ef9ff465c7d0ccbf31c380ba68083c05bb90530bb28b7758ffbfa4b80a513bbe08bf75ea4b30e4a45ffba6ebb45f72dc706e1d7ccdd8f2e3362103ab5ae58b5be74d94d80a879e52743994e7900597d6fef5cec997be78579175fd208126ab993cde0f2a280817d9d8f23fab7b2fc9c862380035ee1633bf7a082c501325a89a6c7b6882f881091fcd162d72fb2b35ec8a7be69757131db7dc2f501f930ef8a040314f7c23af6c2aa9b95373f43ff49442b557e18ccb783abaff6936bcb02a67a9da771923a81f120a0f801565b340535426d80dbba3c6f93b6ace6ec2ca54107d1169765e6c597e7f4f34edc713ae9d2c9558b791ee372545f7662ec423e2cadf8ea615af1c46054d1aa019d3d1586b98838a2cdefa1d36d3fa4deafb9ac7b52e16c6555fb98cdf370d237238246abbbcd1f59c5e190b8f510473138ae712ab3390a679ff9a06e3aef4400803a4df0461cdbcffc9f6033e1df6890aeee7044d19fd76a1d0ecc4661ba3ae9c1afbd354761995d42b820d2ce3a4925e2953a4b099f9849f913a8e53688465e16bd8b44ea0a8c7bf12736988cabeaba95496de4730c64ce8bd116f14af73342edaaba7d0d1a1d632d40c0f9a4b6eacaa8ad3ed4fed636062e32418a4d9c413cd0246c67a4537286519ffd813a59ca4d8ced7914e5f1d40df9b41c64623dec99850600107c492736a2b21a3e7cf93989cb7446c2ee3f75332224b2edcb648b30beb93b26fd2888d2022ee14c66dc0415c9a898ba7053932275fd9e93729f1271bcca66c28787dccd6c907d4b6c1aa38ad823250dcd86cf24716ae3f1583e12c49745bfe06e3feca41ce31c86148f95dc98609ade3ccc85b509bea83cefddff8465fb0bb762176c72b527052a296e1dfafec6c90d2e9498abfe3f69a3cec800b2a4bb06e74d67528e8202b442a67fc268f5e84abb8d1b5983e1e6c21da5cb0977fea90f549adbdaa5a8c5524ce7373bd2ee9ad745b8674197fa9b5719f319c8c6083b25d3fe40da086356b5b60f08015a3f1e37d57b064842373a0cc3c1d19b74a73de86e01d6dba0f2138a6d27c5dac6e';
const KS101_HEX = 'af572b95ca65b2d9ec76bb5d2e97cb653299cc663399cc663399cce673399cce6733190c06030100000000008040209048241289c4e271381c0e0703018040a05028148ac56231180c0683c16030984c2693c964b259ac56abd5eaf5fafd7e3f9f4f279349a4d2e9743a9d4e279349a4d2e9f47a3d1e8f47239148a4d269341a8d4623110884422190c86432994ca6d3e974baddee773b1d8e47a35128148ac5';
const KEYSTREAM = hexToBytes(KS301_HEX);
const MNS0101_KEYSTREAM = hexToBytes(KS101_HEX);

function packPlaintext(p) {
    const version = p.version >>> 0;
    const vKey = version & 255;
    const appId = String(p.appId || 'xhs-pc-web');
    const deviceTag = String(p.deviceTag || p.dsn || 'a3');
    const full = String(p.api) + (p.data || '');
    const md5full = p.md5FullBytes ? p.md5FullBytes.slice() : md5BytesOf(full);
    const md5api = p.md5UrlBytes ? p.md5UrlBytes.slice() : md5BytesOf(p.api);
    let rawDsSig;
    if (deviceTag === 'nop') {
        rawDsSig = md5api;
    } else if (p.dsSigBytes) {
        rawDsSig = p.dsSigBytes.slice();
        if (rawDsSig.length !== 16) throw new Error('mns dsSigBytes must be 16 bytes');
    } else {
        rawDsSig = dsf(le64(p.ts).concat(md5api));
    }
    const dsSig = rawDsSig.map(function (b) { return b ^ vKey; });

    const out = [];
    const push = function (a) { for (let i = 0; i < a.length; i++) out.push(a[i]); };
    push([121, 104, 96, 41]);
    push(le32(version));
    push(le64(p.ts));
    push(le64(p.loadts));
    push(le32(p.seq >>> 0));
    push(le32(p.envConst >>> 0));
    const fullLen = p.fullLen != null ? (p.fullLen >>> 0) : utf8Bytes(full).length;
    push(le32(fullLen));
    push(md5full.slice(0, 8).map(function (b) { return b ^ vKey; }));
    const a1Bytes = utf8Bytes(p.a1);
    push([a1Bytes.length]);
    push(a1Bytes);
    const appBytes = utf8Bytes(appId);
    if (appBytes.length > 255) throw new Error('mns appId too long');
    push([appBytes.length]);
    push(appBytes);
    push(envFp(vKey, p.envFpTail));
    const tagBytes = utf8Bytes(deviceTag);
    if (tagBytes.length > 255) throw new Error('mns deviceTag too long');
    push([tagBytes.length]);
    push(tagBytes);
    push([16]);
    push(dsSig);
    return out;
}

// 0301：pack XOR 固定密钥流 → 自定义 Base64
function sign0301(p) {
    const plain = packPlaintext(p);
    const cipher = plain.map(function (b, i) { return b ^ KEYSTREAM[i]; });
    return 'mns0301_' + base64Custom(cipher);
}

// 0201：XXTEA（自定义 DELTA）→ 自定义 Base64
const MNS0201_DELTA = 1013904243;
const MNS0201_KEY_STR = 'e6483ca2a1eed5e3';
function toWordsLE(bytes, includeLength) {
    const e = bytes.length;
    let a = e >> 2;
    if (e & 3) a++;
    const t = includeLength ? new Array(a + 1).fill(0) : new Array(a).fill(0);
    if (includeLength) t[a] = e;
    for (let o = 0; o < e; o++) t[o >> 2] |= bytes[o] << ((o & 3) << 3);
    return t;
}
function fromWordsLE(r, includeLength) {
    let t = r.length;
    let a = t << 2;
    if (includeLength) {
        const e = r[t - 1];
        a -= 4;
        if (e < a - 3 || e > a) return null;
        a = e;
    }
    const f = new Array(a);
    for (let i = 0; i < a; i++) f[i] = (r[i >> 2] >>> ((i & 3) << 3)) & 0xff;
    return f;
}
function mnsKeyWords() {
    let kb = utf8Bytes(MNS0201_KEY_STR);
    while (kb.length < 16) kb.push(0);
    return toWordsLE(kb, false);
}
function xxteaMx(sum, y, z, p, e, k) {
    return ((((z >>> 5) ^ (y << 2)) + ((y >>> 3) ^ (z << 4))) ^ (((sum ^ y) + (k[(p & 3) ^ e] ^ z)))) | 0;
}
function xxteaEncrypt(v, k) {
    const n = v.length;
    if (n < 2) return v;
    const nn = n - 1;
    let rounds = Math.floor(6 + 52 / n);
    let sum = 0, y, z = v[nn], e, p;
    while (rounds-- > 0) {
        sum = (sum + MNS0201_DELTA) | 0;
        e = (sum >>> 2) & 3;
        for (p = 0; p < nn; p++) { y = v[p + 1]; z = v[p] = (v[p] + xxteaMx(sum, y, z, p, e, k)) | 0; }
        y = v[0]; z = v[nn] = (v[nn] + xxteaMx(sum, y, z, nn, e, k)) | 0;
    }
    return v;
}
function sign0201(p) {
    const plain = packPlaintext(p);
    const kw = mnsKeyWords();
    const dataWords = toWordsLE(plain, true);
    const cipherWords = xxteaEncrypt(dataWords.slice(), kw);
    return 'mns0201_' + base64Custom(fromWordsLE(cipherWords, false));
}

// 0101：pack XOR 密钥流 → 自定义 Base58
function sign0101(p) {
    const plain = packPlaintext(p);
    if (plain.length > MNS0101_KEYSTREAM.length) throw new Error('mns0101 keystream too short');
    const cipher = plain.map(function (b, i) { return b ^ MNS0101_KEYSTREAM[i]; });
    return 'mns0101_' + base58Custom(cipher);
}

function signTier(p, tier) {
    switch (tier || '0301') {
        case '0101': return sign0101(p);
        case '0201': return sign0201(p);
        case '0301': return sign0301(p);
        default: throw new Error('unsupported mns tier: ' + tier);
    }
}

// ==================== x-s 信封（sign.js 移植，去掉 webSsk/DS 程序路径） ====================

function encodeXs(x3, x4Value, options) {
    const signObj = {
        x0: String(options.signVersion || '4.4.3'),
        x1: String(options.appId || 'xhs-pc-web'),
        x2: String(options.platform || 'Windows'),
        x3: x3,
        x4: x4Value
    };
    if (options.x5 != null) signObj.x5 = String(options.x5);
    return 'XYS_' + base64XS(utf8Bytes(JSON.stringify(signObj)));
}

// 完整签名入口
// input = { api, data, cookie(含a1), now, version, loadts, seq, envConst, envFpTail, tier, appId?, deviceTag? }
// 返回 { x3, xs, xt }
function signFull(input) {
    const cookie = String(input.cookie || '');
    const a1m = cookie.match(/a1=([^;]*)/);
    const a1 = a1m ? a1m[1] : '';
    if (!a1) throw new Error('cookie a1 required');
    const now = input.now != null ? Number(input.now) : Date.now();
    const version = input.version != null ? (input.version >>> 0) : (Math.floor(Math.random() * 0x100000000) >>> 0);
    const dataIn = input.data;
    const dataStr = dataIn == null ? '' : (typeof dataIn === 'object' ? JSON.stringify(dataIn) : String(dataIn));
    const c = String(input.api) + dataStr;
    const x4Label = dataIn == null || dataIn === '' ? '' : (typeof dataIn === 'object' ? 'object' : 'string');
    const md5Full = md5(utf8Bytes(c));
    const md5Url = md5(utf8Bytes(String(input.api)));
    const fullLen = utf8Bytes(c).length;
    const stage = input.envConst != null ? input : null;
    if (!stage) throw new Error('envConst required');
    if (!Array.isArray(input.envFpTail) || input.envFpTail.length !== 14) throw new Error('envFpTail required (14 bytes)');
    const x3 = signTier({
        api: input.api,
        data: dataStr,
        a1: a1,
        appId: String(input.appId || 'xhs-pc-web'),
        deviceTag: String(input.deviceTag || 'a3'),
        version: version,
        ts: now,
        loadts: input.loadts,
        seq: input.seq,
        envConst: input.envConst,
        envFpTail: input.envFpTail,
        md5FullBytes: md5Full,
        md5UrlBytes: md5Url,
        fullLen: fullLen
    }, input.tier || '0301');
    const appId = String(input.appId || 'xhs-pc-web');
    const xsOptions = { signVersion: input.signVersion, appId: appId, platform: input.platform };
    if (appId === 'xhs-pc-web') xsOptions.x5 = bytesToHex(md5Full);
    const xs = encodeXs(x3, x4Label, xsOptions);
    const xt = input.xt != null ? String(input.xt) : String(now);
    return { x3: x3, xs: xs, xt: xt };
}

// ==================== X-S-Common（xs_common.js 移植） ====================

function xsCommon(a1, xt, xs, dslPair, b1, options) {
    options = options || {};
    if (b1 == null) throw new Error('xsCommon: b1 必须显式传入（允许空字符串）');
    if (!dslPair) throw new Error('xsCommon: dslPair 必传');
    const b1Value = String(b1);
    const webBuild = String(options.webBuild || '6.47.2');
    const coldB1 = b1Value === '';
    const d = {
        s0: 5,
        s1: '',
        x0: String(options.b1b1 || '1'),
        x1: String(options.signVersion || '4.4.3'),
        x2: String(options.platform || 'Windows'),
        x3: String(options.appId || 'xhs-pc-web'),
        x4: webBuild,
        x5: a1,
        x6: '',
        x7: '',
        x8: coldB1 ? null : b1Value,
        x9: gens9(coldB1 ? 'null' : b1Value),
        x10: Number(options.signCount || 0),
        x11: 'normal',
        x12: dslPair
    };
    return base64XS(utf8Bytes(JSON.stringify(d)));
}

// ==================== a1 / webId 生成（common_util.py 移植） ====================

const A1_CHARSET = '0123456789abcdef0123456789abcdef';
function genA1() {
    const tsHex = Date.now().toString(16);
    let randomStr = '';
    for (let i = 0; i < 30; i++) randomStr += A1_CHARSET.charAt(Math.floor(Math.random() * A1_CHARSET.length));
    const aPart = tsHex + randomStr + '5' + '0' + '000';
    const crc = crc32(aPart);
    return (aPart + crc).substring(0, 52);
}
function genWebId(a1) { return md5Hex(String(a1)); }

// ==================== 对外接口 ====================

// 一站式签名：cookie(含a1) + api + data + 会话状态 → 请求头
// state = { loadts, seq, envConst, envFpTail, webBuild?, b1?, dslPair?, tier? }
function xhsSign(cookie, api, data, state) {
    state = state || {};
    const r = signFull({
        api: api,
        data: data,
        cookie: cookie,
        now: Date.now(),
        version: state.version,
        loadts: state.loadts,
        seq: state.seq,
        envConst: state.envConst,
        envFpTail: state.envFpTail,
        tier: state.tier || '0301'
    });
    const out = { 'x-s': r.xs, 'x-t': r.xt };
    if (state.dslPair) {
        const a1m = cookie.match(/a1=([^;]*)/);
        out['x-s-common'] = xsCommon(a1m ? a1m[1] : '', r.xt, r.xs, state.dslPair, state.b1 != null ? state.b1 : '', {
            webBuild: state.webBuild
        });
    }
    return out;
}


// ==================== 登录 cookie 管理 ====================
const COOKIE_LS_KEY = 'xhs_login_cookie';
function getCookie() {
    try {
        if (typeof localStorage !== 'undefined') {
            const s = localStorage.getItem(COOKIE_LS_KEY);
            if (s) return s;
        }
    } catch (e) { }
    return XHS_COOKIE;
}
function saveCookie(c) {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(COOKIE_LS_KEY, c); } catch (e) { }
}

// ==================== 签名请求（x-s / x-t / x-s-common） ====================
// 参考设备指纹（Spider_XHS reference_profile steadyContent 档）
const SIGN_TAIL_HEX = 'f8536767c9b581635e0744fa8415';
const SIGN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
let SIGN_SEQ = 3;
const SIGN_LOADTS = Date.now() - 30000;

function signHeaders(api, data) {
    const cookie = getCookie();
    if (!cookie) return null;
    const h = xhsSign(cookie, api, data || '', {
        envConst: 1352,
        envFpTail: hexToBytes(SIGN_TAIL_HEX),
        loadts: SIGN_LOADTS,
        seq: ++SIGN_SEQ,
        tier: '0301',
        dslPair: 'dsllt;_dsl',
        b1: '',
        webBuild: '6.47.2'
    });
    return h;
}

// 带签名的 GET（登录态 cookie 必需）
async function signedGet(host, api) {
    const cookie = getCookie();
    if (!cookie) return null;
    const h = signHeaders(api, '');
    if (!h) return null;
    const r = await withTimeout($fetch.get(host + api, {
        headers: {
            'User-Agent': SIGN_UA,
            'Accept': 'application/json, text/plain, */*',
            'Cookie': cookie,
            'x-s': h['x-s'],
            'x-t': h['x-t'],
            'x-s-common': h['x-s-common'] || '',
            'Referer': 'https://www.xiaohongshu.com/'
        }
    }), 6000, null);
    const txt = bodyOf(r);
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (e) { return null; }
}

// 带签名的 POST（JSON body）
async function signedPost(host, api, dataObj) {
    const cookie = getCookie();
    if (!cookie) return null;
    const bodyStr = JSON.stringify(dataObj);
    const h = signHeaders(api, dataObj);
    if (!h) return null;
    const doer = (typeof $fetch.post === 'function') ? $fetch.post : null;
    if (!doer) return null;
    const r = await withTimeout(doer(host + api, bodyStr, {
        headers: {
            'User-Agent': SIGN_UA,
            'Accept': 'application/json, text/plain, */*',
            'Content-Type': 'application/json;charset=UTF-8',
            'Cookie': cookie,
            'x-s': h['x-s'],
            'x-t': h['x-t'],
            'x-s-common': h['x-s-common'] || '',
            'Referer': 'https://www.xiaohongshu.com/'
        }
    }), 6000, null);
    const txt = bodyOf(r);
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (e) { return null; }
}

// ==================== 按主播昵称搜当前直播间（登录态路线） ====================
// 返回 { roomId, hostId, title, cover, status } 或 null
// 实现走 onebox 搜索建议（biz_type 依次尝试用户/直播类型），对响应做防御式解析
async function findLiveRoomByHost(nick) {
    const cookie = getCookie();
    if (!cookie || !nick) return null;
    const searchId = Date.now().toString(36) + Math.floor(Math.random() * 1e8).toString(36);
    const reqId = Math.floor(Math.random() * 2147483646) + '-' + Date.now();
    // onebox POST（biz_type 候选：用户 / 直播）
    const bizTypes = ['web_search_user', 'web_search_live', 'web_search'];
    for (let i = 0; i < bizTypes.length; i++) {
        const res = await signedPost('https://edith.xiaohongshu.com',
            '/api/sns/web/v1/search/onebox',
            { keyword: String(nick), search_id: searchId, biz_type: bizTypes[i], request_id: reqId });
        if (!res || !res.success) continue;
        const txt = JSON.stringify(res);
        // 防御式找 roomId：搜索结果里扫直播间特征
        const m = txt.match(/"(?:room_id|roomId)"\s*:\s*"?(\d{15,25})"?/);
        if (m) {
            const roomId = m[1];
            const ri = await withTimeout(fetchRoom(roomId), 3000, null);
            if (ri && ri.status === 2) {
                return { roomId: roomId, hostId: ri.hostId || '', title: ri.title, cover: ri.cover, status: ri.status };
            }
        }
    }
    return null;
}

const UA_M = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const PAGE_BASE = 'https://www.xiaohongshu.com/livestream/';
const M3U8_BASE = 'http://live-source-play.xhscdn.com/live/';

const appConfig = {
    ver: 202611248,
    title: '小红书直播',
    site: 'https://www.xiaohongshu.com',
    tabs: [
        { name: '直播间', ext: { rooms: 1 }, hasMore: false }
    ]
};

async function getConfig() { return JSON.stringify(appConfig); }

// 主播 hostId -> 最近一次解析到的 roomId（粘贴新链接时自动写入）
// 优先持久化到 localStorage（环境支持则重启不丢），否则退化为会话内存
const HOST_ROOMS = {};
function loadBound() {
    try {
        if (typeof localStorage !== 'undefined') {
            const s = localStorage.getItem('xhs_host_rooms');
            if (s) { const o = JSON.parse(s); for (const k in o) HOST_ROOMS[k] = String(o[k]); }
        }
    } catch (e) { }
}
function saveBound() {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('xhs_host_rooms', JSON.stringify(HOST_ROOMS));
    } catch (e) { }
}
loadBound();

function parseExt(ext) {
    if (!ext) return {};
    if (typeof ext === 'string') { try { return JSON.parse(ext) || {}; } catch (e) { return {}; } }
    return ext;
}

function bodyOf(res) {
    if (res === null || res === undefined) return '';
    if (typeof res === 'string') return res;
    if (typeof res === 'object') {
        const cands = [res.data, res.body, res.text, res.response, res.raw];
        for (let i = 0; i < cands.length; i++) if (typeof cands[i] === 'string' && cands[i]) return cands[i];
    }
    return '';
}

function lSleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// 竞速超时：ms 内没结果就返回 fallback，防止设备端请求挂起拖死整个列表
function withTimeout(p, ms, fallback) {
    return Promise.race([p, lSleep(ms).then(function () { return fallback; })]);
}

function unesc(s) {
    return String(s || '').replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
}

// 数字串 = 场次 roomId；24 位 hex = 主播固定 host_id
function isHostId(id) { return /^[0-9a-f]{24}$/.test(String(id)); }

// 签名接口取房间信息（需登录 cookie）：比 H5 页面稳定，且直接给出免签名流地址
async function fetchRoomApi(roomId) {
    if (!getCookie()) return null;
    try {
        const j = await withTimeout(signedGet('https://live-room.xiaohongshu.com',
            '/api/sns/red/live/web/v1/room/current_room_info?room_id=' + encodeURIComponent(roomId)), 5000, null);
        if (!j || !j.success || !j.data) return null;
        const ri = j.data.room_info || {}, hi = j.data.host_info || {};
        let sources = [];
        try {
            const pc = JSON.parse(ri.pull_config || '{}');
            [].concat(pc.h264 || [], pc.h265 || []).forEach(function (q) {
                if (q && q.master_url) sources.push(q.master_url);
            });
        } catch (e) { }
        // m3u8 优先（flv 是无限流，播放器兼容性略差）
        sources.sort(function (a, b) { return (b.indexOf('.m3u8') > 0 ? 1 : 0) - (a.indexOf('.m3u8') > 0 ? 1 : 0); });
        const viewer = String(ri.display_count || ri.display_viewer_count || '');
        return {
            title: unesc(ri.room_title) || '直播间',
            cover: unesc(ri.room_cover) || '',
            status: Number(ri.status) || 0,
            viewer: viewer,
            sources: sources,
            roomId: String(ri.room_id || roomId),
            hostId: String(hi.user_id || '')
        };
    } catch (e) { return null; }
}

// 拉移动端 SSR，解析房间信息（免登录免 token）
async function fetchRoomSSR(roomId) {
    try {
        const r = await $fetch.get(PAGE_BASE + roomId, { headers: { 'User-Agent': UA_M } });
        const html = bodyOf(r);
        if (!html || html.length < 500) return null;
        // 主播固定 ID：SSR 里 host_id=<24位hex>
        const hm = html.match(/host_id=([0-9a-f]{24})/);
        const hostId = hm ? hm[1] : '';
        // 提取 liveStream 状态块（平衡括号截取）
        const i = html.indexOf('"liveStream":');
        if (i < 0) return null;
        let raw = html.substring(i + 13);
        let depth = 0, end = -1, inStr = false, esc = false;
        for (let k = 0; k < raw.length; k++) {
            const c = raw.charAt(k);
            if (esc) { esc = false; continue; }
            if (c === '\\') { esc = true; continue; }
            if (c === '"') { inStr = !inStr; continue; }
            if (inStr) continue;
            if (c === '{') depth++;
            else if (c === '}') { depth--; if (depth === 0) { end = k + 1; break; } }
        }
        if (end < 0) return null;
        const j = JSON.parse(raw.substring(0, end));
        const ri = j && j.roomData && j.roomData.roomInfo ? j.roomData.roomInfo : null;
        if (!ri) return null;
        let sources = [];
        try {
            const pc = JSON.parse(ri.pullConfig || '{}');
            sources = (pc.h264 || []).map(function (x) { return x.master_url; }).filter(Boolean);
        } catch (e) { }
        return {
            title: unesc(ri.roomTitle) || '直播间',
            cover: unesc(ri.roomCover) || '',
            status: Number(ri.status) || 0,
            viewer: String(ri.displayViewerCount || ''),
            sources: sources,
            roomId: String(roomId),
            hostId: hostId
        };
    } catch (e) { return null; }
}

// 统一取房间信息：先 H5 页面（免登录、快），失败再走签名接口（需 cookie、更稳）
async function fetchRoom(roomId) {
    let ri = null;
    try { ri = await fetchRoomSSR(roomId); } catch (e) { }
    if (ri && ri.status !== undefined && ri.title) return ri;
    const api = await fetchRoomApi(roomId);
    return api || ri;
}

// 解析清单条目 → 实际要查的 roomId + 房间信息
// hostId 条目：走 HOST_ROOMS 记忆（在搜索框粘贴该主播新链接即完成绑定）
async function resolveEntry(id, note) {
    const idS = String(id);
    if (!isHostId(idS)) {
        let ri = null;
        try { ri = await withTimeout(fetchRoom(idS), 2500, null); } catch (e) { }
        return { roomId: idS, info: ri, label: note || '' };
    }
    const mem = HOST_ROOMS[idS];
    if (mem) {
        let ri = null;
        try { ri = await withTimeout(fetchRoom(mem), 2500, null); } catch (e) { }
        // 记忆房间仍属于这位主播 → 继续跟随
        if (ri && (!ri.hostId || ri.hostId === idS)) return { roomId: mem, info: ri, label: note || '' };
        delete HOST_ROOMS[idS]; saveBound(); // 失效，解绑
    }
    // 登录态自动跟随：有 cookie 时按备注名/昵称搜索当前直播间
    if (getCookie() && note) {
        try {
            const found = await findLiveRoomByHost(note);
            if (found && found.roomId) {
                HOST_ROOMS[idS] = found.roomId; saveBound();
                return { roomId: found.roomId, info: { title: found.title, cover: found.cover, status: found.status, viewer: '' }, label: note || '' };
            }
        } catch (e) { }
    }
    return { roomId: null, info: null, label: note || '' };
}

async function getCards(ext) {
    // 外层兜底：任何异常都必须返回至少一张卡片，绝不给客户端空响应
    try {
        ext = parseExt(ext);
        const pg = Number(ext.page || ext.pg || 0);
        if (pg > 1) return JSON.stringify({ list: [], hasMore: false, pagecount: 1 });
        const list = [];
        for (let i = 0; i < ROOMS.length; i++) {
            const row = ROOMS[i];
            // hostId 条目（自动化载体）：没填 cookie 时自动隐藏，不出现在列表里
            if (isHostId(String(row[0])) && !getCookie()) continue;
            const re = await resolveEntry(row[0], row[1]);
            const ri = re.info;
            let remarks;
            if (!re.roomId) {
                remarks = getCookie() ? '当前未在播或搜索未命中' : '未绑定';
            } else if (ri) {
                remarks = ri.status === 2 ? '直播中 · ' + ri.viewer : (ri.status ? '未播(status ' + ri.status + ')' : '未播');
            } else {
                remarks = '点击尝试播放';
            }
            list.push({
                vod_id: 'live_' + row[0],
                vod_name: re.label || (ri && ri.title) || (re.roomId ? ('直播间 ' + re.roomId) : ('主播 ' + row[0])),
                vod_pic: (ri && ri.cover) || '',
                vod_remarks: remarks,
                ext: { live: 1, roomId: re.roomId || row[0], hostId: isHostId(String(row[0])) ? String(row[0]) : '' }
            });
        }
        return JSON.stringify({ list: list, hasMore: false, pagecount: 1 });
    } catch (e) {
        const list = ROOMS.map(function (row) {
            return {
                vod_id: 'live_' + row[0],
                vod_name: row[1] || ('直播间 ' + row[0]),
                vod_pic: '',
                vod_remarks: '点击尝试播放',
                ext: { live: 1, roomId: row[0] }
            };
        });
        return JSON.stringify({ list: list, hasMore: false, pagecount: 1 });
    }
}

function getTracks(ext) {
    ext = parseExt(ext);
    if (ext.live === undefined || !ext.roomId) return JSON.stringify({ list: [] });
    return JSON.stringify({
        list: [{ title: '直播间 · 直播中', tracks: [{ name: '原画', ext: { live: 1, roomId: String(ext.roomId) } }] }]
    });
}

// 探测一条流：m3u8 可下且含 #EXTM3U 即可用（4 秒竞速防挂起）
// flv 是无限流，探测会一直下载拖死播放，不做验证直接当备选交付
async function probeSrc(url) {
    try {
        if (url.indexOf('.m3u8') > 0) {
            const r = await withTimeout(
                $fetch.get(url, { headers: { 'User-Agent': UA_M, 'Range': 'bytes=0-65535' } }),
                4000, null);
            const txt = bodyOf(r);
            return !!(txt && String(txt).indexOf('#EXTM3U') >= 0);
        }
        return true;
    } catch (e) { return false; }
}

async function getPlayinfo(ext) {
    ext = parseExt(ext);
    if (ext.live === undefined || !ext.roomId) return JSON.stringify({ urls: [] });
    let roomId = String(ext.roomId);
    let sources = [];
    // hostId 条目：先查记忆映射换出真实 roomId
    if (isHostId(roomId)) {
        roomId = HOST_ROOMS[roomId] || '';
        if (!roomId) return JSON.stringify({ urls: [] });
    }
    // 取真实流地址：有 cookie 优先签名接口（最稳），否则走 H5 页面；都失败按规律直拼
    try {
        let ri = null;
        if (getCookie()) ri = await withTimeout(fetchRoomApi(roomId), 4500, null);
        if (!ri) ri = await withTimeout(fetchRoomSSR(roomId), 3000, null);
        if (ri) {
            if (ri.hostId) { HOST_ROOMS[ri.hostId] = roomId; saveBound(); }
            if (ri.sources && ri.sources.length) sources = ri.sources;
        }
    } catch (e) { }
    if (!sources.length) {
        sources = [
            M3U8_BASE + roomId + '.m3u8',
            'http://live-source-play-bak-tx.xhscdn.com/live/' + roomId + '.flv',
            'http://live-source-play-hw.xhscdn.com/live/' + roomId + '.flv'
        ];
    }
    // 顺序探测（m3u8 优先），第一个可用的立即交付
    try {
        for (let i = 0; i < sources.length; i++) {
            if (await probeSrc(sources[i])) {
                return JSON.stringify({ urls: [sources[i]], headers: [{ 'User-Agent': UA_M }] });
            }
        }
    } catch (e) { }
    // 探测全挂仍交付主地址（播放器自己可能拉得动）
    return JSON.stringify({ urls: [sources[0]], headers: [{ 'User-Agent': UA_M }] });
}

async function search(kw) {
    const q = String(kw || '').trim();
    if (!q) return JSON.stringify({ list: [], hasMore: false, pagecount: 1 });

    // 分支 0：cookie 导入（特征：含 web_session= 或同时含 a1= 与 webId=）
    if (q.indexOf('web_session=') >= 0 || (q.indexOf('a1=') >= 0 && q.indexOf('webId=') >= 0)) {
        const hasSession = q.indexOf('web_session=') >= 0;
        if (hasSession) {
            saveCookie(q);
            return JSON.stringify({
                list: [{
                    vod_id: 'cookie_ok', vod_name: '✅ 登录 cookie 已导入并保存',
                    vod_pic: '', vod_remarks: '主播收藏将全自动跟随，重启不丢失', ext: {}
                }],
                hasMore: false, pagecount: 1
            });
        }
        return JSON.stringify({
            list: [{ vod_id: 'cookie_bad', vod_name: 'cookie 缺少 web_session，无法用于登录', vod_pic: '', vod_remarks: '请复制完整 Cookie 整行', ext: {} }],
            hasMore: false, pagecount: 1
        });
    }

    // 分支 1：粘贴完整直播间链接或纯数字 roomId
    const m = q.match(/livestream\/(\d{10,30})/) || q.match(/^(\d{10,30})$/);
    if (m) {
        const roomId = m[1];
        let ri = null;
        try { ri = await withTimeout(fetchRoom(roomId), 3000, null); } catch (e) { }
        // 关键：解析到主播 hostId 就写入跟随记忆 —— 清单里同主播的 host_id 条目自动跟到本场
        if (ri && ri.hostId) { HOST_ROOMS[ri.hostId] = roomId; saveBound(); }
        return JSON.stringify({
            list: [{
                vod_id: 'live_' + roomId,
                vod_name: (ri && ri.title) || ('直播间 ' + roomId),
                vod_pic: (ri && ri.cover) || '',
                vod_remarks: ri
                    ? (ri.status === 2
                        ? (ri.hostId ? '直播中 · ' + ri.viewer + ' · 已绑定主播' : '直播中 · ' + ri.viewer)
                        : '未播(status ' + ri.status + ')')
                    : '获取失败',
                ext: { live: 1, roomId: roomId }
            }],
            hasMore: false, pagecount: 1
        });
    }

    // 分支 2：按主播昵称搜索当前直播间（需登录 cookie）
    if (getCookie()) {
        try {
            const found = await findLiveRoomByHost(q);
            if (found && found.roomId) {
                if (found.hostId) { HOST_ROOMS[found.hostId] = found.roomId; saveBound(); }
                return JSON.stringify({
                    list: [{
                        vod_id: 'live_' + found.roomId,
                        vod_name: found.title || ('直播间 ' + found.roomId),
                        vod_pic: found.cover || '',
                        vod_remarks: '直播中 · 搜索命中',
                        ext: { live: 1, roomId: found.roomId }
                    }],
                    hasMore: false, pagecount: 1
                });
            }
        } catch (e) { }
        return JSON.stringify({
            list: [{ vod_id: 'nfh', vod_name: '未搜到「' + q + '」的直播', vod_pic: '', vod_remarks: '可粘贴直播间链接直接播放', ext: {} }],
            hasMore: false, pagecount: 1
        });
    }

    // 无 cookie：只支持链接/roomId
    return JSON.stringify({
        list: [{ vod_id: 'nocookie', vod_name: '支持：粘贴直播间链接 / roomId / 登录cookie / 主播昵称(需cookie)', vod_pic: '', vod_remarks: '', ext: {} }],
        hasMore: false, pagecount: 1
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { appConfig, getConfig, getCards, getTracks, getPlayinfo, search };
}
