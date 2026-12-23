"""Font-family and variable-font compiler engine (Phase 5).

Implements:
- Secure DesignSpace v5 XML reading with ``defusedxml`` (DTD/entity disabled) and
  strict path containment for every ``<source filename>`` / ``<instance filename>``.
- Automatic default-master synthesis when no source sits at the axis default
  (e.g. Light 300 + Bold 700 on ``wght 100-900 default 400`` -> Regular 400)
  using ``fontMath`` + ``fontTools.varLib.models`` into a temporary build dir.
- ``compile-family``: instantiates named instances via ``ufoProcessor`` +
  ``fontMath`` and compiles each to a true Static CFF v1 ``.otf`` via
  ``ufo2ft.compileOTF()`` with Vietnamese-safe metrics and OpenType features.
- ``compile-variable``: synthesizes the default master when absent, computes
  Vietnamese-safe ``OS/2.usWinAscent`` across all masters and compiles a
  Variable ``.ttf`` (``gvar``) by default plus optional Variable ``.otf``
  (``CFF2``), emitting ``fvar``/``STAT``/``HVAR``.
"""

from __future__ import annotations

import math
import os
import re
import shutil
import tempfile
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

import ufo2ft
import ufoLib2
from defusedxml.common import DefusedXmlException
from fontMath.mathGlyph import MathGlyph
from fontMath.mathInfo import MathInfo
from fontMath.mathKerning import MathKerning
from fontTools.designspaceLib import (
    AxisDescriptor,
    DesignSpaceDocument,
    InstanceDescriptor,
    SourceDescriptor,
)
from fontTools.varLib.models import VariationModel
from ufoProcessor import DesignSpaceProcessor

import preflight
import vietnamese_features
from preflight import PathContainmentError, PreflightError, PreflightXmlError

AXIS_TAG_RE = re.compile(r"^[A-Za-z0-9]{4}$")
FORMAT_RE = re.compile(r"^(\d+)\.(\d+)$")
NUMBER_RE = re.compile(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$")
SANITIZE_FILE_RE = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')


class VarCompileError(Exception):
    """Structured compiler error mapped to CLI codes / ``--result-json``."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        errors: list[str] | None = None,
        warnings: list[str] | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.errors = errors if errors is not None else [message]
        self.warnings = warnings or []
        self.details = details or {}


@dataclass
class DesignAxis:
    tag: str
    name: str
    minimum: float
    default: float
    maximum: float


@dataclass
class DesignSource:
    name: str
    family_name: str
    style_name: str
    location: dict[str, float]  # keyed by axis name
    filename: str
    path: Path


@dataclass
class DesignInstance:
    name: str
    family_name: str
    style_name: str
    location: dict[str, float]  # keyed by axis name
    filename: str | None = None
    path: Path | None = None


@dataclass
class DesignSpaceData:
    path: Path
    project_root: Path
    axes: list[DesignAxis]
    sources: list[DesignSource]
    instances: list[DesignInstance]

    def axis_by_tag(self, tag: str) -> DesignAxis | None:
        for axis in self.axes:
            if axis.tag == tag:
                return axis
        return None

    def axis_by_name(self, name: str) -> DesignAxis | None:
        for axis in self.axes:
            if axis.name == name:
                return axis
        return None

    def default_location(self) -> dict[str, float]:
        return {axis.name: axis.default for axis in self.axes}

    def find_default_source_name(self) -> str | None:
        defaults = self.default_location()
        for source in self.sources:
            if _locations_match(source.location, defaults):
                return source.name
        return None


@dataclass
class SynthesizedDefault:
    source: DesignSource
    style_name: str
    family_name: str
    create_ufo: bool = True


def _error_from_exception(exc: Exception) -> VarCompileError:
    if isinstance(exc, PathContainmentError):
        return VarCompileError("PATH_CONTAINMENT", str(exc), errors=[str(exc)])
    if isinstance(exc, DefusedXmlException):
        return VarCompileError("PREFLIGHT_FAILED", f"Unsafe XML rejected: {exc}", errors=[str(exc)])
    if isinstance(exc, PreflightXmlError):
        return VarCompileError("PREFLIGHT_FAILED", str(exc), errors=[str(exc)])
    if isinstance(exc, PreflightError):
        return VarCompileError("PREFLIGHT_FAILED", str(exc), errors=[str(exc)])
    return VarCompileError("COMPILE_FAILED", str(exc), errors=[str(exc)])


def _parse_number_attr(raw: str | None, label: str) -> float:
    if raw is None or not NUMBER_RE.match(raw.strip()):
        raise VarCompileError("PREFLIGHT_FAILED", f"{label}: invalid number {raw!r}")
    value = float(raw.strip())
    if not math.isfinite(value):
        raise VarCompileError("PREFLIGHT_FAILED", f"{label}: number must be finite")
    return value


def _locations_match(a: dict[str, float], b: dict[str, float], eps: float = 1e-6) -> bool:
    if set(a) != set(b):
        return False
    return all(abs(a[key] - b[key]) <= eps for key in a)


def _read_location(el: Any, axes: list[DesignAxis], label: str) -> dict[str, float]:
    values = {axis.name: axis.default for axis in axes}
    seen: set[str] = set()
    location_el = None
    for child in el:
        if child.tag == "location":
            location_el = child
            break
    if location_el is None:
        return values
    for dim in location_el:
        if dim.tag != "dimension":
            continue
        name = dim.attrib.get("name")
        if not name:
            raise VarCompileError("PREFLIGHT_FAILED", f"{label}: <dimension> missing name")
        axis = next((ax for ax in axes if ax.name == name or ax.tag == name), None)
        if axis is None:
            raise VarCompileError(
                "PREFLIGHT_FAILED", f"{label}: dimension {name!r} does not match any axis"
            )
        raw_value = dim.attrib.get("xvalue")
        if raw_value is None:
            raw_value = dim.attrib.get("uservalue")
        values[axis.name] = _parse_number_attr(raw_value, f"{label} dimension {name!r}")
        seen.add(axis.name)
    return values


def _validate_project_relative(project_root: Path, candidate: str, label: str) -> Path:
    try:
        return preflight.resolve_inside(project_root, candidate)
    except PathContainmentError as exc:
        raise VarCompileError("PATH_CONTAINMENT", f"{label}: {exc}", errors=[str(exc)]) from exc


def read_designspace(designspace_path: str | Path, project_root: str | Path | None = None) -> DesignSpaceData:
    """Reads and validates a DesignSpace XML manifest safely.

    XML is parsed with ``defusedxml`` (DTD and entities forbidden). Every
    ``<source filename>`` and ``<instance filename>`` is required to be a clean
    project-relative path contained inside ``project_root``.
    """
    ds_path = Path(designspace_path).resolve()
    root = Path(project_root).resolve() if project_root is not None else ds_path.parent
    if not preflight.is_relative_to(ds_path, root):
        raise VarCompileError(
            "PATH_CONTAINMENT",
            f"DesignSpace path {str(ds_path)!r} is outside project root {str(root)!r}",
        )
    if not ds_path.is_file():
        raise VarCompileError("PREFLIGHT_FAILED", f"DesignSpace file not found: {ds_path}")

    try:
        root_el = preflight.read_xml_secure(ds_path, ds_path.name, allow_plist_dtd=False)
    except Exception as exc:
        raise _error_from_exception(exc) from exc
    if root_el.tag != "designspace":
        raise VarCompileError("PREFLIGHT_FAILED", "DesignSpace root element must be <designspace>")

    fmt = root_el.attrib.get("format", "")
    match = FORMAT_RE.match(fmt.strip())
    if not match or int(match.group(1)) not in (4, 5):
        raise VarCompileError(
            "PREFLIGHT_FAILED", f"Unsupported DesignSpace format {fmt!r} (expected 5.x)"
        )

    axes: list[DesignAxis] = []
    axis_tags: set[str] = set()
    axis_names: set[str] = set()
    for child in root_el:
        if child.tag != "axes":
            continue
        for axis_el in child:
            if axis_el.tag != "axis":
                continue
            tag = (axis_el.attrib.get("tag") or "").strip()
            name = (axis_el.attrib.get("name") or tag).strip()
            if not AXIS_TAG_RE.match(tag):
                raise VarCompileError("PREFLIGHT_FAILED", f"Invalid axis tag {tag!r} (expected 4 characters)")
            if tag.lower() in axis_tags:
                raise VarCompileError("PREFLIGHT_FAILED", f"Duplicate axis tag {tag!r}")
            if not name:
                raise VarCompileError("PREFLIGHT_FAILED", f"Axis {tag!r} has an empty name")
            if name in axis_names:
                raise VarCompileError("PREFLIGHT_FAILED", f"Duplicate axis name {name!r}")
            minimum = _parse_number_attr(axis_el.attrib.get("minimum"), f"axis {tag} minimum")
            default = _parse_number_attr(axis_el.attrib.get("default"), f"axis {tag} default")
            maximum = _parse_number_attr(axis_el.attrib.get("maximum"), f"axis {tag} maximum")
            if not (minimum < maximum):
                raise VarCompileError("PREFLIGHT_FAILED", f"Axis {tag!r} minimum must be < maximum")
            if not (minimum <= default <= maximum):
                raise VarCompileError("PREFLIGHT_FAILED", f"Axis {tag!r} default must lie within min..max")
            axis_tags.add(tag.lower())
            axis_names.add(name)
            axes.append(DesignAxis(tag=tag, name=name, minimum=minimum, default=default, maximum=maximum))
    if not axes:
        raise VarCompileError("PREFLIGHT_FAILED", "DesignSpace contains no axes")

    sources: list[DesignSource] = []
    source_names: set[str] = set()
    for child in root_el:
        if child.tag != "sources":
            continue
        for src_el in child:
            if src_el.tag != "source":
                continue
            filename = src_el.attrib.get("filename")
            if not filename:
                raise VarCompileError("PREFLIGHT_FAILED", "<source> missing required filename attribute")
            src_path = _validate_project_relative(root, filename, "source filename")
            if not src_path.is_dir():
                raise VarCompileError("PREFLIGHT_FAILED", f"Source UFO directory not found: {filename!r}")
            style_name = (src_el.attrib.get("stylename") or src_el.attrib.get("name") or src_path.stem).strip()
            family_name = (src_el.attrib.get("familyname") or "").strip()
            name = (src_el.attrib.get("name") or style_name or src_path.stem).strip() or src_path.stem
            base_name = name
            suffix = 1
            while name in source_names:
                suffix += 1
                name = f"{base_name}.{suffix}"
            source_names.add(name)
            location = _read_location(src_el, axes, f"source {name!r}")
            sources.append(
                DesignSource(
                    name=name,
                    family_name=family_name,
                    style_name=style_name,
                    location=location,
                    filename=filename,
                    path=src_path,
                )
            )
    if not sources:
        raise VarCompileError("PREFLIGHT_FAILED", "DesignSpace contains no sources")

    default_family = next((s.family_name for s in sources if s.family_name), "SCCTLM Font")
    instances: list[DesignInstance] = []
    for child in root_el:
        if child.tag != "instances":
            continue
        for inst_el in child:
            if inst_el.tag != "instance":
                continue
            style_name = (inst_el.attrib.get("stylename") or inst_el.attrib.get("name") or "").strip()
            if not style_name:
                raise VarCompileError("PREFLIGHT_FAILED", "<instance> missing stylename/name")
            name = (inst_el.attrib.get("name") or style_name).strip()
            family_name = (inst_el.attrib.get("familyname") or default_family).strip()
            filename_raw = inst_el.attrib.get("filename")
            inst_path: Path | None = None
            filename: str | None = None
            if filename_raw is not None and filename_raw.strip() != "":
                filename = filename_raw
                inst_path = _validate_project_relative(root, filename, "instance filename")
            location = _read_location(inst_el, axes, f"instance {name!r}")
            instances.append(
                DesignInstance(
                    name=name,
                    family_name=family_name,
                    style_name=style_name,
                    location=location,
                    filename=filename,
                    path=inst_path,
                )
            )

    return DesignSpaceData(
        path=ds_path,
        project_root=root,
        axes=axes,
        sources=sources,
        instances=instances,
    )


def _sanitize_filename(value: str, fallback: str) -> str:
    cleaned = SANITIZE_FILE_RE.sub("-", value.strip())
    cleaned = re.sub(r"\s+", "-", cleaned)
    cleaned = cleaned.strip("-")
    return cleaned or fallback


def _make_designspace_document(
    data: DesignSpaceData,
    sources: list[DesignSource],
    *,
    family_override: str | None = None,
    instances: list[DesignInstance] | None = None,
) -> DesignSpaceDocument:
    doc = DesignSpaceDocument()
    doc.formatVersion = "5.0"
    for axis in data.axes:
        desc = AxisDescriptor()
        desc.tag = axis.tag
        desc.name = axis.name
        desc.minimum = axis.minimum
        desc.default = axis.default
        desc.maximum = axis.maximum
        doc.addAxis(desc)
    for source in sources:
        desc = SourceDescriptor()
        desc.name = source.name
        desc.familyName = family_override or source.family_name or "SCCTLM Font"
        desc.styleName = source.style_name or source.name
        desc.location = dict(source.location)
        desc.filename = source.filename
        desc.path = str(source.path)
        doc.addSource(desc)
    for instance in instances if instances is not None else data.instances:
        desc = InstanceDescriptor()
        desc.name = instance.name
        desc.familyName = family_override or instance.family_name or "SCCTLM Font"
        desc.styleName = instance.style_name or instance.name
        desc.location = dict(instance.location)
        if instance.filename:
            desc.filename = instance.filename
            if instance.path is not None:
                desc.path = str(instance.path)
        doc.addInstance(desc)
    return doc


def _default_style_name(data: DesignSpaceData) -> str:
    defaults = data.default_location()
    for instance in data.instances:
        if _locations_match(instance.location, defaults):
            return instance.style_name or instance.name
    return "Regular"


def _clone_font_without_glyphs(path: Path) -> ufoLib2.Font:
    font = ufoLib2.Font.open(path, lazy=False, validate=True)
    for name in list(font.keys()):
        del font[name]
    font.kerning.clear()
    return font


def _normalizer_relative_to_base(
    axis: DesignAxis, base_value: float, value: float
) -> float:
    if value >= base_value:
        span = axis.maximum - base_value
    else:
        span = base_value - axis.minimum
    if span == 0:
        return 0.0
    return (value - base_value) / span


def _normalized_location(
    data: DesignSpaceData, base_location: dict[str, float], location: dict[str, float]
) -> dict[str, float]:
    out: dict[str, float] = {}
    for axis in data.axes:
        base_value = base_location.get(axis.name, axis.default)
        value = location.get(axis.name, axis.default)
        out[axis.tag] = _normalizer_relative_to_base(axis, base_value, value)
    return out


def _harmonize_groups_in_memory(fonts: list[Any], warnings: list[str]) -> bool:
    """Unions kerning groups across masters so feature writers merge consistently."""
    all_groups: dict[str, set[str]] = {}
    for font in fonts:
        for group_name, members in font.groups.items():
            all_groups.setdefault(group_name, set()).update(members)
    canonical = {name: sorted(members) for name, members in sorted(all_groups.items())}
    changed = False
    for font in fonts:
        current = {name: list(members) for name, members in font.groups.items()}
        if current != canonical:
            changed = True
            font.groups.clear()
            for name, members in canonical.items():
                font.groups[name] = list(members)
    if changed:
        warnings.append("Harmonized groups.plist across masters for compatible GPOS merging.")
    return changed


def _interpolate_lib_deltas(
    glyph_name: str,
    source_fonts: list[ufoLib2.Font],
    model: VariationModel,
    target_location: dict[str, float],
) -> dict[str, Any] | None:
    """Interpolates ``com.scctlm.componentDeltas`` through the variation model."""
    key = "com.scctlm.componentDeltas"
    mark_names: set[str] = set()
    per_master: list[dict[str, dict[str, float]]] = []
    for font in source_fonts:
        deltas: dict[str, dict[str, float]] = {}
        if glyph_name in font and font[glyph_name].lib:
            raw = font[glyph_name].lib.get(key)
            if isinstance(raw, dict):
                for mark_name, delta in raw.items():
                    if not isinstance(mark_name, str) or not isinstance(delta, dict):
                        continue
                    try:
                        dx = float(delta.get("x", 0.0))
                        dy = float(delta.get("y", 0.0))
                    except (TypeError, ValueError):
                        continue
                    if not (math.isfinite(dx) and math.isfinite(dy)):
                        continue
                    deltas[mark_name] = {"x": dx, "y": dy}
                    mark_names.add(mark_name)
        per_master.append(deltas)
    if not mark_names:
        return None
    clean: dict[str, dict[str, float]] = {}
    for mark_name in sorted(mark_names):
        xs = [d.get(mark_name, {}).get("x", 0.0) for d in per_master]
        ys = [d.get(mark_name, {}).get("y", 0.0) for d in per_master]
        try:
            x = round(float(model.interpolateFromMasters(target_location, xs)), 2)
            y = round(float(model.interpolateFromMasters(target_location, ys)), 2)
        except Exception:
            x, y = 0.0, 0.0
        if x != 0 or y != 0:
            clean[mark_name] = {"x": x, "y": y}
    return clean or None


def synthesize_default_master(
    data: DesignSpaceData,
    work_dir: Path,
    *,
    warnings: list[str] | None = None,
) -> SynthesizedDefault:
    """Creates an interpolated default UFO at the axis defaults in ``work_dir``."""
    warn = warnings if warnings is not None else []
    defaults = data.default_location()
    # Choose the promoted base source closest to the requested default location.
    def distance(source: DesignSource) -> float:
        total = 0.0
        for axis in data.axes:
            span = max(axis.maximum - axis.minimum, 1e-9)
            total += ((source.location.get(axis.name, axis.default) - axis.default) / span) ** 2
        return total

    base_source = min(data.sources, key=distance)
    base_location = dict(base_source.location)

    source_fonts: list[ufoLib2.Font] = []
    for source in data.sources:
        try:
            source_fonts.append(ufoLib2.Font.open(source.path, lazy=False, validate=True))
        except Exception as exc:
            raise VarCompileError(
                "UFO_LOAD_FAILED", f"ufoLib2 could not load master {source.path}: {exc}"
            ) from exc

    normalized_masters = [
        _normalized_location(data, base_location, source.location) for source in data.sources
    ]
    normalized_target = _normalized_location(data, base_location, defaults)
    axis_order = [axis.tag for axis in data.axes]
    try:
        model = VariationModel(normalized_masters, axisOrder=axis_order)
    except Exception as exc:
        raise VarCompileError(
            "COMPILE_FAILED",
            f"Could not build interpolation model for default master synthesis: {exc}",
        ) from exc

    font = _clone_font_without_glyphs(base_source.path)
    base_font = source_fonts[data.sources.index(base_source)]
    style_name = _default_style_name(data)
    family_name = base_source.family_name or str(base_font.info.familyName or "SCCTLM Font")
    font.info.familyName = family_name
    font.info.styleName = style_name

    glyph_names: list[str] = []
    seen_glyphs: set[str] = set()
    for f in source_fonts:
        for name in f.keys():
            if name not in seen_glyphs:
                seen_glyphs.add(name)
                glyph_names.append(name)

    for glyph_name in glyph_names:
        missing = [source.name for source, f in zip(data.sources, source_fonts) if glyph_name not in f]
        if missing:
            fallback_font = next(f for f in source_fonts if glyph_name in f)
            warn.append(
                f"Glyph {glyph_name!r} missing in master(s) {', '.join(missing)}; copied for synthesized default."
            )
            mg = MathGlyph(fallback_font[glyph_name], strict=True)
        else:
            try:
                math_glyphs = [MathGlyph(f[glyph_name], strict=True) for f in source_fonts]
                mg = model.interpolateFromMasters(normalized_target, math_glyphs)
            except Exception as exc:
                warn.append(
                    f"Glyph {glyph_name!r} could not be interpolated for the default master ({exc}); using {base_source.name} outline."
                )
                mg = MathGlyph(base_font[glyph_name], strict=True) if glyph_name in base_font else MathGlyph(
                    next(f for f in source_fonts if glyph_name in f)[glyph_name], strict=True
                )
        glyph = font.newGlyph(glyph_name)
        glyph.width = mg.width
        glyph.unicodes = list(mg.unicodes or [])
        mg.drawPoints(glyph.getPointPen())
        glyph.anchors = [dict(anchor) for anchor in mg.anchors]
        base_glyph = base_font[glyph_name] if glyph_name in base_font else None
        if base_glyph is not None and base_glyph.lib:
            glyph.lib = deepcopy(dict(base_glyph.lib))
        deltas = _interpolate_lib_deltas(
            glyph_name, source_fonts, model, normalized_target
        )
        if deltas:
            glyph.lib["com.scctlm.componentDeltas"] = deltas
        elif glyph.lib and "com.scctlm.componentDeltas" in glyph.lib:
            del glyph.lib["com.scctlm.componentDeltas"]

    try:
        info_mutator = model.interpolateFromMasters(
            normalized_target, [MathInfo(f.info) for f in source_fonts]
        )
        info_mutator.extractInfo(font.info)
    except Exception as exc:
        warn.append(f"Could not interpolate fontinfo for default master: {exc}")
    font.info.familyName = family_name
    font.info.styleName = style_name

    try:
        kerning_mutator = model.interpolateFromMasters(
            normalized_target, [MathKerning(f.kerning, f.groups) for f in source_fonts]
        )
        font.kerning.clear()
        kerning_mutator.extractKerning(font)
    except Exception as exc:
        warn.append(f"Could not interpolate kerning for default master: {exc}")

    # Keep features/lib from the base source (all masters are expected to be compatible).
    features_path = base_source.path / "features.fea"
    if features_path.is_file():
        try:
            font.features.text = features_path.read_text(encoding="utf-8")
        except OSError:
            pass

    safe_style = _sanitize_filename(style_name, "Regular")
    synth_rel = f"sources/{safe_style}.ufo"
    synth_path = work_dir / "sources" / f"{safe_style}.ufo"
    synth_path.parent.mkdir(parents=True, exist_ok=True)
    font.save(synth_path, overwrite=True)

    source_desc = DesignSource(
        name=style_name,
        family_name=family_name,
        style_name=style_name,
        location=defaults,
        filename=synth_rel,
        path=synth_path,
    )
    warn.append(
        f"No source at the axis default; synthesized default master {style_name!r} at "
        + ", ".join(f"{axis.tag}={axis.default:g}" for axis in data.axes)
        + "."
    )
    return SynthesizedDefault(
        source=source_desc, style_name=style_name, family_name=family_name
    )


def _ensure_default_source(
    data: DesignSpaceData, work_dir: Path, warnings: list[str]
) -> tuple[list[DesignSource], SynthesizedDefault | None]:
    if data.find_default_source_name() is not None:
        return list(data.sources), None
    synthesized = synthesize_default_master(data, work_dir, warnings=warnings)
    return [*data.sources, synthesized.source], synthesized


def _apply_metadata_overrides_to_font(font: Any, args: Any, *, style_name: str | None = None) -> None:
    """Applies CLI metadata overrides (family, version, designer, copyright, metrics)."""
    if args is None:
        return
    info = font.info

    def opt(name: str) -> Any:
        return getattr(args, name, None)

    family = opt("family_name")
    if family is not None:
        cleaned = family.strip()
        if not cleaned:
            raise VarCompileError("INVALID_ARGUMENTS", "--family-name must not be empty")
        info.familyName = cleaned
    if style_name is not None:
        info.styleName = style_name
    else:
        style = opt("style_name")
        if style is not None:
            cleaned = style.strip()
            if not cleaned:
                raise VarCompileError("INVALID_ARGUMENTS", "--style-name must not be empty")
            info.styleName = cleaned
    version = opt("version")
    if version is not None:
        match = re.match(r"^(\d+)(?:\.(\d+))?$", str(version).strip())
        if not match:
            raise VarCompileError(
                "INVALID_ARGUMENTS", f"Invalid version {version!r}; expected e.g. '1.000' or '1.2'"
            )
        major = int(match.group(1))
        minor_raw = match.group(2) or ""
        minor = int((minor_raw + "000")[:3]) if minor_raw else 0
        info.versionMajor = major
        info.versionMinor = minor
    designer = opt("designer")
    if designer is not None:
        info.openTypeNameDesigner = designer
    copyright_text = opt("copyright")
    if copyright_text is not None:
        info.copyright = copyright_text
    upm = opt("units_per_em")
    if upm is not None:
        if isinstance(upm, bool) or not isinstance(upm, int) or upm < 16 or upm > 16384:
            raise VarCompileError("INVALID_ARGUMENTS", "--units-per-em must be between 16 and 16384")
        info.unitsPerEm = upm
    ascender = opt("ascender")
    if ascender is not None:
        info.ascender = _finite_number(ascender, "--ascender")
    descender = opt("descender")
    if descender is not None:
        info.descender = _finite_number(descender, "--descender")
    if info.ascender is not None and info.descender is not None and info.ascender <= info.descender:
        raise VarCompileError("INVALID_ARGUMENTS", "ascender must be greater than descender")

    suffix = opt("dev_family_suffix")
    if suffix is not None:
        cleaned = str(suffix).strip()
        if not cleaned:
            raise VarCompileError("INVALID_ARGUMENTS", "--dev-family-suffix must not be empty")
        if any(ord(ch) < 32 or ch == "\x7f" for ch in cleaned):
            raise VarCompileError("INVALID_ARGUMENTS", "--dev-family-suffix contains control characters")
        base_family = (info.familyName or "").strip() or "SCCTLM Font"
        info.familyName = f"{base_family} {cleaned}"


def _finite_number(value: Any, label: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise VarCompileError("INVALID_ARGUMENTS", f"{label} must be a number") from exc
    if not math.isfinite(number):
        raise VarCompileError("INVALID_ARGUMENTS", f"{label} must be finite")
    return number


def _classify_save_error(exc: BaseException) -> dict[str, Any]:
    winerror = getattr(exc, "winerror", None)
    errno_value = getattr(exc, "errno", None)
    details: dict[str, Any] = {}
    if winerror is not None:
        details["winerror"] = winerror
    if errno_value is not None:
        details["errno"] = errno_value
    return details


def save_font_atomic(ttf: Any, out_path: Path) -> None:
    """Writes ``<out>.tmp.<pid>`` and atomically renames to ``out_path``."""
    tmp_path = out_path.with_name(f"{out_path.name}.tmp.{os.getpid()}")
    try:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        ttf.save(str(tmp_path))
        os.replace(tmp_path, out_path)
    except VarCompileError:
        raise
    except Exception as exc:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
        permission = isinstance(exc, PermissionError)
        winerror = getattr(exc, "winerror", None)
        errno_value = getattr(exc, "errno", None)
        is_lock = permission or winerror in (5, 32, 33) or errno_value in (13, 16)
        details = {"outputPath": str(out_path), **_classify_save_error(exc)}
        if is_lock:
            raise VarCompileError(
                "OUTPUT_LOCKED",
                f"Output file is locked or inaccessible ({exc}); use Dev Test Build or a new file name.",
                details=details,
            ) from exc
        raise VarCompileError(
            "COMPILE_FAILED",
            f"Failed to write output font: {exc}",
            details=details,
        ) from exc


def _ensure_not_inside_source_ufos(out_path: Path, sources: Iterable[DesignSource]) -> None:
    for source in sources:
        if preflight.is_relative_to(out_path, source.path):
            raise VarCompileError(
                "INVALID_ARGUMENTS",
                f"Output path {str(out_path)!r} must not be inside source UFO {str(source.path)!r}",
            )


def _compile_static_instance_font(
    font: ufoLib2.Font,
    *,
    out_path: Path,
    args: Any,
    style_name: str,
    warnings: list[str],
) -> dict[str, Any]:
    _apply_metadata_overrides_to_font(font, args, style_name=style_name)
    preflight.ensure_notdef(font)
    ccmp = vietnamese_features.inject_ccmp_feature(font)
    vietnamese_features.inject_alternate_features(font)
    if ccmp.skipped_existing_feature:
        warnings.append("features.fea already defines ccmp; skipped automatic ccmp generation.")
    metrics = vietnamese_features.compute_vietnamese_vertical_metrics(font)
    vietnamese_features.apply_vertical_metrics_to_ufo(font, metrics)
    subroutinize = bool(getattr(args, "subroutinize", False)) if args is not None else False
    try:
        ttf = ufo2ft.compileOTF(font, optimizeCFF=2 if subroutinize else 1, removeOverlaps=True)
    except Exception as exc:
        raise VarCompileError(
            "COMPILE_FAILED",
            f"ufo2ft compilation failed for instance {style_name!r}: {exc}",
            warnings=list(warnings),
        ) from exc
    if "CFF " not in ttf or "CFF2" in ttf or "glyf" in ttf:
        raise VarCompileError(
            "COMPILE_FAILED",
            f"Compiled instance {style_name!r} is not a Static CFF v1 OpenType font",
            warnings=list(warnings),
        )
    family_name = str(getattr(font.info, "familyName", "") or "")
    final_style = str(getattr(font.info, "styleName", style_name) or style_name)
    vietnamese_features.finalize_compiled_font(ttf, metrics, family_name, final_style)
    feature_tags = vietnamese_features.collect_feature_tags(ttf)
    save_font_atomic(ttf, out_path)
    return {
        "instanceName": style_name,
        "familyName": family_name,
        "styleName": final_style,
        "outputPath": str(out_path),
        "glyphCount": len(font),
        "ccmpRuleCount": len(ccmp.rules),
        "usWinAscent": metrics.us_win_ascent,
        "usWinDescent": metrics.us_win_descent,
        "tables": sorted(ttf.keys()),
        "features": feature_tags,
        "subroutinized": subroutinize,
    }


def compile_family(
    designspace_path: str | Path,
    out_dir: str | Path,
    *,
    project_root: str | Path | None = None,
    args: Any = None,
) -> dict[str, Any]:
    """Instantiates every named instance and writes Static CFF v1 ``.otf`` files."""
    warnings: list[str] = []
    try:
        data = read_designspace(designspace_path, project_root)
    except VarCompileError:
        raise
    except Exception as exc:
        raise _error_from_exception(exc) from exc

    out_dir_path = Path(out_dir).resolve()
    out_dir_path.mkdir(parents=True, exist_ok=True)
    for source in data.sources:
        _ensure_not_inside_source_ufos(out_dir_path / "x.otf", [source])

    with tempfile.TemporaryDirectory(prefix="scctlm-font-family-") as tmp:
        work_dir = Path(tmp)
        sources, synthesized = _ensure_default_source(data, work_dir, warnings)
        family_override = getattr(args, "family_name", None) if args is not None else None
        instance_specs = list(data.instances)
        if not instance_specs:
            instance_specs = [
                DesignInstance(
                    name=src.name or src.style_name,
                    family_name=src.family_name or "SCCTLM Font",
                    style_name=src.style_name or src.name,
                    location=dict(src.location),
                )
                for src in sources
            ]
        doc = _make_designspace_document(
            data, sources, family_override=family_override, instances=instance_specs
        )
        temp_ds = work_dir / "compile.designspace"
        try:
            doc.write(temp_ds)
        except Exception as exc:
            raise VarCompileError("COMPILE_FAILED", f"Could not write temp designspace: {exc}") from exc

        try:
            processor = DesignSpaceProcessor.fromfile(str(temp_ds))
            processor.loadFonts()
            processor.findDefault()
        except Exception as exc:
            raise VarCompileError(
                "COMPILE_FAILED", f"ufoProcessor could not load designspace: {exc}", warnings=warnings
            ) from exc
        if processor.default is None:
            raise VarCompileError(
                "COMPILE_FAILED",
                "Default master is missing after synthesis; varLib/ufoProcessor cannot instantiate.",
                warnings=warnings,
            )

        outputs: list[dict[str, Any]] = []
        seen_outputs: set[str] = set()
        order_map = {desc.name: desc for desc in processor.instances}
        for spec in instance_specs:
            inst_desc = order_map.get(spec.name)
            if inst_desc is None:
                # Match fallback by styleName/location.
                inst_desc = next(
                    (
                        d
                        for d in processor.instances
                        if _locations_match(d.location, spec.location) and d.styleName == spec.style_name
                    ),
                    None,
                )
            if inst_desc is None:
                raise VarCompileError(
                    "COMPILE_FAILED", f"Instance {spec.name!r} missing from ufoProcessor document"
                )
            try:
                defcon_font = processor.makeInstance(inst_desc, doRules=True)
            except Exception as exc:
                raise VarCompileError(
                    "COMPILE_FAILED",
                    f"ufoProcessor failed to instantiate {spec.style_name!r}: {exc}",
                    warnings=warnings,
                ) from exc
            style_for_file = _sanitize_filename(
                getattr(args, "family_name", None) or spec.family_name or "SCCTLM Font", "Font"
            )
            style_part = _sanitize_filename(spec.style_name or spec.name, "Regular")
            suffix = ""
            base_file = f"{style_for_file}-{style_part}"
            candidate = out_dir_path / f"{base_file}{suffix}.otf"
            counter = 1
            while candidate.name.lower() in seen_outputs:
                counter += 1
                suffix = f"-{counter}"
                candidate = out_dir_path / f"{base_file}{suffix}.otf"
            seen_outputs.add(candidate.name.lower())

            instance_ufo_path = work_dir / "instances" / f"{style_part}{suffix}.ufo"
            instance_ufo_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                defcon_font.save(instance_ufo_path, 3)
                loaded = ufoLib2.Font.open(instance_ufo_path, lazy=False, validate=True)
            except Exception as exc:
                raise VarCompileError(
                    "COMPILE_FAILED",
                    f"Could not materialize instance UFO {spec.style_name!r}: {exc}",
                    warnings=warnings,
                ) from exc
            # Ensure the final output filename reflects any dev suffix family override.
            final_family = getattr(args, "family_name", None) or spec.family_name or loaded.info.familyName or "SCCTLM Font"
            if args is not None and getattr(args, "dev_family_suffix", None):
                final_family = f"{str(final_family).strip() or 'SCCTLM Font'} {str(args.dev_family_suffix).strip()}"
            out_name = f"{_sanitize_filename(str(final_family), 'Font')}-{style_part}{suffix}.otf"
            out_path = out_dir_path / out_name
            if out_name.lower() in {Path(o["outputPath"]).name.lower() for o in outputs}:
                raise VarCompileError("INVALID_ARGUMENTS", f"Duplicate output filename {out_name!r}")
            _ensure_not_inside_source_ufos(out_path, data.sources)
            info = _compile_static_instance_font(
                loaded,
                out_path=out_path,
                args=args,
                style_name=spec.style_name or spec.name,
                warnings=warnings,
            )
            info["instanceName"] = spec.name
            info["location"] = dict(spec.location)
            outputs.append(info)

    max_win_ascent = max((int(o.get("usWinAscent", 0)) for o in outputs), default=0)
    max_win_descent = max((int(o.get("usWinDescent", 0)) for o in outputs), default=0)
    payload: dict[str, Any] = {
        "ok": True,
        "command": "compile-family",
        "designspacePath": str(data.path),
        "projectRoot": str(data.project_root),
        "outDir": str(out_dir_path),
        "synthesizedDefault": synthesized is not None,
        "defaultMaster": (
            {
                "name": synthesized.source.name,
                "styleName": synthesized.style_name,
                "location": synthesized.source.location,
                "ufoPath": str(synthesized.source.path),
            }
            if synthesized is not None
            else None
        ),
        "instanceCount": len(outputs),
        "outputs": outputs,
        "primaryOutputPath": outputs[0]["outputPath"] if outputs else "",
        "familyName": outputs[0]["familyName"] if outputs else "",
        "usWinAscent": max_win_ascent,
        "usWinDescent": max_win_descent,
        "warnings": warnings,
        "errors": [],
    }
    return payload


def _combined_vietnamese_metrics(
    fonts: list[ufoLib2.Font],
) -> vietnamese_features.VerticalMetrics:
    per_font = [vietnamese_features.compute_vietnamese_vertical_metrics(f) for f in fonts]
    if not per_font:
        raise VarCompileError("COMPILE_FAILED", "No master fonts available for metrics")
    default = per_font[0]
    padding = max(m.padding for m in per_font)
    y_max = max(m.y_max for m in per_font)
    y_min = min(m.y_min for m in per_font)
    typo_asc = default.typo_ascender
    typo_desc = default.typo_descender
    upm = default.units_per_em
    us_win_ascent = max(
        max(m.us_win_ascent for m in per_font),
        int(math.ceil(max(y_max, float(typo_asc)))) + padding,
    )
    us_win_descent = max(
        max(m.us_win_descent for m in per_font),
        int(math.ceil(max(-y_min, float(-typo_desc), 0.0))) + padding,
    )
    return vietnamese_features.VerticalMetrics(
        units_per_em=upm,
        y_max=y_max,
        y_min=y_min,
        typo_ascender=typo_asc,
        typo_descender=typo_desc,
        typo_line_gap=default.typo_line_gap,
        us_win_ascent=max(0, us_win_ascent),
        us_win_descent=max(0, us_win_descent),
        padding=padding,
    )


def _prepare_loaded_document(
    data: DesignSpaceData,
    sources: list[DesignSource],
    *,
    args: Any,
    warnings: list[str],
) -> tuple[DesignSpaceDocument, list[ufoLib2.Font]]:
    doc = _make_designspace_document(
        data, sources, family_override=getattr(args, "family_name", None) if args is not None else None
    )
    loaded_fonts: list[ufoLib2.Font] = []
    for source_desc in doc.sources:
        try:
            font = ufoLib2.Font.open(source_desc.path, lazy=False, validate=True)
        except Exception as exc:
            raise VarCompileError(
                "UFO_LOAD_FAILED", f"ufoLib2 could not load master {source_desc.path}: {exc}"
            ) from exc
        # Validate each project master with the phase-4 preflight checks. Synthesized
        # masters live in the temporary build dir and are derived from valid masters.
        if any(Path(source_desc.path).resolve() == s.path for s in data.sources):
            try:
                report = preflight.preflight_ufo(source_desc.path, data.project_root)
            except (PathContainmentError, PreflightError) as exc:
                raise _error_from_exception(exc) from exc
            if report.errors:
                raise VarCompileError(
                    "PREFLIGHT_FAILED",
                    f"Preflight failed for master {source_desc.path}",
                    errors=list(report.errors),
                    warnings=[*warnings, *report.warnings],
                )
            warnings.extend(w for w in report.warnings if w not in warnings)
        _apply_metadata_overrides_to_font(font, args)
        # Keep source descriptors aligned with the actual metadata.
        source_desc.familyName = str(font.info.familyName or source_desc.familyName or "SCCTLM Font")
        source_desc.styleName = str(font.info.styleName or source_desc.styleName or source_desc.name)
        preflight.ensure_notdef(font)
        loaded_fonts.append(font)

    _harmonize_groups_in_memory(loaded_fonts, warnings)
    for font in loaded_fonts:
        ccmp = vietnamese_features.inject_ccmp_feature(font)
        vietnamese_features.inject_alternate_features(font)
        if ccmp.skipped_existing_feature:
            msg = "features.fea already defines ccmp; skipped automatic ccmp generation."
            if msg not in warnings:
                warnings.append(msg)

    metrics = _combined_vietnamese_metrics(loaded_fonts)
    # Make sure every master carries the same Vietnamese-safe vertical metrics.
    for font in loaded_fonts:
        font.info.ascender = metrics.typo_ascender
        font.info.descender = metrics.typo_descender
        vietnamese_features.apply_vertical_metrics_to_ufo(font, metrics)
    for source_desc, font in zip(doc.sources, loaded_fonts):
        source_desc.font = font
    return doc, loaded_fonts


def _variable_summary(ttf: Any, name_table: Any) -> dict[str, Any]:
    result: dict[str, Any] = {"axes": [], "instances": []}
    if "fvar" in ttf:
        for axis in ttf["fvar"].axes:
            result["axes"].append(
                {
                    "tag": axis.axisTag,
                    "minValue": axis.minValue,
                    "defaultValue": axis.defaultValue,
                    "maxValue": axis.maxValue,
                }
            )
        for inst in ttf["fvar"].instances:
            try:
                subfamily = name_table.getDebugName(inst.subfamilyNameID) if name_table is not None else None
            except Exception:
                subfamily = None
            result["instances"].append(
                {"name": subfamily or "", "coordinates": dict(inst.coordinates)}
            )
    return result


def limit_axes_to_masters(data: DesignSpaceData, warnings: list[str]) -> None:
    """Shrinks every axis to the range the masters cover, so the slider cannot run past them.

    An axis the masters do not vary on is left as it is.
    """
    for axis in data.axes:
        values = [source.location.get(axis.name, axis.default) for source in data.sources]
        low, high = min(values), max(values)
        if not low < high or (low == axis.minimum and high == axis.maximum):
            continue
        warnings.append(f"Trục {axis.tag} được giới hạn từ {low:g} đến {high:g}, đúng bằng các master.")
        axis.minimum, axis.maximum = low, high
        axis.default = min(high, max(low, axis.default))
    inside = [
        instance
        for instance in data.instances
        if all(
            axis.minimum <= instance.location.get(axis.name, axis.default) <= axis.maximum
            for axis in data.axes
        )
    ]
    for instance in data.instances:
        if instance not in inside:
            warnings.append(f"Bỏ instance {instance.style_name!r} vì nằm ngoài phạm vi các master.")
    data.instances[:] = inside


def compile_variable(
    designspace_path: str | Path,
    out_path: str | Path,
    *,
    cff2_out_path: str | Path | None = None,
    project_root: str | Path | None = None,
    args: Any = None,
) -> dict[str, Any]:
    """Compiles a variable ``.ttf`` (``gvar``) and optional CFF2 ``.otf``."""
    warnings: list[str] = []
    try:
        data = read_designspace(designspace_path, project_root)
    except VarCompileError:
        raise
    except Exception as exc:
        raise _error_from_exception(exc) from exc

    ttf_out = Path(out_path).resolve()
    if ttf_out.suffix.lower() != ".ttf":
        raise VarCompileError("INVALID_ARGUMENTS", "--out must end with .ttf for compile-variable")
    cff2_out = Path(cff2_out_path).resolve() if cff2_out_path else None
    if cff2_out is not None and cff2_out.suffix.lower() != ".otf":
        raise VarCompileError("INVALID_ARGUMENTS", "--cff2-out must end with .otf")
    if cff2_out is not None and cff2_out == ttf_out:
        raise VarCompileError("INVALID_ARGUMENTS", "--out and --cff2-out must differ")
    _ensure_not_inside_source_ufos(ttf_out, data.sources)
    if cff2_out is not None:
        _ensure_not_inside_source_ufos(cff2_out, data.sources)

    with tempfile.TemporaryDirectory(prefix="scctlm-font-variable-") as tmp:
        work_dir = Path(tmp)
        limit_axes_to_masters(data, warnings)
        sources, synthesized = _ensure_default_source(data, work_dir, warnings)
        doc, loaded_fonts = _prepare_loaded_document(data, sources, args=args, warnings=warnings)
        combined_metrics = _combined_vietnamese_metrics(loaded_fonts)

        try:
            ttf = ufo2ft.compileVariableTTF(doc)
        except Exception as exc:
            raise VarCompileError(
                "COMPILE_FAILED",
                f"Variable TTF (gvar) compilation failed: {exc}",
                warnings=warnings,
            ) from exc
        if "fvar" not in ttf or "gvar" not in ttf or "STAT" not in ttf:
            raise VarCompileError(
                "COMPILE_FAILED",
                "Compiled variable TTF is missing required fvar/gvar/STAT tables",
                warnings=warnings,
            )
        if "HVAR" not in ttf:
            warnings.append("Compiled variable TTF has no HVAR table (no interpolatable advance widths).")
        defaults = data.default_location()
        default_index = next(
            (
                index
                for index, source_desc in enumerate(doc.sources)
                if _locations_match(source_desc.location, defaults)
            ),
            0,
        )
        default_font = loaded_fonts[default_index]
        # Metadata overrides (including --dev-family-suffix) were already applied
        # to the loaded default font in _prepare_loaded_document.
        family_name = str(default_font.info.familyName or "SCCTLM Font")
        default_style = str(default_font.info.styleName or _default_style_name(data))
        vietnamese_features.finalize_compiled_font(ttf, combined_metrics, family_name, default_style)
        feature_tags = vietnamese_features.collect_feature_tags(ttf)
        ttf_summary = _variable_summary(ttf, ttf["name"] if "name" in ttf else None)
        save_font_atomic(ttf, ttf_out)

        cff2_payload: dict[str, Any] | None = None
        if cff2_out is not None:
            # Build fresh master fonts so cu2qu / prior variable compilation cannot mutate state.
            doc2, loaded2 = _prepare_loaded_document(data, sources, args=args, warnings=[])
            try:
                cff2 = ufo2ft.compileVariableCFF2(doc2)
            except Exception as exc:
                raise VarCompileError(
                    "COMPILE_FAILED",
                    f"Variable OTF (CFF2) compilation failed: {exc}",
                    warnings=warnings,
                ) from exc
            if "fvar" not in cff2 or "CFF2" not in cff2 or "STAT" not in cff2:
                raise VarCompileError(
                    "COMPILE_FAILED",
                    "Compiled variable OTF is missing required fvar/CFF2/STAT tables",
                    warnings=warnings,
                )
            if "HVAR" not in cff2:
                warnings.append("Compiled variable OTF has no HVAR table (no interpolatable advance widths).")
            vietnamese_features.finalize_compiled_font(cff2, combined_metrics, family_name, default_style)
            cff2_summary = _variable_summary(cff2, cff2["name"] if "name" in cff2 else None)
            save_font_atomic(cff2, cff2_out)
            cff2_payload = {
                "outputPath": str(cff2_out),
                "tables": sorted(cff2.keys()),
                "fvarAxes": cff2_summary["axes"],
                "instances": cff2_summary["instances"],
                "hasCFF2": "CFF2" in cff2,
                "hasGvar": "gvar" in cff2,
                "hasSTAT": "STAT" in cff2,
                "hasHVAR": "HVAR" in cff2,
            }

    payload: dict[str, Any] = {
        "ok": True,
        "command": "compile-variable",
        "designspacePath": str(data.path),
        "projectRoot": str(data.project_root),
        "outputPath": str(ttf_out),
        "cff2OutputPath": str(cff2_out) if cff2_out is not None else None,
        "synthesizedDefault": synthesized is not None,
        "defaultMaster": (
            {
                "name": synthesized.source.name,
                "styleName": synthesized.style_name,
                "location": synthesized.source.location,
                "ufoPath": str(synthesized.source.path),
            }
            if synthesized is not None
            else None
        ),
        "familyName": family_name,
        "styleName": default_style,
        "tables": sorted(ttf.keys()),
        "fvarAxes": ttf_summary["axes"],
        "instances": ttf_summary["instances"],
        "hasGvar": "gvar" in ttf,
        "hasCFF2": "CFF2" in ttf,
        "hasSTAT": "STAT" in ttf,
        "hasHVAR": "HVAR" in ttf,
        "usWinAscent": combined_metrics.us_win_ascent,
        "usWinDescent": combined_metrics.us_win_descent,
        "typoAscender": combined_metrics.typo_ascender,
        "typoDescender": combined_metrics.typo_descender,
        "yMax": round(combined_metrics.y_max, 3),
        "yMin": round(combined_metrics.y_min, 3),
        "padding": combined_metrics.padding,
        "features": feature_tags,
        "cff2": cff2_payload,
        "warnings": warnings,
        "errors": [],
    }
    return payload
