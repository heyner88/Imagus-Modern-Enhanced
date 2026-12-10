/* Extension-origin streaming surface. Initialization is authorized by extension storage,
 * never by messages from arbitrary websites. The ticket is single-use. */
(async function () {
    "use strict";
    var active, parentOrigin, token=location.hash.slice(1);
    if(parent===window || !/^[0-9]+(?:-[0-9]+){3}$/.test(token)) return;
    var key="imagus_stream_ticket_"+token;
    function send(kind, extra) {
        if(parentOrigin)parent.postMessage(Object.assign({imagusStream:kind,token:token},extra),parentOrigin);
    }
    window.addEventListener("pagehide",function(){if(active)active.dispose();});
    try {
        var stored=await browser.storage.local.get(key),d=stored[key];
        await browser.storage.local.remove(key);
        if(!d || !/^https?:\/\//.test(d.origin) || !ImagusManagedVideo.sourceDescriptor(d.src))return;
        parentOrigin=d.origin;
        active=ImagusManagedVideo.create(document.getElementById("host"),d.src,{volume:d.volume});
        if(!active)throw Error("Player unavailable");
        var p=active.player;
        p.on("error",function(){send("error");});
        p.one("loadeddata",function(){send("ready",{width:p.videoWidth(),height:p.videoHeight()});});
        p.preload("auto");
        if(d.volume===0)p.muted(true);
        p.ready(function(){var play=p.play();if(play&&play.catch)play.catch(function(){send("autoplayBlocked");});});
    } catch (_) {send("error");}
})();
