/* Search the same rule fields regardless of whether its editor was opened. */
var SieveSearch = (function () {
    "use strict";
    var fields = ["link", "url", "res", "img", "to"];

    function text(name, data, inputs) {
        var values = {};
        fields.forEach(function (field) { values[field] = data[field] || ""; });
        Array.prototype.forEach.call(inputs || [], function (input) {
            var field = input.name.split("[")[0];
            if (fields.indexOf(field) !== -1) values[field] = input.value;
        });
        return [name].concat(fields.map(function (field) { return values[field]; })).join("\n");
    }

    function matches(value, query, regex) {
        if (regex) return regex.test(value);
        var needle = query.toLowerCase();
        return value.toLowerCase().indexOf(needle) !== -1 ||
            value.replace(/\\([.\/:-])/g, "$1").toLowerCase().indexOf(needle) !== -1;
    }

    return {text: text, matches: matches};
}());
if (typeof module !== "undefined" && module.exports) module.exports = SieveSearch;
