// SCCTLM Font ExtendScript bridge (ES3-safe, Illustrator CC 2022+ / CEP 11-12).
// Protocol: SCCTLMFontBridge(tokenOrPath) reads <temp>/scctlm-font-ipc/<hex>.req.json,
// executes one allow-listed action, writes <same>.res.json and returns "OK".
// No payload strings are ever evaluated; the only evalScript argument is a 32-hex token
// (or a backward-compatible full path inside <temp>/scctlm-font-ipc).
// All geometry reads pin CoordinateSystem.DOCUMENTCOORDINATESYSTEM and restore it in finally.

(function (global) {
  var PROTOCOL = 1;
  var IPC_DIR_NAME = "scctlm-font-ipc";
  var GUIDES_LAYER_NAME = "SCCTLM_Guides";
  var REQ_TOKEN = /^[a-f0-9]{32}$/;
  var REQ_NAME = /^[a-f0-9]{32}\.req\.json$/;
  var MAX_DEPTH = 32;
  var MAX_POINTS_PER_CONTOUR = 10000;
  var MAX_TOTAL_POINTS = 400000;
  var MAX_WARNINGS = 200;

  function trim(text) {
    return String(text).replace(/^\s+|\s+$/g, "");
  }

  function isArray(value) {
    return Object.prototype.toString.call(value) === "[object Array]";
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function pushWarning(list, message) {
    if (list.length < MAX_WARNINGS) list.push(message);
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

  function vec(pair) {
    return [Number(pair[0]), Number(pair[1])];
  }

  function isFiniteVec(pair) {
    return isFinite(pair[0]) && isFinite(pair[1]);
  }

  function findLayer(doc, name) {
    var layers = doc.layers;
    for (var i = 0; i < layers.length; i++) {
      if (layers[i].name === name) return layers[i];
    }
    return null;
  }

  function readGuides(doc, warnings) {
    var out = [];
    var layer = findLayer(doc, GUIDES_LAYER_NAME);
    if (!layer) return out;
    var paths;
    try {
      paths = layer.pathItems;
    } catch (err) {
      pushWarning(warnings, "Cannot read " + GUIDES_LAYER_NAME + " layer: " + (err && err.message ? err.message : String(err)));
      return out;
    }
    for (var i = 0; i < paths.length; i++) {
      var item = paths[i];
      var isGuide = false;
      try { isGuide = item.guides === true; } catch (ignoreGuide) {}
      if (!isGuide) continue;
      var name = "";
      try { name = trim(item.name || ""); } catch (ignoreName) {}
      if (!name) continue;
      var pts = item.pathPoints;
      if (!pts || pts.length < 2) {
        pushWarning(warnings, 'Guide "' + name + '" has fewer than two points; ignored.');
        continue;
      }
      var from = vec(pts[0].anchor);
      var to = vec(pts[pts.length - 1].anchor);
      if (!isFiniteVec(from) || !isFiniteVec(to)) {
        pushWarning(warnings, 'Guide "' + name + '" has invalid coordinates; ignored.');
        continue;
      }
      if (Math.abs(to[0] - from[0]) < 0.01 && Math.abs(to[1] - from[1]) < 0.01) {
        pushWarning(warnings, 'Guide "' + name + '" is degenerate (zero length); ignored.');
        continue;
      }
      out.push({ name: name, from: from, to: to });
    }
    return out;
  }

  function readPathContour(item, warnings, state) {
    if (item.guides === true) return null;
    if (item.clipping === true) return null;
    if (item.hidden === true) return null;
    if (item.locked === true) return null;

    var label = "";
    try { label = String(item.name || ""); } catch (ignoreName) {}
    if (label) label = ' "' + label + '"';

    var stroked = false;
    var strokeWidth = 0;
    try { stroked = item.stroked === true; strokeWidth = Number(item.strokeWidth || 0); } catch (ignoreStroke) {}
    if (stroked && strokeWidth > 0) {
      pushWarning(warnings, "Path" + label + " has a live " + strokeWidth + " pt stroke; expand the stroke so the outline matches.");
    }

    var points = item.pathPoints;
    if (!points || points.length === 0) return null;
    if (points.length > MAX_POINTS_PER_CONTOUR) {
      pushWarning(warnings, "Path" + label + " has " + points.length + " points (limit " + MAX_POINTS_PER_CONTOUR + "); skipped.");
      return null;
    }
    if (state.pointCount + points.length > MAX_TOTAL_POINTS) {
      pushWarning(warnings, "Selection exceeds " + MAX_TOTAL_POINTS + " points; remaining paths skipped.");
      state.truncated = true;
      return null;
    }

    var outPoints = [];
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      var anchor = vec(p.anchor);
      var left = vec(p.leftDirection);
      var right = vec(p.rightDirection);
      if (!isFiniteVec(anchor) || !isFiniteVec(left) || !isFiniteVec(right)) {
        pushWarning(warnings, "Path" + label + " has non-finite point coordinates; skipped.");
        return null;
      }
      var smooth = false;
      try { smooth = p.pointType === PointType.SMOOTHPOINT; } catch (ignorePointType) {}
      outPoints.push({ a: anchor, l: left, r: right, smooth: smooth });
    }
    state.pointCount += points.length;
    return { closed: item.closed === true, points: outPoints };
  }

  function collectCompound(item, unit, warnings, state, depth) {
    if (depth > MAX_DEPTH) {
      pushWarning(warnings, "Group nesting exceeds " + MAX_DEPTH + " levels; skipped.");
      return;
    }
    var paths = item.pathItems;
    if (!paths) return;
    for (var i = 0; i < paths.length; i++) {
      if (state.truncated) return;
      var child = paths[i];
      if (child.clipping === true) continue;
      var contour = readPathContour(child, warnings, state);
      if (contour) unit.contours.push(contour);
    }
  }

  function collectGroupChildren(items, unit, warnings, state, depth) {
    if (depth > MAX_DEPTH) {
      pushWarning(warnings, "Group nesting exceeds " + MAX_DEPTH + " levels; skipped.");
      return;
    }
    for (var i = 0; i < items.length; i++) {
      if (state.truncated) return;
      var it = items[i];
      var type = it.typename;
      if (it.hidden === true || it.locked === true) continue;
      if (type === "PathItem") {
        if (it.guides === true || it.clipping === true) continue;
        var contour = readPathContour(it, warnings, state);
        if (contour) unit.contours.push(contour);
      } else if (type === "CompoundPathItem") {
        if (it.clipping === true) continue;
        collectCompound(it, unit, warnings, state, depth + 1);
      } else if (type === "GroupItem") {
        collectGroupChildren(it.pageItems, unit, warnings, state, depth + 1);
      } else if (type === "TextFrame") {
        pushWarning(warnings, 'TextFrame "' + String(it.name || "") + '" is not outlined; use Type > Create Outlines before importing.');
      } else if (type === "RasterItem" || type === "PlacedItem") {
        pushWarning(warnings, 'Raster or placed item "' + String(it.name || "") + '" cannot be imported into a glyph.');
      } else {
        pushWarning(warnings, 'Item of type "' + type + '" is not supported and was skipped.');
      }
    }
  }

  function createOneGuide(layer, name, from, to) {
    var path = layer.pathItems.add();
    path.setEntirePath([from, to]);
    path.guides = true;
    path.name = name;
    path.filled = false;
    path.stroked = false;
    return path;
  }

  function ensureGuidesSpecs(rect) {
    var left = rect[0], top = rect[1], right = rect[2], bottom = rect[3];
    var width = right - left;
    var height = top - bottom;
    var baseline = bottom + Math.round(height * 0.15);
    var ascender = top - Math.round(height * 0.05);
    var descender = bottom + Math.round(height * 0.05);
    var xHeight = baseline + Math.round((ascender - baseline) * 0.5);
    var capHeight = baseline + Math.round((ascender - baseline) * 0.7);
    var originX = left + Math.round(width * 0.1);
    var advanceX = left + Math.round(width * 0.6);
    return [
      { name: "baseline", from: [left, baseline], to: [right, baseline] },
      { name: "ascender", from: [left, ascender], to: [right, ascender] },
      { name: "descender", from: [left, descender], to: [right, descender] },
      { name: "xheight", from: [left, xHeight], to: [right, xHeight] },
      { name: "capheight", from: [left, capHeight], to: [right, capHeight] },
      { name: "origin", from: [originX, top], to: [originX, bottom] },
      { name: "advance", from: [advanceX, top], to: [advanceX, bottom] }
    ];
  }

  function restoreActiveLayer(doc, previousLayer) {
    try {
      if (previousLayer && previousLayer.locked !== true) {
        doc.activeLayer = previousLayer;
        return;
      }
    } catch (ignorePrevious) {}
    try {
      for (var i = 0; i < doc.layers.length; i++) {
        if (doc.layers[i].locked !== true) {
          doc.activeLayer = doc.layers[i];
          return;
        }
      }
    } catch (ignoreLayers) {}
  }

  function actionCreateGuides(doc) {
    var warnings = [];
    var previousLayer = null;
    try { previousLayer = doc.activeLayer; } catch (ignoreActive) {}
    var artboardIndex = 0;
    try { artboardIndex = doc.artboards.getActiveArtboardIndex(); } catch (ignoreIndex) {}
    var rect = doc.artboards[artboardIndex].artboardRect;
    var specs = ensureGuidesSpecs(rect);

    var layer = findLayer(doc, GUIDES_LAYER_NAME);
    if (!layer) {
      layer = doc.layers.add();
      layer.name = GUIDES_LAYER_NAME;
    } else {
      layer.locked = false;
    }

    var existing = {};
    for (var i = 0; i < layer.pathItems.length; i++) {
      var item = layer.pathItems[i];
      var isGuide = false;
      try { isGuide = item.guides === true; } catch (ignoreGuide) {}
      if (isGuide && item.name) existing[String(item.name)] = true;
    }

    var created = [];
    for (var s = 0; s < specs.length; s++) {
      var spec = specs[s];
      if (existing[spec.name]) continue;
      createOneGuide(layer, spec.name, spec.from, spec.to);
      created.push(spec.name);
    }
    layer.locked = true;
    restoreActiveLayer(doc, previousLayer);

    return { data: { guides: readGuides(doc, warnings), created: created }, warnings: warnings };
  }

  // Multi-item extraction: every selected PathItem / CompoundPathItem / GroupItem becomes one
  // glyph unit. The full payload is serialized into the temp .res.json file, so 134-glyph
  // batches never pass through CEP's evalScript string return value.
  function actionImportSelection(doc, payload) {
    var warnings = [];
    var units = [];
    var selection;
    try {
      selection = doc.selection;
    } catch (errSel) {
      throw new Error("Cannot read document selection: " + (errSel && errSel.message ? errSel.message : String(errSel)));
    }
    var selectionCount = selection && selection.length ? selection.length : 0;
    if (selectionCount === 0) {
      pushWarning(warnings, "Nothing is selected. Select a glyph outline or group first.");
    }

    var maxUnits = 5000;
    if (payload && typeof payload === "object" && typeof payload.maxUnits === "number" && isFinite(payload.maxUnits)) {
      maxUnits = Math.max(1, Math.min(10000, Math.floor(payload.maxUnits)));
    }
    var truncated = false;

    function addUnit(unit) {
      if (units.length >= maxUnits) {
        if (!truncated) pushWarning(warnings, "Selection exceeds " + maxUnits + " glyph units; remaining units skipped.");
        truncated = true;
        return false;
      }
      units.push(unit);
      return true;
    }

    var state = { pointCount: 0, truncated: false };

    withDocumentCoordinates(function () {
      for (var i = 0; i < selectionCount; i++) {
        if (state.truncated || truncated) break;
        var it = selection[i];
        var type = it.typename;
        if (it.hidden === true || it.locked === true) continue;

        if (type === "PathItem") {
          if (it.guides === true || it.clipping === true) continue;
          var unit = { kind: "path", name: String(it.name || ""), contours: [], warnings: [] };
          var contour = readPathContour(it, unit.warnings, state);
          if (contour) unit.contours.push(contour);
          if (unit.contours.length > 0) addUnit(unit);
          else for (var w0 = 0; w0 < unit.warnings.length; w0++) pushWarning(warnings, unit.warnings[w0]);
        } else if (type === "CompoundPathItem") {
          if (it.clipping === true) continue;
          var compound = { kind: "compound", name: String(it.name || ""), contours: [], warnings: [] };
          collectCompound(it, compound, compound.warnings, state, 0);
          if (compound.contours.length > 0) addUnit(compound);
          else for (var w1 = 0; w1 < compound.warnings.length; w1++) pushWarning(warnings, compound.warnings[w1]);
        } else if (type === "GroupItem") {
          var group = { kind: "group", name: String(it.name || ""), contours: [], warnings: [] };
          collectGroupChildren(it.pageItems, group, group.warnings, state, 0);
          if (group.contours.length > 0) addUnit(group);
          else for (var w2 = 0; w2 < group.warnings.length; w2++) pushWarning(warnings, group.warnings[w2]);
        } else if (type === "TextFrame") {
          pushWarning(warnings, 'TextFrame "' + String(it.name || "") + '" is not outlined; use Type > Create Outlines before importing.');
        } else if (type === "RasterItem" || type === "PlacedItem") {
          pushWarning(warnings, 'Raster or placed item "' + String(it.name || "") + '" cannot be imported into a glyph.');
        } else {
          pushWarning(warnings, 'Item of type "' + type + '" is not supported and was skipped.');
        }
      }
    });

    var guides = withDocumentCoordinates(function () {
      return readGuides(doc, warnings);
    });

    return {
      data: { units: units, guides: guides, warnings: warnings, selectionCount: selectionCount, truncated: truncated },
      warnings: warnings
    };
  }

  // ---- One artboard per glyph: read every artboard back ------------------------------------
  // Every top-level item of every visible layer (except the guide layers) is assigned to the
  // artboard that contains its center, and all of an artboard's artwork becomes ONE glyph unit.
  var ADVANCE_LAYER_NAME = "SCCTLM_Advance";

  function collectItemInto(unit, it, warnings, state) {
    var type = it.typename;
    if (it.hidden === true || it.locked === true) return;
    if (type === "PathItem") {
      if (it.guides === true || it.clipping === true) return;
      var contour = readPathContour(it, warnings, state);
      if (contour) unit.contours.push(contour);
    } else if (type === "CompoundPathItem") {
      if (it.clipping === true) return;
      collectCompound(it, unit, warnings, state, 0);
    } else if (type === "GroupItem") {
      collectGroupChildren(it.pageItems, unit, warnings, state, 0);
    } else if (type === "TextFrame") {
      pushWarning(warnings, 'TextFrame "' + String(it.name || "") + '" is not outlined; use Type > Create Outlines.');
    }
  }

  function readAdvanceGuides(doc) {
    var map = {};
    var layer = findLayer(doc, ADVANCE_LAYER_NAME);
    if (!layer) return map;
    for (var i = 0; i < layer.pathItems.length; i++) {
      var item = layer.pathItems[i];
      var isGuide = false;
      try { isGuide = item.guides === true; } catch (ignoreGuide) {}
      if (!isGuide) continue;
      var name = "";
      try { name = String(item.name || ""); } catch (ignoreName) {}
      if (name.indexOf("advance|") !== 0) continue;
      try {
        var x = Number(item.pathPoints[0].anchor[0]);
        if (isFinite(x)) map[name.substring(8)] = x;
      } catch (ignorePoint) {}
    }
    return map;
  }

  function actionReadGlyphArtboards(doc) {
    var warnings = [];
    var boards = [];
    var state = { pointCount: 0, truncated: false };

    withDocumentCoordinates(function () {
      for (var i = 0; i < doc.artboards.length; i++) {
        var name = "";
        try { name = String(doc.artboards[i].name || ""); } catch (ignoreName) {}
        var rect = doc.artboards[i].artboardRect;
        boards.push({
          name: name,
          rect: [Number(rect[0]), Number(rect[1]), Number(rect[2]), Number(rect[3])],
          advanceX: null,
          unit: { kind: "group", name: name, contours: [], warnings: [] }
        });
      }

      function bucketFor(it) {
        var b;
        try { b = it.geometricBounds; } catch (ignoreBounds) { return -1; }
        if (!b) return -1;
        var cx = (Number(b[0]) + Number(b[2])) / 2;
        var cy = (Number(b[1]) + Number(b[3])) / 2;
        for (var k = 0; k < boards.length; k++) {
          var r = boards[k].rect;
          if (cx >= r[0] && cx <= r[2] && cy <= r[1] && cy >= r[3]) return k;
        }
        return -1;
      }

      function visitLayer(layer, depth) {
        if (depth > 8) return;
        var lname = "";
        try { lname = String(layer.name || ""); } catch (ignoreLayerName) {}
        if (lname === GUIDES_LAYER_NAME || lname === ADVANCE_LAYER_NAME) return;
        try { if (layer.visible === false) return; } catch (ignoreVisible) {}
        var items = layer.pageItems;
        for (var j = 0; j < items.length; j++) {
          if (state.truncated) return;
          var it = items[j];
          var parentOk = false;
          try { parentOk = it.parent && it.parent.typename === "Layer" && String(it.parent.name) === lname; } catch (ignoreParent) {}
          if (!parentOk) continue;
          var idx = bucketFor(it);
          if (idx < 0) continue;
          collectItemInto(boards[idx].unit, it, boards[idx].unit.warnings, state);
        }
        var subs = layer.layers;
        for (var s = 0; s < subs.length; s++) visitLayer(subs[s], depth + 1);
      }

      for (var l = 0; l < doc.layers.length; l++) visitLayer(doc.layers[l], 0);
    });

    var advances = readAdvanceGuides(doc);
    var out = [];
    for (var b = 0; b < boards.length; b++) {
      var board = boards[b];
      for (var w = 0; w < board.unit.warnings.length; w++) pushWarning(warnings, board.name + ": " + board.unit.warnings[w]);
      out.push({
        name: board.name,
        rect: board.rect,
        advanceX: typeof advances[board.name] === "number" ? advances[board.name] : null,
        unit: board.unit.contours.length > 0 ? board.unit : null
      });
    }
    if (state.truncated) pushWarning(warnings, "Some artwork was skipped because the point limit was reached.");
    return { data: { artboards: out, warnings: warnings }, warnings: warnings };
  }

  function okResponse(action, data, docInfo, warnings) {
    return { ok: true, action: action, document: docInfo, data: data, warnings: warnings || [] };
  }

  function errorResponse(action, code, message, docInfo) {
    return { ok: false, action: action, document: docInfo || null, error: { code: code, message: message } };
  }

  // Opens, creates, saves or closes one glyph set file (.ai).
  function actionGlyphFile(payload) {
    var op = String(payload.op || "");
    if (op === "migrate") {
      // Gives a set file its new name, also when it is open in Illustrator.
      var target = new File(String(payload.path || ""));
      var old = new File(String(payload.legacy || ""));
      if (!old.exists || target.exists) return { found: false, created: false, openedNow: false };
      var oldPath = String(old.fsName).toLowerCase();
      for (var m = 0; m < app.documents.length; m++) {
        var candidate = app.documents[m];
        var candidatePath = "";
        try { candidatePath = String(candidate.fullName.fsName).toLowerCase(); } catch (ignoreNew) {}
        if (candidatePath !== oldPath) continue;
        app.activeDocument = candidate;
        candidate.saveAs(target, new IllustratorSaveOptions());
        if (target.exists) old.remove();
        return { found: target.exists, created: false, openedNow: false };
      }
      return { found: old.rename(target.name), created: false, openedNow: false };
    }
    if (op === "save" || op === "close") {
      var current = app.activeDocument;
      if (String(current.fullName.fsName).toLowerCase() !== String(new File(String(payload.path)).fsName).toLowerCase()) {
        throw new Error("The active document is not the requested glyph file.");
      }
      if (op === "save") current.save();
      else if (current.saved) current.close(SaveOptions.DONOTSAVECHANGES);
      return { found: true, created: false, openedNow: false };
    }
    var file = new File(String(payload.path || ""));
    if (!/\.ai$/i.test(file.name)) throw new Error("A glyph file must be an .ai file.");
    var wanted = String(file.fsName).toLowerCase();
    for (var i = 0; i < app.documents.length; i++) {
      var open = app.documents[i];
      var openPath = "";
      try { openPath = String(open.fullName.fsName).toLowerCase(); } catch (ignoreUnsaved) {}
      if (openPath !== wanted) continue;
      app.activeDocument = open;
      return { found: true, created: false, openedNow: false };
    }
    if (file.exists) {
      app.open(file);
      return { found: true, created: false, openedNow: true };
    }
    if (payload.create !== true) return { found: false, created: false, openedNow: false };
    if (!file.parent.exists && !file.parent.create()) throw new Error("Could not create folder " + file.parent.fsName);
    var made = app.documents.add(DocumentColorSpace.RGB, 1000, 1000);
    made.saveAs(file, new IllustratorSaveOptions());
    return { found: true, created: true, openedNow: true };
  }

  function handleRequest(req) {
    if (!req || typeof req !== "object" || req.protocol !== PROTOCOL) {
      return errorResponse("", "INVALID_REQUEST", "Unsupported protocol or malformed request.");
    }
    var action = String(req.action || "");
    var doc = app.documents.length > 0 ? app.activeDocument : null;
    var docInfo = documentInfo(doc);

    if (action === "ping") {
      var pingDoc = null;
      try { pingDoc = docInfo; } catch (ignorePing) {}
      return okResponse("ping", { version: String(app.version), document: pingDoc }, pingDoc, []);
    }

    if (action === "glyphFile") {
      var fileData = actionGlyphFile(req.payload || {});
      var after = documentInfo(app.documents.length > 0 ? app.activeDocument : null);
      return okResponse(action, fileData, after, []);
    }

    if (!doc) return errorResponse(action, "NO_DOCUMENT", "No open Illustrator document.", null);

    var expect = req.expectDocument;
    if (expect && (expect.id !== docInfo.id || expect.name !== docInfo.name)) {
      return errorResponse(action, "DOCUMENT_CHANGED", "Active document changed; refresh the panel and retry.", docInfo);
    }

    if (action === "createGuides") {
      var guidesResult = actionCreateGuides(doc);
      return okResponse(action, guidesResult.data, docInfo, guidesResult.warnings);
    }
    if (action === "focusGlyphArtboard") {
      var wanted = req.payload ? String(req.payload.name || "") : "";
      var found = false;
      for (var fa = 0; fa < doc.artboards.length; fa++) {
        if (String(doc.artboards[fa].name) !== wanted) continue;
        doc.artboards.setActiveArtboardIndex(fa);
        app.executeMenuCommand("fitin");
        app.redraw();
        found = true;
        break;
      }
      return okResponse(action, { found: found }, docInfo, []);
    }
    if (action === "readGlyphArtboards") {
      var boardsResult = actionReadGlyphArtboards(doc);
      return okResponse(action, boardsResult.data, docInfo, boardsResult.warnings);
    }
    if (action === "importSelection") {
      var importResult = actionImportSelection(doc, req.payload);
      return okResponse(action, importResult.data, docInfo, importResult.warnings);
    }
    return errorResponse(action, "UNKNOWN_ACTION", 'Unknown bridge action "' + action + '".', docInfo);
  }

  global.SCCTLMFontBridge = function (tokenOrPath) {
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
        writeJsonFile(resPath, errorResponse("", "INVALID_REQUEST", "Malformed request JSON: " + (parseErr && parseErr.message ? parseErr.message : String(parseErr)), null));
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
