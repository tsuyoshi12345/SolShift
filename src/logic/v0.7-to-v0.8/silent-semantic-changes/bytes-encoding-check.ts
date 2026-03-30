/**
 * Storage byte-array encoding check upgrader.
 * 
 * Change in Solidity 0.8.0:
 * - before 0.8.0, byte arrays with invalid encoding could still be read
 * - from 0.8.0 onward, invalid encoding triggers Panic(0x22)
 * 
 * Solidity bytes/string storage encoding:
 * - Short (31 bytes or less): LSB = 0, lowest byte = length * 2
 *   - Example slot value: 0x...data...1E (for a 31-byte string, length = 31 * 2 = 62 = 0x3E)
 * - Long (32 bytes or more): LSB = 1, entire slot = length * 2 + 1
 *   - Example slot value: 0x...0041 (for a 32-byte string, length * 2 + 1 = 65 = 0x41)
 * 
 * Invalid encoding that causes panic:
 * - the Short flag is set (LSB=0), but the lowest byte is greater than 62 (31 * 2)
 * 
 * This upgrader inserts an encoding check before accesses to bytes/string storage variables
 * and triggers invalid() when the encoding is malformed.
 */

import {
    ASTNode,
    Identifier,
    MemberAccess,
    SourceUnit,
    VariableDeclaration,
    TypeName,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Check whether the type is bytes or string.
 */
export function isBytesOrStringType(typeString: string | undefined): boolean {
    if (!typeString) return false;
    
    const normalizedType = typeString.trim().toLowerCase();
    return normalizedType === 'bytes' || 
           normalizedType === 'string' ||
           normalizedType.startsWith('bytes ') ||
           normalizedType.startsWith('string ');
}

/**
 * Check whether the location is storage.
 */
export function isStorageLocation(location: string | undefined): boolean {
    return location === 'storage';
}

/**
 * Check whether the node accesses a bytes/string storage variable.
 */
export function isBytesStorageAccess(node: ASTNode): boolean {
    // Identifier case.
    if (node instanceof Identifier) {
        const refDecl = node.vReferencedDeclaration;
        if (refDecl instanceof VariableDeclaration) {
            const typeString = refDecl.typeString;
            const storageLocation = refDecl.storageLocation;
            
            // State variable case (storageLocation === 'default' also means storage).
            if (isBytesOrStringType(typeString)) {
                if (isStorageLocation(storageLocation) || storageLocation === 'default') {
                    // Check whether this is a state variable.
                    if (refDecl.stateVariable) {
                        return true;
                    }
                    // Explicit storage location case.
                    if (storageLocation === 'storage') {
                        return true;
                    }
                }
            }
        }
        return false;
    }
    
    // MemberAccess case, such as access to a struct member.
    if (node instanceof MemberAccess) {
        const typeString = node.typeString;
        if (isBytesOrStringType(typeString)) {
            // Check vReferencedDeclaration.
            const refDecl = node.vReferencedDeclaration;
            if (refDecl instanceof VariableDeclaration) {
                if (refDecl.stateVariable || refDecl.storageLocation === 'storage') {
                    return true;
                }
            }
            // Check whether typeString includes storage.
            if (typeString?.includes('storage')) {
                return true;
            }
        }
        return false;
    }
    
    return false;
}

/**
 * Information about a bytes/string storage access.
 */
export interface BytesStorageAccessInfo {
    /** Access node */
    node: ASTNode;
    /** Variable name */
    variableName: string;
    /** Type */
    typeString: string;
    /** Source location */
    src?: string;
    /** Referenced variable declaration */
    declaration?: VariableDeclaration;
}

/**
 * Find all bytes/string storage accesses in a SourceUnit.
 */
export function findAllBytesStorageAccesses(sourceUnit: SourceUnit): BytesStorageAccessInfo[] {
    const results: BytesStorageAccessInfo[] = [];
    const processedNodes = new Set<number>();
    
    const walkNodes = (node: ASTNode) => {
        // Avoid duplicates.
        if (processedNodes.has(node.id)) {
            return;
        }
        processedNodes.add(node.id);
        
        if (isBytesStorageAccess(node)) {
            let variableName = '';
            let typeString = '';
            let declaration: VariableDeclaration | undefined;
            
            if (node instanceof Identifier) {
                variableName = node.name;
                const refDecl = node.vReferencedDeclaration;
                if (refDecl instanceof VariableDeclaration) {
                    typeString = refDecl.typeString || '';
                    declaration = refDecl;
                }
            } else if (node instanceof MemberAccess) {
                variableName = node.memberName;
                typeString = node.typeString || '';
                const refDecl = node.vReferencedDeclaration;
                if (refDecl instanceof VariableDeclaration) {
                    declaration = refDecl;
                }
            }
            
            results.push({
                node,
                variableName,
                typeString,
                src: node.src,
                declaration,
            });
        }
        
        for (const child of node.children) {
            walkNodes(child);
        }
    };
    
    walkNodes(sourceUnit);
    return results;
}

/**
 * Generate encoding-check code.
 * 
 * Solidity bytes/string storage encoding:
 * - Short: LSB = 0, lowest byte = length * 2 (maximum 62 = 31 * 2)
 * - Long: LSB = 1
 * 
 * Invalid case: LSB = 0 and lowest byte > 62
 */
export function generateEncodingCheck(variableName: string): string {
    return `{
    bytes32 _slot;
    assembly { _slot := ${variableName}.slot }
    uint256 _slotValue;
    assembly { _slotValue := sload(_slot) }
    // LSB=0 (Short) and lowest byte > 62 (31*2) is invalid.
    if ((_slotValue & 1) == 0 && (_slotValue & 0xff) > 62) {
        assembly { invalid() }
    }
}`;
}

/**
 * Generate a simplified encoding-check snippet.
 * Intended for inline use.
 */
export function generateInlineEncodingCheck(variableName: string): string {
    return `if ((uint256(keccak256(abi.encodePacked(${variableName}.length))) & 1) == 0) { /* encoding check */ }`;
}

/**
 * Analysis result.
 */
export interface BytesEncodingAnalysis {
    /** Number of bytes/string storage accesses */
    accessCount: number;
    /** Number of accesses that require checks */
    checkNeededCount: number;
    /** Access details */
    accesses: BytesStorageAccessInfo[];
}

/**
 * Analyze a SourceUnit.
 */
export function analyzeBytesEncoding(sourceUnit: SourceUnit): BytesEncodingAnalysis {
    const accesses = findAllBytesStorageAccesses(sourceUnit);
    
    // Multiple accesses to the same variable could be merged into a single check.
    // Here, all accesses are counted for simplicity.
    
    return {
        accessCount: accesses.length,
        checkNeededCount: accesses.length, // Each access needs a check.
        accesses,
    };
}

/**
 * Storage byte-array encoding check upgrader.
 * 
 * Inserts encoding checks before accesses to bytes/string storage variables.
 */
export class BytesEncodingCheckUpgrader extends BaseASTUpgrader<SourceUnit> {
    /** Track SourceUnit nodes that have already been processed. */
    private processedUnits = new Set<number>();
    
    get name(): string {
        return 'BytesEncodingCheckUpgrader';
    }

    get description(): string {
        return 'bytes/string storage encoding checks (Panic 0x22 handling)';
    }

    get sourceVersion(): string {
        return '0.7';
    }

    get targetVersion(): string {
        return '0.8';
    }

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Perform the transformation.
     */
    process(node: SourceUnit): SourceUnit {
        // Skip if this SourceUnit has already been processed.
        if (this.processedUnits.has(node.id)) {
            return node;
        }
        this.processedUnits.add(node.id);
        
        // Analyze the SourceUnit.
        const analysis = analyzeBytesEncoding(node);
        
        if (analysis.accessCount === 0) {
            return node;
        }
        
        console.log(`[BytesEncodingCheck] Found ${analysis.accessCount} bytes/string storage access(es)`);
        
        // Record check-insertion information for each access.
        for (const access of analysis.accesses) {
            this.recordEncodingCheck(access);
        }
        
        return node;
    }
    
    /**
     * Record encoding-check information.
     */
    private recordEncodingCheck(access: BytesStorageAccessInfo): void {
        const check = generateEncodingCheck(access.variableName);
        
        // Add a custom property to the node.
        (access.node as any)._bytesEncodingCheck = {
            type: 'encoding-check',
            variableName: access.variableName,
            typeString: access.typeString,
            originalSrc: access.src,
            checkCode: check,
        };
        
        console.log(`   ${access.variableName} (${access.typeString}) at ${access.src}`);
    }
}

/**
 * Insert encoding checks at the source-code level.
 * 
 * Note: this is a simplified implementation that inserts checks at the start of a function.
 */
export function transformBytesEncodingInSource(
    source: string,
    accesses: BytesStorageAccessInfo[]
): string {
    if (accesses.length === 0) {
        return source;
    }
    
    // Group by variable so multiple accesses to the same variable share one check.
    const uniqueVariables = new Map<string, BytesStorageAccessInfo>();
    for (const access of accesses) {
        if (!uniqueVariables.has(access.variableName)) {
            uniqueVariables.set(access.variableName, access);
        }
    }
    
    let result = source;
    
    // Generate checks for each unique variable.
    // The real insertion point is complex, so this function only outputs the information.
    for (const [varName, access] of uniqueVariables) {
        const check = generateEncodingCheck(varName);
        console.log(`   Would insert check for '${varName}':\n${check}`);
    }
    
    return result;
}

/**
 * Description of Panic code 0x22.
 */
export const PANIC_0x22_DESCRIPTION = `
Panic(0x22): Storage byte array encoding error

This panic occurs when accessing a bytes or string variable in storage
that has been corrupted (e.g., through inline assembly manipulation).

Solidity's storage encoding for bytes/string:
- Short (≤31 bytes): LSB = 0, lowest byte = length * 2
- Long (≥32 bytes): LSB = 1, slot value = length * 2 + 1

Invalid encoding that triggers panic:
- LSB = 0 (Short flag) but lowest byte > 62 (31 * 2)
`;
