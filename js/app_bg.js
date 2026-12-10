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
    if (!details || !details.url) {
        if (typeof done === "function") done();
        return;
    }

    var completed = false;
    var finish = function () {
        if (completed) return;
        completed = true;
        if (typeof done === "function") done();
    };
    var startDownload = function (downloadOptions) {
        try {
            var request = browser.downloads.download(downloadOptions);
            if (request && typeof request.then === "function") {
                request.then(finish, finish);
            } else {
                finish();
            }
            return request;
        } catch (ex) {
            finish();
            throw ex;
        }
    };

    var url = details.url;
    var path = details.path;
    var mimetoext = JSON.parse(details.mimetoext);
    var ext = new RegExp(details.priorityExt, "i");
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

    var listener = function (dl) {
        chrome.downloads.onCreated.removeListener(listener);
        if (!dl.filename.includes(".") || !dl.filename.match(ext)) {
            ext = url.match(ext);
            (async function () {
                if (!ext) {
                    await fetch(url, {
                        method: "HEAD",
                    })
                        .then((response) => response.headers.get("Content-Type"))
                        .then((x) => {
                            ext = mimetoext[x];
                        })
                        .catch(function () {
                            ext = details.ext;
                        });
                }
                if (!ext) ext = details.ext;
                options.filename =
                    path +
                    dl.filename.match(/([^\/\\\.]+)(?:\..*)?$/)[1] +
                    "." +
                    ext;

                await chrome.downloads.cancel(dl.id);
                try {
                    chrome.downloads.removeFile(dl.id);
                } catch (e) {}
                await chrome.downloads.erase({ id: dl.id });
                setTimeout(function () {
                    startDownload(options);
                }, 500);
            })();
        } else if (path) {
            chrome.downloads.cancel(dl.id);
            chrome.downloads.erase({ id: dl.id });

            options.filename = path + dl.filename.match(/([^\/\\]+)$/)[1];

            setTimeout(function () {
                startDownload(options);
            }, 500);
        }
    };

    if (details.filename) {
        if (!details.filename.includes(".") || !details.filename.match(ext)) {
            ext = url.match(ext);
            (async function () {
                if (!ext) {
                    await fetch(url, {
                        method: "HEAD",
                    })
                        .then((response) => response.headers.get("Content-Type"))
                        .then((x) => {
                            ext = mimetoext[x];
                        })
                        .catch(function () {
                            ext = details.ext;
                        });
                }
                if (!ext) ext = details.ext;
                options.filename = path + details.filename + "." + ext;
                startDownload(options);
            })();
        } else {
            options.filename = path + details.filename;
            startDownload(options);
        }
    } else {
        chrome.downloads.onCreated.addListener(listener);
        startDownload(options);
    }
};

var saveURIQueue = [];
var saveURIActive = false;
var saveURIQueueMax = 3;
var pumpSaveURIQueue = function () {
    if (saveURIActive || !saveURIQueue.length) {
        return;
    }

    saveURIActive = true;
    var item = saveURIQueue.shift();
    performSaveURI(item.details, function () {
        saveURIActive = false;
        pumpSaveURIQueue();
    });
};

window.saveURI = function (details) {
    if (!details || !details.url) {
        return;
    }

    if (details.queueLimit) {
        saveURIQueueMax = Math.max(
            1,
            Math.min(10, Number(details.queueLimit) || saveURIQueueMax)
        );
        if (saveURIQueue.length >= saveURIQueueMax) {
            saveURIQueue.shift();
        }
        saveURIQueue.push({ details: details });
        pumpSaveURIQueue();
        return;
    }

    performSaveURI(details);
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
