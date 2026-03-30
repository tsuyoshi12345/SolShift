#!/usr/bin/env python3
"""
pipeline.py - Solidity code upgrade pipeline implementation
"""

import argparse
import json
import os
import re
import subprocess
import shutil
import sys
import time
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from pathlib import Path
from typing import Optional, List, Dict, Tuple, Callable

if __name__ == '__main__':
    sys.modules.setdefault('pipeline', sys.modules[__name__])

SCRIPT_DIR = Path(__file__).parent.resolve()


# =============================================================================
# definitions and data structures
# =============================================================================

class StepStatus(Enum):
    """Step execution status"""
    SUCCESS = "success"
    FAILED = "failed"
    SKIPPED = "skipped"


class FailureReason(Enum):
    """Failure reason"""
    NONE = "none"  # Success
    INITIAL_AST_FAILED = "initial_ast_failed"  # Failed at initial AST generation (excluded)
    CONVERSION_FAILED = "conversion_failed"  # Failed during conversion
    RESTORE_FAILED = "restore_failed"  # Failed during source code restoration
    UNKNOWN = "unknown"  # Unknown error


@dataclass
class StepResult:
    """Result of each conversion step"""
    step_name: str
    from_version: str
    to_version: str
    status: StepStatus
    input_file: Optional[Path] = None
    output_file: Optional[Path] = None
    ast_file: Optional[Path] = None
    upgraded_ast_file: Optional[Path] = None
    error_message: Optional[str] = None
    upgraders_applied: List[str] = field(default_factory=list)
    is_initial_ast_step: bool = False  # Whether this is the initial AST generation step


@dataclass
class PipelineResult:
    """Overall result of the pipeline"""
    input_file: Path
    output_file: Optional[Path]
    output_dir: Path
    source_version: str
    target_version: str
    steps: List[StepResult] = field(default_factory=list)
    compile_success: Optional[bool] = None
    compile_error: Optional[str] = None
    overall_success: bool = False
    failure_reason: FailureReason = FailureReason.NONE
    timestamp: str = field(default_factory=lambda: datetime.now().isoformat())

# Version transitions definition (synchronized with TypeScript side)
VERSION_TRANSITIONS = [
    {'from': '0.4', 'to': '0.5', 'description': 'constructor, dataLocation, emitEvent, explicitVisibility, constantToView'},
    {'from': '0.5', 'to': '0.6', 'description': 'fallback, virtualOverride'},
    {'from': '0.6', 'to': '0.7', 'description': '(minor changes only)'},
    {'from': '0.7', 'to': '0.8', 'description': 'nowToTimestamp, immutable'},
]


# =============================================================================
# Version detection related
# =============================================================================

def detect_pragma_range(sol_file: Path) -> Dict[str, Optional[str]]:
    """
    Detect pragma version range from a Solidity file
    """
    result: Dict[str, Optional[str]] = {
        'min_version': None,
        'max_version': None,
        'exact_version': None,
        'raw_pragma': None
    }
    
    try:
        content = sol_file.read_text(encoding='utf-8')
        
        pragma_match = re.search(r'pragma\s+solidity\s*([^;]+);', content)
        if not pragma_match:
            return result
        
        pragma_str = pragma_match.group(1).strip()
        result['raw_pragma'] = pragma_str
        
        ge_pattern = r'^>=\s*(\d+\.\d+(?:\.\d+)?)'
        ge_match = re.match(ge_pattern, pragma_str)
        if ge_match:
            min_ver = ge_match.group(1)
            if min_ver.count('.') == 1:
                min_ver = f"{min_ver}.0"
            result['min_version'] = min_ver
            if result['min_version'].count('.') == 1:
                result['min_version'] = f"{result['min_version']}.0"
            
            remaining = pragma_str[ge_match.end():].strip()
            if remaining:
                le_pattern = r'^<\s*(\d+\.\d+(?:\.\d+)?)'
                le_match = re.match(le_pattern, remaining)
                if le_match:
                    max_ver = le_match.group(1)
                    if max_ver.count('.') == 1:
                        max_ver = f"{max_ver}.0"
                    result['max_version'] = max_ver
            return result
        
        caret_pattern = r'\^(\d+\.\d+\.\d+)'
        caret_match = re.search(caret_pattern, pragma_str)
        if caret_match:
            version = caret_match.group(1)
            result['min_version'] = version

            parts = version.split('.')
            if len(parts) >= 2:
                next_minor = int(parts[1]) + 1
                result['max_version'] = f"{parts[0]}.{next_minor}.0"
            return result
        
        tilde_pattern = r'~(\d+\.\d+\.\d+)'
        tilde_match = re.search(tilde_pattern, pragma_str)
        if tilde_match:
            result['min_version'] = tilde_match.group(1)
            return result
        
        exact_pattern = r'^=?(\d+\.\d+\.\d+)$'
        exact_match = re.match(exact_pattern, pragma_str)
        if exact_match:
            result['exact_version'] = exact_match.group(1)
            result['min_version'] = exact_match.group(1)
            return result
        
        minor_pattern = r'\^?(\d+\.\d+)(?!\.\d)'
        minor_match = re.search(minor_pattern, pragma_str)
        if minor_match:
            version = minor_match.group(1)
            result['min_version'] = f"{version}.0"
            return result
            
    except Exception as e:
        print(f"⚠️  pragma detection error: {e}")
    
    return result


def determine_effective_source_version(sol_file: Path, user_specified_version: Optional[str] = None) -> str:
    """
    logit determine the appropriate source version to start conversion from the pragma of a Solidity file
    """
    pragma_info = detect_pragma_range(sol_file)
    
    if not pragma_info['min_version'] and not pragma_info['exact_version']:
        return user_specified_version or '0.4'
    
    if pragma_info['max_version']:
        max_ver = pragma_info['max_version']
        max_parts = max_ver.split('.')
        max_major_minor = f"{max_parts[0]}.{max_parts[1]}"
        
        version_order = ['0.4', '0.5', '0.6', '0.7', '0.8']
        try:
            max_idx = version_order.index(max_major_minor)
            if max_idx > 0:
                effective_version = version_order[max_idx - 1]
                print(f"📌 pragma {pragma_info['raw_pragma']} → {effective_version}")
                return effective_version
        except ValueError:
            pass
    
    if pragma_info['min_version']:
        min_ver = pragma_info['min_version']
        parts = min_ver.split('.')
        effective_version = f"{parts[0]}.{parts[1]}"
        print(f"📌 pragma {pragma_info['raw_pragma']} → {effective_version}")
        return effective_version
    
    if pragma_info['exact_version']:
        exact_ver = pragma_info['exact_version']
        parts = exact_ver.split('.')
        effective_version = f"{parts[0]}.{parts[1]}"
        print(f"📌 pragma {pragma_info['raw_pragma']} → {effective_version}")
        return effective_version
    
    return user_specified_version or '0.4'


def compare_versions(version1: str, version2: str) -> int:
    """
    Compare two version strings (for example, "0.8.1" vs "0.8.0").
    """
    def normalize_version(ver: str) -> List[int]:
        parts = ver.split('.')
        result = [int(p) for p in parts]
        # Pad with zeros until the version has three components.
        while len(result) < 3:
            result.append(0)
        return result
    
    v1_parts = normalize_version(version1)
    v2_parts = normalize_version(version2)
    
    for i in range(3):
        if v1_parts[i] > v2_parts[i]:
            return 1
        elif v1_parts[i] < v2_parts[i]:
            return -1
    return 0


def should_exclude_file(sol_file: Path, min_version: str = "0.8.1") -> bool:
    """
    Check if a Solidity file should be excluded based on the specified version.
    """
    pragma_info = detect_pragma_range(sol_file)
    
    if not pragma_info['min_version'] and not pragma_info['exact_version']:
        return False
    
    check_version = pragma_info['min_version'] or pragma_info['exact_version']
    
    if check_version:
        if compare_versions(check_version, min_version) >= 0:
            return True
    
    return False


# =============================================================================
# Compilation Check Related
# =============================================================================

@dataclass
class CompileResult:
    """Compilation Result"""
    file: Path
    success: bool
    solc_version: str
    errors: List[str]
    warnings: List[str]


def detect_pragma_version(sol_file: Path) -> Optional[str]:
    """
    Detect the pragma version from a Solidity file
    """
    try:
        content = sol_file.read_text(encoding='utf-8')
        
        patterns = [
            r'pragma\s+solidity\s*\^?(\d+\.\d+\.\d+)',
            r'pragma\s+solidity\s*>=?\s*(\d+\.\d+\.\d+)',
            r'pragma\s+solidity\s*\^?(\d+\.\d+)',
        ]
        
        for pattern in patterns:
            match = re.search(pattern, content)
            if match:
                version = match.group(1)
                if version.count('.') == 1:
                    version_map = {
                        '0.4': '0.4.26',
                        '0.5': '0.5.17',
                        '0.6': '0.6.12',
                        '0.7': '0.7.6',
                        '0.8': '0.8.28',
                    }
                    version = version_map.get(version, f"{version}.0")
                return version
                
    except Exception:
        pass
    
    return None


def install_solc_if_needed(version: str) -> bool:
    """Install the required solc version if needed"""
    try:
        result = subprocess.run(
            ['solc-select', 'versions'],
            capture_output=True,
            text=True
        )
        
        installed_versions = result.stdout.strip().split('\n')
        # Extract only the version number from strings like "0.8.1 (current)".
        installed_versions = [v.split()[0] for v in installed_versions if v.strip()]
        
        if version not in installed_versions:
            print(f"   📦 Installing solc {version}...")
            install_result = subprocess.run(
                ['solc-select', 'install', version],
                capture_output=True,
                text=True
            )
            
            if install_result.returncode != 0:
                print(f"   ❌ Failed to install solc {version}: {install_result.stderr}")
                return False
        
        return True
        
    except FileNotFoundError:
        print("⚠️  No installed solc-select found")
        print("   pip install solc-select to install it")
        return False


def get_solc_path(version: str) -> Optional[Path]:
    """
    Get the absolute path of the solc binary.
    
    Since solc-select changes the global state, the absolute path of the binary
    must be used during parallel processing.
    """

    solcx_dir = Path.home() / ".solcx"
    solc_path = solcx_dir / f"solc-v{version}"
    
    if solc_path.exists():
        return solc_path
    
    artifacts_dir = Path.home() / ".solc-select" / "artifacts"
    alt_path = artifacts_dir / f"solc-{version}" / f"solc-{version}"
    if alt_path.exists():
        return alt_path
    
    alt_path2 = artifacts_dir / f"solc-{version}"
    if alt_path2.exists() and alt_path2.is_file():
        return alt_path2
    
    return None


def compile_with_fallback(
    sol_file: Path,
    input_sol_file: Path,
    target_solc: str
) -> tuple[CompileResult, str]:
    """
    Flexible compilation attempt based on the pragma of the input file.
    """

    pragma_info = detect_pragma_range(input_sol_file)
    
    if pragma_info['max_version'] is None and pragma_info['min_version'] is not None:
        print(f"\n📋 No upper limit in pragma, starting flexible compilation attempt")
        print(f"   Input pragma: {pragma_info['raw_pragma']}")
        
        print(f"\n   Attempt 1: Compiling with {target_solc}...")
        result1 = compile_solidity_file(sol_file, target_solc)
        if result1.success:
            print(f"   ✅ {target_solc} compilation succeeded")
            return result1, target_solc
        else:
            print(f"   ❌ {target_solc} compilation failed")
            
            min_version = pragma_info['min_version']
            print(f"\n   Attempt 2: Compiling with {min_version}...")
            result2 = compile_solidity_file(sol_file, min_version)
            if result2.success:
                print(f"   ✅ {min_version} compilation succeeded")
                return result2, min_version
            else:
                print(f"   ❌ {min_version} compilation failed")
                # If both attempts fail, return the first result
                print(f"\n   ⚠️  Both versions failed. Using the result from {target_solc} for error reporting.")
                return result1, target_solc
    else:
        return compile_solidity_file(sol_file, target_solc), target_solc


def compile_solidity_file(sol_file: Path, solc_version: Optional[str] = None) -> CompileResult:
    """
    Unit solidity file compilation using solc with detailed error/warning parsing
    """
    errors: List[str] = []
    warnings: List[str] = []
    
    if solc_version is None:
        solc_version = detect_pragma_version(sol_file)
        if solc_version is None:
            return CompileResult(
                file=sol_file,
                success=False,
                solc_version="unknown",
                errors=["Failed to detect pragma version"],
                warnings=[]
            )
    
    if not install_solc_if_needed(solc_version):
        return CompileResult(
            file=sol_file,
            success=False,
            solc_version=solc_version,
            errors=[f"Failed to install solc {solc_version}"],
            warnings=[]
        )
    
    use_result = subprocess.run(
        ['solc-select', 'use', solc_version],
        capture_output=True,
        text=True
    )
    
    if use_result.returncode != 0:
        return CompileResult(
            file=sol_file,
            success=False,
            solc_version=solc_version,
            errors=[f"Failed to switch to solc {solc_version}: {use_result.stderr}"],
            warnings=[]
        )
    
    try:
        result = subprocess.run(
            ['solc', sol_file.name, '--bin', '--abi'],
            capture_output=True,
            text=True,
            cwd=sol_file.parent
        )
        
        output = result.stdout + result.stderr
        
        error_pattern = re.compile(
            r'^(Error|ParserError|TypeError|DeclarationError|SyntaxError|'
            r'CompilerError|InternalCompilerError|FatalError|'
            r'DocstringParsingError|UnimplementedFeatureError|'
            r'SourceError|JSONError|Exception):'
        )
        warning_pattern = re.compile(r'^Warning:')
        
        current_block: List[str] = []
        current_type: Optional[str] = None  # 'error' or 'warning'
        
        for line in output.split('\n'):
            if error_pattern.match(line):
                if current_block and current_type == 'error':
                    errors.append('\n'.join(current_block))
                elif current_block and current_type == 'warning':
                    warnings.append('\n'.join(current_block))
                current_block = [line.strip()]
                current_type = 'error'
            elif warning_pattern.match(line):
                if current_block and current_type == 'error':
                    errors.append('\n'.join(current_block))
                elif current_block and current_type == 'warning':
                    warnings.append('\n'.join(current_block))
                current_block = [line.strip()]
                current_type = 'warning'
            elif current_type and line.strip():
                current_block.append(line.rstrip())
        
        if current_block and current_type == 'error':
            errors.append('\n'.join(current_block))
        elif current_block and current_type == 'warning':
            warnings.append('\n'.join(current_block))
        
        success = result.returncode == 0 and len(errors) == 0
        
        if not success and len(errors) == 0:
            if output.strip():
                errors.append(output.strip())
            else:
                errors.append(f"solc returned {result.returncode} without error output")
        
        return CompileResult(
            file=sol_file,
            success=success,
            solc_version=solc_version,
            errors=errors,
            warnings=warnings
        )
        
    except Exception as e:
        return CompileResult(
            file=sol_file,
            success=False,
            solc_version=solc_version,
            errors=[str(e)],
            warnings=[]
        )


def check_compile(sol_file: Path, solc_version: Optional[str] = None, verbose: bool = False) -> bool:
    """
    Check if the given Solidity file compiles successfully with the specified solc version.
    """
    print(f"\n🔍 Compilation check: {sol_file.name}")
    
    result = compile_solidity_file(sol_file, solc_version)
    
    if result.success:
        print(f"   ✅ Compilation successful (solc {result.solc_version})")
        if result.warnings:
            print(f"   ⚠️  Warnings: {len(result.warnings)}")
            if verbose:
                for w in result.warnings[:5]:
                    print(f"      {w[:100]}")
        return True
    else:
        print(f"   ❌ Compilation failed (solc {result.solc_version})")
        for err in result.errors[:5]:
            print(f"      {err[:120]}")
        if len(result.errors) > 5:
            print(f"      ... {len(result.errors) - 5} more errors")
        return False


# =============================================================================
# Pipeline related
# =============================================================================


def extract_upgraders_from_ast_metadata(ast_file: Path) -> List[str]:
    """
    Extract upgrader information from the metadata of the transformed AST JSON file.
    """
    import json
    
    try:
        with open(ast_file, 'r', encoding='utf-8') as f:
            data = json.load(f)
        
        metadata = data.get('_metadata', {})
        upgraders = metadata.get('upgraders', [])
        
        return [u for u in upgraders if u and u != 'unknown']
    except Exception as e:
        print(f"⚠️  Failed to read AST metadata: {e}")
        return []


def extract_applied_upgraders_from_log(log_output: str) -> List[str]:
    """
    Extract actual applied upgraders from the log using [APPLIED] or [UpgraderName] tags.
    """
    import re
    upgraders = []
    
    for line in log_output.split('\n'):
        if '[APPLIED]' in line:
            match = re.search(r'\[APPLIED\]\s+(\w+):', line)
            if match:
                upgrader_name = match.group(1)
                if upgrader_name not in upgraders:
                    upgraders.append(upgrader_name)
        elif '[' in line and ']' in line:
            match = re.search(r'\[([A-Za-z0-9]+)\]\s+', line)
            if match:
                upgrader_name = match.group(1)
                if re.match(r'^[A-Z][a-zA-Z0-9]+$', upgrader_name) and upgrader_name not in ['Note', 'Example', 'Warning', 'Error']:
                    if upgrader_name not in upgraders:
                        upgraders.append(upgrader_name)
    
    return upgraders


def cleanup_empty_dir(dir_path: Path) -> None:
    """
    Remove empty directory
    """
    try:
        if dir_path.exists() and dir_path.is_dir():
            if not any(dir_path.iterdir()):
                dir_path.rmdir()
                print(f"🧹 Removed empty directory: {dir_path}")
    except Exception as e:
        print(f"⚠️  Error while removing directory: {e}")


def get_unique_output_dir(base_output_dir: Path, base_name: str) -> Path:
    """
    Get a unique output directory
    """
    candidate = base_output_dir / base_name
    
    if not candidate.exists():
        return candidate
    
    counter = 1
    while True:
        candidate = base_output_dir / f"{base_name}-{counter}"
        if not candidate.exists():
            return candidate
        counter += 1


@dataclass
class CommandResult:
    """Command execution result"""
    success: bool
    stdout: str
    stderr: str
    return_code: int
    error_message: Optional[str] = None


def run_command(cmd: list[str], description: str) -> CommandResult:
    """Execute a command and return the result"""
    print(f"\n{'='*50}")
    print(f"🔧 {description}")
    print(f"{'='*50}")
    print(f"$ {' '.join(cmd)}\n")
    
    result = subprocess.run(cmd, cwd=SCRIPT_DIR.parent, capture_output=True, text=True)
    
    if result.stdout:
        print(result.stdout)
    if result.stderr:
        print(result.stderr, file=sys.stderr)
    
    if result.returncode != 0:
        error_msg = f"{description} failed (exit code: {result.returncode})"
        if result.stdout:
            error_msg += f"\n\n=== stdout ===\n{result.stdout}"
        if result.stderr:
            error_msg += f"\n\n=== stderr ===\n{result.stderr}"
        print(f"\n❌ {description} failed")
        return CommandResult(
            success=False,
            stdout=result.stdout,
            stderr=result.stderr,
            return_code=result.returncode,
            error_message=error_msg
        )
    
    return CommandResult(
        success=True,
        stdout=result.stdout,
        stderr=result.stderr,
        return_code=result.returncode
    )


# =============================================================================
# Stack too deep retry: insert pragma abicoder v1;
# =============================================================================

def _retry_with_abicoder_v1(
    sol_file: Path,
    target_solc: str,
    input_sol: Path
) -> Optional[CompileResult]:
    """
    Insert pragma abicoder v1; into files that encountered a "Stack too deep" error and recompile
    """
    try:
        original_content = sol_file.read_text(encoding='utf-8')

        if 'pragma abicoder v1;' in original_content:
            return None

        import re
        pragma_pattern = re.compile(r'(pragma\s+solidity\s+[^;]+;\s*\n)')
        match = pragma_pattern.search(original_content)

        if not match:
            return None

        insert_pos = match.end()
        modified_content = (
            original_content[:insert_pos] +
            'pragma abicoder v1;\n' +
            original_content[insert_pos:]
        )

        sol_file.write_text(modified_content, encoding='utf-8')

        compile_result, used_solc = compile_with_fallback(sol_file, input_sol, target_solc)

        if compile_result.success:
            print(f"   📝 Inserted pragma abicoder v1; into {sol_file.name}")
            return compile_result
        else:
            sol_file.write_text(original_content, encoding='utf-8')
            return None

    except Exception as e:
        # Restore the original content if an error occurs.
        try:
            sol_file.write_text(original_content, encoding='utf-8')
        except:
            pass
        print(f"   ⚠️  Error during abicoder v1 retry: {e}")
        return None


def step1_generate_ast(input_sol: Path, output_dir: Path, solc_version: Optional[str] = None) -> tuple[Optional[Path], Optional[str]]:
    """Step 1: Solidity → AST
    """
    output_ast = output_dir / f"{input_sol.stem}.ast.json"
    
    cmd = [
        sys.executable,  
        str(SCRIPT_DIR / "generate_ast.py"),
        str(input_sol),
        "-o", str(output_ast)
    ]
    
    if solc_version:
        cmd.extend(["-v", solc_version])
    
    start_time = time.time()
    result = run_command(cmd, "Step 1: Solidity → AST")
    end_time = time.time()
    print(f"\n Solidity → AST time: {end_time - start_time:.2f}s")
    if result.success:
        return output_ast, None
    return None, result.error_message


def step2_upgrade_ast(
    input_ast: Path, 
    output_dir: Path, 
    source_version: Optional[str] = None,
    target_version: str = "0.8",
    upgraders: Optional[list[str]] = None,
    step_by_step: bool = False,
    output_ast_path: Optional[Path] = None
) -> tuple[Optional[Path], Optional[str], str]:
    """Step 2: AST Upgrade (Version Compatibility)"""
    output_ast = output_ast_path or (output_dir / f"{input_ast.stem.replace('.ast', '')}.ast.upgraded.json")
    
    cmd = [
        "npx", "ts-node",
        str(SCRIPT_DIR / "change_AST.ts"),
        str(input_ast),
        str(output_ast),
        f"--from={source_version}",
        f"--to={target_version}"
    ]
    
    if upgraders:
        cmd.append(f"--upgraders={','.join(upgraders)}")
    
    if step_by_step:
        cmd.append("--step-by-step")
    
    description = f"Step 2: AST Upgrade"
    if source_version:
        description += f" ({source_version} → {target_version})"
    
    start_time = time.time()
    result = run_command(cmd, description)
    end_time = time.time()
    print(f"  AST upgrade time: {end_time - start_time:.2f}s")
    log_output = result.stdout + result.stderr
    
    if result.success:
        return output_ast, None, log_output
    return None, result.error_message, log_output


def step3_restore_source(input_ast: Path, output_dir: Path, target_version: str = "0.8.0", output_name: Optional[str] = None) -> tuple[Optional[Path], Optional[str], str]:
    """Step 3: AST → Solidity
    """
    if output_name:
        output_sol = output_dir / output_name
    else:
        base_name = input_ast.stem.replace('.ast.upgraded', '').replace('.ast', '')
        output_sol = output_dir / f"{base_name}.upgraded.sol"
    
    cmd = [
        "npx", "ts-node",
        str(SCRIPT_DIR / "restore.ts"),
        str(input_ast),
        str(output_sol),
        f"--version={target_version}"
    ]
    
    start_time = time.time()
    result = run_command(cmd, f"AST → Solidity Restore (v{target_version})")
    end_time = time.time()
    print(f"  AST → Solidity time: {end_time - start_time:.2f}s")
    log_output = result.stdout + result.stderr
    
    if result.success:
        return output_sol, None, log_output
    return None, result.error_message, log_output


def step4_regenerate_final_ast(input_sol: Path, output_ast: Path, solc_version: str, version_label: str) -> tuple[bool, Optional[str], str]:
    """Step 4: Final Solidity → solc AST Regeneration"""
    cmd = [
        sys.executable,
        str(SCRIPT_DIR / "generate_ast.py"),
        str(input_sol),
        "-o", str(output_ast),
        "-v", solc_version
    ]

    start_time = time.time()
    result = run_command(cmd, f"Final Solidity {version_label} → solc AST Regeneration")
    end_time = time.time()
    print(f"  Final Solidity → AST time: {end_time - start_time:.2f}s")
    log_output = result.stdout + result.stderr

    if result.success:
        return True, None, log_output
    return False, result.error_message, log_output


def read_actual_solc_from_ast(ast_file: Path) -> Optional[str]:
    """
    Read the actual solc version used from the metadata of the AST JSON file.
    """
    try:
        data = json.loads(ast_file.read_text(encoding='utf-8'))
        return data.get('_metadata', {}).get('solc_version')
    except Exception:
        return None


def recalculate_transitions(actual_solc_version: str, target_major: str) -> List[dict]:
    """Recalculate the transition list based on the actual solc version used."""
    parts = actual_solc_version.split('.')
    actual_major = f"{parts[0]}.{parts[1]}" if len(parts) >= 2 else actual_solc_version
    
    transitions = []
    for t in VERSION_TRANSITIONS:
        if t['from'] < actual_major:
            continue
        if t['to'] > target_major:
            break
        if t['from'] >= actual_major:
            transitions.append(t)
    return transitions


def get_solc_version_for_major(major_version: str) -> str:
    """Get the solc version to use from the major version"""
    version_map = {
        '0.4': '0.4.13', 
        '0.5': '0.5.1',
        '0.6': '0.6.1',
        '0.7': '0.7.1',
        '0.8': '0.8.1',
    }
    return version_map.get(major_version, f"{major_version}.0")


def get_target_solc_version(major_version: str) -> str:
    """Get the target solc version for restoration from the major version"""
    version_map = {
        '0.5': '0.5.1',
        '0.6': '0.6.1',
        '0.7': '0.7.1',
        '0.8': '0.8.1',
    }
    return version_map.get(major_version, f"{major_version}.1")


def run_step_by_step_pipeline(
    input_path: str,
    output_dir: str = "./output",
    solc_version: Optional[str] = None,
    source_version: Optional[str] = None,
    target_version: str = "0.8",
    keep_intermediate: bool = True,
    compile_check: bool = False,
    copy_original: bool = False
) -> PipelineResult:
    """
    Run the step-by-step conversion pipeline
    """
    input_sol = Path(input_path).resolve()
    base_output_dir = Path(output_dir).resolve()
    base_name = input_sol.stem
    
    out_dir = get_unique_output_dir(base_output_dir, base_name)
    
    target_major = '.'.join(target_version.split('.')[:2])

    detected_source_version = determine_effective_source_version(input_sol, source_version)
    
    if source_version:
        user_major = '.'.join(source_version.split('.')[:2])
        if detected_source_version != user_major:
            print(f"ℹ️  User specified: {user_major}, pragma detected: {detected_source_version}")
            effective_source_version = detected_source_version
        else:
            effective_source_version = user_major
    elif solc_version:
        parts = solc_version.split('.')
        user_major = f"{parts[0]}.{parts[1]}" if len(parts) >= 2 else solc_version
        if detected_source_version != user_major:
            print(f"ℹ️  User specified solc: {user_major}, pragma detected: {detected_source_version}")
            effective_source_version = detected_source_version
        else:
            effective_source_version = user_major
    else:
        effective_source_version = detected_source_version
    
    pipeline_result = PipelineResult(
        input_file=input_sol,
        output_file=None,
        output_dir=out_dir,
        source_version=effective_source_version,
        target_version=target_major,
        steps=[],
        overall_success=False
    )
    
    transitions = []
    for t in VERSION_TRANSITIONS:
        if t['from'] < effective_source_version:
            continue
        if t['to'] > target_major:
            break
        if t['from'] >= effective_source_version:
            transitions.append(t)
    
    if not transitions:
        print(f"⚠️  no changes required: {effective_source_version} → {target_major}")
        return pipeline_result
    
    print("=" * 60)
    print("🚀 Solidity Step-by-Step Version Upgrade Pipeline")
    print("=" * 60)
    print(f"📄 Input: {input_sol}")
    print(f"📂 Output Directory: {out_dir}")
    print(f"📌 Effective Source Version: {effective_source_version}")
    print(f"🎯 Target Version: {target_major}")
    print(f"📊 Transition Steps: {' → '.join([effective_source_version] + [t['to'] for t in transitions])}")
    

    if not input_sol.exists():
        print(f"\n❌ Error: Input file not found: {input_sol}")
        return pipeline_result
    
    out_dir.mkdir(parents=True, exist_ok=True)
    
    if copy_original:
        original_copy = out_dir / f"{base_name}.original.sol"
        shutil.copy2(input_sol, original_copy)
        print(f"📋 Copied original file: {original_copy}")
    
    # List of intermediate files (for later cleanup)
    intermediate_files: list[Path] = []
    
    # Current input file
    current_sol = input_sol
    current_solc = solc_version
    final_output = None
    
    for i, transition in enumerate(transitions):
        from_ver = transition['from']
        to_ver = transition['to']
        
        step_name = f"{from_ver} → {to_ver}"
        
        is_initial_step = (i == 0) 
        step_result = StepResult(
            step_name=step_name,
            from_version=from_ver,
            to_version=to_ver,
            status=StepStatus.FAILED,
            input_file=current_sol,
            is_initial_ast_step=is_initial_step
        )
        
        print("\n" + "=" * 60)
        print(f"📍 Step {i + 1}/{len(transitions)}: {step_name}")
        print("=" * 60)
        
        # 1. Solidity → AST
        if i == 0:
            pass  
        else:
            current_solc = get_solc_version_for_major(from_ver)

        ast_output, ast_error = step1_generate_ast(current_sol, out_dir, current_solc)
        if ast_output is None:
            step_result.error_message = ast_error
            pipeline_result.steps.append(step_result)
            if is_initial_step:
                pipeline_result.failure_reason = FailureReason.INITIAL_AST_FAILED
            else:
                pipeline_result.failure_reason = FailureReason.CONVERSION_FAILED
            cleanup_empty_dir(out_dir)
            return pipeline_result
        
        if is_initial_step:
            actual_solc = read_actual_solc_from_ast(ast_output)
            if actual_solc:
                actual_major = '.'.join(actual_solc.split('.')[:2])
                if actual_major != effective_source_version:
                    print(f"\n📌 Fallback compilation used solc {actual_solc} (major {actual_major})")
                    print(f"   Recalculating transitions: {actual_major} → {target_major}")
                    effective_source_version = actual_major
                    pipeline_result.source_version = effective_source_version
                    transitions = recalculate_transitions(actual_solc, target_major)
                    if not transitions:
                        print(f"⚠️  no changes required: {effective_source_version} → {target_major}")
                        pipeline_result.overall_success = True
                        pipeline_result.output_file = current_sol
                        return pipeline_result
                    from_ver = transitions[0]['from']
                    to_ver = transitions[0]['to']
                    step_name = f"{from_ver} → {to_ver}"
                    step_result.step_name = step_name
                    step_result.from_version = from_ver
                    step_result.to_version = to_ver
                    print(f"📊 New transition steps: {' → '.join([effective_source_version] + [t['to'] for t in transitions])}")
        
        step_result.ast_file = ast_output
        intermediate_files.append(ast_output)
        
        upgraded_ast, upgrade_error, upgrade_log = step2_upgrade_ast(
            ast_output,
            out_dir,
            source_version=from_ver,
            target_version=to_ver,
            step_by_step=True,
            output_ast_path=out_dir / f"{base_name}.{to_ver}.ast.json"
        )
        if upgraded_ast is None:
            step_result.error_message = upgrade_error
            pipeline_result.steps.append(step_result)
            pipeline_result.failure_reason = FailureReason.CONVERSION_FAILED
            cleanup_empty_dir(out_dir)
            return pipeline_result
        
        step_result.upgraded_ast_file = upgraded_ast
        intermediate_files.append(upgraded_ast)
        
        to_solc = get_target_solc_version(to_ver)
        
        if i == len(transitions) - 1:
            output_name = f"{base_name}.upgraded.sol"
        else:
            output_name = f"{base_name}.{to_ver}.sol"
        
        restored_sol, restore_error, restore_log = step3_restore_source(upgraded_ast, out_dir, to_solc, output_name)
        if restored_sol is None:
            step_result.error_message = restore_error
            pipeline_result.steps.append(step_result)
            pipeline_result.failure_reason = FailureReason.RESTORE_FAILED
            cleanup_empty_dir(out_dir)
            return pipeline_result
        
        step_result.upgraders_applied = []
        applied_from_upgrade_log = extract_applied_upgraders_from_log(upgrade_log)
        applied_from_restore_log = extract_applied_upgraders_from_log(restore_log)

        for u in applied_from_upgrade_log + applied_from_restore_log:
            if u not in step_result.upgraders_applied:
                step_result.upgraders_applied.append(u)
        
        step_result.output_file = restored_sol
        step_result.status = StepStatus.SUCCESS
        pipeline_result.steps.append(step_result)
        
        if i < len(transitions) - 1:
            intermediate_files.append(restored_sol)
        
        current_sol = restored_sol
        current_solc = to_solc
        final_output = restored_sol
        
        if i == len(transitions) - 1:
            final_ast_path = out_dir / f"{base_name}.{to_ver}.ast.json"
            final_solc_ver = get_solc_version_for_major(to_ver)
            regen_success, regen_error, _ = step4_regenerate_final_ast(
                restored_sol,
                final_ast_path,
                final_solc_ver,
                to_ver,
            )
            if regen_success:
                print(f"   ✅ solc AST regenerated: {final_ast_path.name}")
            else:
                print(f"   ⚠️  solc AST regeneration failed: {regen_error}")
        
        print(f"✅ {from_ver} → {to_ver} completed: {restored_sol}")
    
    # Delete intermediate files if requested.
    if not keep_intermediate:
        print("\n🧹 Deleting intermediate files...")
        for f in intermediate_files:
            f.unlink(missing_ok=True)
            print(f"   Deleted: {f.name}")
    
    # Update the final result object.
    pipeline_result.output_file = final_output
    pipeline_result.overall_success = True
    
    # Completed.
    print("\n" + "=" * 60)
    print("✨ Step-by-step conversion pipeline completed!")
    print("=" * 60)
    print(f"📄 Input:  {input_sol}")
    print(f"📄 Output:  {final_output}")
    
    if keep_intermediate:
        print("\n📁 Intermediate files:")
        for f in intermediate_files:
            if f.exists():
                print(f"   {f}")

    if compile_check and final_output:
        target_solc = get_target_solc_version(target_major)
        compile_result, used_solc = compile_with_fallback(final_output, input_sol, target_solc)
        pipeline_result.compile_success = compile_result.success
        
        if not compile_result.success:
            is_stack_too_deep = any("Stack too deep" in e or "stack too deep" in e for e in compile_result.errors)
            if is_stack_too_deep:
                print(f"\n🔄 Stack too deep detected → retrying with pragma abicoder v1; ...")
                retry_result = _retry_with_abicoder_v1(final_output, target_solc, input_sol)
                if retry_result is not None and retry_result.success:
                    compile_result = retry_result
                    pipeline_result.compile_success = True
                    pipeline_result.compile_error = None
                    print(f"   ✅ pragma abicoder v1; inserted, compilation succeeded!")
                else:
                    print(f"   ❌ pragma abicoder v1; inserted, but compilation failed again")
        
        if compile_result.success:
            print(f"\n🔍 Compilation check: {final_output.name}")
            print(f"   ✅ Compilation succeeded (solc {compile_result.solc_version})")
        else:
            # Save all errors (for reporting)
            pipeline_result.compile_error = "\n\n".join(compile_result.errors)
            print(f"\n🔍 Compilation check: {final_output.name}")
            print(f"   ❌ Compilation failed (solc {compile_result.solc_version})")
            print(f"   Number of errors: {len(compile_result.errors)}")
            for i, err in enumerate(compile_result.errors, 1):
                print(f"\n   --- Error {i} ---")
                for line in err.split('\n'):
                    print(f"   {line}")
            print("\n⚠️  Conversion completed, but there are compilation errors")
    
    return pipeline_result


def run_passthrough_pipeline(
    input_path: str,
    output_dir: str = "./output",
    target_version: str = "0.8.0",
    compile_check: bool = False,
    update_pragma: bool = True
) -> PipelineResult:
    """ Run the passthrough pipeline (copy files without applying conversion logic) """
    input_sol = Path(input_path).resolve()
    base_output_dir = Path(output_dir).resolve()
    base_name = input_sol.stem
    
    out_dir = get_unique_output_dir(base_output_dir, base_name)
    out_dir.mkdir(parents=True, exist_ok=True)
    
    target_major = '.'.join(target_version.split('.')[:2])
    
    detected_source_version = determine_effective_source_version(input_sol, None)
    
    pipeline_result = PipelineResult(
        input_file=input_sol,
        output_file=None,
        output_dir=out_dir,
        source_version=detected_source_version,
        target_version=target_major,
        steps=[],
        overall_success=False
    )
    
    print("=" * 60)
    print("🚀 Pass-Through Mode (No Conversion)")
    print("=" * 60)
    print(f"📄 Input:  {input_sol}")
    print(f"📂 Output: {out_dir}")
    print(f"📌 Detected version: {detected_source_version}")
    if update_pragma:
        print(f"🎯 Target pragma version: {target_version}")
    else:
        print("⏭️  pragma will not be updated")
    

    if not input_sol.exists():
        print(f"\n❌ Error: Input file not found: {input_sol}")
        return pipeline_result
    
    source_code = input_sol.read_text(encoding='utf-8')
    
    if update_pragma:
        version_map = {
            '0.4': '0.4.26',
            '0.5': '0.5.1',
            '0.6': '0.6.1',
            '0.7': '0.7.1',
            '0.8': '0.8.1',
        }
        pragma_version = version_map.get(target_major, f"{target_major}.1")
        source_code = re.sub(
            r'pragma\s+solidity\s+[^;]+;',
            f'pragma solidity ^{pragma_version};',
            source_code
        )
        print(f"✅ pragma updated to ^{pragma_version}")
    
    # Add SPDX-License-Identifier if it is missing.
    if 'SPDX-License-Identifier' not in source_code:
        source_code = '// SPDX-License-Identifier: UNLICENSED\n' + source_code
        print("✅ SPDX-License-Identifier added")
    
    output_sol = out_dir / f"{base_name}.passthrough.sol"
    
    output_sol.write_text(source_code, encoding='utf-8')
    pipeline_result.output_file = output_sol
    
    original_copy = out_dir / f"{base_name}.original.sol"
    shutil.copy2(input_sol, original_copy)
    
    print(f"\n✅ Pass-through completed: {output_sol}")
    
    step_result = StepResult(
        step_name="passthrough",
        from_version=detected_source_version,
        to_version=target_major,
        status=StepStatus.SUCCESS,
        input_file=input_sol,
        output_file=output_sol,
        upgraders_applied=[]
    )
    pipeline_result.steps.append(step_result)
    pipeline_result.overall_success = True
    
    if compile_check:
        target_solc_version = get_target_solc_version(target_major)
        print(f"\n🔍 Compiling... (solc {target_solc_version})")
        
        compile_result, actual_solc = compile_with_fallback(
            output_sol,
            input_sol,
            target_solc_version
        )
        
        pipeline_result.compile_success = compile_result.success
        
        if not compile_result.success:
            is_stack_too_deep = any("Stack too deep" in e or "stack too deep" in e for e in compile_result.errors)
            if is_stack_too_deep:
                print(f"\n🔄 Stack too deep detected → inserting pragma abicoder v1; and retrying...")
                retry_result = _retry_with_abicoder_v1(output_sol, target_solc_version, input_sol)
                if retry_result is not None and retry_result.success:
                    compile_result = retry_result
                    pipeline_result.compile_success = True
                    pipeline_result.compile_error = None
                    print(f"   ✅ pragma abicoder v1; inserted and compilation succeeded!")
                else:
                    print(f"   ❌ pragma abicoder v1; insertion failed to resolve compilation")
        
        if compile_result.success:
            print(f"   ✅ Compilation succeeded (solc {actual_solc})")
            if compile_result.warnings:
                print(f"   ⚠️  Warnings: {len(compile_result.warnings)}")
        else:
            pipeline_result.compile_error = "\n\n".join(compile_result.errors)
            print(f"   ❌ Compilation failed (solc {compile_result.solc_version})")
            print(f"   Errors: {len(compile_result.errors)}")
            for i, err in enumerate(compile_result.errors[:3], 1):
                print(f"\n   --- Error {i} ---")
                for line in err.split('\n')[:5]:
                    print(f"   {line}")
    
    return pipeline_result


def run_direct_pipeline(
    input_path: str,
    output_dir: str = "./output",
    solc_version: Optional[str] = None,
    source_version: Optional[str] = None,
    target_version: str = "0.8",
    keep_intermediate: bool = True,
    compile_check: bool = False,
    copy_original: bool = False
) -> PipelineResult:
    """Run the direct conversion pipeline (without generating intermediate Solidity files)"""
    input_sol = Path(input_path).resolve()
    base_output_dir = Path(output_dir).resolve()
    base_name = input_sol.stem
    
    out_dir = get_unique_output_dir(base_output_dir, base_name)
    
    target_major = '.'.join(target_version.split('.')[:2])
    
    detected_source_version = determine_effective_source_version(input_sol, source_version)
    
    if source_version:
        user_major = '.'.join(source_version.split('.')[:2])
        if detected_source_version != user_major:
            print(f"ℹ️  User specified: {user_major}, Detected pragma: {detected_source_version}")
        effective_source_version = detected_source_version
    elif solc_version:
        parts = solc_version.split('.')
        user_major = f"{parts[0]}.{parts[1]}" if len(parts) >= 2 else solc_version
        if detected_source_version != user_major:
            print(f"ℹ️  User specified solc: {user_major}, Detected pragma: {detected_source_version}")
        effective_source_version = detected_source_version
    else:
        effective_source_version = detected_source_version
    
    pipeline_result = PipelineResult(
        input_file=input_sol,
        output_file=None,
        output_dir=out_dir,
        source_version=effective_source_version,
        target_version=target_major,
        steps=[],
        overall_success=False
    )
    
    transitions = []
    for t in VERSION_TRANSITIONS:
        if t['from'] < effective_source_version:
            continue
        if t['to'] > target_major:
            break
        if t['from'] >= effective_source_version:
            transitions.append(t)
    
    if not transitions:
        print(f"⚠️  no required transitions from {effective_source_version} → {target_major}")
        return pipeline_result
    
    print("=" * 60)
    print("🚀 Solidity Direct Conversion Pipeline (AST Batch Conversion)")
    print("=" * 60)
    print(f"📄 Input: {input_sol}")
    print(f"📂 Output Directory: {out_dir}")
    print(f"📌 Effective Source Version: {effective_source_version}")
    print(f"🎯 Target Version: {target_major}")
    print(f"📊 Transition Steps: {' → '.join([effective_source_version] + [t['to'] for t in transitions])}")
    print("⚡ Mode: Direct Conversion (No Intermediate Solidity)")
    
    if not input_sol.exists():
        print(f"\n❌ Error: Input file not found: {input_sol}")
        return pipeline_result
    
    out_dir.mkdir(parents=True, exist_ok=True)
    
    if copy_original:
        original_copy = out_dir / f"{base_name}.original.sol"
        shutil.copy2(input_sol, original_copy)
        print(f"📋 Copied original file: {original_copy}")
    
    # List of intermediate files (for later cleanup)
    intermediate_files: list[Path] = []
    
    # ============================================================
    # Step 1: Initial Solidity → AST
    # ============================================================
    print("\n" + "=" * 60)
    print(f"📍 Step 1: Solidity {effective_source_version} → AST")
    print("=" * 60)

    initial_ast, initial_ast_error = step1_generate_ast(input_sol, out_dir, solc_version)
    if initial_ast is None:
        step_result = StepResult(
            step_name=f"{effective_source_version} → AST",
            from_version=effective_source_version,
            to_version=effective_source_version,
            status=StepStatus.FAILED,
            input_file=input_sol,
            error_message=initial_ast_error,
            is_initial_ast_step=True
        )
        pipeline_result.steps.append(step_result)
        pipeline_result.failure_reason = FailureReason.INITIAL_AST_FAILED
        cleanup_empty_dir(out_dir)
        return pipeline_result
    
    intermediate_files.append(initial_ast)
    current_ast = initial_ast
    all_upgraders_applied: List[str] = []
    
    actual_solc = read_actual_solc_from_ast(initial_ast)
    if actual_solc:
        actual_major = '.'.join(actual_solc.split('.')[:2])
        if actual_major != effective_source_version:
            print(f"\n📌 Fallback to solc {actual_solc} (={actual_major}) for compilation")
            print(f"   Recalculating transitions from {actual_major} → {target_major}")
            effective_source_version = actual_major
            pipeline_result.source_version = effective_source_version
            transitions = recalculate_transitions(actual_solc, target_major)
            if not transitions:
                print(f"⚠️  no required transitions from {effective_source_version} → {target_major}")
                pipeline_result.overall_success = True
                pipeline_result.output_file = input_sol
                return pipeline_result
            new_ast_name = out_dir / f"{base_name}.{effective_source_version}.ast.json"
            if initial_ast != new_ast_name:
                initial_ast.rename(new_ast_name)
                intermediate_files[-1] = new_ast_name
                current_ast = new_ast_name
            print(f"📊 New transition steps: {' → '.join([effective_source_version] + [t['to'] for t in transitions])}")
    
    # ============================================================
    # Step 2: AST → AST Conversion (Each Version Transition)
    # ============================================================
    for i, transition in enumerate(transitions):
        from_ver = transition['from']
        to_ver = transition['to']
        
        print("\n" + "=" * 60)
        print(f"📍 AST Conversion {i + 1}/{len(transitions)}: {from_ver} → {to_ver}")
        print("=" * 60)
        
        step_result = StepResult(
            step_name=f"{from_ver} → {to_ver}",
            from_version=from_ver,
            to_version=to_ver,
            status=StepStatus.FAILED,
            ast_file=current_ast
        )
        
        upgraded_ast, upgrade_error, upgrade_log = step2_upgrade_ast(
            current_ast,
            out_dir,
            source_version=from_ver,
            target_version=to_ver,
            output_ast_path=out_dir / f"{base_name}.{to_ver}.ast.json"
        )
        if upgraded_ast is None:
            step_result.error_message = upgrade_error
            pipeline_result.steps.append(step_result)
            pipeline_result.failure_reason = FailureReason.CONVERSION_FAILED
            cleanup_empty_dir(out_dir)
            return pipeline_result

        # Extract applied upgraders from the conversion log
        applied = extract_applied_upgraders_from_log(upgrade_log)
        step_result.upgraders_applied = applied
        all_upgraders_applied.extend(applied)
        
        step_result.upgraded_ast_file = upgraded_ast
        step_result.status = StepStatus.SUCCESS
        pipeline_result.steps.append(step_result)
        
        intermediate_files.append(upgraded_ast)
        current_ast = upgraded_ast
        
        print(f"✅ AST Conversion Complete: {from_ver} → {to_ver}")
    
    # ============================================================
    # Step 3: Final AST → Solidity
    # ============================================================
    print("\n" + "=" * 60)
    print(f"📍 Final Step: AST → Solidity {target_major}")
    print("=" * 60)
    
    to_solc = get_target_solc_version(target_major)
    output_name = f"{base_name}.upgraded.sol"
    
    restored_sol, restore_error, restore_log = step3_restore_source(current_ast, out_dir, to_solc, output_name)
    if restored_sol is None:
        final_step = StepResult(
            step_name=f"AST → Solidity {target_major}",
            from_version=target_major,
            to_version=target_major,
            status=StepStatus.FAILED,
            ast_file=current_ast,
            error_message=restore_error
        )
        pipeline_result.steps.append(final_step)
        pipeline_result.failure_reason = FailureReason.RESTORE_FAILED
        cleanup_empty_dir(out_dir)
        return pipeline_result
    
    applied_from_restore = extract_applied_upgraders_from_log(restore_log)
    all_upgraders_applied.extend(applied_from_restore)
    
    pipeline_result.output_file = restored_sol
    pipeline_result.overall_success = True
    
    final_ast_path = out_dir / f"{base_name}.{target_major}.ast.json"
    final_solc_ver = get_solc_version_for_major(target_major)
    regen_success, regen_error, _ = step4_regenerate_final_ast(
        restored_sol,
        final_ast_path,
        final_solc_ver,
        target_major,
    )
    if regen_success:
        print(f"   ✅ solc AST Regeneration Complete: {final_ast_path.name}")
    else:
        print(f"   ⚠️  solc AST Regeneration Failed: {regen_error}")
    
    # Delete intermediate files (optional)
    if not keep_intermediate:
        print("\n🧹 Deleting intermediate files...")
        for f in intermediate_files:
            f.unlink(missing_ok=True)
            print(f"   Deleted: {f.name}")
    
    print("\n" + "=" * 60)
    print("✨ Direct Conversion Pipeline Complete!")
    print("=" * 60)
    print(f"📄 Input:  {input_sol}")
    print(f"📄 Output:  {restored_sol}")
    
    if keep_intermediate:
        print("\n📁 Intermediate AST files:")
        for f in intermediate_files:
            if f.exists():
                print(f"   {f}")
    
    # Display applied upgraders
    unique_upgraders = sorted(set(all_upgraders_applied))
    if unique_upgraders:
        print(f"\n🔧 Applied Upgraders ({len(unique_upgraders)}):")
        for u in unique_upgraders:
            print(f"   - {u}")
    
    if compile_check and restored_sol:
        target_solc = get_target_solc_version(target_major)
        compile_result, used_solc = compile_with_fallback(restored_sol, input_sol, target_solc)
        pipeline_result.compile_success = compile_result.success
        
        if not compile_result.success:
            is_stack_too_deep = any("Stack too deep" in e or "stack too deep" in e for e in compile_result.errors)
            if is_stack_too_deep:
                print(f"\n🔄 Stack too deep detected → Inserting pragma abicoder v1; and retrying...")
                retry_result = _retry_with_abicoder_v1(restored_sol, target_solc, input_sol)
                if retry_result is not None and retry_result.success:
                    compile_result = retry_result
                    pipeline_result.compile_success = True
                    pipeline_result.compile_error = None
                    print(f"   ✅ Compilation succeeded with pragma abicoder v1; inserted!")
                else:
                    print(f"   ❌ Compilation failed even after inserting pragma abicoder v1;")
        
        if compile_result.success:
            print(f"\n🔍 Compilation Check: {restored_sol.name}")
            print(f"   ✅ Compilation succeeded (solc {compile_result.solc_version})")
        else:
            pipeline_result.compile_error = "\n\n".join(compile_result.errors)
            print(f"\n🔍 Compilation Check: {restored_sol.name}")
            print(f"   ❌ Compilation failed (solc {compile_result.solc_version})")
            print(f"   Number of errors: {len(compile_result.errors)}")
            for i, err in enumerate(compile_result.errors, 1):
                print(f"\n   --- Error {i} ---")
                for line in err.split('\n'):
                    print(f"   {line}")
            print("\n⚠️  Conversion completed, but there are compilation errors")
    
    return pipeline_result


def run_pipeline(
    input_path: str,
    output_dir: str = "./output",
    solc_version: Optional[str] = None,
    source_version: Optional[str] = None,
    target_version: str = "0.8.0",
    upgraders: Optional[List[str]] = None,
    step_by_step: bool = True,
    keep_intermediate: bool = True,
    compile_check: bool = False,
    copy_original: bool = False,
    passthrough: bool = False
) -> PipelineResult:
    """ Execute the full pipeline"""
    if passthrough:
        return run_passthrough_pipeline(
            input_path=input_path,
            output_dir=output_dir,
            target_version=target_version,
            compile_check=compile_check
        )

    if step_by_step:
        return run_step_by_step_pipeline(
            input_path=input_path,
            output_dir=output_dir,
            solc_version=solc_version,
            source_version=source_version,
            target_version=target_version,
            keep_intermediate=keep_intermediate,
            compile_check=compile_check,
            copy_original=copy_original
        )
    
    if not upgraders:
        return run_direct_pipeline(
            input_path=input_path,
            output_dir=output_dir,
            solc_version=solc_version,
            source_version=source_version,
            target_version=target_version,
            keep_intermediate=keep_intermediate,
            compile_check=compile_check,
            copy_original=copy_original
        )
    
    input_sol = Path(input_path).resolve()
    base_output_dir = Path(output_dir).resolve()
    base_name = input_sol.stem
    
    out_dir = get_unique_output_dir(base_output_dir, base_name)
    
    target_major = '.'.join(target_version.split('.')[:2])
    
    detected_source_version = determine_effective_source_version(input_sol, source_version)
    
    if source_version:
        user_major = '.'.join(source_version.split('.')[:2])
        if detected_source_version != user_major:
            print(f"ℹ️  User specified solc: {user_major}, Detected pragma: {detected_source_version}")
            effective_source_version = detected_source_version
        else:
            effective_source_version = user_major
    elif solc_version:
        parts = solc_version.split('.')
        user_major = f"{parts[0]}.{parts[1]}" if len(parts) >= 2 else solc_version
        if detected_source_version != user_major:
            print(f"ℹ️  User specified solc: {user_major}, Detected pragma: {detected_source_version}")
            effective_source_version = detected_source_version
        else:
            effective_source_version = user_major
    else:
        effective_source_version = detected_source_version
    
    # Initialize the pipeline result.
    pipeline_result = PipelineResult(
        input_file=input_sol,
        output_file=None,
        output_dir=out_dir,
        source_version=effective_source_version,
        target_version=target_major,
        steps=[],
        overall_success=False
    )
    
    print("=" * 60)
    print("🚀 Solidity Version Upgrade Pipeline")
    print("=" * 60)
    print(f"📄 Input: {input_sol}")
    print(f"📂 Output Directory: {out_dir}")
    print(f"📌 Effective Source Version: {effective_source_version}")
    print(f"🎯 Target Version: {target_version}")
    if upgraders:
        print(f"🔧 Upgraders: {', '.join(upgraders)}")
    
    if not input_sol.exists():
        print(f"\n❌ Error: Input file not found: {input_sol}")
        return pipeline_result
    
    out_dir.mkdir(parents=True, exist_ok=True)
    
    if copy_original:
        original_copy = out_dir / f"{base_name}.original.sol"
        shutil.copy2(input_sol, original_copy)
        print(f"📋 Copied original file: {original_copy}")
    
    step_result = StepResult(
        step_name=f"{effective_source_version} → {target_major}",
        from_version=effective_source_version,
        to_version=target_major,
        status=StepStatus.FAILED,
        input_file=input_sol
    )
    
    ast_path, ast_error = step1_generate_ast(input_sol, out_dir, solc_version)
    
    if ast_path is None:
        step_result.error_message = ast_error
        pipeline_result.steps.append(step_result)
        cleanup_empty_dir(out_dir)
        return pipeline_result
    
    step_result.ast_file = ast_path
    
    upgraded_ast_path, upgrade_error, upgrade_log = step2_upgrade_ast(
        ast_path, 
        out_dir,
        source_version=effective_source_version,
        target_version=target_major,
        upgraders=upgraders,
        step_by_step=False
    )
    if upgraded_ast_path is None:
        step_result.error_message = upgrade_error
        pipeline_result.steps.append(step_result)
        cleanup_empty_dir(out_dir)
        return pipeline_result
    
    step_result.upgraded_ast_file = upgraded_ast_path
    
    restore_version = get_target_solc_version(target_major)
    output_sol, restore_error, restore_log = step3_restore_source(upgraded_ast_path, out_dir, restore_version)
    if output_sol is None:
        step_result.error_message = restore_error
        pipeline_result.steps.append(step_result)
        cleanup_empty_dir(out_dir)
        return pipeline_result
    
    applied_from_upgrade_log = extract_applied_upgraders_from_log(upgrade_log)
    applied_from_restore_log = extract_applied_upgraders_from_log(restore_log)
    step_result.upgraders_applied = []
    for u in applied_from_upgrade_log + applied_from_restore_log:
        if u not in step_result.upgraders_applied:
            step_result.upgraders_applied.append(u)
    
    step_result.output_file = output_sol
    step_result.status = StepStatus.SUCCESS
    pipeline_result.steps.append(step_result)
    pipeline_result.output_file = output_sol
    pipeline_result.overall_success = True
    
    if not keep_intermediate:
        print("\n🧹 Deleting intermediate files...")
        ast_path.unlink(missing_ok=True)
        upgraded_ast_path.unlink(missing_ok=True)
    
    print("\n" + "=" * 60)
    print("✨ Pipeline Complete!")
    print("=" * 60)
    print(f"📄 Input:  {input_sol}")
    print(f"📄 Output:  {output_sol}")
    if keep_intermediate:
        print(f"📄 AST (0.4.x): {ast_path}")
        print(f"📄 AST (0.8.0): {upgraded_ast_path}")
    
    if compile_check and output_sol:
        compile_result, used_solc = compile_with_fallback(output_sol, input_sol, restore_version)
        pipeline_result.compile_success = compile_result.success
        
        if not compile_result.success:
            is_stack_too_deep = any("Stack too deep" in e or "stack too deep" in e for e in compile_result.errors)
            if is_stack_too_deep:
                print(f"\n🔄 Stack too deep detected → Inserting pragma abicoder v1; and retrying...")
                retry_result = _retry_with_abicoder_v1(output_sol, restore_version, input_sol)
                if retry_result is not None and retry_result.success:
                    compile_result = retry_result
                    pipeline_result.compile_success = True
                    pipeline_result.compile_error = None
                    print(f"   ✅ pragma abicoder v1; inserted and compilation succeeded!")
                else:
                    print(f"   ❌ pragma abicoder v1; insertion failed to resolve compilation")
        
        if compile_result.success:
            print(f"\n🔍 Compilation check: {output_sol.name}")
            print(f"   ✅ Compilation succeeded (solc {compile_result.solc_version})")
        else:
            pipeline_result.compile_error = "\n\n".join(compile_result.errors)
            print(f"\n🔍 Compilation check: {output_sol.name}")
            print(f"   ❌ Compilation failed (solc {compile_result.solc_version})")
            print(f"   Number of errors: {len(compile_result.errors)}")
            for i, err in enumerate(compile_result.errors, 1):
                print(f"\n   --- Error {i} ---")
                for line in err.split('\n'):
                    print(f"   {line}")
            print("\n⚠️  Conversion completed, but there are compilation errors")
    
    return pipeline_result


# =============================================================================
# Batch processing parallelization helper
# =============================================================================

@dataclass
class _FileProcessResult:
    """Result of processing a single file (for parallel execution)"""
    input_file: Path
    pipeline_result: PipelineResult
    category: str  # "success", "fail", "excluded"
    compile_status: Optional[str] = None  # "success", "fail", None


def _process_single_file(
    sol_file: Path,
    temp_dir: Path,
    dir_compile_success: Path,
    dir_compile_fail: Path,
    dir_converted_fail: Path,
    dir_excluded: Path,
    solc_version: Optional[str],
    source_version: Optional[str],
    target_version: str,
    target_major: str,
    upgraders: Optional[List[str]],
    step_by_step: bool,
    keep_intermediate: bool,
    compile_check: bool,
    passthrough: bool,
    file_index: int,
    total_files: int,
    print_lock: threading.Lock,
) -> _FileProcessResult:
    """
    Process a single .sol file (for parallel execution)
    """
    with print_lock:
        print(f"\n{'#' * 60}")
        print(f"# File {file_index}/{total_files}: {sol_file.name}")
        print(f"{'#' * 60}")

    try:
        # Exclude files with version 0.8.0 or higher
        if should_exclude_file(sol_file, min_version="0.8.0"):
            pragma_info = detect_pragma_range(sol_file)
            excluded_source_version = determine_effective_source_version(sol_file, source_version)
            with print_lock:
                print(f"⚠️  Excluded: pragma {pragma_info['raw_pragma']} is 0.8.0 or higher")

            # Copy to excluded folder
            target_file = dir_excluded / sol_file.name
            counter = 1
            while target_file.exists():
                target_file = dir_excluded / f"{sol_file.stem}_{counter}{sol_file.suffix}"
                counter += 1
            shutil.copy2(sol_file, target_file)

            excluded_result = PipelineResult(
                input_file=sol_file,
                output_file=None,
                output_dir=dir_excluded,
                source_version=excluded_source_version,
                target_version=target_version,
                steps=[],
                overall_success=False,
                failure_reason=FailureReason.INITIAL_AST_FAILED
            )
            return _FileProcessResult(
                input_file=sol_file,
                pipeline_result=excluded_result,
                category="excluded",
            )

        file_output_dir = str(temp_dir / sol_file.stem)

        pipeline_result = run_pipeline(
            input_path=str(sol_file),
            output_dir=file_output_dir,
            solc_version=solc_version,
            source_version=source_version,
            target_version=target_version,
            upgraders=upgraders,
            step_by_step=step_by_step,
            keep_intermediate=keep_intermediate,
            compile_check=compile_check,
            copy_original=True,
            passthrough=passthrough
        )

        category = "success"
        compile_status: Optional[str] = None
        target_category_dir: Path

        if pipeline_result.overall_success:
            if compile_check:
                if pipeline_result.compile_success:
                    target_category_dir = dir_compile_success
                    compile_status = "success"
                else:
                    target_category_dir = dir_compile_fail
                    compile_status = "fail"
            else:
                target_category_dir = dir_compile_success
        else:
            if pipeline_result.failure_reason == FailureReason.INITIAL_AST_FAILED:
                target_category_dir = dir_excluded
                category = "excluded"
            else:
                failed_step_folder = None
                for step in pipeline_result.steps:
                    if step.status == StepStatus.FAILED:
                        failed_step_folder = f"v{step.from_version}-v{step.to_version}"
                        break

                if failed_step_folder:
                    target_category_dir = dir_converted_fail / failed_step_folder
                    target_category_dir.mkdir(parents=True, exist_ok=True)
                else:
                    target_category_dir = dir_converted_fail

                category = "fail"

        # Move files from temporary directory to categorized directory
        temp_file_dir = pipeline_result.output_dir
        if temp_file_dir.exists():
            final_dir = target_category_dir / temp_file_dir.name
            if final_dir.exists():
                counter = 1
                while (target_category_dir / f"{temp_file_dir.name}_{counter}").exists():
                    counter += 1
                final_dir = target_category_dir / f"{temp_file_dir.name}_{counter}"

            shutil.move(str(temp_file_dir), str(final_dir))
            pipeline_result.output_dir = final_dir

            if pipeline_result.output_file:
                pipeline_result.output_file = final_dir / pipeline_result.output_file.name



        return _FileProcessResult(
            input_file=sol_file,
            pipeline_result=pipeline_result,
            category=category,
            compile_status=compile_status,
        )

    except Exception as e:
        with print_lock:
            print(f"\n❌  Unexpected error: {e}")

        unknown_dir = dir_converted_fail / "unknown"
        unknown_dir.mkdir(parents=True, exist_ok=True)
        error_dir = unknown_dir / sol_file.stem
        error_dir.mkdir(parents=True, exist_ok=True)

        original_copy = error_dir / f"{sol_file.stem}.original.sol"
        shutil.copy2(sol_file, original_copy)

        error_result = PipelineResult(
            input_file=sol_file,
            output_file=None,
            output_dir=error_dir,
            source_version=source_version or "0.4",
            target_version=target_major,
            steps=[],
            overall_success=False
        )

        return _FileProcessResult(
            input_file=sol_file,
            pipeline_result=error_result,
            category="fail",
        )


def run_pipeline_batch(
    input_dir: str,
    output_dir: str = "./output",
    solc_version: Optional[str] = None,
    source_version: Optional[str] = None,
    target_version: str = "0.8.0",
    upgraders: Optional[List[str]] = None,
    step_by_step: bool = False,
    keep_intermediate: bool = True,
    recursive: bool = False,
    compile_check: bool = False,
    passthrough: bool = False,
    analysis_mode: str = "no-ai",
    max_workers: Optional[int] = None
) -> Dict[str, PipelineResult]:
    """
    Execute the pipeline for all .sol files in the input directory (with optional parallelization)
    """

    input_path = Path(input_dir).resolve()
    
    if not input_path.exists():
        print(f"\n❌ Error: Input folder not found: {input_path}")
        return {}
    
    if not input_path.is_dir():
        print(f"\n❌ Error: Specified path is not a folder: {input_path}")
        return {}
    
    # .sol files retrieval
    if recursive:
        sol_files = list(input_path.rglob("*.sol"))
    else:
        sol_files = list(input_path.glob("*.sol"))
    
    if not sol_files:
        print(f"\n⚠️  No .sol files found in folder: {input_path}")
        return {}
    
    sol_files.sort(key=lambda p: p.name)
    
    # Create an output folder with the same name as the input folder (with numbering)
    base_output_dir = Path(output_dir).resolve()
    batch_output_dir = get_unique_output_dir(base_output_dir, input_path.name)
    batch_output_dir.mkdir(parents=True, exist_ok=True)
    
    print("\n" + "=" * 60)
    print("🚀 Solidity Batch Conversion Pipeline")
    print("=" * 60)
    print(f"📂 Input Folder: {input_path}")
    print(f"📂 Output Folder: {batch_output_dir}")
    print(f"📄 Number of Files: {len(sol_files)}")
    if recursive:
        print("🔄 Recursive Mode: Enabled")
    print("\nTarget Files:")
    for f in sol_files:
        rel_path = f.relative_to(input_path) if recursive else f.name
        print(f"   - {rel_path}")
    print("\n" + "=" * 60)
    
    results: Dict[str, PipelineResult] = {}
    success_count = 0
    fail_count = 0
    excluded_count = 0  
    compile_success_count = 0
    compile_fail_count = 0

    # Create classification folders under batch_output_dir
    dir_compile_success = batch_output_dir / "compile_success"
    dir_compile_fail = batch_output_dir / "compile_failed"
    dir_converted_fail = batch_output_dir / "converted_failed"
    dir_excluded = batch_output_dir / "excluded"  

    for d in [dir_compile_success, dir_compile_fail, dir_converted_fail, dir_excluded]:
        d.mkdir(parents=True, exist_ok=True)
    
    temp_dir = batch_output_dir / "_temp"
    temp_dir.mkdir(parents=True, exist_ok=True)

    target_major = '.'.join(target_version.split('.')[:2])
    target_solc_version = get_target_solc_version(target_major)

    print_lock = threading.Lock()

    # multithreading/multiprocessing
    effective_workers: Optional[int] = None
    if max_workers is not None:
        if max_workers == 0:
            effective_workers = os.cpu_count() or 4
        elif max_workers > 0:
            effective_workers = max_workers
        # If max_workers < 0, fall back to sequential processing (same as None).

    if effective_workers and effective_workers > 1:
        # --- Parallel processing mode ---
        print(f"\n🔀 Parallel processing mode: {effective_workers} workers")

        # Execute file processing in a thread pool
        futures = []
        with ThreadPoolExecutor(max_workers=effective_workers) as executor:
            for i, sol_file in enumerate(sol_files, 1):
                future = executor.submit(
                    _process_single_file,
                    sol_file=sol_file,
                    temp_dir=temp_dir,
                    dir_compile_success=dir_compile_success,
                    dir_compile_fail=dir_compile_fail,
                    dir_converted_fail=dir_converted_fail,
                    dir_excluded=dir_excluded,
                    solc_version=solc_version,
                    source_version=source_version,
                    target_version=target_version,
                    target_major=target_major,
                    upgraders=upgraders,
                    step_by_step=step_by_step,
                    keep_intermediate=keep_intermediate,
                    compile_check=compile_check,
                    passthrough=passthrough,
                    file_index=i,
                    total_files=len(sol_files),
                    print_lock=print_lock,
                )
                futures.append(future)

            # Collect results as they complete
            for future in as_completed(futures):
                proc_result = future.result()
                results[str(proc_result.input_file)] = proc_result.pipeline_result

                # Update counters
                if proc_result.category == "success":
                    success_count += 1
                    if proc_result.compile_status == "success":
                        compile_success_count += 1
                    elif proc_result.compile_status == "fail":
                        compile_fail_count += 1
                elif proc_result.category == "fail":
                    fail_count += 1
                elif proc_result.category == "excluded":
                    excluded_count += 1
    else:
        # --- Sequential processing mode ---
        for i, sol_file in enumerate(sol_files, 1):
            proc_result = _process_single_file(
                sol_file=sol_file,
                temp_dir=temp_dir,
                dir_compile_success=dir_compile_success,
                dir_compile_fail=dir_compile_fail,
                dir_converted_fail=dir_converted_fail,
                dir_excluded=dir_excluded,
                solc_version=solc_version,
                source_version=source_version,
                target_version=target_version,
                target_major=target_major,
                upgraders=upgraders,
                step_by_step=step_by_step,
                keep_intermediate=keep_intermediate,
                compile_check=compile_check,
                passthrough=passthrough,
                file_index=i,
                total_files=len(sol_files),
                print_lock=print_lock,
            )
            results[str(proc_result.input_file)] = proc_result.pipeline_result

            if proc_result.category == "success":
                success_count += 1
                if proc_result.compile_status == "success":
                    compile_success_count += 1
                elif proc_result.compile_status == "fail":
                    compile_fail_count += 1
            elif proc_result.category == "fail":
                fail_count += 1
            elif proc_result.category == "excluded":
                excluded_count += 1

    if temp_dir.exists():
        try:
            shutil.rmtree(temp_dir)
        except Exception:
            pass
    
    if install_solc_if_needed(target_solc_version):
        subprocess.run(
            ['solc-select', 'use', target_solc_version],
            capture_output=True,
            text=True
        )
        print(f"\n🔧 Switched solc to {target_solc_version}")
    
    # Display summary
    print("\n" + "=" * 60)
    print("📊 Batch Conversion Summary")
    print("=" * 60)
    print(f"✅ Conversion Success: {success_count}/{len(sol_files)}")
    print(f"❌ Conversion Failure: {fail_count}/{len(sol_files)}")
    print(f"⚠️  Excluded: {excluded_count}/{len(sol_files)}")

    if compile_check:
        print(f"\n🔍 Compilation Results (solc {target_solc_version}):")
        print(f"   ✅ Success: {compile_success_count}")
        print(f"   ❌ Failure: {compile_fail_count}")

    print(f"\n📁 Output Directory: {batch_output_dir}")
    print(f"   📂 compile_success/: {compile_success_count} files")
    print(f"   📂 compile_failed/: {compile_fail_count} files")
    print(f"   📂 converted_failed/: {fail_count} files")
    print(f"   📂 excluded/: {excluded_count} files")
    
    if success_count > 0:
        print("\nSuccessful Files:")
        for input_file, result in results.items():
            if result.overall_success and result.output_file:
                compile_status = ""
                if compile_check and result.compile_success is not None:
                    compile_status = " ✅" if result.compile_success else " ❌(compile)"
                print(f"   ✅ {Path(input_file).name} → {result.output_file.name}{compile_status}")
    
    if fail_count > 0:
        print("\nFailed Files:")
        for input_file, result in results.items():
            if not result.overall_success and result.failure_reason != FailureReason.INITIAL_AST_FAILED:
                print(f"   ❌ {Path(input_file).name}")
    
    if excluded_count > 0:
        print("\nExcluded Files (original file compilation failed):")
        for input_file, result in results.items():
            if result.failure_reason == FailureReason.INITIAL_AST_FAILED:
                print(f"   ⚠️  {Path(input_file).name}")
    
    print("\n" + "=" * 60)
    
    return results


def main():
    """CLI Entry Point"""
    parser = argparse.ArgumentParser(
        description='Solidity Version Upgrade Pipeline',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=""""""
    )
    
    parser.add_argument(
        'input',
        nargs='?',
        help='input Solidity or folder path'
    )
    parser.add_argument(
        '-o', '--output-dir',
        default='./output',
        help='output directory (default: ./output)'
    )
    parser.add_argument(
        '-r', '--recursive',
        action='store_true',
        help='Recursively process subfolders when a folder is specified'
    )
    parser.add_argument(
        '--solc-version',
        help='solc version to use for compiling the input file (e.g., 0.4.26)'
    )
    parser.add_argument(
        '--from', '--source-version',
        dest='source_version',
        help='source major version (e.g., 0.4). Auto-detect if omitted'
    )
    parser.add_argument(
        '--to', '--target-version',
        dest='target_version',
        default='0.8.0',
        help='target Solidity version (default: 0.8.0)'
    )
    parser.add_argument(
        '--upgraders',
        help='upgraders to use (comma-separated, e.g., constructor,constantToView)'
    )
    parser.add_argument(
        '--step-by-step', '-s',
        action='store_true',
        dest='step_by_step',
        default=True,
        help='step-by-step conversion mode: restore to Solidity at each version before proceeding [default: enabled]'
    )
    parser.add_argument(
        '--no-step-by-step',
        action='store_false',
        dest='step_by_step',
        help='direct conversion mode: apply AST transformations consecutively and restore to Solidity only at the end(currently not used)'
    )
    parser.add_argument(
        '--clean',
        action='store_true',
        help='Remove intermediate files (AST JSON)'
    )
    parser.add_argument(
        '-c', '--compile',
        action='store_true',
        default=True,
        help='Compile and check the converted file [default: enabled]'
    )
    parser.add_argument(
        '--no-compile',
        action='store_true',
        help='Disable compile check'
    )
    parser.add_argument(
        '--list-transitions',
        action='store_true',
        help='Display available version transitions'
    )
    parser.add_argument(
        '--passthrough', '-p',
        action='store_true',
        help='Copy the original file to the output directory without applying conversion logic (only pragma version changes are applied)'
    )
    parser.add_argument(
        '--analysis',
        choices=['none', 'no-ai', 'ai'],
        default='no-ai',
        help='Error analysis mode: none=no analysis, no-ai=regex only (default), ai=Ollama LLM analysis'
    )
    parser.add_argument(
        '--workers', '-w',
        type=int,
        default=None,
        help='Number of parallel workers: None=sequential, 0=auto-detect CPU count, positive=specified number'
    )
    
    args = parser.parse_args()
    
    if args.list_transitions:
        print("\n📋 Available version transitions:")
        print("=" * 60)
        for t in VERSION_TRANSITIONS:
            print(f"\n{t['from']} → {t['to']}")
            print(f"   Upgraders: {t['description']}")
        print("\n" + "=" * 60)
        sys.exit(0)
    
    if not args.input:
        parser.error("Input file or folder is required")
    
    upgraders = args.upgraders.split(',') if args.upgraders else None
    
    input_path = Path(args.input)
    
    do_compile = args.compile and not args.no_compile
    
    if input_path.is_dir():
        results = run_pipeline_batch(
            input_dir=args.input,
            output_dir=args.output_dir,
            solc_version=args.solc_version,
            source_version=args.source_version,
            target_version=args.target_version,
            upgraders=upgraders,
            step_by_step=args.step_by_step,
            keep_intermediate=not args.clean,
            recursive=args.recursive,
            compile_check=do_compile,
            passthrough=args.passthrough,
            analysis_mode=args.analysis,
            max_workers=args.workers
        )
        success = any(r.overall_success for r in results.values())
        sys.exit(0 if success else 1)
    
    result = run_pipeline(
        input_path=args.input,
        output_dir=args.output_dir,
        solc_version=args.solc_version,
        source_version=args.source_version,
        target_version=args.target_version,
        upgraders=upgraders,
        step_by_step=args.step_by_step,
        keep_intermediate=not args.clean,
        compile_check=do_compile,
        passthrough=args.passthrough
    )


if __name__ == '__main__':
    main()