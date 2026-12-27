// » header

"use strict";

var app, cfg, Tabs, Port;

if (location.hash) {
    app = location.hash.slice(1).split(",");
    app = {
        name: app[0],
        version: app[1],
    };
}

try {
    void chrome.storage.local;
    var platform = this.browser ? "firefox" : "chrome";
} catch (ex) {
    var platform = "edge";
    this.chrome = this.browser;
}

app = chrome.runtime.getManifest();
app = {
    name: app.name,
    version: app.version,
};

cfg = {
    migrateOldStorage: function (keys, callback) {
        if (localStorage.hz) {
            var itemsToStore = {};

            for (var i = 0; i < keys.length; ++i) {
                var key = keys[i];
                itemsToStore[key] = JSON.parse(localStorage.getItem(key));
            }

            this.set(itemsToStore, function () {
                localStorage.clear();
                callback();
            });
            return;
        }

        callback();
    },

    get: function (keys, callback) {
        chrome.storage.local.get(keys, function (items) {
            for (var key in items) {
                try {
                    if (!items[key]) {
                        throw Error;
                    }

                    items[key] = JSON.parse(items[key]);
                } catch (ex) {
                    delete items[key];
                }
            }

            callback(items);
        });
    },

    set: function (items, callback) {
        for (var key in items) {
            // Use JSON.stringify in order to keep key order in objects,
            // as Chrome sorts it
            items[key] = JSON.stringify(items[key]);
        }

        chrome.storage.local.set(items, callback);
    },

    remove: function (keys) {
        chrome.storage.local.remove(keys);
    },
};

Tabs = {};
Tabs.create = chrome.tabs.create;

Port = {
    parse_msg: function (msg, origin, postMessage) {
        return {
            msg: msg,
            origin: origin.url,
            postMessage: postMessage,
            isPrivate: !!(origin.tab && origin.tab.incognito),
        };
    },
    listen: function (fn) {
        if (this.listener)
            chrome.runtime.onMessage.removeListener(this.listener);
        this.listener = fn;
        chrome.runtime.onMessage.addListener(fn);
    },
};

var to_fromHistory =
    chrome.history &&
    function (url, removeIfVisited) {
        if (removeIfVisited) {
            chrome.history.getVisits({ url: url }, function (visits) {
                chrome.history[(visits.length ? "delete" : "add") + "Url"]({
                    url: url,
                });
            });
        } else {
            chrome.history.addUrl({ url: url });
        }
    };

var performSaveURI = function (details, done) {
    // Always release the slot, including invalid settings and rejected API calls.
    return startSaveURI(details).then(function () {
        if (done) done(true);
    }, function (error) {
        console.warn("Imagus: download start failed", error.name);
        if (done) done(false);
    });
};

var startSaveURI = async function (details) {
    var url = details.url;
    var path = details.path;
    if (path) {
        if (path.slice(-1) != "/") path += "/";
    } else {
        path = "";
    }
    var options = {
        url: url,
        headers: [
            {
                name: "Referer",
                value: url,
            },
        ],
    };

    if (path) {
        options.saveAs = false;
    }
    if (details.isPrivate) {
        options.incognito = details.isPrivate;
    }

    // A global onCreated event may belong to another tab or extension.
    // Leave native naming to Firefox unless a subfolder needs an explicit name.
    var filename = details.filename;
    if (!filename && path) {
        filename = new URL(url).pathname.split("/").pop() || "download";
        try { filename = decodeURIComponent(filename); } catch (_) {}
        filename = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "download";
    }

    if (!filename) {
        return browser.downloads.download(options);
    }

    var mapping = JSON.parse(details.mimetoext || "{}") || {};
    var priority = new RegExp("^(?:" + details.priorityExt + ")$", "i");
    var known = Object.values(mapping);
    function suffix(name) {
        var match = /\.([a-z0-9]+)$/i.exec(name);
        var value = match && match[1].toLowerCase();
        return value && (priority.test(value) || known.includes(value)) ? value : "";
    }
    var template = filename.includes("{extension}");
    var existing = suffix(filename);
    var source = new URL(url);
    var extension = suffix(source.pathname) || existing;
    if (!extension && /^https?:$/.test(source.protocol)) {
        try {
            var response = await fetch(url, {method: "HEAD", signal: AbortSignal.timeout(8000)});
            var type = response.headers.get("Content-Type") || "";
            extension = response.ok && mapping[type.split(";")[0].trim().toLowerCase()];
        } catch (_) {
            // HEAD may be unsupported. The configured fallback still applies.
        }
    }
    var ext = [extension, details.ext, "bin"].find(function (value) {
        return typeof value === "string" && /^[a-z0-9]+$/i.test(value);
    }).toLowerCase();
    options.filename = path + (template ? filename.replace(/\{extension\}/g, ext)
        : existing ? filename : filename + "." + ext);
    return browser.downloads.download(options);
};

var saveURIQueue = [];
var saveURIActive = 0;
var saveURIQueueMax = 3;
var pumpSaveURIQueue = function () {
    // Limit concurrent starts. Firefox manages the transfers once accepted.
    while (saveURIActive < saveURIQueueMax && saveURIQueue.length) {
        saveURIActive++;
        startQueuedDownload(saveURIQueue.shift());
    }
};

function startQueuedDownload(item) {
    performSaveURI(item.details, function (started) {
        saveURIActive--;
        pumpSaveURIQueue();
        if (item.reply) item.reply(started);
    });
}

window.saveURI = function (details, reply) {
    if (!details || !details.url) {
        if (reply) reply(false);
        return;
    }
    if (details.queueLimit) {
        saveURIQueueMax = Math.max(1, Math.min(10, Math.floor(Number(details.queueLimit)) || 3));
    }
    saveURIQueue.push({details: details, reply: reply});
    pumpSaveURIQueue();
};

// Gallery batches use a separate bounded FIFO; no silent eviction and no
// mutation of the existing single-download queue. Dispatch is sequential.
var gallerySaveQueue = [];
var gallerySaveActive = false;
var pumpGallerySaveQueue = function () {
    if (gallerySaveActive || !gallerySaveQueue.length) return;
    gallerySaveActive = true;
    var item = gallerySaveQueue.shift(), finished=false;
    function done() {
        if (finished) return;
        finished=true;
        // Pace initiation; download completion is managed by Firefox.
        setTimeout(function(){gallerySaveActive=false;pumpGallerySaveQueue();},250);
    }
    try { performSaveURI(item,done); } catch (_) { done(); }
};
window.saveGalleryBatch = function (items,isPrivate) {
    if (!Array.isArray(items) || !items.length || items.length>50 ||
        gallerySaveQueue.length+(gallerySaveActive?1:0)+items.length>50) return 0;
    var validated=[];
    for (var i=0;i<items.length;i++) {
        var item=items[i], url;
        if (!item || typeof item.url!=="string" || typeof item.filename!=="string" ||
            !item.filename || /[\\/]/.test(item.filename) || typeof item.priorityExt!=="string" ||
            typeof item.mimetoext!=="string" || typeof item.ext!=="string") return 0;
        try {
            url=new URL(item.url);
            if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
                !/\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(url.pathname)) return 0;
            new RegExp(item.priorityExt,"i"); JSON.parse(item.mimetoext);
        } catch (_) { return 0; }
        validated.push({url:url.href,filename:item.filename,priorityExt:item.priorityExt,
            mimetoext:item.mimetoext,ext:item.ext,path:typeof item.path==="string"?item.path:"",
            isPrivate:!!isPrivate});
    }
    gallerySaveQueue.push.apply(gallerySaveQueue,validated);
    pumpGallerySaveQueue();
    return validated.length;
};
