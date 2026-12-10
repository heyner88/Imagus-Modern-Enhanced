"use strict";

var openOptions = function (hash) {
    var url = chrome.runtime.getURL("options.html") + (hash || "");
    if (hash) {
        chrome.tabs.create({ url: url });
    } else if (chrome.runtime.openOptionsPage) {
        chrome.runtime.openOptionsPage();
    } else {
        chrome.tabs.create({ url: url });
    }
    window.close();
};

document.getElementById("open_options").onclick = function () {
    openOptions();
};
document.getElementById("open_sieve").onclick = function () {
    openOptions("#sieve");
};
document.getElementById("open_diagnostics").onclick = function () {
    openOptions("#info");
};
document.getElementById("toggle_tab").onclick = function () {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        var tab = tabs && tabs[0];
        if (!tab || typeof tab.id !== "number") return;
        chrome.tabs.sendMessage(tab.id, "disable", function () {
            var status = document.getElementById("popup_status");
            if (chrome.runtime.lastError) {
                status.textContent = "Unavailable on this page.";
            } else {
                status.textContent = "Toggled for the current tab.";
            }
        });
    });
};

var loadCurrentSiteProfile = function (tabId) {
    var host = document.getElementById("profile_host"),
        summary = document.getElementById("profile_summary"),
        values = document.getElementById("profile_values"),
        button = document.getElementById("open_site_profile");
    host.textContent = "Current website";
    summary.textContent = "Checking site profile…";
    button.disabled = true;
    button.onclick = null;
    values.hidden = true;
    if (!Number.isInteger(tabId) || tabId < 0) {
        summary.textContent = "No website tab available.";
        return;
    }
    chrome.runtime.sendMessage({cmd:"site_profile_for_tab",tabId:tabId}, function (result) {
        if (chrome.runtime.lastError || !result || !result.ok) {
            summary.textContent = (result && result.error) || "Profile unavailable on this page.";
            return;
        }
        host.textContent = result.host;
        summary.textContent = result.configured ? "Custom profile configured" : result.parents.length ? "Inherited from " + result.parents[result.parents.length-1] : "Using global preferences";
        var labels = ["Disabled","Minimal","On mouseover","On page load"];
        function display(id, key, value) {
            document.getElementById(id).textContent = value +
                (result.sources[key] === result.host ? " · Custom" : result.sources[key] ? " · " + result.sources[key] : " · Global");
        }
        display("profile_delay","delay",result.effective.delay+" ms");
        display("profile_adaptive","adaptiveHover",result.effective.adaptiveHover?"Enabled":"Disabled");
        display("profile_preload","preload",labels[result.effective.preload]);
        values.hidden = false;
        button.textContent = result.configured ? "Edit site profile" : "Create site profile";
        button.onclick = function () { openOptions("#profiles/"+encodeURIComponent(result.host)); };
        button.disabled = false;
    });
};
chrome.tabs.query({active:true,currentWindow:true}, function (tabs) {
    if (chrome.runtime.lastError) { loadCurrentSiteProfile(null); return; }
    loadCurrentSiteProfile(tabs && tabs[0] && tabs[0].id);
});
