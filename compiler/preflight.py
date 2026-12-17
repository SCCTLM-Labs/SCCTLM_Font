"""UFO v3 preflight validation for the SCCTLM font compiler sidecar.

Security model:
- Every file read inside a UFO project is resolved relative to the UFO root through
  ``resolve_inside`` which rejects absolute paths, drive letters, UNC prefixes, ``..``
  traversal, ADS colons and symlinks that escape the project root.
- All XML (plists and GLIFs) is parsed with ``defusedxml`` first, blocking DTDs,
  entity declarations and external entities, before ``plistlib`` decodes plists.
- Structural checks: open/degenerate contours, missing components, component cycles,
  duplicate unicodes, invalid anchors and invalid ``groups.plist`` prefixes.

The source UFO is never modified. ``ensure_notdef`` adds a fallback ``.notdef`` glyph
to an in-memory ufoLib2 font during compilation.
"""

from __future__ import annotations

import math
import plistlib
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from xml.etree.ElementTree import Element, ParseError

from defusedxml import ElementTree as DefusedET
from defusedxml.common import DefusedXmlException

KERN1_PREFIX = "public.kern1."
KERN2_PREFIX = "public.kern2."
DEFAULT_LAYER_NAME = "public.default"
MAX_XML_BYTES = 16 * 1024 * 1024
ALLOWED_POINT_TYPES = {"line", "curve", "qcurve", "move"}
ANCHOR_NAME_RE = re.compile(r"^_?[A-Za-z][A-Za-z0-9_.-]*$")
UNICODE_HEX_RE = re.compile(r"^[0-9A-Fa-f]{4,6}$")
NUMBER_RE = re.compile(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$")


class PreflightError(Exception):
    """Base error for unreadable or structurally unusable UFO projects."""


class PathContainmentError(PreflightError):
    """Raised when a path escapes the allowed project root."""


class PreflightXmlError(PreflightError):
    """Raised when a plist or GLIF is malformed or contains unsafe XML constructs."""


@dataclass
class GlyphSummary:
    name: str
    file_name: str
    unicodes: list[int] = field(default_factory=list)
    components: list[str] = field(default_factory=list)
    anchors: list[str] = field(default_factory=list)
    contour_count: int = 0


@dataclass
class PreflightReport:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    glyphs: list[GlyphSummary] = field(default_factory=list)
    glyph_count: int = 0
    unicode_count: int = 0
    needs_notdef: bool = False
    has_path_violation: bool = False
    kerning_pair_count: int = 0
    group_count: int = 0
    family_name: str = ""
    style_name: str = ""
    units_per_em: int = 0

    @property
    def ok(self) -> bool:
        return not self.errors


def is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def resolve_inside(root: Path, candidate: str, *, allow_root: bool = False) -> Path:
    """Resolve a project-relative path, rejecting escapes on Windows and POSIX.

    Rejects empty paths (unless allow_root), NUL bytes, drive letters, UNC prefixes,
    leading separators, ``..`` segments, ADS colons and symlinks escaping ``root``.
    """
    if not isinstance(candidate, str):
        raise PathContainmentError(f"Path must be a string: {candidate!r}")
    if "\0" in candidate:
        raise PathContainmentError("Path contains a NUL byte")
    if candidate == "":
        if allow_root:
            return root.resolve()
        raise PathContainmentError("Path is empty")
    if re.match(r"^[A-Za-z]:", candidate):
        raise PathContainmentError(f"Drive-letter path is not project-relative: {candidate!r}")
    if candidate.startswith("\\\\") or candidate.startswith("//"):
        raise PathContainmentError(f"UNC path is not allowed: {candidate!r}")
    if candidate.startswith("/") or candidate.startswith("\\"):
        raise PathContainmentError(f"Absolute path is not project-relative: {candidate!r}")

    parts: list[str] = []
    for part in re.split(r"[\\/]+", candidate):
        if part in ("", "."):
            continue
        if part == "..":
            raise PathContainmentError(f"Path traversal ('..') is not allowed: {candidate!r}")
        if ":" in part:
            raise PathContainmentError(f"Colon / alternate data stream is not allowed: {candidate!r}")
        if part.endswith(".") or part.endswith(" "):
            raise PathContainmentError(f"Invalid trailing dot/space in path segment: {candidate!r}")
        parts.append(part)

    if not parts:
        if allow_root:
            return root.resolve()
        raise PathContainmentError(f"Path resolves to the project root: {candidate!r}")

    root_resolved = root.resolve()
    target = root_resolved.joinpath(*parts)

    # Walk existing components so an intermediate symlink pointing outside root is caught
    # even when the final file does not exist yet.
    current = root_resolved
    for part in parts:
        current = current / part
        try:
            if current.is_symlink():
                resolved = current.resolve(strict=False)
                if not is_relative_to(resolved, root_resolved):
                    raise PathContainmentError(f"Symlink escapes project root: {candidate!r}")
        except OSError as exc:
            raise PathContainmentError(f"Cannot inspect path component {current}: {exc}") from exc

    resolved_target = target.resolve(strict=False)
    if not is_relative_to(resolved_target, root_resolved):
        raise PathContainmentError(f"Path escapes project root: {candidate!r}")
    return target


def validate_simple_file_name(name: Any, label: str, *, extension: str | None = None) -> str:
    if not isinstance(name, str) or name == "":
        raise PreflightError(f"{label}: file name must be a non-empty string")
    if any(ch in name for ch in ("/", "\\", ":", "\0")):
        raise PathContainmentError(f"{label}: file name must not contain path separators or colons: {name!r}")
    if name in (".", ".."):
        raise PathContainmentError(f"{label}: file name {name!r} is not allowed")
    if name.endswith(".") or name.endswith(" "):
        raise PreflightError(f"{label}: file name must not end with a dot or space: {name!r}")
    if extension is not None and not name.lower().endswith(extension.lower()):
        raise PreflightError(f"{label}: file name {name!r} must end with {extension}")
    return name


def read_xml_secure(path: Path, label: str, *, allow_plist_dtd: bool = False) -> Element:
    """Parse an XML file with entities and external entities forbidden.

    Standard Apple plist DOCTYPE declarations are tolerated for plists, but any
    entity declaration is still rejected by defusedxml (no XXE / billion laughs).
    GLIF files reject DTDs outright.
    """
    try:
        stat = path.stat()
    except OSError as exc:
        raise PreflightError(f"{label}: cannot read file: {exc}") from exc
    if stat.st_size > MAX_XML_BYTES:
        raise PreflightXmlError(f"{label}: XML file exceeds {MAX_XML_BYTES} bytes")
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise PreflightError(f"{label}: cannot read file: {exc}") from exc
    try:
        return DefusedET.fromstring(
            data,
            forbid_dtd=not allow_plist_dtd,
            forbid_entities=True,
            forbid_external=True,
        )
    except DefusedXmlException as exc:
        raise PreflightXmlError(f"{label}: unsafe XML rejected ({exc})") from exc
    except ParseError as exc:
        raise PreflightXmlError(f"{label}: malformed XML ({exc})") from exc


def read_plist_secure(path: Path, label: str) -> Any:
    root = read_xml_secure(path, label, allow_plist_dtd=True)
    if root.tag != "plist":
        raise PreflightXmlError(f"{label}: root element must be <plist>")
    try:
        data = path.read_bytes()
        return plistlib.loads(data)
    except Exception as exc:  # plistlib raises several unrelated exception types
        raise PreflightXmlError(f"{label}: malformed property list ({exc})") from exc


def _parse_number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        if not isinstance(value, str) or not NUMBER_RE.match(value.strip()):
            raise PreflightError(f"{label}: expected a finite number, got {value!r}")
        value = float(value.strip())
    number = float(value)
    if not math.isfinite(number):
        raise PreflightError(f"{label}: number must be finite")
    return number


def _attr_number(el: Element, attr: str, label: str, *, required: bool = True) -> float | None:
    raw = el.attrib.get(attr)
    if raw is None:
        if required:
            raise PreflightError(f"{label}: missing required attribute {attr!r}")
        return None
    return _parse_number(raw, f"{label} @{attr}")


def _parse_glyph_xml(
    root: Element,
    expected_name: str,
    file_label: str,
    report: PreflightReport,
    unicode_owner: dict[int, str],
) -> GlyphSummary:
    summary = GlyphSummary(name=expected_name, file_name=file_label)
    if root.tag != "glyph":
        raise PreflightError(f"{file_label}: root element must be <glyph>")
    name = root.attrib.get("name")
    if name != expected_name:
        raise PreflightError(
            f"{file_label}: glyph name {name!r} does not match contents.plist {expected_name!r}"
        )
    fmt = root.attrib.get("format")
    if fmt != "2":
        raise PreflightError(f"{file_label}: unsupported GLIF format {fmt!r} (expected '2')")

    seen_anchors: set[str] = set()
    for child in root:
        tag = child.tag
        if tag == "advance":
            width = _attr_number(child, "width", f"{file_label} <advance>", required=True)
            if width is not None and width < 0:
                raise PreflightError(f"{file_label}: negative advance width {width}")
        elif tag == "unicode":
            raw_hex = child.attrib.get("hex")
            if raw_hex is None or not UNICODE_HEX_RE.match(raw_hex):
                raise PreflightError(f"{file_label}: invalid unicode hex {raw_hex!r}")
            cp = int(raw_hex, 16)
            if cp > 0x10FFFF:
                raise PreflightError(f"{file_label}: unicode U+{raw_hex} out of range")
            if cp in summary.unicodes:
                raise PreflightError(f"{file_label}: duplicate unicode U+{cp:04X} within glyph")
            owner = unicode_owner.get(cp)
            if owner is not None and owner != expected_name:
                raise PreflightError(
                    f"Duplicate unicode U+{cp:04X} assigned to both {owner!r} and {expected_name!r}"
                )
            unicode_owner[cp] = expected_name
            summary.unicodes.append(cp)
        elif tag == "outline":
            for outline_child in child:
                if outline_child.tag == "contour":
                    open_attr = (outline_child.attrib.get("open") or "").lower()
                    closed_attr = (outline_child.attrib.get("closed") or "").lower()
                    if open_attr in ("yes", "true", "1") or closed_attr in ("no", "false", "0"):
                        raise PreflightError(f"{file_label}: open contour is not allowed in a CFF glyph")
                    points = [p for p in outline_child if p.tag == "point"]
                    if len(points) < 2:
                        raise PreflightError(
                            f"{file_label}: open/degenerate contour with fewer than 2 points"
                        )
                    for point in points:
                        _attr_number(point, "x", f"{file_label} <point>", required=True)
                        _attr_number(point, "y", f"{file_label} <point>", required=True)
                        point_type = point.attrib.get("type")
                        if point_type is not None and point_type not in ALLOWED_POINT_TYPES:
                            raise PreflightError(
                                f"{file_label}: invalid contour point type {point_type!r}"
                            )
                    summary.contour_count += 1
                elif outline_child.tag == "component":
                    base = outline_child.attrib.get("base")
                    if not base or base.strip() == "":
                        raise PreflightError(f"{file_label}: <component> missing base glyph name")
                    if base != base.strip():
                        raise PreflightError(f"{file_label}: <component> base has leading/trailing spaces")
                    summary.components.append(base)
                else:
                    raise PreflightError(
                        f"{file_label}: unsupported <outline> child <{outline_child.tag}>"
                    )
        elif tag == "anchor":
            anchor_name = child.attrib.get("name")
            if not anchor_name or not ANCHOR_NAME_RE.match(anchor_name):
                raise PreflightError(f"{file_label}: invalid anchor name {anchor_name!r}")
            if anchor_name in seen_anchors:
                raise PreflightError(f"{file_label}: duplicate anchor {anchor_name!r}")
            seen_anchors.add(anchor_name)
            _attr_number(child, "x", f"{file_label} <anchor>", required=True)
            _attr_number(child, "y", f"{file_label} <anchor>", required=True)
            summary.anchors.append(anchor_name)
        elif tag in ("lib", "note", "image", "guideline"):
            continue
        else:
            raise PreflightError(f"{file_label}: unsupported <glyph> child <{tag}>")
    return summary


def _parse_groups(ufo_root: Path, report: PreflightReport, glyph_names: set[str]) -> dict[str, Any]:
    groups_path = resolve_inside(ufo_root, "groups.plist")
    if not groups_path.is_file():
        return {}
    data = read_plist_secure(groups_path, "groups.plist")
    if not isinstance(data, dict):
        raise PreflightError("groups.plist: root must be a dict")
    groups: dict[str, Any] = {}
    for key, members in data.items():
        if not isinstance(key, str) or not (
            key.startswith(KERN1_PREFIX) or key.startswith(KERN2_PREFIX)
        ):
            raise PreflightError(
                f"groups.plist: invalid group name {key!r}; kerning groups must start with "
                f"{KERN1_PREFIX!r} or {KERN2_PREFIX!r}"
            )
        suffix = key[len(KERN1_PREFIX) :] if key.startswith(KERN1_PREFIX) else key[len(KERN2_PREFIX) :]
        if not suffix:
            raise PreflightError(f"groups.plist: group name {key!r} has an empty suffix")
        if not isinstance(members, list):
            raise PreflightError(f"groups.plist: group {key!r} must be an array")
        clean: list[str] = []
        for member in members:
            if not isinstance(member, str) or not member:
                raise PreflightError(f"groups.plist: group {key!r} contains an invalid glyph name")
            if member not in glyph_names:
                report.warnings.append(f"groups.plist: group {key!r} references unknown glyph {member!r}")
            if member not in clean:
                clean.append(member)
        groups[key] = clean
    report.group_count = len(groups)
    return groups


def _parse_kerning(ufo_root: Path, report: PreflightReport, glyph_names: set[str], groups: dict[str, Any]) -> None:
    kerning_path = resolve_inside(ufo_root, "kerning.plist")
    if not kerning_path.is_file():
        return
    data = read_plist_secure(kerning_path, "kerning.plist")
    if not isinstance(data, dict):
        raise PreflightError("kerning.plist: root must be a dict")
    pair_count = 0
    for left, right_map in data.items():
        if not isinstance(left, str) or not left:
            raise PreflightError("kerning.plist: left key must be a non-empty string")
        if left.startswith("public.kern") and left not in groups:
            raise PreflightError(f"kerning.plist: left group {left!r} is not defined in groups.plist")
        if not left.startswith("public.kern") and left not in glyph_names:
            report.warnings.append(f"kerning.plist: unknown left glyph {left!r}")
        if not isinstance(right_map, dict):
            raise PreflightError(f"kerning.plist: entry for {left!r} must be a nested dict")
        for right, value in right_map.items():
            if not isinstance(right, str) or not right:
                raise PreflightError("kerning.plist: right key must be a non-empty string")
            if right.startswith("public.kern") and right not in groups:
                raise PreflightError(
                    f"kerning.plist: right group {right!r} is not defined in groups.plist"
                )
            if not right.startswith("public.kern") and right not in glyph_names:
                report.warnings.append(f"kerning.plist: unknown right glyph {right!r}")
            _parse_number(value, f"kerning.plist: kerning {left!r}/{right!r}")
            pair_count += 1
    report.kerning_pair_count = pair_count


def _detect_component_cycles(report: PreflightReport, glyphs: dict[str, GlyphSummary]) -> None:
    state: dict[str, int] = {}
    stack: list[str] = []
    cycle_messages: set[str] = set()

    def visit(name: str) -> None:
        state[name] = 1
        stack.append(name)
        for base in glyphs[name].components:
            if base not in glyphs:
                report.errors.append(
                    f"Glyph {name!r} references missing component {base!r}"
                )
                continue
            status = state.get(base, 0)
            if status == 1:
                start = stack.index(base)
                cycle = stack[start:] + [base]
                message = "Component cycle detected: " + " -> ".join(cycle)
                if message not in cycle_messages:
                    cycle_messages.add(message)
                    report.errors.append(message)
            elif status == 0:
                visit(base)
        stack.pop()
        state[name] = 2

    for glyph_name in sorted(glyphs):
        if state.get(glyph_name, 0) == 0:
            visit(glyph_name)


def _safe_report_error(report: PreflightReport, error: Exception) -> None:
    message = str(error)
    if isinstance(error, PathContainmentError):
        report.has_path_violation = True
        report.errors.append(f"Path containment: {message}")
    elif isinstance(error, PreflightXmlError):
        report.errors.append(f"Unsafe XML: {message}")
    elif isinstance(error, PreflightError):
        report.errors.append(message)
    else:
        report.errors.append(f"Validation error: {error}")


def preflight_ufo(ufo_path: str | Path, project_root: str | Path | None = None) -> PreflightReport:
    """Validate a UFO v3 project and return a structured report.

    Raises ``PathContainmentError`` when the UFO itself is outside ``project_root``.
    Internal validation/XML/path issues are collected in ``report.errors``.
    """
    report = PreflightReport()
    ufo_dir = Path(ufo_path).resolve()
    root = Path(project_root).resolve() if project_root is not None else ufo_dir
    if not is_relative_to(ufo_dir, root):
        raise PathContainmentError(
            f"UFO path {str(ufo_dir)!r} is outside project root {str(root)!r}"
        )
    if not ufo_dir.is_dir():
        raise PreflightError(f"UFO path is not a directory: {str(ufo_dir)!r}")

    def step(func: Any) -> Any:
        try:
            return func()
        except (PreflightError, OSError) as exc:
            _safe_report_error(report, exc)
            return None

    metainfo = step(
        lambda: read_plist_secure(resolve_inside(ufo_dir, "metainfo.plist"), "metainfo.plist")
    )
    if isinstance(metainfo, dict):
        if metainfo.get("formatVersion") != 3:
            report.errors.append(
                f"metainfo.plist: formatVersion must be 3 (got {metainfo.get('formatVersion')!r})"
            )
    elif metainfo is not None:
        report.errors.append("metainfo.plist: root must be a dict")

    fontinfo = step(
        lambda: read_plist_secure(resolve_inside(ufo_dir, "fontinfo.plist"), "fontinfo.plist")
    )
    if isinstance(fontinfo, dict):
        upm = fontinfo.get("unitsPerEm")
        if isinstance(upm, bool) or not isinstance(upm, int) or upm <= 0:
            report.errors.append("fontinfo.plist: unitsPerEm must be a positive integer")
        else:
            report.units_per_em = upm
        family = fontinfo.get("familyName", "")
        style = fontinfo.get("styleName", "")
        if not isinstance(family, str) or not family.strip():
            report.errors.append("fontinfo.plist: familyName must be a non-empty string")
        else:
            report.family_name = family
        if not isinstance(style, str) or not style.strip():
            report.errors.append("fontinfo.plist: styleName must be a non-empty string")
        else:
            report.style_name = style
        for key in ("ascender", "descender", "xHeight", "capHeight", "versionMajor", "versionMinor"):
            if key in fontinfo:
                value = fontinfo[key]
                if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                    report.errors.append(f"fontinfo.plist: {key} must be a finite number")
    elif fontinfo is not None:
        report.errors.append("fontinfo.plist: root must be a dict")

    layer_dir = "glyphs"
    layers = step(
        lambda: read_plist_secure(
            resolve_inside(ufo_dir, "layercontents.plist"), "layercontents.plist"
        )
    )
    if isinstance(layers, list):
        chosen: tuple[str, str] | None = None
        for entry in layers:
            if (
                not isinstance(entry, list)
                or len(entry) != 2
                or not isinstance(entry[0], str)
                or not isinstance(entry[1], str)
            ):
                report.errors.append("layercontents.plist: entries must be [layerName, directory] pairs")
                continue
            try:
                validate_simple_file_name(entry[1], "layercontents.plist layer directory")
            except (PreflightError, PathContainmentError) as exc:
                _safe_report_error(report, exc)
                continue
            if chosen is None or entry[0] == DEFAULT_LAYER_NAME:
                chosen = (entry[0], entry[1])
        if chosen is None:
            report.errors.append("layercontents.plist: no usable layer directory found")
        else:
            layer_dir = chosen[1]
    elif layers is not None:
        report.errors.append("layercontents.plist: root must be an array")

    layer_dir_path = step(lambda: resolve_inside(ufo_dir, layer_dir))
    if layer_dir_path is not None and not layer_dir_path.is_dir():
        report.errors.append(f"layercontents.plist: layer directory {layer_dir!r} does not exist")

    contents_rel = f"{layer_dir}/contents.plist"
    contents = step(lambda: read_plist_secure(resolve_inside(ufo_dir, contents_rel), contents_rel))
    glyph_map: dict[str, GlyphSummary] = {}
    unicode_owner: dict[int, str] = {}
    if isinstance(contents, dict):
        seen_files: dict[str, str] = {}
        glyph_names = sorted(contents)
        for glyph_name in glyph_names:
            if not isinstance(glyph_name, str) or glyph_name == "":
                report.errors.append("contents.plist: glyph name must be a non-empty string")
                continue
            file_name = contents[glyph_name]
            try:
                validate_simple_file_name(
                    file_name, f"contents.plist entry for {glyph_name!r}", extension=".glif"
                )
            except (PreflightError, PathContainmentError) as exc:
                _safe_report_error(report, exc)
                continue
            lower = file_name.lower()
            if lower in seen_files:
                report.errors.append(
                    f"contents.plist: {glyph_name!r} and {seen_files[lower]!r} share filename {file_name!r}"
                )
                continue
            seen_files[lower] = glyph_name

            glif_rel = f"{layer_dir}/{file_name}"
            try:
                glif_path = resolve_inside(ufo_dir, glif_rel)
            except PathContainmentError as exc:
                _safe_report_error(report, exc)
                continue
            try:
                root_el = read_xml_secure(glif_path, glif_rel)
                summary = _parse_glyph_xml(root_el, glyph_name, glif_rel, report, unicode_owner)
                glyph_map[glyph_name] = summary
            except (PreflightError, PathContainmentError) as exc:
                _safe_report_error(report, exc)
        report.glyphs = [glyph_map[n] for n in sorted(glyph_map)]
        report.glyph_count = len(glyph_map)
        report.unicode_count = len(unicode_owner)
    elif contents is not None:
        report.errors.append(f"{contents_rel}: root must be a dict")

    # Groups / kerning / lib security + validation (only once contents were read).
    if glyph_map:
        groups: dict[str, Any] = {}
        try:
            groups = _parse_groups(ufo_dir, report, set(glyph_map))
        except (PreflightError, PathContainmentError) as exc:
            _safe_report_error(report, exc)
        try:
            _parse_kerning(ufo_dir, report, set(glyph_map), groups)
        except (PreflightError, PathContainmentError) as exc:
            _safe_report_error(report, exc)
        lib_path = step(lambda: resolve_inside(ufo_dir, "lib.plist"))
        if lib_path is not None and lib_path.is_file():
            step(lambda: read_plist_secure(lib_path, "lib.plist"))

        _detect_component_cycles(report, glyph_map)

        if ".notdef" not in glyph_map:
            report.needs_notdef = True
            report.warnings.append(
                'Missing ".notdef" glyph; generating a fallback .notdef in memory during compile.'
            )
        if report.glyph_count == 0:
            report.errors.append("UFO contains no glyphs")
    return report


def ensure_notdef(font: Any) -> bool:
    """Adds a valid fallback .notdef outline to an in-memory ufoLib2 font when absent."""
    if ".notdef" in font:
        return False
    glyph = font.newGlyph(".notdef")
    upm = int(getattr(font.info, "unitsPerEm", 1000) or 1000)
    width = max(100, int(round(upm * 0.5)))
    height = max(100, int(round(upm * 0.7)))
    glyph.width = width
    margin_x = max(10, int(round(width * 0.1)))
    x_min = margin_x
    x_max = max(x_min + 1, width - margin_x)
    pen = glyph.getPen()
    pen.moveTo((x_min, 0))
    pen.lineTo((x_min, height))
    pen.lineTo((x_max, height))
    pen.lineTo((x_max, 0))
    pen.closePath()
    return True
