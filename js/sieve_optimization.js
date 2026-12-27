/* Imagus Modern: source-guarded, runtime-only Sieve optimization overlay. */
"use strict";
var SieveOptimization = (function () {
    var storageKey = "imagusSieveOverlayEnabledV1";
    var source = ":\nconst x=new XMLHttpRequest(), n=this.node?.href, url=(n&&/www\\.reddit\\.com\\/r\\/[\\w-]+\\/comments\\/\\w+\\/.+/.test(n) ? n : 'https://www.reddit.com/comments/'+$[1])+(location.hostname!=='www.reddit.com' ? '#reddit_post_header' : '');\nx.open('GET',url,false);\nx.send();\n$._=x.responseText.match(/<shreddit-post\\s.+?<rpl-dropdown class=\"share-dropdown-menu/s)[0];\nconst album=[...$._.matchAll(/object-contain relative z-1\" loading=\"lazy\" src=\"([^\"]+)/g)].map(i=>[i[1]]);\nconst media=($._.match(/<img src=\"([^\"]+)\" alt=\"r\\//)?.[1]?.replace(/(?:cf\\.)preview(\\.redd.it\\/)(?:[\\w%]+-)*([^?]+).*/,'i$1$2') || $._.match(/data-post-media-primary[^>]+srcset=\"(?:\\S+\\s\\d+w, )*(\\S+)/)?.[1] || $._.match(/<shreddit-player src=\"([^\"?]+)/)?.[1]?.replace(/&amp;/g,'&'))?.replace(/\\/\\/(?:cf\\.)?preview/,'//i');\nconst link=$._.match(/content-href=\"([^\"]+)/)?.[1]?.replace(/&amp;/g,'&');\nreturn album.length ? album : !link.includes('v.redd.it/')&&media ? /\\.m(?:pd|3u8)/.test(media) ? {loop:media} : media : (link&&(!link.includes($[1])||/\\.m(?:pd|3u8)/.test(link)) ? link.includes('.gif') ? link : {loop:link} : '')\n\n// old json code for refernce\n/*$ = JSON.parse($._).data.children[0].data\nif ($.crosspost_parent&&$.crosspost_parent_list?.length) $ = $.crosspost_parent_list[0]\n\nconst loop = !$?.url.includes('.reddit.com/')&&this.find({href: $.url})\nif(loop !== false && loop !== '')return {loop:$.url}\n\nif ($.preview?.images?.[0]?.variants?.mp4?.source.url) {\n    return [$.preview.images[0].variants.mp4.source.url + '#mp4', $.title]\n}\n\nif ($.preview?.reddit_video_preview?.hls_url) {\n    return { loop: $.preview?.reddit_video_preview?.hls_url }\n}\n\n// prevent looping to the same page\n//if ($.url.includes($.permalink)) return true;\n\nreturn !$.url.includes($.permalink) && ($.is_video || $.is_gallery || this.TRG?.matches?.('faceplate-img') || ['youtube.com', 'youtu.be'].includes($.domain)) ? { loop: $.url } : $.preview?.images?.map(i=>i?.source?.url) || Object.values($.media_metadata||{})?.map(i=>i.s?.u) || true*/";
    var replacement = ":\nconst n = this.node?.href;\nconst url = (n && /www\\.reddit\\.com\\/r\\/[\\w-]+\\/comments\\/\\w+\\/.+/.test(n)\n  ? n\n  : 'https://www.reddit.com/comments/' + $[1]) +\n  (location.hostname !== 'www.reddit.com' ? '#reddit_post_header' : '');\n\n// Asynchronous XHR deliberately retains the original request mechanism,\n// origin permissions and response format. Imagus v2.4 handles Promise results.\nreturn new Promise((resolve, reject) => {\n  const x = new XMLHttpRequest();\n  x.open('GET', url, true);\n  x.timeout = 10000;\n  x.onload = () => {\n    if (x.status < 200 || x.status >= 300) {\n      reject(new Error('REDDIT_post HTTP ' + x.status));\n      return;\n    }\n    resolve(x.responseText);\n  };\n  x.onerror = () => reject(new Error('REDDIT_post network error'));\n  x.ontimeout = () => reject(new Error('REDDIT_post timed out'));\n  x.onabort = () => reject(new Error('REDDIT_post aborted'));\n  try { x.send(); } catch (error) { reject(error); }\n}).then(html => {\n  const match = html.match(/<shreddit-post\\s.+?<rpl-dropdown class=\"share-dropdown-menu/s);\n  if (!match) return '';\n  $._ = match[0];\n  const album=[...$._.matchAll(/object-contain relative z-1\" loading=\"lazy\" src=\"([^\"]+)/g)].map(i=>[i[1]]);\n  const media=($._.match(/<img src=\"([^\"]+)\" alt=\"r\\//)?.[1]?.replace(/(?:cf\\.)preview(\\.redd.it\\/)(?:[\\w%]+-)*([^?]+).*/,'i$1$2') || $._.match(/data-post-media-primary[^>]+srcset=\"(?:\\S+\\s\\d+w, )*(\\S+)/)?.[1] || $._.match(/<shreddit-player src=\"([^\"?]+)/)?.[1]?.replace(/&amp;/g,'&'))?.replace(/\\/\\/(?:cf\\.)?preview/,'//i');\n  const link=$._.match(/content-href=\"([^\"]+)/)?.[1]?.replace(/&amp;/g,'&');\n  return album.length ? album : !link?.includes('v.redd.it/')&&media ? /\\.m(?:pd|3u8)/.test(media) ? {loop:media} : media : (link&&(!link.includes($[1])||/\\.m(?:pd|3u8)/.test(link)) ? link.includes('.gif') ? link : {loop:link} : '')\n});";
    // Lightweight session-only lifecycle counters. No URLs or rule content stored.
    var statistics = { cacheRebuilds: 0, compatible: 0, skippedChanged: 0,
        skippedDisabled: 0, alreadyCustomized: 0, unavailable: 0, lastRebuildAt: null };
    var enabled = true;
    var state = { rule: "REDDIT_post", status: "not-loaded", reason: "Waiting for Sieve rules", originalSha256: "a47bdb3c1be15322dc9228b033931824ae7e0ae5853a33989aa6d3d50eacb5da", active: false };
    try { enabled = localStorage.getItem(storageKey) !== "false"; } catch (_) {}
    // Only the bundled Flickr rule with the retired API key is affected.
    // Preserve custom keys, edited rules and future upstream replacements.
    var legacyFlickr = {"link":"^(?:secure\\.)?flickr\\.com/photos/[^/]+/(\\d+)/?(?:in/.+|lightbox/?|sizes.+|\\?.+|#/photos/.+)?$","img":"^(?:(?:farm|c)\\d+\\.|live\\.)?static\\.?flickr\\.com/(?:\\d+/){1,2}(\\d+)_[\\da-f]+(?:_[sqtmn])?\\.jpg$","res":":\nlet res=[];\nlet sizeAr=JSON.parse($._).sizes.size;\nlet last=sizeAr.pop();\nif (last.media=='video') {\n\tlet best_quality=0;\n\tlet best_videoUrl='';\n\tdo {\n\t\tif (parseInt(last.height) > best_quality) {\n\t\t\tbest_quality=parseInt(last.height);\n\t\t\tbest_videoUrl=last.source;\n\t\t}\n\t\tlast=sizeAr.pop();\n\t} while (last.media=='video');\n\tres.push([best_videoUrl+'#mp4']);\n}\nelse {\n\tres.push([last.source]);\n}\nreturn res;\n","url":"https://api.flickr.com/services/rest/?photo_id=$1&method=flickr.photos.getSizes&format=json&nojsoncallback=1&api_key=9bb671af308f509d0c82146cbc936b3c"};
    function apply(name, rule) {
        if (name === "R_Flickr" && enabled && rule && !rule.off && !rule.to &&
            Object.keys(legacyFlickr).every(function (key) { return rule[key] === legacyFlickr[key]; })) {
            rule.url = ": /^flickr\\.com\\/photos\\//i.test($[0]) ? 'https://www.'+$[0].split(/[?#]/)[0].split('/').slice(0,4).join('/')+'/' : 'https://www.flickr.com/photo.gne?id='+$[1]";
            rule.res = ":\nconst tags = $._.match(/<meta\\b[^>]*>/gi) || [];\nfor (const tag of tags) {\n    if (!/\\bproperty=[\"']og:image[\"']/i.test(tag)) continue;\n    const src = tag.match(/\\bcontent=[\"']([^\"']+)[\"']/i)?.[1];\n    if (!src || !/^https:\\/\\/(?:live|farm\\d+)\\.staticflickr\\.com\\//i.test(src)) continue;\n    const photo = src.match(/\\/(\\d+)_\\w+/);\n    if (photo && photo[1] === $[1]) return src.replace(/&amp;/g, '&');\n}\nreturn \"\";";
            return rule;
        }
        if (name !== "REDDIT_post") return rule;
        state = { rule: name, status: "", reason: "", originalSha256: "a47bdb3c1be15322dc9228b033931824ae7e0ae5853a33989aa6d3d50eacb5da", active: false };
        if (!rule || rule.off || typeof rule.res !== "string") {
            statistics.unavailable++;
            state.status = "unavailable";
            state.reason = "Rule disabled or missing script";
        } else if (rule.res === replacement) {
            statistics.alreadyCustomized++;
            state.status = "already-customized";
            state.reason = "Stored Sieve already contains the tested async implementation; no overlay applied";
        } else if (rule.res !== source) {
            statistics.skippedChanged++;
            state.status = "upstream-changed";
            state.reason = "Source differs from tested original; using the new community rule unchanged";
        } else if (!enabled) {
            statistics.skippedDisabled++;
            state.status = "disabled";
            state.reason = "Local overlay disabled; using original community rule";
        } else {
            // This edits only the in-memory clone constructed by cacheSieve().
            rule.res = replacement;
            statistics.compatible++;
            state.status = "active";
            state.reason = "Tested async rule applied to runtime copy; downloaded original is untouched";
            state.active = true;
        }
        return rule;
    }
    function rebuilt() {
        statistics.cacheRebuilds++;
        statistics.lastRebuildAt = new Date().toISOString();
    }
    function info() {
        return { enabled: enabled, rule: state.rule, status: state.status,
            reason: state.reason, active: state.active,
            originalSha256: state.originalSha256,
            persistence: "localStorage", mode: "runtime-only", guard: "exact source match",
            sessionStats: Object.assign({}, statistics) };
    }
    function setEnabled(value) {
        enabled = value === true;
        try { localStorage.setItem(storageKey, String(enabled)); } catch (_) {}
    }
    return { apply: apply, info: info, setEnabled: setEnabled, rebuilt: rebuilt };
})();
