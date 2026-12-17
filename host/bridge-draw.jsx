// SCCTLM Font sync-back bridge (ES3-safe, Illustrator CC 2022+ / CEP 11-12).
// Protocol: SCCTLMFontDrawBridge(tokenOrPath) reads <temp>/scctlm-font-ipc/<hex>.req.json,
// verifies the bound active document id/name, draws the glyph's cubic Bezier outlines onto
// the dedicated "SCCTLM_Editing" artboard with SCCTLM_Guides metric guides, writes the
// response JSON, and returns "OK". No untrusted strings are ever evaluated; evalScript only
// receives a validated 32-hex token (or a backward-compatible full path inside the IPC dir).
// app.coordinateSystem is restored in finally.

(function (global) {
  var PROTOCOL = 1;
  var IPC_DIR_NAME = "scctlm-font-ipc";
  var GUIDES_LAYER_NAME = "SCCTLM_Guides";
  var EDIT_LAYER_NAME = "SCCTLM_Editing";
  var MISMATCH_LAYER_NAME = "SCCTLM_Mismatch";
  var EDIT_ARTBOARD_NAME = "SCCTLM_Editing";
  var REQ_TOKEN = /^[a-f0-9]{32}$/;
  var REQ_NAME = /^[a-f0-9]{32}\.req\.json$/;
  var MAX_CONTOURS = 20000;
  var MAX_TOTAL_POINTS = 200000;
  var GUIDE_NAMES = {
    baseline: true,
    ascender: true,
    descender: true,
    xheight: true,
    capheight: true,
    origin: true,
    advance: true
  };

  function isArray(value) {
    return Object.prototype.toString.call(value) === "[object Array]";
  }

  function finiteNumber(value, fallback) {
    var n = Number(value);
    return typeof value !== "undefined" && value !== null && isFinite(n) ? n : fallback;
  }

  function positiveNumber(value, fallback) {
    var n = finiteNumber(value, fallback);
    return n > 0 ? n : fallback;
  }

  function ipcDirPath() {
    var temp = Folder.temp;
    if (!temp) return null;
    return temp.fsName + "/" + IPC_DIR_NAME;
  }

  function normalizeForCompare(pathText) {
    return String(pathText).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  }

  // Accepts either a bare 32-hex token or a path to <temp>/scctlm-font-ipc/<32 hex>.req.json.
  // Folder.temp may be an 8.3 short path while the caller uses the long path, so compare and
  // resolve through the IPC directory name + basename instead of full path strings.
  function resolveRequestFile(reqPath) {
    if (typeof reqPath !== "string" || reqPath.length === 0 || reqPath.length > 1024) return null;
    var dirPath = ipcDirPath();
    if (!dirPath) return null;
    var dirFolder = Folder(dirPath);
    if (!dirFolder.exists) return null;

    var fileName;
    var inputFile = null;
    if (REQ_TOKEN.test(reqPath)) {
      fileName = reqPath + ".req.json";
    } else {
      var normalized = reqPath.replace(/\\/g, "/");
      if (/(^|\/)\.\.(\/|$)/.test(normalized)) return null;
      var slash = normalized.lastIndexOf("/");
      if (slash < 0) return null;
      var parentName = normalized.substring(0, slash).replace(/\/+$/, "");
      var parentBase = parentName.substring(parentName.lastIndexOf("/") + 1);
      if (normalizeForCompare(parentBase) !== normalizeForCompare(IPC_DIR_NAME)) return null;
      fileName = normalized.substring(slash + 1);
      if (!REQ_NAME.test(fileName)) return null;
      inputFile = File(reqPath);
      if (!inputFile.exists) return null;
    }

    var file = File(dirPath + "/" + fileName);
    if (!file.exists) return null;
    if (inputFile) {
      if (typeof inputFile.length !== "undefined" && typeof file.length !== "undefined" && inputFile.length !== file.length) return null;
      if (typeof inputFile.modified !== "undefined" && typeof file.modified !== "undefined" && String(inputFile.modified) !== String(file.modified)) return null;
    }
    return file;
  }

  function readJsonFile(file) {
    file.encoding = "UTF-8";
    if (!file.open("r")) throw new Error("Cannot open request file: " + file.error);
    var text;
    try {
      text = file.read();
    } finally {
      file.close();
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.substring(1);
    return JSON.parse(text);
  }

  function writeJsonFile(absPath, value) {
    var file = File(absPath);
    if (file.exists) {
      try { file.remove(); } catch (ignore) {}
    }
    file.encoding = "UTF-8";
    if (!file.open("w")) throw new Error("Cannot open response file: " + file.error);
    try {
      file.write(JSON.stringify(value));
    } finally {
      file.close();
    }
  }

  function documentInfo(doc) {
    if (!doc) return null;
    var name = "";
    var full = "";
    try { name = String(doc.name); } catch (ignoreName) {}
    try {
      var fullName = doc.fullName;
      if (fullName && fullName.exists) full = String(fullName.fsName);
    } catch (ignoreFull) {}
    return { id: name + "|" + full, name: name };
  }

  function withDocumentCoordinates(fn) {
    var previous = app.coordinateSystem;
    app.coordinateSystem = CoordinateSystem.DOCUMENTCOORDINATESYSTEM;
    try {
      return fn();
    } finally {
      app.coordinateSystem = previous;
    }
  }

  function findLayer(doc, name) {
    var layers = doc.layers;
    for (var i = 0; i < layers.length; i++) {
      if (layers[i].name === name) return layers[i];
    }
    return null;
  }

  function ensureLayer(doc, name) {
    var layer = findLayer(doc, name);
    if (!layer) {
      layer = doc.layers.add();
      layer.name = name;
    }
    layer.locked = false;
    return layer;
  }

  function findArtboardIndex(doc, name) {
    for (var i = 0; i < doc.artboards.length; i++) {
      var current = "";
      try { current = String(doc.artboards[i].name || ""); } catch (ignoreName) {}
      if (current === name) return i;
    }
    return -1;
  }

  function ensureEditingArtboard(doc, aiEmSize) {
    var index = findArtboardIndex(doc, EDIT_ARTBOARD_NAME);
    if (index >= 0) {
      doc.artboards.setActiveArtboardIndex(index);
      return { index: index, rect: doc.artboards[index].artboardRect, created: false };
    }

    var width = Math.max(aiEmSize * 1.4, 700);
    var height = Math.max(aiEmSize * 1.6, 900);
    var maxRight = null;
    var maxTop = null;
    for (var i = 0; i < doc.artboards.length; i++) {
      var r = doc.artboards[i].artboardRect;
      if (maxRight === null || r[2] > maxRight) maxRight = r[2];
      if (maxTop === null || r[1] > maxTop) maxTop = r[1];
    }
    var left = maxRight === null ? 0 : maxRight + 100;
    var top = maxTop === null ? height : maxTop;
    var newRect = [left, top, left + width, top - height];
    var added = doc.artboards.add(newRect);
    try { added.name = EDIT_ARTBOARD_NAME; } catch (ignoreName) {}
    index = findArtboardIndex(doc, EDIT_ARTBOARD_NAME);
    if (index < 0) index = doc.artboards.length - 1;
    doc.artboards.setActiveArtboardIndex(index);
    return { index: index, rect: doc.artboards[index].artboardRect, created: true };
  }

  function createGuide(layer, name, from, to) {
    var path = layer.pathItems.add();
    path.setEntirePath([from, to]);
    path.guides = true;
    path.name = name;
    path.filled = false;
    path.stroked = false;
    return path;
  }

  function removeGuidesOnArtboard(layer, rect) {
    var left = rect[0] - 2;
    var right = rect[2] + 2;
    for (var i = layer.pathItems.length - 1; i >= 0; i--) {
      var item = layer.pathItems[i];
      var isGuide = false;
      try { isGuide = item.guides === true; } catch (ignoreGuide) {}
      if (!isGuide) continue;
      var name = "";
      try { name = String(item.name || ""); } catch (ignoreName) {}
      if (!GUIDE_NAMES[name]) continue;
      var x = null;
      try {
        var pts = item.pathPoints;
        if (pts && pts.length > 0) x = Number(pts[0].anchor[0]);
      } catch (ignorePts) {}
      if (x !== null && isFinite(x) && x >= left && x <= right) {
        try { item.remove(); } catch (ignoreRemove) {}
      }
    }
  }

  function ensureGuidesLayer(doc, rect, originX, baselineY, fontToAi, metrics) {
    var layer = ensureLayer(doc, GUIDES_LAYER_NAME);
    removeGuidesOnArtboard(layer, rect);

    var left = rect[0];
    var top = rect[1];
    var right = rect[2];
    var bottom = rect[3];
    var specs = [
      { name: "baseline", from: [left, baselineY], to: [right, baselineY] },
      { name: "ascender", from: [left, baselineY + metrics.ascender * fontToAi], to: [right, baselineY + metrics.ascender * fontToAi] },
      { name: "descender", from: [left, baselineY + metrics.descender * fontToAi], to: [right, baselineY + metrics.descender * fontToAi] },
      { name: "xheight", from: [left, baselineY + metrics.xHeight * fontToAi], to: [right, baselineY + metrics.xHeight * fontToAi] },
      { name: "capheight", from: [left, baselineY + metrics.capHeight * fontToAi], to: [right, baselineY + metrics.capHeight * fontToAi] },
      { name: "origin", from: [originX, top], to: [originX, bottom] },
      { name: "advance", from: [originX + metrics.advanceWidth * fontToAi, top], to: [originX + metrics.advanceWidth * fontToAi, bottom] }
    ];
    for (var i = 0; i < specs.length; i++) {
      createGuide(layer, specs[i].name, specs[i].from, specs[i].to);
    }
    layer.locked = true;
  }

  // GLIF order: for each on-curve point, its incoming off-curve controls precede it; the
  // controls wrapping into the first point are at the end of a closed contour.
  function contourToAi(contour, toAiX, toAiY) {
    var pts = contour && isArray(contour.points) ? contour.points : null;
    if (!pts || pts.length === 0) return null;
    if (typeof pts[0].type === "undefined") return null;

    var anchors = [];
    var lefts = [];
    var rights = [];
    var smooths = [];

    function addAnchor(pt) {
      var x = toAiX(pt.x);
      var y = toAiY(pt.y);
      anchors.push([x, y]);
      lefts.push([x, y]);
      rights.push([x, y]);
      smooths.push(pt.smooth === true);
    }

    addAnchor(pts[0]);
    var pending = [];
    for (var i = 1; i < pts.length; i++) {
      var p = pts[i];
      if (typeof p.type === "undefined") {
        pending.push(p);
        continue;
      }
      if (pending.length === 2) {
        rights[anchors.length - 1] = [toAiX(pending[0].x), toAiY(pending[0].y)];
        addAnchor(p);
        lefts[anchors.length - 1] = [toAiX(pending[1].x), toAiY(pending[1].y)];
      } else {
        addAnchor(p);
      }
      pending = [];
    }

    var closed = pts[0].type !== "move";
    if (closed) {
      if (pending.length === 2) {
        rights[anchors.length - 1] = [toAiX(pending[0].x), toAiY(pending[0].y)];
        lefts[0] = [toAiX(pending[1].x), toAiY(pending[1].y)];
      }
    } else if (pending.length === 2) {
      rights[anchors.length - 1] = [toAiX(pending[0].x), toAiY(pending[0].y)];
    }

    if (anchors.length === 0) return null;
    return { anchors: anchors, lefts: lefts, rights: rights, smooths: smooths, closed: closed };
  }

  function drawContour(layer, data, name) {
    var path = layer.pathItems.add();
    path.setEntirePath(data.anchors);
    path.closed = data.closed;
    for (var i = 0; i < data.anchors.length; i++) {
      var pp = path.pathPoints[i];
      pp.leftDirection = data.lefts[i];
      pp.rightDirection = data.rights[i];
      try {
        pp.pointType = data.smooths[i] ? PointType.SMOOTHPOINT : PointType.CORNERPOINT;
      } catch (ignorePointType) {}
    }
    path.filled = true;
    path.stroked = false;
    path.name = name;
    return path;
  }

  function validateContours(rawContours) {
    if (!isArray(rawContours)) return [];
    if (rawContours.length > MAX_CONTOURS) {
      throw new Error("Glyph has " + rawContours.length + " contours (limit " + MAX_CONTOURS + ").");
    }
    var total = 0;
    var out = [];
    for (var i = 0; i < rawContours.length; i++) {
      var contour = rawContours[i];
      if (!contour || typeof contour !== "object") throw new Error("Contour " + i + " is not an object.");
      var pts = contour.points;
      if (!isArray(pts)) throw new Error("Contour " + i + " has no points array.");
      total += pts.length;
      if (total > MAX_TOTAL_POINTS) {
        throw new Error("Glyph exceeds " + MAX_TOTAL_POINTS + " outline points.");
      }
      var cleanPoints = [];
      for (var j = 0; j < pts.length; j++) {
        var pt = pts[j];
        if (!pt || typeof pt !== "object") throw new Error("Contour " + i + " point " + j + " is invalid.");
        var x = Number(pt.x);
        var y = Number(pt.y);
        if (!isFinite(x) || !isFinite(y)) throw new Error("Contour " + i + " point " + j + " has non-finite coordinates.");
        var clean = { x: x, y: y, smooth: pt.smooth === true };
        if (typeof pt.type === "string") clean.type = pt.type;
        cleanPoints.push(clean);
      }
      out.push({ closed: contour.closed !== false, points: cleanPoints });
    }
    return out;
  }

  function drawGlyph(doc, payload, glyph, glyphName, warnings) {
    var unitsPerEm = positiveNumber(payload.unitsPerEm, 1000);
    var aiEmSize = positiveNumber(payload.aiEmSize, 1000);
    var fontToAi = aiEmSize / unitsPerEm;
    if (!isFinite(fontToAi) || fontToAi <= 0) throw new Error("Invalid em scale.");

    var advanceWidth = finiteNumber(glyph.advanceWidth, 0);
    if (advanceWidth < 0) advanceWidth = 0;
    var metrics = {
      ascender: finiteNumber(payload.ascender, unitsPerEm * 0.8),
      descender: finiteNumber(payload.descender, -unitsPerEm * 0.2),
      xHeight: finiteNumber(payload.xHeight, unitsPerEm * 0.5),
      capHeight: finiteNumber(payload.capHeight, unitsPerEm * 0.7),
      advanceWidth: advanceWidth
    };

    var contours = validateContours(glyph.contours);
    var artboard = ensureEditingArtboard(doc, aiEmSize);
    var rect = artboard.rect;
    var originX = rect[0] + (rect[2] - rect[0]) * 0.15;
    var baselineY = rect[3] + (rect[1] - rect[3]) * 0.25;

    function toAiX(value) { return originX + value * fontToAi; }
    function toAiY(value) { return baselineY + value * fontToAi; }

    ensureGuidesLayer(doc, rect, originX, baselineY, fontToAi, metrics);

    var layer = ensureLayer(doc, EDIT_LAYER_NAME);
    while (layer.pageItems.length > 0) {
      layer.pageItems[0].remove();
    }

    var drawn = 0;
    var pointCount = 0;
    for (var c = 0; c < contours.length; c++) {
      var data = contourToAi(contours[c], toAiX, toAiY);
      if (!data) {
        if (warnings.length < 50) warnings.push("Contour " + c + " was skipped (no on-curve start point).");
        continue;
      }
      drawContour(layer, data, glyphName + " contour " + (c + 1));
      drawn++;
      pointCount += data.anchors.length;
    }

    return {
      glyphName: glyphName,
      artboardName: EDIT_ARTBOARD_NAME,
      artboardIndex: artboard.index,
      contourCount: drawn,
      pointCount: pointCount
    };
  }

  function highlightMismatch(doc, payload, warnings) {
    var unitsPerEm = positiveNumber(payload.unitsPerEm, 1000);
    var aiEmSize = positiveNumber(payload.aiEmSize, 1000);
    var fontToAi = aiEmSize / unitsPerEm;
    if (!isFinite(fontToAi) || fontToAi <= 0) throw new Error("Invalid em scale.");
    var glyphName = typeof payload.glyphName === "string" && payload.glyphName.length > 0 ? payload.glyphName : "glyph";
    if (glyphName.length > 200) glyphName = glyphName.substring(0, 200);
    var rawContours = isArray(payload.contours) ? payload.contours : [];
    if (rawContours.length > MAX_CONTOURS) {
      throw new Error("Mismatch highlight has " + rawContours.length + " contours (limit " + MAX_CONTOURS + ").");
    }
    var artboard = ensureEditingArtboard(doc, aiEmSize);
    var rect = artboard.rect;
    var originX = rect[0] + (rect[2] - rect[0]) * 0.15;
    var baselineY = rect[3] + (rect[1] - rect[3]) * 0.25;
    var layer = ensureLayer(doc, MISMATCH_LAYER_NAME);
    while (layer.pageItems.length > 0) {
      layer.pageItems[0].remove();
    }
    var totalPoints = 0;
    var drawn = 0;
    for (var c = 0; c < rawContours.length; c++) {
      var contour = rawContours[c];
      if (!contour || typeof contour !== "object" || !isArray(contour.points)) continue;
      if (contour.points.length < 2) continue;
      totalPoints += contour.points.length;
      if (totalPoints > MAX_TOTAL_POINTS) throw new Error("Mismatch highlight exceeds " + MAX_TOTAL_POINTS + " points.");
      var anchors = [];
      for (var j = 0; j < contour.points.length; j++) {
        var pt = contour.points[j];
        var x = Number(pt && pt.x);
        var y = Number(pt && pt.y);
        if (!isFinite(x) || !isFinite(y)) throw new Error("Mismatch contour " + c + " point " + j + " has non-finite coordinates.");
        anchors.push([originX + x * fontToAi, baselineY + y * fontToAi]);
      }
      var path = layer.pathItems.add();
      path.setEntirePath(anchors);
      path.closed = true;
      path.filled = false;
      path.stroked = true;
      try {
        if (typeof RGBColor !== "undefined") {
          var color = new RGBColor();
          color.red = 230;
          color.green = 40;
          color.blue = 40;
          path.strokeColor = color;
        }
        path.strokeWidth = Math.max(1, aiEmSize * 0.006);
      } catch (ignoreStyle) {}
      path.name = glyphName + " mismatch contour " + (c + 1);
      drawn++;
    }
    if (rawContours.length === 0 && warnings.length < 50) {
      warnings.push("No contours were supplied for mismatch highlighting.");
    }
    return {
      glyphName: glyphName,
      layerName: MISMATCH_LAYER_NAME,
      artboardName: EDIT_ARTBOARD_NAME,
      artboardIndex: artboard.index,
      contourCount: drawn,
      pointCount: totalPoints
    };
  }

  function okResponse(action, data, docInfo, warnings) {
    return { ok: true, action: action, document: docInfo, data: data, warnings: warnings || [] };
  }

  function errorResponse(action, code, message, docInfo) {
    return { ok: false, action: action, document: docInfo || null, error: { code: code, message: message } };
  }

  function handleRequest(req) {
    if (!req || typeof req !== "object" || req.protocol !== PROTOCOL) {
      return errorResponse("", "INVALID_REQUEST", "Unsupported protocol or malformed request.");
    }
    var action = String(req.action || "drawGlyph");
    if (action !== "drawGlyph" && action !== "highlightMismatch") {
      return errorResponse(action, "UNKNOWN_ACTION", 'Unknown draw bridge action "' + action + '".', null);
    }
    var doc = app.documents.length > 0 ? app.activeDocument : null;
    var docInfo = documentInfo(doc);
    if (!doc) return errorResponse(action, "NO_DOCUMENT", "No open Illustrator document.", null);

    var expect = req.expectDocument;
    if (expect && (expect.id !== docInfo.id || expect.name !== docInfo.name)) {
      return errorResponse(action, "DOCUMENT_CHANGED", "Active document changed; refresh the panel and retry.", docInfo);
    }

    var payload = req.payload && typeof req.payload === "object" ? req.payload : {};
    var warnings = [];
    if (action === "highlightMismatch") {
      try {
        var highlightData = withDocumentCoordinates(function () {
          return highlightMismatch(doc, payload, warnings);
        });
        return okResponse(action, highlightData, docInfo, warnings);
      } catch (errHighlight) {
        var highlightMessage = errHighlight && errHighlight.message ? String(errHighlight.message) : String(errHighlight);
        return errorResponse(action, "DRAW_FAILED", highlightMessage, docInfo);
      }
    }
    var glyph = payload.glyph && typeof payload.glyph === "object" ? payload.glyph : null;
    if (!glyph) return errorResponse(action, "INVALID_PAYLOAD", "Missing glyph payload.", docInfo);
    var glyphName = String(typeof glyph.name === "string" && glyph.name.length > 0 ? glyph.name : "glyph");
    if (glyphName.length > 200) glyphName = glyphName.substring(0, 200);

    try {
      var data = withDocumentCoordinates(function () {
        return drawGlyph(doc, payload, glyph, glyphName, warnings);
      });
      return okResponse(action, data, docInfo, warnings);
    } catch (err) {
      var message = err && err.message ? String(err.message) : String(err);
      return errorResponse(action, "DRAW_FAILED", message, docInfo);
    }
  }

  global.SCCTLMFontDrawBridge = function (tokenOrPath) {
    var resPath = null;
    var token = null;
    try {
      var reqFile = resolveRequestFile(tokenOrPath);
      if (!reqFile) return "ERR:INVALID_PATH";
      token = reqFile.name.replace(/\.req\.json$/, "");
      resPath = ipcDirPath() + "/" + token + ".res.json";
      var req;
      try {
        req = readJsonFile(reqFile);
      } catch (parseErr) {
        writeJsonFile(
          resPath,
          errorResponse("", "INVALID_REQUEST", "Malformed request JSON: " + (parseErr && parseErr.message ? parseErr.message : String(parseErr)), null)
        );
        return "OK";
      }
      if (!req || req.id !== token) {
        writeJsonFile(resPath, errorResponse("", "INVALID_REQUEST", "Request id does not match its filename.", null));
        return "OK";
      }
      var response = handleRequest(req);
      writeJsonFile(resPath, response);
      return "OK";
    } catch (err) {
      var message = err && err.message ? String(err.message) : String(err);
      if (resPath) {
        try {
          writeJsonFile(resPath, errorResponse("", "INTERNAL", message, null));
          return "OK";
        } catch (ignoreWrite) {}
      }
      return "ERR:" + message;
    }
  };
}($.global));
