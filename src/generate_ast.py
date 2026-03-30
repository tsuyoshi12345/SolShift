#!/usr/bin/env python3
"""
generate_ast.py - Generate AST (JSON) from Solidity 0.4.x source code
"""

import json
import re
import sys
from pathlib import Path
from typing import Optional, Tuple, List

try:
    import solcx
    from solcx import compile_standard, install_solc, get_installed_solc_versions
except ImportError:
    print("❌ py-solc-x is not installed")
    print("   Please install it with: pip install py-solc-x")
    sys.exit(1)


# =============================================================================
# Cache for installable versions
# =============================================================================
_installable_versions_cache: Optional[List] = None


def get_installable_versions_cached() -> List:
    """
    Cache and return the result of solcx.get_installable_solc_versions().
    Returns an empty list in case of network errors.
    """
    global _installable_versions_cache
    if _installable_versions_cache is not None:
        return _installable_versions_cache
    try:
        _installable_versions_cache = solcx.get_installable_solc_versions()
        return _installable_versions_cache
    except Exception as e:
        print(f"⚠️  Failed to fetch installable versions: {e}")
        _installable_versions_cache = []
        return _installable_versions_cache


def normalize_version(version: str) -> str:
    """
    Normalize a version string
    """
    parts = version.split('.')
    normalized_parts = []
    for i, part in enumerate(parts):
        # Remove leading zeros from numeric parts (but keep '0' as is)
        normalized = str(int(part))
        normalized_parts.append(normalized)
    return '.'.join(normalized_parts)


def extract_pragma_version_with_range(source_code: str) -> Tuple[Optional[str], Optional[str]]:
    """
    Extract pragma version range from Solidity source code
    """
    # Range pattern: >=0.4.0 <0.5.0 or >=0.4.21 <0.6.0
    range_pattern = r'pragma\s+solidity\s*>=?\s*(\d+\.\d+\.\d+)\s*<?\s*(\d+\.\d+\.\d+)?'
    match = re.search(range_pattern, source_code)
    if match:
        min_ver = normalize_version(match.group(1))
        max_ver = normalize_version(match.group(2)) if match.group(2) else None
        return (min_ver, max_ver)
    
    # Single-version pattern: ^0.4.24, 0.4.26, ~0.4.24
    single_pattern = r'pragma\s+solidity\s*[\^~]?(\d+\.\d+\.\d+)'
    match = re.search(single_pattern, source_code)
    if match:
        return (normalize_version(match.group(1)), None)
    
    return (None, None)


def extract_pragma_version(source_code: str) -> Optional[str]:
    """
    Extract pragma version from Solidity source code
    """
    min_ver, max_ver = extract_pragma_version_with_range(source_code)
    
    if min_ver is None:
        return None
    
    if max_ver:
        max_parts = max_ver.split('.')
        min_parts = min_ver.split('.')
        
        max_major = int(max_parts[0])
        max_minor = int(max_parts[1])
        min_major = int(min_parts[0])
        min_minor = int(min_parts[1])
        
        target_minor = max_minor - 1 if max_minor > 0 else max_minor
        
        if (max_major, target_minor) > (min_major, min_minor):
            return f"{max_major}.{target_minor}.0"
    
    return min_ver


MIN_SUPPORTED = {
    '0.4': '0.4.13',
    '0.5': '0.5.1',
    '0.6': '0.6.1',
    '0.7': '0.7.1',
    '0.8': '0.8.1',
}


def get_best_solc_version(requested: str) -> str:
    """
    Get the closest available solc version to the requested version.
    """
    requested = normalize_version(requested)
    
    parts = requested.split('.')
    major_minor = '.'.join(parts[:2])
    
    if len(parts) == 2:
        return MIN_SUPPORTED.get(major_minor, f"{requested}.0")
    
    min_ver = MIN_SUPPORTED.get(major_minor)
    if min_ver:
        req_patch = int(parts[2]) if len(parts) > 2 else 0
        min_patch = int(min_ver.split('.')[2])
        if req_patch < min_patch:
            print(f"⚠️  solc {requested} is not supported (minimum: {min_ver})")
            return min_ver
        
    return requested


def get_candidate_versions(min_ver: Optional[str], max_ver: Optional[str]) -> List[str]:
    """
    Generate an ordered list of solc versions to try for compilation based on the pragma range.
    """
    if min_ver is None:
        return ['0.4.13']  # Default
    
    min_parts = min_ver.split('.')
    min_major = int(min_parts[0])
    min_minor = int(min_parts[1])
    min_patch = int(min_parts[2]) if len(min_parts) > 2 else 0
    
    if max_ver is None:
        max_major = min_major
        max_minor = min_minor + 1
    else:
        max_parts = max_ver.split('.')
        max_major = int(max_parts[0])
        max_minor = int(max_parts[1])
    
    all_versions = get_installable_versions_cached()
    
    if all_versions:
        all_ver_strs = [str(v) for v in all_versions]
    else:
        all_ver_strs = list(MIN_SUPPORTED.values())

    major_groups: dict[int, List[str]] = {}
    
    for ver_str in all_ver_strs:
        parts = ver_str.split('.')
        if len(parts) != 3:
            continue
        v_major, v_minor, v_patch = int(parts[0]), int(parts[1]), int(parts[2])
        
        ver_tuple = (v_major, v_minor, v_patch)
        min_tuple = (min_major, min_minor, min_patch)
        max_tuple = (max_major, max_minor, 0)
        
        if ver_tuple < min_tuple or ver_tuple >= max_tuple:
            continue
        
        mm = f"{v_major}.{v_minor}"
        if mm in MIN_SUPPORTED:
            min_sup_parts = MIN_SUPPORTED[mm].split('.')
            if v_patch < int(min_sup_parts[2]):
                continue
        
        if v_minor not in major_groups:
            major_groups[v_minor] = []
        major_groups[v_minor].append(ver_str)
    
    for minor in major_groups:
        major_groups[minor].sort(key=lambda v: int(v.split('.')[2]))
    
    candidates: List[str] = []
    for minor in sorted(major_groups.keys(), reverse=True):
        candidates.extend(major_groups[minor])
    
    if not candidates:
        mm = f"{min_major}.{min_minor}"
        fallback = MIN_SUPPORTED.get(mm)
        if fallback:
            candidates = [fallback]
        else:
            candidates = [min_ver]
    
    return candidates


def ensure_solc_installed(version: str) -> str:
    """
    Install the specified solc version if it is not already installed.
    """
    installed = get_installed_solc_versions()
    
    # Compare version strings
    version_installed = any(str(v) == version for v in installed)
    
    if not version_installed:
        print(f"⚙️  Installing solc {version}...")
        install_solc(version)
        print(f"✅ solc {version} installation complete")
    
    return version


def rewrite_pragma_for_min_version(source_code: str, solc_version: str) -> str:
    """
    If the version specified in the pragma is lower than solc_version,
    rewrite the pragma to be compatible with solc_version.
    """
    pragma_match = re.search(r'pragma\s+solidity\s*([^;]+);', source_code)
    if not pragma_match:
        return source_code
    
    pragma_str = pragma_match.group(1).strip()
    
    if pragma_str.startswith('^') or pragma_str.startswith('>=') or pragma_str.startswith('~') or pragma_str.startswith('>'):
        return source_code
    
    exact_match = re.match(r'^=?(\d+\.\d+\.\d+)$', pragma_str)
    if not exact_match:
        return source_code
    
    exact_ver = exact_match.group(1)
    
    exact_parts = [int(p) for p in exact_ver.split('.')]
    solc_parts = [int(p) for p in solc_version.split('.')]
    
    if exact_parts >= solc_parts:
        return source_code
    
    new_pragma = f"pragma solidity ^{solc_version};"
    new_source = source_code[:pragma_match.start()] + new_pragma + source_code[pragma_match.end():]
    print(f"   📝 Rewriting pragma: {pragma_match.group(0)} → {new_pragma}")
    return new_source


def compile_to_ast(source_path: Path, solc_version: str, source_override: Optional[str] = None) -> dict:
    """
    Compile a Solidity file and obtain its AST.
    """
    import time
    
    source_code = source_override if source_override is not None else source_path.read_text(encoding='utf-8')
    file_name = source_path.name
    
    source_code = rewrite_pragma_for_min_version(source_code, solc_version)
    
    compiler_input = {
        "language": "Solidity",
        "sources": {
            file_name: {
                "content": source_code
            }
        },
        "settings": {
            "outputSelection": {
                "*": {
                    "": ["ast"],
                    "*": ["ast"]
                }
            }
        }
    }
    
    solcx.set_solc_version(solc_version)
    
    start_time = time.time()
    output = compile_standard(compiler_input, allow_empty=True)
    elapsed = time.time() - start_time
    print(f"   Compilation complete ({elapsed:.1f} seconds)", flush=True)
    
    if "errors" in output:
        has_error = False
        for error in output["errors"]:
            if error["severity"] == "error":
                print(f"❌ Compilation error: {error['formattedMessage']}")
                has_error = True
            else:
                print(f"⚠️  Warning: {error['formattedMessage']}")
        
        if has_error:
            raise RuntimeError("Compilation error occurred")
    
    if "sources" not in output or file_name not in output["sources"]:
        raise RuntimeError("Compilation result does not contain AST")
    
    ast = output["sources"][file_name].get("ast")
    if ast is None:
        raise RuntimeError("Failed to obtain AST")

    internal_elapsed = time.time() - start_time
    print(f"AST generation time in generate_ast.py: {internal_elapsed:.2f} seconds", flush=True)
    
    return ast


def compile_to_ast_with_fallback(
    source_path: Path,
    candidates: List[str],
    source_override: Optional[str] = None
) -> Tuple[dict, str]:
    """
    Try compiling with a list of candidate versions and obtain the AST.
    """
    first_error: Optional[Exception] = None
    first_error_version: Optional[str] = None
    
    for i, version in enumerate(candidates):
        try:
            ensure_solc_installed(version)
            ast = compile_to_ast(source_path, version, source_override=source_override)
            if i > 0:
                print(f"✅ Compilation successful with solc {version} (fallback)")
            return ast, version
        except Exception as e:
            if first_error is None:
                first_error = e
                first_error_version = version
            if i < len(candidates) - 1:
                # Check the major version of the next candidate.
                next_major = '.'.join(candidates[i + 1].split('.')[:2])
                curr_major = '.'.join(version.split('.')[:2])
                if next_major != curr_major:
                    print(f"⚠️  solc {version} failed. Falling back to {next_major}.x...")
                else:
                    print(f"⚠️  solc {version} failed. Trying {candidates[i + 1]}...")
            else:
                print(f"❌ solc {version} failed. No more candidates to try.")
    
    raise RuntimeError(
        f"Compilation failed with all {len(candidates)} candidate versions."
        f" First error (solc {first_error_version}): {first_error}"
    )


def generate_ast(
    input_path: str,
    output_path: Optional[str] = None,
    solc_version: Optional[str] = None
) -> Tuple[dict, str]:
    """
    Generate AST from a Solidity file and save it as a JSON file
    """
    print(f"\n--- [Step 1] AST generation start ---")
    
    input_file = Path(input_path).resolve()
    if not input_file.exists():
        raise FileNotFoundError(f"File not found: {input_file}")
    
    source_code = input_file.read_text(encoding='utf-8')
    
    min_ver, max_ver = extract_pragma_version_with_range(source_code)
    
    if solc_version is not None:
        solc_version = get_best_solc_version(solc_version)
        
        parts = solc_version.split('.')
        specified_major_minor = f"{parts[0]}.{parts[1]}"
        fallback_min = solc_version
        fallback_max = f"{parts[0]}.{int(parts[1]) + 1}.0"
        fallback_candidates = get_candidate_versions(fallback_min, fallback_max)
        
        if not fallback_candidates or fallback_candidates[0] != solc_version:
            fallback_candidates = [solc_version] + [c for c in fallback_candidates if c != solc_version]
        
        ast, actual_version = compile_to_ast_with_fallback(input_file, fallback_candidates)
    elif min_ver is not None:
        candidates = get_candidate_versions(min_ver, max_ver)
        ast, actual_version = compile_to_ast_with_fallback(input_file, candidates)
    else:
        actual_version = '0.4.13'
        ensure_solc_installed(actual_version)
        ast = compile_to_ast(input_file, actual_version)
    
    print(f"📌 Actual solc version used: {actual_version}")
    
    if output_path is None:
        output_file = input_file.with_suffix('.ast.json')
    else:
        output_file = Path(output_path).resolve()
    
    output_file.parent.mkdir(parents=True, exist_ok=True)
    
    output_data = {
        "_metadata": {
            "source_file": str(input_file),
            "solc_version": actual_version,
            "generator": "generate_ast.py"
        },
        "ast": ast
    }
    
    output_file.write_text(
        json.dumps(output_data, indent=2, ensure_ascii=False),
        encoding='utf-8'
    )
    
    print(f"✅ AST saved: {output_file}")
    
    return ast, str(output_file)


def main():
    """CLI entry point"""
    import argparse
    
    parser = argparse.ArgumentParser(
        description='Generate AST (JSON) from Solidity source code'
    )
    parser.add_argument(
        'input',
        help='Input Solidity file (.sol)'
    )
    parser.add_argument(
        '-o', '--output',
        help='Output JSON file path (default: {input}.ast.json)'
    )
    parser.add_argument(
        '-v', '--solc-version',
        help='Solc version to use (default: auto-detect from pragma or fallback to 0.4.13)'
    )
    
    args = parser.parse_args()
    
    try:
        generate_ast(args.input, args.output, args.solc_version)
    except Exception as e:
        print(f"\n❌ Error: {e}")
        sys.exit(1)


if __name__ == '__main__':
    main()
