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
