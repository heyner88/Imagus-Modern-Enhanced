/* Extension-origin streaming surface. Only its direct parent can initialize it. */
(function () {
    "use strict";
    var active, parentOrigin, token;
    function send(kind, extra) {
        if (parentOrigin) parent.postMessage(Object.assign({imagusStream:kind,token:token},extra),parentOrigin);
    }
    window.addEventListener("message", function(e) {
        var d=e.data;
        if(e.source!==parent || parent===window || active || !d || d.imagusStream!=="init" ||
            !/^https?:\/\//.test(e.origin) || typeof d.token!=="string" ||
            !ImagusManagedVideo.sourceDescriptor(d.src)) return;
        parentOrigin=e.origin;token=d.token;
        try {
            active=ImagusManagedVideo.create(document.getElementById("host"),d.src,{volume:d.volume});
            if(!active) throw Error("Player unavailable");
            var p=active.player;
            p.on("error",function(){send("error");});
            p.one("loadeddata",function(){send("ready",{width:p.videoWidth(),height:p.videoHeight()});});
            p.preload("auto");
            if(d.volume===0)p.muted(true);
            p.ready(function(){var play=p.play();if(play&&play.catch)play.catch(function(){send("autoplayBlocked");});});
        } catch (_) {send("error");}
    });
    window.addEventListener("pagehide",function(){if(active)active.dispose();});
})();
