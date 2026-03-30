import * as fs from 'fs';
import * as path from 'path';

import { UpgraderRegistry } from './logic';
import { convertRawAstObject, ConvertOptions } from './change_AST';

export function restoreSource(
    inputJsonPath: string,
    outputSolPath: string,
    targetVersion?: string
): void {
    console.log(`\n--- [Step 3] restore source code ---`);
    console.log(`📂 input AST: ${inputJsonPath}`);

    if (!fs.existsSync(inputJsonPath)) {
        throw new Error(`JSON file not found: ${inputJsonPath}`);
    }

    const fileContent = fs.readFileSync(inputJsonPath, 'utf8');
    const inputData = JSON.parse(fileContent);

    const metadata = inputData._metadata || {};

    let version = targetVersion || metadata.target_version || '0.8.1';
    
    const versionMap: Record<string, string> = {
        '0.4': '0.4.26',
        '0.5': '0.5.1',
        '0.6': '0.6.1',
        '0.7': '0.7.1',
        '0.8': '0.8.1'
    };
    if (versionMap[version]) {
        version = versionMap[version];
    }
    
    console.log(`📌 output version: ${version}`);

    
    console.time('restore time in restore.ts');

    let restoredCode: string;
    
    if (inputData.generatedCode) {
        console.log(`📂 generated code used: code directly generated from upgraded AST`);
        restoredCode = inputData.generatedCode;
    } else {
        const sourceAstPath = metadata.source_ast;
        
        if (!sourceAstPath || !fs.existsSync(sourceAstPath)) {
            throw new Error(`Original AST file not found: ${sourceAstPath}`);
        }
        
        console.log(`📂 original AST: ${sourceAstPath}`);
        const sourceAstContent = fs.readFileSync(sourceAstPath, 'utf8');
        const sourceAstData = JSON.parse(sourceAstContent);
        
        const sourceFileName = metadata.source_file 
            ? path.basename(metadata.source_file)
            : "restored_contract.sol";
        
        let postprocessors: any[] = [];
        let upgraderInfo = '';
        
        if (metadata.upgraders && Array.isArray(metadata.upgraders) && metadata.upgraders.length > 0) {
            upgraderInfo = `${metadata.upgraders.length} item`;
            postprocessors = UpgraderRegistry.getMultiple(metadata.upgraders);
        } else if (metadata.source_version && metadata.target_version) {
            try {
                postprocessors = UpgraderRegistry.getForVersionTransition(
                    metadata.source_version, 
                    metadata.target_version
                );
                upgraderInfo = `version transition (${metadata.source_version} → ${metadata.target_version})`;
            } catch (e) {
                postprocessors = UpgraderRegistry.getDefaults();
                upgraderInfo = 'default';
            }
        } else {
            postprocessors = UpgraderRegistry.getDefaults();
            upgraderInfo = 'default';
        }
        
        console.log(`⚙️  applied upgraders: ${upgraderInfo}`);

        const convertOptions: ConvertOptions = {
            targetVersion: version,
            postprocessors: postprocessors,
            indentSize: 4
        };
        
        const results = convertRawAstObject(sourceAstData, sourceFileName, convertOptions);

        if (results.length === 0) {
            throw new Error("Failed to generate source code.");
        }

        restoredCode = results[0].code;
    }

    restoredCode = restoredCode.replace(
        /pragma\s+solidity\s+[^;]+;/g,
        `pragma solidity ^${version};`
    );

    console.timeEnd('restore time in restore.ts');

    // Create directory if it doesn't exist
    const outputDir = path.dirname(outputSolPath);
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }

    fs.writeFileSync(outputSolPath, restoredCode);
    console.log(`✅ restore complete: ${outputSolPath}`);
}

export function main(): void {
    const args = process.argv.slice(2);

    if (args.length < 1) {
        console.error("❌ Error: Missing arguments.");
        console.error("Usage: npx ts-node restore.ts <input AST.json> [output.sol] [--version=0.8.x]");
        process.exit(1);
    }

    const inputPath = args[0];
    let outputPath: string | undefined;
    let targetVersion: string | undefined;

    // Parse arguments
    for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (arg.startsWith('--version=')) {
            targetVersion = arg.slice('--version='.length);
        } else if (!arg.startsWith('-')) {
            outputPath = arg;
        }
    }

    // Auto-generate output path
    if (!outputPath) {
        const inputParsed = path.parse(inputPath);
        const baseName = inputParsed.name
            .replace(/\.ast\.upgraded$/, '')
            .replace(/\.ast$/, '');
        outputPath = path.join(inputParsed.dir, `${baseName}.upgraded.sol`);
    }

    try {
        restoreSource(inputPath, outputPath, targetVersion);
    } catch (error: any) {
        console.error(`\n❌ Error: ${error.message}`);
        process.exit(1);
    }
}

if (require.main === module) {
    main();
}