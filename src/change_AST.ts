import {
    ASTPostprocessor,
    ASTReader,
    ASTWriter,
    DefaultASTWriterMapping,
    PrettyFormatter,
    SourceUnit
} from 'solc-typed-ast';
import * as fs from 'fs';
import * as path from 'path';

import {
    BaseASTUpgrader,
    PostprocessorList,
    ConstructorUpgrader,
    SolidityVersionUpgrader,
    ConstantToViewUpgrader,
    ExplicitVisibilityUpgrader,
    DataLocationUpgrader,
    EmitEventUpgrader,
    UpgraderRegistry,
    // Version configuration
    SolidityMajorVersion,
    VERSION_TRANSITIONS,
    VERSION_ORDER,
    getTransitionPath,
    getUpgradersForTransition,
    normalizeVersion
} from './logic';

export {
    BaseASTUpgrader,
    PostprocessorList,
    ConstructorUpgrader,
    SolidityVersionUpgrader,
    ConstantToViewUpgrader,
    ExplicitVisibilityUpgrader,
    DataLocationUpgrader,
    EmitEventUpgrader,
    UpgraderRegistry,
    SolidityMajorVersion,
    VERSION_TRANSITIONS,
    VERSION_ORDER,
    getTransitionPath,
    getUpgradersForTransition,
    normalizeVersion
};

// =============================================================================
// Helper function
// =============================================================================
function replaceNowIdentifiersInASTJson(jsonStr: string): any {   
    let replacedCount = 0;
    const idCounter = { current: 10000 };

    try {
        const ast = JSON.parse(jsonStr);
        const processed = replaceNowIdentifiersInAST(ast, idCounter);
        const result = JSON.stringify(processed);
        return JSON.parse(result);
    } catch (e) {
        console.error(`[NOW_REPLACEMENT] JSON error: ${e}`);
        return JSON.parse(jsonStr);
    }
}

function replaceNowIdentifiersInAST(ast: any, idCounter: { current: number } = { current: 10000 }, depth: number = 0): any {
    if (!ast || typeof ast !== 'object') {
        return ast;
    }

    if (Array.isArray(ast)) {
        return ast.map(item => replaceNowIdentifiersInAST(item, idCounter, depth + 1));
    }

    const result = { ...ast };
    let replaced = false;

    if (ast.nodeType === 'Identifier' && ast.name === 'now' && ast.typeDescriptions?.typeIdentifier === 't_uint256') {
        const blockId = idCounter.current++;
        const memberAccessId = idCounter.current++;

        const blockIdentifier = {
            nodeType: 'Identifier',
            id: blockId,
            name: 'block',
            typeDescriptions: {
                typeIdentifier: 't_magic_block',
                typeString: 'block'
            },
            src: ast.src || ''
        };

        const memberAccess = {
            nodeType: 'MemberAccess',
            id: memberAccessId,
            expression: blockIdentifier,
            memberName: 'timestamp',
            typeDescriptions: {
                typeIdentifier: 't_uint256',
                typeString: 'uint256'
            },
            src: ast.src || ''
        };

        return memberAccess;
    }

    for (const key in result) {
        if (key !== 'parent' && key !== 'context') {
            const value = result[key];
            const processed = replaceNowIdentifiersInAST(value, idCounter, depth + 1);
            if (processed !== value) {
                result[key] = processed;
                replaced = true;
            }
        }
    }

    return result;
}

// =============================================================================
// Definition and interface
// =============================================================================

export interface ConvertOptions {
    sourceVersion?: string;
    targetVersion?: string;
    postprocessors?: PostprocessorList;
    indentSize?: number;
}

export interface ConvertResult {
    name: string;
    code: string;
}

// =============================================================================
// Helper function
// =============================================================================

export function buildAstPostprocessor(postprocessors?: PostprocessorList): ASTPostprocessor {
    const processors = postprocessors && postprocessors.length > 0
        ? postprocessors
        : UpgraderRegistry.getDefaults();
    
    return new ASTPostprocessor(processors);
}

// =============================================================================
// Input format utility
// =============================================================================

export function isFullCompilerOutput(obj: any): boolean {
    return obj && (obj.sources || obj.contracts || obj.output || obj['sources']);
}


export function wrapAst(ast: any, filename = 'input.sol') {
    return {
        sources: {
            [filename]: {
                ast: ast
            }
        }
    };
}

function extractFilenameFromAst(ast: any): string | undefined {
    if (!ast || typeof ast !== 'object') {
        return undefined;
    }
    
    if (ast.absolutePath) {
        return path.basename(ast.absolutePath);
    }
    
    if (ast.name && typeof ast.name === 'string' && ast.name.endsWith('.sol')) {
        return path.basename(ast.name);
    }
    
    if (ast.sources) {
        const sourceNames = Object.keys(ast.sources);
        if (sourceNames.length > 0 && sourceNames[0].endsWith('.sol')) {
            return path.basename(sourceNames[0]);
        }
    }
    
    return undefined;
}

// =============================================================================
// AST JSON Preprocessing: Fill in missing stateMutability
// =============================================================================
function fixMissingStateMutability(ast: any): any {
    if (!ast || typeof ast !== 'object') {
        return ast;
    }

    if (Array.isArray(ast)) {
        return ast.map(item => fixMissingStateMutability(item));
    }

    const result = { ...ast };

    if ((result.nodeType === 'FunctionDefinition' || result.nodeType === 'FunctionTypeName') 
        && result.stateMutability === undefined) {
        if (result.payable === true) {
            result.stateMutability = 'payable';
            console.log(`[FIX] fixMissingStateMutability: added stateMutability="payable" to ${result.nodeType} "${result.name || ''}" (id=${result.id})`);
        } else if (result.constant === true || result.isDeclaredConst === true) {
            result.stateMutability = 'view';
            console.log(`[FIX] fixMissingStateMutability: added stateMutability="view" to ${result.nodeType} "${result.name || ''}" (id=${result.id})`);
        } else {
            result.stateMutability = 'nonpayable';
        }
    }

    for (const key of Object.keys(result)) {
        if (key === 'parent' || key === 'context') continue;
        const value = result[key];
        if (value && typeof value === 'object') {
            result[key] = fixMissingStateMutability(value);
        }
    }

    return result;
}

export function normalizeInput(raw: any, filename = 'input.sol'): any {
    if (isFullCompilerOutput(raw)) {
        return fixMissingStateMutability(raw);
    } else if (raw && raw.ast) {
        const detectedFilename = extractFilenameFromAst(raw.ast) 
            || (raw._metadata?.source_file ? path.basename(raw._metadata.source_file) : undefined)
            || filename;
        const fixedAst = fixMissingStateMutability(raw.ast);
        return wrapAst(fixedAst, detectedFilename);
    } else if (raw.sources && Object.keys(raw.sources).length > 0) {
        return raw;
    } else {
        const detectedFilename = extractFilenameFromAst(raw) || filename;
        const fixedRaw = fixMissingStateMutability(raw);
        return wrapAst(fixedRaw, detectedFilename);
    }
}

// =============================================================================
// main function
// =============================================================================
export function convertCompilerOutputToSource(
    compilerOutput: any,
    options: ConvertOptions = {}
): ConvertResult[] {
    const {
        targetVersion = '0.8.0',
        postprocessors,
        indentSize = 4
    } = options;

    const postprocessor = buildAstPostprocessor(postprocessors);
    
    const reader = new ASTReader(undefined, postprocessor);
    const sourceUnits = reader.read(compilerOutput);

    const formatter = new PrettyFormatter(indentSize, 0);
    const writer = new ASTWriter(DefaultASTWriterMapping, formatter, targetVersion);

    const results: ConvertResult[] = [];
    for (const unit of sourceUnits) {
        const name = (unit as any).name || (unit as any).sourceEntryKey || 'converted';
        const code = writer.write(unit);
        results.push({ name, code });
    }

    return results;
}

export function convertRawAstObject(
    raw: any,
    filename = 'input.sol',
    options: ConvertOptions | string = {}
): ConvertResult[] {
    const compilerOutput = normalizeInput(raw, filename);
    
    const opts: ConvertOptions = typeof options === 'string'
        ? { targetVersion: options }
        : options;

    return convertCompilerOutputToSource(compilerOutput, opts);
}

/**
 * get converted AST nodes (without source code conversion)
 * @param raw - raw AST or compiler output
 * @param filename - source file name
 * @param postprocessors - list of postprocessors to apply
 * @returns array of SourceUnit
 */
export function getConvertedASTNodes(
    raw: any,
    filename = 'input.sol',
    postprocessors?: PostprocessorList
): SourceUnit[] {
    const compilerOutput = normalizeInput(raw, filename);
    const postprocessor = buildAstPostprocessor(postprocessors);
    
    const reader = new ASTReader(undefined, postprocessor);
    return reader.read(compilerOutput);
}

/**
 * get converted AST as JSON
 * @param raw - raw AST or compiler output
 * @param filename - source file name
 * @param postprocessors - list of postprocessors to apply
 * @returns JSON serialized AST (circular references removed)
 */
export function convertRawAstToJson(
    raw: any,
    filename = 'input.sol',
    postprocessors?: PostprocessorList
): any {
    const sourceUnits = getConvertedASTNodes(raw, filename, postprocessors);
    
    const safeReplacer = (key: string, value: any) => {
        if (key === 'parent' || key === 'context' || key === 'raw' || key === '_parent') {
            return undefined;
        }
        return value;
    };
    
    if (Array.isArray(sourceUnits) && sourceUnits.length === 1) {
        return JSON.parse(JSON.stringify(sourceUnits[0], safeReplacer));
    } else if (Array.isArray(sourceUnits)) {
        return JSON.parse(JSON.stringify(sourceUnits, safeReplacer));
    } else {
        return JSON.parse(JSON.stringify(sourceUnits, safeReplacer));
    }
}

// =============================================================================
// utility function for restore.ts
// =============================================================================

/**
 * execute conversion with specified upgrader names
 * @param raw - raw AST or compiler output
 * @param upgraderNames - list of upgrader names to use
 * @param options - additional options
 */
export function convertWithUpgraders(
    raw: any,
    upgraderNames: string[],
    options: Omit<ConvertOptions, 'postprocessors'> & { filename?: string } = {}
): ConvertResult[] {
    const { filename = 'input.sol', ...restOptions } = options;
    const postprocessors = UpgraderRegistry.getMultiple(upgraderNames);
    
    return convertRawAstObject(raw, filename, {
        ...restOptions,
        postprocessors
    });
}

/**
 * execute conversion with all built-in upgraders
 */
export function convertWithAllUpgraders(
    raw: any,
    options: Omit<ConvertOptions, 'postprocessors'> & { filename?: string } = {}
): ConvertResult[] {
    const { filename = 'input.sol', ...restOptions } = options;
    
    return convertRawAstObject(raw, filename, {
        ...restOptions,
        postprocessors: UpgraderRegistry.getAll()
    });
}

/**
 * execute conversion with specified versions
 * @param raw - raw AST or compiler output
 * @param sourceVersion - input version (e.g., '0.4', '0.4.26')
 * @param targetVersion - output version (e.g., '0.8', '0.8.0')
 * @param options - additional options
 */
export function convertWithVersions(
    raw: any,
    sourceVersion: string,
    targetVersion: string,
    options: Omit<ConvertOptions, 'postprocessors' | 'sourceVersion' | 'targetVersion'> & { filename?: string } = {}
): ConvertResult[] {
    const { filename = 'input.sol', ...restOptions } = options;
    const postprocessors = UpgraderRegistry.getForVersionTransition(sourceVersion, targetVersion);
    
    return convertRawAstObject(raw, filename, {
        ...restOptions,
        targetVersion,
        postprocessors
    });
}

/**
 * display available version transitions
 */
export function printVersionTransitions(): void {
    console.log('\n📋 Available version transitions:');
    console.log('=' .repeat(60));
    
    for (const transition of VERSION_TRANSITIONS) {
        console.log(`\n${transition.from} → ${transition.to}: ${transition.description}`);
        if (transition.upgraders.length > 0) {
            console.log(`   Upgraders: ${transition.upgraders.join(', ')}`);
        } else {
            console.log('   Upgraders: None (minor changes only)');
        }
    }
    console.log('\n' + '='.repeat(60));
}

// =============================================================================
// File I/O functions
// =============================================================================

/**
 * File conversion options
 */
export interface FileConvertOptions extends ConvertOptions {
    upgraders?: string[];
}

/**
 * Read an AST JSON file, convert it, and save it as a new AST JSON file
 * @param inputPath - Path to the input AST JSON file
 * @param outputPath - Path to the output AST JSON file (auto-generated if omitted)
 * @param options - Conversion options
 * @returns Path to the output file
 */
export function upgradeAstFile(
    inputPath: string,
    outputPath?: string,
    options: FileConvertOptions = {}
): string {
    console.log(`\n--- [Step 2] AST conversion start ---`);
    console.log(`📂 Input: ${inputPath}`);

    if (!fs.existsSync(inputPath)) {
        throw new Error(`File not found: ${inputPath}`);
    }

    const fileContent = fs.readFileSync(inputPath, 'utf8');
    const inputData = JSON.parse(fileContent);
    const rawAst = inputData.ast || inputData;
    const metadata = inputData._metadata || {};

    const sourceVersion = options.sourceVersion 
        || metadata.solc_version?.match(/^(\d+\.\d+)/)?.[1]
        || '0.4';
    const targetVersion = options.targetVersion || '0.8.0';

    let postprocessors: PostprocessorList;
    let upgraderSource: string;
    
    if (options.upgraders && options.upgraders.length > 0) {
        postprocessors = UpgraderRegistry.getMultiple(options.upgraders);
        upgraderSource = 'explicitly specified';
    } else if (options.postprocessors && options.postprocessors.length > 0) {
        postprocessors = options.postprocessors;
        upgraderSource = 'custom';
    } else {
        try {
            postprocessors = UpgraderRegistry.getForVersionTransition(sourceVersion, targetVersion);
            upgraderSource = `version transition (${normalizeVersion(sourceVersion)} → ${normalizeVersion(targetVersion)})`;
        } catch (e) {
            postprocessors = UpgraderRegistry.getAll();
            upgraderSource = 'all (fallback)';
        }
    }

    // Run the conversion.
    const filename = metadata.source_file 
        ? path.basename(metadata.source_file)
        : 'input.sol';
    
    console.log(`📌 source version: ${sourceVersion}`);
    console.log(`🎯 target version: ${targetVersion}`);
    console.log(`⚙️  upgrader selection: ${upgraderSource}`);
    
    if (postprocessors.length > 0) {
        console.log(`\n📋 Applied upgraders:`);
        for (const p of postprocessors) {
            const name = (p as any).name || 'unknown';
            console.log(`[UPGRADER] ${name}: applied`);
            if (name === 'VirtualOverrideUpgrader') {
                console.log(`[DEBUG] VirtualOverrideUpgrader instance check: ${typeof p}, process=${typeof (p as any).process}`);
            }
        }
    }
    
    console.log(`\n   Conversion in progress...`);
    console.time('translate AST in change_AST.ts');
    
    const sourceUnits = getConvertedASTNodes(rawAst, filename, postprocessors);
    
    if (sourceUnits.length === 0) {
        throw new Error('AST conversion failed.');
    }
    
    const safeReplacer = (key: string, value: any) => {
        if (key === 'parent' || key === 'context' || key === 'raw' || key === '_parent') {
            return undefined;
        }
        return value;
    };
    let convertedAst = JSON.parse(JSON.stringify(sourceUnits[0], safeReplacer));
    
    console.log(`   ✅ Conversion completed.`);
    console.timeEnd('translate AST in change_AST.ts');
    
    if (!outputPath) {
        const inputParsed = path.parse(inputPath);
        // .ast.json → .ast.upgraded.json
        const baseName = inputParsed.name.replace(/\.ast$/, '');
        outputPath = path.join(inputParsed.dir, `${baseName}.ast.upgraded.json`);
    }

    const outputDir = path.dirname(outputPath);
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }

    if (normalizeVersion(sourceVersion) === '0.6' && normalizeVersion(targetVersion) === '0.7') {
        convertedAst = replaceNowIdentifiersInASTJson(JSON.stringify(convertedAst));
    }
    
    const writerVersionMap: Record<string, string> = {
        '0.4': '0.4.26',
        '0.5': '0.5.17',
        '0.6': '0.6.12',
        '0.7': '0.7.6',
        '0.8': '0.8.20'
    };
    const writerVersion = writerVersionMap[targetVersion] || targetVersion;
    
    const formatter = new PrettyFormatter(4, 0);
    const writer = new ASTWriter(DefaultASTWriterMapping, formatter, writerVersion);
    let generatedCode = writer.write(sourceUnits[0]);

    const targetPragmaVersion = writerVersionMap[targetVersion] 
        ? writerVersionMap[targetVersion].split('.').slice(0, 2).join('.') + '.1'  // 0.6.12 → 0.6.1
        : targetVersion + '.1';  // 0.6 → 0.6.1
    generatedCode = generatedCode.replace(
        /pragma\s+solidity\s+[^;]+;/g,
        `pragma solidity ^${targetPragmaVersion};`
    );

    const outputData = {
        _metadata: {
            ...metadata,
            source_ast: inputPath,
            source_version: sourceVersion,
            target_version: targetVersion,
            upgrader_source: upgraderSource,
            upgraders: postprocessors.map((p: any) => p.name || 'unknown'),
            converter: 'change_AST.ts'
        },
        ast: convertedAst,
        generatedCode: generatedCode  
    };

    fs.writeFileSync(outputPath, JSON.stringify(outputData, null, 2));
    console.log(`✅ Converted AST saved: ${outputPath}`);

    return outputPath;
}

/**
 * CLI entry point.
 */
export function main(): void {
    const args = process.argv.slice(2);

    // Print help or version-transition information.
    if (args.includes('--help') || args.includes('-h')) {
        printUsage();
        process.exit(0);
    }
    
    if (args.includes('--list-transitions')) {
        printVersionTransitions();
        process.exit(0);
    }

    if (args.length < 1) {
        printUsage();
        process.exit(1);
    }

    const inputPath = args[0];
    let outputPath: string | undefined;
    const options: FileConvertOptions = {};

    // Parse arguments.
    for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (arg.startsWith('--upgraders=')) {
            options.upgraders = arg.slice('--upgraders='.length).split(',');
        } else if (arg.startsWith('--from=') || arg.startsWith('--source=')) {
            options.sourceVersion = arg.split('=')[1];
        } else if (arg.startsWith('--to=') || arg.startsWith('--target=') || arg.startsWith('--version=')) {
            options.targetVersion = arg.split('=')[1];
        } else if (!arg.startsWith('-')) {
            outputPath = arg;
        }
    }

    try {
        upgradeAstFile(inputPath, outputPath, options);
    } catch (error: any) {
        console.error(`\n❌ Error: ${error.message}`);
        process.exit(1);
    }
}

/**
 * display CLI usage information
 */
function printUsage(): void {
    console.log(`
📦 Solidity AST Version Upgrader

Usage:
  npx ts-node change_AST.ts <inputAST.json> [outputAST.json] [options]

Options:
  --from=VERSION, --source=VERSION
      Input source Solidity version (e.g., 0.4, 0.4.26)
      If omitted, it will be automatically detected from metadata or assumed as 0.4

  --to=VERSION, --target=VERSION, --version=VERSION
      Output target Solidity version (e.g., 0.8, 0.8.0)
      Default: 0.8.0

  --upgraders=name1,name2,...
      Explicitly specify the upgraders to use
      If omitted, they will be automatically selected based on version transitions

  --list-transitions
      Display available version transitions

  --help, -h
      Display this help message

Example:
  # Convert from 0.4 to 0.8 (automatic selection)
  npx ts-node change_AST.ts input.ast.json

  # Specify versions explicitly
  npx ts-node change_AST.ts input.ast.json --from=0.4 --to=0.8

  # 0.4 → 0.5 only
  npx ts-node change_AST.ts input.ast.json --from=0.4 --to=0.5

  # Use specific upgraders only
  npx ts-node change_AST.ts input.ast.json --upgraders=constructor,dataLocation
`);

    console.log('\nAvailable upgraders:');
    UpgraderRegistry.list().forEach(name => {
        const upgrader = UpgraderRegistry.get(name);
        console.log(`  - ${name}: ${upgrader?.description || ''}`);
    });
}

// Run as a CLI when invoked directly.
if (require.main === module) {
    main();
}