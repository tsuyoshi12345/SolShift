/**
 * ABIEncoderV2 removal upgrader
 * 
 * Since ABIEncoderV2 is enabled by default in Solidity 0.8.0,
 * the following pragma statements are redundant and can be removed:
 * 
 * - pragma experimental ABIEncoderV2;
 * - pragma abicoder v2;
 * 
 * Example transformation:
 *   // Before (0.7.x)
 *   pragma solidity ^0.7.0;
 *   pragma experimental ABIEncoderV2;
 *   
 *   contract Example { ... }
 *   
 *   // After (0.8.x)
 *   pragma solidity ^0.8.0;
 *   
 *   contract Example { ... }
 * 
 * Notes:
 * - Do not remove pragma abicoder v1; (it explicitly uses the legacy ABI coder)
 * - Do not remove pragmas inside comments
 */

import { SourceUnit, ASTContext } from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * ABIEncoderV2-related pragma patterns
 * - pragma experimental ABIEncoderV2;
 * - pragma abicoder v2;
 */
const ABI_ENCODER_V2_PATTERNS = [
    // pragma experimental ABIEncoderV2; (supports varied spacing)
    /^\s*pragma\s+experimental\s+ABIEncoderV2\s*;\s*$/gm,
    // pragma abicoder v2; (supports varied spacing)
    /^\s*pragma\s+abicoder\s+v2\s*;\s*$/gm,
];

/**
 * Check whether the source contains an ABIEncoderV2 pragma.
 */
export function hasAbiEncoderV2Pragma(source: string): boolean {
    return ABI_ENCODER_V2_PATTERNS.some(pattern => {
        pattern.lastIndex = 0;
        return pattern.test(source);
    });
}

/**
 * Position information for an ABIEncoderV2 pragma.
 */
export interface AbiEncoderV2PragmaInfo {
    type: 'experimental' | 'abicoder';
    lineNumber: number;
    startOffset: number;
    endOffset: number;
    text: string;
}

/**
 * Detect ABIEncoderV2 pragmas in source code.
 */
export function findAbiEncoderV2Pragmas(source: string): AbiEncoderV2PragmaInfo[] {
    const results: AbiEncoderV2PragmaInfo[] = [];
    const lines = source.split('\n');
    let currentOffset = 0;
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineNumber = i + 1;
        
        // pragma experimental ABIEncoderV2;
        if (/^\s*pragma\s+experimental\s+ABIEncoderV2\s*;\s*$/.test(line)) {
            results.push({
                type: 'experimental',
                lineNumber,
                startOffset: currentOffset,
                endOffset: currentOffset + line.length,
                text: line,
            });
        }
        // pragma abicoder v2;
        else if (/^\s*pragma\s+abicoder\s+v2\s*;\s*$/.test(line)) {
            results.push({
                type: 'abicoder',
                lineNumber,
                startOffset: currentOffset,
                endOffset: currentOffset + line.length,
                text: line,
            });
        }
        
        currentOffset += line.length + 1; // +1 for newline
    }
    
    return results;
}

/**
 * Remove ABIEncoderV2 pragmas.
 * Remove the entire line and clean up extra blank lines.
 */
export function removeAbiEncoderV2Pragmas(source: string): string {
    let result = source;
    
    // Remove pragma experimental ABIEncoderV2;
    result = result.replace(/^\s*pragma\s+experimental\s+ABIEncoderV2\s*;\s*\n?/gm, '');
    
    // Remove pragma abicoder v2;
    result = result.replace(/^\s*pragma\s+abicoder\s+v2\s*;\s*\n?/gm, '');
    
    // Collapse consecutive blank lines to a single blank line (optional).
    result = result.replace(/\n{3,}/g, '\n\n');
    
    return result;
}

/**
 * ABIEncoderV2 removal upgrader.
 */
export class AbiEncoderV2RemovalUpgrader extends BaseASTUpgrader<SourceUnit> {
    name = 'AbiEncoderV2Removal';
    description = 'Remove redundant pragma experimental ABIEncoderV2 / pragma abicoder v2 (default in 0.8.0)';

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: unknown): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Remove ABIEncoderV2 pragmas.
     */
    process(node: SourceUnit, context: ASTContext): void {
        const originalSource = node.sourceEntryKey;
        
        // Detect ABIEncoderV2 pragmas.
        const pragmas = findAbiEncoderV2Pragmas(originalSource);
        
        if (pragmas.length === 0) {
            console.log('[AbiEncoderV2Removal] No ABIEncoderV2 pragmas found');
            return;
        }
        
        console.log(`[AbiEncoderV2Removal] Found ${pragmas.length} ABIEncoderV2 pragma(s)`);
        
        // Remove the pragmas.
        const modifiedSource = removeAbiEncoderV2Pragmas(originalSource);
        
        // Update the source code.
        node.sourceEntryKey = modifiedSource;
        
        console.log(`[APPLIED] AbiEncoderV2RemovalUpgrader: Removed ${pragmas.length} ABIEncoderV2 pragma(s)`);
    }
}
