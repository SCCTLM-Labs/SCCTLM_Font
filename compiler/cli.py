"""Command-line entry point for the SCCTLM_Font Python compiler sidecar.

Subcommands:
- ``compile-otf``: validate a UFO v3 project and compile it to a static CFF ``.otf``.
- ``validate-ufo``: run the same preflight checks without producing output.

The CEP panel invokes this CLI with ``child_process.execFile`` and passes
``--result-json <tempFile>``; structured results are always written atomically to
that file (never parsed from stdout, which library warnings may pollute).

Phase 5 extends the command table with ``compile-family`` / ``compile-variable``.
"""

from __future__ import annotations

import argparse
import errno
import json
import math
import os
import re
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

# Make sibling flat imports work both when executed as a script (PyInstaller) and
# when imported from tests with ``compiler/`` on sys.path.
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

import ufo2ft  # noqa: E402
import ufoLib2  # noqa: E402

import preflight  # noqa: E402
import var_compile  # noqa: E402
import vietnamese_features  # noqa: E402
from preflight import PathContainmentError, PreflightError, PreflightReport  # noqa: E402

EXIT_OK = 0
EXIT_GENERAL_ERROR = 1
EXIT_VALIDATION_ERROR = 2
EXIT_OUTPUT_LOCKED = 3
VERSION_RE = re.compile(r"^(\d+)(?:\.(\d+))?$")
MIN_UPM = 16
MAX_UPM = 16384


@dataclass
class CompilerError(Exception):
    code: str
    message: str
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    details: dict[str, Any] = field(default_factory=dict)

    def __str__(self) -> str:  # pragma: no cover - trivial
        return f"{self.code}: {self.message}"


def exit_code_for_error(code: str) -> int:
    if code == "OUTPUT_LOCKED":
        return EXIT_OUTPUT_LOCKED
    if code in ("PREFLIGHT_FAILED", "PATH_CONTAINMENT", "INVALID_ARGUMENTS", "UFO_LOAD_FAILED"):
        return EXIT_VALIDATION_ERROR
    return EXIT_GENERAL_ERROR


def parse_version_string(text: str) -> tuple[int, int]:
    match = VERSION_RE.match(text.strip())
    if not match:
        raise CompilerError(
            "INVALID_ARGUMENTS", f"Invalid version {text!r}; expected e.g. '1.000' or '1.2'"
        )
    major = int(match.group(1))
    minor_raw = match.group(2) or ""
    minor = int((minor_raw + "000")[:3]) if minor_raw else 0
    if major < 0 or major > 32767:
        raise CompilerError("INVALID_ARGUMENTS", f"Version major out of range: {major}")
    return major, minor


def _finite_float(raw: str, label: str) -> float:
    try:
        value = float(raw)
    except (TypeError, ValueError) as exc:
        raise CompilerError("INVALID_ARGUMENTS", f"{label} must be a number, got {raw!r}") from exc
    if not math.isfinite(value):
        raise CompilerError("INVALID_ARGUMENTS", f"{label} must be finite")
    return value


def _classify_write_error(exc: BaseException) -> tuple[str, dict[str, Any]]:
    winerror = getattr(exc, "winerror", None)
    errno_value = getattr(exc, "errno", None)
    is_lock = (
        isinstance(exc, PermissionError)
        or winerror in (5, 32, 33)
        or errno_value in (errno.EBUSY, errno.EACCES, errno.EPERM)
    )
    details: dict[str, Any] = {}
    if winerror is not None:
        details["winerror"] = winerror
    if errno_value is not None:
        details["errno"] = errno_value
    if isinstance(errno_value, int):
        try:
            details["errnoName"] = errno.errorcode.get(errno_value, str(errno_value))
        except Exception:
            pass
    if is_lock:
        return "OUTPUT_LOCKED", details
    return "IO_ERROR", details


def atomic_write_otf(ttf: Any, out_path: Path) -> None:
    """Writes ``<out>.tmp.<pid>`` then atomically renames to ``--out`` only on success."""
    tmp_path = out_path.with_name(f"{out_path.name}.tmp.{os.getpid()}")
    try:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        ttf.save(str(tmp_path))
        os.replace(tmp_path, out_path)
    except CompilerError:
        raise
    except Exception as exc:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
        code, details = _classify_write_error(exc)
        message = (
            f"Output file is locked or inaccessible ({exc}); use Dev Test Build or a new file name."
            if code == "OUTPUT_LOCKED"
            else f"Failed to write output font: {exc}"
        )
        raise CompilerError(
            code,
            message,
            details={"outputPath": str(out_path), **details},
        ) from exc


def write_result_json(path: Path, payload: dict[str, Any]) -> None:
    """Atomically writes the structured result JSON so the runner never sees partial JSON."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp.{os.getpid()}")
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    try:
        tmp_path.write_text(text, encoding="utf-8")
        os.replace(tmp_path, path)
    except Exception:
        try:
            path.write_text(text, encoding="utf-8")
        except Exception:
            pass
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass


def _resolve_project_paths(args: argparse.Namespace) -> tuple[Path, Path]:
    ufo_arg = getattr(args, "ufo", None)
    if not isinstance(ufo_arg, str) or not ufo_arg.strip():
        raise CompilerError("INVALID_ARGUMENTS", "--ufo is required")
    if "\0" in ufo_arg:
        raise CompilerError("INVALID_ARGUMENTS", "--ufo contains a NUL byte")
    ufo_path = Path(ufo_arg).resolve()
    project_root_raw = getattr(args, "project_root", None)
    project_root = Path(project_root_raw).resolve() if project_root_raw else ufo_path
    if not preflight.is_relative_to(ufo_path, project_root):
        raise CompilerError(
            "PATH_CONTAINMENT",
            f"UFO path {str(ufo_path)!r} is outside project root {str(project_root)!r}",
        )
    return ufo_path, project_root


def _preflight_or_raise(ufo_path: Path, project_root: Path) -> PreflightReport:
    try:
        report = preflight.preflight_ufo(ufo_path, project_root)
    except PathContainmentError as exc:
        raise CompilerError("PATH_CONTAINMENT", str(exc), errors=[str(exc)]) from exc
    except PreflightError as exc:
        raise CompilerError("PREFLIGHT_FAILED", str(exc), errors=[str(exc)]) from exc
    if report.errors:
        code = "PATH_CONTAINMENT" if report.has_path_violation else "PREFLIGHT_FAILED"
        raise CompilerError(
            code,
            f"Preflight failed with {len(report.errors)} error(s)",
            errors=list(report.errors),
            warnings=list(report.warnings),
        )
    return report


def _apply_metadata_overrides(font: Any, args: argparse.Namespace) -> None:
    info = font.info
    family = getattr(args, "family_name", None)
    if family is not None:
        family = family.strip()
        if not family:
            raise CompilerError("INVALID_ARGUMENTS", "--family-name must not be empty")
        info.familyName = family
    style = getattr(args, "style_name", None)
    if style is not None:
        style = style.strip()
        if not style:
            raise CompilerError("INVALID_ARGUMENTS", "--style-name must not be empty")
        info.styleName = style
    version = getattr(args, "version", None)
    if version is not None:
        major, minor = parse_version_string(version)
        info.versionMajor = major
        info.versionMinor = minor
    designer = getattr(args, "designer", None)
    if designer is not None:
        info.openTypeNameDesigner = designer
    copyright_text = getattr(args, "copyright", None)
    if copyright_text is not None:
        info.copyright = copyright_text
    upm = getattr(args, "units_per_em", None)
    if upm is not None:
        if isinstance(upm, bool) or not isinstance(upm, int) or upm < MIN_UPM or upm > MAX_UPM:
            raise CompilerError(
                "INVALID_ARGUMENTS", f"--units-per-em must be between {MIN_UPM} and {MAX_UPM}"
            )
        info.unitsPerEm = upm
    ascender = getattr(args, "ascender", None)
    descender = getattr(args, "descender", None)
    if ascender is not None:
        info.ascender = _finite_float(str(ascender), "--ascender")
    if descender is not None:
        info.descender = _finite_float(str(descender), "--descender")
    if info.ascender is not None and info.descender is not None and info.ascender <= info.descender:
        raise CompilerError(
            "INVALID_ARGUMENTS", "ascender must be greater than descender"
        )


def _apply_dev_family_suffix(font: Any, suffix: str | None) -> None:
    if suffix is None:
        return
    cleaned = suffix.strip()
    if not cleaned:
        raise CompilerError("INVALID_ARGUMENTS", "--dev-family-suffix must not be empty")
    if any(ord(ch) < 32 or ch == "\x7f" for ch in cleaned):
        raise CompilerError("INVALID_ARGUMENTS", "--dev-family-suffix contains control characters")
    base_family = (font.info.familyName or "").strip() or "SCCTLM Font"
    # Versioned family name (e.g. "MyFont Dev 001") bypasses Illustrator's
    # AdobeFnt*.lst cache and lets each test build install beside the old one.
    font.info.familyName = f"{base_family} {cleaned}"


def compile_ufo_to_otf(
    ufo_path: Path,
    out_path: Path,
    *,
    project_root: Path | None = None,
    args: argparse.Namespace | None = None,
) -> tuple[dict[str, Any], Any, Any, Any]:
    """Compiles a UFO into an in-memory TTFont and writes it atomically to ``out_path``."""
    root = project_root or ufo_path
    report = _preflight_or_raise(ufo_path, root)
    try:
        font = ufoLib2.Font.open(str(ufo_path), lazy=False, validate=True)
    except Exception as exc:
        raise CompilerError(
            "UFO_LOAD_FAILED",
            f"ufoLib2 could not load UFO: {exc}",
            errors=[str(exc)],
            warnings=list(report.warnings),
        ) from exc

    if report.needs_notdef:
        preflight.ensure_notdef(font)

    if args is not None:
        _apply_metadata_overrides(font, args)
        _apply_dev_family_suffix(font, getattr(args, "dev_family_suffix", None))

    ccmp = vietnamese_features.inject_ccmp_feature(font)
    vietnamese_features.inject_alternate_features(font)
    warnings = list(report.warnings)
    if ccmp.skipped_existing_feature:
        warnings.append("features.fea already defines ccmp; skipped automatic ccmp generation.")

    metrics = vietnamese_features.compute_vietnamese_vertical_metrics(font)
    vietnamese_features.apply_vertical_metrics_to_ufo(font, metrics)

    subroutinize = bool(getattr(args, "subroutinize", False)) if args is not None else False
    try:
        ttf = ufo2ft.compileOTF(
            font,
            optimizeCFF=2 if subroutinize else 1,
            # Shapes drawn as separate overlapping pieces become one outline; the UFO keeps them apart.
            removeOverlaps=True,
        )
    except Exception as exc:
        raise CompilerError(
            "COMPILE_FAILED",
            f"ufo2ft compilation failed: {exc}",
            errors=[str(exc)],
            warnings=warnings,
        ) from exc

    family_name = str(getattr(font.info, "familyName", "") or "")
    style_name = str(getattr(font.info, "styleName", "") or "")
    vietnamese_features.finalize_compiled_font(ttf, metrics, family_name, style_name)
    feature_tags = vietnamese_features.collect_feature_tags(ttf)

    if "CFF " not in ttf or "glyf" in ttf:
        raise CompilerError(
            "COMPILE_FAILED",
            "Compiled font is not a CFF-flavored OpenType font",
            warnings=warnings,
        )
    if not {"kern", "mark", "mkmk"}.issubset(set(feature_tags["gpos"])):
        missing = sorted({"kern", "mark", "mkmk"} - set(feature_tags["gpos"]))
        warnings.append(f"Compiled GPOS is missing expected feature(s): {', '.join(missing)}")
    if ccmp.rules and "ccmp" not in feature_tags["gsub"]:
        warnings.append("Compiled GSUB is missing generated ccmp feature.")

    atomic_write_otf(ttf, out_path)

    payload: dict[str, Any] = {
        "ok": True,
        "command": "compile-otf",
        "outputPath": str(out_path),
        "ufoPath": str(ufo_path),
        "projectRoot": str(root),
        "familyName": family_name,
        "styleName": style_name,
        "unitsPerEm": metrics.units_per_em,
        "glyphCount": len(font),
        "unicodeCount": report.unicode_count,
        "kerningPairCount": report.kerning_pair_count,
        "kernPairs": report.kerning_pair_count,
        "groupCount": report.group_count,
        "ccmpRuleCount": len(ccmp.rules),
        "ccmpInjected": ccmp.injected,
        "usWinAscent": metrics.us_win_ascent,
        "usWinDescent": metrics.us_win_descent,
        "typoAscender": metrics.typo_ascender,
        "typoDescender": metrics.typo_descender,
        "yMax": round(metrics.y_max, 3),
        "yMin": round(metrics.y_min, 3),
        "padding": metrics.padding,
        "features": feature_tags,
        "tables": sorted(ttf.keys()),
        "subroutinized": subroutinize,
        "warnings": warnings,
        "errors": [],
    }
    return payload, font, ttf, metrics


def handle_compile_otf(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    ufo_path, project_root = _resolve_project_paths(args)
    out_raw = getattr(args, "out", None)
    if not isinstance(out_raw, str) or not out_raw.strip():
        raise CompilerError("INVALID_ARGUMENTS", "--out is required")
    if "\0" in out_raw:
        raise CompilerError("INVALID_ARGUMENTS", "--out contains a NUL byte")
    out_path = Path(out_raw).resolve()
    if out_path.suffix.lower() != ".otf":
        raise CompilerError("INVALID_ARGUMENTS", "--out must end with .otf")
    if ufo_path == out_path or ufo_path in out_path.parents:
        raise CompilerError("INVALID_ARGUMENTS", "--out must not be inside the UFO project")
    payload, _font, _ttf, _metrics = compile_ufo_to_otf(
        ufo_path, out_path, project_root=project_root, args=args
    )
    return payload, EXIT_OK


def _resolve_designspace_paths(args: argparse.Namespace) -> tuple[Path, Path]:
    ds_arg = getattr(args, "designspace", None)
    if not isinstance(ds_arg, str) or not ds_arg.strip():
        raise CompilerError("INVALID_ARGUMENTS", "--designspace is required")
    if "\0" in ds_arg:
        raise CompilerError("INVALID_ARGUMENTS", "--designspace contains a NUL byte")
    ds_path = Path(ds_arg).resolve()
    if ds_path.suffix.lower() != ".designspace":
        raise CompilerError("INVALID_ARGUMENTS", "--designspace must end with .designspace")
    root_raw = getattr(args, "project_root", None)
    project_root = Path(root_raw).resolve() if root_raw else ds_path.parent
    if not preflight.is_relative_to(ds_path, project_root):
        raise CompilerError(
            "PATH_CONTAINMENT",
            f"DesignSpace path {str(ds_path)!r} is outside project root {str(project_root)!r}",
        )
    return ds_path, project_root


def _raise_var_error(exc: var_compile.VarCompileError) -> None:
    raise CompilerError(
        exc.code,
        exc.message,
        errors=list(exc.errors),
        warnings=list(exc.warnings),
        details=dict(exc.details),
    ) from exc


def handle_compile_family(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    ds_path, project_root = _resolve_designspace_paths(args)
    out_dir_raw = getattr(args, "out_dir", None)
    if not isinstance(out_dir_raw, str) or not out_dir_raw.strip():
        raise CompilerError("INVALID_ARGUMENTS", "--out-dir is required")
    if "\0" in out_dir_raw:
        raise CompilerError("INVALID_ARGUMENTS", "--out-dir contains a NUL byte")
    out_dir = Path(out_dir_raw).resolve()
    try:
        payload = var_compile.compile_family(
            ds_path, out_dir, project_root=project_root, args=args
        )
    except var_compile.VarCompileError as exc:
        _raise_var_error(exc)
    return payload, EXIT_OK


def handle_compile_variable(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    ds_path, project_root = _resolve_designspace_paths(args)
    out_raw = getattr(args, "out", None)
    if not isinstance(out_raw, str) or not out_raw.strip():
        raise CompilerError("INVALID_ARGUMENTS", "--out is required")
    if "\0" in out_raw:
        raise CompilerError("INVALID_ARGUMENTS", "--out contains a NUL byte")
    out_path = Path(out_raw).resolve()
    if out_path.suffix.lower() != ".ttf":
        raise CompilerError("INVALID_ARGUMENTS", "--out must end with .ttf")
    cff2_raw = getattr(args, "cff2_out", None)
    cff2_path: Path | None = None
    if cff2_raw is not None:
        if not isinstance(cff2_raw, str) or not cff2_raw.strip():
            raise CompilerError("INVALID_ARGUMENTS", "--cff2-out must not be empty")
        if "\0" in cff2_raw:
            raise CompilerError("INVALID_ARGUMENTS", "--cff2-out contains a NUL byte")
        cff2_path = Path(cff2_raw).resolve()
        if cff2_path.suffix.lower() != ".otf":
            raise CompilerError("INVALID_ARGUMENTS", "--cff2-out must end with .otf")
    try:
        payload = var_compile.compile_variable(
            ds_path,
            out_path,
            cff2_out_path=cff2_path,
            project_root=project_root,
            args=args,
        )
    except var_compile.VarCompileError as exc:
        _raise_var_error(exc)
    return payload, EXIT_OK


def handle_validate_ufo(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    ufo_path, project_root = _resolve_project_paths(args)
    try:
        report = preflight.preflight_ufo(ufo_path, project_root)
    except PathContainmentError as exc:
        raise CompilerError("PATH_CONTAINMENT", str(exc), errors=[str(exc)]) from exc
    except PreflightError as exc:
        raise CompilerError("PREFLIGHT_FAILED", str(exc), errors=[str(exc)]) from exc
    ok = not report.errors
    payload: dict[str, Any] = {
        "ok": ok,
        "command": "validate-ufo",
        "ufoPath": str(ufo_path),
        "projectRoot": str(project_root),
        "familyName": report.family_name,
        "styleName": report.style_name,
        "unitsPerEm": report.units_per_em,
        "glyphCount": report.glyph_count,
        "unicodeCount": report.unicode_count,
        "needsNotdef": report.needs_notdef,
        "kerningPairCount": report.kerning_pair_count,
        "kernPairs": report.kerning_pair_count,
        "groupCount": report.group_count,
        "errors": list(report.errors),
        "warnings": list(report.warnings),
    }
    if not ok:
        code = "PATH_CONTAINMENT" if report.has_path_violation else "PREFLIGHT_FAILED"
        payload["error"] = {
            "code": code,
            "message": f"Preflight failed with {len(report.errors)} error(s)",
        }
        return payload, EXIT_VALIDATION_ERROR
    return payload, EXIT_OK


CommandHandler = Callable[[argparse.Namespace], tuple[dict[str, Any], int]]
COMMANDS: dict[str, CommandHandler] = {
    "compile-otf": handle_compile_otf,
    "compile-family": handle_compile_family,
    "compile-variable": handle_compile_variable,
    "validate-ufo": handle_validate_ufo,
}


def _add_common_result_flag(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--result-json",
        dest="result_json",
        default=None,
        help="Write structured JSON result to this file (atomic temp+rename).",
    )


def _add_multi_master_metadata_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--project-root", default=None, help="Containment root (default: designspace folder)")
    parser.add_argument("--dev-family-suffix", default=None, help="Append suffix to family name in memory")
    parser.add_argument("--family-name", default=None)
    parser.add_argument("--version", default=None, help="Version e.g. 1.000")
    parser.add_argument("--designer", default=None)
    parser.add_argument("--copyright", default=None)
    parser.add_argument("--units-per-em", dest="units_per_em", type=int, default=None)
    parser.add_argument("--ascender", default=None)
    parser.add_argument("--descender", default=None)
    _add_common_result_flag(parser)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="scctlm-font-compiler",
        description="SCCTLM font compiler sidecar (UFO v3 -> static OTF / validation).",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    compile_parser = subparsers.add_parser("compile-otf", help="Compile a UFO v3 project to .otf")
    compile_parser.add_argument("--ufo", required=True, help="Path to the UFO v3 project folder")
    compile_parser.add_argument("--out", required=True, help="Output .otf path")
    compile_parser.add_argument("--project-root", default=None, help="Containment root (default: UFO folder)")
    compile_parser.add_argument("--dev-family-suffix", default=None, help="Append suffix to family name in memory")
    compile_parser.add_argument("--family-name", default=None)
    compile_parser.add_argument("--style-name", default=None)
    compile_parser.add_argument("--version", default=None, help="Version e.g. 1.000")
    compile_parser.add_argument("--designer", default=None)
    compile_parser.add_argument("--copyright", default=None)
    compile_parser.add_argument("--units-per-em", dest="units_per_em", type=int, default=None)
    compile_parser.add_argument("--ascender", default=None)
    compile_parser.add_argument("--descender", default=None)
    compile_parser.add_argument(
        "--subroutinize",
        action="store_true",
        help="Enable CFF subroutinization (slower; disabled by default)",
    )
    _add_common_result_flag(compile_parser)

    family_parser = subparsers.add_parser(
        "compile-family", help="Instantiate designspace instances and compile Static CFF v1 .otf family"
    )
    family_parser.add_argument("--designspace", required=True, help="Path to the DesignSpace v5 XML manifest")
    family_parser.add_argument("--out-dir", dest="out_dir", required=True, help="Output directory for .otf instances")
    family_parser.add_argument(
        "--subroutinize",
        action="store_true",
        help="Enable CFF subroutinization (slower; disabled by default)",
    )
    _add_multi_master_metadata_flags(family_parser)

    variable_parser = subparsers.add_parser(
        "compile-variable", help="Compile a DesignSpace v5 project to Variable .ttf (gvar) and optional CFF2 .otf"
    )
    variable_parser.add_argument("--designspace", required=True, help="Path to the DesignSpace v5 XML manifest")
    variable_parser.add_argument("--out", required=True, help="Output Variable .ttf path (gvar)")
    variable_parser.add_argument("--cff2-out", dest="cff2_out", default=None, help="Optional Variable .otf path (CFF2)")
    _add_multi_master_metadata_flags(variable_parser)

    validate_parser = subparsers.add_parser("validate-ufo", help="Run preflight validation only")
    validate_parser.add_argument("--ufo", required=True, help="Path to the UFO v3 project folder")
    validate_parser.add_argument("--project-root", default=None, help="Containment root (default: UFO folder)")
    _add_common_result_flag(validate_parser)
    return parser


def _extract_result_json_arg(argv: list[str]) -> str | None:
    for index, token in enumerate(argv):
        if token == "--result-json" and index + 1 < len(argv):
            return argv[index + 1]
        if token.startswith("--result-json="):
            return token.split("=", 1)[1]
    return None


def _error_payload(
    command: str | None,
    code: str,
    message: str,
    *,
    errors: list[str] | None = None,
    warnings: list[str] | None = None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    error_obj: dict[str, Any] = {"code": code, "message": message}
    if details:
        for key, value in details.items():
            if key not in ("code", "message"):
                error_obj[key] = value
    return {
        "ok": False,
        "command": command,
        "error": error_obj,
        "errors": errors if errors else [message],
        "warnings": warnings or [],
    }


def main(argv: list[str] | None = None) -> int:
    start = time.perf_counter()
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    result_json_raw = _extract_result_json_arg(raw_argv)
    result_json_path = Path(result_json_raw).resolve() if result_json_raw else None
    parser = build_parser()

    command_guess: str | None = raw_argv[0] if raw_argv and not raw_argv[0].startswith("-") else None
    try:
        args = parser.parse_args(raw_argv)
    except SystemExit as exc:
        code = exc.code if isinstance(exc.code, int) else EXIT_VALIDATION_ERROR
        if result_json_path is not None:
            payload = _error_payload(command_guess, "INVALID_ARGUMENTS", "Invalid command-line arguments")
            payload["durationMs"] = round((time.perf_counter() - start) * 1000, 2)
            write_result_json(result_json_path, payload)
        return int(code)

    command = getattr(args, "command", None)
    handler = COMMANDS.get(command or "")
    try:
        if handler is None:
            raise CompilerError("INVALID_ARGUMENTS", f"Unknown command: {command!r}")
        payload, exit_code = handler(args)
    except CompilerError as exc:
        payload = _error_payload(
            command,
            exc.code,
            exc.message,
            errors=exc.errors,
            warnings=exc.warnings,
            details=exc.details,
        )
        exit_code = exit_code_for_error(exc.code)
        print(f"[scctlm-font-compiler] {exc.message}", file=sys.stderr)
    except Exception as exc:  # pragma: no cover - defensive top-level guard
        payload = _error_payload(command, "INTERNAL_ERROR", f"Unexpected compiler failure: {exc}")
        exit_code = EXIT_GENERAL_ERROR
        print(f"[scctlm-font-compiler] unexpected failure: {exc}", file=sys.stderr)

    payload["durationMs"] = round((time.perf_counter() - start) * 1000, 2)
    result_path = getattr(args, "result_json", None)
    if isinstance(result_path, str) and result_path:
        try:
            write_result_json(Path(result_path).resolve(), payload)
        except Exception as exc:
            print(f"[scctlm-font-compiler] failed to write result JSON: {exc}", file=sys.stderr)
            if exit_code == EXIT_OK:
                exit_code = EXIT_GENERAL_ERROR
    elif exit_code != EXIT_OK:
        print(json.dumps(payload, ensure_ascii=False), file=sys.stderr)
    return exit_code


def entrypoint() -> None:  # pragma: no cover - PyInstaller console entry
    sys.exit(main())


if __name__ == "__main__":
    entrypoint()
