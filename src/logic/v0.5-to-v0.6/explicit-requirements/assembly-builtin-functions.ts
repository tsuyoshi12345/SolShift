/**
 * Inline Assembly Builtin Function Upgrader
 * 
 * Starting with Solidity 0.6.0, opcodes that take no arguments are no longer
 * represented as standalone identifiers in inline assembly. They are instead
 * represented as builtin functions.
 * 
 * Conversion rule:
 * - Convert no-argument opcodes to the opcode() form
 * 
 * Example:
 *   // Before (0.5.x)
 *   assembly {
 *       let g := gas
 *       let p := pc
 *   }
 *   
 *   // After (0.6.x)
 *   assembly {
 *       let g := gas()
 *       let p := pc()
 *   }
 * 
 * Target opcodes:
 * - address, origin, caller, callvalue
 * - codesize, gasprice, returndatasize
 * - coinbase, timestamp, number, difficulty, gaslimit
 * - pc, msize, gas
 * - chainid, selfbalance (0.5.12+)
 * 
 * Reference: https://docs.soliditylang.org/en/v0.6.0/060-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    InlineAssembly
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

// YulNode interface
interface YulNode {
    nodeType: string;
    src: string;
    [key: string]: any;
}

/**
 * List of opcodes that take no arguments.
 * These require () in 0.6.0 and later.
 */
const NO_ARG_OPCODES = new Set([
    // Address-related
    'address',
    'origin',
    'caller',
    'callvalue',
    
    // Code-related
    'codesize',
    'gasprice',
    'returndatasize',
    
    // Block-related
    'coinbase',
    'timestamp',
    'number',
    'difficulty',
    'gaslimit',
    
    // Other
    'pc',
    'msize',
    'gas',
    
    // Added in 0.5.12+
    'chainid',
    'selfbalance'
]);

/**
 * Detect uses of no-argument opcodes in a YulNode.
 * Excludes cases that are already written as function calls, such as gas().
 */
function findNoArgOpcodes(
    node: YulNode,
    foundOpcodes: Set<string> = new Set(),
    isFunctionName: boolean = false
): Set<string> {
    if (!node || typeof node !== 'object') {
        return foundOpcodes;
    }
    
    // YulIdentifier: a standalone identifier rather than a function call.
    // Exclude it when used as a functionName.
    if (node.nodeType === 'YulIdentifier' && typeof node.name === 'string') {
        if (NO_ARG_OPCODES.has(node.name) && !isFunctionName) {
            foundOpcodes.add(node.name);
        }
    }
    
    // Recursively visit child nodes.
    for (const key of Object.keys(node)) {
        const value = node[key];
        
        // Exclude YulFunctionCall.functionName because it is being used as a function name.
        const isChildFunctionName = (node.nodeType === 'YulFunctionCall' && key === 'functionName');
        
        if (Array.isArray(value)) {
            for (const item of value) {
                if (item && typeof item === 'object') {
                    findNoArgOpcodes(item, foundOpcodes, isChildFunctionName);
                }
            }
        } else if (value && typeof value === 'object' && key !== 'src') {
            findNoArgOpcodes(value, foundOpcodes, isChildFunctionName);
        }
    }
    
    return foundOpcodes;
}

/**
 * Check whether a YulIdentifier should be converted to YulFunctionCall.
 * No conversion is needed when the parent is YulFunctionCall and the
 * identifier is already used as its function name.
 */
function shouldConvertIdentifier(node: YulNode, parent: YulNode | null): boolean {
    if (node.nodeType !== 'YulIdentifier') {
        return false;
    }
    
    if (!NO_ARG_OPCODES.has(node.name)) {
        return false;
    }
    
    // No conversion is needed when the parent is YulFunctionCall and this
    // identifier is already used as functionName.
    if (parent && parent.nodeType === 'YulFunctionCall') {
        if (parent.functionName === node) {
            return false;
        }
    }
    
    return true;
}

/**
 * Convert opcodes inside a YulNode into function calls.
 */
function convertOpcodesToFunctionCalls(node: YulNode, parent: YulNode | null = null): void {
    if (!node || typeof node !== 'object') {
        return;
    }
    
    // Process array properties.
    for (const key of Object.keys(node)) {
        const value = node[key];
        
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
                const item = value[i];
                if (item && typeof item === 'object') {
                    // Convert YulIdentifier into YulFunctionCall.
                    if (shouldConvertIdentifier(item, node)) {
                        // Create a new YulFunctionCall node.
                        value[i] = {
                            nodeType: 'YulFunctionCall',
                            src: item.src,
                            functionName: {
                                nodeType: 'YulIdentifier',
                                src: item.src,
                                name: item.name
                            },
                            arguments: []
                        };
                    } else {
                        convertOpcodesToFunctionCalls(item, node);
                    }
                }
            }
        } else if (value && typeof value === 'object' && key !== 'src') {
            // Process a single object property.
            if (shouldConvertIdentifier(value, node)) {
                // Create a new YulFunctionCall node.
                node[key] = {
                    nodeType: 'YulFunctionCall',
                    src: value.src,
                    functionName: {
                        nodeType: 'YulIdentifier',
                        src: value.src,
                        name: value.name
                    },
                    arguments: []
                };
            } else {
                convertOpcodesToFunctionCalls(value, node);
            }
        }
    }
}

/**
 * Convert opcodes in the operations string to function calls.
 */
function convertOpcodesInOperations(operations: string): string {
    let result = operations;
    
    for (const opcode of NO_ARG_OPCODES) {
        // Only handle standalone opcodes that are not already followed by ().
        // Example: "let g := gas" -> "let g := gas()"
        // Do not change "gas()".
        const pattern = new RegExp(
            `\\b(${opcode})\\b(?!\\s*\\()`,
            'g'
        );
        result = result.replace(pattern, '$1()');
    }
    
    return result;
}

/**
 * Check whether the operations string contains opcodes that need conversion.
 */
function hasNoArgOpcodesInOperations(operations: string): boolean {
    for (const opcode of NO_ARG_OPCODES) {
        // Only handle standalone opcodes that are not already followed by ().
        const pattern = new RegExp(`\\b${opcode}\\b(?!\\s*\\()`, 'g');
        if (pattern.test(operations)) {
            return true;
        }
    }
    return false;
}

export class AssemblyBuiltinFunctionsUpgrader extends BaseASTUpgrader<InlineAssembly> {
    readonly name = 'assemblyBuiltinFunctions';
    readonly description = 'Convert no-argument opcodes to function call syntax in inline assembly (0.5 → 0.6)';
    readonly sourceVersion = '0.5';
    readonly targetVersion = '0.6';

    isSupportedNode(node: ASTNode): node is InlineAssembly {
        if (!(node instanceof InlineAssembly)) {
            return false;
        }
        
        // When the yul property is available.
        if (node.yul) {
            const foundOpcodes = findNoArgOpcodes(node.yul);
            return foundOpcodes.size > 0;
        }
        
        // When the operations string is available.
        if (node.operations) {
            return hasNoArgOpcodesInOperations(node.operations);
        }
        
        return false;
    }

    process(node: InlineAssembly, _context: ASTContext): void {
        // When the yul property is available.
        if (node.yul) {
            const foundOpcodes = findNoArgOpcodes(node.yul);
            
            if (foundOpcodes.size > 0) {
                convertOpcodesToFunctionCalls(node.yul);
                
                console.log(`[AssemblyBuiltinFunctions] Converted ${foundOpcodes.size} opcode(s) to function calls`);
                for (const opcode of foundOpcodes) {
                    console.log(`   ${opcode} → ${opcode}()`);
                }
            }
        }
        
        // When the operations string is available.
        if (node.operations) {
            const hadOpcodes = hasNoArgOpcodesInOperations(node.operations);
            if (hadOpcodes) {
                const before = node.operations;
                node.operations = convertOpcodesInOperations(node.operations);
                
                console.log(`[AssemblyBuiltinFunctions] Converted opcodes in operations string`);
                console.log(`   Before: ${before.substring(0, 50)}...`);
                console.log(`   After:  ${node.operations.substring(0, 50)}...`);
            }
        }
    }
}
