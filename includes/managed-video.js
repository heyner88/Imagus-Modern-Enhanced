/* Managed Video.js adapter. Not enabled in the manifest until packaging
 * and browser qualification are complete. No remote executable loading. */
(function(root){
    "use strict";
    function sourceDescriptor(input) {
        if(typeof input!=="string") return null;
        try {
            var u=new URL(input);
            if(!/^https?:$/.test(u.protocol)||u.username||u.password) return null;
            var type=/\.m3u8$/i.test(u.pathname)?"application/x-mpegURL":
                /\.mpd$/i.test(u.pathname)?"application/dash+xml":null;
            // Explicit sieve format markers only; never infer from arbitrary query values.
            if(!type && /^#(?:m3u8|mpd)$/i.test(u.hash) && !/\.(?:mp4|webm|m4v|mov|jpg|jpeg|png|gif|webp|avif)$/i.test(u.pathname)) {
                type=u.hash.toLowerCase()==="#mpd"?"application/dash+xml":"application/x-mpegURL";
            }
            return type?{src:input,type:type}:null;
        } catch (_) {return null;}
    }
    // Community [Extension] handoff: a placeholder and a leading metadata tag.
    // Parse in an inert template; never attach or execute the supplied markup.
    function communitySource(route,data,doc) {
        if(route!=="imagus://extension" || !Array.isArray(data) || data.length!==2 ||
            typeof data[0]!=="string" || !/^(?:\/\/)?data:image\/svg\+xml,/i.test(data[0]) ||
            typeof data[1]!=="string" || !/^<imagus-extension\s/i.test(data[1])) return null;
        var match=/^(<imagus-extension\s[^>]*><\/imagus-extension>)([\s\S]*)$/i.exec(data[1]);
        if(!match || /<\/?imagus-extension\b/i.test(match[2])) return null;
        var t=doc.createElement("template");
        t.innerHTML=match[1];
        var e=t.content.firstElementChild;
        if(!e || e.localName!=="imagus-extension" || e.getAttribute("type")!=="videojs" ||
            e.attributes.length!==2 || !e.hasAttribute("url") || e.childNodes.length) return null;
        var source=sourceDescriptor(e.getAttribute("url"));
        return source?{src:source.src,caption:match[2]}:null;
    }
    function create(host,input,options) {
        var source=sourceDescriptor(input);
        if(!source||!host||typeof root.videojs!=="function") return null;
        options=options||{};
        var doc=host.ownerDocument, shell=doc.createElement("div"), video=doc.createElement("video");
        shell.className="imagus-managed-video";
        video.className="video-js";
        video.playsInline=true;
        shell.appendChild(video);
        host.appendChild(shell);
        var player, disposed=false;
        function dispose(){
            if(disposed) return;
            disposed=true;
            try {if(player&&!player.isDisposed()) player.dispose();}
            finally {shell.remove();}
        }
        try {
            player=root.videojs(video,{controls:true,autoplay:false,preload:"metadata",
                fluid:false,fill:true,playbackRates:[0.5,1,1.25,1.5,2]});
            player.volume(Math.max(0,Math.min(1,Number.isFinite(options.volume)?options.volume:1)));
            player.src(source);
            return {element:shell,player:player,dispose:dispose,
                moveTo:function(target){
                    if(disposed||!target||target.ownerDocument!==doc||!target.isConnected) return false;
                    target.appendChild(shell);
                    return true;
                }};
        } catch(error){dispose();throw error;}
    }
    var api={sourceDescriptor:sourceDescriptor,communitySource:communitySource,create:create};
    if(typeof module==="object"&&module.exports) module.exports=api;
    else root.ImagusManagedVideo=api;
})(typeof globalThis!=="undefined"?globalThis:this);
