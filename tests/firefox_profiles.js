// Only appended to options.js in the temporary Selenium package.
(async function () {
    const base = "http://127.0.0.1:PORT_NUMBER";
    const field = id => document.getElementById(id);
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const send = value => fetch(base + "/result", {method:"POST",body:JSON.stringify(value)});
    try {
        for (let i = 0; i < 100 && (!document.body || document.body.style.display !== "block"); i++)
            await delay(100);
        const selector = field("popup_profile");
        const duration = field("hz_popupEffectDuration");
        if (!selector || !selector.getBoundingClientRect().width) throw Error("Profile not visible");
        function read() {
            return {profile:selector.value, duration:duration.valueAsNumber,
                label:selector.selectedOptions[0].textContent,
                flags:["Enabled","Fade","Scale"].map(k => field("hz_popupEffect"+k).checked)};
        }
        if (sessionStorage.getItem("saved")) {
            sessionStorage.removeItem("saved");
            await send(read());
        }
        while (true) {
            const action = await (await fetch(base + "/next", {cache:"no-store"})).json();
            if (action === "stop") return;
            if (action === "read") {
                await send(read());
                continue;
            }
            const target = action === "custom" ? duration : selector;
            target.value = action === "custom" ? "235" : action;
            target.dispatchEvent(new Event("change", {bubbles:true}));
            field("save_button").click();
            await delay(750);
            sessionStorage.setItem("saved","1");
            location.reload();
            return;
        }
    } catch (error) {
        await send({profile:"error", detail:String(error)});
    }
})();