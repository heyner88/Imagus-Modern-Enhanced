/* global buildNodes, platform, app, Port, _, cfg:true, SieveUI */
"use strict";

var input_changes = {};
var $ = function (id) {
    return document.getElementById(id);
};

var parseJSONText = function (value) {
    return JSON.parse(value.replace(/^\s*\/\/.*$/gm, ""));
};

var formatJSONValue = function (value) {
    return typeof value === "string"
        ? value
        : JSON.stringify(value, null, "\t");
};

var setSettingsStatus = function (changed, message) {
    var status = $("settings_status");
    if (!status) return;
    status.textContent = message || (changed ? "Unsaved changes" : "All changes saved");
    status.classList.toggle("dirty", !!changed);
};

var normalizeSettingsTheme = function (theme) {
    if (["LIGHT_MODERN", "DARK_MODERN", "HIGH_CONTRAST_MODERN", "SYSTEM_MODERN"].includes(theme)) {
        return theme;
    }
    if (theme === "DARK_GRAY-TREBUCHET_MS" || theme === "DARK_GRAY-ARIAL_NARROW") {
        return "DARK_MODERN";
    }
    return "LIGHT_MODERN";
};

var applySettingsTheme = function (theme) {
    theme = normalizeSettingsTheme(theme);
    var link = $("theme_stylesheet");
    if (link) link.href = "./css/" + theme + ".css";
    document.body.dataset.theme = theme;
};

var applySettingsAppearance = function () {
    if (!cfg || !cfg.hz) return;
    document.body.dataset.density = cfg.hz.uiDensity || "comfortable";
    document.documentElement.style.setProperty(
        "--accent",
        cfg.hz.uiAccent || "#4f7cff"
    );
};

var diagPanelReady = false;
var setDiagSnapshot = function (text) {
    var area = $("diag_snapshot");
    if (area) {
        area.value = text || "";
    }
};

var setDiagDebugToggle = function (enabled) {
    var chk = $("diag_debug_mode");
    if (chk) {
        chk.checked = !!enabled;
    }
};

var sendBackgroundMessage = function (payload, callback) {
    chrome.runtime.sendMessage(payload, function (response) {
        if (chrome.runtime.lastError) {
            callback(null, chrome.runtime.lastError.message);
            return;
        }

        callback(response, null);
    });
};

var initSieveRecovery = function () {
    var panel = $("sieve_recovery_panel"), list = $("sieve_recovery_list"),
        summary = $("sieve_recovery_summary"), status = $("sieve_recovery_status"),
        refresh = $("sieve_recovery_refresh");
    if (!panel || panel.recoveryReady) return;
    panel.recoveryReady = true;
    var busy = false;
    function lock(value) {
        busy = value;
        refresh.disabled = value;
        list.querySelectorAll("button").forEach(function (button) { button.disabled = value; });
    }
    function load() {
        if (busy) return;
        lock(true);
        status.textContent = "Loading recovery history...";
        sendBackgroundMessage({cmd:"sieve_recovery_list"}, function (response,error) {
            list.textContent = "";
            lock(false);
            if (error || !response || !response.ok) {
                summary.textContent = "Recovery history unavailable.";
                status.textContent = error || (response && response.error) || "Unable to load recovery history.";
                return;
            }
            summary.textContent = response.activeCount + " saved rules · " + response.backups.length + "/5 recovery points";
            status.textContent = response.backups.length ? "" : "No recovery points yet. Backups are created when saved rules change.";
            response.backups.forEach(function (entry) {
                var row = document.createElement("div"), label = document.createElement("span"),
                    button = document.createElement("button");
                row.className = "prow";
                var date = new Date(entry.at);
                label.textContent = (Number.isFinite(date.getTime()) ? date.toLocaleString() : "Unknown date") + " · " + entry.count + " rules";
                button.type = "button";
                button.textContent = "Restore";
                button.onclick = function () {
                    if (busy) return;
                    if (!window.confirm("Restore this saved ruleset (" + entry.count + " rules)? Any unsaved edits in this settings tab will be discarded. Your current saved rules will be backed up. Continue?")) return;
                    lock(true);
                    status.textContent = "Restoring...";
                    sendBackgroundMessage({cmd:"sieve_recovery_restore",index:entry.index,at:entry.at,count:entry.count},function (result,err) {
                        if (err || !result || !result.ok) {
                            lock(false);
                            status.textContent = err || (result && result.error) || "Restoration failed.";
                            return;
                        }
                        status.textContent = "Restored. Reloading settings; refresh open websites to apply the restored rules.";
                        window.alert("Sieve restored. Reload open websites to apply the restored rules.");
                        window.location.reload();
                    });
                };
                row.appendChild(label);
                row.appendChild(button);
                var exportButton = document.createElement("button");
                exportButton.type = "button";
                exportButton.textContent = "Export";
                exportButton.onclick = function () {
                    if (busy) return;
                    lock(true);
                    sendBackgroundMessage({cmd:"sieve_recovery_export",index:entry.index,at:entry.at,count:entry.count},function(result,error) {
                        lock(false);
                        if (error || !result || !result.ok || !result.snapshot) {
                            status.textContent = error || (result && result.error) || "Export failed.";
                            return;
                        }
                        download(JSON.stringify(result.snapshot.sieve,null,2),"imagus-sieve-backup-"+(Number.isFinite(entry.at)?entry.at:"legacy")+".json");
                        status.textContent = "Sieve export requested. Protected-rule metadata remains in local recovery history.";
                    });
                };
                row.appendChild(exportButton);
                list.appendChild(row);
            });
        });
    }
    refresh.onclick = load;
    panel.addEventListener("toggle", function () { if (panel.open) load(); });
};

var refreshDiagSnapshot = function (callback) {
    sendBackgroundMessage({ cmd: "diag_get" }, function (response, error) {
        var text;
        if (error) {
            text = "Diagnostics request failed: " + error;
        } else if (!response || !response.diag) {
            text = "Diagnostics are unavailable.";
        } else {
            text = JSON.stringify(response.diag, null, 2);
        }

        setDiagSnapshot(text);
        if (response && response.diag) {
            setDiagDebugToggle(response.diag.debugMode);
        }
        if (typeof callback === "function") {
            callback(text, response);
        }
    });
};

var copyDiagSnapshot = function (text) {
    if (!text) {
        return false;
    }

    var fallbackCopy = function () {
        var area = $("diag_snapshot");
        if (!area) {
            return false;
        }

        area.focus();
        area.select();

        try {
            return document.execCommand("copy");
        } catch (ex) {
            return false;
        }
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(fallbackCopy);
        return true;
    }

    return fallbackCopy();
};

var setSettingsFeatureOutput = function (text) {
    var output = $("settings_backup_output");
    if (output) {
        output.textContent = text || "";
    }
};

var runSettingsFeatureAction = function (cmd, label) {
    setSettingsFeatureOutput(label + "...");
    sendBackgroundMessage({ cmd: cmd }, function (response, error) {
        if (error) {
            setSettingsFeatureOutput(label + " failed: " + error);
            return;
        }

        if (!response || response.ok === false) {
            setSettingsFeatureOutput(
                label + " failed: " +
                    ((response && response.error) || "unknown error")
            );
            return;
        }

        setSettingsFeatureOutput(
            label + " completed.\n" + JSON.stringify(response, null, 2)
        );
    });
};

var initDiagV2 = function () {
    var selector = $("diag_v2_tab"), output = $("diag_v2_snapshot"), status = $("diag_v2_status");
    if (!selector || !output || !status) return;
    function setStatus(message) { status.textContent = message; }
    function loadTabs() {
        var previous = selector.value;
        sendBackgroundMessage({ cmd: "diag_v2_tabs" }, function (response, error) {
            selector.textContent = "";
            if (error || !response || !response.tabs) {
                setStatus("Could not list website tabs: " + (error || "unknown response"));
                return;
            }
            response.tabs.forEach(function (tab) {
                var option = document.createElement("option");
                option.value = String(tab.id);
                option.textContent = (tab.title || tab.url || "Website") + " — " + tab.url;
                selector.appendChild(option);
            });
            if (previous && Array.from(selector.options).some(function (o) { return o.value === previous; }))
                selector.value = previous;
            setStatus(response.tabs.length ? "Choose the website to measure." : "Open an HTTP(S) website first.");
        });
    }
    function command(action) {
        var tabId = Number(selector.value);
        if (!Number.isInteger(tabId) || tabId <= 0) {
            setStatus("Choose a website tab first."); return;
        }
        setStatus("Sending " + action + " to the selected website...");
        sendBackgroundMessage({ cmd: "diag_v2", action: action, tabId: tabId,
            mode: ($("diag_v2_mode") && $("diag_v2_mode").value) || "baseline",
            idleOverride: action === "start" && !!($("diag_v2_idle_override") && $("diag_v2_idle_override").checked) },
            function (response, error) {
                if (error || !response || !response.ok) {
                    setStatus("Capture failed: " + (error || (response && response.error) ||
                        "No content script on that page; try reloading the website."));
                    return;
                }
                output.value = JSON.stringify(response.result, null, 2);
                setStatus(action === "start" ? "Capture running. Hover images in the selected tab, then click Read capture." :
                    action === "stop" ? "Capture stopped. Final measurements shown below." :
                    "Capture read successfully. The selected page must remain open to retain its counters.");
            });
    }
    $("diag_v2_tabs").onclick = loadTabs;
    $("diag_v2_start").onclick = function () { command("start"); };
    $("diag_v2_read").onclick = function () { command("get"); };
    $("diag_v2_stop").onclick = function () { command("stop"); };
    loadTabs();
};

var initFastResolverV2Panel = function () {
    var enabled = $("fast_resolver_v2_enabled");
    var status = $("fast_resolver_v2_status");
    var refresh = $("fast_resolver_v2_refresh");
    if (!enabled || !status || !refresh) return;
    function show(result, error) {
        if (error || !result || !result.ok || typeof result.enabled !== "boolean") {
            status.textContent = "Fast resolver status unavailable: " +
                (error || (result && result.error) || "unknown error");
            return;
        }
        enabled.checked = result.enabled;
        status.textContent = (result.enabled ? "Fast resolver ON (50 ms)" : "Fast resolver OFF (original scheduling)") +
            (result.diagnosticRule4 ? "\nRuntime Sieve #4: " + result.diagnosticRule4 : "") +
            (result.reloadRequired ? "\nReload website tabs for the new setting." : "");
    }
    refresh.onclick = function () { sendBackgroundMessage({cmd:"fast_resolver_get"}, show); };
    enabled.onchange = function () {
        status.textContent = "Updating...";
        sendBackgroundMessage({cmd:"fast_resolver_set",enabled:enabled.checked}, show);
    };
    refresh.click();
};

var initSieveOverlayPanel = function () {
    var enabled = $("sieve_overlay_enabled");
    var status = $("sieve_overlay_status");
    var refresh = $("sieve_overlay_refresh");
    if (!enabled || !status || !refresh) return;
    function show(result, error) {
        if (error || !result || !result.ok || !result.overlay) {
            status.textContent = "Overlay status unavailable: " +
                (error || (result && result.error) || "unknown error");
            return;
        }
        enabled.checked = result.overlay.enabled;
        status.textContent = "Status: " + result.overlay.status + "\n" +
            result.overlay.reason + "\n" +
            "Source guard: " + result.overlay.guard +
            (result.reloadRequired ? "\nReload Reddit and other open website tabs to apply the change." : "");
    }
    refresh.onclick = function () {
        sendBackgroundMessage({ cmd: "sieve_overlay_get" }, show);
    };
    enabled.onchange = function () {
        status.textContent = "Updating runtime rule...";
        sendBackgroundMessage({ cmd: "sieve_overlay_set", enabled: enabled.checked }, show);
    };
    refresh.click();
};

var initOptimizationDashboard = function () {
    var refresh = $("optimization_dashboard_refresh");
    var output = $("optimization_dashboard_status");
    if (!refresh || !output) return;
    refresh.onclick = function () {
        output.textContent = "Reading effective runtime configuration...";
        sendBackgroundMessage({ cmd: "optimization_dashboard_get" }, function (response, error) {
            if (error || !response || !response.ok) {
                output.textContent = "Dashboard unavailable: " +
                    (error || (response && response.error) || "unknown error");
                return;
            }
            var layer = response.layer || {};
            var fast = response.fastResolver || {};
            var stats = layer.sessionStats || {};
            output.textContent =
                "REDDIT_post overlay: " + (layer.enabled ? "enabled" : "disabled") +
                " | effective: " + (layer.status || "unknown") + "\n" +
                (layer.reason || "") + "\n" +
                "Source guard: " + (layer.guard || "unknown") + "\n" +
                "Fast Resolver: " + (fast.enabled ? "ON (50 ms)" : "OFF (normal timing)") + "\n" +
                "Runtime Sieve rules: " + response.runtimeRuleCount + "\n" +
                "Session cache rebuilds: " + (stats.cacheRebuilds || 0) + "\n" +
                "Overlay applications: " + (stats.compatible || 0) + "\n" +
                "Upstream-change fallbacks: " + (stats.skippedChanged || 0) + "\n" +
                "Other skipped applications (disabled/customized/unavailable): " +
                  ((stats.skippedDisabled || 0) + (stats.alreadyCustomized || 0) + (stats.unavailable || 0)) + "\n" +
                "Last Sieve rebuild: " + (stats.lastRebuildAt || "not yet") + "\n" +
                "Changes to settings require website-tab reloads.";
        });
    };
    refresh.click();
};

var initExperimentalOptimizations = function () {
    var panel = $("experimental_optimizations");
    if (!panel || panel.optimizationsReady) return;
    panel.optimizationsReady = true;
    var initialized = false;
    function refresh() {
        if (!panel.open) return;
        if (!initialized) {
            initFastResolverV2Panel();
            initSieveOverlayPanel();
            initOptimizationDashboard();
            initialized = true;
        } else {
            $("fast_resolver_v2_refresh").click();
            $("sieve_overlay_refresh").click();
            $("optimization_dashboard_refresh").click();
        }
    }
    panel.addEventListener("toggle", refresh);
    refresh();
};

var initDiagPanel = function () {
    if (diagPanelReady) {
        return;
    }

    initDiagV2();
    var refreshBtn = $("diag_refresh");
    var copyBtn = $("diag_copy");
    var resetBtn = $("diag_reset");
    var debugChk = $("diag_debug_mode");
    var selfCheckBtn = $("diag_selfcheck");

    if (!refreshBtn || !copyBtn || !resetBtn || !debugChk || !selfCheckBtn) {
        return;
    }

    refreshBtn.onclick = function () {
        refreshDiagSnapshot();
    };

    copyBtn.onclick = function () {
        var text = ($("diag_snapshot") && $("diag_snapshot").value) || "";
        if (!text) {
            refreshDiagSnapshot(function (newText) {
                copyDiagSnapshot(newText);
            });
            return;
        }
        copyDiagSnapshot(text);
    };

    resetBtn.onclick = function () {
        sendBackgroundMessage({ cmd: "diag_reset" }, function (response, error) {
            if (error) {
                setDiagSnapshot("Diagnostics reset failed: " + error);
                return;
            }

            var diag = response && response.diag;
            setDiagSnapshot(
                diag
                    ? JSON.stringify(diag, null, 2)
                    : "Diagnostics reset completed."
            );
        });
    };

    debugChk.onchange = function () {
        sendBackgroundMessage(
            { cmd: "diag_set_debug", enabled: this.checked },
            function (response, error) {
                if (error) {
                    setDiagSnapshot("Failed to update debug mode: " + error);
                    refreshDiagSnapshot();
                    return;
                }

                if (response && response.diag) {
                    setDiagSnapshot(JSON.stringify(response.diag, null, 2));
                    setDiagDebugToggle(response.diag.debugMode);
                }
            }
        );
    };

    selfCheckBtn.onclick = function () {
        var out = $("diag_selfcheck_output");
        if (out) {
            out.textContent = "Running self-check...";
        }

        sendBackgroundMessage({ cmd: "diag_self_check" }, function (response, error) {
            if (!out) {
                return;
            }

            if (error) {
                out.textContent = "Self-check failed: " + error;
                return;
            }

            if (!response || !response.check) {
                out.textContent = "Self-check returned no data.";
                return;
            }

            out.textContent = JSON.stringify(response.check, null, 2);
        });
    };

    var ruleTestBtn = $("rule_test_run");
    if (ruleTestBtn) {
        ruleTestBtn.onclick = function () {
            var input = $("rule_test_url");
            var output = $("rule_test_output");
            var url = input && input.value.trim();
            if (!url) {
                if (output) output.textContent = "Enter a URL or text value first.";
                return;
            }

            if (output) output.textContent = "Testing rules...";
            sendBackgroundMessage(
                { cmd: "diag_test_rule", url: url },
                function (response, error) {
                    if (!output) return;
                    if (error) {
                        output.textContent = "Rule test failed: " + error;
                    } else if (!response || response.error) {
                        output.textContent =
                            "Rule test failed: " +
                            ((response && response.error) || "unknown error");
                    } else {
                        output.textContent = JSON.stringify(
                            response.result || {},
                            null,
                            2
                        );
                    }
                }
            );
        };
    }

    var backupActions = [
        ["settings_backup_create", "settings_backup_create", "Creating local backup"],
        ["settings_backup_restore", "settings_backup_restore", "Restoring latest backup"],
        ["settings_sync_push", "settings_sync_push", "Uploading preferences"],
        ["settings_sync_pull", "settings_sync_pull", "Downloading preferences"],
    ];
    for (var backupIndex = 0; backupIndex < backupActions.length; backupIndex++) {
        var backupButton = $(backupActions[backupIndex][0]);
        if (backupButton) {
            backupButton.onclick = (function (action) {
                return function () {
                    runSettingsFeatureAction(action[1], action[2]);
                };
            })(backupActions[backupIndex]);
        }
    }


    diagPanelReady = true;
};

var replaceSave = function (y, value) {
    y = y.parentElement.parentElement;
    y.childNodes[5].replaceWith(_("ASK_SAVE"));
    y.removeChild(y.childNodes[4]);
    var t = document.createElement("input");
    y.insertBefore(t, y.childNodes[4]);
    t.className = "normal";

    t.inputmode = "verbatim";
    t.placeholder = "folder name, no . or :";
    t.pattern = "[^.:]*$";
    t.size = 20;
    t.value = value;
    //t.id = "hz_save";
    t.name = "hz_save";
    return t;
};

var processLNG = function (nodes) {
    var els, l, args, attrs, attrnode, string;
    var i = nodes.length;

    while (i--) {
        if (nodes[i].lng_loaded) {
            continue;
        }

        els = nodes[i].querySelectorAll("[data-lng]");
        l = els.length;

        while (l--) {
            string = _(els[l].dataset["lng"]);
            attrs = els[l].dataset["lngattr"];

            if (attrs) {
                if (/^(title|placeholder)$/.test(attrs)) {
                    els[l][attrs] = string;
                }

                els[l].removeAttribute("data-lngattr");
            } else {
                platform.insertHTML(els[l], string);
            }

            els[l].removeAttribute("data-lng");

            if (els[l].dataset["lngargs"] === void 0) {
                continue;
            }

            args = els[l].dataset["lngargs"].split(" ");
            args.idx = args.length;

            while (args.idx--) {
                args[args.idx] = args[args.idx].split(":");
                args[args.idx][0] = "data-" + args[args.idx][0];
                attrnode = els[l].querySelector("[" + args[args.idx][0] + "]");

                if (!attrnode) {
                    continue;
                }

                attrs = args[args.idx][1].split(",");
                attrs.idx = attrs.length;

                while (attrs.idx--) {
                    if (!/^(href|style|target)$/i.test(attrs[attrs.idx])) {
                        continue;
                    }

                    attrnode.setAttribute(
                        attrs[attrs.idx],
                        els[l].getAttribute(
                            args[args.idx][0] + "-" + attrs[attrs.idx]
                        )
                    );
                }
            }

            els[l].removeAttribute("data-lngargs");
        }

        nodes[i].lng_loaded = true;
    }
};

var color_trans = function (node, color, time) {
    clearTimeout(node.col_trans_timer);

    if (color === null) {
        node.style.color = "";
        delete node.col_trans_timer;
        return;
    }

    node.style.color = color;
    node.col_trans_timer = setTimeout(function () {
        color_trans(node, null);
    }, time || 2000);
};

var ImprtHandler = function (caption, data_handler, hide_opts) {
    var x,
        importer = $("importer");

    processLNG([importer]);

    if (importer.data_handler !== data_handler) {
        importer.data_handler = data_handler;
        importer.lastElementChild.value = "";
        importer.firstElementChild.textContent =
            caption + " - " + _("IMPR_IMPORT");

        x = importer.querySelectorAll(".op_buttons div > div > input[id]");
        hide_opts = hide_opts || {};
        x[0].parentNode.style.display = hide_opts.clear ? "none" : "";
        x[1].parentNode.style.display = hide_opts.overwrite ? "none" : "";
        x[0].checked = x[1].checked = false;
    }

    var imprt_file = $("imprt_file");

    if (imprt_file.onchange) {
        importer.visible(true);
        return;
    }

    x[0].nextInput = x[1];

    x[0].onchange = function () {
        this.nextInput.disabled = this.checked;

        if (this.checked) {
            this.nextInput.checked = false;
        }

        this.nextInput.parentNode.lastElementChild.style.color = this.checked
            ? "silver"
            : "";
    };

    importer.visible = function (show) {
        importer.style.display = show === true ? "block" : "none";
    };

    importer.querySelector("b").onclick = importer.visible;

    importer.ondata = function (data, button) {
        var options = this.querySelectorAll('input[type="checkbox"]');

        options = {
            clear: options[0].checked,
            overwrite: options[1].checked,
        };

        if (importer.data_handler(data, options) === false) {
            color_trans(button, "red");
        } else {
            importer.visible(false);
        }
    };

    importer.readfile = function (file) {
        if (file.size > 5242880) {
            color_trans(imprt_file.parentNode, "red");
        } else {
            var reader = new FileReader();

            reader.onerror = function () {
                color_trans(imprt_file.parentNode, "red");
            };

            reader.onload = function (e) {
                try {
                    e = JSON.parse(e.target.result);
                } catch (ex) {
                    alert(_("INVALIDFORMAT"));
                    return;
                }

                importer.ondata(e, imprt_file.parentNode);
            };

            reader.readAsText(file);
        }
    };

    imprt_file.onchange = function () {
        importer.readfile(this.files[0]);
    };

    imprt_file.ondragover = function (e) {
        e.preventDefault();
    };

    imprt_file.ondragenter = function (e) {
        e.preventDefault();

        if ([].slice.call(e.dataTransfer.types, 0).indexOf("Files") > -1) {
            this.parentNode.style.boxShadow = "0 2px 4px green";
        }
    };

    imprt_file.ondragleave = function () {
        this.parentNode.style.boxShadow = "";
    };

    imprt_file.ondrop = function (e) {
        this.parentNode.style.boxShadow = "";

        if (e.dataTransfer.files.length) {
            importer.readfile(e.dataTransfer.files[0]);
        }

        e.preventDefault();
    };

    $("imprt_text").onclick = function (e) {
        var tarea = importer.lastElementChild;

        if ((e = tarea.value.trim())) {
            try {
                e = JSON.parse(e);
            } catch (ex) {
                color_trans(this, "red");
                return;
            }

            importer.ondata(e, this);
        } else {
            tarea.focus();
        }
    };

    importer.visible(true);
};

var fill_output = function (e) {
    e = e.target || e;
    var op = e.previousElementSibling;
    op.textContent = op.dataset["as_percent"]
        ? parseInt(e.value * 100, 10)
        : e.value;
};

var color_text_input = function (e) {
    e = e.type === "input" ? this : e;
    var v = /^#([\da-f]{3}){1,2}$/i.test(e.value) ? e.value : "#ffffff";
    e.previousElementSibling.value =
        v.length === 4 ? "#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3] : v;
};

var color_change = function () {
    this.nextElementSibling.value = this.value;
};

var setDefault = function (query) {
    if (!query) {
        return;
    }

    [].forEach.call(
        typeof query === "string" ? document.querySelectorAll(query) : [query],
        function (el) {
            if (el.type === "checkbox") {
                el.checked = el.defaultChecked;
            } else if (/^SELECT/i.test(el.type)) {
                // Optimize: Use for loop instead of while with decrement
                for (var i = 0; i < el.length; i++) {
                    if (el[i].hasAttribute("selected")) {
                        el.selectedIndex = i;
                        break;
                    }
                }
            } else {
                el.value = el.defaultValue;

                if (el.type === "range") {
                    fill_output(el);
                }
            }
        }
    );
};

// Derive the selector from the saved effect fields. Loading an existing
// installation must never apply the new-install preset to its preferences.
function syncPopupProfile() {
    var duration = $("hz_popupEffectDuration");
    var enabled = $("hz_popupEffectEnabled").checked;
    var animated = enabled && !$("hz_popupEffectReducedMotion").checked;
    var fade = $("hz_popupEffectFade").checked;
    var scale = $("hz_popupEffectScale").checked;
    var profile = "custom";
    if (!enabled) profile = "performance";
    else if (animated && fade && scale) {
        if (duration.valueAsNumber === 80) profile = "balanced";
        if (duration.valueAsNumber === 160) profile = "quality";
    }
    $("popup_profile").value = profile;
    // Retain the last usable duration when animation is off.
    duration.disabled = !animated || (!fade && !scale);
}

function initPopupProfile() {
    var selector = $("popup_profile");
    selector.addEventListener("change", function () {
        var selected = selector.value;
        if (selected === "custom") return;
        var animate = selected !== "performance";
        var changes = {Enabled: animate, Fade: animate, Scale: animate};
        if (animate) {
            changes.Duration = selected === "quality" ? 160 : 80;
            changes.ReducedMotion = false;
        }
        Object.keys(changes).forEach(function (key) {
            var field = $("hz_popupEffect" + key);
            var prop = field.type === "checkbox" ? "checked" : "valueAsNumber";
            if (field[prop] === changes[key]) return;
            field[prop] = changes[key];
            field.dispatchEvent(new Event("change", {bubbles: true}));
        });
        syncPopupProfile();
    });
    syncPopupProfile();
}

var load = function () {
    var fields = document.querySelectorAll(
            "input[name*=_], select[name*=_], textarea[name*=_]"
        ),
        fieldsLength = fields.length,
        i = fieldsLength,
        j,
        m,
        fld,
        fld_type,
        shosts,
        pref,
        prefs = {};

    // Optimize: Use for loop with decrement for better performance
    for (i = fieldsLength - 1; i >= 0; i--) {
        fld = fields[i];

        if (fld.disabled || fld.readOnly) {
            continue;
        }

        pref = fld.name.split("_");

        if (!prefs[pref[0]]) {
            try {
                prefs[pref[0]] = JSON.parse(cfg[pref[0]] || "{}");
            } catch (ex) {
                prefs[pref[0]] = cfg[pref[0]];
            }
        }

        if (pref[0] === "tls" && pref[1] === "sendToHosts") {
            if (Array.isArray(prefs.tls[pref[1]])) {
                shosts = [];

                for (j = 0; j < prefs.tls[pref[1]].length; ++j) {
                    shosts.push(prefs.tls[pref[1]][j].join("|"));
                }

                fld.rows = shosts.length || 1;
                fld.value = fld.defValue = shosts.join("\n");
            }
        } else if (pref[0] === "grants") {
            shosts = [];
            m = prefs.grants;

            if (m && m.length) {
                for (j = 0; j < m.length; ++j) {
                    shosts.push(
                        m[j].op === ";"
                            ? ";" + m[j].txt
                            : m[j].op +
                                  (m[j].rules || m[j].opts || "") +
                                  ":" +
                                  m[j].url
                    );
                }
            }

            fld.value = fld.defValue = shosts.join("\n");
        } else if (pref[0] === "keys") {
            m = pref[1].replace("-", "_");

            if (prefs.keys[m] !== void 0) {
                fld.value = fld.defValue = prefs.keys[m];
            }
        } else {
            if (prefs[pref[0]] && prefs[pref[0]][pref[1]] !== void 0) {
                fld_type = fld.getAttribute("type") || "text";

                if (fld.type !== fld_type) {
                    fld_type = fld.type;
                }

                if (fld_type === "checkbox") {
                    if (pref[1] == "save") {
                        if (!!chrome.downloads)
                            fld = replaceSave(
                                fld,
                                prefs[pref[0]][pref[1]] || ""
                            );
                    } else
                        fld.checked = fld.defChecked =
                            !!prefs[pref[0]][pref[1]];
                } else {
                    fld.value = fld.defValue =
                        fld.nodeName === "TEXTAREA"
                            ? formatJSONValue(prefs[pref[0]][pref[1]])
                            : prefs[pref[0]][pref[1]];

                    if (fld_type === "range") {
                        m = fld.previousElementSibling;

                        if (m && m.nodeName === "OUTPUT") {
                            fill_output(fld);
                        }

                        m = m.previousElementSibling;

                        if (m && m.getAttribute("type") === "color") {
                            m.style.opacity = fld.value;
                        }

                        fld.addEventListener("change", fill_output, false);
                    } else if (
                        fld_type === "text" &&
                        fld.previousElementSibling &&
                        fld.previousElementSibling.getAttribute("type") ===
                            "color"
                    ) {
                        fld.addEventListener("input", color_text_input, false);
                        color_text_input(fld);
                        fld.previousElementSibling.addEventListener(
                            "change",
                            color_change,
                            false
                        );
                    }
                }
            }
        }

        if (fld.type === "checkbox") {
            fld.defaultChecked = fld.checked;
        } else if (fld.nodeName.toUpperCase() === "SELECT") {
            for (j = 0; j < fld.length; ++j) {
                if (fld[j].value === fld.value) {
                    fld[j].setAttribute("selected", "");
                    break;
                }
            }
        } else {
            fld.defaultValue = fld.value;
        }
    }
};

var save = function () {
    if (SieveUI.updating) {
        SieveUI.status("Wait for the rule update to finish before saving.");
        return false;
    }
    if (SieveUI.pendingComparison && !SieveUI.finishComparison()) return false;
    var i, m, fld, fldType, host, shidx, shosts, pref;
    var fields = document.querySelectorAll(
        "input[name*=_], select[name*=_], textarea[name*=_]"
    );
    var prefs = {};
    var rgxNewLine = /[\r\n]+/;
    // rules ((?:[^,:]+,?\s*)+)?
    var rgxGrant = /^(?:(;.+)|([!~]{1,2}):(.+))/;

    if (SieveUI.loaded) {
        var sieveRules = SieveUI.prepareRules();
        if (!sieveRules) return;
        prefs.sieve = JSON.stringify(sieveRules);
        prefs.modlist = cfg.modlist;
    }

    for (i = 0; i < fields.length; ++i) {
        fld = fields[i];
        if (fld.closest("#sieve_container")) continue;
        if (fld.readOnly) {
            continue;
        }

        pref = fld.name.split("_");

        if (!prefs[pref[0]]) {
            prefs[pref[0]] = {};
        }

        if (pref[0] === "tls" && pref[1] === "sendToHosts") {
            shosts = fld.value.trim().split(rgxNewLine);
            prefs.tls[pref[1]] = [];

            for (shidx = 0; shidx < shosts.length; ++shidx) {
                host = shosts[shidx].split("|");

                if (host.length === 2) {
                    prefs.tls[pref[1]].push(host);
                }
            }
        } else if (pref[0] === "grants") {
            prefs.grants = [];

            if (fld.value === "") {
                continue;
            }

            var grant;
            var grnts = fld.value.trim().split(rgxNewLine);

            if (!grnts.length) {
                continue;
            }

            for (shidx = 0; shidx < grnts.length; ++shidx) {
                if ((grant = rgxGrant.exec(grnts[shidx].trim()))) {
                    if (grant[1]) {
                        grant[1] = grant[1].trim();
                        host = { op: ";", txt: grant[1].substr(1) };
                    } else {
                        host = { op: grant[2], url: grant[3].trim() };
                    }

                    /*if (grant[3]) {
						if (host.op[0] === '@') {
							host.opts = {};
							var rgxOpt = /(?:(?:hz|keys|tls){(?:[\w-]+\s*:\s*(?:true|false|\d+|"[^"\\]*(?:\\.[^"\\]*)*"),?)+})/g;

							console.log(grant[2], rgxOpt.exec(grant[2]));
							//@@hz{zoomresized:0}{caption:true}:^https?://maps\.google\.
							/(@@?)((?:hz|keys|tls)\|(?:[\w\-]+:\s*(?:true|false|-?\d+(?:\.\d+)?|"[^"\\]*(?:\\.[^"\\]*)*");?)+)+:(.+)/
							return;
						} else {
							host.rules = grant[3].split(',');
						}
					}*/

                    prefs.grants.push(host);
                }
            }

            fld.value = prefs.grants
                .map(function (el) {
                    return el.op === ";"
                        ? ";" + el.txt
                        : el.op + (el.rules || el.opts || "") + ":" + el.url;
                })
                .join("\n");
        } else if (pref[0] === "keys") {
            m = pref[1].replace("-", "_");
            prefs.keys[m] = fld.value;
        } else if (prefs[pref[0]]) {
            fldType = fld.getAttribute("type");

            if (fldType === "checkbox") {
                prefs[pref[0]][pref[1]] = fld.checked;
            } else if (
                fldType === "range" ||
                fldType === "number" ||
                fld.classList.contains("number")
            ) {
                prefs[pref[0]][pref[1]] = fld.min
                    ? Math.max(
                          fld.min,
                          Math.min(fld.max, parseFloat(fld.value))
                      )
                    : parseFloat(fld.value);

                if (typeof prefs[pref[0]][pref[1]] !== "number") {
                    prefs[pref[0]][pref[1]] = parseFloat(fld.defaultValue);
                }

                fld.value = prefs[pref[0]][pref[1]];
            } else {
                if (
                    fld.nodeName === "TEXTAREA" &&
                    pref[0] === "hz" &&
                    (pref[1] === "ext2" || pref[1] === "ext3")
                ) {
                    try {
                        prefs[pref[0]][pref[1]] = parseJSONText(fld.value);
                    } catch (ex) {
                        alert("Invalid JSON in " + fld.name + ".");
                        return;
                    }
                } else {
                    prefs[pref[0]][pref[1]] = fld.value;
                }
            }
        }
    }

    if (prefs.tls) {
        if (typeof prefs.tls.sieveTrustedHash === "string") {
            prefs.tls.sieveTrustedHash = prefs.tls.sieveTrustedHash
                .trim()
                .toLowerCase()
                .replace(/\s+/g, "");
        }

        if (prefs.tls.sieveTrustedOnly) {
            if (!/^[a-f0-9]{64}$/.test(prefs.tls.sieveTrustedHash || "")) {
                alert(
                    "Trusted remote sieve mode requires a valid 64-character SHA-256 hex hash."
                );
                return;
            }
        }

        if (typeof prefs.tls.resolveLRUMax === "number") {
            prefs.tls.resolveLRUMax = Math.max(
                100,
                Math.min(5000, Math.round(prefs.tls.resolveLRUMax))
            );
        }
    }

    Port.send({ cmd: "savePrefs", prefs: prefs });
    return true;
};

var download = function (data, filename, exportAsText) {
    var a = document.createElement("a");

    if (exportAsText || a.download === void 0 || !URL.createObjectURL) {
        Port.send({
            cmd: "open",
            url: "data:text/plain;charset=utf-8," + encodeURIComponent(data),
        });
        return;
    }

    var blobUrl = URL.createObjectURL(new Blob([data], { type: "text/plain" }));
    a.href = blobUrl;
    a.download = filename || "";
    a.dispatchEvent(new MouseEvent("click"));
    setTimeout(function () {
        URL.revokeObjectURL(blobUrl);
    }, 1e3);
};

var prefs = function (data, options, ev) {
    var i,
        pref_keys = ["hz", "keys", "tls", "grants", "modlist"];

    if (typeof data === "object") {
        if (JSON.stringify(data) === "{}") {
            return false;
        }

        if ((options || {}).clear) {
            Port.send({ cmd: "cfg_del", keys: Object.keys(data) });
        }

        Port.send({ cmd: "savePrefs", prefs: data });
        location.reload(true);
        return;
    }

    data = {};

    for (i = 0; i < 5; ++i) {
        if (pref_keys[i] in cfg) {
            data[pref_keys[i]] = cfg[pref_keys[i]];
        }
    }

    download(
        JSON.stringify(data, null, ev.shiftKey ? 2 : 0),
        app.name + "-conf.json",
        ev.ctrlKey
    );
};

// Index static settings only: never inspect saved values, rule contents or diagnostics.
var initSiteProfiles = function (targetHost) {
    var page = $("profiles_sec");
    if (page.profileReady) {
        if (targetHost) page.selectProfile(targetHost);
        return;
    }
    page.profileReady = true;
    var list = $("site_profiles_list"), host = $("site_profile_host"),
        mode = $("site_profile_delay_mode"), delay = $("site_profile_delay"),
        adaptive = $("site_profile_adaptive"), preload = $("site_profile_preload"),
        status = $("site_profile_status"), profiles = [], editing = null, busy = false, loaded = false;
    var preloadLabels = ["Disabled", "Minimal", "On mouseover", "On page load"];
    var subdomains = $("site_profile_subdomains"), filter = $("site_profile_filter"),
        globalValues = {delay:cfg.hz.delay,adaptiveHover:cfg.hz.adaptiveHover,preload:cfg.hz.preload};
    function updatePreview() {
        var name = host.value.trim().toLowerCase().replace(/\.$/, "");
        var effective = Object.assign({}, globalValues), sources = {};
        profiles.filter(function (p) {
            return p.host !== editing && p.includeSubdomains && name.endsWith("." + p.host);
        }).sort(function (a,b) { return a.host.length-b.host.length; }).forEach(function (p) {
            Object.keys(p.overrides).forEach(function (k) { effective[k]=p.overrides[k]; sources[k]=p.host; });
        });
        if (mode.value === "override" && delay.value !== "" && delay.checkValidity()) {
            effective.delay=Number(delay.value); sources.delay="Custom";
        }
        if (adaptive.value !== "inherit") { effective.adaptiveHover=adaptive.value==="on"; sources.adaptiveHover="Custom"; }
        if (preload.value !== "inherit") { effective.preload=Number(preload.value); sources.preload="Custom"; }
        function source(k) { return " ("+(sources[k]||"Global")+")"; }
        $("site_profile_effective").textContent = "Effective preview: " + effective.delay+" ms"+source("delay")+
            " · Adaptive Hover "+(effective.adaptiveHover?"On":"Off")+source("adaptiveHover")+
            " · Preloading "+preloadLabels[effective.preload]+source("preload");
        $("site_profile_global").textContent = "Saved global values: "+globalValues.delay+" ms · Adaptive Hover "+
            (globalValues.adaptiveHover?"on":"off")+" · Preloading "+preloadLabels[globalValues.preload];
    }
    function syncScope() {
        var name = host.value.trim().toLowerCase().replace(/\.$/, "");
        subdomains.disabled = !name.includes(".") || /^\d+(?:\.\d+){3}$/.test(name);
        if (subdomains.disabled) subdomains.checked=false;
        updatePreview();
    }
    function message(text) { status.textContent = text; }
    function lock(value) {
        busy = value;
        page.querySelectorAll("button").forEach(function (button) { button.disabled = value; });
        $("site_profile_save").disabled = value || !loaded;
    }
    function syncDelay() { delay.disabled = mode.value !== "override"; updatePreview(); }
    function edit(record) {
        editing = record ? record.host : null;
        var o = record ? record.overrides : {};
        host.value = editing || "";
        mode.value = o.delay === undefined ? "inherit" : "override";
        delay.value = o.delay === undefined ? globalValues.delay : o.delay;
        subdomains.checked = !!(record && record.includeSubdomains);
        adaptive.value = o.adaptiveHover === undefined ? "inherit" : o.adaptiveHover ? "on" : "off";
        preload.value = o.preload === undefined ? "inherit" : String(o.preload);
        syncScope(); syncDelay();
    }
    // A toolbar link is only an editor selection, never a save operation.
    // Wait for the authoritative profile list before selecting an existing entry.
    var pendingHost = null;
    page.selectProfile = function (value) {
        if (typeof value !== "string" || value.length > 253 || !value ||
            value.split(".").some(function (part) {
                return !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part);
            })) return;
        if (!loaded || busy) { pendingHost = value; return; }
        pendingHost = null;
        var record = profiles.find(function (p) { return p.host === value; });
        edit(record || null);
        host.value = value;
        syncScope();
        message(record ? "Editing " + value : "New profile for " + value);
        host.focus();
    };
    if (targetHost) page.selectProfile(targetHost);
    function render() {
        list.replaceChildren();
        if (!profiles.length) {
            var empty = document.createElement("p");
            empty.className = "field_hint";
            empty.textContent = "No site profiles yet. All websites inherit global preferences.";
            list.append(empty);
        }
        var visible = profiles.filter(function (record) { return record.host.includes(filter.value.trim().toLowerCase()); });
        if (profiles.length && !visible.length) { var emptyFilter=document.createElement("p"); emptyFilter.textContent="No matching profiles."; list.append(emptyFilter); }
        visible.forEach(function (record) {
            var row = document.createElement("div"), info = document.createElement("div"),
                title = document.createElement("strong"), summary = document.createElement("small"),
                actions = document.createElement("div"), editButton = document.createElement("button"),
                remove = document.createElement("button"), o = record.overrides;
            row.className = "site_profile_row";
            title.textContent = record.host + (record.includeSubdomains ? " (includes subdomains)" : "");
            summary.textContent = [
                "Delay: " + (o.delay === undefined ? "Inherited" : o.delay + " ms"),
                "Adaptive Hover: " + (o.adaptiveHover === undefined ? "Inherited" : o.adaptiveHover ? "On" : "Off"),
                "Preloading: " + (o.preload === undefined ? "Inherited" : preloadLabels[o.preload])
            ].join(" · ");
            info.append(title, summary);
            actions.className = "profile_actions";
            editButton.type = remove.type = "button";
            editButton.textContent = "Edit"; remove.textContent = "Delete";
            editButton.setAttribute("aria-label", "Edit " + record.host);
            remove.setAttribute("aria-label", "Delete " + record.host);
            editButton.onclick = function () { edit(record); message("Editing " + record.host); host.focus(); };
            remove.onclick = function () {
                if (!busy && confirm("Delete the profile for " + record.host + "?")) {
                    persist(profiles.filter(function (p) { return p.host !== record.host; }));
                }
            };
            actions.append(editButton, remove); row.append(info, actions); list.append(row);
        });
    }
    function persist(next) {
        if (busy || !loaded) return;
        lock(true); message("Saving profiles…");
        sendBackgroundMessage({cmd:"site_profiles_save",previous:profiles,profiles:next}, function (result,error) {
            if (error || !result || !result.ok) {
                lock(false); message(error || (result && result.error) || "Unable to save profiles."); return;
            }
            profiles = result.profiles; cfg.hz.siteProfiles = profiles; globalValues = result.global;
            render(); edit(null); lock(false); message("Profiles saved. Reload affected website tabs.");
        });
    }
    function reload() {
        if (busy) return;
        lock(true); message("Loading profiles…");
        sendBackgroundMessage({cmd:"site_profiles_get"}, function (result,error) {
            if (error || !result || !result.ok) {
                lock(false); message(error || (result && result.error) || "Unable to load profiles."); return;
            }
            profiles = result.profiles; cfg.hz.siteProfiles = profiles; globalValues = result.global; loaded = true;
            render(); edit(null); lock(false); message(profiles.length + " saved profiles");
            if (pendingHost) page.selectProfile(pendingHost);
        });
    }
    mode.addEventListener("change", syncDelay);
    host.addEventListener("input", syncScope);
    filter.addEventListener("input", render);
    [delay,adaptive,preload,subdomains].forEach(function (field) { field.addEventListener("input",updatePreview); field.addEventListener("change",updatePreview); });
    $("site_profile_new").onclick = function () { edit(null); message("New profile"); host.focus(); };
    $("site_profile_cancel").onclick = function () { edit(null); message("Edit cancelled."); };
    $("site_profile_reload").onclick = reload;
    $("site_profile_save").onclick = function () {
        var name = host.value.trim().toLowerCase().replace(/\.$/, ""), o = {};
        if (!name || name.length > 253 || name.split(".").some(function (part) {
            return !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part);
        })) { message("Enter an exact hostname, without a URL, port or wildcard."); return; }
        if (profiles.some(function (p) { return p.host === name && p.host !== editing; })) {
            message("A profile already exists for this hostname. Edit it instead."); return;
        }
        if (mode.value === "override") {
            if (!delay.value || !delay.checkValidity() || !Number.isInteger(Number(delay.value))) {
                message("Enter a whole-number delay from 0 to 5000 ms."); return;
            }
            o.delay = Number(delay.value);
        }
        if (adaptive.value !== "inherit") o.adaptiveHover = adaptive.value === "on";
        if (preload.value !== "inherit") o.preload = Number(preload.value);
        if (!Object.keys(o).length) { message("Choose at least one override, or delete the profile to inherit everything."); return; }
        var next = profiles.filter(function (p) { return p.host !== editing; });
        if (next.length >= 200) { message("The maximum is 200 site profiles."); return; }
        var record = {host:name,overrides:o};
        if (subdomains.checked && !subdomains.disabled) record.includeSubdomains = true;
        next.push(record);
        persist(next);
    };
    // Prevent Enter in the standalone editor from submitting global settings.
    page.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && event.target.matches("input,select")) {
            event.preventDefault();
        }
    });
    syncScope();
    reload();
};

var initSettingsSearch = function () {
    var input = $("search_input"), panel = $("settings_search_results"),
        list = $("settings_search_list"), status = $("settings_search_status"),
        clear = $("settings_search_clear"), menu = $("nav_menu"),
        pending = null, revealed = null, entries = [], matches = [];
    var clean = function (value) {
        return String(value || "").replace(/\s+/g, " ").trim();
    };
    var normalize = function (value) {
        return clean(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\badaptative\b/g, "adaptive");
    };
    var text = function (node) {
        if (!node) return "";
        var copy = node.cloneNode(true);
        copy.querySelectorAll("input,select,textarea,button,.checkbox,.tip").forEach(function (el) { el.remove(); });
        if (copy.dataset.lng && !copy.dataset.lngattr) {
            return clean(new DOMParser().parseFromString(_(copy.dataset.lng) || "", "text/html").body.textContent);
        }
        copy.querySelectorAll("[data-lng]:not([data-lngattr])").forEach(function (el) {
            el.textContent = new DOMParser().parseFromString(_(el.dataset.lng) || "", "text/html").body.textContent;
        });
        return clean(copy.textContent);
    };
    var add = function (route, target, label, keywords) {
        if (!target || !label) return;
        var previous = entries.find(function (item) { return item.target === target; });
        if (previous) { previous.key += " " + normalize(label + " " + keywords); return; }
        var category = text(menu.querySelector('a[href="#' + route + '"]'));
        var advanced = !!target.closest(".advanced") || route === "downloads";
        var group = target.closest("fieldset");
        var legend = group && group.querySelector("legend");
        keywords += " " + (legend ? text(legend) : "");
        entries.push({route:route, target:target, label:label, category:category,
            advanced:advanced, key:normalize([label, category, keywords].join(" "))});
    };
    var platformHidden = function (node) {
        return ["opera","firefox","chrome","safari","maxthon"].some(function (name) {
            // The body itself carries the platform class; only a marked
            // descendant represents a platform-hidden control or group.
            var marker = node.closest("." + name);
            return document.body.classList.contains(name) && marker && marker !== document.body;
        });
    };
    // Discover controls rather than guessing which row layouts contain settings.
    // Stable IDs/names make every eligible control independently searchable.
    var controlKey = function (field) { return field.id || field.name; };
    var wordsFor = function (value) {
        return String(value || "").replace(/^(hz|tls|keys)_/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
    };
    var attributeText = function (field, attr) {
        return field.dataset.lng && field.dataset.lngattr === attr
            ? clean(new DOMParser().parseFromString(_(field.dataset.lng) || "", "text/html").body.textContent)
            : field.getAttribute(attr) || "";
    };
    Array.from(menu.querySelectorAll("a[href]")).forEach(function (link) {
        var page = $(link.hash.slice(1) + "_sec");
        if (!page) return;
        page.querySelectorAll("input, select, textarea").forEach(function (field) {
        if (!controlKey(field) || field.readOnly || field.type === "hidden" || platformHidden(field) ||
            field.closest("#sieve_container, #sieve_recovery_panel, #sieve_tips")) return;
        var section = field.closest("section"), route = section.id.replace(/_sec$/, "");
        var row = field.closest(".prow, .shortcuts > label, li, label") || field;
        var labels = Array.from(field.labels || []).filter(function (label) {
            return !label.classList.contains("checkbox");
        }).map(text).filter(Boolean);
        var group = row.closest("fieldset");
        var label = labels.join(" / ") || attributeText(field, "aria-label") || text(row) ||
            attributeText(field, "title") || attributeText(field, "placeholder") ||
            text(group && group.querySelector("legend")) || wordsFor(controlKey(field));
        var options = field.tagName === "SELECT" && field.id !== "diag_v2_tab"
            ? Array.from(field.options).map(text).join(" ") : "";
        var keywords = [controlKey(field), wordsFor(field.name), wordsFor(field.id),
            attributeText(field, "title"), attributeText(field, "placeholder"), options,
            text(group && group.querySelector("legend"))].join(" ");
        // Individual controls may share a row (e.g. paired shortcuts).
        add(route, field, label, keywords);
        });
    });
    add("settings", $("tls_advanced"), text(document.querySelector('label[for="tls_advanced"]:not(.checkbox)')) || "Advanced", "advanced settings show options tls_advanced");
    // Explicit canonical aliases for common preferences, independent of the
    // translated DOM and the generic row discovery path.
    [["performance","hz_adaptiveHover","Adaptive Hover","adaptative hover responsiveness speed"],
     ["media","hz_displayFit","Fit mode","image display fit contain cover fill"],
     ["media","hz_imageSmoothing","Image smoothing","image display quality"],
     ["media","hz_backdropColor","Backdrop color","image display background"],
     ["media","hz_backdropOpacity","Backdrop opacity","image display background"],
     ["media","hz_backdropEnabled","Dim page behind popup","image display backdrop"],
     ["media","hz_popupRadius","Popup corner radius","image display radius"]].forEach(function (item) {
        var field = $(item[1]);
        if (!field) return;
        var target = field;
        var existing = entries.find(function (entry) { return entry.target === target; });
        if (existing) existing.key += " " + normalize(item[2] + " " + item[3]);
        else add(item[0], target, item[2], item[2] + " " + item[3]);
    });
    [["profiles","site_profile_new","New site profile","website domain hostname custom override per site"],
     ["profiles","site_profile_reload","Reload site profiles","refresh saved website profiles"],
     ["downloads","downloads_sec","External tools","send image hosts"],
     ["grants","grants","Website permissions and exclusions","grants allow block"],
     ["sieve","sieve_recovery_panel","Sieve Recovery","backup restore rules"],
     ["sieve","sieve_search","Search Sieve rules","filter rule names"],
     ["info","fast_resolver_v2_enabled","Fast Resolver","50 ms resolver scheduling"],
     ["info","sieve_overlay_enabled","Local Sieve optimization layer","Reddit optimization"],
     ["info","optimization_dashboard_refresh","Optimization dashboard","performance status"],
     ["info","diag_v2_mode","Developer diagnostics","video preview timing capture"],
     ["info","diag_debug_mode","Advanced diagnostics","debug self check"],
     ["info","rule_test_url","Rule tester","test URL match"]].forEach(function (item) {
        var target = item[1] === "downloads_sec" ? document.querySelector('[name="tls_sendToHosts"]') : $(item[1]);
        add(item[0], target, item[2], item[3]);
    });
    function removeReveal() {
        if (!revealed) return;
        revealed.classList.remove("settings_search_hit");
        if (revealed.dataset.searchFocus === "1") {
            revealed.removeAttribute("tabindex");
            delete revealed.dataset.searchFocus;
        }
        revealed = null;
    }
    function close() {
        panel.hidden = true;
        input.setAttribute("aria-expanded", "false");
        clear.hidden = !input.value;
    }
    function showTarget(item) {
        if (!item || !item.target.isConnected) return;
        removeReveal();
        var target = item.target;
        // Reveal the matching advanced setting temporarily, not its stored preference.
        var hit = target.closest(".prow, .shortcuts > label, li, label") || target;
        if (target.id === "tls_advanced") hit = target.parentElement;
        if (target.id !== "tls_advanced" && target.matches("input, select, textarea") && !target.closest(".prow, li, label")) hit = target;
        if (target.id === "sieve_recovery_panel") hit = target;
        for (var detail = target.closest("details"); detail; detail = detail.parentElement.closest("details")) detail.open = true;
        hit.classList.add("settings_search_hit");
        revealed = hit;
        if (!hit.hasAttribute("tabindex")) {
            hit.tabIndex = -1;
            hit.dataset.searchFocus = "1";
        }
        hit.focus({preventScroll:true});
        hit.scrollIntoView({block:"center", inline:"nearest"});
    }
    function choose(item) {
        if (!item) return;
        input.value = "";
        close();
        if (menu.active && menu.active.hash === "#" + item.route) showTarget(item);
        else {
            pending = item;
            location.hash = item.route;
        }
    }
    // Registered after the existing hash handler; that handler owns section loading.
    window.addEventListener("hashchange", function () {
        removeReveal();
        if (pending && menu.active && menu.active.hash === "#" + pending.route) showTarget(pending);
        pending = null;
        close();
    });
    function render() {
        var query = normalize(input.value), words = query.split(" ").filter(Boolean);
        clear.hidden = !input.value;
        list.replaceChildren();
        matches = [];
        if (!words.length) { close(); return; }
        matches = entries.filter(function (item) {
            return words.every(function (word) { return item.key.includes(word); });
        }).sort(function (a,b) {
            return Number(normalize(b.target.id || b.target.name) === query) - Number(normalize(a.target.id || a.target.name) === query) || Number(normalize(b.label).includes(query)) - Number(normalize(a.label).includes(query));
        });
        status.textContent = matches.length ? matches.length + " matching settings" : "No matching settings";
        matches.forEach(function (item) {
            var button = document.createElement("button"), title = document.createElement("span"), category = document.createElement("small");
            button.type = "button";
            button.dataset.settingKey = item.target.id || item.target.name || "";
            title.textContent = item.label;
            category.textContent = item.category + (item.advanced ? " · Advanced" : "");
            button.append(title, category);
            button.addEventListener("click", function () { choose(item); });
            list.append(button);
        });
        panel.hidden = false;
        input.setAttribute("aria-expanded", "true");
    }
    input.addEventListener("input", render);
    input.addEventListener("focus", function () { if (input.value) render(); });
    clear.addEventListener("click", function () { input.value = ""; close(); input.focus(); });
    input.parentElement.addEventListener("keydown", function (event) {
        var buttons = Array.from(list.querySelectorAll("button")), index = buttons.indexOf(document.activeElement);
        if (event.key === "Escape") {
            event.preventDefault(); input.value = ""; close(); input.focus(); return;
        }
        if (event.key === "Enter" && event.target === input) {
            event.preventDefault();
            if (!panel.hidden) choose(matches[0]);
            return;
        }
        if (panel.hidden) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!buttons.length) return;
            var next = event.key === "ArrowDown" ? Math.min(index + 1, buttons.length - 1) : index - 1;
            if (next < 0) input.focus(); else buttons[next].focus();
        }
    });
    document.addEventListener("pointerdown", function (event) {
        if (!input.parentElement.contains(event.target)) close();
    });
};

window.onhashchange = function () {
    var section,
        args = [],
        menu = $("nav_menu"),
        old = (menu && menu.active && menu.active.hash.slice(1)) || "settings",
        hash = location.hash.slice(1) || "settings";

    if (hash.indexOf("/") > -1) {
        args = hash.split("/");
        hash = args.shift();
    }

    // Only navigate to supported routes; preserve the historical #settings link.
    var route = Array.from(menu.querySelectorAll("a[href]")).find(function (link) {
        return link.hash === "#" + hash;
    });
    if (!route || !$(hash + "_sec")) hash = "settings";
    section = $(hash + "_sec");

    if (!section.lng_loaded) {
        if (hash === "sieve") {
            Port.listen(function (d) {
                Port.listen(null);

                if (!d) return;
                d = d.data || d;
                cfg.sieve = d.cfg.sieve;
                cfg.modlist = d.cfg.modlist;
                SieveUI.load();
                $("sieve_search").focus();
            });
            Port.send({ cmd: "cfg_get", keys: ["sieve", "modlist"] });
        } else if (hash === "grants") {
            section.querySelector(".action_buttons").onclick = function (e) {
                if (e.target.textContent === "≡") {
                    $("grants_help").style.display =
                        $("grants_help").style.display === "block"
                            ? "none"
                            : "block";
                }
            };
        } else if (hash === "info") {
            if (args[0]) {
                $(
                    args[0] === "0" ? "app_installed" : "app_updated"
                ).style.display = "block";
            }

            section.querySelector("h3:not([data-lng])").textContent =
                " v" + app.version;
            initDiagPanel();

            Port.listen(function (response) {
                Port.listen(null);

                var alpha2,
                    td2,
                    locales = [];
                var lng_map = function (el, idx) {
                    el.name =
                        (el.name || el.fullname || "") +
                            (el.fullname && el.name
                                ? " (" + el.fullname + ")"
                                : "") ||
                        el.email ||
                        el.web;

                    if (idx) {
                        td2.nodes.push(", ");
                    }

                    td2.nodes.push(
                        el.email || el.web
                            ? {
                                  tag: "a",
                                  attrs: {
                                      href: el.email
                                          ? "mailto:" + el.email
                                          : el.web,
                                  },
                                  text: el.name,
                              }
                            : el.name
                    );
                };

                var locales_json = JSON.parse(response);

                for (alpha2 in locales_json) {
                    if (alpha2 === "_") {
                        continue;
                    }

                    td2 = { tag: "td" };

                    locales.push({
                        tag: "tr",
                        nodes: [
                            {
                                tag: "td",
                                attrs: locales_json[alpha2]["%"]
                                    ? { title: locales_json[alpha2]["%"] + "%" }
                                    : null,
                                text: alpha2 + ", " + locales_json[alpha2].name,
                            },
                            td2,
                        ],
                    });

                    if (locales_json[alpha2].translators) {
                        td2.nodes = [];
                        locales_json[alpha2].translators.forEach(lng_map);
                    } else {
                        td2.text = "anonymous";
                    }
                }

                buildNodes($("locales_table"), locales);
            });
            Port.send({ cmd: "getLocaleList" });
        }
    }

    if (old !== hash && (old = $(old + "_sec"))) {
        old.style.display = "none";
    }

    if (section) {
        processLNG([section]);
        section.style.display = "block";
    }

    if (hash === "sieve") initSieveRecovery();
    if (hash === "profiles") {
        var profileHost;
        try { profileHost = args.length === 1 ? decodeURIComponent(args[0]) : null; } catch (_) {}
        initSiteProfiles(profileHost);
    }

    if (hash === "info") {
        initExperimentalOptimizations();
        initDiagPanel();
        refreshDiagSnapshot();
    }

    if (menu.active) {
        menu.active.classList.remove("active");
        menu.active.removeAttribute("aria-current");
    }

    if ((menu.active = menu.querySelector('a[href="#' + hash + '"]'))) {
        menu.active.classList.add("active");
        menu.active.setAttribute("aria-current", "page");
    }
};

window.addEventListener(
    "load",
    function () {
        var tmp = $("app_version");
        tmp.textContent = app.name + " v" + app.version;

        ["opera", "firefox", "chrome", "safari", "maxthon"].some(function (el) {
            if (platform[el]) {
                document.body.classList.add(el);
                return true;
            }

            return false;
        });

        var menu = $("nav_menu");

        processLNG([menu, $("right_panel").firstElementChild]);

        var loaderFile = $("hz_LDRfile");
        if (loaderFile) {
            loaderFile.addEventListener("change", function () {
                var file = this.files && this.files[0];
                var reader;
                var target = $("hz_LDRsrc");

                if (!file || !target) return;
                if (file.size > 1024 * 1024) {
                    alert("Please choose a loader image smaller than 1 MB.");
                    this.value = "";
                    return;
                }

                reader = new FileReader();
                reader.onload = function () {
                    target.value = reader.result || "";
                    target.dispatchEvent(new Event("input", { bubbles: true }));
                    target.dispatchEvent(new Event("change", { bubbles: true }));
                };
                reader.readAsDataURL(file);
            });
        }

        if (
            (tmp = document.querySelectorAll(
                'input[type="color"] + output + input[type="range"], textarea[name="tls_sendToHosts"], textarea[name*="hz_ext"]'
            ))
        ) {
            var range_onchange = function () {
                this.parentNode.firstElementChild.style.opacity = this.value;
            };

            [].forEach.call(tmp, function (el) {
                if (el.nodeName === "TEXTAREA") {
                    el.oninput = function () {
                        this.rows = Math.min(
                            (this.value.match(/(?:\n|\r\n?)/g) || []).length +
                                1,
                            10
                        );
                    };
                } else {
                    el.onchange = range_onchange;
                }
            });
        }

        menu.onclick = function (e) {
            if (e.target.hash) {
                e.preventDefault();
                location.hash = e.target.hash;
            }
        };

        document.forms[0].addEventListener(
            "keydown",
            function (e) {
                if (
                    e.repeat ||
                    !e.target.name ||
                    e.target.name.indexOf("keys_") !== 0 ||
                    e.key == "Meta" ||
                    e.key == "OS"
                ) {
                    return;
                }

                e.stopPropagation();
                e.preventDefault();

                color_trans(e.target, null);
                var hotkey = parseHotkey(e, $("hz_numpad").checked);
                var del_key = $("keys_del");
                var keys = document.body.querySelectorAll(
                    'input[name^="keys_"]'
                );
                if (hotkey === del_key.value) {
                    hotkey = "";
                } else {
                    for (var i = 0; i < keys.length; ++i) {
                        if (keys[i].value !== hotkey) {
                            continue;
                        }

                        if (e.target !== keys[i]) {
                            color_trans(e.target, "red");
                        }

                        return false;
                    }
                }

                e.target.value = hotkey;

                hotkey = "";
                document.forms[0].onchange(e);
            },
            false
        );

        document.forms[0].addEventListener(
            "contextmenu",
            function (e) {
                e.stopPropagation();
                var t = e.target;

                if (t.classList.contains("checkbox")) {
                    t = t.previousElementSibling;
                }

                if (!t.name || t.name.indexOf("_") === -1) {
                    return;
                }

                if (e.ctrlKey) {
                    e.preventDefault();
                    setDefault(t);
                    document.forms[0].onchange({ target: t });
                } else if (e.shiftKey && t.name.indexOf("_") > -1) {
                    e.preventDefault();
                    t = t.name.split("_");
                    e = {};
                    t[2] = JSON.parse(cfg[t[0]]);

                    if (t[1]) {
                        e[t[0]] = {};
                        e[t[0]][t[1]] = t[2][t[1]];
                    } else {
                        e[t[0]] = t[2];
                    }

                    alert(JSON.stringify(e));
                }
            },
            false
        );

        // leave it callable
        document.forms[0].onchange = function (e) {
            if (e.stopPropagation) {
                e.stopPropagation();
            }

            var defval,
                t = e.target;

            if (t.id && t.id.startsWith("hz_popupEffect")) syncPopupProfile();
            if (t.form_saved) {
                delete t.form_saved;
            } else if (
                t.parentNode.dataset["form"] ||
                t.parentNode.parentNode.dataset["form"]
            ) {
                defval = "default";
            } else if (t.name.indexOf("_") > 0) {
                defval = "def";
            }

            if (!defval) {
                return;
            }
            if (t.id === "hz_settingsCSS") {
                applySettingsTheme(t.value);
                input_changes[t.name] = true;
                $("save_button").style.color = "#e03c00";
                setSettingsStatus(true);
                return;
            }
            if (t.id === "hz_uiAccent") {
                document.documentElement.style.setProperty("--accent", t.value);
            } else if (t.id === "hz_uiDensity") {
                document.body.dataset.density = t.value;
            }
            if (
                (t.type === "checkbox" &&
                    t[defval + "Checked"] !== t.checked) ||
                (t.type !== "checkbox" && t[defval + "Value"] != t.value)
                // != is not a mistake
            ) {
                if (t.checked == true) {
                    if (t.name == "hz_history") {
                        chrome.permissions.request(
                            {
                                permissions: ["history"],
                            },
                            (response) => {
                                if (response == true) {
                                    t.checked = true;
                                    input_changes[t.name] = true;
                                } else t.checked = false;
                            }
                        );
                    } else if (t.name == "hz_save") {
                        chrome.permissions.request(
                            {
                                permissions: ["downloads"],
                            },
                            (response) => {
                                if (response == true) {
                                    replaceSave(t, "");
                                    save();
                                } else t.checked = false;
                            }
                        );
                    } else input_changes[t.name] = true;
                } else input_changes[t.name] = true;
            } else delete input_changes[t.name];

            $("save_button").style.color = Object.keys(input_changes).length
                ? "#e03c00"
                : "";
            setSettingsStatus(Object.keys(input_changes).length > 0);
        };

        var reset_button = $("reset_button");

        reset_button.reset = function () {
            delete reset_button.pending;
            reset_button.style.color = "#000";
        };

        reset_button.addEventListener(
            "click",
            function (e) {
                if (reset_button.pending) {
                    if (e.ctrlKey) {
                        e.preventDefault();
                        e = ["", "input,", "select,", "textarea"];
                        setDefault(
                            e.join((menu.active ? menu.active.hash : "#settings") + "_sec ")
                        );
                        e = "lime";
                    } else {
                        e = "green";
                    }

                    clearTimeout(reset_button.pending);
                    reset_button.pending = setTimeout(reset_button.reset, 2000);
                    reset_button.style.color = e;
                    reset_button.nextElementSibling.style.color = "#e03c00";
                    input_changes["form_reset"] = true;

                    // it should happen after the reset, so delay it a bit
                    setTimeout(function () {
                        // the value of output elements would be cleared on reset
                        [].forEach.call(
                            document.querySelectorAll(
                                'output + input[type="range"]'
                            ) || [],
                            fill_output
                        );
                        syncPopupProfile();
                        applySettingsTheme($("hz_settingsCSS").value);
                        document.body.dataset.density = $("hz_uiDensity").value;
                        document.documentElement.style.setProperty("--accent", $("hz_uiAccent").value);
                    }, 0xf);

                    return;
                }

                reset_button.style.color = "orange";
                reset_button.pending = setTimeout(reset_button.reset, 2000);
                e.preventDefault();
            },
            false
        );

        $("save_button").addEventListener(
            "click",
            function (e) {
                e.preventDefault();
                if (
                    !document.querySelector(".normal") ||
                    document.querySelector(".normal").reportValidity()
                ) {
                    if (save()) {
                        color_trans(this, "green");
                        setSettingsStatus(false, "All changes saved");
                    }
                }
            },
            false
        );

        $("import").onclick = function () {
            ImprtHandler(_("SC_PREFS"), prefs, {
                overwrite: 1,
            });
        };

        $("export").onclick = (e) => prefs(0, 0, e);

        [].forEach.call(
            document.body.querySelectorAll(".action_buttons") || [],
            function (el) {
                el.onmousedown = function (e) {
                    e.preventDefault();
                };
            }
        );
        Port.listen(function (d) {
            if (!d || !d.cfg) {
                return;
            }

            Port.listen(null);
            cfg = d.cfg;
            cfg.hz.settingsCSS = normalizeSettingsTheme(cfg.hz.settingsCSS);
            applySettingsTheme(cfg.hz.settingsCSS);
            applySettingsAppearance();
            load();
            initPopupProfile();
            window.onhashchange();

            var advanced_prefs = $("tls_advanced");
            advanced_prefs.onchange = function () {
                document.body.classList[this.checked ? "add" : "remove"](
                    "advanced"
                );
            };

            advanced_prefs.onchange();

            initSettingsSearch();

            document.body.style.display = "block";
        });
        Port.send({ cmd: "cfg_get", keys: ["hz", "keys", "tls", "grants"] });
    },
    false
);
