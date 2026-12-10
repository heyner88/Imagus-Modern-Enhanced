/* global app, cfg, Tabs, Port, to_fromHistory */

"use strict";

var prefs_ = {}, sieveResLocal;

// LRU cache for resolved media URLs (key = original link URL, value = resolved result)
var resolveLRU = new Map();
// Distinguish event-page lifetimes as well as successive rule activations.
var resolveCacheEpoch = Date.now().toString(36) + ':' + Math.random().toString(36).slice(2);
var resolveCacheGeneration = 0;
var getResolveCacheRevision = function () { return resolveCacheEpoch + ':' + resolveCacheGeneration; };
var RESOLVE_LRU_MAX = 500;
var pendingResolves = Object.create(null);
var pendingResolveSeq = 0;
// Fallback storage for resolve2 payloads when the event page wakes without pending state.
var orphanResolvePayloads = Object.create(null);
var diagDebugEnabled = false;
var diagEvents = [];
var helloDiag = {
    requests: 0,
    deferred: 0,
    full: 0,
};

var createResolveDiag = function () {
    return {
        since: Date.now(),
        started: 0,
        cacheHit: 0,
        skipResolve: 0,
        pendingCreated: 0,
        pendingTimeout: 0,
        resolve2Received: 0,
        missingPending: 0,
        fallbackRequested: 0,
        fallbackParamsReceived: 0,
        fallbackInlineParams: 0,
        resolvedSent: 0,
        resolveErrors: 0,
        noMatch: 0,
        directMedia: 0,
        malformedCachePayload: 0,
        resolveLatencySamples: 0,
        resolveLatencyTotalMs: 0,
        resolveLatencyMaxMs: 0,
        resolveLatencyLastMs: 0,
        lastError: "",
    };
};

var resolveDiag = createResolveDiag();

var diagInc = function (key) {
    resolveDiag[key] = (resolveDiag[key] || 0) + 1;
};

var diagError = function (message) {
    diagInc("resolveErrors");
    resolveDiag.lastError = String(message || "");
    if (diagDebugEnabled) {
        diagEvents.push({
            at: Date.now(),
            event: "resolve_error",
            detail: String(message || ""),
        });
        if (diagEvents.length > 100) {
            diagEvents.shift();
        }
    }
};

var diagEvent = function (eventName, detail) {
    if (!diagDebugEnabled) {
        return;
    }

    diagEvents.push({
        at: Date.now(),
        event: eventName,
        detail: detail || "",
    });

    if (diagEvents.length > 100) {
        diagEvents.shift();
    }
};

var getDiagSnapshot = function () {
    return {
        since: resolveDiag.since,
        uptimeMs: Date.now() - resolveDiag.since,
        started: resolveDiag.started,
        cacheHit: resolveDiag.cacheHit,
        skipResolve: resolveDiag.skipResolve,
        pendingCreated: resolveDiag.pendingCreated,
        pendingTimeout: resolveDiag.pendingTimeout,
        resolve2Received: resolveDiag.resolve2Received,
        missingPending: resolveDiag.missingPending,
        fallbackRequested: resolveDiag.fallbackRequested,
        fallbackParamsReceived: resolveDiag.fallbackParamsReceived,
        fallbackInlineParams: resolveDiag.fallbackInlineParams,
        resolvedSent: resolveDiag.resolvedSent,
        resolveErrors: resolveDiag.resolveErrors,
        noMatch: resolveDiag.noMatch,
        directMedia: resolveDiag.directMedia,
        malformedCachePayload: resolveDiag.malformedCachePayload,
        resolveLatencySamples: resolveDiag.resolveLatencySamples,
        resolveLatencyAvgMs: resolveDiag.resolveLatencySamples
            ? Math.round(
                  resolveDiag.resolveLatencyTotalMs /
                      resolveDiag.resolveLatencySamples
              )
            : 0,
        resolveLatencyMaxMs: resolveDiag.resolveLatencyMaxMs,
        resolveLatencyLastMs: resolveDiag.resolveLatencyLastMs,
        lastError: resolveDiag.lastError,
        debugMode: diagDebugEnabled,
        recentEvents: diagEvents.slice(-20),
        pendingCount: Object.keys(pendingResolves).length,
        orphanCount: Object.keys(orphanResolvePayloads).length,
        resolveLRUSize: resolveLRU.size,
        resolveLRUMax: getResolveLRUMax(),
        helloRequests: helloDiag.requests,
        helloDeferred: helloDiag.deferred,
        helloFull: helloDiag.full,
    };
};

// Non-persistent background support.
// Messages that arrive before updatePrefs() finishes are queued here and
// replayed once prefs and sieveResLocal are fully initialized.
var bgReady = false;
var bgQueue = [];

var drainQueue = function () {
    bgReady = true;
    var pending = bgQueue.splice(0);
    for (var i = 0; i < pending.length; i++) {
        onMessage.apply(null, pending[i]);
    }
};

var onMessageWrapper = function (ev, origin, postMessage) {
    if (!bgReady) {
        bgQueue.push([ev, origin, postMessage]);
        return true; // keep sendResponse channel open
    }
    return onMessage(ev, origin, postMessage);
};

RegExp.escape = function (s) {
    return s.replace(/[/\\^$-.+*?|(){}[\]]/g, "\\$&");
};

var withBaseURI = function (base, link, addProtocol) {
    if (link[1] === "/" && link[0] === "/") {
        if (addProtocol) {
            return base.slice(0, base.indexOf(":") + 1) + link;
        }

        return link;
    }

    if (/^[\w-]{2,20}:/i.test(link)) {
        return link;
    }

    return (
        base.replace(
            link[0] === "/" ? /(\/\/[^/]+)\/.*/ : /(\/)[^/]*(?:[?#].*)?$/,
            "$1"
        ) + link
    );
};

var getPendingResolveKey = function (reqId) {
    return String(reqId);
};

var storeOrphanResolvePayload = function (key, payload) {
    if (orphanResolvePayloads[key] && orphanResolvePayloads[key].timer) {
        clearTimeout(orphanResolvePayloads[key].timer);
    }

    orphanResolvePayloads[key] = {
        payload: payload,
        // Short-lived cache: enough for one round-trip to request missing params.
        timer: setTimeout(function () {
            delete orphanResolvePayloads[key];
        }, 10000),
    };
};

var getResolveLRUMax = function () {
    var max =
        prefs_ &&
        prefs_.tls &&
        typeof prefs_.tls.resolveLRUMax === "number"
            ? prefs_.tls.resolveLRUMax
            : 500;

    max = Math.round(max);
    if (max < 100) {
        return 100;
    }
    if (max > 5000) {
        return 5000;
    }
    return max;
};

// Refresh existing entries without evicting unrelated cached results.
// Trim repeatedly if the configured capacity was reduced since the last write.
// Use trusted browser sender metadata, never a scope supplied by content.
var getResolveCacheScope = function (sender) {
    if (!sender || !sender.tab || !Number.isInteger(sender.tab.id) ||
        sender.tab.id < 0 || !Number.isInteger(sender.frameId) ||
        typeof sender.url !== "string" || !sender.url) return null;
    return [sender.tab.incognito === true, sender.tab.cookieStoreId || "",
        sender.tab.id, sender.frameId, sender.url];
};

var makeResolveCacheKey = function (url, ruleId, scope) {
    if (typeof url !== "string" || !url || !Number.isInteger(ruleId) || !scope) return null;
    return JSON.stringify([scope,ruleId,url]);
};

var putResolveCache = function (key, value) {
    resolveLRU.delete(key);
    resolveLRU.set(key, value);
    var max = getResolveLRUMax();
    while (resolveLRU.size > max) {
        resolveLRU.delete(resolveLRU.keys().next().value);
    }
};

var normalizeHashHex = function (hash) {
    return String(hash || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "");
};

var hashTextSHA256 = function (text) {
    if (
        !globalThis.crypto ||
        !globalThis.crypto.subtle ||
        !globalThis.TextEncoder
    ) {
        return Promise.resolve("");
    }

    var bytes = new TextEncoder().encode(text);
    return globalThis.crypto.subtle
        .digest("SHA-256", bytes)
        .then(function (digest) {
        var arr = Array.from(new Uint8Array(digest));
        return arr
            .map(function (b) {
                return b.toString(16).padStart(2, "0");
            })
            .join("");
        });
};

var isSieveValid = function (sieve) {
    return (
        sieve &&
        typeof sieve === "object" &&
        !Array.isArray(sieve) &&
        Object.keys(sieve).length > 0
    );
};

// Incoming repository payloads must contain actual rule records. Keep the
// legacy backup validator separate so recovery does not discard old custom rules.
var validateIncomingSieve = function (sieve) {
    if (!isSieveValid(sieve)) return "Invalid sieve payload";
    var names = Object.keys(sieve);
    for (var i = 0; i < names.length; i++) {
        var name = names[i], rule = sieve[name];
        if (name === "__proto__" || name === "constructor" || name === "prototype") {
            return "Invalid rule name: " + name;
        }
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
            return "Invalid rule record: " + name;
        }
        var fields = ["link", "img", "url", "to", "res", "note"];
        for (var j = 0; j < fields.length; j++) {
            var field = fields[j];
            if (Object.prototype.hasOwnProperty.call(rule, field) &&
                typeof rule[field] !== "string") {
                return "Invalid rule field: " + name + "." + field;
            }
        }
        if (!rule.link && !rule.img) return "Missing matcher: " + name;
    }
    return "";
};

// Keep rule order intact: it is significant to matching precedence.
var buildSieveBackupHistory = function (items, current, candidate, candidateModlist) {
    var entries = [];
    var seen = new Set();
    var add = function (entry) {
        if (!entry || !isSieveValid(entry.sieve)) return;
        var key = JSON.stringify([entry.sieve, Array.isArray(entry.modlist) ? entry.modlist : null]);
        if (seen.has(key)) return;
        seen.add(key);
        entries.push(entry);
    };
    var currentModlist = Array.isArray(items.modlist) ? items.modlist : null;
    var nextModlist = Array.isArray(candidateModlist) ? candidateModlist : currentModlist;
    if (isSieveValid(current) &&
        (JSON.stringify(current) !== JSON.stringify(candidate) ||
         JSON.stringify(currentModlist) !== JSON.stringify(nextModlist))) {
        var snapshot = {at: Date.now(), source: "pre_save", hash: "", sieve: current};
        if (currentModlist) snapshot.modlist = currentModlist.slice();
        add(snapshot);
    }
    add(items.sieve_backup);
    if (Array.isArray(items.sieve_backup_history)) {
        items.sieve_backup_history.forEach(add);
    }
    return entries.slice(0, 5);
};

var saveSieveBackup = function (sieve, source, hash, callback) {
    if (!isSieveValid(sieve)) {
        if (typeof callback === "function") {
            callback();
        }
        return;
    }

    cfg.set(
        {
            sieve_backup: {
                at: Date.now(),
                source: source || "unknown",
                hash: hash || "",
                sieve: sieve,
            },
        },
        callback
    );
};

var restoreSieveBackup = function (reason, callback) {
    cfg.get("sieve_backup", function (items) {
        var backup = items && items.sieve_backup;

        if (!backup || !isSieveValid(backup.sieve)) {
            if (typeof callback === "function") {
                callback(false);
            }
            return;
        }

        var restoredPrefs = {sieve: backup.sieve};
        if (Array.isArray(backup.modlist)) restoredPrefs.modlist = backup.modlist.slice();
        updatePrefs(restoredPrefs, function (result) {
            if (result && result.ok === false) {
                if (typeof callback === "function") callback(false);
                return;
            }
            console.warn(
                app.name +
                    ": Restored sieve backup (" +
                    (backup.source || "unknown") +
                    ") after " +
                    reason
            );
            if (typeof callback === "function") {
                callback(true);
            }
        });
    });
};

var finalizeResolve = function (request, responseMsg, reply) {
    var data = request.data;
    var rule = request.rule || prefs_.sieve[data.params.rule.id] || {};
    var base_url, match;

    if (request.startedAt) {
        var elapsed = Date.now() - request.startedAt;
        resolveDiag.resolveLatencySamples++;
        resolveDiag.resolveLatencyTotalMs += elapsed;
        resolveDiag.resolveLatencyLastMs = elapsed;
        resolveDiag.resolveLatencyMaxMs = Math.max(
            resolveDiag.resolveLatencyMaxMs,
            elapsed
        );
    }

    if (responseMsg.error) {
        console.warn(data.params.rule.id + ":" + responseMsg.error);
        diagError(data.params.rule.id + ":" + responseMsg.error);
        return;
    }

    if (/^(image|video|audio)\//i.test(responseMsg.header || "")) {
        data.m = responseMsg.url;
        data.noloop = true;
        diagInc("directMedia");
        console.warn(
            app.name +
                ": rule " +
                data.params.rule.id +
                " matched against an image file"
        );
        diagInc("resolvedSent");
        reply(data);
        return;
    }

    base_url = responseMsg.base;

    if (!base_url) {
        base_url = (responseMsg.txt || "").slice(0, 4096);

        if (
            (base_url = /<base\s+href\s*=\s*("[^"]+"|'[^']+')/.exec(base_url))
        ) {
            base_url = withBaseURI(
                responseMsg.url,
                base_url[1].slice(1, -1).replace(/&amp;/g, "&"),
                true
            );
        } else {
            base_url = responseMsg.url;
        }
    }

    if (rule.res === 1) {
        data.params._ = responseMsg.txt;
        data.params.base = base_url.replace(/(\/)[^\/]*(?:[?#].*)*$/, "$1");
        diagInc("resolvedSent");
        reply(data);
        return;
    }

    var _match = sieveResLocal[data.params.rule.id];
    _match = (Array.isArray(_match) ? _match : [_match]).map(function (el) {
        var sel = el.source || el;

        if (sel.indexOf("$") === -1) {
            return el;
        }

        // allow matching groups (from URLs, without functions) in "res"
        // e.g., regex: src="(http://$1/content.ext)
        var group = data.params.length;
        group = Array.apply(null, Array(group))
            .map(function (_, i) {
                return i;
            })
            .join("|");
        group = RegExp("([^\\\\]?)\\$(" + group + ")", "g");
        group = !group.test(sel)
            ? el
            : sel.replace(group, function (m, prefix, id) {
                  return id < data.params.length && prefix !== "\\"
                      ? prefix +
                            (data.params[id]
                                ? RegExp.escape(data.params[id])
                                : "")
                      : m;
              });

        return typeof el === "string" ? group : RegExp(group);
    });

    match = _match[0].exec(responseMsg.txt);

    if (match) {
        var match_param = data.params.rule.loop_param;

        if (
            rule.dc &&
            ((match_param === "link" && rule.dc !== 2) ||
                (match_param === "img" && rule.dc > 1))
        ) {
            match[1] = decodeURIComponent(decodeURIComponent(match[1]));
        }

        data.m = withBaseURI(base_url, match[1].replace(/&amp;/g, "&"));

        if (
            (match[2] && (match = match.slice(1))) ||
            (_match[1] && (match = _match[1].exec(responseMsg.txt)))
        ) {
            data.m = [
                data.m,
                match
                    .filter(function (el, idx) {
                        return idx && el ? true : false;
                    })
                    .join(" - "),
            ];
        }
    } else {
        console.info(app.name + ": no match for " + data.params.rule.id);
        diagInc("noMatch");
    }

    diagInc("resolvedSent");
    reply(data);
};

var updateSieve = function (localUpdate, callback) {
    var newSieve;
    var sieveHash = "";
    var xhr = new XMLHttpRequest();

    var onStoredSieveReady = function (items) {
        var localSieve = items.sieve;
        var modlist = items.modlist || [];

        if (localSieve) {
            var keep = {};

            for (var i = 0; i < modlist.length; i++) {
                if (!localSieve[modlist[i]]) continue;
                if (!newSieve[modlist[i]]) {
                    newSieve[modlist[i]] = JSON.parse(JSON.stringify(localSieve[modlist[i]]));
                    continue;
                }
                keep[modlist[i]] = {
                    old: localSieve[modlist[i]],
                    new: JSON.parse(JSON.stringify(newSieve[modlist[i]])),
                };
                newSieve[modlist[i]].off = localSieve[modlist[i]].off;
            }

            if (typeof callback === "function") {
                callback({
                    updated: newSieve,
                    resolving: keep,
                    hash: sieveHash,
                });
            }
            /*
            for (rule in localSieve) {
                // this rule is the first one, so skip everything from here
                // stupid, but...
                if (rule === "dereferers") {
                    break;
                }

                // ignore those that are in the new version,
                // mainly for ordering
                if (!newSieve[rule]) {
                    tempSieve[rule] = localSieve[rule];
                }
            }

            for (rule in newSieve) {
                tempSieve[rule] = newSieve[rule];
            }

            newSieve = tempSieve;*/
        } else {
            updatePrefs({ sieve: newSieve }, function (result) {
                if (typeof callback === "function")
                    callback(result && result.ok === false ? result : { updated: newSieve, hash: sieveHash });
            });
        }

        console.info(
            app.name +
                ": Sieve updated from " +
                (localUpdate ? "local" : "remote") +
                " repository." +
                (sieveHash ? " sha256=" + sieveHash.slice(0, 12) + "..." : "")
        );
    };

    var onUpdateFailed = function (errorMessage) {
        if (typeof callback === "function") {
            callback({ ok: false, error: errorMessage });
            callback = null;
        }
        console.warn(
            app.name +
                ": Sieve failed to update from " +
                (localUpdate ? "local" : "remote") +
                " repository! | ",
            errorMessage
        );
        diagError("sieve_update_failed: " + errorMessage);

        if (!localUpdate) {
            // A failed download has not changed the active rules. Never
            // replace a valid stored ruleset with an older backup.
            cfg.get("sieve", function (items) {
                if (items && isSieveValid(items.sieve)) return;
                restoreSieveBackup(errorMessage, function (restored) {
                    if (!restored) updateSieve(true);
                });
            });
        }
    };

    xhr.onload = function () {
        this.onload = null;

        try {
            if (!localUpdate && (this.status < 200 || this.status >= 300)) {
                throw new Error("HTTP " + this.status);
            }
            if (!this.responseText) {
                if (localUpdate) {
                    throw new Error("Empty local sieve response");
                }
                throw new Error("HTTP " + this.status);
            }

            var rawText = this.responseText.replace(/^\uFEFF/, "").trim();
            if (!rawText) {
                throw new Error("Empty sieve payload");
            }

            try {
                newSieve = JSON.parse(rawText);
            } catch (parseEx) {
                throw new Error("Failed to parse sieve JSON: " + parseEx.message);
            }

            var validationError = validateIncomingSieve(newSieve);
            if (validationError) throw new Error(validationError);

            if (
                !localUpdate &&
                prefs_ &&
                prefs_.tls &&
                prefs_.tls.sieveTrustedOnly
            ) {
                var expectedHash = normalizeHashHex(prefs_.tls.sieveTrustedHash);
                if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
                    throw new Error(
                        "Trusted sieve mode is enabled but trusted hash is missing/invalid"
                    );
                }

                hashTextSHA256(rawText)
                    .then(function (computedHash) {
                        computedHash = normalizeHashHex(computedHash);
                        if (!computedHash || computedHash !== expectedHash) {
                            throw new Error("Trusted sieve hash mismatch");
                        }
                        sieveHash = computedHash;
                        cfg.get(["sieve", "modlist"], onStoredSieveReady);
                    })
                    .catch(function (hashErr) {
                        onUpdateFailed(hashErr.message || String(hashErr));
                    });
                return;
            }

            cfg.get(["sieve", "modlist"], onStoredSieveReady);
        } catch (ex) {
            onUpdateFailed(ex.message || String(ex));
        }
    };

    xhr.overrideMimeType("application/json;charset=utf-8");
    xhr.timeout = 30000;
    xhr.onerror = function () { onUpdateFailed("Network error"); };
    xhr.ontimeout = function () { onUpdateFailed("Request timed out"); };
    xhr.open(
        "GET",
        localUpdate
            ? chrome.runtime.getURL("sieve.jsn")
            : prefs_.sieveRepository,
        true
    );
    xhr.send(null);
};

// Second, independent runtime optimization: approved 50 ms resolver schedule.
// Disabled by default; users must opt in. Does not alter downloaded Sieve rules.
var fastResolverEnabled = false;
try { fastResolverEnabled = localStorage.getItem("imagusFastResolverEnabledV2") === "true"; } catch (_) {}
var sieveRuleNamesV2 = [];

var compileSieve = function (newSieve) {
    if (typeof newSieve === "string") {
        newSieve = JSON.parse(newSieve);
    } else {
        newSieve = JSON.parse(JSON.stringify(newSieve));
    }

    var cachedSieve = [];
    var localResolvers = [];
    var localNames = [];

    for (var ruleName in newSieve) {
        var rule = newSieve[ruleName];
        // Apply local, source-guarded optimization to cloned runtime data only.
        // Never mutate the downloaded/stored Sieve rules.
        rule = SieveOptimization.apply(ruleName, rule);

        if ((!rule.link && !rule.img) || (rule.img && !rule.to && !rule.res)) {
            continue;
        }

        try {
            if (rule.off) {
                throw ruleName + " is off";
            }

            if (rule.res) {
                // store function bodies here, and send them only when requested
                if (/^:\n/.test(rule.res)) {
                    localResolvers[cachedSieve.length] = rule.res.slice(2);
                    rule.res = 1;
                    // store other (parsed) regexes/queries only in the background script
                } else {
                    if (rule.res.indexOf("\n") > -1) {
                        var lines = rule.res.split(/\n+/);
                        rule.res = RegExp(lines[0]);

                        if (lines[1]) {
                            rule.res = [rule.res, RegExp(lines[1])];
                        }
                    } else {
                        rule.res = RegExp(rule.res);
                    }

                    localResolvers[cachedSieve.length] = rule.res;
                    rule.res = true;
                }
            }
        } catch (ex) {
            if (typeof ex === "object") {
                console.error(ruleName, rule, ex);
            } else {
                console.info(ex);
            }

            continue;
        }

        if (
            rule.to &&
            rule.to.indexOf("\n") > 0 &&
            rule.to.indexOf(":\n") !== 0
        ) {
            rule.to = rule.to.split("\n");
        }

        delete rule.note;
        localNames.push(ruleName);
        cachedSieve.push(rule);
    }

    return {rules:cachedSieve,resolvers:localResolvers,names:localNames};
};

var activateCompiledSieve = function (compiled) {
    prefs_.sieve = compiled.rules;
    sieveResLocal = compiled.resolvers;
    sieveRuleNamesV2 = compiled.names;
    resolveCacheGeneration++;
    resolveLRU.clear();
    SieveOptimization.rebuilt();
};

var cacheSieve = function (newSieve) {
    activateCompiledSieve(compileSieve(newSieve));
};

// Serialize preference read/modify/write operations in the background page.
// Always release the queue on success or a reported failure.
// Site profiles are local preferences, not executable Sieve rules. Match the
// exact HTTP(S) document hostname (including iframe documents); no URL paths,
// regexes, wildcard domains, or untrusted message-supplied hostnames.
function normalizeSiteProfiles(value) {
    if (!Array.isArray(value)) return [];
    var profiles = [], seen = new Set();
    value.slice(0, 200).forEach(function (record) {
        if (!record || typeof record !== "object" || Array.isArray(record) ||
            typeof record.host !== "string" || !record.overrides ||
            typeof record.overrides !== "object" || Array.isArray(record.overrides)) return;
        var host = record.host.trim().toLowerCase().replace(/\.$/, "");
        if (!host || host.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) ||
            host.split(".").some(function (part) {
                return !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part);
            }) || seen.has(host)) return;
        // Only explicitly supported overrides are copied. Invalid values inherit.
        var source = record.overrides, overrides = {};
        if (Number.isInteger(source.delay) && source.delay >= 0 && source.delay <= 5000)
            overrides.delay = source.delay;
        if (typeof source.adaptiveHover === "boolean")
            overrides.adaptiveHover = source.adaptiveHover;
        if (Number.isInteger(source.preload) && source.preload >= 0 && source.preload <= 3)
            overrides.preload = source.preload;
        if (!Object.keys(overrides).length) return;
        seen.add(host);
        var profile = {host:host, overrides:overrides};
        if (record.includeSubdomains === true && host.includes(".") && !/^\d+(?:\.\d+){3}$/.test(host)) profile.includeSubdomains = true;
        profiles.push(profile);
    });
    return profiles;
}

// Resolve from global defaults through opted-in parents (least to most
// specific), then exact host. Each property inherits independently.
function resolveSiteProfile(globalHz, host) {
    var profiles = Array.isArray(globalHz.siteProfiles) ? globalHz.siteProfiles : [];
    var exact = null, parents = [];
    profiles.forEach(function (profile) {
        if (profile.host === host) exact = profile;
        else if (profile.includeSubdomains === true && host.endsWith("." + profile.host)) parents.push(profile);
    });
    parents.sort(function (a,b) { return a.host.length - b.host.length; });
    var effective = {}, sources = {};
    ["delay","adaptiveHover","preload"].forEach(function (key) {
        effective[key] = globalHz[key];
        sources[key] = null;
    });
    parents.concat(exact ? [exact] : []).forEach(function (profile) {
        Object.keys(profile.overrides).forEach(function (key) {
            effective[key] = profile.overrides[key];
            sources[key] = profile.host;
        });
    });
    return {exact:exact,parents:parents.map(function (p) { return p.host; }),effective:effective,sources:sources};
}

function effectiveSiteHz(globalHz, senderUrl) {
    var effective = Object.assign({}, globalHz);
    delete effective.siteProfiles;
    if (!Array.isArray(globalHz.siteProfiles) || !globalHz.siteProfiles.length) return effective;
    var url;
    try { url = new URL(senderUrl); } catch (_) { return effective; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return effective;
    var host = url.hostname.toLowerCase().replace(/\.$/, "");
    return Object.assign(effective, resolveSiteProfile(globalHz, host).effective);
}

var updatePrefs = (function () {
    var queue = [];
    var busy = false;
    function next() {
        if (busy || !queue.length) return;
        busy = true;
        var job = queue.shift(), completed = false;
        function finish(result) {
            if (completed) return;
            completed = true;
            try {
                if (typeof job.callback === "function") job.callback(result);
            } finally {
                busy = false;
                next();
            }
        }
        try {
            applyPrefs(job.prefs, finish);
        } catch (ex) {
            if (completed) throw ex;
            finish({ok:false,error:ex.message || String(ex)});
        }
    }
    return function (sentPrefs, callback) {
        queue.push({prefs:sentPrefs,callback:callback});
        next();
    };
})();

var applyPrefs = function (sentPrefs, callback) {
    if (!sentPrefs) {
        sentPrefs = {};
    }

    if (Object.prototype.hasOwnProperty.call(sentPrefs, "siteProfilesExpected")) {
        if (!prefs_ || !prefs_.hz || JSON.stringify(normalizeSiteProfiles(prefs_.hz.siteProfiles)) !== JSON.stringify(sentPrefs.siteProfilesExpected)) {
            callback({ok:false,error:"Profiles changed in another tab. Reload profiles and try again."});
            return;
        }
        // Patch the current full hz record rather than rebuilding it from defaults.
        sentPrefs = {hz:Object.assign({}, prefs_.hz, {siteProfiles:sentPrefs.hz.siteProfiles})};
    }

    var pendingSieve;
    if (sentPrefs.sieve) {
        try {
            pendingSieve = typeof sentPrefs.sieve === "string" ? JSON.parse(sentPrefs.sieve) : sentPrefs.sieve;
            if (!isSieveValid(pendingSieve)) throw new Error("Invalid sieve payload");
            // Validate fields used by the runtime compiler without executing resolvers.
            Object.keys(pendingSieve).forEach(function (name) {
                var rule = pendingSieve[name];
                if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw new Error("Invalid rule record: " + name);
                ["link", "img", "url", "to", "res"].forEach(function (field) {
                    if (rule[field] != null && typeof rule[field] !== "string") throw new Error("Invalid rule field: " + name + "." + field);
                });
            });
        } catch (ex) {
            diagError("sieve_save_failed: " + ex.message);
            if (typeof callback === "function") callback({ok: false, error: ex.message});
            return;
        }
    }

    var defPrefs;
    var onStoredPrefsReady = function (items) {
        if (chrome.runtime.lastError) {
            callback({ok:false,error:chrome.runtime.lastError.message || "Storage read failed"});
            return;
        }
        var needToUpdate, key, pref;
        var newPrefs = {};
        var itemsToStore = {};

        for (key in defPrefs) {
            needToUpdate = false;
            if (typeof defPrefs[key] === "object") {
                newPrefs[key] = sentPrefs[key] || items[key] || defPrefs[key];
                needToUpdate = true;

                if (!Array.isArray(defPrefs[key])) {
                    for (pref in defPrefs[key]) {
                        if (
                            (newPrefs[key][pref] === void 0 ||
                                typeof newPrefs[key][pref] !==
                                    typeof defPrefs[key][pref]) &&
                            pref != "save"
                        ) {
                            // if preference is not sent, then use the actual or the default preference
                            newPrefs[key][pref] = (
                                !prefs_ || prefs_[key][pref] === void 0
                                    ? defPrefs
                                    : prefs_
                            )[key][pref];
                        }
                    }
                }
            } else {
                // Maxthon will give an empty string instead of null for non-existent prefs
                // therefore empty string should be considered unset in other browsers too
                pref = sentPrefs[key] || items[key] || defPrefs[key];

                // replace the sent pref with the default one, if their type doesn't match
                if (typeof pref !== typeof defPrefs[key]) {
                    pref = defPrefs[key];
                }

                if (!prefs_ || prefs_[key] !== pref) {
                    needToUpdate = true;
                }

                newPrefs[key] = pref;
            }

            if (needToUpdate || items[key] === void 0) {
                itemsToStore[key] = newPrefs[key];
            }
        }

        // Normal settings saves omit this field; the existing default merge
        // inherits it from the current runtime. Validate every storage/import path.
        if (newPrefs.hz && Object.prototype.hasOwnProperty.call(newPrefs.hz, "siteProfiles")) {
            newPrefs.hz.siteProfiles = normalizeSiteProfiles(newPrefs.hz.siteProfiles);
            itemsToStore.hz = newPrefs.hz;
        }

        // Publish preferences only after the storage callback succeeds.
        if (prefs_ && prefs_.sieve) newPrefs.sieve = prefs_.sieve;

        // Migrate the original default G shortcut once. Users who already
        // changed it to another value keep their custom shortcut.
        if (
            items.prefSchemaVersion === void 0 &&
            newPrefs.keys &&
            newPrefs.keys.hz_grants === "G"
        ) {
            newPrefs.keys.hz_grants = "Ctrl+G";
            itemsToStore.keys = newPrefs.keys;
        }

        if (newPrefs.grants) {
            pref = newPrefs.grants || [];
            var grants = [];

            for (key = 0; key < pref.length; ++key) {
                if (pref[key].op === ";") {
                    continue;
                }

                grants.push({
                    op: pref[key].op,
                    url:
                        pref[key].op.length === 2
                            ? RegExp(pref[key].url, "i")
                            : pref[key].url,
                });
            }

            if (grants.length) {
                newPrefs.grants = grants;
            }
        }

        var compiledCandidate;
        if (sentPrefs.sieve) {
            compiledCandidate = compileSieve(pendingSieve);
            var history = buildSieveBackupHistory(items, items.sieve, pendingSieve, newPrefs.modlist);
            itemsToStore.sieve_backup_history = history;
            if (history.length) itemsToStore.sieve_backup = history[0];
            itemsToStore.sieve = pendingSieve;
        }

        // cfg.set serializes itemsToStore in place; keep the parsed candidate.
        cfg.set(itemsToStore, function () {
            var storageError = chrome.runtime.lastError;
            if (storageError) {
                var message = storageError.message || "Storage write failed";
                diagError("prefs_save_failed: " + message);
                if (typeof callback === "function") callback({ok: false, error: message});
                return;
            }
            prefs_ = newPrefs;
            try {
                if (compiledCandidate) activateCompiledSieve(compiledCandidate);
            } catch (ex) {
                callback({ok:false,error:"Saved preferences but runtime activation failed: " + ex.message});
                return;
            }
            if (!sentPrefs.sieve) {
                cfg.get("sieve", function (prefs) {
                    try {
                        if (chrome.runtime.lastError) throw new Error(chrome.runtime.lastError.message || "Storage read failed");
                        if (prefs.sieve) {
                            cacheSieve(prefs.sieve);
                        } else {
                            updateSieve(true);
                        }
                    } catch (ex) {
                        callback({ok:false,error:ex.message || String(ex)});
                        return;
                    }

                    if (typeof callback === "function") {
                        callback();
                    }
                });
            } else {
                if (typeof callback === "function") {
                    callback();
                }
            }
        });
    };

    defPrefs = new XMLHttpRequest();
    defPrefs.overrideMimeType("application/json;charset=utf-8");
    // jsn instead of json to bypass an Opera 12 bug with custom json MIME handler
    defPrefs.open("GET", withBaseURI(document.baseURI, "defaults.jsn"), true);
    defPrefs.onload = function () {
        this.onload = null;
        try {
            defPrefs = JSON.parse(defPrefs.responseText);
            cfg.get(Object.keys(defPrefs).concat(["sieve", "sieve_backup", "sieve_backup_history"]), function (items) {
                try { onStoredPrefsReady(items); }
                catch (ex) { callback({ok:false,error:ex.message || String(ex)}); }
            });
        } catch (ex) {
            callback({ok:false,error:ex.message || String(ex)});
        }
    };
    defPrefs.onerror = defPrefs.ontimeout = function () {
        callback({ok:false,error:"Unable to load default preferences"});
    };
    defPrefs.timeout = 30000;
    defPrefs.send(null);
};

var getRuleTestRegex = function (value, caseInsensitive) {
    if (value instanceof RegExp) {
        return value;
    }

    if (typeof value !== "string" || !value) {
        return null;
    }

    try {
        return new RegExp(value, caseInsensitive ? "i" : "");
    } catch (ex) {
        return null;
    }
};

var testSieveRules = function (url) {
    var normalizedUrl = url.replace(/^https?:\/\/(?:www\.)?/i, "");
    var result = {
        url: url,
        normalizedUrl: normalizedUrl,
        matches: [],
        invalidRules: 0,
    };
    var sieve = (prefs_ && Array.isArray(prefs_.sieve) && prefs_.sieve) || [];

    for (var i = 0; i < sieve.length; i++) {
        var rule = sieve[i] || {};
        var tests = [
            { type: "link", value: rule.link, insensitive: !!(rule.ci && rule.ci & 1) },
            { type: "img", value: rule.img, insensitive: !!(rule.ci && rule.ci & 2) },
        ];

        for (var j = 0; j < tests.length; j++) {
            var test = tests[j];
            if (test.value === void 0 || test.value === null || test.value === "") {
                continue;
            }

            var regex = getRuleTestRegex(test.value, test.insensitive);
            if (!regex) {
                result.invalidRules++;
                continue;
            }

            regex.lastIndex = 0;
            var match = regex.exec(normalizedUrl);
            if (!match) {
                continue;
            }

            result.matches.push({
                index: i,
                type: test.type,
                name: rule.name || rule.title || "",
                pattern: regex.source,
                flags: regex.flags,
                captures: match.slice(1),
                to: rule.to || "",
                skip_resolve: !!rule.skip_resolve,
                loop: !!rule.loop,
            });

            if (result.matches.length >= 100) {
                result.truncated = true;
                return result;
            }
        }
    }

    return result;
};

var backupPreferenceKeys = ["hz", "keys", "tls", "grants", "modlist", "sieve"];
var syncPreferenceKeys = ["hz", "keys", "tls", "grants", "modlist"];

var getPreferenceSnapshot = function (keys, callback) {
    cfg.get(keys, function (items) {
        callback(items || {});
    });
};

var getSyncStorage = function () {
    return chrome.storage && chrome.storage.sync;
};

var onMessage = function (ev, origin, postMessage) {
    var msg, e;

    // the function was called directly (not by an event)
    if (origin === null) {
        msg = ev;
    } else {
        e = Port.parse_msg(ev, origin, postMessage);
        msg = e.msg;
    }

    if (!msg.cmd) {
        return;
    }

    switch (msg.cmd) {
        case "hello":
            var wantsSieve = msg.need_sieve !== false;
            helloDiag.requests++;
            if (wantsSieve) {
                helloDiag.full++;
            } else {
                helloDiag.deferred++;
            }

            var i,
                l,
                grants,
                blockaccess = false,
                // blocked_rules = {},
                sitePrefs = {
                    hz: effectiveSiteHz(prefs_.hz, e.origin),
                    tls: Object.assign({}, prefs_.tls, { fastResolverEnabled: fastResolverEnabled }),
                    keys: prefs_.keys,
                    grants: prefs_.grants,
                },
                blockedPrefs = {
                    numpad: prefs_.hz.numpad,
                    key: prefs_.keys.hz_grants,
                    grants: prefs_.grants,
                };

            if (wantsSieve) {
                sitePrefs.sieve = prefs_.sieve;
            } else {
                sitePrefs.sievePending = true;
            }

            if (prefs_.grants) {
                grants = prefs_.grants;

                for (i = 0, l = grants.length; i < l; ++i) {
                    if (
                        grants[i].url === "*" ||
                        (grants[i].op[1] && grants[i].url.test(e.origin)) ||
                        e.origin.indexOf(grants[i].url) > -1
                    ) {
                        /*if (grants[i].op[0] === '@') {
							if (!grants[i].opts || !grants[i].opts.length) {
								continue;
							}

							clone(sitePrefs);

							for (j in grants[i].opts) {
								j = j.split('_');
								sitePrefs[j[0]][j[1].replace('-', '_')] = grants[i].opts[j.join('_')];
							}
						}
						else if (grants[i].rules) {
							k = grants[i].op[0] === '!';

							if (blockaccess && !k) {
								for (j in sitePrefs.sieve) {
									blocked_rules[j] = true;
								}
							}

							for (j = 0; j < grants[i].rules.length; ++j) {
								blocked_rules[grants[i].rules[j]] = k;
							}

							blocked_rules[':'] = true;
							blockaccess = false;
						}
						else {
							blockaccess = grants[i].op[0] === '!' ? true : false;
							blocked_rules[':'] = false;
						}*/

                        blockaccess = grants[i].op[0] === "!" ? true : false;
                    }
                }

                /*if (blocked_rules[':']) {
					sitePrefs.sieve = clone(sitePrefs.sieve);

					for (i in blocked_rules) {
						if (blocked_rules[i]) {
							delete sitePrefs.sieve[i];
						}
					}
				}*/
            }

            // TODO: do not clone modified settings, instead send the differences
            // and overwrite them in the content script
            e.postMessage({
                cmd: "hello",
                prefs: blockaccess ? blockedPrefs : sitePrefs,
                allow: !blockaccess,
            });
            break;

        case "cfg_get":
            if (!Array.isArray(msg.keys)) {
                msg.keys = [msg.keys];
            }

            cfg.get(msg.keys, function (items) {
                // Options may request rules before the first-install bundle load
                // finishes. Only initialize missing storage; an empty saved sieve
                // is an intentional user choice.
                if (msg.keys.indexOf("sieve") !== -1 && items.sieve === void 0) {
                    updateSieve(true, function (result) {
                        if (result && result.updated) items.sieve = result.updated;
                        items.modlist = items.modlist || [];
                        e.postMessage({ cfg: items });
                    });
                    return;
                }
                e.postMessage({ cfg: items });
            });
            break;

        case "cfg_del":
            if (!Array.isArray(msg.keys)) {
                msg.keys = [msg.keys];
            }

            cfg.remove(msg.keys);
            break;

        case "getLocaleList":
            var lxhr = new XMLHttpRequest();
            lxhr.overrideMimeType("application/json;charset=utf-8");
            lxhr.open(
                "GET",
                withBaseURI(document.baseURI, "locales.jsn"),
                true
            );
            lxhr.onload = function () {
                this.onload = null;
                e.postMessage(this.responseText);
            };
            lxhr.send(null);
            break;

        case "site_profile_for_tab":
            // Only the extension toolbar may request a tab's profile summary.
            if (!e || !e.origin || e.origin.split(/[?#]/)[0] !== chrome.runtime.getURL("popup.html") ||
                !Number.isInteger(msg.tabId) || msg.tabId < 0) {
                if (e) e.postMessage({ok:false,error:"Profile summary unavailable."});
                break;
            }
            chrome.tabs.get(msg.tabId, function (tab) {
                if (chrome.runtime.lastError || !tab || !tab.url) {
                    e.postMessage({ok:false,error:"Profile unavailable on this page."}); return;
                }
                var url;
                try { url = new URL(tab.url); } catch (_) {}
                if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
                    e.postMessage({ok:false,error:"Site profiles are available for HTTP(S) websites."}); return;
                }
                var host = url.hostname.toLowerCase().replace(/\.$/, "");
                if (host.length > 253 || host.split(".").some(function (part) {
                    return !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part);
                })) {
                    e.postMessage({ok:false,error:"This hostname is not supported by site profiles."}); return;
                }
                var resolved = resolveSiteProfile(prefs_.hz, host);
                e.postMessage({ok:true,host:host,configured:!!resolved.exact,
                    overrides:resolved.exact ? resolved.exact.overrides : {},
                    parents:resolved.parents,sources:resolved.sources,effective:resolved.effective});
            });
            break;

        case "site_profiles_get":
        case "site_profiles_save":
            if (!e || !e.origin || e.origin.split(/[?#]/)[0] !== chrome.runtime.getURL("options.html")) {
                if (e) e.postMessage({ok:false,error:"Site profiles are available only in extension settings."});
                break;
            }
            var currentProfiles = normalizeSiteProfiles(prefs_.hz.siteProfiles);
            if (msg.cmd === "site_profiles_get") {
                e.postMessage({ok:true,profiles:currentProfiles,global:{delay:prefs_.hz.delay,adaptiveHover:prefs_.hz.adaptiveHover,preload:prefs_.hz.preload}});
                break;
            }
            // Compare against the loaded list so another settings tab cannot
            // silently overwrite a newer edit. Validation precedes persistence.
            if (!Array.isArray(msg.profiles) || msg.profiles.length > 200 ||
                JSON.stringify(normalizeSiteProfiles(msg.profiles)) !== JSON.stringify(msg.profiles)) {
                e.postMessage({ok:false,error:"Invalid site profile list."});
                break;
            }
            if (JSON.stringify(msg.previous) !== JSON.stringify(currentProfiles)) {
                e.postMessage({ok:false,error:"Profiles changed in another tab. Reload profiles and try again."});
                break;
            }
            // Serialize the comparison and write with ordinary preference saves.
            updatePrefs({hz:{siteProfiles:msg.profiles},siteProfilesExpected:msg.previous}, function (result) {
                if (result && result.ok === false) {
                    e.postMessage(result);
                    return;
                }
                e.postMessage({ok:true,profiles:normalizeSiteProfiles(prefs_.hz.siteProfiles),global:{delay:prefs_.hz.delay,adaptiveHover:prefs_.hz.adaptiveHover,preload:prefs_.hz.preload}});
            });
            break;

        case "savePrefs":
            updatePrefs(msg.prefs);
            break;

        case "optimization_dashboard_get":
            e.postMessage({ cmd: "optimization_dashboard_get", ok: true,
                layer: SieveOptimization.info(), fastResolver: {
                    enabled: fastResolverEnabled, delayMs: 50,
                    scope: "eligible background resolutions on all websites"
                }, runtimeRuleCount: sieveRuleNamesV2.length,
                monitoring: "session-only configuration and rule-load counters; detailed capture opt-in" });
            break;

        case "fast_resolver_get":
            e.postMessage({ cmd: "fast_resolver_get", ok: true,
                enabled: fastResolverEnabled, delayMs: 50,
                appliesTo: "all background-resolved media, not video-only",
                diagnosticRule4: sieveRuleNamesV2[4] || null });
            break;

        case "fast_resolver_set":
            if (typeof msg.enabled !== "boolean") {
                e.postMessage({ cmd: "fast_resolver_set", ok: false, error: "Expected boolean enabled" });
                break;
            }
            fastResolverEnabled = msg.enabled;
            try { localStorage.setItem("imagusFastResolverEnabledV2", String(fastResolverEnabled)); } catch (_) {}
            e.postMessage({ cmd: "fast_resolver_set", ok: true,
                enabled: fastResolverEnabled, reloadRequired: true });
            break;

        case "sieve_overlay_get":
            e.postMessage({ cmd: "sieve_overlay_get", ok: true,
                overlay: SieveOptimization.info() });
            break;

        case "sieve_overlay_set":
            if (typeof msg.enabled !== "boolean") {
                e.postMessage({ cmd: "sieve_overlay_set", ok: false,
                    error: "Expected boolean enabled" });
                break;
            }
            SieveOptimization.setEnabled(msg.enabled);
            // Rebuild from the stored original, never from the runtime copy.
            cfg.get("sieve", function (items) {
                if (items && isSieveValid(items.sieve)) {
                    cacheSieve(items.sieve);
                    resolveLRU.clear();
                }
                e.postMessage({ cmd: "sieve_overlay_set", ok: true,
                    overlay: SieveOptimization.info(),
                    reloadRequired: true });
            });
            break;

        case "diag_test_rule":
            if (typeof msg.url !== "string" || !msg.url.trim()) {
                e.postMessage({
                    cmd: "diag_test_rule",
                    error: "Enter a URL or text value to test.",
                });
                break;
            }

            e.postMessage({
                cmd: "diag_test_rule",
                result: testSieveRules(msg.url.trim()),
            });
            break;

        case "sieve_recovery_list":
        case "sieve_recovery_restore":
        case "sieve_recovery_export":
            // Recovery is restricted to the extension's own options page.
            if (!e.origin || e.origin.split(/[?#]/)[0] !== chrome.runtime.getURL("options.html")) {
                e.postMessage({ok:false, error:"Recovery is available only in extension settings."});
                break;
            }
            cfg.get(["sieve", "sieve_backup", "sieve_backup_history"], function (items) {
                if (chrome.runtime.lastError) {
                    e.postMessage({ok:false,error:"Unable to read recovery history."});
                    return;
                }
                var history = buildSieveBackupHistory(items, null, null);
                if (msg.cmd === "sieve_recovery_list") {
                    e.postMessage({ok:true, activeCount:isSieveValid(items.sieve) ? Object.keys(items.sieve).length : 0,
                        backups:history.map(function (entry,index) {
                            return {index:index,at:entry.at,source:entry.source,count:Object.keys(entry.sieve).length};
                        })});
                    return;
                }
                var entry = Number.isInteger(msg.index) && history[msg.index];
                if (!entry || entry.at !== msg.at || Object.keys(entry.sieve).length !== msg.count) {
                    e.postMessage({ok:false,error:"Recovery history changed. Refresh and select again."});
                    return;
                }
                if (msg.cmd === "sieve_recovery_export") {
                    e.postMessage({ok:true,snapshot:entry});
                    return;
                }
                var restoredPrefs = {sieve:entry.sieve};
                if (Array.isArray(entry.modlist)) restoredPrefs.modlist = entry.modlist.slice();
                updatePrefs(restoredPrefs, function (result) {
                    if (result && result.ok === false) {
                        e.postMessage(result);
                        return;
                    }
                    resolveLRU.clear();
                    e.postMessage({ok:true,reloadRequired:true});
                });
            });
            break;

        case "settings_backup_create":
            getPreferenceSnapshot(backupPreferenceKeys, function (snapshot) {
                chrome.storage.local.get("imagusSettingsBackups", function (items) {
                    var backups = Array.isArray(items.imagusSettingsBackups)
                        ? items.imagusSettingsBackups
                        : [];
                    backups.unshift({ at: Date.now(), prefs: snapshot });
                    backups = backups.slice(0, 5);
                    chrome.storage.local.set(
                        { imagusSettingsBackups: backups },
                        function () {
                            e.postMessage({
                                cmd: "settings_backup_create",
                                ok: !chrome.runtime.lastError,
                                count: backups.length,
                                error:
                                    chrome.runtime.lastError &&
                                    chrome.runtime.lastError.message,
                            });
                        }
                    );
                });
            });
            break;

        case "settings_backup_restore":
            chrome.storage.local.get("imagusSettingsBackups", function (items) {
                var backups = Array.isArray(items.imagusSettingsBackups)
                    ? items.imagusSettingsBackups
                    : [];
                if (!backups.length || !backups[0] || !backups[0].prefs) {
                    e.postMessage({
                        cmd: "settings_backup_restore",
                        ok: false,
                        error: "No local backup is available.",
                    });
                    return;
                }

                updatePrefs(backups[0].prefs, function () {
                    e.postMessage({
                        cmd: "settings_backup_restore",
                        ok: true,
                        at: backups[0].at,
                    });
                });
            });
            break;

        case "settings_sync_push":
            var syncStore = getSyncStorage();
            if (!syncStore) {
                e.postMessage({
                    cmd: "settings_sync_push",
                    ok: false,
                    error: "Firefox Sync storage is unavailable.",
                });
                break;
            }
            getPreferenceSnapshot(syncPreferenceKeys, function (snapshot) {
                syncStore.set({ imagusSettingsSync: snapshot }, function () {
                    e.postMessage({
                        cmd: "settings_sync_push",
                        ok: !chrome.runtime.lastError,
                        error:
                            chrome.runtime.lastError &&
                            chrome.runtime.lastError.message,
                    });
                });
            });
            break;

        case "settings_sync_pull":
            var syncPullStore = getSyncStorage();
            if (!syncPullStore) {
                e.postMessage({
                    cmd: "settings_sync_pull",
                    ok: false,
                    error: "Firefox Sync storage is unavailable.",
                });
                break;
            }
            syncPullStore.get("imagusSettingsSync", function (items) {
                var snapshot = items && items.imagusSettingsSync;
                if (!snapshot || typeof snapshot !== "object") {
                    e.postMessage({
                        cmd: "settings_sync_pull",
                        ok: false,
                        error: "No synced preferences are available.",
                    });
                    return;
                }
                updatePrefs(snapshot, function () {
                    e.postMessage({ cmd: "settings_sync_pull", ok: true });
                });
            });
            break;

        case "update_sieve":
            updateSieve(false, function (data) {
                e.postMessage(data);
            });
            break;

        case "downloadGalleryBatch":
            e.postMessage({accepted: typeof chrome.downloads !== "undefined" && typeof window.saveGalleryBatch === "function" ? window.saveGalleryBatch(msg.items,e.isPrivate) : 0});
            break;

        case "download":
            if (typeof chrome.downloads === "undefined") {
                e.postMessage(false);
                break;
            }
            if (typeof window.saveURI === "function") {
                window.saveURI({
                    ...msg,
                    isPrivate: e.isPrivate,
                });
            }
            e.postMessage(true);
            break;

        case "history":
            if (typeof to_fromHistory === "function" && !e.isPrivate) {
                to_fromHistory(msg.url, msg.manual);
            }
            break;

        case "open":
            if (!Array.isArray(msg.url)) {
                msg.url = [msg.url];
            }

            msg.url.forEach(function (url) {
                if (!url || typeof url !== "string") {
                    return;
                }

                var params = {
                    url: url,
                    active: !msg.nf,
                };

                if (origin && origin.tab && origin.tab.id) {
                    params.openerTabId = origin.tab.id;
                }

                try {
                    Tabs.create(params);
                } catch (ex) {
                    delete params.openerTabId;
                    Tabs.create(params);
                }
            });
            break;

        case "resolve":
            diagInc("started");
            diagEvent("resolve_start", msg.url);
            // Check LRU cache before starting an XHR round-trip
            var cacheKey = makeResolveCacheKey(msg.url, msg.params.rule.id, getResolveCacheScope(origin));
            if (cacheKey !== null && resolveLRU.has(cacheKey)) {
                var cachedM = resolveLRU.get(cacheKey);
                // Refresh entry to mark it most-recently-used
                resolveLRU.delete(cacheKey);
                resolveLRU.set(cacheKey, cachedM);
                diagInc("cacheHit");
                diagInc("resolvedSent");
                diagEvent("resolve_cache_hit", msg.params.rule.id);
                e.postMessage({
                    cmd: "resolved",
                    id: msg.id,
                    m: cachedM,
                    params: msg.params,
                    cache: true,
                });
                break;
            }

            var data = {
                cmd: "resolved",
                id: msg.id,
                m: null,
                params: msg.params,
                cache_url: msg.url,
                cache_revision: getResolveCacheRevision(),
            };

            var rule = prefs_.sieve[data.params.rule.id];

            if (data.params.rule.req_res) {
                data.params.rule.req_res = sieveResLocal[data.params.rule.id];
            }

            if (data.params.rule.skip_resolve) {
                // since we didn't really fetch anything, no need to set url
                data.params.url = [""];
                diagInc("skipResolve");
                diagInc("resolvedSent");
                diagEvent("resolve_skip", data.params.rule.id);
                e.postMessage(data);
                return;
            }

            var post_params = /([^\s]+)(?: +:(.+)?)?/.exec(msg.url);
            msg.url = post_params[1];

            if (!post_params[2]) {
                post_params[2] = null;
            }

            if (rule.res === 1) {
                data.m = true;
                data.params._ = "";
                data.params.url = [post_params[1], post_params[2]];
            }

            post_params = post_params[2];
            var reqId = ++pendingResolveSeq;
            var pendingKey = getPendingResolveKey(reqId);
            // Fast path: keep full params only in background memory.
            pendingResolves[pendingKey] = {
                data: data,
                rule: rule,
                startedAt: Date.now(),
            };
            diagInc("pendingCreated");
            pendingResolves[pendingKey].timer = setTimeout(function () {
                delete pendingResolves[pendingKey];
                diagInc("pendingTimeout");
                diagEvent("pending_timeout", pendingKey);
            }, 30000);

            e.postMessage({
                cmd: "resolving",
                post_params: post_params,
                cache_revision: data.cache_revision,
                rule_id: data.params.rule.id,
                url: msg.url,
                req_id: reqId,
                resolve_id: msg.id,
            });
            break;

        case "resolve2":
            if (typeof msg.req_id !== "number") {
                break;
            }
            diagInc("resolve2Received");
            diagEvent("resolve2_received", msg.req_id);

            var resolve2Key = getPendingResolveKey(msg.req_id);
            var pending = pendingResolves[resolve2Key];

            if (!pending) {
                diagInc("missingPending");
                diagEvent("missing_pending", msg.req_id);
                if (msg.params && typeof msg.resolve_id === "number") {
                    // Backward/defensive path: resolve2 already carried params.
                    diagInc("fallbackInlineParams");
                    pending = {
                        data: {
                            cmd: "resolved",
                            id: msg.resolve_id,
                            m: null,
                            params: msg.params,
                        },
                        rule: prefs_.sieve[msg.params.rule.id],
                    };
                } else {
                    // Event page likely lost pending state; ask content script to resend params.
                    diagInc("fallbackRequested");
                    diagEvent("fallback_requested", msg.req_id);
                    storeOrphanResolvePayload(resolve2Key, {
                        url: msg.url,
                        header: msg.header,
                        base: msg.base,
                        txt: msg.txt,
                        error: msg.error,
                    });
                    e.postMessage({
                        cmd: "resolve2_need_params",
                        req_id: msg.req_id,
                    });
                    break;
                }
            }

            if (pending.timer) {
                clearTimeout(pending.timer);
                delete pendingResolves[resolve2Key];
            }
            finalizeResolve(pending, msg, e.postMessage);
            break;

        case "resolve2_params":
            if (
                typeof msg.req_id !== "number" ||
                !msg.params ||
                typeof msg.resolve_id !== "number"
            ) {
                break;
            }
            diagInc("fallbackParamsReceived");
            diagEvent("fallback_params_received", msg.req_id);

            var orphanKey = getPendingResolveKey(msg.req_id);
            var orphan = orphanResolvePayloads[orphanKey];

            if (!orphan) {
                break;
            }

            clearTimeout(orphan.timer);
            delete orphanResolvePayloads[orphanKey];

            pending = {
                data: {
                    cmd: "resolved",
                    id: msg.resolve_id,
                    m: null,
                    params: msg.params,
                },
                rule: prefs_.sieve[msg.params.rule.id],
            };

            // Recombine delayed params with saved resolve2 payload and finish normally.
            finalizeResolve(
                pending,
                {
                    url: orphan.payload.url,
                    header: orphan.payload.header,
                    base: orphan.payload.base,
                    txt: orphan.payload.txt,
                    error: orphan.payload.error,
                },
                e.postMessage
            );
            break;

        case "resolve_cache":
            // Content script sends this after successfully running a JS sieve function.
            // Store the result so future resolves for the same URL skip the XHR round-trip.
            var writeKey = makeResolveCacheKey(msg.url, msg.rule_id, getResolveCacheScope(origin));
            if (writeKey !== null && msg.cache && msg.cache_revision === getResolveCacheRevision()) {
                try {
                    var parsedCache = JSON.parse(msg.cache);
                    putResolveCache(writeKey, parsedCache);
                } catch (ex) {
                    diagInc("malformedCachePayload");
                    // Malformed cache payload — skip silently
                }
            }
            break;

        case "diag_v2_tabs":
            chrome.tabs.query({}, function (tabs) {
                var eligible = (tabs || []).filter(function (tab) {
                    return typeof tab.id === "number" && /^https?:\/\//.test(tab.url || "");
                }).map(function (tab) {
                    return { id: tab.id, title: (tab.title || "").slice(0, 100),
                        url: (tab.url || "").slice(0, 300) };
                });
                e.postMessage({ cmd: "diag_v2_tabs", tabs: eligible });
            });
            break;

        case "diag_v2":
            // Explicit tab selection avoids accidentally probing the options page.
            if (!Number.isInteger(msg.tabId) ||
                ["start", "stop", "reset", "get"].indexOf(msg.action) < 0) {
                e.postMessage({ cmd: "diag_v2", ok: false, error: "Invalid tab or action" });
                break;
            }
            chrome.tabs.get(msg.tabId, function (tab) {
                var err = chrome.runtime.lastError;
                if (err || !tab || !/^https?:\/\//.test(tab.url || "")) {
                    e.postMessage({ cmd: "diag_v2", ok: false,
                        error: err ? err.message : "Select an HTTP(S) website tab" });
                    return;
                }
                chrome.tabs.sendMessage(msg.tabId,
                    { cmd: "diag_v2", action: msg.action,
                        mode: ["fast", "hoverBalanced", "hoverResponsive"].indexOf(msg.mode) >= 0 ? msg.mode : "baseline",
                        idleOverride: msg.action === "start" && msg.idleOverride === true }, { frameId: 0 },
                    function (response) {
                        var messageError = chrome.runtime.lastError;
                        e.postMessage({ cmd: "diag_v2", tabId: msg.tabId,
                            ok: !messageError && !!response && response.ok === true,
                            error: messageError && messageError.message,
                            result: response || null });
                    });
            });
            break;

        case "diag_get":
            e.postMessage({
                cmd: "diag_get",
                diag: getDiagSnapshot(),
            });
            break;

        case "diag_set_debug":
            diagDebugEnabled = !!msg.enabled;
            if (!diagDebugEnabled) {
                diagEvents = [];
            } else {
                diagEvent("debug_mode_enabled", "");
            }
            cfg.set({ diagDebug: diagDebugEnabled });
            e.postMessage({
                cmd: "diag_set_debug",
                enabled: diagDebugEnabled,
                diag: getDiagSnapshot(),
            });
            break;

        case "diag_self_check":
            var selfCheck = {
                checkedAt: Date.now(),
                bgReady: bgReady,
                prefsLoaded: !!prefs_ && !!prefs_.hz,
                sieveLoaded: Array.isArray(prefs_.sieve) && prefs_.sieve.length > 0,
                pendingCount: Object.keys(pendingResolves).length,
                orphanCount: Object.keys(orphanResolvePayloads).length,
                resolveLRUSize: resolveLRU.size,
                resolveLRUMax: getResolveLRUMax(),
                debugMode: diagDebugEnabled,
                trustedSieveOnly:
                    !!(prefs_ && prefs_.tls && prefs_.tls.sieveTrustedOnly),
                trustedHashConfigured: /^[a-f0-9]{64}$/.test(
                    normalizeHashHex(
                        prefs_ && prefs_.tls && prefs_.tls.sieveTrustedHash
                    )
                ),
            };

            var finishSelfCheck = function () {
                selfCheck.ok =
                    selfCheck.bgReady &&
                    selfCheck.prefsLoaded &&
                    selfCheck.sieveLoaded;
                e.postMessage({
                    cmd: "diag_self_check",
                    check: selfCheck,
                });
            };

            chrome.tabs.query(
                { active: true, currentWindow: true },
                function (tabs) {
                    var activeTab = tabs && tabs[0];
                    if (!activeTab || typeof activeTab.id !== "number") {
                        selfCheck.activeTabProbe = {
                            ok: false,
                            reason: "no_active_tab",
                        };
                        chrome.permissions.contains(
                            { permissions: ["downloads"] },
                            function (hasDownloads) {
                                chrome.permissions.contains(
                                    { permissions: ["history"] },
                                    function (hasHistory) {
                                        selfCheck.permissions = {
                                            downloads: !!hasDownloads,
                                            history: !!hasHistory,
                                        };
                                        finishSelfCheck();
                                    }
                                );
                            }
                        );
                        return;
                    }

                    var pingStart = Date.now();
                    chrome.tabs.sendMessage(
                        activeTab.id,
                        { cmd: "diag_ping", ts: pingStart, collectPerf: true },
                        function (pingResp) {
                            var pingErr = chrome.runtime.lastError;
                            if (pingErr) {
                                selfCheck.activeTabProbe = {
                                    ok: false,
                                    reason: pingErr.message,
                                };
                            } else {
                                selfCheck.activeTabProbe = {
                                    ok: !!pingResp && pingResp.ok === true,
                                    latencyMs: Date.now() - pingStart,
                                    frameHref: pingResp && pingResp.href,
                                    perf: pingResp && pingResp.perf,
                                };
                            }

                            chrome.permissions.contains(
                                { permissions: ["downloads"] },
                                function (hasDownloads) {
                                    chrome.permissions.contains(
                                        { permissions: ["history"] },
                                        function (hasHistory) {
                                            selfCheck.permissions = {
                                                downloads: !!hasDownloads,
                                                history: !!hasHistory,
                                            };
                                            finishSelfCheck();
                                        }
                                    );
                                }
                            );
                        }
                    );
                }
            );
            break;

        case "diag_reset":
            resolveDiag = createResolveDiag();
            helloDiag = { requests: 0, deferred: 0, full: 0 };
            e.postMessage({
                cmd: "diag_reset",
                diag: getDiagSnapshot(),
            });
            break;

        case "toggle":
            if (msg.value)
                chrome.browserAction.setIcon({
                    path: chrome.runtime.getURL("disabled.png"),
                });
            else
                chrome.browserAction.setIcon({
                    path: chrome.runtime.getURL("icon.png"),
                });
    }

    // Chrome
    return true;
};

Port.listen(onMessageWrapper);
document.title = ":: " + app.name + " ::";

cfg.migrateOldStorage(
    ["version", "hz", "tls", "keys", "grants", "sieve"],
    function () {
        cfg.get("version", function (items) {
            var day = 24 * 3600 * 1000;
            var version = items.version || {};
            var lastCheck = version.lastCheck || 0;

            if (version.current !== app.version) {
                var oldVersion = version.current;
                version = {
                    current: app.version,
                    lastCheck: Date.now() + ((Math.random() * 15) | 0) * day,
                };
                console.info(
                    app.name +
                        " has been " +
                        (oldVersion ? "updated!" : "installed!")
                );

                cfg.set({ version: version }, function () {
                    if (oldVersion) {
                        cfg.get("sieveRepository", function (old) {
                            sieveRepository = old.sieveRepository;
                            if (
                                sieveRepository ===
                                "https://raw.githubusercontent.com/wvxwxvw/Imagus_sieve_RuBoard/master/updated.txt"
                            ) {
                                sieveRepository =
                                    "https://raw.githubusercontent.com/kuzn123/Imagus-Sieve-RuBoard/master/update.txt";

                                cfg.set({ sieveRepository: sieveRepository });
                            }
                        });
                        // Extension just updated; content scripts will reconnect fresh.
                        // drainQueue() marks background as ready (queue will be empty).
                        updateSieve(true);
                        drainQueue();
                    } else {
                        updatePrefs(null, drainQueue);
                    }
                });
                return;
            }

            updatePrefs(null, function () {
                drainQueue();

                if (!prefs_.tls.sieveAutoUpdate) {
                    return;
                }

                if (lastCheck && Date.now() - lastCheck < 15 * day) {
                    return;
                }

                var xhr = new XMLHttpRequest();
                xhr.onload = function () {
                    try {
                        // {sieve_ver: timestamp}
                        var check = JSON.parse(this.responseText);

                        if (lastCheck < check.sieve_ver) {
                            updateSieve();
                        }
                    } catch (ex) {
                        console.warn(app.name + ": update check failed!", ex);
                    }

                    version.lastCheck = Date.now();
                    cfg.set({ version: version });
                };

                xhr.open(
                    "GET",
                    withBaseURI(document.baseURI, "info.json", true)
                );
                xhr.send(null);
            });
        });
    }
);
chrome.browserAction.onClicked.addListener((a, b) => {
    if (b && b.modifiers.length) chrome.runtime.openOptionsPage();
    else chrome.tabs.sendMessage(a.id, "disable");
});

try {
    chrome.menus.create({
        title: chrome.i18n.getMessage("settings"),
        contexts: ["browser_action"],
        onclick: function () {
            chrome.runtime.openOptionsPage();
        },
    });
} catch (ex) {
    // Menu already exists from a previous background wake â€” ignore.
}

cfg.get(null, function (items) {
    prefs_ = items;
    diagDebugEnabled = !!items.diagDebug;
});
