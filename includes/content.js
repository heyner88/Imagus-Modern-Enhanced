/* global buildNodes, platform, app, Port, cfg:true */

"use strict";

// Throttle utility for high-frequency events
function throttle(fn, wait) {
    var last = 0, timeout = null;
    function cancelPending() {
        if (timeout !== null) {
            clearTimeout(timeout);
            timeout = null;
        }
    }
    function throttled() {
        var now = Date.now();
        var args = arguments, ctx = this;
        cancelPending();
        if (now - last >= wait) {
            last = now;
            fn.apply(ctx, args);
        } else {
            timeout = setTimeout(function() {
                timeout = null;
                last = Date.now();
                fn.apply(ctx, args);
            }, wait - (now - last));
        }
    }
    throttled.cancel = function () {
        cancelPending();
        last = 0;
    };
    return throttled;
}

// Share only the raw in-flight GET response within this content-script document.
// Each caller still owns its request ID, rule execution and result.
function createResolverFetchPool() {
    var pending = new Map();
    return function (request, start, complete) {
        var key = !request.post_params && request.cache_revision &&
            typeof request.url === "string" && /^https?:\/\//i.test(request.url)
            ? JSON.stringify([request.cache_revision, request.rule_id, request.url]) : null;
        var entry = key !== null && pending.get(key);
        if (entry && entry.length < 32) {
            entry.push(complete);
            return false;
        }
        var callbacks = [complete], finished = false;
        if (key !== null && !entry && pending.size < 128) pending.set(key, callbacks);
        function finish(payload) {
            if (finished) return;
            finished = true;
            if (key !== null && pending.get(key) === callbacks) pending.delete(key);
            callbacks.forEach(function (callback) {
                try { callback(payload); } catch (error) { console.error(error); }
            });
        }
        try { start(finish); } catch (error) { finish({error: String(error)}); }
        return true;
    };
}
// End resolver fetch pool.

// Optional production policy; no diagnostic capture is required.
function adaptiveHoverDelay(enabled, delay, special, unresolved) {
    return enabled === true && !special && !unresolved && Number.isFinite(delay) &&
        delay >= 250 && delay <= 700 ? Math.min(delay, 250) : delay;
}
// End adaptive hover policy.

// Only reuse the exact descriptor dispatched for the current hover.
// Do not suppress POST, local rules, preload work, or an expired request.
function canReuseHoverResolve(descriptor, currentDescriptor, now) {
    return !!descriptor && descriptor === currentDescriptor &&
        typeof descriptor.URL === "string" && /^https?:\/\/[^\s]+$/i.test(descriptor.URL) &&
        !!descriptor.params && !!descriptor.params.rule && !descriptor.params.rule.skip_resolve &&
        Number.isInteger(descriptor.hoverResolveId) && descriptor.hoverResolveId >= 0 &&
        Number.isFinite(descriptor.hoverResolveSentAt) &&
        now >= descriptor.hoverResolveSentAt && now - descriptor.hoverResolveSentAt < 30000;
}
// End hover resolver dispatch guard.

function parseJSONSetting(value, fallback) {
    if (value && typeof value === "object") {
        return value;
    }

    if (typeof value !== "string") {
        return fallback;
    }

    try {
        return JSON.parse(value.replace(/^\s*\/\/.*$/gm, ""));
    } catch (ex) {
        return fallback;
    }
}

function requestMediaDownload(msg) {
    // Keep the resolver listener intact while Firefox starts this download.
    chrome.runtime.sendMessage(msg, function (started) {
        if (!chrome.runtime.lastError && started === true) return;
        var notice = requestMediaDownload.notice;
        if (!notice || !notice.isConnected) {
            notice = document.createElement("div");
            notice.setAttribute("role", "alert");
            notice.style.cssText = "position:fixed;bottom:16px;left:16px;z-index:2147483647;" +
                "background:#202c3d;color:white;padding:10px 14px;border-radius:6px;" +
                "font:14px sans-serif;pointer-events:none";
            notice.textContent = app.name + " could not start the download. Check download permission and settings.";
            document.documentElement.appendChild(notice);
            requestMediaDownload.notice = notice;
        }
        clearTimeout(requestMediaDownload.timer);
        requestMediaDownload.timer = setTimeout(function () {
            notice.remove();
            requestMediaDownload.notice = null;
        }, 5000);
    });
}

function sanitizeDownloadPart(value) {
    return String(value || "")
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
        .replace(/[. ]+$/g, "")
        .slice(0, 180);
}

function buildDownloadFilename(template, media, extension, index, caption) {
    if (typeof template !== "string" || !template.trim() || !media) {
        return "";
    }

    var src = media.currentSrc || media.src || "";
    var rawName = media.filename || "";
    if (!rawName && src) {
        rawName = src.split(/[?#]/)[0].split("/").pop();
    }
    rawName = rawName || "download";

    var dot = rawName.lastIndexOf(".");
    var name = dot > 0 ? rawName.slice(0, dot) : rawName;
    var title = media._pinCaption !== void 0
        ? media._pinCaption
        : caption || "";
    title = title.split(/\r?\n/)[0].trim();

    var values = {
        name: sanitizeDownloadPart(name) || "download",
        title: sanitizeDownloadPart(title) || sanitizeDownloadPart(name),
        site: sanitizeDownloadPart(window.location.hostname),
        index: String(index || 1),
        // Resolve after URL and MIME detection in the background.
        extension: "{extension}",
    };

    return sanitizeDownloadPart(
        template.replace(/\{(name|title|site|index|extension)\}/gi, function (
            all,
            key
        ) {
            return values[key.toLowerCase()] || "";
        })
    );
}

function normalizeHexColor(value, fallback) {
    var color = typeof value === "string" ? value.trim() : "";
    if (/^#[0-9a-f]{3}$/i.test(color)) {
        color = color.replace(
            /^#(.)(.)(.)$/,
            "#$1$1$2$2$3$3"
        );
    }
    return /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
}

function colorWithAlpha(value, alpha, fallback) {
    var color = normalizeHexColor(value, fallback || "#111827");
    var opacity = Math.max(0, Math.min(1, Number(alpha)));
    return "rgba(" +
        parseInt(color.slice(1, 3), 16) + "," +
        parseInt(color.slice(3, 5), 16) + "," +
        parseInt(color.slice(5, 7), 16) + "," +
        opacity + ")";
}

(function (win, doc) {
    if (win.location.protocol === "safari-extension:") {
        return;
    }

    if (!doc || doc instanceof win.HTMLDocument === false) {
        return;
    }

    var imgDoc = doc.images && doc.images.length === 1 && doc.images[0];

    if (
        imgDoc &&
        imgDoc.parentNode === doc.body &&
        imgDoc.src === win.location.href
    ) {
        return;
    }

    var resolverFetch = createResolverFetchPool();

    var flip = function (el, ori) {
        if (!el.scale) {
            el.scale = { h: 1, v: 1 };
        }

        el.scale[ori ? "h" : "v"] *= -1;
        ori =
            el.scale.h !== 1 || el.scale.v !== 1
                ? "scale(" + el.scale.h + "," + el.scale.v + ")"
                : "";

        if (el.curdeg) {
            ori += " rotate(" + el.curdeg + "deg)";
        }

        el.style[platform["transform"]] = ori;
    };

    var pdsp = function (e, d, p) {
        if (!e || !e.preventDefault || !e.stopPropagation) {
            return;
        }

        if (d === void 0 || d === true) {
            e.preventDefault();
        }

        if (p !== false) {
            e.stopImmediatePropagation();
        }
    };

    var imageSendTo = function (sf) {
        if (
            (!sf.url && !sf.name && !sf.url) ||
            (sf.url && !/^http/.test(sf.url))
        ) {
            alert("Invalid URL! (" + sf.url.slice(0, sf.url.indexOf(":") + 1));
            return;
        }

        var i = 0;
        var urls = [];
        var hosts = cfg.tls.sendToHosts;

        for (; i < hosts.length; ++i) {
            if (
                sf.host === i ||
                (sf.host === void 0 && hosts[i][0][0] === "+")
            ) {
                urls.push(
                    hosts[i][1]
                        .replace("%url", encodeURIComponent(sf.url))
                        .replace("%raw_url", sf.url)
                );
            }
        }

        Port.send({
            cmd: "open",
            url: urls,
            nf: !!sf.nf,
        });
    };

    var checkBG = function (imgs) {
        if (imgs) {
            if (
                Array.isArray(
                    (imgs = imgs.match(
                        /\burl\(([^'"\)][^\)]*|"[^"\\]+(?:\\.[^"\\]*)*|'[^'\\]+(?:\\.[^'\\]*)*)(?=['"]?\))/g
                    ))
                )
            ) {
                // Optimize: Use for loop instead of while with decrement for better performance
                for (var i = 0; i < imgs.length; i++) {
                    imgs[i] = imgs[i].slice(/'|"/.test(imgs[i][4]) ? 5 : 4);
                }

                return imgs;
            }
        }

        return null;
    };

    var checkIMG = (function () {
        // Simple cache for querySelector results within a single function call
        var lastMapName = null;
        var lastImg = null;
        return function (node) {
            var nname = node.nodeName.toUpperCase();
            if (nname === "IMG" || node.type === "image" || nname === "EMBED") {
                return node.src;
            } else if (nname === "CANVAS") {
                return node.toDataURL();
            } else if (nname === "OBJECT" && node.data) {
                return node.data;
            } else if (nname === "AREA") {
                var mapName = node.parentNode.name;
                if (lastMapName !== mapName) {
                    lastImg = doc.querySelector('img[usemap="#' + mapName + '"]');
                    lastMapName = mapName;
                }
                return lastImg ? lastImg.src : null;
            } else if (nname === "VIDEO") {
                var canvas = doc.createElement("canvas");
                canvas.width = node.clientWidth;
                canvas.height = node.clientHeight;
                canvas.getContext("2d").drawImage(node, 0, 0, canvas.width, canvas.height);
                return canvas.toDataURL("image/jpeg");
            } else if (node.poster) {
                return node.poster;
            }
            return null;
        };
    })();

    var mdownstart, winW, winH, topWinW, topWinH;
    var rgxHash = /#(?![?!].).*/;
    var rgxIsSVG = /\.svgz?$/i;
    var createDynamicFunction = (function () {
        // Obtain the content script sandbox's own Function constructor.
        // Using win.Function would invoke the PAGE's constructor, which is
        // subject to the page's Content-Security-Policy (unsafe-eval).
        // A function literal created here lives in the extension sandbox,
        // so .constructor gives the sandbox's Function — unaffected by page CSP.
        var _ctor = (function () {}).constructor;
        return function () {
            return _ctor.apply(null, arguments);
        };
    })();

    var viewportDimensions = function (targetDoc) {
        var d = targetDoc || doc;
        d = (d.compatMode === "BackCompat" && d.body) || d.documentElement;
        var w = d.clientWidth;
        var h = d.clientHeight;

        if (targetDoc) {
            return { width: w, height: h };
        }

        if (w === winW && h === winH) {
            return;
        }

        winW = w;
        winH = h;
        topWinW = w;
        topWinH = h;
    };

    var releaseFreeze = function (e) {
        if (typeof PVI.freeze === "number") {
            PVI.freeze = !cfg.hz.deactivate;
            return;
        }

        if (e.type === "mouseup") {
            if (
                e.target !== PVI.CNT ||
                PVI.videoInteractive() ||
                PVI.fullZm ||
                PVI.pinned ||
                PVI._pinDragging ||
                e.button !== 0
            ) {
                return;
            }

            if (e.ctrlKey || e.shiftKey || e.altKey) {
                return;
            }

            if (PVI.md_x !== e.clientX || PVI.md_y !== e.clientY) {
                return;
            }

            PVI.reset(true);
            return;
        }

        // drag or visibilitychange
        if (PVI.keyup_freeze_on) {
            PVI.keyup_freeze();
        }
    };

    var onMouseDown = function (e) {
        if (!cfg || !e.isTrusted) {
            return;
        }
        if (PVI.CTL_VIDEO_CHROME && PVI.CTL_VIDEO_CHROME.contains(e.target)) return;
        if (PVI.CTL && PVI.CTL.contains(e.target)) {
            PVI._toolbarPointerDown = true;
            return;
        }
        if (PVI._actionsExpanded) PVI.setActionsExpanded(false);
        var route=PVI.mediaPointerRoute(e.target,e.button);
        if (route==="player" || route==="independentCard") return;
        if (route==="dragImage") {
            PVI.beginPinDrag(e);
            return;
        }

        var d =
            doc.compatMode && doc.compatMode[0] === "B"
                ? doc.body
                : doc.documentElement;

        // some browsers (Safari, Firefox) fire mouse events on the window scrollbars
        if (e.clientX >= d.clientWidth || e.clientY >= d.clientHeight) {
            return;
        }

        // don't show the pop-up (if that isn't visible yet) on any mousedown event
        // except on manual activation with right mouse button
        d =
            e.button === 2 &&
            PVI.freeze &&
            PVI.SRC !== void 0 &&
            !cfg.hz.deactivate;

        if (PVI.fireHide && PVI.state < 3 && !d) {
            PVI.m_over({ relatedTarget: PVI.TRG });

            // prevent zooming while selecting text
            if (!PVI.freeze || PVI.lastScrollTRG) {
                PVI.freeze = 1;
            }

            return;
        }

        if (e.button === 0) {
            if (PVI.fullZm) {
                mdownstart = true;

                if (e.ctrlKey || PVI.fullZm !== 2) {
                    return;
                }

                PVI.fullZm = 3;
                if (PVI.CNT === PVI.IMG) {
                    PVI.CNT.style.cursor = "grabbing";
                }
                win.addEventListener("mouseup", PVI.fzDragEnd, true);
                return;
            }

            // Opera doesn't fire mouseup event after dragging an overflow scrollbar
            // Just ignore those cases, so the zooming won't stay suspended
            if (
                platform.opera &&
                ((e.target.clientWidth && e.offsetX >= e.target.clientWidth) ||
                    (e.target.clientHeight &&
                        e.offsetY >= e.target.clientHeight))
            ) {
                return;
            }

            if (e.target === PVI.CNT) {
                PVI.md_x = e.clientX;
                PVI.md_y = e.clientY;
                return;
            }

            // hide the pop-up if that is visible
            if (PVI.fireHide) {
                PVI.m_over({
                    relatedTarget: PVI.TRG,
                    clientX: e.clientX,
                    clientY: e.clientY,
                });
            }

            if (!PVI.freeze || PVI.lastScrollTRG) {
                PVI.freeze = 1;
            }

            return;
        }

        if (e.button !== 2) {
            return;
        }

        if (cfg.hz.actTrigger === "m2") {
            if (PVI.fireHide && d) {
                // so in contextmenu we can determine if it needs loading
                PVI.SRC = {
                    m2:
                        PVI.SRC === null
                            ? PVI.TRG.IMGS_c_resolved
                            : PVI.SRC.m2 || PVI.SRC,
                };
            }

            PVI.freeze = cfg.hz.deactivate;
        } else if (PVI.keyup_freeze_on) {
            PVI.keyup_freeze();
            PVI.freeze = PVI.freeze ? 1 : 0;
        }

        mdownstart = e.timeStamp;

        // context menu should work where the mousedown event happened (Chrome...)
        PVI.md_x = e.clientX;
        PVI.md_y = e.clientY;

        // Removed Chrome-specific code for Firefox-only
    };

    var onContextMenu = function (e) {
        if (
            !mdownstart ||
            e.button !== 2 ||
            PVI.md_x !== e.clientX ||
            PVI.md_y !== e.clientY
        ) {
            if (mdownstart) {
                mdownstart = null;
            }

            // when "enabled when holding right button" is used,
            // the contextmenu should be prevented if the mouse cursor moved (10px radius),
            // except if the pop-up is hidden, and the click happend over PVI.TRG
            if (
                e.button === 2 &&
                (!PVI.fireHide || PVI.state > 2) &&
                (Math.abs(PVI.md_x - e.clientX) > 5 ||
                    Math.abs(PVI.md_y - e.clientY) > 5) &&
                cfg.hz.actTrigger === "m2" &&
                !cfg.hz.deactivate
            ) {
                pdsp(e);
            }

            return;
        }

        var i;
        var elapsed = e.timeStamp - mdownstart >= 300;

        mdownstart = null;

        // TODO: ? maybe not the best combination with single right click
        i =
            PVI.state > 2 &&
            ((elapsed && cfg.hz.fzOnPress === 2) ||
                (!elapsed && !PVI.fullZm && cfg.hz.fzOnPress === 1));

        if (i) {
            PVI.fullzmtoggle(PVI.fullZm ? true : e.shiftKey);
        } else if ((i = PVI.state < 3 && PVI.SRC && PVI.SRC.m2 !== void 0)) {
            if (elapsed) {
                return;
            }
            // set in mousedown above
            PVI.load(PVI.SRC.m2);
            PVI.SRC = void 0;
        } else if (
            elapsed &&
            PVI.state > 2 &&
            !PVI.fullZm &&
            cfg.hz.fzOnPress === 1
        ) {
            return;
        }

        if (i) {
            pdsp(e);
        } else if (e.target === PVI.CNT) {
            pdsp(e, false);
        } else if (
            e.ctrlKey &&
            !elapsed &&
            !e.shiftKey &&
            !e.altKey &&
            cfg.tls.opzoom &&
            PVI.state < 2 &&
            (i =
                checkIMG(e.target) ||
                checkBG(win.getComputedStyle(e.target).backgroundImage))
        ) {
            PVI.TRG = PVI.nodeToReset = e.target;
            PVI.fireHide = true;
            PVI.x = e.clientX;
            PVI.y = e.clientY;
            PVI.set(Array.isArray(i) ? i[0] : i);
            pdsp(e);
        }
    };

    var PVI = {
        TRG: null,
        DIV: null,
        IMG: null,
        CAP: null,
        HLP: doc.createElement("a"),
        anim: {},
        stack: {},
        timers: {},
        resolving: [],
        ruleCandidateCache: new Map(),
        ruleCandidateCacheMax: 256,
        preloadUrlCache: new Map(),
        preloadUrlCacheMax: 512,
        perf: {
            enabled: false,
            findCalls: 0,
            findTotalMs: 0,
            findMaxMs: 0,
            ruleCandidateLookups: 0,
            ruleCandidateCacheHits: 0,
            ruleCandidateRules: 0,
            preloadBatches: 0,
            preloadNodes: 0,
            preloadScanTotalMs: 0,
        },
        lastTRGStyle: { cursor: null, outline: null },
        iFrame: false,
        sievePending: false,
        sieveRequestPending: false,
        _pinDragging: false,
        _endLivePinGesture: null,
        _pinDrag: null,
        pins: [],
        pinZ: 2147483000,
        /* state
		0 - uninitialized - PVI.DIV not created
		1 - hidden - PVI.DIV and PVI.LDR are in the DOM, but not displayed
		2 - hiding - PVI.DIV or PVI.LDR is hiding
		3 - loading - PVI.LDR is visible, but PVI.IMG is hidden
		4 - visible - PVI.IMG is visible
	*/
        state: null,
        pinned: false,
        rgxHTTPs: /^https?:\/\/(?:www\.)?/,
        pageProtocol: win.location.protocol.replace(/^(?!https?:).+/, "http:"),
        palette: {
            load: "#ffffff",
            R_load: "#ffcccc",
            res: "#deffcd",
            R_res: "#ffea80",
            R_js: "#c8c8c8",
            // 'frames': 'rgb(153, 221, 255)',
            // 'pile_frames_bg': 'rgb(120, 210, 255)',
            pile_fg: "#000",
            pile_bg: "rgb(255, 255, 0)",
        },
        updateLoaderStateColors: function () {
            var hz = cfg && cfg.hz ? cfg.hz : {};

            this.palette.load = normalizeHexColor(
                hz.LDRstateLoading,
                "#ffffff"
            );
            this.palette.R_load = normalizeHexColor(
                hz.LDRstateLoadError,
                "#ffcccc"
            );
            this.palette.res = normalizeHexColor(
                hz.LDRstateResolved,
                "#deffcd"
            );
            this.palette.R_res = normalizeHexColor(
                hz.LDRstateResolveError,
                "#ffea80"
            );
            this.palette.R_js = normalizeHexColor(
                hz.LDRstateJsError,
                "#c8c8c8"
            );
        },
        // Chrome, Maxthon cannot send regexes
        convertSieveRegexes: function () {
            var s = cfg.sieve,
                i;

            PVI.ruleCandidateCache.clear();

            if (
                !Array.isArray(s) ||
                !(i = s.length) ||
                typeof (s[0].link || s[0].img) !== "string"
            ) {
                return;
            }

            // Optimize: Use for loop instead of while with decrement
            for (var i = 0; i < s.length; i++) {
                if (s[i].link) {
                    s[i].link = RegExp(
                        s[i].link,
                        s[i].ci && s[i].ci & 1 ? "i" : ""
                    );
                }

                if (s[i].img) {
                    s[i].img = RegExp(
                        s[i].img,
                        s[i].ci && s[i].ci & 2 ? "i" : ""
                    );
                }
            }
        },
        getRuleCandidates: function (URL) {
            var cache = PVI.ruleCandidateCache;

            if (PVI.perf.enabled) {
                PVI.perf.ruleCandidateLookups++;
            }

            if (cache.has(URL)) {
                var cached = cache.get(URL);
                cache.delete(URL);
                cache.set(URL, cached);
                if (PVI.perf.enabled) {
                    PVI.perf.ruleCandidateCacheHits++;
                    PVI.perf.ruleCandidateRules += cached.length;
                }
                return cached;
            }

            var candidates = [];
            var sieve = cfg && Array.isArray(cfg.sieve) ? cfg.sieve : [];

            for (var i = 0; i < sieve.length; i++) {
                var rule = sieve[i];
                var linkMatched = !!(rule.link && rule.link.test(URL));
                var imgMatched =
                    !linkMatched && !!(rule.img && rule.img.test(URL));

                if (linkMatched || imgMatched) {
                    candidates.push({
                        index: i,
                        linkMatched: linkMatched,
                        imgMatched: imgMatched,
                    });
                    // The link-resolution consumer stops at its first matching
                    // rule, including useimg and resolver paths. Do not test
                    // lower-priority rules that it cannot reach.
                    break;
                }
            }

            if (cache.size >= PVI.ruleCandidateCacheMax) {
                cache.delete(cache.keys().next().value);
            }

            cache.set(URL, candidates);
            if (PVI.perf.enabled) {
                PVI.perf.ruleCandidateRules += candidates.length;
            }
            return candidates;
        },
        getLogicalParent: function (node) {
            if (!node) {
                return null;
            }

            if (node.parentNode) {
                return node.parentNode;
            }

            var root = node.getRootNode && node.getRootNode();
            return root && root.host ? root.host : null;
        },
        collectMediaNodes: function (root, selector, nodes, visited) {
            if (!root || !nodes || !selector) {
                return;
            }

            visited = visited || (win.WeakSet ? new win.WeakSet() : []);
            var alreadyVisited = visited.has
                ? visited.has(root)
                : visited.indexOf(root) !== -1;
            if (alreadyVisited) {
                return;
            }
            if (visited.add) {
                visited.add(root);
            } else {
                visited.push(root);
            }

            if (root.nodeType === 1 && root.matches && root.matches(selector)) {
                nodes.push(root);
            }

            var matches = root.querySelectorAll
                ? root.querySelectorAll(selector)
                : [];
            for (var i = 0; i < matches.length; i++) {
                nodes.push(matches[i]);
            }

            var elements = root.querySelectorAll
                ? root.querySelectorAll("*")
                : [];
            for (var j = 0; j < elements.length; j++) {
                if (elements[j].shadowRoot) {
                    PVI.collectMediaNodes(
                        elements[j].shadowRoot,
                        selector,
                        nodes,
                        visited
                    );
                }
            }
        },
        isLikelyMediaTarget: function (target) {
            if (!target || target.nodeType !== 1) {
                return false;
            }

            var selector =
                'a[href], img[src], img[srcset], video, audio, source[src], object, embed, [style*="background-image"]';
            return !!(
                (target.matches && target.matches(selector)) ||
                (target.closest && target.closest(selector))
            );
        },
        requestSieve: function () {
            if (!PVI.sievePending || PVI.sieveRequestPending) {
                return;
            }

            PVI.sieveRequestPending = true;
            Port.listen(PVI.init);
            Port.send({ cmd: "hello", need_sieve: true });
        },
        create: function () {
            if (PVI.DIV) {
                return;
            }

            var x, y, z, p;

            // PVI.BOX could be DIV | LDR
            // PVI.CNT could be IMG (images and SVGs) | VID (video or audio) | IFR (else)

            // PVI.INP = doc.createElement('input'); // helper for focusing
            PVI.HLP = doc.createElement("a");
            PVI.DIV = doc.createElement("div");
            // VIDEOJS WARNING NOTE:
            // You may see the warning: "VIDEOJS: WARN: The element supplied is not included in the DOM"
            // This occurs because some third-party scripts (like video.js) may try to initialize the video element
            // before it is attached to the DOM. This is a known issue in the original Imagus extension as well.
            // The warning does not affect functionality—videos still play as expected.
            // The extension ensures the video element is attached to the DOM before setting src or calling load,
            // but the warning may still appear if a site script accesses the element too early. It is safe to ignore.
            PVI.VID = doc.createElement("video");
            PVI.IMG = doc.createElement("img");
            PVI.LDR = PVI.IMG.cloneNode(false);
            PVI.CNT = PVI.IMG;

            PVI.DIV.IMGS_ =
                PVI.DIV.IMGS_c =
                PVI.LDR.IMGS_ =
                PVI.LDR.IMGS_c =
                PVI.VID.IMGS_ =
                PVI.VID.IMGS_c =
                PVI.IMG.IMGS_ =
                PVI.IMG.IMGS_c =
                    true;

            /*PVI.INP.readOnly = true;
		PVI.INP.style.cssText = 'position: fixed !important; left: 0 !important; top: 0 !important; width: 0; height: 0; margin: 0; padding: 0; opacity: 0 !important';*/

            PVI.DIV.style.cssText =
                "margin: 0; padding: 0; " +
                (cfg.hz.css || "") +
                "border-radius: " +
                Math.max(0, Number(cfg.hz.popupRadius) || 0) +
                "px; box-shadow: " +
                (cfg.hz.popupShadow || "0 0 2px #666") +
                (cfg.hz.cssdim || cfg.hz.backdropEnabled
                    ? ", 0 0 0 2000px " +
                      colorWithAlpha(
                          cfg.hz.backdropColor,
                          cfg.hz.backdropOpacity || cfg.hz.cssdim,
                          "#111827"
                      )
                    : "") +
                ";" +
                "; visibility: visible; cursor: default; display: none; z-index: 2147483647; " +
                "position: fixed !important; box-sizing: content-box !important; left: auto; top: auto; right: auto; bottom: auto; width: auto; height: auto; max-width: none !important; max-height: none !important; ";

            PVI.DIV.curdeg = 0;

            var loaderSize = Math.max(
                16,
                Math.min(120, Number(cfg.hz.LDRsize) || 42)
            );
            var loaderColor = normalizeHexColor(
                cfg.hz.LDRcolor,
                "#4f7cff"
            );
            var loaderPreset = cfg.hz.LDRpreset || "spinner";
            var loaderSource = String(cfg.hz.LDRsrc || "").trim();
            var hasCustomLoader = !!loaderSource;
            var loaderImageSource = loaderSource;
            var loaderAnimated =
                cfg.hz.LDRanimate !== false && !cfg.hz.LDRreducedMotion;
            var loaderSvgSource = "";
            var loaderColorToken = "__IMAGUS_LOADER_COLOR__";
            var loaderSvgTemplate = "";
            var makeLoaderSvg = function (markup, color) {
                loaderSvgTemplate = markup;
                return (
                    "data:image/svg+xml;charset=utf-8," +
                    encodeURIComponent(
                        markup
                            .split(loaderColorToken)
                            .join(color || loaderColor)
                    )
                );
            };

            // Keep old saved values compatible after removing the progress bar.
            if (loaderPreset === "bar") {
                loaderPreset = "spinner";
            }

            var loaderCss =
                "; width: " +
                loaderSize +
                "px !important; height: " +
                loaderSize +
                "px !important;";
            if (loaderPreset === "none") {
                loaderCss += " opacity: 0;";
            } else if (hasCustomLoader) {
                // A custom image should not inherit the built-in ring,
                // shadow, or background treatment from the preset.
                loaderCss +=
                    " border: 0 !important; border-radius: 0 !important; background: transparent !important;" +
                    " box-shadow: none !important; background-clip: border-box !important; object-fit: contain;";
            } else if (loaderPreset === "dots") {
                loaderSvgSource =
                    "data:image/svg+xml;charset=utf-8," +
                    encodeURIComponent(
                        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\">" +
                        (loaderAnimated
                            ? "<style>@keyframes imagusDots{0%,80%,100%{opacity:.25}40%{opacity:1}}.dot{animation:imagusDots 1.2s infinite ease-in-out}.dot2{animation-delay:.15s}.dot3{animation-delay:.3s}</style>"
                            : "") +
                        "<circle class=\"dot\" cx=\"20\" cy=\"50\" r=\"10\" fill=\"" +
                        loaderColorToken +
                        "\"/><circle class=\"dot dot2\" cx=\"50\" cy=\"50\" r=\"10\" fill=\"" +
                        loaderColorToken +
                        "\"/><circle class=\"dot dot3\" cx=\"80\" cy=\"50\" r=\"10\" fill=\"" +
                        loaderColorToken +
                        "\"/></svg>"
                    );
                loaderCss +=
                    " border: 0 !important; border-radius: 0 !important; background: transparent !important;" +
                    " box-shadow: none !important; object-fit: contain;";
            } else if (loaderPreset === "pulse") {
                loaderSvgSource =
                    "data:image/svg+xml;charset=utf-8," +
                    encodeURIComponent(
                        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\">" +
                        "<circle cx=\"50\" cy=\"50\" r=\"18\" fill=\"none\" stroke=\"" +
                        loaderColorToken +
                        "\" stroke-width=\"8\">" +
                        (loaderAnimated
                            ? "<animate attributeName=\"r\" values=\"12;22;12\" dur=\"1.2s\" repeatCount=\"indefinite\"/><animate attributeName=\"opacity\" values=\".35;1;.35\" dur=\"1.2s\" repeatCount=\"indefinite\"/>"
                            : "") +
                        "</circle></svg>"
                    );
                loaderCss +=
                    " border: 0 !important; border-radius: 0 !important; background: transparent !important;" +
                    " box-shadow: none !important; object-fit: contain;";
            } else if (loaderPreset === "magecdn-ring") {
                loaderSvgSource = makeLoaderSvg(
                    "<svg fill=\"" +
                        loaderColorToken +
                        "\" viewBox=\"0 0 24 24\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M12,1A11,11,0,1,0,23,12,11,11,0,0,0,12,1Zm0,19a8,8,0,1,1,8-8A8,8,0,0,1,12,20Z\" opacity=\".25\"/><path d=\"M12,4a8,8,0,0,1,7.89,6.7A1.53,1.53,0,0,0,21.38,12h0a1.5,1.5,0,0,0,1.48-1.75,11,11,0,0,0-21.72,0A1.5,1.5,0,0,0,2.62,12h0a1.53,1.53,0,0,0,1.49-1.3A8,8,0,0,1,12,4Z\">" +
                        (loaderAnimated
                            ? "<animateTransform attributeName=\"transform\" type=\"rotate\" dur=\"0.75s\" values=\"0 12 12;360 12 12\" repeatCount=\"indefinite\"/>"
                            : "") +
                        "</path></svg>"
                );
                loaderCss +=
                    " border: 0 !important; border-radius: 0 !important; background: transparent !important;" +
                    " box-shadow: none !important; object-fit: contain;";
            } else if (loaderPreset === "magecdn-dots") {
                loaderSvgSource = makeLoaderSvg(
                    "<svg fill=\"" +
                        loaderColorToken +
                        "\" viewBox=\"0 0 24 24\" xmlns=\"http://www.w3.org/2000/svg\"><g><circle cx=\"3\" cy=\"12\" r=\"2\"/><circle cx=\"21\" cy=\"12\" r=\"2\"/><circle cx=\"12\" cy=\"21\" r=\"2\"/><circle cx=\"12\" cy=\"3\" r=\"2\"/><circle cx=\"5.64\" cy=\"5.64\" r=\"2\"/><circle cx=\"18.36\" cy=\"18.36\" r=\"2\"/><circle cx=\"5.64\" cy=\"18.36\" r=\"2\"/><circle cx=\"18.36\" cy=\"5.64\" r=\"2\"/>" +
                        (loaderAnimated
                            ? "<animateTransform attributeName=\"transform\" type=\"rotate\" dur=\"1.5s\" values=\"0 12 12;360 12 12\" repeatCount=\"indefinite\"/>"
                            : "") +
                        "</g></svg>"
                );
                loaderCss +=
                    " border: 0 !important; border-radius: 0 !important; background: transparent !important;" +
                    " box-shadow: none !important; object-fit: contain;";
            } else if (loaderPreset === "magecdn-blocks") {
                loaderSvgSource = makeLoaderSvg(
                    "<svg fill=\"" +
                        loaderColorToken +
                        "\" viewBox=\"0 0 24 24\" xmlns=\"http://www.w3.org/2000/svg\">" +
                        "<rect x=\"1\" y=\"1\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate id=\"spinner_oJFS\" begin=\"0;spinner_5T1J.end+0.2s\" attributeName=\"x\" dur=\"0.6s\" values=\"1;4;1\"/><animate begin=\"0;spinner_5T1J.end+0.2s\" attributeName=\"y\" dur=\"0.6s\" values=\"1;4;1\"/><animate begin=\"0;spinner_5T1J.end+0.2s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"0;spinner_5T1J.end+0.2s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"8.33\" y=\"1\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"x\" dur=\"0.6s\" values=\"8.33;11.33;8.33\"/><animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"y\" dur=\"0.6s\" values=\"1;4;1\"/><animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"1\" y=\"8.33\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"x\" dur=\"0.6s\" values=\"1;4;1\"/><animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"y\" dur=\"0.6s\" values=\"8.33;11.33;8.33\"/><animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.1s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"15.66\" y=\"1\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"x\" dur=\"0.6s\" values=\"15.66;18.66;15.66\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"y\" dur=\"0.6s\" values=\"1;4;1\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"8.33\" y=\"8.33\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"x\" dur=\"0.6s\" values=\"8.33;11.33;8.33\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"y\" dur=\"0.6s\" values=\"8.33;11.33;8.33\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"1\" y=\"15.66\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"x\" dur=\"0.6s\" values=\"1;4;1\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"y\" dur=\"0.6s\" values=\"15.66;18.66;15.66\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.2s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"15.66\" y=\"8.33\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"x\" dur=\"0.6s\" values=\"15.66;18.66;15.66\"/><animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"y\" dur=\"0.6s\" values=\"8.33;11.33;8.33\"/><animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"8.33\" y=\"15.66\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"x\" dur=\"0.6s\" values=\"8.33;11.33;8.33\"/><animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"y\" dur=\"0.6s\" values=\"15.66;18.66;15.66\"/><animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.3s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect>" +
                        "<rect x=\"15.66\" y=\"15.66\" width=\"7.33\" height=\"7.33\">" +
                        (loaderAnimated
                            ? "<animate id=\"spinner_5T1J\" begin=\"spinner_oJFS.begin+0.4s\" attributeName=\"x\" dur=\"0.6s\" values=\"15.66;18.66;15.66\"/><animate begin=\"spinner_oJFS.begin+0.4s\" attributeName=\"y\" dur=\"0.6s\" values=\"15.66;18.66;15.66\"/><animate begin=\"spinner_oJFS.begin+0.4s\" attributeName=\"width\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/><animate begin=\"spinner_oJFS.begin+0.4s\" attributeName=\"height\" dur=\"0.6s\" values=\"7.33;1.33;7.33\"/>"
                            : "") +
                        "</rect></svg>"
                );
                loaderCss +=
                    " border: 0 !important; border-radius: 0 !important; background: transparent !important;" +
                    " box-shadow: none !important; object-fit: contain;";
            } else if (loaderPreset === "magecdn-clock") {
                loaderSvgSource = makeLoaderSvg(
                    "<svg fill=\"" +
                        loaderColorToken +
                        "\" viewBox=\"0 0 24 24\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M12,1A11,11,0,1,0,23,12,11,11,0,0,0,12,1Zm0,20a9,9,0,1,1,9-9A9,9,0,0,1,12,21Z\"/><rect x=\"11\" y=\"6\" rx=\"1\" width=\"2\" height=\"7\">" +
                        (loaderAnimated
                            ? "<animateTransform attributeName=\"transform\" type=\"rotate\" dur=\"9s\" values=\"0 12 12;360 12 12\" repeatCount=\"indefinite\"/>"
                            : "") +
                        "</rect><rect x=\"11\" y=\"11\" rx=\"1\" width=\"2\" height=\"9\">" +
                        (loaderAnimated
                            ? "<animateTransform attributeName=\"transform\" type=\"rotate\" dur=\"0.75s\" values=\"0 12 12;360 12 12\" repeatCount=\"indefinite\"/>"
                            : "") +
                        "</rect></svg>"
                );
                loaderCss +=
                    " border: 0 !important; border-radius: 0 !important; background: transparent !important;" +
                    " box-shadow: none !important; object-fit: contain;";
            } else {
                loaderCss +=
                    " border: 3px solid " +
                    loaderColor +
                    "; border-top-color: transparent; border-radius: 50%;";
            }
            if (cfg.hz.LDRblur > 0) {
                loaderCss += " filter: blur(" + Number(cfg.hz.LDRblur) + "px);";
            }
            if (cfg.hz.LDRreducedMotion || loaderPreset === "none") {
                loaderCss += " animation: none !important; transition: none !important;";
            }

            if (
                !loaderImageSource &&
                loaderPreset !== "none" &&
                !loaderSvgSource
            ) {
                loaderSvgSource = makeLoaderSvg(
                    "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" viewBox=\"0 0 100 100\" preserveAspectRatio=\"xMidYMid meet\" fill=\"" +
                        loaderColorToken +
                        "\"><g><path id=\"p\" d=\"M33 42a1 1 0 0 1 55-20 36 36 0 0 0-55 20\"/><use xlink:href=\"#p\" transform=\"rotate(72 50 50)\"/><use xlink:href=\"#p\" transform=\"rotate(144 50 50)\"/><use xlink:href=\"#p\" transform=\"rotate(216 50 50)\"/><use xlink:href=\"#p\" transform=\"rotate(288 50 50)\"/>" +
                        (loaderAnimated
                            ? "<animateTransform attributeName=\"transform\" type=\"rotate\" values=\"360 50 50;0 50 50\" dur=\"1.8s\" repeatCount=\"indefinite\"/>"
                            : "") +
                        "</g></svg>"
                );
            }

            PVI.LDR.wh = [loaderSize, loaderSize];
            var onLDRLoad = function () {
                this.removeEventListener("load", onLDRLoad, false);
                onLDRLoad = null;
                var x = this.style;
                this.wh = [
                    x.width
                        ? parseInt(x.width, 10)
                        : this.naturalWidth || this.wh[0],
                    x.height
                        ? parseInt(x.height, 10)
                        : this.naturalHeight || this.wh[1],
                ];
            };
            PVI.LDR.addEventListener("load", onLDRLoad, false);

            PVI.LDR.alt = "";
            PVI.LDR.draggable = false;
            PVI.LDR.style.cssText =
                (cfg.hz.LDRcss ||
                    "padding: 5px; border-radius: 50% !important; box-shadow: 0px 0px 5px 1px #a6a6a6 !important; background-clip: padding-box; width: 38px; height: 38px") +
                loaderCss +
                "; position: fixed !important; z-index: 2147483647; display: none; left: auto; top: auto; right: auto; bottom: auto; margin: 0; box-sizing: border-box !important; " +
                (cfg.hz.LDRanimate
                    ? platform["transition_css"] +
                      ": background-color .5s, opacity .2s ease, top .15s ease-out, left .15s ease-out"
                    : "");
            if (!hasCustomLoader && loaderSvgTemplate) {
                var loaderTemplate = loaderSvgTemplate;
                PVI.LDR.setLoaderStateColor = function (stateColor) {
                    stateColor = normalizeHexColor(stateColor, loaderColor);
                    if (this._loaderStateColor === stateColor) {
                        return;
                    }

                    this._loaderStateColor = stateColor;
                    this.src = makeLoaderSvg(loaderTemplate, stateColor);
                };
            }
            PVI.LDR.src =
                loaderImageSource ||
                loaderSvgSource ||
                "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHhtbG5zOng9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkveGxpbmsiIHZpZXdCb3g9IjAgMCAxMDAgMTAwIiBwcmVzZXJ2ZUFzcGVjdFJhdGlvPSJ4TWluWU1pbiBub25lIj48Zz48cGF0aCBpZD0icCIgZD0iTTMzIDQyYTEgMSAwIDAgMSA1NS0yMCAzNiAzNiAwIDAgMC01NSAyMCIvPjx1c2UgeDpocmVmPSIjcCIgdHJhbnNmb3JtPSJyb3RhdGUoNzIgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgxNDQgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgyMTYgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgyODggNTAgNTApIi8+PGFuaW1hdGVUcmFuc2Zvcm0gYXR0cmlidXRlTmFtZT0idHJhbnNmb3JtIiB0eXBlPSJyb3RhdGUiIHZhbHVlcz0iMzYwIDUwIDUwOzAgNTAgNTAiIGR1cj0iMS44cyIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiLz48L2c+PC9zdmc+";

            if (loaderPreset === "none") {
                PVI.LDR.removeAttribute("src");
            }

            x =
                "display: none; visibility: inherit !important; background: none; position: relative; width: 100%; height: 100%; max-width: inherit; max-height: inherit; margin: 0; padding: 0; border: 0; object-fit: " +
                (cfg.hz.displayFit || "contain") +
                "; image-rendering: " +
                (cfg.hz.imageSmoothing === false ? "pixelated" : "auto") +
                "; ";

            PVI.IMG.alt = "";
            PVI.IMG.style.cssText =
                x + "; image-orientation: initial !important";
            PVI.IMG.addEventListener("error", PVI.content_onerror);

            PVI.DIV.appendChild(PVI.IMG);

            // Removed Chrome-specific poster for Firefox

            PVI.VID.volume = cfg.hz.mediaVolume / 100;
            PVI.VID.autoplay = true;
            PVI.VID.playsInline = true;
            PVI.VID.disablePictureInPicture = false;
            PVI.VID.style.cssText = x + "box-shadow: 0 0 0 1px #f16529";
            PVI.VID.addEventListener("loadeddata", PVI.content_onready);
            PVI.VID.addEventListener("error", PVI.content_onerror, true);

            // Only append the video element after PVI.DIV is attached to the DOM
            // to avoid warnings from libraries like video.js
            var appendVideo = function() {
                if (PVI.DIV.parentNode) {
                    if (!PVI.VID.parentNode) {
                        PVI.DIV.appendChild(PVI.VID);
                    }
                } else {
                    // Try again on the next animation frame
                    requestAnimationFrame(appendVideo);
                }
            };
            appendVideo();

            if (cfg.hz.thumbAsBG || cfg.hz.history) {
                PVI.IMG.addEventListener("load", PVI.content_onload);
                PVI.VID.addEventListener("canplay", PVI.content_onload);
            }

            if (cfg.hz.hideIdleCursor >= 50) {
                PVI.DIV.cursor_hide = function () {
                    // Opera doesn't support cursor: none
                    PVI.CNT.style.cursor = platform.opera ? "text" : "none";
                    PVI.timers.cursor_hide = null;
                };

                PVI.DIV.addEventListener("mousemove", handleDivEvents, false);
                PVI.DIV.addEventListener("mouseout", handleDivEvents, false);
                PVI.DIV.addEventListener("dragstart", handleDivEvents, true);

                // Throttle mousemove handler to fire at most once every 50ms
                var lastMove = 0;
                function handleDivEvents(e) {
                    switch (e.type) {
                        case "mousemove":
                            var now = Date.now();
                            if (now - lastMove < 50) return;
                            lastMove = now;
                            if (
                                e.target !== PVI.CNT ||
                                (PVI.CNT === PVI.VID &&
                                    PVI.VID.clientHeight - 35 <
                                        (e.offsetY || e.layerY || 0))
                            ) {
                                clearTimeout(PVI.timers.cursor_hide);
                                return;
                            }
                            if (PVI.timers.cursor_hide) {
                                clearTimeout(PVI.timers.cursor_hide);
                            } else {
                                PVI.CNT.style.cursor = "";
                            }
                            PVI.timers.cursor_hide = setTimeout(
                                PVI.DIV.cursor_hide,
                                cfg.hz.hideIdleCursor
                            );
                            break;
                        case "mouseout":
                            if (e.target !== PVI.CNT) {
                                return;
                            }
                            clearTimeout(PVI.timers.cursor_hide);
                            PVI.CNT.style.cursor = "";
                            break;
                        case "dragstart":
                            pdsp(e, false);
                            break;
                    }
                }
            } else if (cfg.hz.hideIdleCursor >= 0) {
                PVI.IMG.style.cursor = platform.opera ? "text" : "none";
            }

            PVI.DIV.addEventListener(
                "dragstart",
                function (e) {
                    pdsp(e, false);
                },
                true
            );

            x = doc.documentElement;
            x.appendChild(PVI.DIV);
            x.appendChild(PVI.LDR);

            PVI.DBOX = {};
            x = win.getComputedStyle(PVI.DIV);
            y = {
                mt: "marginTop",
                mr: "marginRight",
                mb: "marginBottom",
                ml: "marginLeft",
                bt: "borderTopWidth",
                br: "borderRightWidth",
                bb: "borderBottomWidth",
                bl: "borderLeftWidth",
                pt: "paddingTop",
                pr: "paddingRight",
                pb: "paddingBottom",
                pl: "paddingLeft",
            };

            for (z in y) {
                if (z[0] === "m") {
                    PVI.DBOX[z] = parseInt(x[y[z]], 10);
                }

                if (z[1] === "t" || z[1] === "b") {
                    p = z[1] + (z[0] === "p" ? "p" : "bm");
                    PVI.DBOX[p] = (PVI.DBOX[p] || 0) + parseInt(x[y[z]], 10);
                }

                p =
                    (z[1] === "l" || z[1] === "r" ? "w" : "h") +
                    (z[0] === "m" ? "m" : "pb");
                PVI.DBOX[p] = (PVI.DBOX[p] || 0) + parseInt(x[y[z]], 10);
            }

            PVI.anim = {
                maxDelay: 0,
                opacityTransition: function () {
                    // Force the hidden starting state to be committed before
                    // changing opacity/scale, otherwise Firefox can batch
                    // both writes and make the entrance effect imperceptible.
                    if (PVI.BOX === PVI.DIV && PVI.anim.effectEnabled) {
                        PVI.BOX.offsetWidth;
                    }
                    PVI.BOX.style.opacity = PVI.BOX.opacity || "1";
                    if (PVI.anim.transform && PVI.BOX === PVI.DIV) {
                        PVI.BOX.style.transform = "scale(1)";
                    }
                },
            };

            y = platform["transition"];

            if (x[y + "Property"]) {
                p = /,\s*/;
                p = [
                    x[y + "Property"].split(p),
                    x[y + "Duration"].replace(/initial/g, "0s").split(p),
                ];

                PVI.anim.css = x[y] || PVI.DIV.style[y];

                // Improve easing for smoother animations
                PVI.anim.css = PVI.anim.css.replace(/ease/g, 'cubic-bezier(0.4, 0, 0.2, 1)');

                ["opacity", "left", "top", "width", "height", "transform"].forEach(function (
                    el
                ) {
                    var idx = p[0].indexOf(el),
                        val = parseFloat(p[1][idx]) * 1000;

                    if (val > 0 && idx > -1) {
                        PVI.anim[el] = val;

                        if (val > PVI.anim.maxDelay) {
                            PVI.anim.maxDelay = val;
                        }

                        if (el === "opacity" && x.opacity) {
                            PVI.DIV.opacity = "" + Math.max(0.01, x.opacity);
                        }
                    }
                });
            }

            // Add the optional modern popup effect to the existing transition
            // lifecycle. The wrapper is animated, so media sizing and hover
            // positioning remain unchanged.
            var effectEnabled =
                    cfg.hz.popupEffectEnabled !== false &&
                    !cfg.hz.popupEffectReducedMotion,
                effectDuration = Math.max(
                    80,
                    Math.min(500, Number(cfg.hz.popupEffectDuration) || 160)
                ),
                effectTransitions = [];

            if (effectEnabled && cfg.hz.popupEffectFade !== false) {
                PVI.anim.opacity = effectDuration;
                PVI.DIV.style.opacity = "0";
                effectTransitions.push(
                    "opacity " +
                        effectDuration +
                        "ms cubic-bezier(0.4, 0, 0.2, 1)"
                );
            }

            if (effectEnabled && cfg.hz.popupEffectScale !== false) {
                var scaleFrom = Math.max(
                    0.85,
                    Math.min(1, Number(cfg.hz.popupEffectScaleFrom) || 0.96)
                );
                PVI.anim.transform = effectDuration;
                PVI.anim.effectScale = true;
                PVI.anim.effectScaleFrom = "scale(" + scaleFrom + ")";
                PVI.DIV.style.transform = PVI.anim.effectScaleFrom;
                effectTransitions.push(
                    "transform " +
                        effectDuration +
                        "ms cubic-bezier(0.4, 0, 0.2, 1)"
                );
            }

            if (effectTransitions.length) {
                PVI.anim.effectEnabled = true;
                PVI.anim.maxDelay = Math.max(
                    PVI.anim.maxDelay,
                    effectDuration
                );
                PVI.anim.css = PVI.anim.css
                    ? PVI.anim.css + ", " + effectTransitions.join(", ")
                    : effectTransitions.join(", ");
                PVI.DIV.style[platform["transition"]] = PVI.anim.css;
            }

            if (cfg.hz.capText || cfg.hz.capWH) {
                PVI.createCAP();
            }

            PVI.createPopupControls();

            if (!platform.opera && doc.querySelector("embed, object")) {
                // For Opera, setting the background color is enough.
                // Hack to keep the image always on top of embedded content,
                // however doesn't work when the plug-in is in an iframe
                // z-index: -1 is needed, otherwise it'll go over the video element
                PVI.DIV.insertBefore(
                    doc.createElement("iframe"),
                    PVI.DIV.firstElementChild
                );
                PVI.DIV.firstChild.style.cssText =
                    "z-index: -1; width: 100%; height: 100%; position: absolute; left: 0; top: 0; border: 0";
            }

            // The first viewer can be created to show a resolver's loader.
            // Its initial reset must leave that in-flight request scheduled.
            PVI.reset(false, true);
        },
        // The existing stack remains authoritative; no media URLs are copied.
        galleryState: function () {
            var album = PVI.TRG && PVI.TRG.IMGS_album && PVI.stack[PVI.TRG.IMGS_album];
            if (!Array.isArray(album) || album.length < 3 ||
                !Number.isInteger(album[0]) || album[0] < 1 || album[0] >= album.length) return null;
            var count = album.length - 1, index = album[0], cycle = !!cfg.hz.pileCycle;
            return {index:index,count:count,canPrevious:cycle || index > 1,
                canNext:cycle || index < count,cycle:cycle};
        },
        // Keep a bounded window around the current one-based album position.
        legacyVideoPlayer: function () {
            if (!PVI.DIV || !PVI.DIV.querySelector || PVI.CNT !== PVI.IMG) return null;
            var player=PVI.DIV.querySelector("#imagus-extension.imagus-videojs");
            return player && player.parentNode===PVI.DIV && player.querySelector("video.vjs-tech") ? player : null;
        },
        syncLegacyVideo: function () {
            var player=PVI.legacyVideoPlayer();
            if (!player || PVI.state!==4) return;
            player.style.setProperty("pointer-events","auto","important");
            player.style.setProperty("cursor","auto","important");
            player.style.setProperty("z-index","1","important");
            var video=player.querySelector("video.vjs-tech");
            video.style.setProperty("pointer-events","auto","important");
            video.style.setProperty("cursor","auto","important");
            // Scope the changes to this community overlay, not the site's players.
            if (PVI.pinned) PVI._pinRetainLive=true;
            PVI.updatePopupControls();
        },
        watchLegacyVideo: function () {
            if (PVI._legacyVideoObserver || !win.MutationObserver || !PVI.DIV) return;
            PVI._legacyVideoObserver=new win.MutationObserver(function(records){
                // Only react to insertion/removal of the specific player or its video.
                if(records.some(function(r){
                    return Array.from(r.addedNodes).concat(Array.from(r.removedNodes)).some(function(n){
                        return n.nodeType===1 && (n.id==="imagus-extension" ||
                            (n.matches && n.matches("video.vjs-tech")) ||
                            (n.querySelector && n.querySelector("video.vjs-tech")));
                    });
                })) PVI.syncLegacyVideo();
            });
            PVI._legacyVideoObserver.observe(PVI.DIV,{childList:true,subtree:true});
        },
        // Compute capabilities from the current viewer, not from the URL alone.
        // Do not cache: community players can be inserted after the placeholder loads.
        mediaCapabilities: function () {
            var content=PVI.CNT, legacy=null, kind="unknown", surface=content||null;
            if (content) {
                if (content===PVI.VID) kind="nativeVideo";
                else if (PVI._managedVideo && content===PVI._managedVideo.element) kind="managedVideo";
                else if ((legacy=PVI.legacyVideoPlayer())) {kind="legacyVideo";surface=legacy;}
                else if (content===PVI.IMG) kind="image";
            }
            var video=kind==="nativeVideo" || kind==="managedVideo" || kind==="legacyVideo";
            var ready=PVI.state===4;
            return {kind:kind,surface:surface,legacyPlayer:legacy,ready:ready,
                interactiveVideo:ready&&video,
                imageTransforms:content===PVI.IMG && !(ready&&video),
                overlayVideo:kind==="managedVideo" || kind==="legacyVideo",
                nativeVideo:kind==="nativeVideo",
                hoverPadding:ready&&video?24:8};
        },
        // Keep player controls out of generic image gestures. Preserve the
        // readiness-independent protection for asynchronously attached overlays.
        mediaPointerRoute: function (target,button) {
            var media=PVI.mediaCapabilities();
            if (!target) return "default";
            var managed=PVI._managedVideo && PVI._managedVideo.element;
            if ((managed && managed.contains(target)) ||
                (media.legacyPlayer && media.legacyPlayer.contains(target)) ||
                (media.ready && media.nativeVideo && target===media.surface)) return "player";
            if (target.closest && target.closest(".imagus-pinned-card")) return "independentCard";
            if (button===0 && PVI.pinned && media.ready && media.kind==="image" &&
                PVI.DIV && PVI.DIV.contains(target)) return "dragImage";
            return "default";
        },
        // Route focused controls before global shortcuts, including detached cards.
        mediaKeyboardRoute: function (e) {
            var target=e.target, key=e.key;
            if (target && target.closest && target.closest(".imagus-pinned-card")) return "local";
            if (target && cfg.hz.scOffInInput &&
                (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(target.nodeName||""))) return "local";
            if (PVI._actionsExpanded && key==="Escape") return "closeActions";
            if (PVI.state===4 && cfg.keys && cfg.keys.hz_pin && PVI.videoInteractive() &&
                parseHotkey(e,cfg.hz.numpad)===cfg.keys.hz_pin) return "pinVideo";
            if (!target) return "global";
            var media=PVI.mediaCapabilities();
            var managed=PVI._managedVideo && PVI._managedVideo.element;
            if ((managed && managed.contains(target)) ||
                (media.legacyPlayer && media.legacyPlayer.contains(target)) ||
                (media.nativeVideo && target===media.surface)) return "local";
            if ((PVI.CTL && PVI.CTL.contains(target)) ||
                (PVI.CTL_VIDEO_CHROME && PVI.CTL_VIDEO_CHROME.contains(target))) {
                if (key==="Enter" || key===" " || key==="Tab") return "local";
            }
            return "global";
        },
        // Consistent keyboard movement for detached card position and size.
        pinKeyboardDelta: function (key,shift) {
            var step=shift?40:10;
            switch(key) {
                case "ArrowLeft": return {x:-step,y:0,size:-step};
                case "ArrowRight": return {x:step,y:0,size:step};
                case "ArrowUp": return {x:0,y:-step,size:-step};
                case "ArrowDown": return {x:0,y:step,size:step};
                default: return null;
            }
        },
        // Shared capture lifecycle: every session owns exactly its own listeners.
        bindPinGesture: function (move,finish) {
            var active=true;
            var end=function () {
                if (!active) return;
                active=false;
                win.removeEventListener("mousemove",move,true);
                win.removeEventListener("mouseup",end,true);
                win.removeEventListener("blur",end,true);
                finish();
            };
            win.addEventListener("mousemove",move,true);
            win.addEventListener("mouseup",end,true);
            win.addEventListener("blur",end,true);
            return end;
        },
        // Pointer capture keeps a grip active over native video controls.
        bindCapturedPinGesture: function (grip,event,move,finish) {
            var id=event.pointerId, active=true;
            function onMove(e) {
                if (e.pointerId!==id) return;
                if (e.buttons===0) {end();return;}
                move(e);
            }
            function onEnd(e) {if (e.pointerId===id) end();}
            function end() {
                if (!active) return;
                active=false;
                grip.removeEventListener("pointermove",onMove);
                grip.removeEventListener("pointerup",onEnd);
                grip.removeEventListener("pointercancel",onEnd);
                grip.removeEventListener("lostpointercapture",onEnd);
                win.removeEventListener("blur",end,true);
                if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
                finish();
            }
            try {grip.setPointerCapture(id);}
            catch (_) {return PVI.bindPinGesture(move,finish);}
            grip.addEventListener("pointermove",onMove);
            grip.addEventListener("pointerup",onEnd);
            grip.addEventListener("pointercancel",onEnd);
            grip.addEventListener("lostpointercapture",onEnd);
            win.addEventListener("blur",end,true);
            return end;
        },
        // Resize the live viewer in place; do not reload or reparent the player.
        liveVideoResizeSize: function (rect,dx,dy,vw,vh) {
            var ratio=rect.width/Math.max(1,rect.height);
            if (!Number.isFinite(ratio) || ratio<=0) ratio=1;
            var delta=Math.abs(dx)>=Math.abs(dy*ratio)?dx:dy*ratio;
            var limit=Math.max(1,Math.min(vw-rect.left,(vh-rect.top)*ratio));
            var minimum=Math.min(limit,Math.max(80,80*ratio));
            var width=Math.max(minimum,Math.min(limit,rect.width+delta));
            return {width:width,height:width/ratio};
        },
        applyLiveVideoSize: function (size) {
            var media=PVI.mediaCapabilities();
            if (!PVI.pinned || !media.interactiveVideo || !PVI.DIV) return;
            PVI.DIV.style.width=size.width+"px";
            PVI.DIV.style.height=size.height+"px";
            // Legacy community players may have fixed inline dimensions.
            if (media.surface && media.surface.style) {
                media.surface.style.setProperty("width","100%","important");
                media.surface.style.setProperty("height","100%","important");
            }
            if (media.legacyPlayer) PVI.fitLegacyVideoControls(media.legacyPlayer);
            PVI.positionCornerActions();
        },
        // Scope responsive sizing to the community player, never site videos.
        fitLegacyVideoControls: function (player) {
            var nodes=player.querySelectorAll("video.vjs-tech,.vjs-control-bar,.vjs-progress-control");
            player.style.setProperty("min-width","0","important");
            player.style.setProperty("max-width","100%","important");
            player.style.setProperty("overflow","hidden","important");
            for (var i=0;i<nodes.length;i++) {
                var node=nodes[i];
                node.style.setProperty("min-width","0","important");
                node.style.setProperty("max-width","100%","important");
                node.style.setProperty("box-sizing","border-box","important");
                if (node.localName==="video") {
                    node.style.setProperty("width","100%","important");
                    node.style.setProperty("height","100%","important");
                    node.style.setProperty("object-fit","contain","important");
                } else if (node.classList.contains("vjs-control-bar")) {
                    node.style.setProperty("width","100%","important");
                    node.style.setProperty("flex-wrap","nowrap","important");
                    node.style.setProperty("overflow-x","auto","important");
                } else {
                    node.style.setProperty("flex","1 1 0","important");
                }
            }
        },
        // One geometry calculation for live and independent pinned cards.
        pinDragPosition: function (drag,x,y,width,height,viewportWidth,viewportHeight) {
            return {
                left:Math.max(0,Math.min(Math.max(0,viewportWidth-width),drag.left+x-drag.startX)),
                top:Math.max(0,Math.min(Math.max(0,viewportHeight-height),drag.top+y-drag.startY))
            };
        },
        videoInteractive: function () {
            return PVI.mediaCapabilities().interactiveVideo;
        },
        // No player hit testing before the viewer or its gallery controls are visible.
        pointerCapabilities: function () {
            if (PVI.state !== 4 && PVI.state !== 3) return null;
            var capabilities = PVI.mediaCapabilities();
            return PVI.galleryInteractive(capabilities) ? capabilities : null;
        },
        galleryInteractive: function (capabilities) {
            if ((capabilities || PVI.mediaCapabilities()).interactiveVideo) return true;
            return !!(cfg.hz.popupLayout && cfg.hz.popupLayout !== "minimal" && PVI.CTL && (PVI.state === 4 || (PVI.state === 3 && PVI.CTL.parentNode === doc.documentElement && PVI.galleryState())));
        },
        galleryContainsPoint: function (x,y,capabilities) {
            if (!Number.isFinite(x) || !Number.isFinite(y) || !PVI.DIV) return false;
            // Read each distinct surface once per event; never cache across events.
            var regions=[], surfaces=[];
            function addSurface(surface) {
                if (!surface || !surface.getBoundingClientRect || surfaces.indexOf(surface)!==-1) return;
                surfaces.push(surface);
                regions.push(surface.getBoundingClientRect());
            }
            addSurface(PVI.DIV);
            addSurface(PVI.CTL);
            addSurface(PVI.TRG);
            // The convex corridor covers direct travel between target, media
            // and controls without retaining unrelated bounding-box corners.
            var points = [];
            capabilities=capabilities || PVI.mediaCapabilities();
            if (capabilities.ready && capabilities.kind==="managedVideo") {
                var shell = capabilities.surface;
                addSurface(shell);
                var frame = shell.querySelector && shell.querySelector("iframe");
                addSurface(frame);
            }
            if (capabilities.interactiveVideo) addSurface(PVI.CNT);
            addSurface(capabilities.legacyPlayer);
            var padding = capabilities.hoverPadding;
            addSurface(PVI.CTL_ACTION_WRAP);
            if (PVI._actionsExpanded) addSurface(PVI.CTL_ACTIONS);
            regions.forEach(function (r) {
                if (r.right <= r.left || r.bottom <= r.top) return;
                points.push([r.left-padding,r.top-padding],[r.right+padding,r.top-padding],
                    [r.right+padding,r.bottom+padding],[r.left-padding,r.bottom+padding]);
            });
            if (!points.length) return false;
            points.sort(function (a,b) { return a[0]-b[0] || a[1]-b[1]; });
            function cross(a,b,c) {
                return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
            }
            function half(list) {
                var out=[];
                list.forEach(function (p) {
                    while (out.length>1 && cross(out[out.length-2],out[out.length-1],p)<=0) out.pop();
                    out.push(p);
                });
                out.pop();
                return out;
            }
            var hull=half(points).concat(half(points.slice().reverse())), p=[x,y];
            return hull.length>=3 && hull.every(function (a,i) { return cross(a,hull[(i+1)%hull.length],p)>=0; });
        },
        galleryDock: function (width,viewportWidth,viewportHeight,compact,mediaBottom) {
            // Keep a stable horizontal dock width and reserve maximum footer space
            // for normal fit. Once media is positioned, attach the dock below it.
            var panelWidth = Math.max(1,Math.min(compact?900:640,viewportWidth-12));
            var panelHeight = compact ? 0 : Math.min(94,Math.max(36,viewportHeight-24));
            var limit = Math.max(6,viewportHeight-panelHeight-6);
            var top = !compact && Number.isFinite(mediaBottom) ? Math.max(6,Math.min(limit,Math.ceil(mediaBottom)+6)) : limit;
            return {width:panelWidth,height:panelHeight,
                left:Math.max(6,Math.round((viewportWidth-panelWidth)/2)),top:top};
        },
        setGalleryDock: function (active, settled) {
            if (!PVI.CTL) return;
            var ctl = PVI.CTL, parent = active ? doc.documentElement : PVI.DIV;
            if (ctl.parentNode !== parent) parent.appendChild(ctl);
            ctl.style.setProperty("position",active?"fixed":"absolute","important");
            ctl.style.setProperty("flex-wrap",active?"nowrap":"wrap","important");
            ctl.style.setProperty("justify-content",active?"flex-start":"flex-end","important");
            if (active) {
                var compact = !PVI.galleryState() || cfg.hz.popupLayout !== "gallery", mediaBottom;
                if (!compact && PVI.state === 4 && !PVI.fullZm && !(PVI.DIV.curdeg % 360)) {
                    var media = PVI.DIV.getBoundingClientRect();
                    if (media.width > 0 && media.height > 0) {
                        mediaBottom = media.bottom;
                        // Media can extend beyond the popup box due to border,
                        // padding or animation geometry. Use both rendered bounds.
                        if (PVI.CNT && PVI.CNT.getBoundingClientRect) {
                            mediaBottom = Math.max(mediaBottom,PVI.CNT.getBoundingClientRect().bottom);
                        }
                        if (PVI.CAP && PVI.CAP.getClientRects().length) {
                            mediaBottom = Math.max(mediaBottom,PVI.CAP.getBoundingClientRect().bottom);
                        }
                    }
                }
                // Entrance scale and geometry transitions can make the initial
                // client rect smaller than the final image. Reconcile once after
                // the animation, using the existing reset-managed timer registry.
                if (!settled && PVI.timers) {
                    clearTimeout(PVI.timers.galleryDockSettle);
                    if (Number.isFinite(mediaBottom) && PVI.anim && PVI.anim.maxDelay) {
                        var target = PVI.TRG, popup = PVI.DIV;
                        PVI.timers.galleryDockSettle = setTimeout(function () {
                            delete PVI.timers.galleryDockSettle;
                            if (PVI.TRG === target && PVI.DIV === popup && PVI.state === 4 &&
                                !PVI.fullZm && cfg.hz.popupLayout === "gallery" && PVI.galleryState()) {
                                PVI.setGalleryDock(true,true);
                            }
                        },PVI.anim.maxDelay+50);
                    }
                }
                var dock = PVI.galleryDock(winW,winW,winH,compact,mediaBottom);
                ctl.style.setProperty("left",dock.left+"px","important");
                ctl.style.setProperty("right","auto","important");
                ctl.style.setProperty("top",dock.top+"px","important");
                ctl.style.setProperty("bottom","auto","important");
                ctl.style.setProperty("width",dock.width+"px","important");
                ctl.style.setProperty("height",dock.height+"px","important");
                // A zero-height transparent root retains the fixed corner launcher
                // without consuming screen space or intercepting page input.
                ctl.style.setProperty("pointer-events",dock.height?"auto":"none","important");
                ctl.style.setProperty("display","grid","important");
                ctl.style.setProperty("grid-template-rows",PVI.galleryState() && cfg.hz.popupLayout === "gallery" ? "minmax(0,1fr) minmax(0,1fr)" : "minmax(0,1fr)","important");
                ctl.style.setProperty("grid-template-columns","repeat(3,max-content) minmax(0,1fr) max-content","important");
                ctl.style.setProperty("grid-auto-flow","column","important");
                ctl.style.setProperty("overflow","visible","important");
                ctl.style.setProperty("background",dock.height?"#111827":"transparent","important");
                ctl.style.setProperty("border",dock.height?"1px solid #475569":"0","important");
                ctl.style.setProperty("box-shadow",dock.height?"0 6px 20px rgba(0,0,0,.28)":"none","important");
                ctl.style.setProperty("padding",dock.height?"5px":"0","important");
                ctl.style.setProperty("border-radius","12px","important");
                ctl.style.setProperty("box-sizing","border-box","important");
                ctl.style.setProperty("align-items","center","important");
            } else {
                ["top","width","height","border","box-shadow","grid-template-rows","grid-template-columns","grid-auto-flow","overflow","background","padding","border-radius","box-sizing","pointer-events"].forEach(function (key) {ctl.style.removeProperty(key);});
                ctl.style.setProperty("left","6px","important");
                ctl.style.setProperty("right","6px","important");
                ctl.style.setProperty("bottom","6px","important");
            }
        },
        galleryThumbnailWindow: function (state) {
            if (!state) return [];
            var size = Math.min(5,state.count), start = Math.max(1,Math.min(state.index-2,state.count-size+1));
            return Array.from({length:size},function (_,i) { return start+i; });
        },
        galleryThumbnailSource: function (entry) {
            // Album entries may contain alternative/HD URLs, videos, or audio.
            // Never guess a thumbnail endpoint or request those alternative URLs.
            var src = entry && entry[0];
            if (typeof src !== "string" || src[0] === "#" ||
                !/\.(?:avif|bmp|gif|jpe?g|png|webp)(?:[?#]|$)/i.test(src)) return null;
            try {
                var url = new URL(src,doc.baseURI);
                return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
            } catch (_) { return null; }
        },
        galleryDownloadSource: function (entry) {
            // Prefer explicitly marked HD alternatives. Never fetch thumbnails,
            // resolve unknown endpoints, or accept executable/local URL schemes.
            var sources = entry && entry[0];
            if (!Array.isArray(sources)) sources = [sources];
            var candidates = sources.filter(function (src) { return typeof src === "string" && src.length > 0; });
            candidates = candidates.filter(function (src) { return src[0] === "#"; }).concat(candidates.filter(function (src) { return src[0] !== "#"; }));
            for (var i=0;i<candidates.length;i++) {
                try {
                    var src=candidates[i].replace(/^#/,"").replace(/&amp;/g,"&");
                    var url=new URL(src,doc.baseURI);
                    if (/^https?:$/.test(url.protocol) && !url.username && !url.password &&
                        /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:[?#]|$)/i.test(url.href)) return url.href;
                } catch (_) {}
            }
            return null;
        },
        gallerySelectionAction: function (action,index) {
            var album=PVI._galleryThumbnailAlbum, state=PVI.galleryState();
            if (!state || !album || album !== PVI.stack[PVI.TRG.IMGS_album]) return;
            var selected=PVI._gallerySelected || (PVI._gallerySelected=new Set());
            if (action==="mode") {
                PVI._gallerySelecting=!PVI._gallerySelecting;
                if (!PVI._gallerySelecting) selected.clear();
                PVI._galleryDownloadStatus="";
            } else if (action==="item" && PVI._gallerySelecting && Number.isInteger(index) && index>=1 && index<=state.count) {
                if (selected.has(index)) selected.delete(index);
                else if (selected.size<50 && PVI.galleryDownloadSource(album[index])) selected.add(index);
                PVI._galleryDownloadStatus="";
            } else if (action==="all" && PVI._gallerySelecting) {
                selected.clear();
                for (var i=1;i<=state.count && selected.size<50;i++) {
                    if (PVI.galleryDownloadSource(album[i])) selected.add(i);
                }
                PVI._galleryDownloadStatus=selected.size===50?"50-item batch limit":"";
            } else if (action==="clear") {
                selected.clear(); PVI._galleryDownloadStatus="";
            } else if (action==="download" && PVI._gallerySelecting && selected.size) {
                PVI.downloadGallerySelection(album,selected);
            }
            PVI._galleryThumbnailKey="";
            PVI.updateGalleryThumbnails(state);
        },
        downloadGallerySelection: function (album,selected) {
            if (PVI._galleryDownloadPending) return;
            var items=[], seen=new Set(), extensionMap=parseJSONSetting(cfg.hz.ext3,{});
            Array.from(selected).sort(function(a,b){return a-b;}).slice(0,50).forEach(function(index){
                var entry=album[index], url=PVI.galleryDownloadSource(entry);
                if (!url || seen.has(url)) return;
                seen.add(url);
                var ext=(new URL(url).pathname.match(/\.([a-z0-9]+)$/i)||[])[1] || extensionMap.img || "jpg";
                var caption=typeof entry[1]==="string"?entry[1]:"";
                var filename=buildDownloadFilename(cfg.hz.downloadTemplate,{src:url},ext,index,caption) ||
                    sanitizeDownloadPart(new URL(url).pathname.split("/").pop()) || ("image-"+index+"."+ext);
                if (!filename.includes("{extension}") && !/\.[a-z0-9]{2,5}$/i.test(filename)) filename+="."+ext;
                items.push({url:url,filename:filename,ext:ext,priorityExt:cfg.hz.ext,
                    mimetoext:JSON.stringify(parseJSONSetting(cfg.hz.ext2,{})),path:cfg.hz.save||""});
            });
            if (!items.length) return;
            PVI._galleryDownloadPending=true;
            PVI._galleryDownloadStatus="Submitting "+items.length+"…";
            // Use a request-local callback: do not replace the resolver Port listener.
            chrome.runtime.sendMessage({cmd:"downloadGalleryBatch",items:items},function(response){
                var error=chrome.runtime.lastError;
                if (PVI._galleryThumbnailAlbum!==album) return;
                PVI._galleryDownloadPending=false;
                PVI._galleryDownloadStatus=!error && response && response.accepted===items.length ?
                    items.length+" queued" : "Download unavailable or queue busy";
                PVI._galleryThumbnailKey="";
                PVI.updateGalleryThumbnails(PVI.galleryState());
            });
        },
        clearGalleryThumbnails: function () {
            if (!PVI.CTL_THUMBS) return;
            PVI.CTL_THUMBS.replaceChildren();
            PVI.CTL_THUMBS.style.setProperty("display","none","important");
            PVI._galleryThumbnailAlbum = null;
            PVI._galleryThumbnailKey = "";
            PVI._galleryThumbnailLoads = false;
            PVI._galleryThumbnailAttempts = null;
            PVI._gallerySelecting=false;
            PVI._gallerySelected=null;
            PVI._galleryDownloadPending=false;
            PVI._galleryDownloadStatus="";
        },
        updateGalleryThumbnails: function (state) {
            if (!PVI.CTL_THUMBS) return;
            if (cfg.hz.popupLayout !== "gallery" || !state) {
                PVI.clearGalleryThumbnails();
                return;
            }
            var album = PVI.stack[PVI.TRG.IMGS_album], strip = PVI.CTL_THUMBS;
            if (PVI._galleryThumbnailAlbum !== album) {
                PVI.clearGalleryThumbnails();
                PVI._galleryThumbnailAlbum = album;
                PVI._galleryThumbnailAttempts = new Set();
            }
            var indices = PVI.galleryThumbnailWindow(state),
                key = indices.join(",") + ":" + state.index + ":" + PVI._galleryThumbnailLoads;
            if (PVI._galleryThumbnailKey === key) return;
            PVI._galleryThumbnailKey = key;
            // Preserve existing nodes in the moving window; never restart their
            // image requests just because the active item changed.
            var existing = new Map();
            Array.from(strip.children).forEach(function (node) {
                if (node.hasAttribute("data-gallery-index")) existing.set(Number(node.getAttribute("data-gallery-index")),node);
            });
            var retained = new Set(indices);
            existing.forEach(function (node,index) { if (!retained.has(index)) node.remove(); });
            var toggle = strip.querySelector("[data-gallery-load]");
            if (!toggle) {
                toggle = doc.createElement("button");
                toggle.type = "button"; toggle.IMGS_ = true;
                toggle.setAttribute("data-gallery-load","");
                toggle.style.cssText = "flex:0 0 auto !important; border:1px solid #475569 !important; border-radius:7px !important; padding:5px 8px !important; background:#202c3d !important; color:#f1f5f9 !important; font:600 11px system-ui,sans-serif !important; cursor:pointer !important;";
            }
            toggle.textContent = PVI._galleryThumbnailLoads ? "Hide previews" : "Load previews";
            toggle.title = "Preview images may load the original file; at most five new image requests per gallery session.";
            toggle.setAttribute("aria-pressed",String(!!PVI._galleryThumbnailLoads));
            toggle.style.setProperty("background",PVI._galleryThumbnailLoads?"#375b89":"#202c3d","important");
            if (!toggle.parentNode) strip.appendChild(toggle);
            var selected=PVI._gallerySelected || (PVI._gallerySelected=new Set());
            // Keep controls attached so selection changes preserve keyboard focus.
            var desiredControls = new Set();
            function selectionButton(action,label,disabled) {
                var b=strip.querySelector('button[data-gallery-select="'+action+'"]');
                if (!b) {
                    b=doc.createElement("button"); b.type="button"; b.IMGS_=true;
                    b.setAttribute("data-gallery-select",action);
                    b.style.cssText="flex:0 0 auto !important;padding:5px 8px !important;border:1px solid #475569 !important;border-radius:7px !important;background:#202c3d !important;color:#f1f5f9 !important;font:600 11px system-ui,sans-serif !important;cursor:pointer !important;";
                    strip.appendChild(b);
                }
                desiredControls.add(action);
                if (b.textContent!==label) b.textContent=label;
                b.disabled=!!disabled;
                b.style.setProperty("opacity",b.disabled?".45":"1","important");
                b.style.setProperty("background",action==="download"&&!b.disabled?"#245b9e":action==="mode"&&PVI._gallerySelecting?"#375b89":"#202c3d","important");
                return b;
            }
            var mode=selectionButton("mode",PVI._gallerySelecting?"Done":"Select",false);
            mode.setAttribute("aria-pressed",String(!!PVI._gallerySelecting));
            if (PVI._gallerySelecting) {
                selectionButton("all","Select all (max 50)",false);
                selectionButton("clear","Clear",!selected.size);
                selectionButton("download","Download "+selected.size, !selected.size || PVI._galleryDownloadPending);
                var status=strip.querySelector('[data-gallery-select="status"]');
                if (!status) {
                    status=doc.createElement("span");status.setAttribute("data-gallery-select","status");status.setAttribute("role","status");
                    status.style.cssText="flex:0 0 auto !important;color:#e2e8f0 !important;font:11px system-ui,sans-serif !important;";
                    strip.appendChild(status);
                }
                desiredControls.add("status");
                var statusText=PVI._galleryDownloadStatus || selected.size+" selected";
                if (status.textContent!==statusText) status.textContent=statusText;
            }
            Array.from(strip.querySelectorAll("[data-gallery-select]")).forEach(function(node){
                if (!desiredControls.has(node.getAttribute("data-gallery-select"))) node.remove();
            });
            // Reconcile order without detaching nodes already in position.
            var cursor=strip.firstChild;
            function place(node) {
                if (node!==cursor) strip.insertBefore(node,cursor);
                cursor=node.nextSibling;
            }
            place(toggle);
            ["mode","all","clear","download","status"].forEach(function(action){
                var node=strip.querySelector('[data-gallery-select="'+action+'"]');
                if (node) place(node);
            });
            indices.forEach(function (index) {
                var button = existing.get(index);
                if (!button) {
                    button = doc.createElement("button");
                    button.type = "button"; button.IMGS_ = true;
                    button.setAttribute("data-gallery-index",String(index));
                    button.style.cssText = "position:relative !important; flex:0 0 44px !important; width:44px !important; height:34px !important; padding:0 !important; overflow:hidden !important; border:2px solid #475569 !important; border-radius:7px !important; background:#202c3d !important; color:white !important; font:600 11px system-ui,sans-serif !important; cursor:pointer !important;";
                    var number = doc.createElement("span");
                    number.textContent = String(index); number.IMGS_ = true;
                    number.style.cssText = "position:absolute !important; bottom:0 !important; left:0 !important; padding:1px 4px !important; background:rgba(15,23,42,.85) !important; color:white !important; z-index:1 !important; pointer-events:none !important;";
                    button.appendChild(number);
                }
                var active = index === state.index;
                var selectable=PVI._gallerySelecting && !!PVI.galleryDownloadSource(album[index]);
                button.setAttribute("aria-label",PVI._gallerySelecting ? (selectable?(selected.has(index)?"Deselect ":"Select ")+"gallery item "+index:"Item "+index+" cannot be selected") : "Go to gallery item "+index+" of "+state.count);
                button.disabled=!!PVI._gallerySelecting && !selectable;
                var mark=button.querySelector("[data-gallery-check]");
                if (PVI._gallerySelecting) {
                    button.setAttribute("aria-pressed",String(selected.has(index)));
                    if (!mark) {mark=doc.createElement("span");mark.setAttribute("data-gallery-check","");mark.style.cssText="position:absolute !important;top:2px !important;right:2px !important;background:#172033 !important;color:white !important;border:1px solid #94a3b8 !important;border-radius:3px !important;width:14px !important;height:14px !important;line-height:13px !important;text-align:center !important;pointer-events:none !important;";button.appendChild(mark);}
                    mark.textContent=selected.has(index)?"✓":selectable?"":"–";
                    mark.style.setProperty("background",selected.has(index)?"#2563eb":"#172033","important");
                } else {button.removeAttribute("aria-pressed");if(mark)mark.remove();}
                button.setAttribute("aria-current",active?"true":"false");
                button.style.setProperty("border-color",selected.has(index)?"#60a5fa":active?"#93c5fd":"#475569","important");
                button.style.setProperty("background",active?"#375b89":"#202c3d","important");
                var image = button.querySelector("img");
                if (!PVI._galleryThumbnailLoads && image) image.remove();
                if (PVI._galleryThumbnailLoads && !image) {
                    var src = PVI.galleryThumbnailSource(album[index]), attempts = PVI._galleryThumbnailAttempts;
                    if (src && attempts.size < 5 && !attempts.has(src)) {
                        attempts.add(src);
                        image = doc.createElement("img");
                        image.IMGS_ = true; image.alt = ""; image.decoding = "async";
                        image.referrerPolicy = "no-referrer";
                        image.style.cssText = "display:block !important; width:100% !important; height:100% !important; object-fit:cover !important; pointer-events:none !important;";
                        image.onerror = function () { this.remove(); };
                        button.insertBefore(image,button.firstChild);
                        image.src = src;
                    }
                }
                place(button);
            });
            strip.style.setProperty("display","flex","important");
        },
        clearGalleryControls: function () {
            if (PVI.CTL_GALLERY) {
                PVI.CTL_GALLERY.style.setProperty("display","none","important");
                PVI.CTL_GALLERY.textContent = "";
                PVI.CTL_GALLERY.removeAttribute("aria-label");
            }
        },
        updateGalleryControls: function (state) {
            if (!PVI.CTL_GALLERY) return;
            if (cfg.hz.popupLayout !== "gallery" || !state) {
                PVI.clearGalleryControls();
                return;
            }
            PVI.CTL_GALLERY.textContent = state.index + " / " + state.count;
            PVI.CTL_GALLERY.setAttribute("aria-label","Gallery item " + state.index + " of " + state.count);
            PVI.CTL_GALLERY.style.setProperty("display","inline-block","important");
            ["prev","next"].forEach(function (action) {
                var button = PVI.CTL.querySelector('button[data-action="' + action + '"]');
                var enabled = action === "prev" ? state.canPrevious : state.canNext;
                if (!button) return;
                button.disabled = !enabled;
                button.setAttribute("aria-disabled",String(!enabled));
                button.style.setProperty("opacity",enabled ? "1" : ".4","important");
                button.style.setProperty("cursor",enabled ? "pointer" : "default","important");
            });
        },
        positionCornerActions: function () {
            if (!PVI.CTL_ACTION_WRAP || !PVI.DIV) return;
            // Fixed launcher uses the viewport even when the media is transformed.
            var r = PVI.DIV.getBoundingClientRect();
            var right = Math.max(6, Math.min(winW-42,winW-r.right+8));
            var top = Math.max(6, Math.min(winH-42,r.top+8));
            if (PVI.videoInteractive() && PVI.pinned) right=Math.min(winW-42,right+130);
            PVI.CTL_ACTION_WRAP.style.setProperty("right",right+"px","important");
            PVI.CTL_ACTION_WRAP.style.setProperty("top",top+"px","important");
            if (PVI.CTL_ACTIONS) {
                var menuWidth=Math.min(260,Math.max(1,winW-12));
                PVI.CTL_ACTIONS.style.setProperty("right",Math.min(0,winW-right-6-menuWidth)+"px","important");
                PVI.CTL_ACTIONS.style.setProperty("max-height",Math.max(40,winH-top-42)+"px","important");
                PVI.CTL_ACTIONS.style.setProperty("overflow-y","auto","important");
            }
        },
        setActionsExpanded: function (expanded) {
            if (!PVI.CTL_ACTIONS || !PVI.CTL_ACTION_TOGGLE) return;
            PVI._actionsExpanded = !!expanded;
            if (PVI.CTL_ACTION_CHEVRON) PVI.CTL_ACTION_CHEVRON.style.setProperty("transform",expanded?"rotate(180deg)":"rotate(0deg)","important");
            PVI.CTL_ACTION_TOGGLE.setAttribute("aria-expanded",String(!!expanded));
            PVI.CTL_ACTIONS.style.setProperty("display",expanded?"grid":"none","important");
        },
        mediaActionIcon: function (action) {
            var paths = {
                prev:"M15 18l-6-6 6-6", next:"M9 18l6-6-6-6",
                zoomOut:"M6 10h8 M10 2a8 8 0 1 0 0 16a8 8 0 1 0 0-16 M16 16l5 5",
                zoomIn:"M6 10h8 M10 6v8 M10 2a8 8 0 1 0 0 16a8 8 0 1 0 0-16 M16 16l5 5",
                fit:"M8 3H3v5 M16 3h5v5 M21 16v5h-5 M3 16v5h5 M7 7h10v10H7z",
                pan:"M8 13V5a2 2 0 0 1 4 0v6-8a2 2 0 0 1 4 0v8-5a2 2 0 0 1 4 0v9a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-3l-4-6a2 2 0 0 1 3-2l2 2",
                open:"M13 5h6v6 M19 5l-9 9 M19 13v6H5V5h6",
                copy:"M8 8h12v12H8z M16 8V4H4v12h4",
                download:"M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5",
                fullscreen:"M8 3H3v5 M16 3h5v5 M21 16v5h-5 M3 16v5h5",
                pin:"M9 3h6l-1 6 4 4v2H6v-2l4-4-1-6 M12 15v6",
                resize:"M4 10V4h6 M4 4l6 6 M14 14l6 6 M14 20h6v-6",
                chevron:"M6 9l6 6 6-6"
            };
            var ns="http://www.w3.org/2000/svg", svg=doc.createElementNS(ns,"svg"), path=doc.createElementNS(ns,"path");
            svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("aria-hidden","true");
            svg.style.cssText="width:17px !important;height:17px !important;flex:0 0 17px !important;pointer-events:none !important;";
            path.setAttribute("d",paths[action] || paths.chevron);
            path.setAttribute("fill","none"); path.setAttribute("stroke","currentColor");
            path.setAttribute("stroke-width","1.7"); path.setAttribute("stroke-linecap","round"); path.setAttribute("stroke-linejoin","round");
            svg.appendChild(path);
            return svg;
        },
        styleMediaButton: function (button) {
            button.style.cssText="min-width:32px !important;height:34px !important;padding:6px 9px !important;display:inline-flex !important;align-items:center !important;justify-content:center !important;gap:7px !important;border:1px solid rgba(148,163,184,.24) !important;border-radius:8px !important;background:#202c3d !important;color:#f1f5f9 !important;cursor:pointer !important;font:500 12px/1.2 system-ui,sans-serif !important;box-sizing:border-box !important;white-space:nowrap !important;";
            function paint(active) {
                if (button.disabled) return;
                button.style.setProperty("background",active?"#344967":"#202c3d","important");
                button.style.setProperty("border-color",active?"#8ab4f8":"rgba(148,163,184,.24)","important");
            }
            button.addEventListener("mouseenter",function(){paint(true);});
            button.addEventListener("mouseleave",function(){paint(false);});
            button.addEventListener("focus",function(){button.style.setProperty("outline","2px solid #8ab4f8","important");});
            button.addEventListener("blur",function(){button.style.removeProperty("outline");});
        },
        createPopupControls: function () {
            if (PVI.CTL) {
                return;
            }

            var ctl = doc.createElement("div"), actions = doc.createElement("div"),
                addButton = function (action, label, title) {
                    var button = doc.createElement("button");
                    var actionLabels = {
                        prev: "Previous",
                        next: "Next",
                        zoomOut: "Zoom out",
                        fit: "Fit",
                        zoomIn: "Zoom in",
                        pan: "Pan",
                        open: "Open",
                        copy: "Copy",
                        download: "Download",
                        fullscreen: "Full zoom",
                        pin: "Pin",
                    };
                    button.type = "button";
                    button.textContent = label;
                    button.title = title;
                    button.setAttribute("aria-label", title);
                    button.setAttribute("data-action", action);
                    button.setAttribute("data-icon", label);
                    button.setAttribute(
                        "data-label",
                        actionLabels[action] || title
                    );
                    button.IMGS_ = true;
                    PVI.styleMediaButton(button);
                    (action === "prev" || action === "next" ? ctl : actions).appendChild(button);
                };

            ctl.className = "imagus-popup-controls";
            ctl.IMGS_ = true;
            ctl.style.cssText =
                "display:none !important; position:absolute !important; left:6px !important; right:6px !important; bottom:6px !important; z-index:2147483647 !important; display:flex; flex-wrap:wrap; align-items:center !important; justify-content:flex-end !important; gap:4px !important; pointer-events:auto !important;";

            addButton("prev", "‹", "Previous item");
            addButton("next", "›", "Next item");
            addButton("zoomOut", "−", "Zoom out");
            addButton("fit", "Fit", "Fit image to window");
            addButton("zoomIn", "+", "Zoom in");
            addButton("pan", "Pan", "Toggle pan mode");
            addButton("open", "↗", "Open original");
            addButton("copy", "⧉", "Copy media URL");
            addButton("download", "↓", "Download media");
            addButton("fullscreen", "⛶", "Toggle full zoom");
            addButton("pin", "📌 Pin", "Pin popup");

            var actionToggle = doc.createElement("button");
            actionToggle.type = "button";
            actionToggle.IMGS_ = true;
            PVI.CTL_ACTION_CHEVRON = PVI.mediaActionIcon("chevron");
            actionToggle.appendChild(PVI.CTL_ACTION_CHEVRON);
            actionToggle.setAttribute("aria-expanded","false");
            actionToggle.setAttribute("aria-label","Media actions");
            actionToggle.title = "Show or hide media actions";
            PVI.styleMediaButton(actionToggle);
            actionToggle.style.setProperty("width","36px","important");
            actionToggle.style.setProperty("height","36px","important");
            actionToggle.style.setProperty("padding","0","important");
            actionToggle.style.setProperty("border-radius","50%","important");
            actionToggle.style.setProperty("box-shadow","0 3px 12px rgba(0,0,0,.35)","important");
            actions.className = "imagus-media-actions";
            actions.IMGS_ = true;
            actions.setAttribute("role","group");
            actions.setAttribute("aria-label","Media actions");
            actions.style.cssText = "display:none !important; position:absolute !important; top:100% !important; right:0 !important; max-width:min(420px,calc(100vw - 24px)) !important; width:260px !important; grid-template-columns:repeat(2,minmax(0,1fr)) !important; gap:6px !important; background:#111827 !important; border:1px solid rgba(148,163,184,.4) !important; border-radius:12px !important; padding:10px !important; box-shadow:0 10px 32px rgba(0,0,0,.4) !important; box-sizing:border-box !important; pointer-events:auto !important;";
            var actionWrap = doc.createElement("div");
            actionWrap.IMGS_ = true;
            actionWrap.className = "imagus-corner-actions";
            actionWrap.style.cssText = "position:fixed !important; z-index:2147483647 !important; right:12px !important; top:12px !important; pointer-events:auto !important;";
            PVI.CTL_ACTION_WRAP = actionWrap;
            actionWrap.appendChild(actionToggle);
            actionWrap.appendChild(actions);
            ctl.appendChild(actionWrap);
            PVI.CTL_ACTIONS = actions;
            PVI.CTL_ACTION_TOGGLE = actionToggle;
            // Explicit toggle: the menu does not collapse as the pointer
            // traverses the media, trigger or any gap between actions.
            actionToggle.onclick = function (e) {
                e.preventDefault(); e.stopPropagation();
                PVI._toolbarPointerDown = false;
                if (!PVI._actionsExpanded && PVI.videoInteractive()) PVI.updatePopupControls();
                PVI.setActionsExpanded(!PVI._actionsExpanded);
            };
            actionWrap.onkeydown = function (e) {
                if (e.key === "Escape" && PVI._actionsExpanded) {
                    e.stopPropagation(); e.preventDefault();
                    PVI.setActionsExpanded(false); actionToggle.focus();
                }
            };
            var info = doc.createElement("span");
            info.setAttribute("data-action", "info");
            info.style.cssText =
                "display:none !important; max-width:220px !important; margin-right:auto !important; overflow:hidden !important; text-overflow:ellipsis !important; white-space:nowrap !important; padding:4px 7px !important; border-radius:6px !important; background:rgba(15,23,42,.78) !important; color:#fff !important; font:11px/1.2 system-ui,sans-serif !important;";
            info.IMGS_ = true;
            ctl.insertBefore(info, ctl.firstChild);

            var galleryCounter = doc.createElement("span");
            galleryCounter.className = "imagus-gallery-counter";
            galleryCounter.IMGS_ = true;
            galleryCounter.setAttribute("role","status");
            galleryCounter.setAttribute("aria-live","polite");
            galleryCounter.style.cssText =
                "display:none !important; flex:0 0 auto !important; margin-right:auto !important; padding:5px 8px !important; border-radius:6px !important; background:rgba(15,23,42,.88) !important; color:#fff !important; font:600 12px/1.2 system-ui,sans-serif !important; font-variant-numeric:tabular-nums !important; white-space:nowrap !important; pointer-events:none !important;";
            ctl.insertBefore(galleryCounter,ctl.firstChild);
            PVI.CTL_GALLERY = galleryCounter;
            galleryCounter.style.setProperty("grid-row","1","important");

            var thumbnails = doc.createElement("div");
            thumbnails.className = "imagus-gallery-thumbnails";
            thumbnails.IMGS_ = true;
            thumbnails.setAttribute("role","group");
            thumbnails.setAttribute("aria-label","Gallery thumbnail navigation");
            thumbnails.style.cssText = "display:none !important; flex:1 1 100% !important; order:1000 !important; min-width:0 !important; max-width:100% !important; gap:5px !important; align-items:center !important; overflow-x:auto !important; padding:3px !important; background:#0f172a !important; border-radius:8px !important; box-sizing:border-box !important;";
            ctl.appendChild(thumbnails);
            PVI.CTL_THUMBS = thumbnails;

            ctl.onmousedown = function (e) {
                PVI._toolbarPointerDown = true;
                e.stopImmediatePropagation();
            };
            ctl.onmouseenter = function () {
                PVI._toolbarActive = true;
            };
            ctl.onmouseleave = function () {
                PVI._toolbarActive = false;
                PVI._toolbarPointerDown = false;
            };
            ctl.onclick = function (e) {
                PVI._toolbarPointerDown = false;
                e.stopImmediatePropagation();
                e.preventDefault();

                var selection=e.target.closest && e.target.closest("button[data-gallery-select]");
                if (selection && PVI.CTL_THUMBS.contains(selection)) { PVI.gallerySelectionAction(selection.getAttribute("data-gallery-select"));return; }
                var thumb = e.target.closest && e.target.closest("button[data-gallery-index],button[data-gallery-load]");
                if (thumb && PVI.CTL_THUMBS && PVI.CTL_THUMBS.contains(thumb)) {
                    var state = PVI.galleryState();
                    if (!state || cfg.hz.popupLayout !== "gallery") return;
                    if (thumb.hasAttribute("data-gallery-load")) {
                        PVI._galleryThumbnailLoads = !PVI._galleryThumbnailLoads;
                        PVI.updateGalleryThumbnails(state);
                    } else {
                        var index = Number(thumb.getAttribute("data-gallery-index"));
                        if (Number.isInteger(index) && index >= 1 && index <= state.count) {
                            if (PVI._gallerySelecting) PVI.gallerySelectionAction("item",index);
                            else PVI.album(String(index),true);
                        }
                    }
                    return;
                }
                var actionButton = e.target.closest && e.target.closest("button[data-action]");
                var action = actionButton && actionButton.getAttribute("data-action");
                if (!action) return;

                switch (action) {
                    case "prev":
                        PVI.album(-1, true);
                        break;
                    case "next":
                        PVI.album(1, true);
                        break;
                    case "zoomOut":
                    case "fit":
                    case "zoomIn":
                    case "pan":
                        PVI.controlZoom(action);
                        break;
                    case "open":
                    case "copy":
                        var capabilities=PVI.mediaCapabilities();
                        var media=capabilities.overlayVideo?PVI.liveVideoFile(capabilities):PVI.CNT;
                        var url=media && (media.currentSrc || media.src);
                        if (url && action==="open") win.open(url,"_blank");
                        if (url && action==="copy" && win.navigator.clipboard && win.navigator.clipboard.writeText)
                            win.navigator.clipboard.writeText(url);
                        break;
                    case "download":
                        PVI.downloadCurrent();
                        break;
                    case "fullscreen":
                        PVI.fullzmtoggle(false);
                        break;
                    case "pin":
                        PVI.togglePin();
                        break;
                }
            };

            // Video-only chrome is a sibling of the player, never its overlay surface.
            var videoChrome=doc.createElement("div");
            videoChrome.className="imagus-video-chrome";
            videoChrome.IMGS_=true;
            videoChrome.style.cssText="display:none;position:absolute !important;top:6px !important;right:6px !important;z-index:2147483647 !important;gap:5px !important;pointer-events:auto !important;cursor:default !important;";
            function chromeButton(label,title) {
                var b=doc.createElement("button");b.type="button";b.IMGS_=true;
                b.textContent=label;b.title=title;b.setAttribute("aria-label",title);
                PVI.styleMediaButton(b);videoChrome.appendChild(b);return b;
            }
            var grip=chromeButton("⠿","Move pinned video");
            grip.style.setProperty("cursor","move","important");
            grip.onmousedown=function(e){
                if(e.button!==0 || !PVI.pinned || !PVI.videoInteractive()) return;
                e.stopPropagation();PVI.beginPinDrag(e);
            };
            var resizeVideo=chromeButton("","Resize pinned video");
            resizeVideo.appendChild(PVI.mediaActionIcon("resize"));
            resizeVideo.style.setProperty("cursor","nwse-resize","important");
            resizeVideo.style.setProperty("touch-action","none","important");
            resizeVideo.onpointerdown=function(e){
                if(e.button!==0 || e.isPrimary===false || !PVI.pinned || !PVI.videoInteractive()) return;
                e.stopImmediatePropagation();e.preventDefault();
                PVI.pinDragEnd();
                var viewer=PVI.DIV, initial=viewer.getBoundingClientRect(), x=e.clientX,y=e.clientY;
                PVI._pinDragging=true;
                PVI._endLivePinGesture=PVI.bindCapturedPinGesture(resizeVideo,e,function(ev){
                    if(!PVI.pinned || PVI.DIV!==viewer || !PVI.videoInteractive()){PVI.pinDragEnd();return;}
                    viewportDimensions();
                    var size=PVI.liveVideoResizeSize(initial,ev.clientX-x,ev.clientY-y,winW,winH);
                    PVI.applyLiveVideoSize(size);
                    ev.preventDefault();ev.stopImmediatePropagation();
                },function(){
                    PVI._endLivePinGesture=null;
                    PVI.pinDragEnd();
                });
            };
            resizeVideo.onkeydown=function(e){
                var delta=PVI.pinKeyboardDelta(e.key,e.shiftKey);
                if(!delta || !PVI.pinned || !PVI.videoInteractive()) return;
                viewportDimensions();
                PVI.applyLiveVideoSize(PVI.liveVideoResizeSize(PVI.DIV.getBoundingClientRect(),delta.size,0,winW,winH));
                e.preventDefault();e.stopImmediatePropagation();
            };
            var closeVideo=chromeButton("×","Close video preview");
            closeVideo.onclick=function(e){e.preventDefault();e.stopPropagation();PVI.reset(true);};
            PVI.DIV.appendChild(videoChrome);
            PVI.CTL_VIDEO_CHROME=videoChrome;
            PVI.CTL_VIDEO_GRIP=grip;
            PVI.CTL_VIDEO_CLOSE=closeVideo;
            PVI.CTL = ctl;
            PVI.CTL_INFO = info;
            PVI.DIV.appendChild(ctl);
        },
        updatePopupControls: function () {
            var layout = cfg.hz.popupLayout || "minimal",
                buttons,
                gallery,
                isAlbum,
                i,
                src,
                dimensions;

            if (!PVI.CTL) return;
            var capabilities=PVI.mediaCapabilities(), interactiveVideo=capabilities.interactiveVideo;
            var pinPolicy=PVI.mediaPinPolicy(capabilities);
            if (PVI.CTL_VIDEO_CHROME) {
                PVI.CTL_VIDEO_CHROME.style.setProperty("display",interactiveVideo && PVI.pinned?"flex":"none","important");
                if (interactiveVideo) {
                    PVI.CNT.style.setProperty("pointer-events","auto","important");
                    PVI.CNT.style.setProperty("cursor","auto","important");
                    PVI.CNT.style.setProperty("position","relative","important");
                    PVI.CNT.style.setProperty("z-index","0","important");
                    PVI.DIV.style.setProperty("pointer-events","auto","important");
                    PVI.DIV.style.cursor="default";
                }
            }

            PVI.CTL.style.setProperty(
                "display",
                layout === "minimal" && !interactiveVideo ? "none" : "flex",
                "important"
            );
            buttons = PVI.CTL.querySelectorAll("button[data-action]");
            var defaultToolbarOrder = [
                    "prev",
                    "next",
                    "zoomOut",
                    "fit",
                    "zoomIn",
                    "pan",
                    "open",
                    "copy",
                    "download",
                    "fullscreen",
                    "pin",
                ],
                toolbarOrder = String(
                    cfg.hz.toolbarOrder || defaultToolbarOrder.join(",")
                )
                    .split(",")
                    .map(function (action) {
                        return action.trim();
                    })
                    .filter(function (action, index, list) {
                        return action && list.indexOf(action) === index;
                    }),
                toolbarStyle = cfg.hz.toolbarStyle || "icon-text";

            gallery = layout === "gallery" ? PVI.galleryState() : null;
            isAlbum = !!gallery;
            PVI.updateGalleryControls(gallery);
            PVI.updateGalleryThumbnails(gallery);

            for (i = 0; i < buttons.length; ++i) {
                var action = buttons[i].getAttribute("data-action"),
                    order = toolbarOrder.indexOf(action),
                    icon = buttons[i].getAttribute("data-icon") || "",
                    label = buttons[i].getAttribute("data-label") || "";

                if (action === "pin") {
                    icon = PVI.pinned ? "📍" : "📌";
                    label = PVI.pinned ? "Unpin" : "Pin";
                    buttons[i].title = PVI.pinned
                        ? "Unpin popup"
                        : pinPolicy.kind==="nativeVideo" && pinPolicy.mode==="live" ? "Pin in place (independent playback unavailable for this source)" : "Pin popup";
                    buttons[i].setAttribute("aria-label", buttons[i].title);
                }

                var renderKey=toolbarStyle+":"+action+":"+label;
                if (buttons[i]._mediaRenderKey !== renderKey) {
                    buttons[i]._mediaRenderKey=renderKey;
                    buttons[i].replaceChildren();
                    if (toolbarStyle !== "text-only") buttons[i].appendChild(PVI.mediaActionIcon(action));
                    if (toolbarStyle !== "icon-only") {
                        var labelNode=doc.createElement("span"); labelNode.textContent=label;
                        labelNode.style.setProperty("pointer-events","none","important");
                        buttons[i].appendChild(labelNode);
                    }
                }
                buttons[i].setAttribute("aria-pressed",action==="pin" ? String(PVI.pinned) : "false");
                if (action!=="pin") buttons[i].removeAttribute("aria-pressed");
                buttons[i].style.order = order < 0 ? "999" : String(order);

                var visible = order >= 0;
                if (interactiveVideo && action === "pin") visible = true;
                if (capabilities.overlayVideo && action==="fullscreen") visible=false;
                if (capabilities.overlayVideo && /^(?:download|open|copy)$/.test(action)) {
                    var direct=PVI.liveVideoFile(capabilities);
                    buttons[i].disabled=!direct;
                    buttons[i].title=direct?label:"Direct video file unavailable (stream or protected source)";
                    buttons[i].setAttribute("aria-disabled",String(!direct));
                } else if (/^(?:download|open|copy)$/.test(action)) {
                    buttons[i].disabled=false;
                    buttons[i].removeAttribute("aria-disabled");
                    buttons[i].title=label;
                }
                if (action === "prev" || action === "next") {
                    visible = visible && layout === "gallery" && isAlbum;
                    if (!visible) {
                        buttons[i].disabled = false;
                        buttons[i].removeAttribute("aria-disabled");
                        buttons[i].style.removeProperty("opacity");
                        buttons[i].style.setProperty("cursor","pointer","important");
                    }
                } else if (
                    action === "zoomOut" ||
                    action === "fit" ||
                    action === "zoomIn" ||
                    action === "pan"
                ) {
                    visible = visible && capabilities.imageTransforms;
                } else if (action === "fullscreen" && capabilities.nativeVideo) {
                    visible = false;
                }

                buttons[i].style.setProperty("display",visible ? "inline-flex" : "none","important");
                buttons[i].style.setProperty("background",action==="pin"&&PVI.pinned?"#375b89":"#202c3d","important");
                buttons[i].style.setProperty("color","#f8fafc","important");
                buttons[i].style.setProperty("grid-row",action === "prev" || action === "next" ? "1":"auto","important");
            }

            PVI.setGalleryDock(layout !== "minimal" || interactiveVideo);
            // Raise the dock after the viewer, even when both use max z-index.
            if (interactiveVideo && PVI.CTL.parentNode===doc.documentElement &&
                PVI.CTL!==doc.documentElement.lastElementChild) doc.documentElement.appendChild(PVI.CTL);
            PVI.positionCornerActions();
            if (layout === "minimal" && !interactiveVideo) PVI.setActionsExpanded(false);
            if (PVI.CTL_THUMBS) {
                PVI.CTL_THUMBS.style.setProperty("grid-row",isAlbum?"2":"auto","important");
                PVI.CTL_THUMBS.style.setProperty("grid-column",isAlbum?"1 / -1":"auto","important");
            }
            if (PVI.CTL_INFO) {
                PVI.CTL_INFO.style.setProperty("display",layout === "developer" ? "inline-block" : "none","important");
                PVI.CTL_INFO.style.setProperty("position","fixed","important");
                PVI.CTL_INFO.style.setProperty("top","6px","important");
                PVI.CTL_INFO.style.setProperty("left","6px","important");
                PVI.CTL_INFO.style.setProperty("pointer-events","none","important");
                PVI.CTL_INFO.style.setProperty("grid-row","1","important");
                PVI.CTL_INFO.style.setProperty("grid-column","1 / 5","important");
                if (layout === "developer" && PVI.CNT) {
                    src = PVI.CNT.src || "";
                    dimensions = PVI.CNT.naturalWidth && PVI.CNT.naturalHeight
                        ? " " + PVI.CNT.naturalWidth + "×" + PVI.CNT.naturalHeight
                        : "";
                    PVI.CTL_INFO.textContent = (PVI.CNT.localName || "media") + dimensions + " · " + src;
                    PVI.CTL_INFO.title = src;
                }
            }
        },
        controlZoom: function (action) {
            if (PVI.CNT !== PVI.IMG || PVI.state !== 4) {
                return;
            }

            if (action === "pan") {
                PVI.fullzmtoggle(true);
                if (PVI.fullZm === 1) {
                    PVI.fullZm = 2;
                    PVI.CNT.style.cursor = PVI.pinned ? "move" : "grab";
                }
                PVI.updatePopupControls();
                return;
            }

            if (!PVI.fullZm) {
                PVI.fullzmtoggle(false);
            }

            if (!PVI.fullZm || PVI.state !== 4) {
                return;
            }

            if (action === "zoomOut") {
                PVI.resize("-");
            } else if (action === "zoomIn") {
                PVI.resize("+");
            } else {
                PVI.resize(cfg.keys.mFit);
            }

            PVI.updatePopupControls();
        },
        togglePin: function () {
            if (!PVI.DIV || PVI.state !== 4) {
                return;
            }

            // Managed streams remain in their original iframe; pin in place only.
            // Transfer eligible video immediately on the user gesture; do not
            // rely on hover movement events from the native video controls.
            var pinPolicy=PVI.mediaPinPolicy();
            if (!PVI.pinned && pinPolicy.mode==="detach" && PVI.createPinnedCard()) {
                PVI.reset(false);
                PVI.TRG=null;
                PVI.fireHide=false;
                return;
            }
            PVI.pinned = !PVI.pinned;
            // Keep live media and non-reloadable image sources in the viewer.
            // Snapshot cards are only safe for decoded, ordinary HTTP images.
            PVI._pinRetainLive = PVI.pinned && pinPolicy.mode==="live";
            if (PVI.pinned) {
                if (PVI.timers.m_move) {
                    win.cancelAnimationFrame(PVI.timers.m_move);
                    PVI.timers.m_move = null;
                }

                PVI.DIV.style.position = "fixed";
                PVI.DIV.style.zIndex = "2147483647";
                PVI.DIV.style.cursor = PVI.videoInteractive() ? "default" : "move";
                if (PVI.CNT) {
                    PVI.CNT.style.cursor = PVI.videoInteractive() ? "auto" : "move";
                }
                PVI.DIV.setAttribute("data-pinned", "true");
                if (PVI.CNT === PVI.VID) {
                    PVI._pinVideoControls = PVI.VID.controls;
                    PVI.VID.controls = true;
                }
            } else {
                PVI.pinDragEnd();
                PVI._pinDragging = false;
                PVI._pinDrag = null;
                PVI.DIV.removeAttribute("data-pinned");
                if (PVI.CNT === PVI.VID && typeof PVI._pinVideoControls === "boolean") PVI.VID.controls = PVI._pinVideoControls;
                PVI._pinVideoControls = null;
                PVI.DIV.style.cursor = "";
                if (PVI.CNT) {
                    PVI.CNT.style.cursor = PVI.fullZm === 2 ? "grab" : "";
                }
                if (PVI.fullZm && !PVI.videoInteractive()) {
                    PVI.fullzmtoggle(false);
                } else {
                    PVI.show();
                }
            }

            PVI.updatePopupControls();
        },
        // Choose a position only when a new card is created. Existing cards
        // retain their user-selected geometry and the new card retains its size.
        pinnedPlacement: function (rect, viewportWidth, viewportHeight, occupied) {
            var width=Math.min(viewportWidth,Math.max(40,rect.width)),
                height=Math.min(viewportHeight,Math.max(40,rect.height)),
                maxX=Math.max(0,viewportWidth-width),maxY=Math.max(0,viewportHeight-height),
                clamp=function(value,max){return Math.max(0,Math.min(max,value));},
                preferredX=clamp(rect.left,maxX),preferredY=clamp(rect.top,maxY);
            var boxes=occupied.filter(function(b){return b.right>b.left&&b.bottom>b.top;});
            if (!boxes.length) return {left:preferredX,top:preferredY};
            // Bounded candidates: edges, a uniform screen grid and positions
            // adjacent to up to 16 recent cards. Score against every card.
            var xs=new Set([0,maxX,preferredX]),ys=new Set([0,maxY,preferredY]);
            for(var i=1;i<5;i++){xs.add(maxX*i/5);ys.add(maxY*i/5);}
            boxes.slice(-16).forEach(function(b){
                xs.add(clamp(b.left-width-8,maxX));xs.add(clamp(b.right+8,maxX));
                ys.add(clamp(b.top-height-8,maxY));ys.add(clamp(b.bottom+8,maxY));
            });
            var best=null;
            xs.forEach(function(x){ys.forEach(function(y){
                var overlap=0;
                boxes.forEach(function(b){
                    overlap+=Math.max(0,Math.min(x+width,b.right)-Math.max(x,b.left))*
                        Math.max(0,Math.min(y+height,b.bottom)-Math.max(y,b.top));
                });
                var distance=(x-preferredX)*(x-preferredX)+(y-preferredY)*(y-preferredY);
                if (!best || overlap<best.overlap || (overlap===best.overlap&&distance<best.distance))
                    best={left:x,top:y,overlap:overlap,distance:distance};
            });});
            return {left:best.left,top:best.top};
        },
        resizePinnedCard: function (card, width, height) {
            var rect, left, top, maxLeft, maxTop;

            if (!card) {
                return;
            }

            rect = card.getBoundingClientRect();
            viewportDimensions();
            width = Math.min(winW, Math.max(40, width));
            height = Math.min(winH, Math.max(40, height));
            left = rect.left;
            top = rect.top;
            maxLeft = Math.max(0, winW - width);
            maxTop = Math.max(0, winH - height);
            card.style.setProperty("width", width + "px", "important");
            card.style.setProperty("height", height + "px", "important");
            card.style.setProperty("left", Math.max(0, Math.min(maxLeft, left)) + "px", "important");
            card.style.setProperty("top", Math.max(0, Math.min(maxTop, top)) + "px", "important");
        },
        reflowPinnedCards: function () {
            PVI.pins.forEach(function (card) {
                var rect = card.getBoundingClientRect();
                if (card._pinRestore) {
                    viewportDimensions();
                    PVI.resizePinnedCard(card, winW - 24, winH - 24);
                } else {
                    PVI.resizePinnedCard(card, rect.width, rect.height);
                }
            });
        },
        removePinnedCard: function (card) {
            if (card._endPinResize) card._endPinResize();
            if (card._endPinDrag) card._endPinDrag();
            var video=card.querySelector("video");
            if (video) {video.pause();video.removeAttribute("src");video.load();}
            card.remove();
            PVI.pins = PVI.pins.filter(function (item) { return item !== card; });
            if (!PVI.pins.length) {
                win.removeEventListener("resize", PVI.reflowPinnedCards);
            }
        },
        pinnedCardAction: function (card, action) {
            var image, src, rect, ratio, width, height, maxWidth, maxHeight;

            if (!card || !action) {
                return;
            }

            image = card.querySelector("img,video");
            src = image && (image.currentSrc || image.src);
            if (!src) {
                return;
            }

            rect = card.getBoundingClientRect();
            var mediaWidth=image.videoWidth || image.naturalWidth,mediaHeight=image.videoHeight || image.naturalHeight;
            ratio =
                (mediaWidth && mediaHeight
                    ? mediaHeight / mediaWidth
                    : rect.height / Math.max(1, rect.width)) || 1;

            if (action === "zoomOut" || action === "zoomIn") {
                card._pinRestore = null;
                width = rect.width * (action === "zoomIn" ? 4 / 3 : 0.75);
                PVI.resizePinnedCard(card, width, width * ratio);
            } else if (action === "fit") {
                card._pinRestore = null;
                viewportDimensions();
                maxWidth = Math.max(120, winW * 0.85);
                maxHeight = Math.max(120, winH * 0.85);
                width = Math.min(maxWidth, maxHeight / ratio);
                PVI.resizePinnedCard(card, width, width * ratio);
            } else if (action === "fullscreen") {
                if (!card._pinRestore) {
                    card._pinRestore = {
                        left: card.style.left,
                        top: card.style.top,
                        width: card.style.width,
                        height: card.style.height,
                    };
                    viewportDimensions();
                    width = Math.max(40, winW - 24);
                    height = Math.max(40, winH - 24);
                    card.style.setProperty("left", "12px", "important");
                    card.style.setProperty("top", "12px", "important");
                    PVI.resizePinnedCard(card, width, height);
                } else {
                    card.style.setProperty("left", card._pinRestore.left, "important");
                    card.style.setProperty("top", card._pinRestore.top, "important");
                    PVI.resizePinnedCard(card, parseFloat(card._pinRestore.width), parseFloat(card._pinRestore.height));
                    card._pinRestore = null;
                }
            } else if (action === "open") {
                Port.send({ cmd: "open", url: src });
            } else if (action === "copy") {
                if (win.navigator.clipboard && win.navigator.clipboard.writeText) {
                    win.navigator.clipboard.writeText(src).catch(function (error) {
                        console.warn(app.name + ": Could not copy pinned image URL", error);
                    });
                }
            } else if (action === "download") {
                PVI.downloadPinnedCard(card);
            }
        },
        // Only direct, unprotected video files are eligible; do not download manifests.
        pinnedDownloadSource: function (media) {
            if (!media) return null;
            var src=media.currentSrc || media.src || "";
            if (media.localName!=="video") return src || null;
            if (media.srcObject || media.mediaKeys || !Number.isFinite(media.duration) || media.duration<=0) return null;
            try {
                var url=new URL(src);
                return /^https?:$/.test(url.protocol) && !url.username && !url.password &&
                    !/\.(?:m3u8|mpd)$/i.test(url.pathname) ? src : null;
            } catch (_) {return null;}
        },
        downloadPinnedCard: function (card) {
            var image = card && card.querySelector("img,video"),
                src = PVI.pinnedDownloadSource(image),
                msg;

            if (!src) {
                return;
            }

            msg = {
                cmd: "download",
                url: src,
                priorityExt: cfg.hz.ext,
                mimetoext: JSON.stringify(parseJSONSetting(cfg.hz.ext2, {})),
                ext: parseJSONSetting(cfg.hz.ext3, {})[image.audio ? "audio" : image.localName],
            };
            var filename = buildDownloadFilename(cfg.hz.downloadTemplate, image, msg.ext || "", 1);
            if (filename) msg.filename = filename;
            if (cfg.hz.save) {
                msg.path = cfg.hz.save;
            }

            requestMediaDownload(msg);
        },
        // Pinning policy is evaluated on demand: readiness, source and overlays
        // can change between hover and the user's pin gesture.
        mediaPinPolicy: function (capabilities) {
            var media=capabilities||PVI.mediaCapabilities(), mode="live";
            if (!media.ready) mode="unavailable";
            else if (media.kind==="nativeVideo" && PVI.canDetachVideo()) mode="detach";
            else if (media.kind==="image" && PVI.canSnapshotImage()) mode="snapshot";
            return {kind:media.kind,mode:mode,interactive:media.interactiveVideo};
        },
        canSnapshotImage: function () {
            var image = PVI.CNT;
            return !!(!PVI.legacyVideoPlayer() && image && image === PVI.IMG && image.localName === "img" &&
                image.complete && image.naturalWidth > 0 && /^https?:\/\//i.test(image.currentSrc || image.src || "") &&
                !/\.(?:mp4|webm|m4v|mov|m3u8|mpd)(?:[?#]|$)/i.test(image.currentSrc || image.src || "") &&
                !(PVI.VID && PVI.VID.src && PVI.VID.style.display !== "none"));
        },
        canDetachVideo: function () {
            var video=PVI.VID;
            if (!video || PVI.CNT!==video || video.localName!=="video" ||
                video.readyState<2 || !video.videoWidth || !Number.isFinite(video.duration) ||
                video.duration<=0 || video.srcObject || video.mediaKeys ||
                video.parentNode!==PVI.DIV || (video.querySelector && video.querySelector("source"))) return false;
            try {
                var url=new URL(video.currentSrc || video.src);
                return /^https?:$/.test(url.protocol) && !url.username && !url.password &&
                    !/\.(?:m3u8|mpd)$/i.test(url.pathname);
            } catch (_) {return false;}
        },
        detachPinnedVideo: function (card,video) {
            // Keep the actual player, not a second network-backed copy.
            var replacement=doc.createElement("video");
            replacement.IMGS_=replacement.IMGS_c=true;
            replacement.style.cssText=video.style.cssText;
            replacement.style.display="none";
            replacement.style.cursor="";
            replacement.volume=cfg.hz.mediaVolume/100;
            replacement.autoplay=true;
            replacement.playsInline=true;
            replacement.disablePictureInPicture=false;
            replacement.addEventListener("loadeddata",PVI.content_onready);
            replacement.addEventListener("error",PVI.content_onerror,true);
            if (cfg.hz.thumbAsBG || cfg.hz.history) replacement.addEventListener("canplay",PVI.content_onload);
            var playing=!video.paused, time=video.currentTime;
            video.removeEventListener("loadeddata",PVI.content_onready);
            video.removeEventListener("error",PVI.content_onerror,true);
            video.removeEventListener("canplay",PVI.content_onload);
            PVI.DIV.appendChild(replacement);
            PVI.VID=PVI.CNT=replacement;
            PVI._pinVideoControls=null;
            card.insertBefore(video,card.firstChild);
            // Native video controls establish their own stacking context in
            // Firefox. Keep the entire player below the card's corner buttons.
            video.style.setProperty("position","absolute","important");
            video.style.setProperty("inset","0","important");
            video.style.setProperty("z-index","0","important");
            video.controls=true;
            video.autoplay=false;
            // Some engines pause on reparenting. Restore intent, never create
            // another source request explicitly; native controls remain available.
            if (Number.isFinite(time) && Math.abs(video.currentTime-time)>0.5) {
                try {video.currentTime=time;} catch (_) {}
            }
            if (playing && video.paused) {
                var resume=video.play();
                if (resume && resume.catch) resume.catch(function(){});
            }
        },
        createPinnedCard: function () {
            var src, rect, card, image, close, toolbar, drag, launcher, resize, grip;

            var policy=PVI.mediaPinPolicy(), isVideo=policy.mode==="detach";
            if (!isVideo && policy.mode!=="snapshot") {
                return false;
            }

            src = PVI.CNT.currentSrc || PVI.CNT.src;
            rect = PVI.DIV.getBoundingClientRect();
            card = doc.createElement("div");
            image = isVideo ? PVI.VID : doc.createElement("img");
            close = doc.createElement("button");

            card.className = "imagus-pinned-card";
            card.tabIndex = 0;
            card.setAttribute("role", "group");
            var mediaLabel=isVideo?"video":"image";
            card.setAttribute("data-pin-media",mediaLabel);
            card.setAttribute("aria-label", "Pinned "+mediaLabel+". "+(isVideo?"Drag the move handle or use arrow keys; ":"Arrow keys move; ")+"Escape closes.");
            card.IMGS_ = card.IMGS_c = true;
            card.style.cssText =
                "position:fixed !important; left:" +
                Math.max(0, rect.left) +
                "px !important; top:" +
                Math.max(0, rect.top) +
                "px !important; width:" +
                Math.max(40, rect.width) +
                "px !important; height:" +
                Math.max(40, rect.height) +
                "px !important; z-index:" +
                ++PVI.pinZ +
                " !important; overflow:hidden !important; box-sizing:border-box !important; background:#111827 !important; border:1px solid rgba(148,163,184,.55) !important; border-radius:8px !important; box-shadow:0 12px 36px rgba(15,23,42,.28) !important; cursor:move !important; pointer-events:auto !important;";

            card.style.setProperty("isolation","isolate","important");
            // Keep a dedicated move grip above the detached native player.
            if (isVideo) {
                grip=doc.createElement("button");
                grip.type="button";
                grip.className="imagus-pinned-move";
                grip.IMGS_=true;
                grip.title="Move pinned video";
                grip.setAttribute("aria-label",grip.title);
                grip.textContent="⠿";
                PVI.styleMediaButton(grip);
                grip.style.cssText+="position:absolute !important;top:6px !important;left:6px !important;z-index:4 !important;width:26px !important;min-width:26px !important;height:26px !important;padding:0 !important;cursor:move !important;touch-action:none !important;pointer-events:auto !important;";
            }
            // A separate resize grip avoids stealing events from native playback.
            resize=doc.createElement("button");
            resize.type="button";
            resize.className="imagus-pinned-resize";
            resize.IMGS_=true;
            resize.title="Resize pinned "+mediaLabel+" (arrow keys; Shift for larger steps)";
            resize.setAttribute("aria-label",resize.title);
            resize.appendChild(PVI.mediaActionIcon("resize"));
            PVI.styleMediaButton(resize);
            resize.style.cssText+="position:absolute !important;"+(isVideo?"top:6px !important;left:38px !important;cursor:nwse-resize !important;":"bottom:2px !important;right:2px !important;cursor:nwse-resize !important;")+"z-index:5 !important;width:26px !important;min-width:26px !important;height:26px !important;padding:0 !important;touch-action:none !important;pointer-events:auto !important;";
            resize.onpointerdown=function(e){
                if(e.button!==0 || e.isPrimary===false) return;
                e.stopImmediatePropagation();e.preventDefault();
                if(card._endPinDrag) card._endPinDrag();
                if(card._endPinResize) card._endPinResize();
                card._pinRestore=null;
                var initial=card.getBoundingClientRect(),x=e.clientX,y=e.clientY;
                var move=function(ev){
                    viewportDimensions();
                    var ratio=initial.width/Math.max(1,initial.height);
                    var deltaX=ev.clientX-x,deltaY=(ev.clientY-y)*ratio;
                    var delta=Math.abs(deltaX)>=Math.abs(deltaY)?deltaX:deltaY;
                    var limit=Math.min(winW-initial.left,(winH-initial.top)*ratio);
                    var width=Math.max(Math.max(40,40*ratio),Math.min(limit,initial.width+delta));
                    PVI.resizePinnedCard(card,width,width/ratio);
                    ev.preventDefault();ev.stopImmediatePropagation();
                };
                card._endPinResize=PVI.bindCapturedPinGesture(resize,e,move,function(){
                    card._endPinResize=null;
                });
            };
            resize.onkeydown=function(e){
                var delta=PVI.pinKeyboardDelta(e.key,e.shiftKey);
                if(!delta) return;
                var r=card.getBoundingClientRect();
                var width=Math.max(40,r.width+delta.size);
                card._pinRestore=null;
                PVI.resizePinnedCard(card,width,width*r.height/Math.max(1,r.width));
                e.stopImmediatePropagation();e.preventDefault();
            };
            if (!isVideo) image.addEventListener("error",function () { PVI.removePinnedCard(card); },{once:true});
            if (!isVideo) {image.src = src; image.alt = "Pinned image";}
            image.draggable = false;
            image.filename = PVI.CNT.filename || "";
            image._pinCaption = (PVI.TRG && PVI.TRG.IMGS_caption) || "";
            image.style.cssText =
                "display:block !important; width:100% !important; height:100% !important; object-fit:" +
                (cfg.hz.displayFit || "contain") +
                " !important; user-select:none !important; pointer-events:"+(isVideo?"auto":"none")+" !important;";

            close.type = "button";
            close.textContent = "×";
            close.title = "Close pinned "+mediaLabel;
            close.setAttribute("aria-label",close.title);
            close.style.cssText =
                "position:absolute !important; top:6px !important; right:6px !important; z-index:1 !important; width:26px !important; height:26px !important; padding:0 !important; border:1px solid rgba(148,163,184,.55) !important; border-radius:6px !important; background:rgba(15,23,42,.78) !important; color:#fff !important; cursor:pointer !important; font:600 18px/22px system-ui,sans-serif !important;";

            launcher = doc.createElement("button");
            launcher.type = "button";
            launcher.className = "imagus-pinned-card-toggle";
            launcher.IMGS_ = true;
            launcher.title = "Pinned "+mediaLabel+" actions";
            launcher.setAttribute("aria-label",launcher.title);
            launcher.setAttribute("aria-expanded","false");
            PVI.styleMediaButton(launcher);
            launcher.style.cssText += "position:absolute !important;top:6px !important;right:38px !important;z-index:2 !important;width:26px !important;min-width:26px !important;height:26px !important;padding:0 !important;border-radius:50% !important;";
            var chevron=PVI.mediaActionIcon("chevron");
            launcher.appendChild(chevron);
            toolbar = doc.createElement("div");
            toolbar.className = "imagus-pinned-card-controls";
            toolbar.IMGS_ = true;
            toolbar.style.cssText =
                "position:absolute !important; top:38px !important; right:6px !important; width:max-content !important; max-width:calc(100% - 12px) !important; max-height:calc(100% - 44px) !important; overflow:auto !important; z-index:2 !important; display:none !important; flex-direction:column !important; gap:4px !important; padding:6px !important; box-sizing:border-box !important; border:1px solid #475569 !important; border-radius:10px !important; background:#111827 !important; pointer-events:auto !important;";
            toolbar.setAttribute("role","group");
            toolbar.setAttribute("aria-label",launcher.title);
            function setExpanded(open) {
                launcher.setAttribute("aria-expanded",String(open));
                toolbar.style.setProperty("display",open?"flex":"none","important");
                chevron.style.setProperty("transform",open?"rotate(180deg)":"none","important");
            }
            launcher.onclick=function(e){e.stopImmediatePropagation();e.preventDefault();setExpanded(launcher.getAttribute("aria-expanded")!=="true");};

            var cardActions = [
                    ["zoomOut", "−", "Zoom out"],
                    ["fit", "Fit", "Fit image"],
                    ["zoomIn", "+", "Zoom in"],
                    ["open", "↗", "Open original"],
                    ["copy", "⧉", "Copy URL"],
                    ["download", "↓", "Download"],
                    ["fullscreen", "⛶", "Full view"],
                ],
                configuredOrder = String(cfg.hz.toolbarOrder || "")
                    .split(",")
                    .map(function (action) {
                        return action.trim();
                    }),
                cardStyle = cfg.hz.toolbarStyle || "icon-text";

            cardActions.forEach(function (definition) {
                var action = definition[0],
                    order = configuredOrder.indexOf(action),
                    button,
                    icon = definition[1],
                    label = definition[2];

                if (order < 0 || (action==="download" && !PVI.pinnedDownloadSource(image))) {
                    return;
                }

                button = doc.createElement("button");
                button.type = "button";
                button.setAttribute("data-action", action);
                button.title = label;
                button.setAttribute("aria-label", label);
                if (cardStyle !== "text-only") button.appendChild(PVI.mediaActionIcon(action));
                if (cardStyle !== "icon-only") {
                    var text=doc.createElement("span");text.textContent=label;button.appendChild(text);
                }
                PVI.styleMediaButton(button);
                button.style.setProperty("flex","0 0 auto","important");
                button.style.setProperty("justify-content","flex-start","important");
                button.style.setProperty("order", String(order), "important");
                button.onclick = function (e) {
                    e.stopImmediatePropagation();
                    e.preventDefault();
                    PVI.pinnedCardAction(card, action);
                };
                toolbar.appendChild(button);
            });

            close.onclick = function (e) {
                e.stopImmediatePropagation();
                e.preventDefault();
                PVI.removePinnedCard(card);
            };

            card.onkeydown = function (e) {
                var delta=PVI.pinKeyboardDelta(e.key,e.shiftKey);
                if (e.key === "Escape") {
                    if (launcher.getAttribute("aria-expanded")==="true") {setExpanded(false);launcher.focus();}
                    else PVI.removePinnedCard(card);
                } else if ((e.target === card || e.target === grip) && delta) {
                    var rect = card.getBoundingClientRect();
                    card._pinRestore = null;
                    card.style.setProperty("left", (rect.left + delta.x) + "px", "important");
                    card.style.setProperty("top", (rect.top + delta.y) + "px", "important");
                    PVI.resizePinnedCard(card, rect.width, rect.height);
                } else {
                    return;
                }
                e.stopImmediatePropagation();
                e.preventDefault();
            };

            card.onmousedown = function (e) {
                card.style.setProperty("z-index", String(++PVI.pinZ), "important");
                if (e.target===grip) return;
                startDrag(e);
            };
            function startDrag(e) {
                if (
                    e.button !== 0 ||
                    (isVideo && e.target===image && !e.altKey) ||
                    e.target === close || e.target === resize ||
                    e.target === launcher || launcher.contains(e.target) ||
                    (e.target.closest &&
                        e.target.closest(".imagus-pinned-card-controls"))
                ) {
                    return;
                }

                var startRect = card.getBoundingClientRect();
                if (card._endPinResize) card._endPinResize();
                if (card._endPinDrag) card._endPinDrag();
                card._pinRestore = null;
                drag = {
                    startX: e.clientX,
                    startY: e.clientY,
                    left: startRect.left,
                    top: startRect.top,
                };
                card.style.cursor = "grabbing";

                var move = function (ev) {
                    viewportDimensions();
                    var position=PVI.pinDragPosition(drag,ev.clientX,ev.clientY,card.offsetWidth,card.offsetHeight,winW,winH);
                    card.style.setProperty("left", position.left + "px", "important");
                    card.style.setProperty("top", position.top + "px", "important");
                    ev.stopImmediatePropagation();
                    ev.preventDefault();
                };
                var finish=function () {
                    card.style.cursor = "move";
                    drag = null;
                    card._endPinDrag = null;
                };
                card._endPinDrag = e.target===grip ?
                    PVI.bindCapturedPinGesture(grip,e,move,finish) : PVI.bindPinGesture(move,finish);
                e.stopImmediatePropagation();
                e.preventDefault();
            }
            if (grip) {
                grip.onpointerdown=function(e){
                    if (e.isPrimary===false || e.button!==0) return;
                    card.style.setProperty("z-index",String(++PVI.pinZ),"important");
                    startDrag(e);
                };
                card.appendChild(grip);
            }

            if (!isVideo) card.appendChild(image);
            card.appendChild(close);
            card.appendChild(launcher);
            card.appendChild(toolbar);
            card.appendChild(resize);
            doc.documentElement.appendChild(card);
            if (isVideo) PVI.detachPinnedVideo(card,image);
            PVI.resizePinnedCard(card, rect.width, rect.height);
            var placement=PVI.pinnedPlacement(card.getBoundingClientRect(),winW,winH,
                PVI.pins.map(function(item){return item.getBoundingClientRect();}));
            card.style.setProperty("left",placement.left+"px","important");
            card.style.setProperty("top",placement.top+"px","important");
            if (!PVI.pins.length) win.addEventListener("resize", PVI.reflowPinnedCards);
            PVI.pins.push(card);
            return true;
        },
        beginPinDrag: function (e) {
            var rect;

            if (!PVI.pinned || !PVI.DIV || PVI.state !== 4) {
                return;
            }

            PVI.pinDragEnd();
            rect = PVI.DIV.getBoundingClientRect();
            PVI._pinDragging = true;
            PVI._pinDrag = {
                startX: e.clientX,
                startY: e.clientY,
                left: rect.left,
                top: rect.top,
            };
            PVI.DIV.style.left = rect.left + "px";
            PVI.DIV.style.top = rect.top + "px";
            PVI.DIV.style.right = "auto";
            PVI.DIV.style.bottom = "auto";
            PVI.DIV.style.cursor = "grabbing";
            if (PVI.CNT && !PVI.videoInteractive()) {
                PVI.CNT.style.cursor = "grabbing";
            }
            PVI.md_x = e.clientX;
            PVI.md_y = e.clientY;
            PVI._endLivePinGesture=PVI.bindPinGesture(PVI.pinDragMove,function(){
                PVI._endLivePinGesture=null;
                PVI.pinDragEnd();
            });
            e.preventDefault();
        },
        pinDragMove: function (e) {
            var drag, position;

            if (!PVI._pinDragging || !PVI._pinDrag || !PVI.DIV) {
                return;
            }

            drag = PVI._pinDrag;
            viewportDimensions();
            position=PVI.pinDragPosition(drag,e.clientX,e.clientY,PVI.DIV.offsetWidth,PVI.DIV.offsetHeight,winW,winH);
            PVI.DIV.style.left = position.left + "px";
            PVI.DIV.style.top = position.top + "px";
            PVI.positionCornerActions();
            e.preventDefault();
        },
        pinDragEnd: function () {
            if (PVI._endLivePinGesture) {
                PVI._endLivePinGesture();
                return;
            }
            if (!PVI._pinDragging) {
                return;
            }

            PVI._pinDragging = false;
            PVI._pinDrag = null;
            if (PVI.pinned && PVI.DIV) {
                var cursor=PVI.videoInteractive() ? "" : "move";
                PVI.DIV.style.cursor = cursor;
                if (PVI.CNT) {
                    PVI.CNT.style.cursor = cursor;
                }
            }
        },
        liveVideoFile: function (capabilities) {
            var media=capabilities||PVI.mediaCapabilities();
            var video=media.legacyPlayer && media.legacyPlayer.querySelector("video.vjs-tech");
            if (!video || !PVI.pinnedDownloadSource(video)) return null;
            return video;
        },
        downloadCurrent: function () {
            var msg, templateFilename;
            var capabilities=PVI.mediaCapabilities();
            var media=capabilities.overlayVideo?PVI.liveVideoFile(capabilities):PVI.CNT;
            if (!media || !(media.currentSrc || media.src)) return;

            msg = {
                cmd: "download",
                url: media.currentSrc || media.src,
                priorityExt: cfg.hz.ext,
                mimetoext: JSON.stringify(parseJSONSetting(cfg.hz.ext2, {})),
                ext: parseJSONSetting(cfg.hz.ext3, {})[media.audio ? "audio" : media.localName],
            };
            templateFilename = buildDownloadFilename(
                cfg.hz.downloadTemplate,
                media,
                msg.ext || "",
                1,
                PVI.TRG && PVI.TRG.IMGS_caption
            );
            if (templateFilename) msg.filename = templateFilename;
            if (cfg.hz.save) msg.path = cfg.hz.save;

            requestMediaDownload(msg);
        },
        createCAP: function () {
            if (PVI.CAP) {
                return;
            }

            PVI.CAP = doc.createElement("div");
            buildNodes(PVI.CAP, [
                {
                    tag: "b",
                    attrs: {
                        style:
                            "display: none; " +
                            platform["transition_css"] +
                            ": background-color .1s; border-radius: 3px; padding: 0 2px",
                    },
                },
                " ",
                {
                    tag: "b",
                    attrs: {
                        style:
                            "display: " +
                            (cfg.hz.capWH ? "inline-block" : "none"),
                    },
                },
                " ",
                {
                    tag: "span",
                    attrs: {
                        style:
                            "color: inherit; display: " +
                            (cfg.hz.capText ? "inline-block" : "none"),
                    },
                },
            ]);

            var n = PVI.CAP.firstElementChild;

            do {
                n.IMGS_ = n.IMGS_c = true;
            } while ((n = n.nextElementSibling));

            PVI.CAP.IMGS_ = PVI.CAP.IMGS_c = true;
            PVI.create();
            n = cfg.hz.capStyle;

            PVI.palette.wh_fg = n ? "rgb(100, 0, 0)" : "rgb(204, 238, 255)";
            PVI.palette.wh_fg_hd = n ? "rgb(255, 0, 0)" : "rgb(120, 210, 255)";
            PVI.CAP.style.cssText =
                "left:0; right:auto; display:block; cursor:default; position:absolute; width:auto; height:auto; border:0; white-space: " +
                (cfg.hz.capWrapByDef ? "pre-line" : "nowrap") +
                '; font:13px/1.4em "Trebuchet MS",sans-serif; background:rgba(' +
                (n ? "255,255,255,.95" : "0,0,0,.75") +
                ") !important; color:#" +
                (n ? "000" : "fff") +
                " !important; box-shadow: 0 0 1px #" +
                (n ? "666" : "ddd") +
                " inset; padding:0 4px; border-radius: 3px";
            n = cfg.hz.capPos ? "bottom" : "top";
            PVI.CAP.overhead = Math.max(
                -18,
                Math.min(0, PVI.DBOX[n[0] + "p"] - 18)
            );
            PVI.CAP.style[n] = PVI.CAP.overhead + "px";
            PVI.CAP.overhead = Math.max(
                0,
                -PVI.CAP.overhead - PVI.DBOX[n[0] + "bm"]
            );
            PVI.DIV.appendChild(PVI.CAP);
        },
        prepareCaption: function (trg, caption) {
            if (caption && typeof caption === "string") {
                var parsedCaption = new win.DOMParser().parseFromString(
                    "<!doctype html><body>" + caption,
                    "text/html"
                );
                trg.IMGS_caption = (parsedCaption.body.textContent || "")
                    .trim()
                    .replace(/[\n\r]+/g, " ");
            } else {
                trg.IMGS_caption = "";
            }
        },
        flash_caption: function () {
            PVI.timers.pileflicker = 0;
            PVI.timers.pile_flash = setInterval(PVI.flick_caption, 150);
        },
        flick_caption: function () {
            if (PVI.timers.pileflicker++ >= cfg.hz.capFlashCount * 2) {
                PVI.timers.pileflicker = null;
                clearInterval(PVI.timers.pile_flash);
                return;
            }

            var s = PVI.CAP.firstChild.style;
            s.backgroundColor =
                s.backgroundColor === PVI.palette.pile_bg
                    ? "red"
                    : PVI.palette.pile_bg;
        },
        updateCaption: function () {
            var c = PVI.CAP,
                h;

            if (!c || c.state === 0) {
                return;
            }

            if (c.style.display !== "none") {
                return;
            }

            if (cfg.hz.popupLayout === "gallery" && PVI.galleryState()) {
                c.firstChild.style.display = "none";
                clearTimeout(PVI.timers.pile_flash);
                clearInterval(PVI.timers.pile_flash);
            } else if (PVI.TRG.IMGS_album) {
                if (
                    c.firstChild.style.display === "none" &&
                    (h = PVI.stack[PVI.TRG.IMGS_album]) &&
                    h[2]
                ) {
                    h = c.firstChild.style;
                    h.color = PVI.palette.pile_fg;
                    h.backgroundColor = PVI.palette.pile_bg;
                    h.display = "inline-block";

                    if (cfg.hz.capFlashCount) {
                        if (cfg.hz.capFlashCount > 5) {
                            cfg.hz.capFlashCount = 5;
                        }

                        clearTimeout(PVI.timers.pile_flash);
                        PVI.timers.pile_flash = setTimeout(
                            PVI.flash_caption,
                            PVI.anim.maxDelay
                        );
                    }
                }
            }

            if (PVI.CNT !== PVI.IFR) {
                h = c.children[1];

                if (cfg.hz.capWH || c.state === 2) {
                    h.style.display = "inline-block";
                    h.style.color =
                        PVI.palette[
                            PVI.TRG.IMGS_HD === false ? "wh_fg_hd" : "wh_fg"
                        ];
                    h.textContent = (
                        PVI.TRG.IMGS_SVG
                            ? PVI.stack[PVI.IMG.src]
                            : [PVI.CNT.naturalWidth, PVI.CNT.naturalHeight]
                    ).join("\u00d7");
                } else {
                    h.style.display = "none";
                }
            }

            h = c.lastChild;

            if (cfg.hz.capText || c.state === 2) {
                h.textContent = PVI.TRG.IMGS_caption || "";
                h.style.display = "inline";
            } else {
                h.style.display = "none";
            }

            c.style.display = PVI.DIV.curdeg % 360 ? "none" : "block";
        },
        attrObserver: function (target, isStyle, oldValue) {
            if (isStyle) {
                var bgImage = target.style.backgroundImage;

                if (
                    (!bgImage ||
                        (oldValue &&
                            oldValue.indexOf(bgImage.slice(5, -2)) !== -1)) &&
                    oldValue &&
                    oldValue.indexOf("opacity") === -1 &&
                    target.style.cssText.indexOf("opacity") === -1
                ) {
                    return;
                }
            }

            PVI.resetNode(target);
        },
        onAttrChange: function (e) {
            if (e.attrChange !== 1) {
                return;
            }

            var target = e.target;

            switch (e.attrName) {
                case "style":
                    var bgImg = target.style.backgroundImage;

                    // Not perfect, new bg url can be just part of the old url
                    if (
                        (!bgImg ||
                            e.prevValue.indexOf(bgImg.slice(5, -2)) !== -1) &&
                        e.prevValue.indexOf("opacity") === -1 &&
                        target.style.cssText.indexOf("opacity") === -1
                    ) {
                        return;
                    }
                /* falls through */
                case "href":
                case "src":
                case "title":
                case "alt":
                    if (target === PVI.TRG) {
                        PVI.nodeToReset = target;
                    } else {
                        PVI.resetNode(target);
                    }

                    target.removeEventListener(
                        "DOMAttrModified",
                        PVI.onAttrChange
                    );
            }

            e.stopPropagation();
        },
        listen_attr_changes: function (node) {
            if (PVI.mutObserver) {
                PVI.mutObserver.observe(node, PVI.mutObserverConf);
            } else {
                node.addEventListener("DOMAttrModified", PVI.onAttrChange);
            }
        },
        resetNode: function (node, keepAlbum) {
            delete node.IMGS_c;
            delete node.IMGS_c_resolved;
            delete node.IMGS_thumb;
            delete node.IMGS_thumb_ok;
            delete node.IMGS_SVG;
            delete node.IMGS_HD;
            delete node.IMGS_HD_stack;
            delete node.IMGS_fallback_zoom;

            if (!keepAlbum) {
                delete node.IMGS_album;
            }

            if (node.localName !== "a") {
                return;
            }

            var childNodes = node.querySelectorAll(
                'img[src], :not(img)[style*="background-image"],' +
                    "b, i, u, strong, em, span, div"
            );

            if (childNodes.length) {
                [].forEach.call(childNodes, function (el) {
                    if (el.IMGS_c) {
                        PVI.resetNode(el);
                    }
                });
            }
        },
        getImages: function (el) {
            var imgs, p;
            var isHTMLElement = el && el instanceof win.HTMLElement;

            // For overlays (it deals with common cases, not a general solution)
            if (isHTMLElement) {
                if (el.childElementCount > 0 && el.childElementCount < 3) {
                    imgs = el.firstElementChild;

                    if (imgs.childElementCount && imgs.childElementCount < 4) {
                        if (imgs.firstElementChild.localName === "img") {
                            imgs = imgs.firstElementChild;
                        } else if (imgs.lastElementChild.localName === "img") {
                            imgs = imgs.lastElementChild;
                        }
                    }

                    if (
                        imgs.src &&
                        !/\S/.test(el.textContent) &&
                        el.offsetWidth - imgs.offsetWidth < 25 &&
                        el.offsetHeight - imgs.offsetHeight < 25
                    ) {
                        el = imgs;
                    }
                } else if (
                    !el.childElementCount &&
                    el.parentNode.childElementCount <= 5 &&
                    (el.localName === "img"
                        ? el.src.lastIndexOf("data:", 0) === 0 ||
                          el.naturalWidth < 3 ||
                          el.naturalHeight < 3 ||
                          el.style.opacity === "0"
                        : !/\S/.test(el.textContent)) &&
                    el.style.backgroundImage[0] !== "u"
                ) {
                    p = el.previousElementSibling;
                    // Read overlay geometry at most once per property during
                    // this synchronous sibling search; no cross-event cache.
                    var overlayParent, overlayLeft, overlayTop,
                        overlayWidth, overlayHeight;
                    [
                        p && p.previousElementSibling,
                        p,
                        el.nextElementSibling,
                    ].some(function (sib) {
                        if (
                            sib &&
                            sib.localName === "img" &&
                            sib.offsetParent === (overlayParent === void 0
                                ? (overlayParent = el.offsetParent) : overlayParent) &&
                            Math.abs(sib.offsetLeft - (overlayLeft === void 0
                                ? (overlayLeft = el.offsetLeft) : overlayLeft)) <= 10 &&
                            Math.abs(sib.offsetTop - (overlayTop === void 0
                                ? (overlayTop = el.offsetTop) : overlayTop)) <= 10 &&
                            Math.abs(sib.clientWidth - (overlayWidth === void 0
                                ? (overlayWidth = el.clientWidth) : overlayWidth)) <= 30 &&
                            Math.abs(sib.clientHeight - (overlayHeight === void 0
                                ? (overlayHeight = el.clientHeight) : overlayHeight)) <= 30
                        ) {
                            el = sib;
                            return true;
                        }
                    });
                }
            }

            // TODO: too raw, somehow should consider the ratio too
            if (
                el.clientWidth > topWinW * 0.7 &&
                el.clientHeight > topWinH * 0.7
            ) {
                return null;
            }

            imgs = { imgSRC_o: el.currentSrc || el.src || el.data || null };

            if (!imgs.imgSRC_o && el.localName === "image") {
                imgs.imgSRC_o = el.getAttributeNS(
                    "http://www.w3.org/1999/xlink",
                    "href"
                );

                if (imgs.imgSRC_o) {
                    imgs.imgSRC_o = PVI.normalizeURL(imgs.imgSRC_o);
                } else {
                    delete imgs.imgSRC_o;
                }
            }

            if (imgs.imgSRC_o) {
                if (!isHTMLElement) {
                    imgs.imgSRC_o = PVI.normalizeURL(imgs.imgSRC_o);
                    // Ignore "spacer.gif"
                } else if (
                    (el.naturalWidth > 0 && el.naturalWidth < 3) ||
                    (el.naturalHeight > 0 && el.naturalHeight < 3)
                ) {
                    imgs.imgSRC_o = null;
                }

                if (imgs.imgSRC_o) {
                    imgs.imgSRC = imgs.imgSRC_o.replace(PVI.rgxHTTPs, "");
                }
            }

            if (!isHTMLElement) {
                return imgs.imgSRC ? imgs : null;
            }

            if (el.style.backgroundImage[0] === "u") {
                imgs.imgBG_o = el.style.backgroundImage;
            } else if (el.parentNode) {
                p = el.parentNode;

                if (
                    p.offsetParent === el.offsetParent &&
                    p.style &&
                    p.style.backgroundImage[0] === "u"
                ) {
                    if (
                        Math.abs(p.offsetLeft - el.offsetLeft) <= 10 &&
                        Math.abs(p.offsetTop - el.offsetTop) <= 10 &&
                        Math.abs(p.clientWidth - el.clientWidth) <= 30 &&
                        Math.abs(p.clientHeight - el.clientHeight) <= 30
                    ) {
                        imgs.imgBG_o = p.style.backgroundImage;
                    }
                }
            }

            if (!imgs.imgBG_o) {
                return imgs.imgSRC ? imgs : null;
            }

            // ("...\"") - Gecko, Blink
            // ("...&quot;") - Presto
            // (...) or ('...)') - WebKit
            imgs.imgBG_o = imgs.imgBG_o.match(
                /\burl\(([^'"\)][^\)]*|"[^"\\]+(?:\\.[^"\\]*)*|'[^'\\]+(?:\\.[^'\\]*)*)(?=['"]?\))/g
            );

            if (!imgs.imgBG_o || imgs.imgBG_o.length !== 1) {
                return imgs.imgSRC ? imgs : null;
            }

            el = imgs.imgBG_o[0];
            imgs.imgBG_o = PVI.normalizeURL(
                el.slice(/'|"/.test(el[4]) ? 5 : 4)
            );
            imgs.imgBG = imgs.imgBG_o.replace(PVI.rgxHTTPs, "");
            return imgs;
        },
        _replace: function (rule, addr, http, param, to, trg) {
            var ret, i;

            // Make the target node available for the rule
            if (typeof to === "function") {
                PVI.node = trg;
            }

            var r = to ? addr.replace(rule[param], to) : addr;

            if (typeof to === "function") {
                // with empty string the rule explicitly says that there is no match
                if (r === "") {
                    return 2;
                }
                // the rule explicitly says that it will resolve something
                else if (r === "null") {
                    return null;
                }

                if (r.indexOf("\n", 7) > -1) {
                    var prefixSuffix = addr
                        .replace(rule[param], "\r")
                        .split("\r");
                    r = r.trim().split(/[\n\r]+/g);
                    ret = [];

                    for (i = 0; i < r.length; ++i) {
                        if (i > 0) {
                            r[i] = prefixSuffix[0] + r[i];
                        }

                        if (i !== r.length - 1) {
                            r[i] += prefixSuffix[1];
                        }

                        r[i] = PVI._replace(rule, r[i], http, param, "", trg);

                        if (Array.isArray(r[i])) {
                            ret = ret.concat(r[i]);
                        } else {
                            ret.push(r[i]);
                        }
                    }

                    return ret.length > 1 ? ret : ret[0];
                }
            }

            if (
                rule.dc &&
                ((param === "link" && rule.dc !== 2) ||
                    (param === "img" && rule.dc > 1))
            ) {
                r = decodeURIComponent(decodeURIComponent(r));
            }

            if (to[0] === "#" && r[0] !== "#") {
                r = "#" + r.replace("#", "");
            }

            r = PVI.httpPrepend(r, http);
            ret = r.indexOf("#", 1);

            if (ret > 1 && (ret = [ret, r.indexOf("#", ret + 1)])[1] > 1) {
                ret = r.slice(ret[0], ret[1] + 1);
                r = r.split(ret).join("#");
                ret = ret.slice(1, -1).split(/ |%20/);
            } else {
                ret = false;
            }

            /*if (r && /^#?\/\//.test(r)) {
			r = r.replace(/^(#)?/, '$1http' + (win.location.protocol === 'https:' ? 's:' : ':'))
		}*/

            if (ret) {
                if (r[0] === "#") {
                    r = r.slice(1);
                    addr = "#";
                } else {
                    addr = "";
                }

                for (i = 0; i < ret.length; ++i) {
                    ret[i] = addr + r.replace("#", ret[i]);
                }

                r = ret.length > 1 ? ret : ret[0];
            }

            return r;
        },
        replace: function (rule, addr, http, param, trg) {
            var ret, i, j;

            if (PVI.toFunction(rule, "to") === false) {
                return 1;
            }

            if (trg.IMGS_TRG) {
                trg = trg.IMGS_TRG;
            }

            http = http.slice(0, http.length - addr.length);

            if (Array.isArray(rule.to)) {
                ret = [];

                for (i = 0; i < rule.to.length; ++i) {
                    j = PVI._replace(rule, addr, http, param, rule.to[i], trg);

                    if (Array.isArray(j)) {
                        ret = ret.concat(j);
                    } else {
                        ret.push(j);
                    }
                }
            } else if (rule.to) {
                ret = PVI._replace(rule, addr, http, param, rule.to, trg);
            } else {
                ret = PVI.httpPrepend(addr, http);
            }

            return ret;
        },
        toFunction: function (rule, param, inline) {
            if (
                typeof rule[param] !== "function" &&
                (inline ? /^:\s*\S/ : /^:\n\s*\S/).test(rule[param])
            ) {
                try {
                    rule[param] = createDynamicFunction(
                        "var $ = arguments; " +
                            (inline ? "return " : "") +
                            rule[param].slice(1)
                    ).bind(PVI);
                } catch (ex) {
                    console.error(app.name + ": " + param + " - " + ex.message);
                    return false;
                }
            }
        },
        httpPrepend: function (url, preDomain) {
            if (preDomain) {
                // $1 should be escaped, but since it's rare...
                url = url.replace(
                    /^(?!#?(?:https?:|\/\/|data:)|$)(#?)/,
                    "$1" + preDomain
                );
            }

            // URLs that start with // won't work on protocols other than http or https
            // for example on file:// the image won't be loaded, so default to http
            // also always add the protocol to be able to properly compare URLs later
            if (url[1] === "/") {
                if (url[0] === "/") {
                    url = PVI.pageProtocol + url;
                } else if (url[0] === "#" && url[2] === "/") {
                    url = "#" + PVI.pageProtocol + url.slice(1);
                }
            }

            return url;
        },
        normalizeURL: function (url) {
            // Add protocol if missing
            if (url[1] === "/" && url[0] === "/") {
                url = PVI.pageProtocol + url;
            }

            // Fix domain case, make the url absolute
            PVI.HLP.href = url;
            return PVI.HLP.href;
        },
        getSmartFallbacks: function (trg, primary) {
            if (
                !cfg.hz.smartFallback ||
                !trg ||
                trg.nodeType !== 1 ||
                typeof primary !== "string"
            ) {
                return [];
            }

            var candidates = [],
                seen = {},
                limit = Math.max(
                    1,
                    Math.min(6, Number(cfg.hz.smartFallbackLimit) || 4)
                ),
                add = function (value) {
                    var url;

                    if (!value || candidates.length >= limit) {
                        return;
                    }

                    value = String(value).trim().split(/\s+/)[0];
                    if (!value || /^data:|^javascript:/i.test(value)) {
                        return;
                    }

                    try {
                        if (!PVI.HLP) {
                            PVI.HLP = doc.createElement("a");
                        }
                        url = PVI.normalizeURL(value);
                    } catch (ex) {
                        return;
                    }

                    if (!/^https?:/i.test(url) || url === primary || seen[url]) {
                        return;
                    }

                    seen[url] = true;
                    candidates.push(url);
                },
                attrs = [
                    "data-src",
                    "data-original",
                    "data-lazy-src",
                    "data-url",
                    "data-full",
                    "data-full-size",
                    "data-hi-res",
                    "data-highres",
                    "data-srcset",
                ],
                i,
                value,
                sourceNodes,
                parts,
                variant;

            for (i = 0; i < attrs.length; ++i) {
                add(trg.getAttribute(attrs[i]));
            }

            value = trg.getAttribute("srcset");
            if (value) {
                parts = value.split(/\s*,\s*/);
                for (i = parts.length - 1; i >= 0 && candidates.length < limit; --i) {
                    add(parts[i]);
                }
            }

            sourceNodes = [];
            if (trg.parentNode && trg.parentNode.localName === "picture") {
                sourceNodes = trg.parentNode.querySelectorAll("source[srcset]");
            }
            for (i = 0; i < sourceNodes.length && candidates.length < limit; ++i) {
                parts = sourceNodes[i].getAttribute("srcset").split(/\s*,\s*/);
                for (var j = parts.length - 1; j >= 0 && candidates.length < limit; --j) {
                    add(parts[j]);
                }
            }

            if (trg.parentNode && trg.parentNode.localName === "a") {
                value = trg.parentNode.getAttribute("href");
                if (value && /\.(?:avif|bmp|gif|jpe?g|png|svg|webp|mp4|webm|mov|mp3|ogg|wav)(?:[?#]|$)/i.test(value)) {
                    add(value);
                }
            }

            // Try only conservative thumbnail naming variants. These are
            // candidates, not immediate requests, and remain bounded above.
            variant = primary
                .replace(/([_-])(?:thumb|thumbnail|small|medium|preview)(?=[._/-])/i, "$1original")
                .replace(/\/(?:thumbs?|small|medium|preview)\//i, "/original/");
            add(variant);

            return candidates;
        },
        resolve: function (URL, rule, trg, nowait) {
            if (!trg || trg.IMGS_c) {
                return false;
            }

            if (
                trg.IMGS_c_resolved &&
                typeof trg.IMGS_c_resolved.URL !== "string"
            ) {
                return false;
            }

            URL = URL.replace(rgxHash, "");

            if (PVI.stack[URL]) {
                trg.IMGS_album = URL;
                URL = PVI.stack[URL];
                return URL[URL[0]][0];
            }

            var params, i;

            // when rule is actually params from IMGS_c_resolved
            if (rule.rule) {
                params = rule;
                rule = params.rule;
            } else {
                params = {};
                i = 0;

                // transfer the matched groups to the root object which will be passed to "res"
                // so the groups will be accessible inside it like this: $[0], $[1] ...
                while (i < rule.$.length) {
                    params[i] = rule.$[i++];
                }

                params.length = rule.$.length;
                delete rule.$;
                params.rule = rule;
            }

            // Diagnostic v2.2 records resolver path, not the URL or rule body.
            if (PVI.diagV2.active) {
                PVI.diagV2.resolveBegin(trg, !!rule.skip_resolve);
                PVI.diagV2.ruleIdentity(trg, rule.id);
            }

            // if the function body is not sent to the content script yet, then request it
            if (cfg.sieve[rule.id].res === 1) {
                rule.req_res = true;
            }
            // when the "url" function returns "", then there is no need to resolve the page
            else if (rule.skip_resolve) {
                // if the function is already compiled
                if (typeof cfg.sieve[rule.id].res === "function") {
                    params.url = [URL];

                    var localResult = PVI.onMessage({
                        cmd: "resolved",
                        id: -1,
                        m: false,
                        return_url: true,
                        params: params,
                    });
                    if (localResult && typeof localResult.then === "function") {
                        var localRule = cfg.sieve[rule.id];
                        if (PVI.diagV2.active) PVI.diagV2.asyncBegin(trg, "localRulePromise");
                        localResult.then(function (media) {
                            if (PVI.diagV2.active) PVI.diagV2.asyncEnd(trg);
                            if (!cfg || !cfg.sieve || cfg.sieve[rule.id] !== localRule || trg.isConnected === false) return;
                            PVI.resolving[-1] = trg;
                            PVI.onMessage({cmd: "resolved", id: -1, m: media || null, params: params, cache: true});
                        });
                        return null;
                    }
                    return localResult;
                }
                // this could only happen when the "res" is not a function
                // in that case skip_resolve is not valid
                else {
                    delete rule.skip_resolve;
                }
            }

            if (
                !cfg.hz.waitHide &&
                ((PVI.fireHide && PVI.state > 2) ||
                    PVI.state === 2 ||
                    (PVI.hideTime && Date.now() - PVI.hideTime < 200))
            ) {
                nowait = true;
            }

            if (!PVI.resolve_delay) {
                clearTimeout(PVI.timers.resolver);
            }

            var descriptor = trg.IMGS_c_resolved = { URL: URL, params: params };
            var hoverDispatch = !PVI.resolve_delay;
            PVI.timers.resolver = setTimeout(function () {
                PVI.timers.resolver = null;

                if (PVI.diagV2.active) PVI.diagV2.resolveSent(trg);
                var resolveId = PVI.resolving.push(trg) - 1;
                Port.send({
                    cmd: "resolve",
                    url: URL,
                    params: params,
                    id: resolveId,
                });
                if (hoverDispatch && trg === PVI.TRG && trg.IMGS_c_resolved === descriptor) {
                    descriptor.hoverResolveId = resolveId;
                    descriptor.hoverResolveSentAt = Date.now();
                }
            }, !PVI.resolve_delay && ((PVI.diagV2.active && PVI.diagV2.fastResolver) ||
                (cfg.tls && cfg.tls.fastResolverEnabled)) ? 50 :
                (PVI.resolve_delay || (nowait ? 50 : Math.max(50, cfg.hz.delay))));

            return null;
        },
        find: function (trg, x, y) {
            var i = 0,
                n = trg,
                ret = false,
                URL,
                rule,
                imgs,
                use_img,
                tmp_el,
                attrModNode,
                trgRect,
                trgW,
                trgH;

            if (
                trg &&
                trg.nodeType === 1 &&
                /^(video|audio|source)$/i.test(trg.localName)
            ) {
                var directMediaUrl =
                    trg.currentSrc || trg.src || trg.getAttribute("src");
                // Blob/MSE URLs are page-local handles. Let the enclosing link's
                // sieve resolve portable media instead of bypassing it.
                if (directMediaUrl && !/^blob:/i.test(directMediaUrl)) {
                    return PVI.normalizeURL(directMediaUrl);
                }
            }

            do {
                // trg could be a simple object too, in which case
                // it should already have a 'href' or 'src' property
                if (n.nodeType !== void 0) {
                    if (n.nodeType !== 1 || n === doc.body) {
                        break;
                    } else if (n.localName !== "a") {
                        continue;
                    }
                }

                if (!n.href) {
                    // When 'href' is set dynamically via mouseover
                    if (n.href === "") {
                        PVI.listen_attr_changes(n);
                    }

                    break;
                }

                if (n instanceof win.HTMLElement) {
                    if (
                        n.childElementCount &&
                        n.querySelector("iframe, object, embed")
                    ) {
                        break;
                    }

                    if (platform.opera) {
                        if (
                            trg.childElementCount &&
                            (((tmp_el = doc.evaluate(
                                './/*[self::img[@src] or self::*[contains(@style, "background-image:")]] | preceding-sibling::img[@src][1] | following-sibling::img[@src][1]',
                                trg,
                                null,
                                8,
                                null
                            ).singleNodeValue) &&
                                (tmp_el.src !== void 0 ||
                                    !/\S/.test(trg.textContent))) ||
                                (n.parentNode.style.backgroundImage[0] ===
                                    "u" &&
                                    (tmp_el = n.parentNode) &&
                                    tmp_el.childElementCount < 3) ||
                                (n.style.backgroundImage[0] === "u" &&
                                    (tmp_el = n))) &&
                            Math.abs(
                                (trgW !== void 0
                                    ? trgW
                                    : (trgW = trg.offsetWidth)) -
                                    tmp_el.offsetWidth
                            ) <=
                                25 &&
                            Math.abs(
                                (trgH !== void 0
                                    ? trgH
                                    : (trgH = trg.offsetHeight)) -
                                    tmp_el.offsetHeight
                            ) <=
                                25
                        ) {
                            // TODO: tmp_el may be used as fake trg, to check if it's downscaled
                            imgs = PVI.getImages(tmp_el);
                        }
                    } else if (typeof x === "number" && typeof y === "number") {
                        tmp_el = doc.elementsFromPoint(x, y);

                        // Optimize: Cache length and limit iterations to reasonable number
                        var maxElements = Math.min(tmp_el.length, 5);
                        for (i = 0; i < maxElements; ++i) {
                            var pointEl = tmp_el[i];

                            if (pointEl === doc.body) {
                                break;
                            }

                            if (!pointEl || pointEl.nodeType !== 1) {
                                continue;
                            }

                            // Fast path: if the hit-tested node is the target itself,
                            // no geometry comparisons are needed.
                            if (pointEl === trg) {
                                imgs = PVI.getImages(pointEl, true);
                                break;
                            }

                            var bgImage = pointEl.style.backgroundImage;

                            if (
                                !pointEl.currentSrc &&
                                bgImage.lastIndexOf("url(", 0) !== 0
                            ) {
                                continue;
                            }

                            var elRect = pointEl.getBoundingClientRect();

                            if (
                                x >= elRect.left &&
                                x < elRect.right &&
                                y >= elRect.top &&
                                y < elRect.bottom
                            ) {
                                if (!trgRect) {
                                    trgRect = trg.getBoundingClientRect();
                                }

                                if (
                                    trgRect.left - 10 <= elRect.left &&
                                    trgRect.right + 10 >= elRect.right &&
                                    trgRect.top - 10 <= elRect.top &&
                                    trgRect.bottom + 10 >= elRect.bottom
                                ) {
                                    imgs = PVI.getImages(pointEl, true);
                                }
                            }

                            break;
                        }
                    }

                    if (tmp_el) {
                        tmp_el = null;
                    }

                    attrModNode = n;
                } else {
                    if (n.getAttributeNS) {
                        tmp_el = n.getAttributeNS(
                            "http://www.w3.org/1999/xlink",
                            "href"
                        );

                        if (!tmp_el) {
                            continue;
                        }

                        n = { href: tmp_el };
                    }

                    n.href = PVI.normalizeURL(n.href);
                }

                URL = n.href.replace(PVI.rgxHTTPs, "");

                if (imgs && (URL === imgs.imgSRC || URL === imgs.imgBG)) {
                    break;
                }

                var ruleCandidates = PVI.getRuleCandidates(URL);
                for (
                    var candidateIndex = 0;
                    candidateIndex < ruleCandidates.length;
                    candidateIndex++
                ) {
                    var candidate = ruleCandidates[candidateIndex];
                    i = candidate.index;
                    rule = cfg.sieve[i];
                    if (!candidate.linkMatched) {
                        if (!rule.img) {
                            continue;
                        }

                        tmp_el = candidate.imgMatched;

                        if (tmp_el) {
                            use_img = true;
                        } else {
                            continue;
                        }
                    }

                    if (rule.useimg && rule.img) {
                        if (!imgs) {
                            imgs = PVI.getImages(trg);
                        }

                        if (imgs) {
                            if (imgs.imgSRC && rule.img.test(imgs.imgSRC)) {
                                use_img = [i, false];
                                break;
                            }

                            if (imgs.imgBG) {
                                use_img = rule.img.test(imgs.imgBG);

                                if (use_img) {
                                    use_img = [i, use_img];
                                    break;
                                }
                            }
                        }
                    }

                    if (rule.res && (!tmp_el || (!rule.to && rule.url))) {
                        if (
                            !rule.url &&
                            win.location.href.replace(rgxHash, "") ===
                            n.href.replace(rgxHash, "")
                        ) {
                            break;
                        }

                        if (PVI.toFunction(rule, "url", true) === false) {
                            return 1;
                        }

                        if (typeof rule.url === "function") {
                            PVI.node = trg;
                        }

                        ret = rule.url
                            ? URL.replace(
                                  rule[tmp_el ? "img" : "link"],
                                  rule.url
                              )
                            : URL;

                        ret = PVI.resolve(
                            PVI.httpPrepend(
                                ret || URL,
                                n.href.slice(0, n.href.length - URL.length)
                            ),
                            {
                                id: i,
                                $: [n.href].concat(
                                    (
                                        URL.match(
                                            rule[tmp_el ? "img" : "link"]
                                        ) || []
                                    ).slice(1)
                                ),
                                loop_param: tmp_el ? "img" : "link",
                                skip_resolve: ret === "",
                            },
                            trg.IMGS_TRG || trg
                        );
                    } else {
                        ret = PVI.replace(
                            rule,
                            URL,
                            n.href,
                            tmp_el ? "img" : "link",
                            trg
                        );
                    }

                    // if PVI.toFunction failed to compile the function
                    if (ret === 1) {
                        return 1;
                    }
                    // empty string returned,
                    // which explicitly says to not show the pop-up,
                    // but if the target is an img, that could be still zoomable
                    else if (ret === 2) {
                        ret = false;
                    }

                    // The target is not strictly the image.
                    // hasAttribute should be used, since some scripts overwrite the src property,
                    // in some cases it could equal to the link's href property.
                    if (
                        typeof ret === "string" &&
                        n !== trg &&
                        trg.hasAttribute("src") &&
                        trg.src.replace(/^https?:\/\//, "") ===
                            ret.replace(/^#?(https?:)?\/\//, "")
                    ) {
                        ret = false;
                    }

                    break;
                }

                break;
            } while (++i < 5 && (n = PVI.getLogicalParent(n)));

            if (!ret && ret !== null) {
                imgs = PVI.getImages(trg) || imgs;

                if (imgs && (imgs.imgSRC || imgs.imgBG)) {
                    if (typeof use_img === "object") {
                        i = use_img[0];
                        use_img[0] = true;
                    } else {
                        i = 0;
                        use_img = [];
                    }

                    for (; (rule = cfg.sieve[i]); ++i) {
                        if (
                            use_img[0] ||
                            (rule.img &&
                                ((imgs.imgSRC && rule.img.test(imgs.imgSRC)) ||
                                    (imgs.imgBG &&
                                        (use_img[1] = rule.img.test(
                                            imgs.imgBG
                                        )))))
                        ) {
                            if (!use_img[1] && imgs.imgSRC) {
                                use_img = 1;
                                URL = imgs.imgSRC;
                                imgs = imgs.imgSRC_o;
                            } else {
                                use_img = 2;
                                URL = imgs.imgBG;
                                imgs = imgs.imgBG_o;
                            }

                            if (!rule.to && rule.res && rule.url) {
                                if (
                                    PVI.toFunction(rule, "url", true) === false
                                ) {
                                    return 1;
                                }

                                if (typeof rule.url === "function") {
                                    PVI.node = trg;
                                }

                                ret = URL.replace(rule.img, rule.url);
                                ret = PVI.resolve(
                                    PVI.httpPrepend(
                                        ret,
                                        imgs.slice(0, imgs.length - URL.length)
                                    ),
                                    {
                                        id: i,
                                        $: [imgs].concat(
                                            (URL.match(rule.img) || []).slice(1)
                                        ),
                                        loop_param: "img",
                                        skip_resolve: ret === "",
                                    },
                                    trg.IMGS_TRG || trg
                                );
                            } else {
                                ret = PVI.replace(rule, URL, imgs, "img", trg);
                            }

                            if (ret === 1) {
                                return 1;
                            } else if (ret === 2) {
                                return false;
                            }

                            if (trg.nodeType === 1) {
                                attrModNode = trg;

                                if (cfg.hz.history) {
                                    trg.IMGS_nohistory = true;
                                }
                            }

                            break;
                        }
                    }
                }
            }

            if (
                rule &&
                rule.loop &&
                typeof ret === "string" &&
                rule.loop & (use_img ? 2 : 1)
            ) {
                // protection from infinite loop
                if (
                    (trg.nodeType !== 1 && ret === trg.href) ||
                    trg.IMGS_loop_count > 5
                ) {
                    return false;
                }

                rule = ret;
                ret = PVI.find({
                    href: ret,
                    IMGS_TRG: trg.IMGS_TRG || trg,
                    IMGS_loop_count: 1 + (trg.IMGS_loop_count || 0),
                });

                if (ret) {
                    ret = Array.isArray(ret) ? ret.concat(rule) : [ret, rule];
                } else if (ret !== null) {
                    ret = rule;
                }
            }

            // If it was matched by "img" on the link,
            // then fallback to the original link, since the generated URLs may fail.
            if (tmp_el === true) {
                trg.IMGS_fallback_zoom = n.href;
            }

            if (ret && (typeof ret === "string" || Array.isArray(ret))) {
                URL = /^https?:\/\//;
                URL = [
                    n && n.href && n.href.replace(URL, ""),
                    trg.nodeType === 1 &&
                        trg.src &&
                        trg.hasAttribute("src") &&
                        (trg.currentSrc || trg.src).replace(URL, ""),
                ];

                if (typeof ret === "string") {
                    ret = [ret];
                }

                // Optimize: Cache array length and avoid array modification during iteration
                var retLength = ret.length;
                for (i = 0; i < retLength; ++i) {
                    var url = ret[i].replace(/^#?(https?:)?\/\//, "");

                    if (URL[1] === url) {
                        if (ret[i][0] === "#") {
                            use_img = ret = false;
                            break;
                        }
                    } else if (URL[0] === url) {
                        continue;
                    }

                    // keep the first one
                    if (tmp_el === true) {
                        tmp_el = 1;
                        // remove the rest if there are
                    } else if (tmp_el === 1) {
                        ret.splice(i--, 1);
                    }
                }

                if (!ret.length) {
                    if (trg.IMGS_fallback_zoom) {
                        ret = trg.IMGS_fallback_zoom;
                        delete trg.IMGS_fallback_zoom;
                    } else {
                        ret = false;
                    }
                } else if (ret.length === 1) {
                    ret = ret[0][0] === "#" ? ret[0].slice(1) : ret[0];
                }
            }

            if (trg.nodeType !== 1) {
                return ret;
            }

            imgFallbackCheck: if (
                trg.localName === "img" &&
                trg.hasAttribute("src")
            ) {
                if (ret) {
                    if (
                        ret === (trg.currentSrc || trg.src) &&
                        (!n || !n.href || n !== trg)
                    ) {
                        use_img = ret = false;
                        // If the address was matched by the 'img' parameter,
                        // then consider it as thumbnail
                        // so it can be checked if it's enlargeable
                    } else if (typeof use_img === "number") {
                        use_img = 3;
                    }
                }

                if (rgxIsSVG.test(trg.currentSrc || trg.src)) {
                    break imgFallbackCheck;
                }

                if (trg.parentNode.localName === "picture") {
                    tmp_el = trg.parentNode.querySelectorAll("[srcset]");
                } else if (trg.hasAttribute("srcset")) {
                    tmp_el = [trg];
                } else {
                    tmp_el = [];
                }

                rule = {
                    naturalWidth: trg.naturalWidth,
                    naturalHeight: trg.naturalHeight,
                    src: null,
                };

                // Optimize: Cache length to avoid repeated property access
                var tmpElLength = tmp_el.length;
                for (i = 0; i < tmpElLength; ++i) {
                    URL = tmp_el[i]
                        .getAttribute("srcset")
                        .trim()
                        .split(/\s*,\s*/);
                    var j = URL.length;

                    // Optimize: Use for loop with decrement for better performance
                    for (j = URL.length - 1; j >= 0; j--) {
                        var srcItem = URL[j].split(/\s+/);

                        if (srcItem.length !== 2) {
                            continue;
                        }

                        var descriptor = srcItem[1].slice(-1);

                        if (descriptor === "x") {
                            srcItem[1] =
                                trg.naturalWidth * srcItem[1].slice(0, -1);
                        } else if (descriptor === "w") {
                            srcItem[1] = parseInt(srcItem[1], 10);
                        } else {
                            continue;
                        }

                        if (srcItem[1] > rule.naturalWidth) {
                            rule.naturalWidth = srcItem[1];
                            PVI.HLP.href = srcItem[0];
                            rule.src = PVI.HLP.href;
                        }
                    }
                }

                if (rule.src) {
                    rule.naturalHeight *= rule.naturalWidth / trg.naturalWidth;
                }

                if (rule.src && PVI.isEnlargeable(trg, rule)) {
                    rule = rule.src;
                } else if (PVI.isEnlargeable(trg)) {
                    rule = trg.currentSrc || trg.src;
                } else {
                    rule = null;
                }

                // Check if parents have overflow !== visible
                var oParent = trg;
                i = 0;

                do {
                    if (oParent === doc.body || oParent.nodeType !== 1) {
                        break;
                    }

                    tmp_el = win.getComputedStyle(oParent);

                    if (tmp_el.position === "fixed") {
                        break;
                    }

                    if (i === 0) {
                        continue;
                    }

                    if (
                        tmp_el.overflowY === "visible" &&
                        tmp_el.overflowX === "visible"
                    ) {
                        continue;
                    }

                    switch (tmp_el.display) {
                        case "block":
                        case "inline-block":
                        case "flex":
                        case "inline-flex":
                        case "list-item":
                        case "table-caption":
                            break;
                        default:
                            continue;
                    }

                    if (rule) {
                        if (typeof rule !== "string") {
                            rule = null;
                        }

                        trg.IMGS_overflowParent = oParent;
                        break;
                    }

                    if (
                        oParent.offsetWidth <= 32 ||
                        oParent.offsetHeight <= 32
                    ) {
                        continue;
                    }

                    if (!PVI.isEnlargeable(oParent, trg, true)) {
                        continue;
                    }

                    rule = trg.currentSrc || trg.src;
                    trg.IMGS_fallback_zoom = trg.IMGS_fallback_zoom
                        ? [trg.IMGS_fallback_zoom, rule]
                        : rule;
                    break;
                    // Further parents may have overflow,
                    // but hopefully it's rare
                } while (++i < 5 && (oParent = oParent.parentNode));

                if (!rule) {
                    break imgFallbackCheck;
                }

                attrModNode = trg;

                // null || Array.isArray(ret) || Object
                if (typeof ret === "object") {
                    // Can't add to the array,
                    // because if there are low-hi res images
                    // then it would be considered as low-res,
                    // and if the last low-res image is not available,
                    // then it will jump to the thumbnail,
                    // however hi-res is maybe available
                    if (trg.IMGS_fallback_zoom !== rule) {
                        trg.IMGS_fallback_zoom = trg.IMGS_fallback_zoom
                            ? [trg.IMGS_fallback_zoom, rule]
                            : rule;
                    }
                } else if (ret) {
                    if (ret !== rule) {
                        ret = [ret, rule];
                    }
                } else {
                    ret = rule;

                    if (cfg.hz.history) {
                        trg.IMGS_nohistory = true;
                    }
                }
            }

            if (!ret && ret !== null) {
                if (attrModNode) {
                    PVI.listen_attr_changes(attrModNode);
                }

                return ret;
            }

            if (use_img && imgs) {
                if (use_img === 2) {
                    trg.IMGS_thumb_ok = true;
                }

                trg.IMGS_thumb = imgs;
            } else if (use_img === 3) {
                trg.IMGS_thumb = true;
            }

            tmp_el = n && n.href ? (n.textContent || "").trim() : null;

            if (tmp_el === n.href) {
                tmp_el = null;
            }

            i = 0;
            n = trg;

            do {
                if (
                    n.IMGS_caption ||
                    (n.title &&
                        (!trg.hasAttribute("src") || trg.src !== n.title))
                ) {
                    trg.IMGS_caption = n.IMGS_caption || n.title;
                }

                // For other browsers it's enough to set an empty title on the target
                if (i === 0 && !cfg.hz.capNoSBar) {
                    trg.title = "";
                }

                if (trg.IMGS_caption) {
                    break;
                }
            } while (++i <= 5 && (n = n.parentNode) && n.nodeType === 1);

            if (!trg.IMGS_caption) {
                if (trg.alt && trg.alt !== trg.src && trg.alt !== imgs) {
                    trg.IMGS_caption = trg.alt;
                } else if (tmp_el && cfg.hz.capLinkText) {
                    trg.IMGS_caption = tmp_el;
                }
            }

            if (trg.IMGS_caption) {
                if (
                    (!cfg.hz.capLinkText && trg.IMGS_caption === tmp_el) ||
                    trg.IMGS_caption === trg.href
                ) {
                    delete trg.IMGS_caption;
                } else {
                    PVI.prepareCaption(trg, trg.IMGS_caption);
                }
            }

            if (attrModNode) {
                PVI.listen_attr_changes(attrModNode);
            }

            return ret;
        },
        delayed_loader: function () {
            if (PVI.TRG && PVI.state < 4) {
                PVI.show(PVI.LDR_msg, true);
            }
        },
        show: function (msg, delayed) {
            if (PVI.iFrame) {
                win.parent.postMessage(
                    {
                        vdfDpshPtdhhd: "from_frame",
                        msg: msg,
                    },
                    "*"
                );
                return;
            }

            if (!delayed && typeof msg === "string") {
                PVI.DIV.style.display = "none";
                if (PVI.CTL && !PVI.galleryInteractive()) PVI.CTL.style.setProperty("display","none","important");
                PVI.HD_cursor(true);
                PVI.BOX = PVI.LDR;
                var loaderStateColor =
                    PVI.palette[msg] || PVI.palette.load;
                if (PVI.LDR.setLoaderStateColor) {
                    PVI.LDR.setLoaderStateColor(loaderStateColor);
                    PVI.LDR.style.backgroundColor = "transparent";
                } else {
                    PVI.LDR.style.backgroundColor =
                        cfg.hz.LDRbgOpacity < 100
                            ? colorWithAlpha(
                                  loaderStateColor,
                                  cfg.hz.LDRbgOpacity / 100,
                                  PVI.palette.load
                              )
                            : loaderStateColor;
                }

                if (cfg.hz.LDRdelay > 20) {
                    clearTimeout(PVI.timers.delayed_loader);

                    // Errors (msg starting with capital R) shouldn't be delayed,
                    // only loader that actually indicates loading
                    if (msg[0] !== "R" && PVI.state !== 3 && !PVI.fullZm) {
                        PVI.state = 3;
                        PVI.LDR_msg = msg;
                        PVI.timers.delayed_loader = setTimeout(
                            PVI.delayed_loader,
                            cfg.hz.LDRdelay
                        );
                        return;
                    }
                }
            }

            var box;

            if (msg) {
                if (PVI.state === 2 && cfg.hz.waitHide) {
                    return;
                }

                viewportDimensions();

                // Fixes sizing and positioning when HTML has different CSS zoom
                /*if ( !platform.firefox && !platform.opera ) {
				box = win.getComputedStyle(doc.documentElement).zoom;

				if ( box !== '1' ) {
					PVI.DIV.style.zoom = 1 / box;
				} else if ( PVI.DIV.style.zoom ) {
					PVI.DIV.style.zoom = '';
				}
			}*/

                // LDR_msg is present with delayedLoader,
                // which is not exactly state 3
                if (PVI.state < 3 || PVI.LDR_msg) {
                    PVI.LDR_msg = null;
                    win.addEventListener(platform["wheel"], PVI.wheeler, {
                        capture: true,
                        passive: false,
                    });
                }

                if (msg === true) {
                    PVI.BOX = PVI.DIV;
                    PVI.LDR.style.display = "none";

                    if (cfg.hz.LDRanimate) {
                        PVI.LDR.style.opacity = "0";
                    }

                    PVI.CNT.style.display = "block";
                    (PVI.CNT === PVI.IMG ? PVI.VID : PVI.IMG).style.display =
                        "none";

                    if (typeof PVI.DIV.cursor_hide === "function") {
                        PVI.DIV.cursor_hide();
                    }

                    PVI.updatePopupControls();
                } else if (PVI.state < 4) {
                    if (PVI.anim.left || PVI.anim.top) {
                        PVI.DIV.style.left = PVI.x + "px";
                        PVI.DIV.style.top = PVI.y + "px";
                    }

                    if (PVI.anim.width || PVI.anim.height) {
                        PVI.DIV.style.width = PVI.DIV.style.height = "0";
                    }
                }

                box = PVI.BOX.style;

                if (
                    (PVI.state < 3 || PVI.BOX === PVI.LDR) &&
                    box.display === "none" &&
                    (((PVI.anim.left || PVI.anim.top) && PVI.BOX === PVI.DIV) ||
                        (cfg.hz.LDRanimate && PVI.BOX === PVI.LDR))
                ) {
                    PVI.show(null);
                }

                box.display = "block";

                if (
                    (box.opacity === "0" ||
                        (PVI.BOX === PVI.DIV && PVI.anim.effectEnabled)) &&
                    ((PVI.BOX === PVI.DIV && PVI.anim.opacity) ||
                        (PVI.BOX === PVI.DIV && PVI.anim.transform) ||
                        (PVI.BOX === PVI.LDR && cfg.hz.LDRanimate))
                ) {
                    if (PVI.state === 2) {
                        PVI.anim.opacityTransition();
                    } else {
                        setTimeout(PVI.anim.opacityTransition, 0);
                    }
                }

                PVI.state = PVI.BOX === PVI.LDR ? 3 : 4;
                if (PVI.state===4) {
                    PVI.watchLegacyVideo();
                    if (PVI.legacyVideoPlayer()) PVI.syncLegacyVideo();
                    else if (PVI.videoInteractive()) PVI.updatePopupControls();
                }
                /*box = doc.activeElement;

			if (box !== PVI.INP && !box.isContentEditable &&
				!(((box = box.nodeName.toUpperCase()) && (box[2] === 'X' || box === 'INPUT')))
				&& win.getSelection().isCollapsed) {
				if (!PVI.INP.parentNode) {
					doc.body.appendChild(PVI.INP);
				}

				PVI.INP.focus();
			}*/
            }

            var x = PVI.x;
            var y = PVI.y;
            var rSide = winW - x;
            var bSide = winH - y;
            var left, top, rot, w, h, ratio;

            if ((msg === void 0 && PVI.state === 4) || msg === true) {
                msg = false;

                if (PVI.TRG.IMGS_SVG) {
                    h = PVI.stack[PVI.IMG.src];
                    w = h[0];
                    h = h[1];
                }
                // Opera 12.?? gives 0 here, even if there was a value in the caller function
                else if ((w = PVI.CNT.naturalWidth)) {
                    h = PVI.CNT.naturalHeight;
                } else {
                    msg = true;
                }
            }

            if (msg === false && PVI.BOX === PVI.DIV && cfg.hz.popupLayout && cfg.hz.popupLayout !== "minimal" && !PVI.fullZm && !(PVI.DIV.curdeg % 360)) {
                var dock = PVI.galleryDock(winW,winW,winH,!PVI.galleryState() || cfg.hz.popupLayout !== "gallery"), margin = 12,
                    availableW = Math.max(1,winW-PVI.DBOX.wm-PVI.DBOX.wpb-margin),
                    availableH = Math.max(1,dock.top-PVI.DBOX.hm-PVI.DBOX.hpb-margin-20),
                    scale = Math.min(1,availableW/w,availableH/h,
                        cfg.hz.maxw > 0 ? cfg.hz.maxw/w : 1,
                        cfg.hz.maxh > 0 ? cfg.hz.maxh/h : 1);
                w = Math.max(1,Math.round(w*scale)); h = Math.max(1,Math.round(h*scale));
                PVI.DIV.style.width=w+"px"; PVI.DIV.style.height=h+"px";
                PVI.DIV.style.left=Math.max(0,Math.round((winW-w-PVI.DBOX.wpb-PVI.DBOX.wm)/2))+"px";
                PVI.DIV.style.top=Math.max(0,Math.round((dock.top-h-PVI.DBOX.hpb-PVI.DBOX.hm)/2))+"px";
                PVI.updateCaption();
                PVI.setGalleryDock(true);
                PVI.positionCornerActions();
                return;
            }

            if (PVI.fullZm) {
                if (!PVI.BOX) {
                    PVI.BOX = PVI.LDR;
                }

                if (msg === false) {
                    box = PVI.DIV.style;
                    box.visibility = "hidden";
                    PVI.resize(0);
                    PVI.m_move();
                    box.visibility = "visible";
                    PVI.updateCaption();
                } else {
                    PVI.m_move();
                }

                return;
            }

            if (msg === false) {
                rot = PVI.DIV.curdeg % 180 !== 0;

                if (rot) {
                    ratio = w;
                    w = h;
                    h = ratio;
                }

                if (cfg.hz.placement === 3) {
                    box = PVI.TBOX;
                    x = box.left;
                    y = box.top;
                    rSide = winW - box.right;
                    bSide = winH - box.bottom;
                }

                box = PVI.DBOX;
                ratio = w / h;

                var fs = cfg.hz.fullspace || cfg.hz.placement === 2,
                    cap_size =
                        PVI.CAP &&
                        PVI.CAP.overhead &&
                        !(PVI.DIV.curdeg % 360) &&
                        PVI.CAP.state !== 0 &&
                        (PVI.CAP.state === 2 ||
                            (PVI.TRG.IMGS_caption && cfg.hz.capText) ||
                            PVI.TRG.IMGS_album ||
                            cfg.hz.capWH)
                            ? PVI.CAP.overhead
                            : 0,
                    vH = box["wm"] + (rot ? box["hpb"] : box["wpb"]),
                    hH = box["hm"] + (rot ? box["wpb"] : box["hpb"]) + cap_size,
                    vW = Math.min(
                        cfg.hz.maxw != -1 ? cfg.hz.maxw : w,
                        (fs ? winW : x < rSide ? rSide : x) - vH
                    ),
                    hW = Math.min(
                        cfg.hz.maxw != -1 ? cfg.hz.maxw : w,
                        winW - vH
                    );

                vH = Math.min(cfg.hz.maxh != -1 ? cfg.hz.maxh : h, winH - hH);
                hH = Math.min(
                    cfg.hz.maxh != -1 ? cfg.hz.maxh : h,
                    (fs ? winH : y < bSide ? bSide : y) - hH
                );

                if ((fs = vW / ratio) > vH) {
                    vW = vH * ratio;
                } else {
                    vH = fs;
                }

                if ((fs = hH * ratio) > hW) {
                    hH = hW / ratio;
                } else {
                    hW = fs;
                }

                if (hW > vW) {
                    w = Math.round(hW);
                    h = Math.round(hH);
                } else {
                    w = Math.round(vW);
                    h = Math.round(vH);
                }

                vW = w + box["wm"] + (rot ? box["hpb"] : box["wpb"]);
                vH = h + box["hm"] + (rot ? box["wpb"] : box["hpb"]) + cap_size;

                hW = PVI.TRG !== PVI.HLP && cfg.hz.minPopupDistance;

                switch (cfg.hz.placement) {
                    case 1: // cursor at side of the image
                        // is in horizontal area? (prefer vertical)
                        hH = (x < rSide ? rSide : x) < vW;

                        // with full-space prefer vertical if there is more or enough space than in horizontal
                        if (
                            hH &&
                            cfg.hz.fullspace &&
                            (winH - vH <= winW - vW ||
                                vW <= (x < rSide ? rSide : x))
                        ) {
                            hH = false;
                        }

                        left = x - (hH ? vW / 2 : x < rSide ? 0 : vW);
                        top = y - (hH ? (y < bSide ? 0 : vH) : vH / 2);
                        break;
                    case 2: // pop-up at center
                        left = (winW - vW) / 2;
                        top = (winH - vH) / 2;
                        hW = false;
                        break;
                    case 3: // no cover
                        // use the larger available space, except if the cursor lays on the image,
                        // and there is enough space on the other side, then move to that side
                        left =
                            x < rSide || (vW >= PVI.x && winW - PVI.x >= vW)
                                ? PVI.TBOX.right
                                : x - vW;
                        top =
                            y < bSide || (vH >= PVI.y && winH - PVI.y >= vH)
                                ? PVI.TBOX.bottom
                                : y - vH;

                        // determine if it fits into horizontal area, however prefer vertical
                        hH =
                            (x < rSide ? rSide : x) < vW ||
                            // if vertical was chosen, but it fits into horizontal area
                            ((y < bSide ? bSide : y) >= vH &&
                                winW >= vW &&
                                // then prefer horizontal, if the width of target element is larger than half of the screen
                                // or if the image (or to be correct; the space left to the image (right not checked))
                                // is too far from the cursor, which is screen width / ?
                                (PVI.TBOX.width >= winW / 2 ||
                                    Math.abs(PVI.x - left) >= winW / 3.5));

                        if (
                            !cfg.hz.fullspace ||
                            (hH
                                ? vH <= (y < bSide ? bSide : y)
                                : vW <= (x < rSide ? rSide : x))
                        ) {
                            fs = PVI.TBOX.width / PVI.TBOX.height;

                            if (hH) {
                                left =
                                    (PVI.TBOX.left + PVI.TBOX.right - vW) / 2;

                                if (fs > 10) {
                                    left =
                                        x < rSide
                                            ? Math.max(left, PVI.TBOX.left)
                                            : Math.min(
                                                  left,
                                                  PVI.TBOX.right - vW
                                              );
                                }
                            } else {
                                top = (PVI.TBOX.top + PVI.TBOX.bottom - vH) / 2;

                                if (fs < 0.1) {
                                    top =
                                        y < bSide
                                            ? Math.min(top, PVI.TBOX.top)
                                            : Math.min(
                                                  top,
                                                  PVI.TBOX.bottom - vH
                                              );
                                }
                            }
                        }
                        break;
                    case 4: // cursor at pop-up center
                        left = x - vW / 2;
                        top = y - vH / 2;
                        hW = false;
                        break;
                    default: // cursor at corner of the image
                        hH = null;
                        left = x - (x < rSide ? Math.max(0, vW - rSide) : vW);
                        top = y - (y < bSide ? Math.max(0, vH - bSide) : vH);
                }

                if (hW) {
                    if (hH || (x < rSide ? rSide : x) < vW || winH < vH) {
                        hH = y < bSide ? box["mt"] : box["mb"];

                        if (hW > hH) {
                            hW -= hH;
                            top += y < bSide ? hW : -hW;
                        }
                    } else {
                        hH = x < rSide ? box["ml"] : box["mr"];

                        if (hW > hH) {
                            hW -= hH;
                            left += x < rSide ? hW : -hW;
                        }
                    }
                }

                left = left < 0 ? 0 : left > winW - vW ? winW - vW : left;
                top = top < 0 ? 0 : top > winH - vH ? winH - vH : top;

                if (cap_size && !cfg.hz.capPos) {
                    top += cap_size;
                }

                if (rot) {
                    rot = w;
                    w = h;
                    h = rot;

                    rot = (vW - vH) / 2;
                    left += rot;
                    top -= rot;
                }

                PVI.DIV.style.width = w + "px";
                PVI.DIV.style.height = h + "px";
                PVI.updateCaption();
            } else {
                if (cfg.hz.placement === 1) {
                    left = cfg.hz.minPopupDistance;
                    top = PVI.LDR.wh[1] / 2;
                } else {
                    left = 13;
                    top = y < bSide ? -13 : PVI.LDR.wh[1] + 13;
                }

                left = x - (x < rSide ? -left : PVI.LDR.wh[0] + left);
                top = y - top;
            }

            if (left !== void 0) {
                PVI.BOX.style.left = left + "px";
                PVI.BOX.style.top = top + "px";
                if (PVI.BOX === PVI.DIV) PVI.positionCornerActions();
            }
        },
        album: function (idx, manual) {
            var s, i;

            if (!PVI.TRG || !PVI.TRG.IMGS_album) {
                return;
            }

            var album = PVI.stack[PVI.TRG.IMGS_album];

            if (!album || album.length < 2) {
                return;
            }

            if (!PVI.fullZm && PVI.timers.no_anim_in_album) {
                clearInterval(PVI.timers.no_anim_in_album);
                PVI.timers.no_anim_in_album = null;
                PVI.DIV.style[platform["transition"]] = "all 0s";
            }

            switch (typeof idx) {
                case "boolean":
                    idx = idx ? 1 : album.length - 1;
                    break;
                case "number":
                    idx = album[0] + (idx || 0);
                    break;
                default:
                    if (/^[+-]?\d+$/.test(idx)) {
                        i = parseInt(idx, 10);
                        idx =
                            idx[0] === "+" || idx[0] === "-"
                                ? album[0] + i
                                : i || 1;
                    } else {
                        idx = idx.trim();

                        if (!idx) {
                            return;
                        }

                        idx = RegExp(idx, "i");
                        s = album[0];
                        i = s + 1;

                        for (
                            i = i < album.length ? i : 1;
                            i !== s;
                            ++i < album.length ? 0 : (i = 1)
                        ) {
                            // if the caption has a HTML entity, and the search is a number,
                            // then it may match it, without actually seeing any number in the caption
                            if (album[i][1] && idx.test(album[i][1])) {
                                idx = i;
                                break;
                            }
                        }

                        if (typeof idx !== "number") {
                            return;
                        }
                    }
            }

            if (cfg.hz.pileCycle) {
                s = album.length - 1;
                idx = idx % s || s;
                idx = idx < 0 ? s + idx : idx;
            } else {
                idx = Math.max(1, Math.min(idx, album.length - 1));
            }

            s = album[0];

            if (s === idx && manual && PVI.state > 3) {
                return;
            }

            album[0] = idx;

            PVI.resetNode(PVI.TRG, true);

            PVI.CAP.style.display = "none";
            PVI.CAP.firstChild.textContent = idx + " / " + (album.length - 1);
            // Synchronize before media loading; existing caption and navigation
            // behavior remain unchanged in every other popup layout.
            if (!PVI.iFrame && cfg.hz.popupLayout === "gallery") {
                var gallery = PVI.galleryState();
                PVI.updateGalleryControls(gallery);
                PVI.updateGalleryThumbnails(gallery);
            }

            if (cfg.hz.capText) {
                PVI.prepareCaption(PVI.TRG, album[idx][1]);
            }

            PVI.set(album[idx][0]);

            // preload direction
            s =
                (s <= idx && !(s === 1 && idx === album.length - 1)) ||
                (s === album.length - 1 && idx === 1)
                    ? 1
                    : -1;
            i = 0;

            // pre-loading next few images depending on the pre-load setting
            // no pre-load and minimal - next 2 image, the rest - next 4 images ...
            var until = cfg.hz.preload < 3 ? 1 : 3;

            while (i++ <= until) {
                if (!album[idx + i * s] || idx + i * s < 1) {
                    return;
                }

                PVI._preload(album[idx + i * s][0]);
            }
        },
        releaseManagedVideo: function () {
            var active = PVI._managedVideo;
            if (!active) return;
            PVI._managedVideo = null;
            if (PVI.CNT === active.element) PVI.CNT = PVI.IMG;
            active.dispose();
        },
        startManagedVideo: function (src) {
            var api = typeof ImagusManagedVideo !== "undefined" && ImagusManagedVideo;
            if (!api || !api.sourceDescriptor(src)) return false;
            PVI.releaseManagedVideo();
            PVI.VID.removeAttribute("src");
            PVI.VID.load();
            PVI.VID.style.display = PVI.IMG.style.display = "none";
            PVI.show("load");
            var target = PVI.TRG, active;
            function fallback() {
                clearTimeout(PVI.timers.onReady);
                PVI.releaseManagedVideo();
                if(PVI.TRG!==target || !PVI.fireHide) return;
                // Reuse ordinary resolver alternatives, excluding the failed source.
                var alternatives=target.IMGS_c_resolved;
                if(Array.isArray(alternatives)) {
                    while(alternatives.length && alternatives[0]===src) alternatives.shift();
                    if(alternatives.length) {PVI.set(alternatives);return;}
                }
                delete target.IMGS_c_resolved;
                if(target.IMGS_HD_stack) {
                    var next=target.IMGS_HD_stack;
                    delete target.IMGS_HD_stack;delete target.IMGS_HD;
                    PVI.set(next);return;
                }
                if(target.IMGS_fallback_zoom && target.IMGS_fallback_zoom!==src) {
                    var zoom=target.IMGS_fallback_zoom;
                    delete target.IMGS_fallback_zoom;PVI.set(zoom);return;
                }
                PVI.show("R_load");
            }
            try {
                var shell=doc.createElement("div"), frame=doc.createElement("iframe");
                var frameURL=browser.runtime.getURL("managed-player.html");
                var origin=frameURL.slice(0,frameURL.lastIndexOf('/'));
                var ticketKey;
                var token=Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
                var disposed=false;
                ticketKey="imagus_stream_ticket_"+token;
                shell.className="imagus-managed-video";
                shell.src=src;
                shell.IMGS_=true;
                shell.style.cssText="position:relative;width:100%;height:100%;display:none;";
                frame.style.cssText="display:block;border:0;width:100%;height:100%;pointer-events:auto !important;cursor:auto !important;";
                shell.style.setProperty("pointer-events","auto","important");
                frame.IMGS_=true;
                frame.setAttribute("allow","autoplay; fullscreen");
                frame.title="Imagus streaming player";
                function current() {
                    return PVI._managedVideo === active && PVI.TRG === target && PVI.fireHide;
                }
                function fail() {
                    if (!current()) return;
                    fallback();
                }
                function receive(e) {
                    var d=e.data;
                    if(!current() || e.source!==frame.contentWindow || e.origin!==origin ||
                       !d || d.token!==token) return;
                    if(d.imagusStream==="error") {fail();return;}
                    if(d.imagusStream==="ready") {
                        if(!Number.isFinite(d.width)||!Number.isFinite(d.height)||d.width<=0||d.height<=0){fail();return;}
                        shell.naturalWidth=d.width;shell.naturalHeight=d.height;
                        clearTimeout(PVI.timers.onReady);
                        PVI.assign_src();
                    }
                }
                active={element:shell,dispose:function(){
                    if(disposed)return;
                    disposed=true;
                    win.removeEventListener("message",receive);
                    shell.remove();
                    browser.storage.local.remove(ticketKey).catch(function(){});
                }};
                PVI._managedVideo=active;
                PVI.CNT=shell;
                win.addEventListener("message",receive);
                var ticket={};
                ticket[ticketKey]={src:src,volume:cfg.hz.mediaVolume/100,origin:win.location.origin};
                browser.storage.local.set(ticket).then(function(){
                    if(!current()){browser.storage.local.remove(ticketKey).catch(function(){});return;}
                    frame.src=frameURL+"#"+token;
                    shell.appendChild(frame);
                    PVI.DIV.appendChild(shell);
                },fail);
                PVI.timers.onReady = setTimeout(fail, 30000);
                return true;
            } catch (_) {
                fallback();
                return true;
            }
        },
        set: function (src) {
            var i, src_left, src_HD;

            if (!src) {
                return;
            }

            if (PVI.iFrame) {
                i = PVI.TRG;
                win.parent.postMessage(
                    {
                        vdfDpshPtdhhd: "from_frame",
                        src: src,
                        thumb: i.IMGS_thumb
                            ? [i.IMGS_thumb, i.IMGS_thumb_ok]
                            : null,
                        album: i.IMGS_album
                            ? {
                                  id: i.IMGS_album,
                                  list: PVI.stack[i.IMGS_album],
                              }
                            : null,
                        caption: i.IMGS_caption,
                    },
                    "*"
                );

                return;
            }

            clearTimeout(PVI.timers.onReady);
            PVI.create();

            if (Array.isArray(src)) {
                if (!src.length) {
                    PVI.show("R_load");
                    return;
                }

                src_left = [];
                src_HD = [];

                for (i = 0; i < src.length; ++i) {
                    if (!src[i]) {
                        continue;
                    }

                    if (src[i][0] === "#") {
                        src_HD.push(PVI.httpPrepend(src[i].slice(1)));
                    } else {
                        src_left.push(PVI.httpPrepend(src[i]));
                    }
                }

                if (!src_left.length) {
                    src_left = src_HD;
                } else if (src_HD.length) {
                    PVI.TRG.IMGS_HD = cfg.hz.hiRes;
                    i = cfg.hz.hiRes ? src_left : src_HD;
                    PVI.TRG.IMGS_HD_stack = i.length > 1 ? i : i[0];
                    src_left = cfg.hz.hiRes ? src_HD : src_left;
                }

                PVI.TRG.IMGS_c_resolved = src_left;
                src = src_left[0];
            } else if (src[0] === "#") {
                src = src.slice(1);
            }

            if (src[1] === "/") {
                src = PVI.httpPrepend(src);
            }

            // Resolved URLs may contain &amp;
            if (src.indexOf("&amp;") !== -1) {
                src = src.replace(/&amp;/g, "&");
            }

            if (rgxIsSVG.test(src)) {
                PVI.TRG.IMGS_SVG = true;
            } else {
                delete PVI.TRG.IMGS_SVG;
            }

            if (PVI._managedVideo && PVI.CNT.src === src && PVI.state === 4) return;
            PVI.releaseManagedVideo();
            if (PVI.startManagedVideo(src)) return;

            if (src === PVI.CNT.src) {
                PVI.checkContentRediness(src);
                return;
            }

            if (
                /^[^?#]+\.(?:m(?:4[abprv]|p[34g]|ov)|og[agv]|webm|3gp|avi|asf|flv|mkv|mpeg|rm|ts|wmv)(?:$|[?#])/.test(
                    src
                ) ||
                /#(mp[34]|og[gv]|webm|mov|3gp|avi|asf|flv|mkv|mpeg|mpg|rm|ts|wmv)$/.test(
                    src
                )
            ) {
                PVI.CNT = PVI.VID;
                PVI.show("load");
                PVI.VID.naturalWidth = 0;
                PVI.VID.naturalHeight = 0;
                // Ensure video is appended before setting src to avoid warnings
                if (!PVI.VID.parentNode) {
                    PVI.DIV.appendChild(PVI.VID);
                }
                if (PVI.diagV2 && PVI.diagV2.active) PVI.videoDiag.nativeStart();
                PVI.VID.src = src;
                PVI.VID.load();
                return;
            }

            if (PVI.CNT !== PVI.IMG) {
                PVI.CNT = PVI.IMG;
                PVI.VID.removeAttribute("src");
                PVI.VID.load();
            }

            if (cfg.hz.thumbAsBG) {
                if (PVI.interlacer) {
                    PVI.interlacer.style.display = "none";
                }

                PVI.CNT.loaded = PVI.TRG.IMGS_SVG || PVI.stack[src] === 1;
            }

            if (!PVI.TRG.IMGS_SVG && !PVI.stack[src] && cfg.hz.preload === 1) {
                new Image().src = src;
            }

            PVI.CNT.removeAttribute("src");

            if (PVI.TRG.IMGS_SVG && !PVI.stack[src]) {
                var svg = doc.createElement("img");
                svg.style.cssText = [
                    "position: fixed",
                    "visibility: hidden",
                    "max-width: 500px",
                    "",
                ].join(" !important;");
                svg.onerror = null;
                svg.src = src;
                var onSvgReady = function () {
                    clearTimeout(PVI.timers.onReady);

                    if (!svg) {
                        return;
                    }

                    var ratio = svg.width / svg.height;

                    if (svg.parentNode) {
                        doc.body.removeChild(svg);
                    }

                    svg.onload = null;
                    svg.onerror = null;
                    svg = null;

                    if (ratio) {
                        PVI.stack[src] = [
                            win.screen.width,
                            Math.round(win.screen.width / ratio),
                        ];
                        PVI.IMG.src = src;
                        PVI.assign_src();
                    } else {
                        PVI.show("R_load");
                    }
                };

                svg.onload = onSvgReady;
                svg.onerror = onSvgReady;
                PVI.timers.onReady = setTimeout(onSvgReady, 30000);
                doc.body.appendChild(svg);
                PVI.show("load");
                return;
            }

            PVI.CNT.src = src;
            PVI.checkContentRediness(src, true);
        },
        checkContentRediness: function (src, showLoader) {
            if (PVI.CNT.naturalWidth || (PVI.TRG.IMGS_SVG && PVI.stack[src])) {
                PVI.assign_src();
                return;
            }

            if (showLoader) {
                PVI.show("load");
            }

            clearTimeout(PVI.timers.onReady);

            if (PVI.CNT === PVI.IMG) {
                if (PVI._imgReadyHandler) {
                    PVI.IMG.removeEventListener("load", PVI._imgReadyHandler);
                }

                PVI._imgReadyHandler = function () {
                    if (PVI.CNT === PVI.IMG) {
                        PVI.content_onready();
                    }
                };

                PVI.IMG.addEventListener("load", PVI._imgReadyHandler, {
                    once: true,
                });
            }

            // Fallback guard for rare cases where media events are delayed or missed.
            PVI.timers.onReady = setTimeout(PVI.content_onready, 5000);
        },
        content_onready: function () {
            if (!PVI.CNT || !PVI.fireHide) {
                clearTimeout(PVI.timers.onReady);

                // in Firefox sometimes the media started playing
                // even if the showing of the pop-up was canceled
                if (!PVI.fireHide) {
                    PVI.reset();
                }

                return;
            }

            if (PVI.CNT === PVI.VID) {
                // NaN if duration is not avaialble
                if (!PVI.VID.duration) {
                    if (PVI.VID.readyState > PVI.VID.HAVE_NOTHING) {
                        PVI.content_onerror.call(PVI.VID);
                    }
                    return;
                }

                PVI.VID.naturalWidth = PVI.VID.videoWidth || 300;
                PVI.VID.naturalHeight = PVI.VID.videoHeight || 40;
                PVI.VID.audio = !PVI.VID.videoHeight;
                PVI.VID.loop = !PVI.VID.duration || PVI.VID.duration <= 60;

                if (PVI.VID.audio) {
                    PVI.VID._controls = PVI.VID.controls;
                    PVI.VID.controls = true;
                } else {
                    PVI.VID.controls = true; // Interactive hover video exposes native playback controls.
                }

                var autoplay = PVI.VID.autoplay;

                // Starts the video if media.autoplay.enabled is set to false in Firefox
                if (autoplay && PVI.VID.paused) {
                    PVI.VID.play();
                }

                // Helps Opera to make the controls visible on audio,
                // also in some cases the media fails to start, so give it a push
                if (autoplay && platform.opera) {
                    setTimeout(function () {
                        if (PVI.VID.paused) {
                            return;
                        }

                        if (!PVI.VID.audio && PVI.VID.currentTime >= 0.5) {
                            return;
                        }

                        PVI.VID.pause();
                        PVI.VID.play();
                    }, 1500);
                }
            } else if (!PVI.IMG.naturalWidth) {
                return;
            }

            clearTimeout(PVI.timers.onReady);
            PVI.assign_src();
        },
        content_onerror: function () {
            clearTimeout(PVI.timers.onReady);

            if (!PVI.TRG || this !== PVI.CNT) {
                return;
            }

            var src_left;
            var t = PVI.TRG;
            var src_res_arr = t.IMGS_c_resolved;
            var src = this.src;

            if (!src) {
                return;
            }

            this.removeAttribute("src");

            do {
                src_left = Array.isArray(src_res_arr)
                    ? src_res_arr.shift()
                    : null;
            } while (src_left === src);

            if (!src_res_arr || !src_res_arr.length) {
                if (src_left) {
                    t.IMGS_c_resolved = src_left;
                } else {
                    delete t.IMGS_c_resolved;
                }
            }

            if (src_left && !src_left.URL) {
                PVI.set(src_left);
            } else if (t.IMGS_HD_stack) {
                src_left = t.IMGS_HD_stack;
                delete t.IMGS_HD_stack;
                delete t.IMGS_HD;
                PVI.set(src_left);
            } else if (t.IMGS_fallback_zoom) {
                PVI.set(t.IMGS_fallback_zoom);
                delete t.IMGS_fallback_zoom;
            } else {
                if (PVI.CAP) {
                    PVI.CAP.style.display = "none";
                }

                delete t.IMGS_c_resolved;
                PVI.show("R_load");
            }

            console.info(
                app.name +
                    ": [" +
                    (this.audio ? "AUDIO" : this.nodeName) +
                    "] Load error > " +
                    src
            );
        },
        content_onload: function (e) {
            if (cfg.hz.thumbAsBG) {
                this.loaded = true;
            }

            if (PVI.TRG) {
                delete PVI.TRG.IMGS_c_resolved;
            }

            if (PVI.stack[this.src] && !(PVI.TRG || e).IMGS_SVG) {
                PVI.stack[this.src] = 1;
            }

            if (PVI.interlacer) {
                PVI.interlacer.style.display = "none";
            }
        },
        history: function (manual) {
            var url, i, n;

            if (
                !PVI.CNT ||
                !PVI.TRG ||
                (platform.crx && chrome.extension.inIncognitoContext) ||
                platform.maxthon
            ) {
                return;
            }

            if (manual) {
                cfg.hz.history = !cfg.hz.history;
                return;
            }

            manual = manual !== void 0;

            if (!manual && PVI.TRG.IMGS_nohistory) {
                return;
            }

            if (PVI.TRG.IMGS_album) {
                url = PVI.stack[PVI.TRG.IMGS_album];

                if (
                    !manual &&
                    (url.in_history || (url.length > 4 && url[0] === 1))
                ) {
                    return;
                }

                url.in_history = !url.in_history;
            }

            n = PVI.TRG;
            i = 0;

            do {
                if (n.localName !== "a") {
                    continue;
                }

                url = n.href;

                if (url && url.baseVal) {
                    url = url.baseVal;
                }

                break;
            } while (++i < 5 && (n = n.parentNode) && n.nodeType === 1);

            if (!url) {
                return;
            }

            if (!platform.opera && !platform.safari) {
                Port.send({
                    cmd: "history",
                    url: url,
                    manual: manual,
                });
                return;
            }

            n = function () {
                var i = doc.createElement("iframe");
                i.style.cssText = [
                    "position: fixed",
                    "visibility: hidden",
                    "height: 1px",
                    "",
                ].join("!important;");
                i.onload = function () {
                    this.onload = null;

                    if (platform.opera) {
                        this.parentNode.removeChild(this);
                        return;
                    }

                    setTimeout(function () {
                        i.parentNode.removeChild(i);
                    }, 800);
                };
                doc.body.appendChild(i);
                i.src = url;
            };

            if (platform.safari) {
                n();
                return;
            }

            setTimeout(n, Math.min(PVI.anim.maxDelay, 500));
        },
        HD_cursor: function (reset) {
            if (
                !PVI.TRG ||
                (!reset && (cfg.hz.capWH || PVI.TRG.IMGS_HD === void 0))
            ) {
                return;
            }

            if (reset) {
                if (PVI.DIV) {
                    PVI.DIV.style.cursor = "";
                }

                if (PVI.lastTRGStyle.cursor !== null) {
                    PVI.TRG.style.cursor = PVI.lastTRGStyle.cursor;
                    PVI.lastTRGStyle.cursor = null;
                }
            } else {
                if (PVI.lastTRGStyle.cursor === null) {
                    PVI.lastTRGStyle.cursor = PVI.TRG.style.cursor;
                }

                PVI.TRG.style.cursor = "crosshair";
                if (!PVI.videoInteractive()) PVI.DIV.style.cursor = "crosshair";
            }
        },
        isEnlargeable: function (img, oImg, isOverflow) {
            if (PVI.CNT && PVI.CNT !== PVI.IMG) {
                return true;
            }

            if (!oImg) {
                oImg = img;
            }

            var w, h;
            var ow = oImg.naturalWidth;
            var oh = oImg.naturalHeight;

            if ((ow <= 64 && oh <= 64 && !isOverflow) || ow <= 1 || oh <= 1) {
                return false;
            }

            if (isOverflow) {
                w = img.getBoundingClientRect();
                ow = oImg.getBoundingClientRect();

                if (
                    ow.right - 10 > w.right ||
                    ow.bottom - 10 > w.bottom ||
                    ow.left + 10 < w.left ||
                    ow.top + 10 < w.top
                ) {
                    return true;
                }

                return false;
            }

            // Rejected tiny images and overflow checks do not need client sizes.
            w = img.clientWidth;
            h = img.clientHeight;

            if (img === oImg) {
                // Ignore downscaled images which size is half of the original
                // These are usually design elements for high resolution screens
                if (
                    ow < 600 &&
                    oh < 600 &&
                    Math.abs(ow / 2 - (img.width || w)) < 8 &&
                    Math.abs(oh / 2 - (img.height || h)) < 8
                ) {
                    return false;
                }
                // Since the original image might be animated,
                // always zoom GIFs and APNGs,
                // even if the original image isn't larger than the thumbnail
            } else if (/^[^?#]+\.(?:gif|apng)(?:$|[?#])/.test(oImg.src)) {
                return true;
            }

            if ((w >= ow || h >= oh) && Math.abs(ow / oh - w / h) <= 0.2) {
                return false;
            }

            return (
                (w < topWinW * 0.9 &&
                    100 - (w * 100) / ow >= cfg.hz.zoomresized) ||
                (h < topWinH * 0.9 &&
                    100 - (h * 100) / oh >= cfg.hz.zoomresized)
            );
        },
        not_enlargeable: function () {
            PVI.resetNode(PVI.TRG);
            PVI.TRG.IMGS_c = true;
            PVI.reset();

            if (!cfg.hz.markOnHover) {
                return;
            }

            if (cfg.hz.markOnHover === "cr") {
                PVI.lastTRGStyle.cursor = PVI.TRG.style.cursor;
                PVI.TRG.style.cursor = "not-allowed";
                return;
            }

            if (PVI.lastTRGStyle.outline === null) {
                PVI.lastTRGStyle.outline = PVI.TRG.style.outline;
            }

            PVI.lastScrollTRG = PVI.TRG;
            PVI.TRG.style.outline = "1px solid purple";
        },
        keytab: function (e) {
            if (PVI.TRG.IMGS_HD_stack) {
                if (PVI.CAP) {
                    PVI.CAP.style.display = "none";
                }

                PVI.TRG.IMGS_HD = !PVI.TRG.IMGS_HD;
                var key = PVI.TRG.IMGS_c || PVI.TRG.IMGS_c_resolved;
                delete PVI.TRG.IMGS_c;
                PVI.set(PVI.TRG.IMGS_HD_stack);
                PVI.TRG.IMGS_HD_stack = key;
            }

            if (e.shiftKey) {
                cfg.hz.hiRes = !cfg.hz.hiRes;
            }
        },
        assign_src: function () {
            if (!PVI.TRG || PVI.switchToHiResInFZ()) {
                return;
            }

            if (PVI.TRG.IMGS_album) {
                delete PVI.TRG.IMGS_thumb;
                delete PVI.TRG.IMGS_thumb_ok;

                if (PVI.interlacer) {
                    PVI.interlacer.style.display = "none";
                }
            } else if (!PVI.TRG.IMGS_SVG) {
                if (
                    PVI.TRG !== PVI.HLP &&
                    PVI.TRG.IMGS_thumb &&
                    !PVI.isEnlargeable(PVI.TRG, PVI.IMG)
                ) {
                    if (PVI.TRG.IMGS_HD_stack && !PVI.TRG.IMGS_HD) {
                        PVI.show("load");
                        PVI.keytab();
                        return;
                    }

                    if (!PVI.TRG.IMGS_fallback_zoom) {
                        PVI.not_enlargeable();
                        return;
                    }

                    PVI.TRG.IMGS_thumb = false;
                }

                if (
                    PVI.CNT === PVI.IMG &&
                    !PVI.IMG.loaded &&
                    cfg.hz.thumbAsBG &&
                    PVI.TRG.IMGS_thumb !== false &&
                    !PVI.TRG.IMGS_album
                ) {
                    var inner_thumb, w, h;

                    if (typeof PVI.TRG.IMGS_thumb !== "string") {
                        PVI.TRG.IMGS_thumb = null;

                        if (PVI.TRG.hasAttribute("src")) {
                            PVI.TRG.IMGS_thumb = PVI.TRG.src;
                        } else if (PVI.TRG.childElementCount) {
                            inner_thumb = PVI.TRG.querySelector("img[src]");

                            if (inner_thumb) {
                                PVI.TRG.IMGS_thumb = inner_thumb.src;
                            }
                        }
                    }

                    if (PVI.TRG.IMGS_thumb === PVI.IMG.src) {
                        delete PVI.TRG.IMGS_thumb;
                        delete PVI.TRG.IMGS_thumb_ok;
                    } else if (PVI.TRG.IMGS_thumb) {
                        w = true;

                        if (!PVI.TRG.IMGS_thumb_ok) {
                            w = (inner_thumb || PVI.TRG).clientWidth;
                            h = (inner_thumb || PVI.TRG).clientHeight;
                            PVI.TRG.IMGS_thumb_ok =
                                Math.abs(
                                    PVI.IMG.naturalWidth /
                                        PVI.IMG.naturalHeight -
                                        w / h
                                ) <= 0.2;

                            w =
                                w < 1024 &&
                                h < 1024 &&
                                w < PVI.IMG.naturalWidth &&
                                h < PVI.IMG.naturalHeight;
                        }

                        if (w && PVI.TRG.IMGS_thumb_ok) {
                            if (PVI.interlacer) {
                                w = PVI.interlacer.style;
                            } else {
                                PVI.interlacer = doc.createElement("div");
                                h = PVI.interlacer;

                                if (cfg.hz.thumbAsBGOpacity > 0) {
                                    w = parseInt(
                                        cfg.hz.thumbAsBGColor.slice(1),
                                        16
                                    );
                                    h.appendChild(
                                        doc.createElement("div")
                                    ).style.cssText =
                                        "width: 100%; height: 100%; background-color: rgba(" +
                                        (w >> 16) +
                                        "," +
                                        ((w >> 8) & 0xff) +
                                        "," +
                                        (w & 0xff) +
                                        "," +
                                        parseFloat(cfg.hz.thumbAsBGOpacity) +
                                        ")";
                                }

                                w = h.style;
                                w.cssText =
                                    "position: absolute; top: 0; left: 0; width: 100%; height: 100%; background-size: 100% 100%; background-repeat: no-repeat";
                                PVI.DIV.insertBefore(h, PVI.IMG);
                            }

                            w.backgroundImage =
                                "url(" + PVI.TRG.IMGS_thumb + ")";
                            w.display = "block";
                        }

                        delete PVI.TRG.IMGS_thumb;
                        delete PVI.TRG.IMGS_thumb_ok;
                    }
                }
            }

            delete PVI.TRG.IMGS_c_resolved;
            PVI.TRG.IMGS_c = PVI.CNT.src;

            // Opera would always show the SVG that was first loaded
            if (platform.opera && PVI.TRG.IMGS_SVG) {
                PVI.DIV.replaceChild(PVI.IMG, PVI.IMG);
            }

            if (!PVI.TRG.IMGS_SVG) {
                PVI.stack[PVI.IMG.src] = true;
            }

            PVI.show(true);
            PVI.HD_cursor(PVI.TRG.IMGS_HD !== false);

            if (cfg.hz.history) {
                PVI.history();
            }

            if (!PVI.fullZm && PVI.anim.maxDelay && PVI.TRG.IMGS_album) {
                PVI.timers.no_anim_in_album = setTimeout(function () {
                    PVI.DIV.style[platform["transition"]] = PVI.anim.css;
                }, 100);
            }
        },
        hide: function (e) {
            PVI.releaseViewerInteraction();
            PVI.HD_cursor(true);
            PVI.fireHide = false;

            if (PVI.iFrame) {
                win.parent.postMessage(
                    {
                        vdfDpshPtdhhd: "from_frame",
                        hide: true,
                    },
                    "*"
                );
                return;
            } else {
                win.removeEventListener("mousemove", PVI._throttled_m_move, true);
                PVI._throttled_m_move.cancel();
                PVI.cancelMoveFrame();
            }

            if (PVI.state < 3 || PVI.LDR_msg || PVI.state === null) {
                if (PVI.state >= 2) {
                    PVI.reset();
                }

                return;
            }

            var animDIV = PVI.BOX === PVI.DIV && PVI.anim.maxDelay;
            var animLDR = PVI.BOX === PVI.LDR && cfg.hz.LDRanimate;

            if ((!animDIV && !animLDR) || PVI.fullZm) {
                if (!cfg.hz.waitHide) {
                    PVI.hideTime = Date.now();
                }

                PVI.reset();
                return;
            }

            PVI.state = 2;
            if (PVI.CTL && PVI.CTL.parentNode !== PVI.DIV) PVI.CTL.style.setProperty("display","none","important");

            if (PVI.CAP) {
                PVI.HLP.textContent = "";
                PVI.CAP.style.display = "none";
            }

            if ((animDIV && PVI.anim.left) || animLDR) {
                PVI.BOX.style.left =
                    (cfg.hz.follow
                        ? e.clientX || PVI.x
                        : parseInt(PVI.BOX.style.left, 10) +
                          PVI.BOX.offsetWidth / 2) + "px";
            }

            if ((animDIV && PVI.anim.top) || animLDR) {
                PVI.BOX.style.top =
                    (cfg.hz.follow
                        ? e.clientY || PVI.y
                        : parseInt(PVI.BOX.style.top, 10) +
                          PVI.BOX.offsetHeight / 2) + "px";
            }

            if (animDIV) {
                if (PVI.anim.width) {
                    PVI.DIV.style.width = "0";
                }

                if (PVI.anim.height) {
                    PVI.DIV.style.height = "0";
                }
            }

            if ((animDIV && PVI.anim.opacity) || animLDR) {
                PVI.BOX.style.opacity = "0";
            }

            if (animDIV && PVI.anim.effectScale) {
                PVI.DIV.style.transform = PVI.anim.effectScaleFrom;
            }

            PVI.timers.anim_end = setTimeout(PVI.reset, PVI.anim.maxDelay);
        },
        // End a viewer interaction session without touching independent cards.
        releaseViewerInteraction: function () {
            PVI.pinDragEnd();
            PVI._pinDragging = false;
            PVI._pinDrag = null;
            PVI._toolbarPointerDown = false;
            PVI._toolbarActive = false;
            PVI.pinned = false;
            PVI._pinRetainLive = false;
            if (PVI._legacyVideoObserver) {
                var observer=PVI._legacyVideoObserver;
                PVI._legacyVideoObserver=null;
                observer.disconnect();
            }
            if (PVI.CTL_VIDEO_CHROME) PVI.CTL_VIDEO_CHROME.style.setProperty("display","none","important");
            if (PVI.VID && typeof PVI._pinVideoControls === "boolean") PVI.VID.controls=PVI._pinVideoControls;
            PVI._pinVideoControls=null;
            if (PVI.DIV) {
                PVI.DIV.style.removeProperty("pointer-events");
                PVI.DIV.removeAttribute("data-pinned");
                PVI.DIV.style.cursor="";
            }
        },
        reset: function (preventImmediateHover, preserveResolver) {
            PVI.releaseViewerInteraction();
            if (!PVI.DIV) {
                return;
            }


            if (PVI.iFrame) {
                win.parent.postMessage(
                    {
                        vdfDpshPtdhhd: "from_frame",
                        reset: true,
                    },
                    "*"
                );
            }

            if (PVI.state) {
                win.removeEventListener("mousemove", PVI._throttled_m_move, true);
            }
            PVI._throttled_m_move.cancel();

            PVI.node = null;
            clearTimeout(PVI.timers.delayed_loader);
            var pendingResolver = preserveResolver && PVI.timers.resolver;
            PVI.cancelMoveFrame();
            // Clear all timers to prevent memory leaks
            for (var t in PVI.timers) {
                if (PVI.timers[t] && !(preserveResolver && t === "resolver")) {
                    clearTimeout(PVI.timers[t]);
                    clearInterval(PVI.timers[t]);
                }
            }
            PVI.timers = pendingResolver ? {resolver: pendingResolver} : {};
            win.removeEventListener(platform["wheel"], PVI.wheeler, true);

            PVI.DIV.style.display = PVI.LDR.style.display = "none";
            if (PVI.CTL) {
                PVI.CTL.style.setProperty("display", "none", "important");
            }
            PVI.clearGalleryControls();
            PVI.clearGalleryThumbnails();
            PVI.setActionsExpanded(false);
            if (PVI.CTL && PVI.CTL.parentNode !== PVI.DIV) PVI.DIV.appendChild(PVI.CTL);
            PVI.DIV.style.width = PVI.DIV.style.height = "0";

            PVI.releaseManagedVideo();
            PVI.CNT.removeAttribute("src");

            if (PVI.CNT === PVI.VID) {
                // reset the video element
                PVI.VID.load();
            }

            if (PVI.anim.left || PVI.anim.top) {
                PVI.DIV.style.left = PVI.DIV.style.top = "auto";
            }

            if (PVI.anim.opacity) {
                PVI.DIV.style.opacity = "0";
            }

            if (PVI.anim.transform) {
                PVI.DIV.style.transform =
                    PVI.anim.effectScaleFrom || "scale(0.8)";
            }

            if (cfg.hz.LDRanimate) {
                PVI.LDR.style.left = "auto";
                PVI.LDR.style.top = "auto";
                PVI.LDR.style.opacity = "0";
            }

            if (PVI.CAP) {
                PVI.CAP.firstChild.style.display = PVI.CAP.style.display =
                    "none";
            }

            /*if (PVI.INP.parentNode) {
			PVI.INP.parentNode.removeChild(PVI.INP);
		}*/

            if (PVI.IMG.scale) {
                delete PVI.IMG.scale;
                PVI.IMG.style[platform["transform"]] = "";
            }

            if (PVI.VID.scale) {
                delete PVI.VID.scale;
                PVI.VID.style[platform["transform"]] = "";
            }

            PVI.DIV.curdeg = 0;
            PVI.DIV.style[platform["transform"]] =
                PVI.anim.effectScale
                    ? PVI.anim.effectScaleFrom
                    : "";

            PVI.HD_cursor(true);
            PVI.IMG.style.cursor = "";
            PVI.VID.style.cursor = "";

            if (PVI.fullZm) {
                PVI.fullZm = false;
                PVI.hideTime = null;

                if (PVI.anim.maxDelay) {
                    PVI.DIV.style[platform["transition"]] = PVI.anim.css;
                }

                win.removeEventListener("click", PVI.fzClickAct, true);
                win.addEventListener("mouseover", PVI.m_over, true);
                doc.addEventListener(platform.wheel, PVI.scroller, {
                    capture: true,
                    passive: true,
                });
                doc.documentElement.addEventListener("mouseleave", PVI.m_leave);
            }

            // The thumbnail under the cursor won't zoom immidiately after
            // the popup is hidden via Esc for example
            if (preventImmediateHover) {
                PVI.lastScrollTRG = PVI.TRG;
                PVI.scroller();
            }

            PVI.state = 1;
        },
        onVisibilityChange: function (e) {
            if (PVI.fullZm) {
                return;
            }

            if (doc.hidden) {
                if (PVI.fireHide) {
                    PVI.m_over({ relatedTarget: PVI.TRG });
                }
            } else {
                // https://crbug.com/
                // It applies to other browsers too, so use it always
                releaseFreeze(e);
            }
        },
        keyup_freeze: function (e) {
            if (!e || e.key === cfg.hz.actTrigger) {
                PVI.freeze = !cfg.hz.deactivate;
                PVI.keyup_freeze_on = false;
                win.removeEventListener("keyup", PVI.keyup_freeze, true);
            }
        },
        key_action: function (e) {
            var pv, key;

            if (!cfg.keys) {
                return;
            }
            var route=PVI.mediaKeyboardRoute(e);
            if (route==="local") return;
            if (route==="pinVideo") {
                if (!e.repeat) PVI.togglePin();
                pdsp(e);
                return;
            }
            if (route==="closeActions") {
                PVI.setActionsExpanded(false);
                if (PVI.CTL_ACTION_TOGGLE) PVI.CTL_ACTION_TOGGLE.focus();
                pdsp(e);
                return;
            }

            if (
                !PVI.keyup_freeze_on &&
                typeof PVI.freeze !== "number" &&
                !e.repeat &&
                e.key === cfg.hz.actTrigger
            ) {
                // If the cursor is over an element
                if (PVI.fireHide && PVI.state < 3) {
                    // but not zoomed yet, cancel the zoom
                    if (cfg.hz.deactivate) {
                        PVI.m_over({ relatedTarget: PVI.TRG });
                    }
                    // or show the pop-up on key-press
                    else {
                        PVI.load(
                            PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC
                        );
                    }

                    pdsp(e);
                }

                PVI.freeze = !!cfg.hz.deactivate;
                PVI.keyup_freeze_on = true;
                win.addEventListener("keyup", PVI.keyup_freeze, true);

                return;
            }

            if (!e.repeat) {
                // release freeze key
                if (PVI.keyup_freeze_on) {
                    PVI.keyup_freeze();
                }
                // invalidate freeze after scrolling
                else if (
                    PVI.freeze === false &&
                    !PVI.fullZm &&
                    PVI.lastScrollTRG
                ) {
                    PVI.mover({ target: PVI.lastScrollTRG });
                }
            }

            key = parseHotkey(e, cfg.hz.numpad);
            var keywos = key.replace("Shift+", "");

            // pressing Escape before the delay is elapsed
            if (PVI.state < 3 && PVI.fireHide && key === cfg.keys.hz_reset) {
                PVI.m_over({ relatedTarget: PVI.TRG });
            }

            //if(pv)prevent default etc
            pv = true;
            if (key === cfg.keys.hz_preload) {
                win.top.postMessage({ vdfDpshPtdhhd: "preload" }, "*");
            } else if (keywos === cfg.keys.hz_grants) {
                var grants = cfg.grants || [];
                grants = grants.filter((e) => e.url !== location.hostname);
                var val = { url: location.hostname };
                if (!e.shiftKey) val.op = "!";
                else val.op = "~";
                grants.push(val);
                Port.send({
                    cmd: "savePrefs",
                    prefs: { grants: grants },
                });
                setTimeout(() => {
                    Port.send({ cmd: "hello" });
                }, 1000);
            } else if (key === cfg.keys.hz_toggle) {
                if (win.sessionStorage.IMGS_suspend) {
                    delete win.sessionStorage.IMGS_suspend;
                } else {
                    win.sessionStorage.IMGS_suspend = "1";
                }
                win.top.postMessage({ vdfDpshPtdhhd: "toggle" }, "*");
                Port.send({
                    cmd: "toggle",
                    value: win.sessionStorage.IMGS_suspend,
                });
            } else if (PVI.state > 2 || PVI.LDR_msg) {
                if (PVI.state === 4) {
                    if (key === cfg.keys.hz_copy) {
                        if ("oncopy" in doc) {
                            if (Date.now() - PVI.timers.copy < 500) {
                                key = PVI.TRG.IMGS_caption;
                            } else {
                                key = PVI.CNT.src;
                            }

                            var oncopy = function (ev) {
                                this.removeEventListener(ev.type, oncopy);
                                ev.clipboardData.setData("text/plain", key);
                                ev.preventDefault();
                            };
                            doc.addEventListener("copy", oncopy);
                            doc.execCommand("copy");
                            PVI.timers.copy = Date.now();
                        }
                    } else if (key === cfg.keys.hz_save) {
                        if (!e.repeat && PVI.CNT.src) {
                            if (platform.firefox) {
                                var msg = {
                                    cmd: "download",
                                    url: PVI.CNT.src,
                                    priorityExt: cfg.hz.ext,
                                    mimetoext: JSON.stringify(
                                        parseJSONSetting(cfg.hz.ext2, {})
                                    ),
                                    ext: parseJSONSetting(cfg.hz.ext3, {})[
                                        PVI.CNT.audio
                                            ? "audio"
                                            : PVI.CNT.localName
                                    ],
                                };
                                var templateFilename = buildDownloadFilename(
                                    cfg.hz.downloadTemplate,
                                    PVI.CNT,
                                    msg.ext,
                                    1,
                                    PVI.TRG && PVI.TRG.IMGS_caption
                                );
                                if (templateFilename) {
                                    msg.filename = templateFilename;
                                } else if (PVI.CNT.filename) {
                                    msg.filename = PVI.CNT.filename;
                                }
                                msg.queueLimit = Math.max(
                                    1,
                                    Math.min(
                                        10,
                                        Number(cfg.hz.downloadQueueLimit) || 3
                                    )
                                );
                                if (cfg.hz.save) msg.path = cfg.hz.save;
                                requestMediaDownload(msg);
                            } else if (PVI.HLP.download !== void 0) {
                                PVI.HLP.href = PVI.CNT.src;
                                PVI.HLP.download = "";
                                PVI.HLP.dispatchEvent(new MouseEvent("click"));
                            }
                        }
                    } else if (keywos === "Ctrl+" + cfg.keys.hz_open) {
                        key = {};
                        (
                            (PVI.TRG.IMGS_caption || "").match(
                                /\b((?:www\.[\w-]+(\.\S{2,7}){1,4}|https?:\/\/)\S+)/g
                            ) || []
                        ).forEach(function (el) {
                            key[el[0] === "w" ? "http://" + el : el] = 1;
                        });
                        key = Object.keys(key);

                        if (key.length) {
                            Port.send({
                                cmd: "open",
                                url: key,
                                nf: e.shiftKey,
                            });

                            if (!e.shiftKey && !PVI.fullZm) {
                                PVI.reset();
                            }
                        }
                    } else pv = false;
                } else pv = false;
                if (!pv && PVI.CNT === PVI.VID) {
                    pv = true;

                    // chaos from here:
                    if (key === cfg.keys.pl) {
                        if (PVI.VID.paused) {
                            PVI.VID.play();
                        } else {
                            PVI.VID.pause();
                        }
                    } else if (key === cfg.keys.controls) {
                        if (!PVI.VID.audio) {
                            PVI.VID.controls = PVI.VID._controls =
                                !PVI.VID._controls;
                        }
                    } else if (key === cfg.keys.pip) {
                        if (
                            PVI.VID.requestPictureInPicture &&
                            !PVI.VID.audio
                        ) {
                            if (
                                doc.pictureInPictureElement === PVI.VID &&
                                doc.exitPictureInPicture
                            ) {
                                doc.exitPictureInPicture().catch(function () {});
                            } else {
                                PVI.VID.requestPictureInPicture().catch(
                                    function () {}
                                );
                            }
                        }
                    } else if (key === cfg.keys.loop) {
                        PVI.VID.loop = !PVI.VID.loop;
                    } else if (key === cfg.keys.mute) {
                        PVI.VID.muted = !PVI.VID.muted;
                    } else if (
                        keywos === cfg.keys.vfw ||
                        keywos === cfg.keys.vb
                    ) {
                        key = keywos === cfg.keys.vb ? -5 : 5;
                        PVI.VID.currentTime += key * (e.shiftKey ? 3 : 1);
                    } else if (
                        keywos === cfg.keys.up ||
                        keywos === cfg.keys.down
                    ) {
                        if (e.shiftKey) {
                            PVI.VID.playbackRate *=
                                keywos === cfg.keys.up ? 4 / 3 : 0.75;
                        } else {
                            PVI.VID.volume *=
                                keywos === cfg.keys.up ? 4 / 3 : 0.75;
                        }
                    } else if (
                        key === cfg.keys.stepup ||
                        key === cfg.keys.stepdown
                    ) {
                        if (PVI.VID.audio) {
                            PVI.VID.currentTime +=
                                key === cfg.keys.stepdown ? 4 : -4;
                        } else {
                            PVI.VID.pause();
                            PVI.VID.currentTime =
                                (PVI.VID.currentTime * 60 +
                                    (key === cfg.keys.stepdown ? 1 : -1)) /
                                    60 +
                                0.00001;
                        }
                    } else {
                        pv = null;
                    }
                }
                if (!pv && PVI.TRG.IMGS_album) {
                    switch (key) {
                        case cfg.keys.end:
                            if (
                                e.shiftKey &&
                                (pv =
                                    prompt(
                                        "#",
                                        PVI.stack[PVI.TRG.IMGS_album].search ||
                                            ""
                                    ) || null)
                            ) {
                                PVI.stack[PVI.TRG.IMGS_album].search = pv;
                            } else {
                                pv = false;
                            }
                            break;
                        case cfg.keys.start:
                            pv = true;
                            break;
                        case "ArrowLeft":
                        case "ArrowUp":
                            pv = -1;
                            break;
                        case "ArrowRight":
                        case "ArrowDown":
                            pv = 1;
                            break;
                        default:
                            pv =
                                ((keywos === cfg.keys.fw1 ||
                                keywos === cfg.keys.fw2 ||
                                keywos === cfg.keys.fw3
                                    ? 1
                                    : 0) +
                                    (keywos === cfg.keys.back1 ||
                                    keywos === cfg.keys.back2 ||
                                    keywos === cfg.keys.back3
                                        ? -1
                                        : 0)) *
                                (e.shiftKey ? 5 : 1);
                            if (pv === 0) pv = null;
                    }

                    if (pv !== null) {
                        PVI.album(pv, true);
                        pv = true;
                    }
                }
                if (!pv) {
                    pv = true;
                    if (
                        key === cfg.keys.hz_zoomout ||
                        key === cfg.keys.hz_zoomin
                    ) {
                        PVI.resize(key === cfg.keys.hz_zoomout ? "-" : "+");
                    } else if (cfg.keys.hz_pin && key === cfg.keys.hz_pin) {
                        PVI.togglePin();
                    } else if (keywos === cfg.keys.hz_switchres) {
                        PVI.keytab({ shiftKey: e.shiftKey });
                    } else if (key === cfg.keys.hz_reset) {
                        if (
                            PVI.CNT === PVI.VID &&
                            (win.fullScreen ||
                                doc.fullscreenElement ||
                                (topWinW === win.screen.width &&
                                    topWinH === win.screen.height))
                        ) {
                            pv = false;
                        } else {
                            pv = true;
                            PVI.reset(true);
                        }
                    } else if (
                        keywos === cfg.keys.hz_fullZm ||
                        keywos === cfg.keys.hz_fullZm2
                    ) {
                        PVI.fullzmtoggle(e.shiftKey);
                    } else if (
                        key === cfg.keys.mOrig ||
                        key === cfg.keys.mFit ||
                        key === cfg.keys.mFitW ||
                        key === cfg.keys.mFitH
                    ) {
                        PVI.resize(key);
                    } else if (key === cfg.keys.hz_fullSpace) {
                        cfg.hz.fullspace = !cfg.hz.fullspace;
                        PVI.show();
                    } else if (key === cfg.keys.flipH) {
                        flip(PVI.CNT, 0);
                    } else if (key === cfg.keys.flipV) {
                        flip(PVI.CNT, 1);
                    } else if (key === cfg.keys.rotL || key === cfg.keys.rotR) {
                        PVI.DIV.curdeg += key === cfg.keys.rotR ? 90 : -90;

                        if (
                            PVI.CAP &&
                            PVI.CAP.textContent &&
                            PVI.CAP.state !== 0
                        ) {
                            PVI.CAP.style.display =
                                PVI.DIV.curdeg % 360 ? "none" : "block";
                        }

                        PVI.DIV.style[platform["transform"]] = PVI.DIV.curdeg
                            ? "rotate(" + PVI.DIV.curdeg + "deg)"
                            : "";

                        if (PVI.fullZm) {
                            PVI.m_move();
                        } else {
                            PVI.show();
                        }
                    } else if (keywos === cfg.keys.hz_caption) {
                        if (e.shiftKey) {
                            PVI.createCAP();

                            switch (PVI.CAP.state) {
                                case 0:
                                    key =
                                        cfg.hz.capWH || cfg.hz.capText ? 1 : 2;
                                    break;
                                case 2:
                                    key = 0;
                                    break;
                                default:
                                    key =
                                        cfg.hz.capWH && cfg.hz.capText ? 0 : 2;
                            }

                            PVI.CAP.state = key;
                            PVI.CAP.style.display = "none";
                            PVI.updateCaption();
                            PVI.show();
                        } else if (PVI.CAP) {
                            PVI.CAP.style.whiteSpace =
                                PVI.CAP.style.whiteSpace === "nowrap"
                                    ? "normal"
                                    : "nowrap";
                        }
                    } else if (keywos === cfg.keys.hz_history) {
                        PVI.history(e.shiftKey);
                    } else if (keywos === cfg.keys.send) {
                        if (PVI.CNT === PVI.IMG) {
                            imageSendTo({
                                url: PVI.CNT.src,
                                nf: e.shiftKey,
                            });
                        }
                    } else if (keywos === cfg.keys.hz_open) {
                        if (PVI.CNT.src) {
                            Port.send({
                                cmd: "open",
                                url: PVI.CNT.src.replace(rgxHash, ""),
                                nf: e.shiftKey,
                            });

                            if (!e.shiftKey && !PVI.fullZm) {
                                PVI.reset();
                            }
                        }
                    } else if (key === cfg.keys.prefs) {
                        Port.send({
                            cmd: "open",
                            url: "options.html#settings",
                        });

                        if (!PVI.fullZm) {
                            PVI.reset();
                        }
                    } else {
                        pv = false;
                    }
                }
            } else {
                pv = false;
            }
            if (pv) {
                pdsp(e);
            }
            /*else if (!PVI.fullZm && (e.which === 38 || e.which === 40)
			&& PVI.x && !e.ctrlKey && !e.shiftKey && !e.altKey) {
			win.addEventListener('scroll', PVI.onScrollEnd, false);
		}*/
        },
        /*onScrollEnd: function() {
		win.removeEventListener('scroll', PVI.onScrollEnd, false);
		clearTimeout(PVI.timers.keyscrollend);
		PVI.timers.keyscrollend = setTimeout(function() {
			PVI.m_over({
				'target': doc.elementFromPoint(PVI.x, PVI.y),
				'clientX': PVI.x,
				'clientY': PVI.y
			});
		}, 100);
	},
	switchToHiRes: function() {
		var ratio;

		if (PVI.TRG.IMGS_HD === false) {
			if (PVI.fullZm && cfg.hz.hiResOnFZ
				&& (PVI.IMG.naturalWidth >= 800 || PVI.IMG.naturalHeight >= 800)) {
				var ratio = PVI.IMG.naturalWidth / PVI.IMG.naturalHeight;
				ratio = (ratio < 1 ? 1 / ratio : ratio) >= cfg.hz.hiResOnFZ;
			} else if (PVI.IMG.naturalWidth < 800 && PVI.IMG.naturalHeight < 800) {
				ratio = true;
			}
		}

		if (ratio) {
			PVI.show('load');
			PVI.key_action({'which': 9});
			return true;
		}
	},*/
        switchToHiResInFZ: function () {
            if (!PVI.fullZm || !PVI.TRG || cfg.hz.hiResOnFZ < 1) {
                return false;
            }

            if (PVI.TRG.IMGS_HD !== false) {
                return false;
            }

            if (PVI.IMG.naturalWidth < 800 && PVI.IMG.naturalHeight < 800) {
                return false;
            }

            var ratio = PVI.IMG.naturalWidth / PVI.IMG.naturalHeight;

            if ((ratio < 1 ? 1 / ratio : ratio) < cfg.hz.hiResOnFZ) {
                return false;
            }

            PVI.show("load");
            PVI.keytab();
            return true;
        },
        fzDragEnd: function () {
            PVI.fullZm = PVI.fullZm > 1 ? 2 : 1;
            if (PVI.CNT === PVI.IMG) {
                PVI.CNT.style.cursor = PVI.fullZm === 2 ? "grab" : "";
            }
            win.removeEventListener("mouseup", PVI.fzDragEnd, true);
        },
        fzClickAct: function (e) {
            if (e.button !== 0) {
                return;
            }
            if (PVI.pinned) {
                return;
            }
            if (PVI._toolbarPointerDown) {
                PVI._toolbarPointerDown = false;
                return;
            }
            if (PVI.CTL && PVI.CTL.contains(e.target)) {
                return;
            }

            // check if mouse moved in full-zoom
            // TODO: should be replaced with mouse coordinates instead (PVI.md_x PVI.md_y)
            if (mdownstart === false) {
                mdownstart = null;
                pdsp(e);
                return;
            }

            if (
                e.target === PVI.CAP ||
                (e.target.parentNode && e.target.parentNode === PVI.CAP)
            ) {
                if (PVI.TRG.IMGS_HD_stack) {
                    PVI.keytab();
                }
            } else if (e.target === PVI.VID) {
                var clickY = e.offsetY || e.layerY || 0;
                var videoHeight = PVI.CNT.clientHeight;
                var controlsTop = videoHeight - 40;
                var actionBoundary = (2 * videoHeight) / 3;
                if (clickY < Math.min(controlsTop, actionBoundary)) {
                    PVI.reset(true);
                } else if (clickY < controlsTop && clickY > actionBoundary) {
                    if (PVI.VID.paused) {
                        PVI.VID.play();
                    } else {
                        PVI.VID.pause();
                    }
                }
            } else {
                pdsp(e);
                PVI.reset(true);
            }

            if (e.target.IMGS_) {
                pdsp(e, false);
            }
        },
        scroller: function (e) {
            if (PVI.pinned || (e && PVI.CTL && PVI.CTL.contains(e.target))) {
                return;
            }

            if (e) {
                var _now = Date.now();
                if (_now - (PVI._lastScroll || 0) < 50) {
                    return;
                }
                PVI._lastScroll = _now;

                if (PVI.fullZm) {
                    return;
                }

                if (!e.target.IMGS_) {
                    if (PVI.lastScrollTRG && PVI.lastScrollTRG !== e.target) {
                        // Prevent canceling the zoom
                        // when we scroll over a new target more than once,
                        // since it won't be the same to e.target in mover
                        PVI.lastScrollTRG = false;
                    } else if (PVI.lastScrollTRG !== false) {
                        PVI.lastScrollTRG = e.target;
                    }
                }
            }

            if (PVI.freeze || PVI.keyup_freeze_on) {
                return;
            }

            if (e) {
                if (PVI.fireHide) {
                    PVI.m_over({ relatedTarget: PVI.TRG });
                }

                PVI.x = e.clientX;
                PVI.y = e.clientY;
            }

            PVI.freeze = true;
            win.addEventListener("mousemove", PVI.mover, true);
        },
        mover: function (e) {
            if (PVI.x === e.clientX && PVI.y === e.clientY) {
                return;
            }

            win.removeEventListener("mousemove", PVI.mover, true);

            // If the suppress key is being held, then keep it frozen
            if (PVI.keyup_freeze_on) {
                PVI.lastScrollTRG = null;
                return;
            }

            if (PVI.freeze === true) {
                PVI.freeze = !cfg.hz.deactivate;
            }

            if (PVI.hideTime && PVI.lastScrollTRG !== e.target) {
                PVI.hideTime -= 1000;
                PVI.m_over(e);
            }

            PVI.lastScrollTRG = null;
        },
        wheeler: function (e) {
            if (PVI.pinned) {
                return;
            }
            if (PVI.CTL && e.target && PVI.CTL.contains(e.target)) return;

            // Firefox registers mouse events on scrollbars too
            if (e.clientX >= winW || e.clientY >= winH) {
                return;
            }

            var d = cfg.hz.scrollDelay;

            if (PVI.state > 2 && d >= 20) {
                if (e.timeStamp - (PVI.lastScrollTime || 0) < d) {
                    d = null;
                } else {
                    PVI.lastScrollTime = e.timeStamp;
                }
            }

            if (
                PVI.TRG &&
                PVI.TRG.IMGS_album &&
                cfg.hz.pileWheel &&
                // Scroll in the top left corner
                (!PVI.fullZm ||
                    (e.clientX < 50 && e.clientY < 50) ||
                    // or over the caption
                    (PVI.CAP && e.target === PVI.CAP.firstChild))
            ) {
                if (d !== null) {
                    if (cfg.hz.pileWheel === 2) {
                        if (!e.deltaX && !e.wheelDeltaX) {
                            return;
                        }

                        d = (e.deltaX || -e.wheelDeltaX) > 0;
                    } else {
                        d = (e.deltaY || -e.wheelDelta) > 0;
                    }

                    PVI.album(d ? 1 : -1, true);
                }

                pdsp(e);
                return;
            }

            if (PVI.fullZm && PVI.fullZm < 4) {
                if (d !== null) {
                    PVI.resize(
                        (e.deltaY || -e.wheelDelta) > 0 ? "-" : "+",
                        PVI.fullZm > 1
                            ? e.target === PVI.CNT
                                ? [
                                      e.offsetX || e.layerX || 0,
                                      e.offsetY || e.layerY || 0,
                                  ]
                                : []
                            : null
                    );
                }

                pdsp(e);
                return;
            }

            PVI.lastScrollTRG = PVI.TRG;
            PVI.reset();
        },
        resize: function (x, xy_img) {
            if (PVI.state !== 4 || !PVI.fullZm) {
                return;
            }

            var s = PVI.TRG.IMGS_SVG
                ? PVI.stack[PVI.IMG.src].slice()
                : [PVI.CNT.naturalWidth, PVI.CNT.naturalHeight];
            var k = cfg.keys;
            var rot = PVI.DIV.curdeg % 180;

            viewportDimensions();

            if (rot) {
                s.reverse();
            }

            if (x === k.mFit) {
                if (winW / winH < s[0] / s[1]) {
                    x = winW > s[0] ? 0 : k.mFitW;
                } else {
                    x = winH > s[1] ? 0 : k.mFitH;
                }
            }

            switch (x) {
                case k.mFitW:
                    winW -= PVI.DBOX["wpb"];
                    s[1] *= winW / s[0];
                    s[0] = winW;

                    if (PVI.fullZm > 1) {
                        PVI.y = 0;
                    }
                    break;
                case k.mFitH:
                    winH -= PVI.DBOX["hpb"];
                    s[0] *= winH / s[1];
                    s[1] = winH;

                    if (PVI.fullZm > 1) {
                        PVI.y = 0;
                    }
                    break;
                case "+":
                case "-":
                    k = [parseInt(PVI.DIV.style.width, 10), 0];
                    k[1] = (k[0] * s[rot ? 0 : 1]) / s[rot ? 1 : 0];

                    if (xy_img) {
                        if (xy_img[1] === void 0 || rot) {
                            xy_img[0] = k[0] / 2;
                            xy_img[1] = k[1] / 2;
                        } else if (PVI.DIV.curdeg % 360) {
                            /*if (!(PVI.DIV.curdeg % 270)) {
							xy_img = [xy_img[1], k[1] - xy_img[0]]
						} else */ if (!(PVI.DIV.curdeg % 180)) {
                                xy_img[0] = k[0] - xy_img[0];
                                xy_img[1] = k[1] - xy_img[1];
                            } /*
						else if (!(PVI.DIV.curdeg % 90)) {
							xy_img = [k[0] - xy_img[1], xy_img[0]];
						}*/
                        }

                        xy_img[0] /= k[rot ? 1 : 0];
                        xy_img[1] /= k[rot ? 0 : 1];
                    }

                    x = x === "+" ? 4 / 3 : 0.75;
                    s[0] = x * Math.max(16, k[rot ? 1 : 0]);
                    s[1] = x * Math.max(16, k[rot ? 0 : 1]);

                    if (xy_img) {
                        xy_img[0] *= k[rot ? 1 : 0] - s[0];
                        xy_img[1] *= k[rot ? 0 : 1] - s[1];
                    }
            }

            if (!xy_img) {
                xy_img = [true, null];
            }

            // PVI.DIV.style.width = s[rot ? 1 : 0] + 'px';
            // PVI.DIV.style.height = s[rot ? 0 : 1] + 'px';
            xy_img.push(s[rot ? 1 : 0], s[rot ? 0 : 1]);
            PVI.m_move(xy_img);
        },
        m_leave: function (e) {
            if (PVI.pinned) {
                return;
            }

            if (!PVI.fireHide || e.relatedTarget) {
                return;
            }

            // Crossing into the extension-owned player is not leaving the preview.
            var capabilities=PVI.mediaCapabilities();
            if (capabilities.interactiveVideo && PVI.galleryContainsPoint(e.clientX,e.clientY,capabilities)) return;

            // Zooming from frame in Firefox constantly flashes the image without this
            // onmouseleave is fired in Chrome when the contextmenu is being shown
            if (PVI.x === e.clientX && PVI.y === e.clientY) {
                return;
            }

            PVI.m_over({
                relatedTarget: PVI.TRG,
                clientX: e.clientX,
                clientY: e.clientY,
            });
        },
        m_over: function (e) {
            var src, trg, cache;

            if (
                e.target &&
                e.target.closest &&
                e.target.closest(".imagus-pinned-card")
            ) {
                return;
            }

            if (PVI.pinned) {
                return;
            }

            if (e.target) {
                var capabilities=PVI.pointerCapabilities();
                if (capabilities &&
                    (PVI.DIV.contains(e.target) || (PVI.CTL && PVI.CTL.contains(e.target)) ||
                    PVI.galleryContainsPoint(e.clientX,e.clientY,capabilities))) return;
            }

            if (
                PVI.CTL &&
                e.target &&
                PVI.CTL.contains(e.target)
            ) {
                PVI._toolbarActive = true;
                return;
            }

            if (
                cfg.hz.deactivate &&
                (PVI.freeze || e[cfg._freezeTriggerEventKey])
            ) {
                return;
            }

            if (PVI.fireHide) {
                if (
                    e.target &&
                    (e.target.IMGS_ ||
                        ((e.relatedTarget || e).IMGS_ && e.target === PVI.TRG))
                ) {
                    if (cfg.hz.capNoSBar) {
                        e.preventDefault();
                    }

                    return;
                }

                if (PVI.CAP) {
                    PVI.CAP.style.display = "none";
                    PVI.CAP.firstChild.style.display = "none";
                }

                clearTimeout(PVI.timers.preview);
                clearTimeout(PVI.timers.onReady);

                if (PVI.timers.resolver) {
                    clearTimeout(PVI.timers.resolver);
                    PVI.timers.resolver = null;
                }

                if (e.relatedTarget) {
                    trg = PVI.lastTRGStyle;

                    if (trg.outline !== null) {
                        e.relatedTarget.style.outline = trg.outline;
                        trg.outline = null;
                    }

                    if (trg.cursor !== null) {
                        e.relatedTarget.style.cursor = trg.cursor;
                        trg.cursor = null;
                    }
                }

                if (PVI.nodeToReset) {
                    PVI.resetNode(PVI.nodeToReset);
                    PVI.nodeToReset = null;
                }

                if (PVI.TRG) {
                    if (PVI.DIV) {
                        if (PVI.timers.no_anim_in_album) {
                            PVI.timers.no_anim_in_album = null;
                            PVI.DIV.style[platform["transition"]] =
                                PVI.anim.css;
                        }
                    }

                    PVI.TRG = null;
                }

                if (PVI.hideTime === 0 && PVI.state < 3) {
                    PVI.hideTime = Date.now();
                }

                // came from m_leave
                if (!e.target) {
                    PVI.hide(e);
                    return;
                }
            }

            if (e.target.IMGS_c === true) {
                if (PVI.fireHide) {
                    PVI.hide(e);
                }

                return;
            }
            //win.focus();
            trg = e.target;
            cache = trg.IMGS_c;

            if (!cache) {
                if (trg.IMGS_c_resolved) {
                    src = trg.IMGS_c_resolved;
                } else {
                    PVI.TRG = trg;
                }
            }

            // var t = win.performance.now();

            if (
                cache ||
                src ||
                (src = PVI.find(trg, e.clientX, e.clientY)) ||
                src === null
            ) {
                // console.info(win.performance.now() - t);
                if (src === 1) {
                    src = false;
                }

                if (
                    !cache &&
                    typeof src === "string" &&
                    trg &&
                    trg.nodeType === 1 &&
                    cfg.hz.smartFallback
                ) {
                    var smartFallbacks = PVI.getSmartFallbacks(trg, src);
                    if (smartFallbacks.length) {
                        src = [src].concat(smartFallbacks);
                    }
                }

                if (cfg.hz.capNoSBar) {
                    e.preventDefault();
                }

                clearTimeout(PVI.timers.preview);

                if (!cfg.hz.waitHide) {
                    clearTimeout(PVI.timers.anim_end);
                }

                if (!PVI.iFrame) {
                    win.addEventListener("mousemove", PVI._throttled_m_move, true);
                }

                if (!cache && src && !trg.IMGS_c_resolved) {
                    if (cfg.hz.preload === 2 && !PVI.stack[src]) {
                        PVI._preload(src);
                    }

                    trg.IMGS_c_resolved = src;
                }

                PVI.TRG = trg;
                PVI.SRC = cache || src;
                PVI.x = e.clientX;
                PVI.y = e.clientY;
                if (PVI.diagV2.active) PVI.diagV2.hoverMatch(trg);
                var isFrozen =
                    PVI.freeze &&
                    !cfg.hz.deactivate &&
                    !e[cfg._freezeTriggerEventKey];

                if (
                    !isFrozen &&
                    (!cfg.hz.waitHide || cfg.hz.delay < 15) &&
                    ((PVI.fireHide && PVI.state > 2) ||
                        PVI.state === 2 ||
                        (PVI.hideTime && Date.now() - PVI.hideTime < 200))
                ) {
                    if (PVI.hideTime) {
                        PVI.hideTime = 0;
                    }

                    // set to 1, so in m_move we can check if delayOnIdle should be used
                    PVI.fireHide = 1;
                    PVI.load(PVI.SRC);
                    return;
                }

                if (
                    PVI.fireHide &&
                    PVI.state > 2 &&
                    (cfg.hz.waitHide || !cfg.hz.deactivate)
                ) {
                    PVI.hide(e);

                    // since PVI.hide removed it if animations are disabled
                    if (! PVI.anim.maxDelay && !PVI.iFrame) {
                        win.addEventListener("mousemove", PVI._throttled_m_move, true);
                    }

                    // when settings are changed this may have a value,
                    // so the pop-up would always appear instantly
                    if (PVI.hideTime) {
                        PVI.hideTime = 0;
                    }
                }

                PVI.fireHide = true;

                if (cfg.hz.markOnHover && (isFrozen || cfg.hz.delay >= 25)) {
                    if (cfg.hz.markOnHover === "cr") {
                        PVI.lastTRGStyle.cursor = trg.style.cursor;
                        trg.style.cursor = platform["zoom-in"];
                    } else {
                        PVI.lastTRGStyle.outline = trg.style.outline;
                        trg.style.outline =
                            "1px " + cfg.hz.markOnHover + " red";
                    }
                }

                if (isFrozen) {
                    clearTimeout(PVI.timers.resolver);
                    return;
                }

                var delay =
                    (PVI.state === 2 || PVI.hideTime) && cfg.hz.waitHide
                        ? PVI.anim.maxDelay
                        : cfg.hz.delay;

                // Dev9: diagnose *all* scheduled hover-delay candidates. waitHide may
                // be enabled globally without an active hide transition. Respect the
                // actual transition timer (and idle/special delays) rather than
                // excluding every ordinary hover when waitHide is configured.
                if (PVI.diagV2 && PVI.diagV2.active) {
                    var hoverReason = delay !== cfg.hz.delay || PVI.state === 2 || PVI.hideTime
                        ? "specialTransition" : PVI.diagV2.adaptiveHoverActive && (src === null || (trg.IMGS_c_resolved && trg.IMGS_c_resolved.params)) ? "networkResolutionPending" : cfg.hz.delayOnIdle && !PVI.diagV2.idleOverrideActive && !PVI.diagV2.adaptiveHoverActive ? "idleDelayConfigured"
                        : !Number.isFinite(delay) || delay < 250 ? "shortOrInvalidDelay"
                        : delay > 700 ? "longCustomDelay" : "ordinary";
                    delay = PVI.diagV2.hoverDelayFor(delay, hoverReason);
                } else {
                    delay = adaptiveHoverDelay(cfg.hz.adaptiveHover, delay,
                        delay !== cfg.hz.delay || PVI.state === 2 || !!PVI.hideTime,
                        src === null || !!(trg.IMGS_c_resolved && trg.IMGS_c_resolved.params));
                }
                if (delay) {
                    PVI.timers.preview = setTimeout(PVI.load, delay);
                } else {
                    PVI.load(PVI.SRC);
                }
            } else {
                trg.IMGS_c = true;
                PVI.TRG = null;

                if (PVI.fireHide) {
                    PVI.hide(e);
                }
            }
        },
        load: function (src) {
            if (
                (cfg.hz.waitHide || !cfg.hz.deactivate) &&
                PVI.anim.maxDelay &&
                !PVI.iFrame
            ) {
                win.addEventListener("mousemove", PVI._throttled_m_move, true);
            }

            if (!PVI.TRG) {
                return;
            }

            if (src === void 0) {
                src =
                    (cfg.hz.delayOnIdle && PVI.TRG.IMGS_c_resolved) || PVI.SRC;
            }

            if (PVI.SRC !== void 0) {
                PVI.SRC = void 0;
            }

            PVI.TBOX = (
                PVI.TRG.IMGS_overflowParent || PVI.TRG
            ).getBoundingClientRect();
            // absolute positions
            PVI.TBOX.Left = PVI.TBOX.left + win.pageXOffset;
            PVI.TBOX.Right = PVI.TBOX.Left + PVI.TBOX.width;
            PVI.TBOX.Top = PVI.TBOX.top + win.pageYOffset;
            PVI.TBOX.Bottom = PVI.TBOX.Top + PVI.TBOX.height;

            if (cfg.hz.markOnHover !== "cr") {
                PVI.TRG.style.outline = PVI.lastTRGStyle.outline;
                PVI.lastTRGStyle.outline = null;
            } else if (PVI.lastTRGStyle.cursor !== null) {
                if (PVI.DIV) {
                    PVI.DIV.style.cursor = "";
                }

                PVI.TRG.style.cursor = PVI.lastTRGStyle.cursor;
                PVI.lastTRGStyle.cursor = null;
            }

            if (src === null || (src && src.params) || src === false) {
                // The idle preview timer may run just after the resolver timer.
                // Keep waiting for the request already sent for this descriptor.
                if (canReuseHoverResolve(src, PVI.TRG.IMGS_c_resolved, Date.now())) {
                    src = null;
                }
                if (
                    src === false ||
                    (src &&
                        (src = PVI.resolve(src.URL, src.params, PVI.TRG)) === 1)
                ) {
                    PVI.create();
                    PVI.show("R_js");
                    return;
                }

                if (src === false) {
                    PVI.reset();
                    return;
                }

                if (src === null) {
                    if (PVI.state < 4 || !PVI.TRG.IMGS_c) {
                        if (PVI.state > 3) {
                            PVI.IMG.removeAttribute("src");
                        }

                        PVI.create();
                        PVI.show("res");
                    }

                    return;
                }
            }

            if (PVI.TRG.IMGS_album) {
                PVI.createCAP();
                PVI.album("" + PVI.stack[PVI.TRG.IMGS_album][0]);
                return;
            }

            PVI.set(src);
        },
        m_move: function (e) {
            if (e && PVI.x === e.clientX && PVI.y === e.clientY) {
                return;
            }

            if (PVI._pinDragging) {
                return;
            }

            if (e && e.target && PVI.CTL && PVI.CTL.contains(e.target)) return;
            if (!PVI.pinned && !PVI.fullZm && e && e.target) {
                var capabilities=PVI.pointerCapabilities();
                if (capabilities) {
                    if (PVI.DIV.contains(e.target) ||
                        PVI.galleryContainsPoint(e.clientX,e.clientY,capabilities)) return;
                    PVI.m_over({relatedTarget:PVI.TRG,clientX:e.clientX,clientY:e.clientY});
                    return;
                }
            }

            if (
                PVI.pinned &&
                e &&
                e.target &&
                PVI.DIV &&
                !PVI.DIV.contains(e.target) &&
                !(PVI.CTL && PVI.CTL.contains(e.target)) &&
                (PVI.CNT === PVI.IMG || PVI.CNT === PVI.VID) && e.target !== PVI.TRG
            ) {
                if (!PVI._pinRetainLive && PVI.createPinnedCard()) {
                    PVI.pinned = false;
                    PVI.reset(false);
                    PVI.TRG = null;
                    PVI.fireHide = false;
                    PVI.m_over(e);
                    return;
                }
            }

            if (PVI.pinned && PVI.videoInteractive() && e && e.target) return;
            if (PVI.pinned && PVI.fullZm && (!e || e[2] === void 0)) {
                return;
            }

            if (PVI.fullZm) {
                var x = PVI.x,
                    y = PVI.y,
                    w,
                    h;

                if (!e) {
                    e = {};
                }

                // indicates the prevention of click when mouse moved
                if (mdownstart === true) {
                    mdownstart = false;
                }

                // resizing happens if e.target is not present
                if (e.target) {
                    PVI.x = e.clientX;
                    PVI.y = e.clientY;
                }

                if (PVI.fullZm > 1 && e[0] !== true) {
                    w = PVI.BOX.style;

                    // dragging the image
                    if (PVI.fullZm === 3 && e.target) {
                        x = parseInt(w.left, 10) - x + e.clientX;
                        y = parseInt(w.top, 10) - y + e.clientY;
                    }
                    // zooming on the image
                    else if (e[1] !== void 0) {
                        x = parseInt(w.left, 10) + e[0];
                        y = parseInt(w.top, 10) + e[1];
                    }
                    // just moving the mouse
                    else {
                        x = null;
                    }
                } else {
                    var rot = PVI.state === 4 && PVI.DIV.curdeg % 180;

                    if (PVI.BOX === PVI.DIV) {
                        if (PVI.TRG.IMGS_SVG) {
                            h = PVI.stack[PVI.IMG.src];
                            h = h[1] / h[0];
                        }

                        w = e[2] || parseInt(PVI.DIV.style.width, 10);
                        h = parseInt(
                            w *
                                (h ||
                                    PVI.CNT.naturalHeight /
                                        PVI.CNT.naturalWidth) +
                                PVI.DBOX["hpb"],
                            10
                        );
                        w += PVI.DBOX["wpb"];
                    } else {
                        w = PVI.LDR.wh[0];
                        h = PVI.LDR.wh[1];
                    }

                    if (rot) {
                        rot = w;
                        w = h;
                        h = rot;
                        rot = (w - h) / 2;
                    } else {
                        rot = 0;
                    }

                    x =
                        (w - PVI.DBOX["wpb"] > winW
                            ? -((PVI.x * (w - winW + 80)) / winW) + 40
                            : (winW - w) / 2) +
                        rot -
                        PVI.DBOX["ml"];
                    y =
                        (h - PVI.DBOX["hpb"] > winH
                            ? -((PVI.y * (h - winH + 80)) / winH) + 40
                            : (winH - h) / 2) -
                        rot -
                        PVI.DBOX["mt"];
                }

                if (e[2] !== void 0) {
                    PVI.BOX.style.width = e[2] + "px";
                    PVI.BOX.style.height = e[3] + "px";
                }

                if (x !== null && !PVI.pinned) {
                    PVI.BOX.style.left = x + "px";
                    PVI.BOX.style.top = y + "px";
                }

                return;
            }

            if (PVI.pinned) {
                return;
            }

            PVI.x = e.clientX;
            PVI.y = e.clientY;

            if (
                PVI.freeze &&
                !cfg.hz.deactivate &&
                !e[cfg._freezeTriggerEventKey]
            ) {
                return;
            }

            if (PVI.state < 3) {
                if (cfg.hz.delayOnIdle && !(PVI.diagV2 && PVI.diagV2.idleOverrideActive) && PVI.fireHide !== 1 && PVI.state < 2) {
                    if (PVI.timers.resolver) {
                        clearTimeout(PVI.timers.resolver);
                    }

                    clearTimeout(PVI.timers.preview);
                    var idleDelay = cfg.hz.delay;
                    if (PVI.diagV2 && PVI.diagV2.adaptiveHoverActive && PVI.state !== 2 && !PVI.hideTime &&
                        PVI.TRG && PVI.SRC !== null && !(PVI.TRG.IMGS_c_resolved && PVI.TRG.IMGS_c_resolved.params)) {
                        idleDelay = PVI.diagV2.hoverDelayFor(idleDelay, "ordinary");
                    } else if (!PVI.diagV2 || !PVI.diagV2.active) {
                        idleDelay = adaptiveHoverDelay(cfg.hz.adaptiveHover, idleDelay,
                            PVI.state === 2 || !!PVI.hideTime,
                            !PVI.TRG || PVI.SRC === null || !!(PVI.TRG.IMGS_c_resolved && PVI.TRG.IMGS_c_resolved.params));
                    }
                    PVI.timers.preview = setTimeout(PVI.load, idleDelay);
                }
            } else if (
                (e.target.IMGS_ &&
                    PVI.TBOX &&
                    (PVI.TBOX.Left > e.pageX ||
                        PVI.TBOX.Right < e.pageX ||
                        PVI.TBOX.Top > e.pageY ||
                        PVI.TBOX.Bottom < e.pageY)) ||
                (!e.target.IMGS_ && PVI.TRG !== e.target)
            ) {
                PVI.m_over({
                    relatedTarget: PVI.TRG,
                    clientX: e.clientX,
                    clientY: e.clientY,
                });
            } else if (
                cfg.hz.move &&
                PVI.state > 2 &&
                !PVI.timers.m_move &&
                (PVI.state === 3 ||
                    cfg.hz.placement < 2 ||
                    cfg.hz.placement > 3)
            ) {
                PVI.timers.m_move = win.requestAnimationFrame(PVI.m_move_show);
            }
        },
        cancelMoveFrame: function () {
            // Animation frame handles are not timeout IDs.
            if (PVI.timers.m_move != null) {
                win.cancelAnimationFrame(PVI.timers.m_move);
                PVI.timers.m_move = null;
            }
        },
        m_move_show: function () {
            if (PVI.state > 2) {
                PVI.show();
            }

            PVI.timers.m_move = null;
        },
        _preload: function (srcs) {
            if (!Array.isArray(srcs)) {
                if (typeof srcs !== "string") {
                    return;
                }

                srcs = [srcs];
            }

            // Optimize: Cache length and use proper for loop
            var srcsLength = srcs.length;
            var lastIdx = srcsLength - 1;
            for (var i = 0; i <= lastIdx; ++i) {
                var url = srcs[i];
                var isHDUrl = url[0] === "#";

                if (
                    !((cfg.hz.hiRes && isHDUrl) || (!cfg.hz.hiRes && !isHDUrl))
                ) {
                    if (i !== lastIdx) {
                        continue;
                    }

                    if (i !== 0) {
                        url = srcs[0];
                        isHDUrl = url[0] === "#";
                    }
                }

                if (isHDUrl) {
                    url = url.slice(1);
                }

                // Resolved URLs may contain &amp;
                if (url.indexOf("&amp;") !== -1) {
                    url = url.replace(/&amp;/g, "&");
                }

                url = url[1] === "/" ? PVI.httpPrepend(url) : url;

                // Streaming manifests must not be fetched as image preloads.
                if (typeof ImagusManagedVideo !== "undefined" && ImagusManagedVideo.sourceDescriptor(url)) return;

                if (PVI.preloadUrlCache.has(url)) {
                    return;
                }

                if (PVI.preloadUrlCache.size >= PVI.preloadUrlCacheMax) {
                    PVI.preloadUrlCache.delete(
                        PVI.preloadUrlCache.keys().next().value
                    );
                }

                PVI.preloadUrlCache.set(url, true);
                new Image().src = url;
                return;
            }
        },
        preload: function (e) {
            if (PVI.preloading) {
                if (e === false) {
                    delete PVI.preloading;
                    PVI.preloadHead = 0;
                    PVI.preloadSeen = null;

                    if (PVI.preloadObserver) {
                        PVI.preloadObserver.disconnect();
                        PVI.preloadObserver = null;
                    }

                    if (PVI.timers.preload) {
                        clearTimeout(PVI.timers.preload);
                        delete PVI.timers.preload;
                    }

                    return;
                }

                if (!e || e.type !== "mutation") {
                    return;
                }
            } else {
                e = null;
                PVI.preloading = [];
                PVI.preloadHead = 0;
                PVI.preloadSeen = win.WeakSet ? new win.WeakSet() : [];

                if (win.MutationObserver && doc.body) {
                    PVI.preloadObserver = new win.MutationObserver(function (
                        mutations
                    ) {
                        var targets = [];
                        for (var i = 0; i < mutations.length; i++) {
                            var added = mutations[i].addedNodes;
                            for (var j = 0; j < added.length; j++) {
                                if (added[j] && added[j].nodeType === 1) {
                                    targets.push(added[j]);
                                }
                            }
                        }

                        if (targets.length) {
                            PVI.preload({ type: "mutation", targets: targets });
                        }
                    });

                    PVI.preloadObserver.observe(doc.body, {
                        childList: true,
                        subtree: true,
                    });
                }
            }

            var preloadSelector =
                'img[src], img[srcset], video[src], video[poster], audio[src], source[src], :not(img)[style*="background-image"], a[href]';
            var nodes = [];
            var preloadScanStarted = PVI.perf.enabled ? performance.now() : 0;

            if (e && e.targets) {
                // Mutation batches may contain both a parent and descendants.
                // A previously scanned ancestor already covers its light-DOM
                // descendants (including their discovered shadow roots).
                // Only skip earlier coverage, preserving first-seen queue order.
                var scannedTargets = new Set();
                for (
                    var targetIndex = 0;
                    targetIndex < e.targets.length;
                    targetIndex++
                ) {
                    var target = e.targets[targetIndex];
                    if (!target || target.IMGS_ || target.nodeType !== 1 ||
                        target.isConnected === false) {
                        continue;
                    }

                    var covered = false;
                    for (var ancestor = target; ancestor; ancestor = ancestor.parentNode) {
                        if (scannedTargets.has(ancestor)) {
                            covered = true;
                            break;
                        }
                    }
                    if (covered) {
                        continue;
                    }

                    PVI.collectMediaNodes(target, preloadSelector, nodes);
                    scannedTargets.add(target);
                }
            } else {
                var target = (e && e.target) || doc.body;

                if (!target || target.IMGS_ || target.nodeType !== 1) {
                    return;
                }

                PVI.collectMediaNodes(target, preloadSelector, nodes);
            }

            if (!nodes.length) {
                return;
            }

            if (PVI.perf.enabled) {
                PVI.perf.preloadBatches++;
                PVI.perf.preloadNodes += nodes.length;
                PVI.perf.preloadScanTotalMs +=
                    performance.now() - preloadScanStarted;
            }

            var queue = PVI.preloading;
            var seen = PVI.preloadSeen;
            var useWeakSet = !!(seen && seen.add && seen.has && seen.delete);

            for (var nidx = 0; nidx < nodes.length; nidx++) {
                var preloadNode = nodes[nidx];

                if (useWeakSet) {
                    if (seen.has(preloadNode)) {
                        continue;
                    }

                    seen.add(preloadNode);
                } else if (seen) {
                    if (seen.indexOf(preloadNode) !== -1) {
                        continue;
                    }

                    seen.push(preloadNode);
                }

                queue.push(preloadNode);
            }

            nodes = function () {
                var node, src;
                var process_amount = 50;
                var onImgError = function () {
                    this.src = this.IMGS_src_arr.shift().replace(/^#/, "");

                    if (!this.IMGS_src_arr.length) {
                        this.onerror = null;
                    }
                };

                PVI.resolve_delay = 200;

                // Consume in FIFO order without shifting the entire remaining array.
                // Clear each consumed slot immediately so processed nodes are not retained.
                while (PVI.preloadHead < PVI.preloading.length) {
                    node = PVI.preloading[PVI.preloadHead];
                    PVI.preloading[PVI.preloadHead++] = null;
                    if (PVI.preloadSeen) {
                        if (PVI.preloadSeen.delete) {
                            PVI.preloadSeen.delete(node);
                        } else {
                            var idx = PVI.preloadSeen.indexOf(node);
                            if (idx > -1) {
                                PVI.preloadSeen.splice(idx, 1);
                            }
                        }
                    }

                    if (
                        node.isConnected === false ||
                        (node.nodeName.toUpperCase() === "A" &&
                            node.childElementCount) ||
                        node.IMGS_c_resolved ||
                        node.IMGS_c ||
                        typeof node.IMGS_caption === "string" ||
                        node.IMGS_thumb
                    ) {
                        continue;
                    }

                    if ((src = PVI.find(node))) {
                        node.IMGS_c_resolved = src;

                        if (Array.isArray(src)) {
                            var i,
                                img = new Image();

                            img.IMGS_src_arr = [];

                            // Optimize: Cache length to avoid repeated property access
                            var srcLength = src.length;
                            for (i = 0; i < srcLength; ++i) {
                                if (cfg.hz.hiRes && src[i][0] === "#") {
                                    img.IMGS_src_arr.push(src[i].slice(1));
                                } else if (src[i][0] !== "#") {
                                    img.IMGS_src_arr.push(src[i]);
                                }
                            }

                            if (!img.IMGS_src_arr.length) {
                                return;
                            }

                            img.onerror = onImgError;
                            img.onerror();
                        } else if (
                            typeof src === "string" &&
                            !rgxIsSVG.test(src)
                        ) {
                            new Image().src = src;
                        }

                        break;
                    }

                    if (src === null || process_amount-- < 1) {
                        break;
                    }
                }

                PVI.resolve_delay = 0;

                // Compact occasionally rather than reindexing on every dequeue.
                if (PVI.preloadHead === PVI.preloading.length) {
                    PVI.preloading.length = 0;
                    PVI.preloadHead = 0;
                } else if (PVI.preloadHead >= 1024 &&
                    PVI.preloadHead * 2 >= PVI.preloading.length) {
                    PVI.preloading = PVI.preloading.slice(PVI.preloadHead);
                    PVI.preloadHead = 0;
                }

                if (PVI.preloading.length) {
                    PVI.timers.preload = setTimeout(nodes, 300);
                } else {
                    delete PVI.timers.preload;
                }
            };

            if (PVI.timers.preload) {
                clearTimeout(PVI.timers.preload);
                PVI.timers.preload = setTimeout(nodes, 300);
            } else {
                nodes();
            }
        },
        toggle: function (disable) {
            if (PVI.state || disable === true) {
                PVI.init(null, true);
            } else if (cfg) {
                PVI.init({ allow: true, prefs: cfg });
            } else {
                Port.send({ cmd: "hello", no_grants: true });
            }
        },
        fullzmtoggle: function (shiftKey) {
            if (PVI.fullZm) {
                if (shiftKey) {
                    PVI.fullZm = PVI.fullZm === 1 ? 2 : 1;
                } else {
                    PVI.reset(false);
                    PVI.load(PVI.TRG.IMGS_c);
                }
            } else {
                win.removeEventListener("mouseover", PVI.m_over, true);
                doc.removeEventListener(platform["wheel"], PVI.scroller, true);
                doc.documentElement.removeEventListener(
                    "mouseleave",
                    PVI.m_leave,
                    false
                );

                PVI.fullZm = (cfg.hz.fzMode !== 1) !== !shiftKey ? 1 : 2; // xor
                if (PVI.CNT === PVI.IMG) {
                    PVI.CNT.style.cursor = PVI.pinned
                        ? "move"
                        : PVI.fullZm === 2
                        ? "grab"
                        : "";
                }
                PVI.switchToHiResInFZ();

                if (PVI.anim.maxDelay) {
                    setTimeout(function () {
                        if (PVI.fullZm) {
                            PVI.DIV.style[platform["transition"]] = "all 0s";
                        }
                    }, PVI.anim.maxDelay);
                }

                if (PVI.CNT === PVI.VID) {
                    PVI.VID.controls = true;
                }

                if (PVI.state > 2 && PVI.fullZm !== 2) {
                    PVI.DIV.style.visibility = "hidden";
                    PVI.resize(0);
                    PVI.m_move();
                    PVI.DIV.style.visibility = "visible";
                }

                if (!PVI.iFrame) {
                    win.addEventListener("mousemove", PVI._throttled_m_move, true);
                }

                win.addEventListener("click", PVI.fzClickAct, true);
            }
        },
        onWinResize: function () {
            viewportDimensions();

            if (PVI.state < 3) {
                return;
            }

            if (!PVI.fullZm) {
                PVI.show();
            } else if (PVI.fullZm === 1) {
                PVI.m_move();
            }
        },
        winOnMessage: function (e) {
            var d = e.data;
            var cmd = d && d.vdfDpshPtdhhd;

            if (cmd === "toggle" || cmd === "preload" || cmd === "isFrame") {
                var frms = win.frames;

                if (!frms) {
                    return;
                }

                var i = frms.length;

                while (i--) {
                    if (!frms[i] || !frms[i].postMessage) {
                        continue;
                    }

                    // Don't message about: frames (for now)
                    try {
                        if (
                            frms[i].location.href.lastIndexOf("about:", 0) === 0
                        ) {
                            continue;
                        }
                    } catch (ex) {}

                    frms[i].postMessage(
                        {
                            vdfDpshPtdhhd: cmd,
                            parent: doc.body.nodeName.toUpperCase(),
                        },
                        "*"
                    );
                }

                if (cmd === "isFrame") {
                    PVI.iFrame = d.parent === "BODY";

                    if (!PVI.iFrame) {
                        win.addEventListener("resize", PVI.onWinResize, true);
                    }
                } else {
                    PVI[cmd](d);
                }
            } else if (cmd === "from_frame") {
                if (PVI.iFrame) {
                    win.parent.postMessage(d, "*");
                    return;
                }

                if (PVI.fullZm) {
                    return;
                }

                if (d.reset) {
                    PVI.reset();
                    return;
                }

                PVI.create();
                PVI.fireHide = true;
                PVI.TRG = PVI.HLP;
                PVI.resetNode(PVI.TRG);

                if (d.hide) {
                    PVI.hide({
                        target: PVI.TRG,
                        clientX: PVI.DIV.offsetWidth / 2 + cfg.hz.margin,
                        clientY: PVI.DIV.offsetHeight / 2 + cfg.hz.margin,
                    });

                    return;
                }

                PVI.x = PVI.y = 0;

                if (typeof d.msg === "string") {
                    // PVI.reset();
                    PVI.show(d.msg);
                    return;
                }

                if (!d.src) {
                    return;
                }

                PVI.TRG.IMGS_caption = d.caption;

                if (d.album) {
                    PVI.TRG.IMGS_album = d.album.id;

                    if (!PVI.stack[d.album.id]) {
                        PVI.stack[d.album.id] = d.album.list;
                    }

                    d.album = "" + PVI.stack[d.album.id][0];
                }

                if (d.thumb && d.thumb[0]) {
                    PVI.TRG.IMGS_thumb = d.thumb[0];
                    PVI.TRG.IMGS_thumb_ok = d.thumb[1];
                }

                if (d.album) {
                    PVI.album(d.album);
                } else {
                    PVI.set(d.src);
                }
            }
        },
        onMessage: function (d, sender, sendResponse) {
            if (!d) {
                return;
            }
            // Diagnostic v2 is opt-in and stays local to this document/frame.
            if (d.cmd === "diag_v2") {
                if (d.action === "start") PVI.diagV2.start(d.mode, d.idleOverride === true);
                else if (d.action === "stop") PVI.diagV2.stop();
                else if (d.action === "reset") PVI.diagV2.reset();
                if (typeof sendResponse === "function") sendResponse({
                    ok: true, href: win.location.href,
                    topFrame: win === win.top,
                    data: PVI.diagV2.snapshot()
                });
                return true;
            }
            if (d.cmd === "diag_ping") {
                if (d.collectPerf) {
                    PVI.perf.enabled = true;
                    clearTimeout(PVI.timers.perfDisable);
                    PVI.timers.perfDisable = setTimeout(function () {
                        PVI.perf.enabled = false;
                        delete PVI.timers.perfDisable;
                    }, 30000);
                }

                if (typeof sendResponse === "function") {
                    sendResponse({
                        ok: true,
                        href: win.location.href,
                        at: Date.now(),
                        perf: PVI.getPerfSnapshot(),
                    });
                }
                return true;
            }
            if (d === "disable") {
                if (win.sessionStorage.IMGS_suspend) {
                    delete win.sessionStorage.IMGS_suspend;
                } else {
                    win.sessionStorage.IMGS_suspend = "1";
                }
                win.top.postMessage({ vdfDpshPtdhhd: "toggle" }, "*");
                Port.send({
                    cmd: "toggle",
                    value: win.sessionStorage.IMGS_suspend,
                });
                return;
            }
            if (d.cmd === "resolving") {
                if (!PVI.resolveReqMap) {
                    // req_id <-> resolve_id maps used only for rare fallback requests.
                    PVI.resolveReqMap = Object.create(null);
                    PVI.resolveIdMap = Object.create(null);
                }
                if (
                    typeof d.req_id === "number" &&
                    typeof d.resolve_id === "number"
                ) {
                    PVI.resolveReqMap[d.req_id] = d.resolve_id;
                    PVI.resolveIdMap[d.resolve_id] = d.req_id;
                }

                resolverFetch(d, function (finish) {
                    var xhr = new XMLHttpRequest();
                    xhr.onloadend = function () {
                        this.onloadend = null;
                        try {
                            finish({
                                header: this.getResponseHeader("Content-Type"),
                                base: this.responseXML && this.responseXML.baseURI,
                                txt: this.responseText,
                            });
                        } catch (error) {
                            finish({error: String(error)});
                        }
                    };
                    xhr.open(d.post_params ? "POST" : "GET", d.url);
                    if (d.post_params) {
                        xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
                    }
                    xhr.send(d.post_params);
                }, function (payload) {
                    Port.send(Object.assign({
                        cmd: "resolve2",
                        req_id: d.req_id,
                        resolve_id: d.resolve_id,
                        url: d.url,
                    }, payload));
                    if (payload.error) PVI.show("R_js");
                });
            } else if (d.cmd === "resolve2_need_params") {
                var reqId = d.req_id;
                var resolveId =
                    PVI.resolveReqMap &&
                    typeof PVI.resolveReqMap[reqId] === "number"
                        ? PVI.resolveReqMap[reqId]
                        : null;
                var resolveTrg =
                    resolveId !== null ? PVI.resolving[resolveId] : null;
                var resolveParams =
                    resolveTrg &&
                    resolveTrg.IMGS_c_resolved &&
                    resolveTrg.IMGS_c_resolved.params;

                if (resolveId !== null && resolveParams) {
                    // Send params only when background explicitly asks (performance path).
                    Port.send({
                        cmd: "resolve2_params",
                        req_id: reqId,
                        resolve_id: resolveId,
                        params: resolveParams,
                    });
                }
            } else if (d.cmd === "resolved") {
                // id can be -1
                var trg = PVI.resolving[d.id] || PVI.TRG;
                var completedDescriptor = trg && trg.IMGS_c_resolved;
                if (completedDescriptor && completedDescriptor.hoverResolveId === d.id) {
                    delete completedDescriptor.hoverResolveId;
                    delete completedDescriptor.hoverResolveSentAt;
                }
                if (PVI.diagV2.active) PVI.diagV2.resolveReceived(trg, d);
                var rule = cfg.sieve[d.params.rule.id];

                if (
                    PVI.resolveIdMap &&
                    typeof PVI.resolveIdMap[d.id] === "number"
                ) {
                    // Cleanup fallback maps after each completed resolve.
                    var finishedReqId = PVI.resolveIdMap[d.id];
                    delete PVI.resolveIdMap[d.id];
                    if (PVI.resolveReqMap) {
                        delete PVI.resolveReqMap[finishedReqId];
                    }
                }

                delete PVI.resolving[d.id];

                if (!d.return_url) {
                    PVI.create();
                }

                if (!d.cache && (d.m === true || d.params.rule.skip_resolve)) {
                    try {
                        if (
                            rule.res === 1 &&
                            typeof d.params.rule.req_res === "string"
                        ) {
                            rule.res = createDynamicFunction(
                                "$",
                                d.params.rule.req_res
                            );
                        }

                        PVI.node = trg;
                        if (PVI.diagV2.active) PVI.diagV2.ruleBegin(trg, d.params.rule.id);
                        try {
                            d.m = rule.res.call(PVI, d.params);
                        } finally {
                            if (PVI.diagV2.active) PVI.diagV2.ruleEnd(trg);
                        }
                    } catch (ex) {
                        console.error(
                            app.name +
                                ": [rule " +
                                d.params.rule.id +
                                "] " +
                                ex.message
                        );

                        if (!d.return_url && trg === PVI.TRG) {
                            PVI.show("R_js");
                        }

                        return 1;
                    }

                    if (d.m && typeof d.m.then === "function") {
                        if (PVI.diagV2.active) PVI.diagV2.asyncBegin(trg, "sieveRulePromise");
                        // Keep the original target while an asynchronous site
                        // lookup runs. Moving to another item must not display
                        // the first item's result in its preview.
                        var completion = Promise.resolve(d.m).then(function (media) {
                            if (PVI.diagV2.active) PVI.diagV2.asyncEnd(trg);
                            if (!cfg || !cfg.sieve || cfg.sieve[d.params.rule.id] !== rule || trg.isConnected === false) return;
                            if (cfg.tls.sieveCacheRes && !d.params.rule.skip_resolve && media && typeof d.cache_url === "string") {
                                Port.send({cmd: "resolve_cache", url: d.cache_url, cache_revision: d.cache_revision, cache: JSON.stringify(media), rule_id: d.params.rule.id});
                            }
                            PVI.resolving[d.id] = trg;
                            return PVI.onMessage(Object.assign({}, d, {m: media, cache: true}));
                        }).catch(function (error) {
                            if (PVI.diagV2.active) PVI.diagV2.asyncEnd(trg);
                            console.warn(app.name + ": asynchronous media resolver failed: " + error.message);
                            if (!d.return_url && cfg && cfg.sieve && cfg.sieve[d.params.rule.id] === rule && trg === PVI.TRG) PVI.show("R_res");
                        });
                        return d.return_url ? completion : null;
                    }

                    if (d.params.url) {
                        d.params.url = d.params.url.join("");
                    }

                    if (
                        cfg.tls.sieveCacheRes &&
                        !d.params.rule.skip_resolve &&
                        d.m &&
                        typeof d.cache_url === "string"
                    ) {
                        Port.send({
                            cmd: "resolve_cache",
                            url: d.cache_url,
                            cache_revision: d.cache_revision,
                            cache: JSON.stringify(d.m),
                            rule_id: d.params.rule.id,
                        });
                    }
                }

                if (d.m && !Array.isArray(d.m) && typeof d.m === "object") {
                    if (d.m[""]) {
                        if (typeof d.m.idx === "number") {
                            d.idx = d.m.idx + 1;
                        }

                        d.m = d.m[""];
                    } else if (typeof d.m.loop === "string") {
                        d.loop = true;
                        d.m = d.m.loop;
                    }
                }

                if (Array.isArray(d.m)) {
                    if (d.m.length) {
                        if (Array.isArray(d.m[0])) {
                            // if the entry has an array with only one URL, then change the array to a string URL
                            d.m.forEach(function (el) {
                                if (
                                    Array.isArray(el[0]) &&
                                    el[0].length === 1
                                ) {
                                    el[0] = el[0][0];
                                }
                            });

                            if (d.m.length > 1) {
                                trg.IMGS_album = d.params.url;

                                if (PVI.stack[d.params.url]) {
                                    d.m = PVI.stack[d.params.url];
                                    d.m = d.m[d.m[0]];
                                } else {
                                    PVI.createCAP();
                                    d.idx =
                                        Math.max(
                                            1,
                                            Math.min(d.idx, d.m.length)
                                        ) || 1;
                                    d.m.unshift(d.idx);
                                    PVI.stack[d.params.url] = d.m;
                                    d.m = d.m[d.idx];
                                    d.idx += "";
                                }
                            } else {
                                d.m = d.m[0];
                            }
                        }

                        if (cfg.hz.capText && d.m[0]) {
                            if (d.m[1]) {
                                PVI.prepareCaption(trg, d.m[1]);
                            } else if (cfg.hz.capLinkText && trg.IMGS_caption) {
                                d.m[1] = trg.IMGS_caption;
                            }
                        }

                        d.m = d.m[0];
                    } else {
                        d.m = null;
                    }
                } else if (typeof d.m !== "object" && typeof d.m !== "string") {
                    d.m = false;
                }

                // Intercept only the verified community streaming handoff, before
                // the [Extension] resolver installs its remote player and hooks.
                if (d.m === "imagus://extension" && trg === PVI.TRG &&
                    !d.return_url && !trg.IMGS_album && !PVI.EXTENSION &&
                    typeof ImagusManagedVideo !== "undefined") {
                    var managed = ImagusManagedVideo.communitySource(d.m,trg.IMGS_ext_data,doc);
                    if (managed) {
                        delete trg.IMGS_ext_data;
                        delete trg.IMGS_ext_from_url;
                        delete trg.IMGS_ext;
                        PVI.prepareCaption(trg,managed.caption);
                        d.m = managed.src;
                        d.noloop = true;
                    }
                }

                if (d.m) {
                    if (
                        !d.noloop &&
                        !trg.IMGS_album &&
                        typeof d.m === "string" &&
                        (d.loop ||
                            (rule.loop &&
                                rule.loop &
                                    (d.params.rule.loop_param === "img"
                                        ? 2
                                        : 1)))
                    ) {
                        d.m = PVI.find({ href: d.m, IMGS_TRG: trg });

                        if (d.m === null || d.m === 1) {
                            return d.m;
                        } else if (d.m === false) {
                            if (!d.return_url) {
                                PVI.show("R_res");
                            }

                            return d.m;
                        }
                    }

                    if (d.return_url) {
                        return d.m;
                    }

                    if (trg === PVI.TRG) {
                        if (trg.IMGS_album) {
                            PVI.album(d.idx || "1");
                        } else {
                            PVI.set(d.m);
                        }
                    } else {
                        if (cfg.hz.preload > 1 || PVI.preloading) {
                            PVI._preload(d.m);
                        }

                        trg.IMGS_c_resolved = d.m;
                    }
                } else if (d.return_url) {
                    delete PVI.TRG.IMGS_c_resolved;
                    return d.m;
                } else if (trg === PVI.TRG) {
                    if (trg.IMGS_fallback_zoom) {
                        PVI.set(trg.IMGS_fallback_zoom);
                        delete trg.IMGS_fallback_zoom;
                        return;
                    }

                    // false says explicitly that the loader must be hidden
                    if (d.m === false) {
                        // TODO: test in full-zoom
                        PVI.m_over({ relatedTarget: trg });
                        trg.IMGS_c = true;
                        delete trg.IMGS_c_resolved;
                    } else {
                        PVI.show("R_res");
                    }
                }
            } else if (d.cmd === "toggle" || d.cmd === "preload") {
                win.top.postMessage({ vdfDpshPtdhhd: d.cmd }, "*");
            } else if (d.cmd === "hello") {
                var e = !!PVI.DIV;
                PVI.init(null, true);
                PVI.init(d);

                if (e) {
                    PVI.create();
                }
            }
        },
        enable: function (e) {
            if (e.repeat) return;
            var keywos = parseHotkey(e, cfg.numpad).replace("Shift+", "");
            if (keywos === cfg.key && e.shiftKey) {
                var grants = cfg.grants || [];
                grants = grants.filter((e) => e.url !== location.hostname);
                grants.push({ op: "~", url: location.hostname });
                Port.send({
                    cmd: "savePrefs",
                    prefs: { grants: grants },
                });
                setTimeout(() => {
                    Port.send({ cmd: "hello" });
                }, 1000);
            }
        },
        init: function (e, deinit) {
            if (!deinit && !e) {
                e = { allow: true, prefs: cfg };
            }

            if (deinit) {
                PVI.pins.slice().forEach(PVI.removePinnedCard);
                try {
                    PVI.reset();
                } catch (ex) {}
                PVI.preload(false);
                PVI.state = 0;

                if (!PVI.iFrame) {
                    win.removeEventListener("resize", PVI.onWinResize, true);
                }

                if (PVI.DIV) {
                    try {
                        // Clean up event listeners to prevent memory leaks
                        PVI.DIV.removeEventListener("mousemove", handleDivEvents, false);
                        PVI.DIV.removeEventListener("mouseout", handleDivEvents, false);
                        PVI.DIV.removeEventListener("dragstart", handleDivEvents, true);
                        doc.documentElement.removeChild(PVI.DIV);
                        doc.documentElement.removeChild(PVI.LDR);
                    } catch (ex) {}
                    PVI.BOX =
                        PVI.DIV =
                        PVI.CNT =
                        PVI.VID =
                        PVI.IMG =
                        PVI.CAP =
                        PVI.TRG =
                        PVI.interlacer =
                            null;
                    PVI.CTL = PVI.CTL_INFO = PVI.CTL_GALLERY = PVI.CTL_THUMBS = PVI.CTL_ACTIONS = PVI.CTL_ACTION_TOGGLE = PVI.CTL_ACTION_WRAP = PVI.CTL_ACTION_CHEVRON = null;
                    PVI._actionsExpanded = false;
                }

                PVI.lastScrollTRG = null;
            } else {
                if (e.allow) {
                    if (!e) {
                        PVI.initOnMouseMoveEnd();
                        return;
                    }

                    cfg = e.prefs;
                    PVI.updateLoaderStateColors();

                    if (
                        cfg &&
                        !cfg.hz.deactivate &&
                        cfg.hz.actTrigger === "0"
                    ) {
                        cfg = null;
                    }

                    if (!cfg) {
                        PVI.initOnMouseMoveEnd();
                        PVI.init(null, true);
                        return;
                    }

                    if (!Array.isArray(cfg.sieve)) {
                        PVI.sievePending = true;
                        PVI.sieveRequestPending = false;
                        if (
                            PVI.isLikelyMediaTarget(
                                PVI.capturedMoveEvent &&
                                    PVI.capturedMoveEvent.target
                            )
                        ) {
                            PVI.requestSieve();
                        }
                        return;
                    }

                    PVI.sievePending = false;
                    PVI.sieveRequestPending = false;

                    PVI.freeze = !cfg.hz.deactivate;
                    cfg._freezeTriggerEventKey =
                        cfg.hz.actTrigger.toLowerCase() + "Key";
                    PVI.convertSieveRegexes();

                    var pageLoaded = function () {
                        doc.removeEventListener("DOMContentLoaded", pageLoaded);

                        if (doc.body) {
                            doc.body.IMGS_c = true;
                        }

                        if (cfg.hz.preload === 3) {
                            PVI.preload();
                        }
                    };

                    if (doc.readyState === "loading") {
                        doc.addEventListener("DOMContentLoaded", pageLoaded);
                    } else {
                        pageLoaded();
                    }
                } else {
                    PVI.initOnMouseMoveEnd();
                    cfg = e.prefs;
                    PVI.updateLoaderStateColors();
                    win.addEventListener("keydown", PVI.enable);

                    Port.listen(PVI.onMessage);
                    return;
                }

                viewportDimensions();
                Port.listen(PVI.onMessage);
                platform.onkeydown = PVI.key_action;
                platform.onmessage = PVI.winOnMessage;
            }

            e = (deinit ? "remove" : "add") + "EventListener";
            // scroller must be on a parent of wheeler
            doc[e](platform.wheel, PVI.scroller, {
                capture: true,
                passive: true,
            });
            doc.documentElement[e]("mouseleave", PVI.m_leave, false);
            doc[e]("visibilitychange", PVI.onVisibilityChange, true);
            win[e]("contextmenu", onContextMenu, true);
            win[e]("mouseover", PVI.m_over, true);
            win[e]("mousedown", onMouseDown, true);
            win[e]("mouseup", releaseFreeze, true);
            win[e]("dragend", releaseFreeze, true);
            // doesn't fire on document in Firefox and on window in Chrome

            try {
                if (!deinit && win.sessionStorage.IMGS_suspend === "1") {
                    PVI.toggle(true);
                }
            } catch (ex) {}

            PVI.initOnMouseMoveEnd(!!PVI.capturedMoveEvent);

            if (!win.MutationObserver) {
                PVI.attrObserver = null;
                return;
            }

            PVI.onAttrChange = null;

            if (PVI.mutObserver) {
                PVI.mutObserver.disconnect();
                PVI.mutObserver = null;
            }

            if (deinit) {
                win.removeEventListener("keydown", PVI.enable);
                return;
            }

            PVI.mutObserver = new win.MutationObserver(function (muts) {
                var i = muts.length;

                while (i--) {
                    var m = muts[i];
                    var trg = m.target;
                    var attr = m.attributeName;

                    notTRG: if (trg !== PVI.TRG) {
                        if (PVI.TRG) {
                            if (
                                trg.contains(PVI.TRG) ||
                                PVI.TRG.contains(trg)
                            ) {
                                break notTRG;
                            }
                        }

                        PVI.attrObserver(trg, attr === "style", m.oldValue);
                        continue;
                    }

                    if (attr === "title" || attr === "alt") {
                        if (trg[attr] === "") {
                            continue;
                        }
                    } else if (attr === "style") {
                        var bgImg = trg.style.backgroundImage;

                        if (!bgImg) {
                            continue;
                        }

                        if (m.oldValue.indexOf(bgImg) !== -1) {
                            continue;
                        }
                    }

                    PVI.nodeToReset = trg;
                }
            });

            PVI.mutObserverConf = {
                attributes: true,
                attributeOldValue: true,
                attributeFilter: ["href", "src", "style", "alt", "title"],
            };
        },
        _: function (varName) {
            var value;
            var evName = Math.random().toString(36).slice(2);
            var callback = function (e) {
                this.removeEventListener(e.type, callback);
                value = e.detail;
            };
            win.addEventListener(evName, callback);
            var script = doc.createElement("script");
            script.textContent =
                "dispatchEvent(new CustomEvent('" +
                evName +
                "', {" +
                "bubbles: false, detail: window['" +
                varName +
                "']}" +
                "))";
            doc.body.appendChild(script).parentNode.removeChild(script);
            return value;
        },
    };

    PVI.getPerfSnapshot = function () {
        var perf = PVI.perf;
        return {
            enabled: perf.enabled,
            findCalls: perf.findCalls,
            avgFindMs: perf.findCalls
                ? Number((perf.findTotalMs / perf.findCalls).toFixed(3))
                : 0,
            maxFindMs: Number(perf.findMaxMs.toFixed(3)),
            ruleCandidateLookups: perf.ruleCandidateLookups,
            ruleCandidateCacheHits: perf.ruleCandidateCacheHits,
            ruleCandidateRules: perf.ruleCandidateRules,
            ruleCandidateCacheSize: PVI.ruleCandidateCache.size,
            preloadBatches: perf.preloadBatches,
            preloadNodes: perf.preloadNodes,
            avgPreloadScanMs: perf.preloadBatches
                ? Number(
                      (perf.preloadScanTotalMs / perf.preloadBatches).toFixed(3)
                  )
                : 0,
            preloadUrlCacheSize: PVI.preloadUrlCache.size,
        };
    };

    var originalFind = PVI.find;
    PVI.find = function () {
        if (!PVI.perf.enabled && !PVI.diagV2.active) {
            return originalFind.apply(PVI, arguments);
        }
        var started = win.performance.now();
        try {
            return originalFind.apply(PVI, arguments);
        } finally {
            var elapsed = win.performance.now() - started;
            if (PVI.perf.enabled) {
                PVI.perf.findCalls++;
                PVI.perf.findTotalMs += elapsed;
                PVI.perf.findMaxMs = Math.max(PVI.perf.findMaxMs, elapsed);
            }
            PVI.diagV2.find(elapsed);
        }
    };

    // Diagnostic System v2.2: opt-in resolver-path and preview-stage timings.
    // Timings are observational only: no media decisions or timers are modified.
    PVI.diagV2 = (function () {
        var active = false, since = 0, counters, pending = null, hover = null;
        var lastCompleted = null, lastVisibleContext = null, recent = [], serial = 0;
        var slowThresholdMs = 500, mode = "baseline", universalPaths, mediaStats, hoverClasses;
        var hoverExperiments, mediaSizeBuckets, mediaBucketTimings, cancellationAudit, hoverSwitchAudit, idleOverride = false;
        var stages = ["hoverToLoad", "loadToSet", "setToReady", "readyToVisible", "loadToVisible", "hoverToVisible"];
        function now() { return win.performance.now(); }
        function empty() {
            var o = { hoverEvents: 0, matchedHoverEvents: 0, previewAttempts: 0,
                visiblePreviews: 0, cancelled: 0, replaced: 0, hidden: 0,
                failed: 0, findCalls: 0, findTotalMs: 0, findMaxMs: 0,
                stages: {} };
            stages.forEach(function (k) { o.stages[k] = { samples: 0, totalMs: 0, maxMs: 0, lastMs: 0 }; });
            return o;
        }
        function emptyUniversalPaths() {
            var result = {};
            ["directOrCached", "localSieve", "backgroundSieve", "other"].forEach(function (key) {
                result[key] = { previews: 0, hoverSamples: 0, hoverTotalMs: 0,
                    hoverMaxMs: 0, resolveSamples: 0, resolveTotalMs: 0,
                    resolveMaxMs: 0, slowResolutions: 0 };
            });
            return result;
        }
        // Media Load Profiler v1: capture-only, no fetching, no changes to quality.
        function mediaProfile() {
            var el = PVI.CNT;
            var kind = el === PVI.IMG ? "image" : el === PVI.VID ? "video" : "other";
            var width = kind === "image" ? el.naturalWidth : kind === "video" ? el.videoWidth : 0;
            var height = kind === "image" ? el.naturalHeight : kind === "video" ? el.videoHeight : 0;
            var result = { kind: kind,
                width: Number.isFinite(width) && width > 0 ? width : null,
                height: Number.isFinite(height) && height > 0 ? height : null,
                resourceTiming: "unavailable", transferBytes: null,
                encodedBodyBytes: null, resourceDurationMs: null,
                timingRelation: "unknown" };
            // Exact-media lookup only. Never enumerate or export resource names/URLs.
            // Cross-origin PerformanceResourceTiming sizes may be hidden or zero.
            if (kind === "other") return result;
            var source = kind === "image" ? el.currentSrc || el.src : el.currentSrc || el.src;
            if (typeof source !== "string" || !/^https?:\/\//i.test(source)) return result;
            try {
                var entries = win.performance.getEntriesByName(source, "resource");
                if (!entries || !entries.length) return result;
                var entry = entries[entries.length - 1];
                result.resourceTiming = "observed";
                // Entries can predate the preview because images may be cached or prefetched.
                // Only classify chronology; do not attribute their size/duration to this hover.
                if (Number.isFinite(entry.responseEnd) && Number.isFinite(entry.startTime)) {
                    var observedNow = win.performance.now();
                    if (entry.responseEnd <= observedNow && entry.responseEnd >= observedNow - 1500)
                        result.timingRelation = "recentlyCompleted";
                    else if (entry.responseEnd < observedNow - 1500)
                        result.timingRelation = "earlierOrCached";
                }
                if (Number.isFinite(entry.duration) && entry.duration >= 0)
                    result.resourceDurationMs = Number(entry.duration.toFixed(2));
                // A zero size is ambiguous: cache hit, TAO redaction, or no transfer.
                if (Number.isFinite(entry.transferSize) && entry.transferSize > 0)
                    result.transferBytes = entry.transferSize;
                if (Number.isFinite(entry.encodedBodySize) && entry.encodedBodySize > 0)
                    result.encodedBodyBytes = entry.encodedBodySize;
            } catch (e) { result.resourceTiming = "unavailable"; }
            return result;
        }
        function emptyBucketTimings() {
            var o = {};
            ["under1MP", "1to4MP", "4to12MP", "12MPPlus"].forEach(function (k) {
                o[k] = { samples: 0, readySamples: 0, readyTotalMs: 0,
                    loadSamples: 0, loadTotalMs: 0, maxReadyMs: 0,
                    freshSamples: 0, freshReadyTotalMs: 0, immediateSamples: 0,
                    freshReadySamples: 0, timingObserved: 0,
                    freshReadyBands: [0, 0, 0, 0, 0, 0], freshReadyOver1000Ms: 0 };
            });
            return o;
        }
        function bucketForDimensions(profile) {
            if (!profile || profile.kind !== "image" || !profile.width || !profile.height) return null;
            var mp = profile.width * profile.height / 1000000;
            return mp < 1 ? "under1MP" : mp < 4 ? "1to4MP" : mp < 12 ? "4to12MP" : "12MPPlus";
        }
        function updateBucketTiming(profile, result) {
            var bucket = bucketForDimensions(profile);
            if (!bucket) return;
            var stat = mediaBucketTimings[bucket];
            stat.samples++;
            if (profile.resourceTiming === "observed") stat.timingObserved++;
            if (result.hoverClass === "fresh") {
                stat.freshSamples++;
                if (typeof result.setToReadyMs === "number") {
                    stat.freshReadySamples++; stat.freshReadyTotalMs += result.setToReadyMs;
                    var t = result.setToReadyMs;
                    var index = t < 100 ? 0 : t < 250 ? 1 : t < 500 ? 2 : t < 1000 ? 3 : t < 2000 ? 4 : 5;
                    stat.freshReadyBands[index]++;
                    if (t >= 1000) stat.freshReadyOver1000Ms++;
                }
            } else stat.immediateSamples++;
            if (typeof result.setToReadyMs === "number") {
                stat.readySamples++; stat.readyTotalMs += result.setToReadyMs;
                stat.maxReadyMs = Math.max(stat.maxReadyMs, result.setToReadyMs);
            }
            if (typeof result.loadToVisibleMs === "number") {
                stat.loadSamples++; stat.loadTotalMs += result.loadToVisibleMs;
            }
        }
        function bucketTimingSnapshot() {
            var result = {};
            Object.keys(mediaBucketTimings).forEach(function (k) {
                var v = mediaBucketTimings[k];
                result[k] = { previews: v.samples, readySamples: v.readySamples,
                    avgSetToReadyMs: v.readySamples ? Number((v.readyTotalMs / v.readySamples).toFixed(2)) : null,
                    maxSetToReadyMs: v.readySamples ? Number(v.maxReadyMs.toFixed(2)) : null,
                    freshSamples: v.freshSamples, freshReadySamples: v.freshReadySamples,
                    freshWithoutReadySamples: v.freshSamples - v.freshReadySamples,
                    immediateOrUnmatchedSamples: v.immediateSamples,
                    avgFreshSetToReadyMs: v.freshReadySamples ? Number((v.freshReadyTotalMs / v.freshReadySamples).toFixed(2)) : null,
                    resourceTimingObserved: v.timingObserved,
                    freshReadyHistogramMs: { under100: v.freshReadyBands[0], from100To249: v.freshReadyBands[1],
                        from250To499: v.freshReadyBands[2], from500To999: v.freshReadyBands[3],
                        from1000To1999: v.freshReadyBands[4], atLeast2000: v.freshReadyBands[5] },
                    freshReadyOver1000Ms: v.freshReadyOver1000Ms,
                    freshReadyAtLeast500Ms: v.freshReadyBands[3] + v.freshReadyBands[4] + v.freshReadyBands[5],
                    freshReadyAtLeast500Pct: v.freshReadySamples ? Number((100 * (v.freshReadyBands[3] + v.freshReadyBands[4] + v.freshReadyBands[5]) / v.freshReadySamples).toFixed(2)) : null,
                    loadSamples: v.loadSamples,
                    avgLoadToVisibleMs: v.loadSamples ? Number((v.loadTotalMs / v.loadSamples).toFixed(2)) : null };
            });
            return result;
        }
        // A bounded, non-identifying proxy for navigation across preview candidates.
        // It measures target switches, not user intent or accidental preview creation.
        function emptyHoverSwitchAudit() {
            return { scope: "currentFrameCapture", classification: "targetSwitchTimingProxyNotIntent",
                switches: 0, under150Ms: 0, from150To499Ms: 0, atLeast500Ms: 0,
                unmatchedOrUnmeasured: 0, pendingAtSwitch: 0 };
        }
        function recordHoverSwitch(previous, target) {
            if (!previous || previous.target === target) return;
            var elapsed = now() - previous.at;
            hoverSwitchAudit.switches++;
            if (pending) hoverSwitchAudit.pendingAtSwitch++;
            if (!Number.isFinite(elapsed) || elapsed < 0) hoverSwitchAudit.unmatchedOrUnmeasured++;
            else if (elapsed < 150) hoverSwitchAudit.under150Ms++;
            else if (elapsed < 500) hoverSwitchAudit.from150To499Ms++;
            else hoverSwitchAudit.atLeast500Ms++;
        }
        function emptyCancellationAudit() {
            return { scope: "currentFrameCapture", classification: "diagnosticProxyNotIntent",
                byReason: { replaced: 0, hidden: 0, reset: 0, failed: 0, other: 0 },
                byStage: { resolvingOrSetup: 0, mediaLoadingOrWaiting: 0, readyAwaitingDisplay: 0 },
                afterLoadMs: { under150: 0, from150To499: 0, atLeast500: 0 },
                afterHoverMs: { observed: 0, under150: 0, from150To499: 0, atLeast500: 0 },
                mediaTypeAtCancel: { image: 0, video: 0, otherOrUnknown: 0 } };
        }
        function recordCancellation(p, reason) {
            if (!p) return;
            var a = cancellationAudit;
            a.byReason[Object.prototype.hasOwnProperty.call(a.byReason, reason) ? reason : "other"]++;
            a.byStage[p.readyAt !== null ? "readyAwaitingDisplay" :
                p.setAt !== null ? "mediaLoadingOrWaiting" : "resolvingOrSetup"]++;
            var elapsed = Math.max(0, now() - p.loadAt);
            var band = elapsed < 150 ? "under150" : elapsed < 500 ? "from150To499" : "atLeast500";
            a.afterLoadMs[band]++;
            if (p.hoverAt !== null) {
                a.afterHoverMs.observed++;
                elapsed = Math.max(0, now() - p.hoverAt);
                band = elapsed < 150 ? "under150" : elapsed < 500 ? "from150To499" : "atLeast500";
                a.afterHoverMs[band]++;
            }
            // PVI.CNT may refer to a following preview; label as approximate.
            var kind = PVI.CNT === PVI.IMG ? "image" : PVI.CNT === PVI.VID ? "video" : "otherOrUnknown";
            a.mediaTypeAtCancel[kind]++;
        }
        function emptyMediaStats() {
            return { image: { count: 0, dimensionsKnown: 0, megapixelsTotal: 0,
                    timingObserved: 0, transferKnown: 0, transferBytesTotal: 0 },
                video: { count: 0, dimensionsKnown: 0, megapixelsTotal: 0,
                    timingObserved: 0, transferKnown: 0, transferBytesTotal: 0 },
                other: { count: 0 } };
        }
        function updateMediaStats(profile) {
            var stat = mediaStats[profile.kind] || mediaStats.other;
            stat.count++;
            if (profile.kind === "other") return;
            if (profile.width && profile.height) {
                stat.dimensionsKnown++;
                var pixels = profile.width * profile.height / 1000000;
                stat.megapixelsTotal += pixels;
                if (profile.kind === "image") {
                    var bucket = pixels < 1 ? "under1MP" : pixels < 4 ? "1to4MP" :
                        pixels < 12 ? "4to12MP" : "12MPPlus";
                    mediaSizeBuckets[bucket]++;
                }
            }
            if (profile.resourceTiming === "observed") stat.timingObserved++;
            if (profile.transferBytes !== null) {
                stat.transferKnown++;
                stat.transferBytesTotal += profile.transferBytes;
            }
        }
        function mediaSnapshot() {
            var result = {};
            ["image", "video"].forEach(function (key) {
                var p = mediaStats[key];
                result[key] = { previews: p.count, dimensionsKnown: p.dimensionsKnown,
                    avgMegapixels: p.dimensionsKnown ? Number((p.megapixelsTotal / p.dimensionsKnown).toFixed(2)) : null,
                    resourceTimingObserved: p.timingObserved,
                    transferSamples: p.transferKnown,
                    avgTransferBytes: p.transferKnown ? Math.round(p.transferBytesTotal / p.transferKnown) : null };
            });
            result.other = { previews: mediaStats.other.count };
            return { scope: "currentFrameCapture", sizeUnits: "bytes",
                zeroByteSizesTreatedAsUnknown: true, noExtraRequests: true,
                categories: result, imageResolutionBuckets: Object.assign({}, mediaSizeBuckets),
                imageBucketTimings: bucketTimingSnapshot(),
                cancellationAudit: JSON.parse(JSON.stringify(cancellationAudit)),
                hoverSwitchAudit: Object.assign({}, hoverSwitchAudit),
                resourceTimingCaveat: "Entries may be earlier downloads or cached; timing and bytes are not attributed to a specific hover.",
                hoverExperiment: { mode: mode, idleOverrideEnabled: idleOverride, idleDelayConfigured: !!cfg.hz.delayOnIdle,
                    eligible: hoverExperiments.eligible,
                    shortened: hoverExperiments.shortened,
                    configuredDelayTotalMs: hoverExperiments.configuredDelayTotalMs,
                    appliedDelayTotalMs: hoverExperiments.appliedDelayTotalMs,
                    observed: hoverExperiments.observed,
                    excluded: Object.assign({}, hoverExperiments.excluded),
                    noShorteningNeeded: hoverExperiments.noShorteningNeeded },
                hoverTiming: {
                    fresh: { count: hoverClasses.fresh.count,
                        avgMs: hoverClasses.fresh.count ? Number((hoverClasses.fresh.total / hoverClasses.fresh.count).toFixed(2)) : null },
                    immediateOrUnmatched: { count: hoverClasses.immediateOrUnmatched.count }
                } };
        }
        function updateUniversalPath(result) {
            // Capture-only, site-neutral aggregate. Do not retain targets or media URLs.
            var path = result.resolution.path;
            var stat = universalPaths[path] || universalPaths.other;
            stat.previews++;
            if (typeof result.hoverToVisibleMs === "number") {
                stat.hoverSamples++;
                stat.hoverTotalMs += result.hoverToVisibleMs;
                stat.hoverMaxMs = Math.max(stat.hoverMaxMs, result.hoverToVisibleMs);
            }
            if (typeof result.loadToSetMs === "number") {
                stat.resolveSamples++;
                stat.resolveTotalMs += result.loadToSetMs;
                stat.resolveMaxMs = Math.max(stat.resolveMaxMs, result.loadToSetMs);
                if (result.loadToSetMs >= slowThresholdMs) stat.slowResolutions++;
            }
        }
        function universalSnapshot() {
            var result = {};
            Object.keys(universalPaths).forEach(function (key) {
                var p = universalPaths[key];
                result[key] = { previews: p.previews, hoverSamples: p.hoverSamples,
                    avgHoverToVisibleMs: p.hoverSamples ? Number((p.hoverTotalMs / p.hoverSamples).toFixed(2)) : null,
                    maxHoverToVisibleMs: p.hoverSamples ? Number(p.hoverMaxMs.toFixed(2)) : null,
                    resolveSamples: p.resolveSamples,
                    avgLoadToSetMs: p.resolveSamples ? Number((p.resolveTotalMs / p.resolveSamples).toFixed(2)) : null,
                    maxLoadToSetMs: p.resolveSamples ? Number(p.resolveMaxMs.toFixed(2)) : null,
                    slowResolutions: p.slowResolutions };
            });
            return { scope: "currentFrameCapture", thresholdMs: slowThresholdMs,
                excludesCancelled: true, paths: result };
        }
        counters = empty();
        universalPaths = emptyUniversalPaths();
        mediaStats = emptyMediaStats();
        hoverClasses = { fresh: { count: 0, total: 0 }, immediateOrUnmatched: { count: 0 } };
        hoverExperiments = { eligible: 0, shortened: 0, configuredDelayTotalMs: 0, appliedDelayTotalMs: 0 };
        mediaSizeBuckets = { under1MP: 0, "1to4MP": 0, "4to12MP": 0, "12MPPlus": 0 };
        cancellationAudit = emptyCancellationAudit(); hoverSwitchAudit = emptyHoverSwitchAudit();
        function sample(k, duration, out) {
            if (duration === null || !Number.isFinite(duration) || duration < 0) return;
            duration = Number(duration.toFixed(2));
            var stat = counters.stages[k];
            stat.samples++; stat.totalMs += duration;
            stat.maxMs = Math.max(stat.maxMs, duration);
            stat.lastMs = duration;
            out[k + "Ms"] = duration;
        }
        function discard(reason) {
            if (!pending) return;
            recordCancellation(pending, reason);
            counters.cancelled++;
            if (reason === "replaced") counters.replaced++;
            if (reason === "hidden" || reason === "reset") counters.hidden++;
            if (reason === "failed") counters.failed++;
            pending = null;
        }
        function recordVisible() {
            if (!active || !pending) return;
            var p = pending, visibleAt = now(), result = { attemptId: p.id,
                mediaReadyObserved: p.readyAt !== null,
                mediaSetObserved: p.setAt !== null };
            // Diagnostic v2.4 exports only a bounded rule identifier (not URLs,
            // matching expressions, parameters, or executable rule contents).
            result.resolution = {
                path: p.resolution.path,
                dispatched: p.resolution.sentAt !== null,
                responseObserved: p.resolution.receivedAt !== null,
                cacheResponse: p.resolution.cacheResponse,
                asyncKind: p.resolution.asyncKind,
                ruleId: p.resolution.ruleId,
                ruleKey: p.resolution.ruleKey,
                ruleExecutionMs: p.resolution.ruleExecutionMs
            };
            var r = p.resolution;
            function delta(label, end, begin) {
                if (end !== null && begin !== null && end >= begin)
                    result.resolution[label + "Ms"] = Number((end - begin).toFixed(2));
            }
            delta("loadToResolve", r.beginAt, p.loadAt);
            delta("resolveScheduling", r.sentAt, r.beginAt);
            delta("backgroundWait", r.receivedAt, r.sentAt);
            delta("responseToSet", p.setAt, r.receivedAt);
            delta("responseToRule", r.ruleStartAt, r.receivedAt);
            delta("ruleToSet", p.setAt, r.ruleEndAt);
            delta("asyncWait", r.asyncEndAt, r.asyncBeginAt);
            if (p.setAt !== null && p.setAt - p.loadAt >= slowThresholdMs) {
                result.resolution.slowLoadToSet = true;
            }
            if (p.hoverAt !== null) sample("hoverToLoad", p.loadAt - p.hoverAt, result);
            if (p.setAt !== null) sample("loadToSet", p.setAt - p.loadAt, result);
            if (p.readyAt !== null && p.setAt !== null) sample("setToReady", p.readyAt - p.setAt, result);
            if (p.readyAt !== null) sample("readyToVisible", visibleAt - p.readyAt, result);
            sample("loadToVisible", visibleAt - p.loadAt, result);
            if (p.hoverAt !== null) sample("hoverToVisible", visibleAt - p.hoverAt, result);
            // A zero/unmatched hover is not comparable to a fresh mouse hover.
            result.hoverClass = p.hoverAt !== null && p.loadAt - p.hoverAt >= 5 ? "fresh" : "immediateOrUnmatched";
            if (result.hoverClass === "fresh") {
                hoverClasses.fresh.count++;
                hoverClasses.fresh.total += result.hoverToVisibleMs;
            } else hoverClasses.immediateOrUnmatched.count++;
            result.mediaProfile = mediaProfile();
            updateMediaStats(result.mediaProfile);
            updateBucketTiming(result.mediaProfile, result);
            counters.visiblePreviews++;
            updateUniversalPath(result);
            lastCompleted = result;
            lastVisibleContext = { target: p.target, at: visibleAt, attemptId: p.id,
                hoverAt: p.hoverAt, loadAt: p.loadAt, setAt: p.setAt,
                ruleId: p.resolution.ruleId, ruleKey: p.resolution.ruleKey,
                path: p.resolution.path, asyncKind: p.resolution.asyncKind,
                resolveBeginAt: p.resolution.beginAt, resolveSentAt: p.resolution.sentAt,
                responseAt: p.resolution.receivedAt, asyncEndAt: p.resolution.asyncEndAt };
            recent.push(result);
            if (recent.length > 12) recent.shift();
            pending = null;
            hover = null;
        }
        function beginLoad() {
            if (!active) return;
            // Only record the hover timestamp if the same element is still active.
            var match = hover && hover.target === PVI.TRG ? hover.at : null;
            if (pending) discard("replaced");
            pending = { id: ++serial, target: PVI.TRG, loadAt: now(),
                hoverAt: match, setAt: null, readyAt: null,
                resolution: { path: "directOrCached", beginAt: null, sentAt: null,
                    receivedAt: null, cacheResponse: false, asyncKind: null, ruleId: null, ruleKey: null,
                    ruleExecutionMs: null, ruleStartAt: null, ruleEndAt: null,
                    asyncBeginAt: null, asyncEndAt: null } };
            counters.previewAttempts++;
            hover = null;
        }
        function stageSnapshot(k) {
            var st = counters.stages[k];
            return { samples: st.samples,
                avgMs: st.samples ? Number((st.totalMs / st.samples).toFixed(2)) : 0,
                maxMs: Number(st.maxMs.toFixed(2)), lastMs: Number(st.lastMs.toFixed(2)) };
        }
        return {
            get active() { return active; },
            get fastResolver() { return mode === "fast" || mode === "hoverBalanced" || mode === "hoverResponsive"; },
            get adaptiveHoverActive() { return active && mode === "hoverAdaptive"; },
            get idleOverrideActive() { return active && idleOverride && (mode === "hoverBalanced" || mode === "hoverResponsive"); },
            hoverDelayFor: function (configuredMs, reason) {
                if (!active) return configuredMs;
                hoverExperiments.observed++;
                reason = reason || "unknown";
                if (reason !== "ordinary") {
                    hoverExperiments.excluded[reason] = (hoverExperiments.excluded[reason] || 0) + 1;
                    return configuredMs;
                }
                if (mode !== "hoverBalanced" && mode !== "hoverResponsive" && mode !== "hoverAdaptive") {
                    hoverExperiments.excluded.modeNotExperimental++;
                    return configuredMs;
                }
                hoverExperiments.eligible++;
                var cap = mode === "hoverAdaptive" ? 250 : (mode === "hoverBalanced" ? 250 : 150);
                if (mode === "hoverAdaptive" && (!Number.isFinite(configuredMs) || configuredMs < 250 || configuredMs > 700)) return configuredMs;
                var applied = Math.min(configuredMs, cap);
                if (applied < configuredMs) hoverExperiments.shortened++;
                else hoverExperiments.noShorteningNeeded++;
                hoverExperiments.configuredDelayTotalMs += configuredMs;
                hoverExperiments.appliedDelayTotalMs += applied;
                return applied;
            },
            videoHoverTime: function () { return pending && pending.hoverAt !== null ? pending.hoverAt : null; },
            videoContext: function () {
                if (!active || !PVI.TRG) return null;
                var p = pending && pending.target === PVI.TRG ? pending : null;
                var c = p ? { target: p.target, attemptId: p.id, hoverAt: p.hoverAt,
                    loadAt: p.loadAt, setAt: p.setAt, ruleId: p.resolution.ruleId,
                    ruleKey: p.resolution.ruleKey, path: p.resolution.path,
                    asyncKind: p.resolution.asyncKind,
                    resolveBeginAt: p.resolution.beginAt, resolveSentAt: p.resolution.sentAt,
                    responseAt: p.resolution.receivedAt, asyncEndAt: p.resolution.asyncEndAt } :
                    (lastVisibleContext && lastVisibleContext.target === PVI.TRG &&
                     now() - lastVisibleContext.at < 5000 ? lastVisibleContext : null);
                if (!c) return null;
                // Never include target elements, URLs, or request parameters in exports.
                return { previewAttemptId: c.attemptId, hoverAt: c.hoverAt,
                    loadAt: c.loadAt, setAt: c.setAt, ruleId: c.ruleId,
                    ruleKey: c.ruleKey, path: c.path, asyncKind: c.asyncKind,
                    resolveBeginAt: c.resolveBeginAt, resolveSentAt: c.resolveSentAt,
                    responseAt: c.responseAt, asyncEndAt: c.asyncEndAt };
            },
            start: function (requestedMode, requestedIdleOverride) {
                idleOverride = requestedIdleOverride === true;
                mode = ["fast", "hoverBalanced", "hoverResponsive", "hoverAdaptive"].indexOf(requestedMode) >= 0 ? requestedMode : "baseline";
                counters = empty(); universalPaths = emptyUniversalPaths(); mediaStats = emptyMediaStats(); hoverClasses = { fresh: { count: 0, total: 0 }, immediateOrUnmatched: { count: 0 } }; hoverExperiments = { observed: 0, eligible: 0, shortened: 0, noShorteningNeeded: 0, configuredDelayTotalMs: 0, appliedDelayTotalMs: 0, excluded: { modeNotExperimental: 0, specialTransition: 0, idleDelayConfigured: 0, shortOrInvalidDelay: 0, longCustomDelay: 0, unknown: 0 } }; mediaSizeBuckets = { under1MP: 0, "1to4MP": 0, "4to12MP": 0, "12MPPlus": 0 }; mediaBucketTimings = emptyBucketTimings(); cancellationAudit = emptyCancellationAudit(); hoverSwitchAudit = emptyHoverSwitchAudit(); since = Date.now(); pending = null;
                hover = null; recent = []; lastCompleted = null; lastVisibleContext = null; active = true;
                if (PVI.videoDiag) { PVI.videoDiag.start(); PVI.videoDiag.attach(); }
            },
            stop: function () { if (active) discard("reset"); if (PVI.videoDiag) PVI.videoDiag.stop(); active = false; hover = null; mode = "baseline"; idleOverride = false; },
            reset: function () {
                counters = empty(); universalPaths = emptyUniversalPaths(); mediaStats = emptyMediaStats(); hoverClasses = { fresh: { count: 0, total: 0 }, immediateOrUnmatched: { count: 0 } }; hoverExperiments = { observed: 0, eligible: 0, shortened: 0, noShorteningNeeded: 0, configuredDelayTotalMs: 0, appliedDelayTotalMs: 0, excluded: { modeNotExperimental: 0, specialTransition: 0, idleDelayConfigured: 0, shortOrInvalidDelay: 0, longCustomDelay: 0, unknown: 0 } }; mediaSizeBuckets = { under1MP: 0, "1to4MP": 0, "4to12MP": 0, "12MPPlus": 0 }; mediaBucketTimings = emptyBucketTimings(); cancellationAudit = emptyCancellationAudit(); hoverSwitchAudit = emptyHoverSwitchAudit(); since = Date.now(); pending = null;
                hover = null; recent = []; lastCompleted = null; lastVisibleContext = null;
                if (PVI.videoDiag) PVI.videoDiag.reset();
            },
            hoverEvent: function () { if (active) counters.hoverEvents++; },
            hoverMatch: function (target) {
                if (!active || !target) return;
                counters.matchedHoverEvents++;
                recordHoverSwitch(hover, target);
                hover = { target: target, at: now() };
            },
            load: beginLoad,
            resolveBegin: function (target, skip) {
                if (!active || !pending || pending.target !== target) return;
                var r = pending.resolution;
                r.path = skip ? "localSieve" : "backgroundSieve";
                if (r.beginAt === null) r.beginAt = now();
            },
            resolveSent: function (target) {
                if (!active || !pending || pending.target !== target) return;
                pending.resolution.sentAt = now();
            },
            resolveReceived: function (target, message) {
                if (!active || !pending || pending.target !== target) return;
                var r = pending.resolution;
                if (r.receivedAt === null) r.receivedAt = now();
                if (message && message.cache) r.cacheResponse = true;
            },
            ruleIdentity: function (target, ruleId) {
                if (!active || !pending || pending.target !== target) return;
                // Only numeric indices are exported; never serialize arbitrary rule names.
                var id = typeof ruleId === "number" ? ruleId :
                    (typeof ruleId === "string" && /^\d{1,6}$/.test(ruleId) ? Number(ruleId) : null);
                if (Number.isSafeInteger(id) && id >= 0) pending.resolution.ruleId = id;
                if (ruleId !== undefined && ruleId !== null) {
                    // Stable, opaque identifier so string-named Sieve rules can be grouped.
                    // FNV-1a is not cryptographic anonymization; keep exports private.
                    var str = String(ruleId), hash = 2166136261;
                    for (var i = 0; i < str.length; i++) {
                        hash ^= str.charCodeAt(i);
                        hash = Math.imul(hash, 16777619);
                    }
                    pending.resolution.ruleKey = (hash >>> 0).toString(16).padStart(8, "0");
                }
            },
            ruleBegin: function (target, ruleId) {
                if (!active || !pending || pending.target !== target) return;
                this.ruleIdentity(target, ruleId);
                pending.resolution.ruleStartAt = now();
            },
            ruleEnd: function (target) {
                if (!active || !pending || pending.target !== target) return;
                var r = pending.resolution;
                if (r.ruleStartAt === null) return;
                r.ruleEndAt = now();
                r.ruleExecutionMs = Number((r.ruleEndAt - r.ruleStartAt).toFixed(2));
            },
            asyncBegin: function (target, kind) {
                if (!active || !pending || pending.target !== target) return;
                var r = pending.resolution;
                r.asyncKind = kind;
                r.asyncBeginAt = now();
            },
            asyncEnd: function (target) {
                if (!active || !pending || pending.target !== target) return;
                var r = pending.resolution;
                if (r.asyncBeginAt !== null) r.asyncEndAt = now();
            },
            mediaSet: function () {
                if (active && pending && pending.target === PVI.TRG)
                    pending.setAt = now();
            },
            mediaReady: function () {
                if (active && pending && pending.target === PVI.TRG && pending.readyAt === null)
                    pending.readyAt = now();
            },
            visible: recordVisible,
            hide: function () { if (active) { discard("hidden"); hover = null; } },
            clear: function () { if (active) { discard("reset"); hover = null; } },
            find: function (elapsed) {
                if (!active) return;
                counters.findCalls++; counters.findTotalMs += elapsed;
                counters.findMaxMs = Math.max(counters.findMaxMs, elapsed);
            },
            snapshot: function () {
                var lat = counters.stages.loadToVisible;
                var stageData = {};
                stages.forEach(function (k) { stageData[k] = stageSnapshot(k); });
                return {
                    diagnosticVersion: "video-v1.5", universalAuditVersion: "universal-v1.1", mediaProfilerVersion: "media-v1.5", captureEnabled: active,
                    video: PVI.videoDiag ? PVI.videoDiag.snapshot() : null,
                    testMode: active ? mode : "inactive", resolverFastDelayMs: 50,
                    slowLoadToSetThresholdMs: slowThresholdMs,
                    captureSince: since, captureDurationMs: since ? Date.now() - since : 0,
                    documentUrl: win.location.origin + win.location.pathname,
                    pendingPreview: !!pending,
                    pendingAgeMs: pending ? Math.round(now() - pending.loadAt) : 0,
                    pendingStage: pending ? (pending.readyAt !== null ? "readyAwaitingDisplay" :
                        pending.setAt !== null ? "mediaLoadingOrWaiting" : "resolvingOrSetup") : null,
                    hoverEvents: counters.hoverEvents,
                    matchedHoverEvents: counters.matchedHoverEvents,
                    previewAttempts: counters.previewAttempts,
                    visiblePreviews: counters.visiblePreviews,
                    cancelled: counters.cancelled, replaced: counters.replaced,
                    hiddenOrReset: counters.hidden, failed: counters.failed,
                    previewLatencySamples: lat.samples,
                    previewLatencyAvgMs: lat.samples ? Number((lat.totalMs / lat.samples).toFixed(2)) : 0,
                    previewLatencyMaxMs: Number(lat.maxMs.toFixed(2)),
                    previewLatencyLastMs: Number(lat.lastMs.toFixed(2)),
                    stages: stageData,
                    universalAudit: universalSnapshot(),
                    mediaProfiler: mediaSnapshot(),
                    lastCompleted: lastCompleted,
                    recentCompleted: recent.slice(),
                    findCalls: counters.findCalls,
                    avgFindMs: counters.findCalls ? Number((counters.findTotalMs / counters.findCalls).toFixed(3)) : 0,
                    maxFindMs: Number(counters.findMaxMs.toFixed(3)),
                    sieveCandidateLookups: PVI.perf.ruleCandidateLookups,
                    sieveCandidateCacheHits: PVI.perf.ruleCandidateCacheHits,
                    sieveCandidateCacheSize: PVI.ruleCandidateCache.size,
                    sieveCountersCumulative: true
                };
            }
        };
    })();


    // Video Startup Diagnostics v1: passive observers, no playback behavior changes.
    PVI.videoDiag = (function () {
        var enabled = false, since = 0, serial = 0, current = null, completed = [];
        var results = { started: 0, playing: 0, interrupted: 0, errors: 0, waitingEvents: 0, stalledEvents: 0 };
        var stages = ["metadata", "loadedData", "canplay", "playing", "firstFrame"];
        var videoEvents = ["loadstart", "loadedmetadata", "loadeddata", "canplay", "playing", "waiting", "stalled", "error", "emptied"];
        var bound = null;
        // Capture-scoped, bounded identities. Raw URLs and keys never leave the page.
        var seenSources = new Map(), seenMedia = new Map(), sourceCapacity = 64;
        function videoIdentityKey(source) {
            if (!source || typeof source !== 'string' || source === 'about:blank') return null;
            try {
                var parsed = new URL(source);
                if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
                // Reddit's v.redd.it media path identifies the file/quality. Parameters may
                // change between resolutions; preserve exact-URL tracking separately.
                // Do NOT reuse this identity for network fetches, authorization or caching.
                if (parsed.hostname.toLowerCase() === 'v.redd.it' &&
                    /^\/[a-z0-9]+\/[^/]+\.(?:mp4|m3u8)$/i.test(parsed.pathname))
                    return { key: 'redditMediaPath:' + parsed.origin + parsed.pathname, kind: 'redditMediaPath' };
                return { key: 'exactUrl:' + source, kind: 'exactUrl' };
            } catch (_) { return null; }
        }
        // Diagnostic only: recognize protocols without retaining or exporting addresses.
        function sourceType(source) {
            if (typeof source !== 'string' || !source.trim()) return 'missing';
            try {
                var u = new URL(source, win.location.href);
                if (u.protocol === 'blob:') return 'blob';
                if (u.protocol === 'http:') return 'http';
                if (u.protocol === 'https:') return 'https';
                if (u.protocol === 'data:') return 'data';
                return 'other';
            } catch (_) { return 'invalid'; }
        }
        // PVI.SRC is the selected preview input, which may be a string, array,
        // unresolved descriptor, or empty. Inspect only its *shape* and scheme.
        // It is never used to alter repeat identity or playback behavior.
        function previewInputType(value) {
            if (typeof value === 'string') return sourceType(value);
            if (Array.isArray(value)) return 'array';
            if (value === null || value === void 0) return 'missing';
            if (typeof value === 'object') return 'descriptor';
            return 'other';
        }
        // Observation-only identity for *input* references, not player blob URLs.
        // Never use extracted identities to fetch media, remove query params, or bypass auth.
        function pipelineIdentity(value) {
            var source = null;
            if (typeof value === 'string') source = value;
            else if (value && !Array.isArray(value) && typeof value === 'object' && typeof value.URL === 'string') source = value.URL;
            else if (Array.isArray(value) && typeof value[0] === 'string') source = value[0];
            if (!source) return null;
            var direct = videoIdentityKey(source);
            if (direct && direct.kind === 'redditMediaPath') return direct;
            try {
                var parsed = new URL(source);
                if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
                    /^(?:www\.|old\.|new\.)?reddit\.com$/i.test(parsed.hostname)) {
                    var match = /^\/r\/[^/]+\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(parsed.pathname);
                    if (match) return { key: 'redditPost:' + match[1].toLowerCase(), kind: 'redditPost' };
                }
            } catch (_) {}
            // For unknown HTTPS inputs, compare exact URL only. No query stripping.
            return direct;
        }
        var pipeline = null, seenPipeline = new Map();
        function observePipeline(stage, value, target) {
            if (!enabled || !target) return;
            if (stage === 'load' || !pipeline || pipeline.target !== target)
                pipeline = { target: target, loadType: 'missing', setType: 'missing', identity: null };
            if (stage === 'load') pipeline.loadType = previewInputType(value);
            else if (stage === 'set') pipeline.setType = previewInputType(value);
            var identity = pipelineIdentity(value);
            if (identity) pipeline.identity = identity;
        }
        function trackIdentity(map, key) {
            var count = map.get(key) || 0;
            if (map.has(key)) map.delete(key);
            map.set(key, count + 1);
            if (map.size > sourceCapacity) map.delete(map.keys().next().value);
            return count + 1;
        }
        function classifySource(v, el) {
            if (!v || v.sourceOccurrence !== null || !el) return;
            var source = el.currentSrc || el.src;
            v.playerSourceType = sourceType(source);
            if (!source || source === win.location.href) return;
            var identity = videoIdentityKey(source);
            if (!identity) return;
            v.sourceOccurrence = trackIdentity(seenSources, source);
            v.repeatSource = v.sourceOccurrence > 1;
            v.mediaOccurrence = trackIdentity(seenMedia, identity.key);
            v.repeatMedia = v.mediaOccurrence > 1;
            v.identityKind = identity.kind;
        }
        function now() { return win.performance.now(); }
        function zero() { return { started: 0, playing: 0, interrupted: 0, intentionalStops: 0,
            sourceReplaced: 0, errors: 0, waitingEvents: 0, stalledEvents: 0 }; }
        function timeDelta(a, b) { return a !== null && b !== null && b >= a ? Number((b - a).toFixed(2)) : null; }
        function compact(v) {
            var o = { attemptId: v.id, player: v.player, status: v.status, startToPlayingMs: timeDelta(v.beginAt, v.playAt),
                startToFirstFrameMs: timeDelta(v.beginAt, v.firstFrameAt), visibleToPlayingMs: timeDelta(v.visibleAt, v.playAt),
                startupWaitingEvents: v.waitingEvents, stalledEvents: v.stalledEvents, rebufferMs: v.rebufferMs,
                hoverToStartMs: timeDelta(v.hoverAt, v.beginAt),
                hoverToPlayingMs: timeDelta(v.hoverAt, v.playAt),
                previewAttemptId: v.context ? v.context.previewAttemptId : null,
                resolutionPath: v.context ? v.context.path : null,
                sieveRuleId: v.context ? v.context.ruleId : null,
                sieveRuleKey: v.context ? v.context.ruleKey : null,
                resolutionAsyncKind: v.context ? v.context.asyncKind : null,
                resolveToSourceMs: v.context ? timeDelta(v.context.resolveBeginAt, v.beginAt) : null,
                responseToSourceMs: v.context ? timeDelta(v.context.responseAt, v.beginAt) : null,
                mediaSetToSourceMs: v.context ? timeDelta(v.context.setAt, v.beginAt) : null,
                loadToPlayingMs: v.context ? timeDelta(v.context.loadAt, v.playAt) : null,
                cancellationReason: v.cancellationReason || null,
                repeatSource: v.repeatSource, sourceOccurrence: v.sourceOccurrence,
                repeatMedia: v.repeatMedia, mediaOccurrence: v.mediaOccurrence, identityKind: v.identityKind,
                playerSourceType: v.playerSourceType, previewInputType: v.previewInputType,
                pipelineLoadType: v.pipelineLoadType, pipelineSetType: v.pipelineSetType,
                pipelineIdentityKind: v.pipelineIdentityKind, repeatPipeline: v.repeatPipeline,
                pipelineOccurrence: v.pipelineOccurrence,
                loadToSetMs: v.context ? timeDelta(v.context.loadAt, v.context.setAt) : null };
            stages.forEach(function (key) { o['startTo' + key[0].toUpperCase() + key.slice(1) + 'Ms'] = timeDelta(v.beginAt, v[key+'At']); });
            return o;
        }
        function archive(v) {
            if (!v || v.archived) return;
            v.archived = true;
            completed.push(compact(v));
            if (completed.length > 16) completed.shift();
        }
        function finish(reason) {
            if (!current) return;
            if (!current.playAt && current.status !== 'error') {
                current.status = reason;
                current.cancellationReason = reason;
                if (reason === 'previewHidden' || reason === 'captureStopped') results.intentionalStops++;
                else if (reason === 'sourceCleared' || reason === 'replaced') results.sourceReplaced++;
                else results.interrupted++;
            }
            if (current.waitStart !== null) current.rebufferMs += now() - current.waitStart;
            archive(current);
            current = null;
        }
        function begin(player, element) {
            if (!enabled) return;
            if (current && current.element === element && !current.archived) return;
            finish('replaced');
            var t = now();
            var context = PVI.diagV2 && PVI.diagV2.videoContext ? PVI.diagV2.videoContext() : null;
            current = { id: ++serial, player: player, element: element, status: 'loading', beginAt: t,
                context: context, cancellationReason: null,
                hoverAt: context && context.hoverAt !== null ? context.hoverAt : null,
                metadataAt: null, loadedDataAt: null, canplayAt: null, playingAt: null, playAt: null,
                firstFrameAt: null, visibleAt: null, waitingEvents: 0, stalledEvents: 0,
                sourceOccurrence: null, repeatSource: null,
                mediaOccurrence: null, repeatMedia: null, identityKind: null,
                playerSourceType: 'missing', previewInputType: previewInputType(PVI.SRC),
                pipelineLoadType: 'missing', pipelineSetType: 'missing',
                pipelineIdentityKind: null, repeatPipeline: null, pipelineOccurrence: null,
                waitStart: null, rebufferMs: 0, archived: false };
            // Correlate with the last preview pipeline for *this* target, never a prior target.
            if (pipeline && pipeline.target === PVI.TRG) {
                current.pipelineLoadType = pipeline.loadType;
                current.pipelineSetType = pipeline.setType;
                if (pipeline.identity) {
                    current.pipelineIdentityKind = pipeline.identity.kind;
                    current.pipelineOccurrence = trackIdentity(seenPipeline, pipeline.identity.key);
                    current.repeatPipeline = current.pipelineOccurrence > 1;
                }
            }
            // Native begin() runs before src assignment; do not label it with the previous URL.
            if (player !== 'native') classifySource(current, element);
            results.started++;
        }
        function event(e) {
            if (!enabled || !e || !e.target || e.target.tagName !== 'VIDEO') return;
            var el = e.target;
            if (el !== PVI.VID && !(PVI.DIV && PVI.DIV.contains(el))) return;
            var type = e.type;
            if (!current || current.element !== el) {
                if (type !== 'loadstart') return;
                begin(el === PVI.VID ? 'native' : 'embedded', el);
            }
            if (!current || current.element !== el) return;
            var v = current, t = now();
            // Native video sources can be set after nativeStart(); classify when available.
            if (type === 'loadstart' || type === 'loadedmetadata' || type === 'loadeddata' || type === 'playing') {
                v.playerSourceType = sourceType(el.currentSrc || el.src);
                classifySource(v, el);
            }
            if (type === 'loadstart') return;
            if (type === 'loadedmetadata' && v.metadataAt === null) v.metadataAt = t;
            if (type === 'loadeddata' && v.loadedDataAt === null) v.loadedDataAt = t;
            if (type === 'canplay' && v.canplayAt === null) v.canplayAt = t;
            if (type === 'waiting') { v.waitingEvents++; results.waitingEvents++; if (v.waitStart === null) v.waitStart = t; }
            if (type === 'stalled') { v.stalledEvents++; results.stalledEvents++; }
            if (type === 'playing') {
                if (v.waitStart !== null) { v.rebufferMs += t - v.waitStart; v.waitStart = null; }
                if (v.playAt === null) { v.playAt = t; v.playingAt = t; v.status = 'playing'; results.playing++; }
                // HTMLVideoElement.requestVideoFrameCallback measures first decoded frame, if supported.
                if (v.firstFrameAt === null && typeof el.requestVideoFrameCallback === 'function') {
                    var id = v.id;
                    try { el.requestVideoFrameCallback(function () {
                        if (current && current.id === id && current.element === el && current.firstFrameAt === null)
                            current.firstFrameAt = now();
                    }); } catch (_) {}
                }
            }
            if (type === 'error') { results.errors++; v.status = 'error'; finish('error'); }
            if (type === 'emptied' && v.playAt === null) finish('sourceCleared');
        }
        return {
            start: function () { enabled = true; since = Date.now(); serial = 0; current = null; completed = []; seenSources.clear(); seenMedia.clear(); seenPipeline.clear(); pipeline = null; results = zero(); },
            stop: function () { finish('captureStopped'); enabled = false; },
            reset: function () { current = null; completed = []; seenSources.clear(); seenMedia.clear(); seenPipeline.clear(); pipeline = null; results = zero(); since = Date.now(); },
            attach: function () {
                if (!PVI.DIV || !PVI.VID || bound === PVI.DIV) return;
                bound = PVI.DIV;
                videoEvents.forEach(function (name) { bound.addEventListener(name, event, true); });
                // Capture listener on DIV also sees native PVI.VID once appended.
            },
            nativeStart: function () { if (enabled) { this.attach(); begin('native', PVI.VID); } },
            observePipeline: observePipeline,
            visible: function () { if (enabled && current && current.visibleAt === null) current.visibleAt = now(); },
            hide: function () { if (enabled) finish('previewHidden'); },
            snapshot: function () {
                var rows = completed.slice();
                if (current && !current.archived) rows.push(compact(current));
                var played = rows.filter(function (x) { return x.startToPlayingMs !== null; });
                var durations = played.map(function (x) { return x.startToPlayingMs; }).sort(function (a,b) { return a-b; });
                var mean = durations.length ? durations.reduce(function(a,b){return a+b;},0)/durations.length : null;
                var repeatStats = { first: { count: 0, avgMs: null, medianMs: null }, repeat: { count: 0, avgMs: null, medianMs: null }, unknown: { count: 0 } };
                for (var group of ['first', 'repeat']) {
                    var values = rows.filter(function (v) { return v.startToPlayingMs !== null && v.repeatSource !== null && v.repeatSource === (group === 'repeat'); })
                        .map(function (v) { return v.startToPlayingMs; }).sort(function (a,b) { return a-b; });
                    repeatStats[group] = { count: values.length,
                        avgMs: values.length ? Number((values.reduce(function(a,b) { return a+b; }, 0) / values.length).toFixed(2)) : null,
                        medianMs: values.length ? Number((values.length % 2 ? values[(values.length-1)/2] :
                            (values[values.length/2-1] + values[values.length/2])/2).toFixed(2)) : null };
                }
                repeatStats.unknown.count = rows.filter(function(v) { return v.startToPlayingMs !== null && v.repeatSource === null; }).length;
                // Same aggregation shape for stable media identity (not only exact URLs).
                function mediaStats(repeated) {
                    var values = rows.filter(function(v) { return v.startToPlayingMs !== null && v.repeatMedia === repeated; })
                        .map(function(v) { return v.startToPlayingMs; }).sort(function(a,b) { return a-b; });
                    return { count: values.length,
                        avgMs: values.length ? Number((values.reduce(function(a,b){return a+b;},0)/values.length).toFixed(2)) : null,
                        medianMs: values.length ? Number((values.length % 2 ? values[(values.length-1)/2] :
                            (values[values.length/2-1]+values[values.length/2])/2).toFixed(2)) : null };
                }
                // Resolution time is separate from video startup. Only include matched attempts.
                function resolutionStats(repeated) {
                    var values = rows.filter(function(v) { return v.repeatPipeline === repeated && v.loadToSetMs !== null; })
                        .map(function(v) { return v.loadToSetMs; }).sort(function(a,b){return a-b;});
                    return { count: values.length,
                        avgMs: values.length ? Number((values.reduce(function(a,b){return a+b;},0)/values.length).toFixed(2)) : null };
                }
                var pipelineResolution = { first: resolutionStats(false), repeat: resolutionStats(true),
                    unknown: { count: rows.filter(function(v){return v.startToPlayingMs !== null && v.repeatPipeline === null;}).length } };
                var mediaRepeatStats = { first: mediaStats(false), repeat: mediaStats(true),
                    unknown: { count: rows.filter(function(v) { return v.startToPlayingMs !== null && v.repeatMedia === null; }).length } };
                // Aggregated per-record classifications contain only fixed vocabulary values.
                function typeCounts(field) {
                    var out = { missing: 0, blob: 0, http: 0, https: 0, data: 0,
                        other: 0, invalid: 0, array: 0, descriptor: 0 };
                    rows.forEach(function(v) {
                        var value = v[field];
                        if (Object.prototype.hasOwnProperty.call(out, value)) out[value]++;
                        else out.other++;
                    });
                    return out;
                }
                return { enabled: enabled, captureSince: since, counts: Object.assign({}, results),
                    playerSourceTypes: typeCounts('playerSourceType'),
                    previewInputTypes: typeCounts('previewInputType'),
                    pipelineLoadTypes: typeCounts('pipelineLoadType'),
                    pipelineSetTypes: typeCounts('pipelineSetType'),
                    pipelineResolution: pipelineResolution,
                    seenPipelineCount: seenPipeline.size,
                    repeatPlayback: repeatStats, mediaRepeatPlayback: mediaRepeatStats,
                    seenSourceCount: seenSources.size, seenMediaCount: seenMedia.size, sourceCapacity: sourceCapacity,
                    firstPlayingSamples: durations.length,
                    avgStartToPlayingMs: mean === null ? null : Number(mean.toFixed(2)),
                    medianStartToPlayingMs: durations.length ? Number((durations.length % 2 ? durations[(durations.length-1)/2] :
                        (durations[durations.length/2-1]+durations[durations.length/2])/2).toFixed(2)) : null,
                    active: current && !current.archived ? compact(current) : null,
                    recent: rows.slice(-16),
                    notes: 'Video v1.5: records input type at PVI.load and PVI.set, before PVI.SRC is cleared. Repeat identities derive only from recognized v.redd.it paths, Reddit comment IDs, or exact HTTP URLs; all stored in bounded capture-only memory. Blob player URLs remain unknown. No source URLs or identifiers are exported. Resolution and playback timing are reported separately. No playback, caching, or resolver changes.' };
            }
        };
    })();

    // Wrap existing methods; no changes to their arguments, results or control flow.
    var videoDiagOriginalCreate = PVI.create;
    PVI.create = function () {
        var result = videoDiagOriginalCreate.apply(this, arguments);
        if (PVI.videoDiag && PVI.diagV2.active) PVI.videoDiag.attach();
        return result;
    };
    var diagV2OriginalOver = PVI.m_over;
    PVI.m_over = function () {
        PVI.diagV2.hoverEvent();
        return diagV2OriginalOver.apply(this, arguments);
    };
    var diagV2OriginalLoad = PVI.load;
    PVI.load = function () {
        if (PVI.diagV2.active && PVI.TRG) {
            PVI.diagV2.load();
            // Preserve the original argument and the fallback source before load() clears PVI.SRC.
            var input = arguments.length && arguments[0] !== void 0 ? arguments[0] :
                ((cfg.hz.delayOnIdle && PVI.TRG.IMGS_c_resolved) || PVI.SRC);
            PVI.videoDiag.observePipeline('load', input, PVI.TRG);
        }
        return diagV2OriginalLoad.apply(this, arguments);
    };
    var diagV2OriginalSet = PVI.set;
    PVI.set = function () {
        if (PVI.diagV2.active) {
            PVI.diagV2.mediaSet();
            if (PVI.TRG) PVI.videoDiag.observePipeline('set', arguments[0], PVI.TRG);
        }
        return diagV2OriginalSet.apply(this, arguments);
    };
    var diagV2OriginalAssign = PVI.assign_src;
    PVI.assign_src = function () {
        if (PVI.diagV2.active) PVI.diagV2.mediaReady();
        return diagV2OriginalAssign.apply(this, arguments);
    };
    var diagV2OriginalShow = PVI.show;
    PVI.show = function () {
        var result = diagV2OriginalShow.apply(this, arguments);
        if (PVI.diagV2.active && PVI.state === 4 && PVI.BOX === PVI.DIV &&
            arguments[0] === true) {
            PVI.diagV2.visible();
            PVI.videoDiag.visible();
        }
        return result;
    };
    var diagV2OriginalHide = PVI.hide;
    PVI.hide = function () {
        PVI.diagV2.hide();
        PVI.videoDiag.hide();
        return diagV2OriginalHide.apply(this, arguments);
    };
    var diagV2OriginalReset = PVI.reset;
    PVI.reset = function () {
        PVI.diagV2.clear();
        PVI.videoDiag.hide();
        return diagV2OriginalReset.apply(this, arguments);
    };

    // Fix: _throttled_m_move was referenced in 6 addEventListener calls but never assigned.
    // Without this, all popup-repositioning mousemove listeners were silent no-ops.
    PVI._throttled_m_move = throttle(PVI.m_move, 16);

    PVI.capturedMoveEvent = null;
    PVI.onInitMouseMove = function (e) {
        var needsSieve = PVI.isLikelyMediaTarget(e && e.target);

        if (PVI.capturedMoveEvent) {
            PVI.capturedMoveEvent = e;
            if (PVI.sievePending && needsSieve) {
                PVI.requestSieve();
            }
            return;
        }

        PVI.capturedMoveEvent = e;
        win.top.postMessage({ vdfDpshPtdhhd: "isFrame" }, "*");
        Port.listen(PVI.init);
        PVI.sieveRequestPending = needsSieve;
        Port.send({ cmd: "hello", need_sieve: needsSieve });
    };

    PVI.initOnMouseMoveEnd = function (triggerMouseover) {
        window.removeEventListener("mousemove", PVI.onInitMouseMove, true);

        if (cfg && triggerMouseover && (!PVI.x || PVI.state !== null)) {
            PVI.m_over(PVI.capturedMoveEvent);
        }

        delete PVI.onInitMouseMove;
        delete PVI.capturedMoveEvent;
        PVI.initOnMouseMoveEnd = function () {};
    };

    window.addEventListener("mousemove", PVI.onInitMouseMove, true);
    platform.onmessage = PVI.winOnMessage;
})(window, document);
