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
    // Parse only the two permitted metadata attributes, without an HTML sink.
    function communitySource(route,data,doc) {
        if(route!=="imagus://extension" || !Array.isArray(data) || data.length!==2 ||
            typeof data[0]!=="string" || !/^(?:\/\/)?data:image\/svg\+xml,/i.test(data[0]) ||
            typeof data[1]!=="string" || !/^<imagus-extension\s/i.test(data[1])) return null;
        var match=/^<imagus-extension([\s\S]*?)><\/imagus-extension>([\s\S]*)$/i.exec(data[1]);
        if(!match || /<\/?imagus-extension\b/i.test(match[2])) return null;
        // Accept quoted/unquoted HTML attributes, in either order. Reject duplicates,
        // unknown attributes, malformed input and raw markup in attribute values.
        var rest=match[1], attrs=Object.create(null);
        var attr=/^[\t\n\f\r ]+(type|url)[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"<>]*)"|'([^'<>]*)'|([^\t\n\f\r "'=<>`]+))/i;
        while(!/^[\t\n\f\r ]*$/.test(rest)) {
            var a=attr.exec(rest);
            if(!a) return null;
            var name=a[1].toLowerCase();
            if(Object.prototype.hasOwnProperty.call(attrs,name)) return null;
            var value=a[2]!==undefined?a[2]:a[3]!==undefined?a[3]:a[4];
            // Decode common HTML escapes and numeric character references as text.
            // Other named references fail closed rather than silently change URLs.
            var invalid=false;
            value=value.replace(/&(?:#(?:x[0-9a-f]+|[0-9]+);?|[a-z][a-z0-9]+;)/gi,function(entity){
                var named={"&amp;":"&","&quot;":'"',"&apos;":"'","&lt;":"<","&gt;":">"};
                if(Object.prototype.hasOwnProperty.call(named,entity)) return named[entity];
                if(entity[1]!=="#"){invalid=true;return "";}
                var hex=entity[2].toLowerCase()==="x";
                var n=parseInt(entity.slice(hex?3:2),hex?16:10);
                if(!Number.isFinite(n)||n<=0||n>0x10ffff||(n>=0xd800&&n<=0xdfff)||(n>=0x80&&n<=0x9f)){invalid=true;return "";}
                return String.fromCodePoint(n);
            });
            if(invalid || /[\u0000-\u001f\u007f<>]/.test(value)) return null;
            attrs[name]=value;
            rest=rest.slice(a[0].length);
        }
        if(attrs.type!=="videojs" || typeof attrs.url!=="string") return null;
        var source=sourceDescriptor(attrs.url);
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
