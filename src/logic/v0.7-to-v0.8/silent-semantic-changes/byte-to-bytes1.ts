/**
 * Upgrader that converts the byte type to bytes1.
 * 
 * Change in Solidity 0.8.0:
 * - the `byte` type was removed
 * - `byte` used to be an alias for `bytes1`
 * 
 * Conversion:
 * - byte → bytes1
 * 
 * Example:
 * ```solidity
 * // Before (0.7.x)
 * byte b = 0x12;
 * byte[] memory arr;
 * function foo(byte x) public returns (byte) {}
 * byte(bytes32(x))
 * 
 * // After (0.8.x)
 * bytes1 b = 0x12;
 * bytes1[] memory arr;
 * function foo(bytes1 x) public returns (bytes1) {}
 * bytes1(bytes32(x))
 * ```
 * 
 * AST transformation:
 * - ElementaryTypeName { name: 'byte' } → ElementaryTypeName { name: 'bytes1' }
 * - handles both type declarations (byte b;) and type casts (byte(...))
 *   (type casts use the FunctionCall > ElementaryTypeNameExpression > ElementaryTypeName structure)
 * 
 * Note:
 * - `byte` used as a variable name (for example `uint256 byte = 1;`) is not a target
 * - by targeting only ElementaryTypeName nodes, type declarations and casts are converted together
 */

import {
    ASTNode,
    ASTContext,
    ElementaryTypeName,
    SourceUnit,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Get the node type name.
 */
function getNodeType(node: any): string {
    if (!node) return '';
    return node.constructor?.name || node.nodeType || '';
}

/**
 * Check whether the node is the byte type.
 */
export function isByteType(node: ASTNode): node is ElementaryTypeName {
    const nodeType = getNodeType(node);
    
    if (nodeType !== 'ElementaryTypeName' && !(node instanceof ElementaryTypeName)) {
        return false;
    }
    
    const elemType = node as ElementaryTypeName;
    // Check the name property or typeString.
    const typeName = elemType.name || (elemType as any).typeString || '';
    
    return typeName === 'byte';
}

/**
 * Information about a byte type occurrence.
 */
export interface ByteTypeInfo {
    /** Node */
    node: ElementaryTypeName;
    /** Source location */
    src?: string;
    /** Parent node type */
    parentType?: string;
}

/**
 * Find all byte type occurrences in a SourceUnit.
 */
export function findAllByteTypes(sourceUnit: SourceUnit): ByteTypeInfo[] {
    const results: ByteTypeInfo[] = [];
    
    const walkNodes = (node: ASTNode, parent?: ASTNode) => {
        if (isByteType(node)) {
            results.push({
                node: node as ElementaryTypeName,
                src: node.src,
                parentType: parent ? getNodeType(parent) : undefined,
            });
        }
        
        const children = node.children || [];
        for (const child of children) {
            walkNodes(child, node);
        }
    };
    
    walkNodes(sourceUnit);
    return results;
}

/**
 * Analysis result.
 */
export interface ByteTypeAnalysis {
    /** Number of byte type usages */
    byteTypeCount: number;
    /** Details of byte type usages */
    byteTypes: ByteTypeInfo[];
}

/**
 * Analyze a SourceUnit.
 */
export function analyzeByteTypes(sourceUnit: SourceUnit): ByteTypeAnalysis {
    const byteTypes = findAllByteTypes(sourceUnit);
    
    return {
        byteTypeCount: byteTypes.length,
        byteTypes,
    };
}

/**
 * Generate the replacement code for byte → bytes1.
 */
export function generateBytes1Replacement(): string {
    return 'bytes1';
}

/**
 * Source-level transformation from byte to bytes1.
 */
export function transformByteToBytes1InSource(
    source: string,
    byteTypes: ByteTypeInfo[]
): string {
    if (byteTypes.length === 0) {
        return source;
    }
    
    // Sort by source location in descending order so replacements are applied from the end.
    const sortedTypes = [...byteTypes].sort((a, b) => {
        const srcA = a.src?.split(':')[0] || '0';
        const srcB = b.src?.split(':')[0] || '0';
        return parseInt(srcB) - parseInt(srcA);
    });
    
    let result = source;
    
    for (const byteType of sortedTypes) {
        if (!byteType.src) continue;
        
        const [offset, length] = byteType.src.split(':').map(Number);
        
        // Replace byte with bytes1.
        const original = result.substring(offset, offset + length);
        if (original === 'byte') {
            result = result.substring(0, offset) + 'bytes1' + result.substring(offset + length);
        }
    }
    
    return result;
}

/**
 * Upgrader that converts the byte type to bytes1.
 * 
 * During processContext() iteration, each ElementaryTypeName node is handled individually,
 * and when name === 'byte' it is rewritten directly to 'bytes1'.
 * This converts both type declarations (byte b;) and type casts (byte(x)) in one pass.
 */
export class ByteToBytes1Upgrader extends BaseASTUpgrader<ElementaryTypeName> {
    readonly name = 'ByteToBytes1Upgrader';
    readonly description = 'Convert the byte type to bytes1 (byte was removed in 0.8.0)';
    readonly sourceVersion = '0.7';
    readonly targetVersion = '0.8';

    /**
     * Support only ElementaryTypeName nodes named byte.
     */
    isSupportedNode(node: ASTNode): node is ElementaryTypeName {
        if (!(node instanceof ElementaryTypeName)) return false;
        return node.name === 'byte';
    }

    /**
     * Replace the ElementaryTypeName name with 'bytes1'.
     */
    process(node: ElementaryTypeName, _context: ASTContext): void {
        node.name = 'bytes1';
        console.log(`[APPLIED] ByteToBytes1Upgrader: Converted byte → bytes1`);
    }
}

/**
 * Problem description.
 */
export const BYTE_TYPE_REMOVAL_DESCRIPTION = `
byte Type Removal (Solidity 0.8.0)

The \`byte\` type has been removed in Solidity 0.8.0.
It was an alias for \`bytes1\`.

Before 0.8.0:
  byte b = 0x12;
  byte[] memory arr;
  function foo(byte x) public returns (byte) {}

After 0.8.0:
  bytes1 b = 0x12;
  bytes1[] memory arr;
  function foo(bytes1 x) public returns (bytes1) {}

Note:
- Only the type keyword \`byte\` is affected
- Variable names like \`byte\` are not affected (though not recommended)
- The change is purely syntactic; semantics remain the same
`;
