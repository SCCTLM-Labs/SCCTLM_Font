// Minimal ES3 JSON implementation for ExtendScript (Illustrator has no built-in JSON).
// stringify: no native JSON or ES5 methods required. parse: strict recursive-descent parser,
// no eval(). Assigned on every evaluation so a panel reload picks up edits.
if (typeof JSON === "undefined" || !JSON) {
  JSON = {};
}

(function (global) {
  var ESCAPES = {
    "\b": "\\b",
    "\t": "\\t",
    "\n": "\\n",
    "\f": "\\f",
    "\r": "\\r",
    '"': '\\"',
    "\\": "\\\\"
  };

  function quote(text) {
    var out = '"';
    var s = String(text);
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      var code = s.charCodeAt(i);
      if (ESCAPES[ch] !== undefined) {
        out += ESCAPES[ch];
      } else if (code < 0x20 || code === 0x2028 || code === 0x2029) {
        var hex = code.toString(16);
        while (hex.length < 4) hex = "0" + hex;
        out += "\\u" + hex;
      } else {
        out += ch;
      }
    }
    return out + '"';
  }

  function stringifyValue(value, stack) {
    if (value === null || value === undefined) return "null";
    var t = typeof value;
    if (t === "string") return quote(value);
    if (t === "number") return isFinite(value) ? String(value) : "null";
    if (t === "boolean") return value ? "true" : "false";
    if (t === "function") return undefined;
    if (Object.prototype.toString.call(value) === "[object Array]") {
      for (var a = 0; a < stack.length; a++) {
        if (stack[a] === value) throw new Error("JSON.stringify: cyclic array");
      }
      stack.push(value);
      var items = [];
      for (var i = 0; i < value.length; i++) {
        var item = stringifyValue(value[i], stack);
        items.push(item === undefined ? "null" : item);
      }
      stack.pop();
      return "[" + items.join(",") + "]";
    }
    if (t === "object") {
      for (var b = 0; b < stack.length; b++) {
        if (stack[b] === value) throw new Error("JSON.stringify: cyclic object");
      }
      stack.push(value);
      var pairs = [];
      for (var key in value) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
        var encoded = stringifyValue(value[key], stack);
        if (encoded !== undefined) pairs.push(quote(key) + ":" + encoded);
      }
      stack.pop();
      return "{" + pairs.join(",") + "}";
    }
    return undefined;
  }

  function stringify(value) {
    var result = stringifyValue(value, []);
    return result === undefined ? "null" : result;
  }

  function parse(text) {
    var src = String(text);
    if (src.charCodeAt(0) === 0xfeff) src = src.substring(1);
    var pos = 0;

    function fail(message) {
      throw new Error("JSON.parse: " + message + " at position " + pos);
    }

    function skipWhitespace() {
      while (pos < src.length) {
        var c = src.charAt(pos);
        if (c === " " || c === "\t" || c === "\r" || c === "\n") pos++;
        else break;
      }
    }

    function parseString() {
      if (src.charAt(pos) !== '"') fail("expected string");
      pos++;
      var out = "";
      while (pos < src.length) {
        var ch = src.charAt(pos++);
        if (ch === '"') return out;
        if (ch === "\\") {
          if (pos >= src.length) fail("unterminated escape");
          var esc = src.charAt(pos++);
          if (esc === '"') out += '"';
          else if (esc === "\\") out += "\\";
          else if (esc === "/") out += "/";
          else if (esc === "b") out += "\b";
          else if (esc === "f") out += "\f";
          else if (esc === "n") out += "\n";
          else if (esc === "r") out += "\r";
          else if (esc === "t") out += "\t";
          else if (esc === "u") {
            var hex = src.substr(pos, 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("invalid unicode escape");
            out += String.fromCharCode(parseInt(hex, 16));
            pos += 4;
          } else {
            fail("invalid escape");
          }
        } else if (ch.charCodeAt(0) < 0x20) {
          fail("control character in string");
        } else {
          out += ch;
        }
      }
      fail("unterminated string");
    }

    function parseNumber() {
      var match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.substring(pos));
      if (!match) fail("invalid number");
      pos += match[0].length;
      var num = Number(match[0]);
      if (!isFinite(num)) fail("number out of range");
      return num;
    }

    function parseValue() {
      skipWhitespace();
      if (pos >= src.length) fail("unexpected end of input");
      var c = src.charAt(pos);
      if (c === '"') return parseString();
      if (c === "{") return parseObject();
      if (c === "[") return parseArray();
      if (src.substr(pos, 4) === "true") { pos += 4; return true; }
      if (src.substr(pos, 5) === "false") { pos += 5; return false; }
      if (src.substr(pos, 4) === "null") { pos += 4; return null; }
      if (c === "-" || (c >= "0" && c <= "9")) return parseNumber();
      fail("unexpected character");
    }

    function parseObject() {
      pos++;
      var obj = {};
      skipWhitespace();
      if (src.charAt(pos) === "}") { pos++; return obj; }
      while (true) {
        skipWhitespace();
        var key = parseString();
        if (key === "__proto__") fail("forbidden key");
        skipWhitespace();
        if (src.charAt(pos) !== ":") fail("expected ':'");
        pos++;
        obj[key] = parseValue();
        skipWhitespace();
        var c = src.charAt(pos);
        if (c === ",") { pos++; continue; }
        if (c === "}") { pos++; return obj; }
        fail("expected ',' or '}'");
      }
    }

    function parseArray() {
      pos++;
      var arr = [];
      skipWhitespace();
      if (src.charAt(pos) === "]") { pos++; return arr; }
      while (true) {
        arr.push(parseValue());
        skipWhitespace();
        var c = src.charAt(pos);
        if (c === ",") { pos++; continue; }
        if (c === "]") { pos++; return arr; }
        fail("expected ',' or ']'");
      }
    }

    var value = parseValue();
    skipWhitespace();
    if (pos !== src.length) fail("unexpected trailing characters");
    return value;
  }

  global.JSON = global.JSON || {};
  global.JSON.stringify = stringify;
  global.JSON.parse = parse;
}(typeof $ !== "undefined" && $.global ? $.global : this));
