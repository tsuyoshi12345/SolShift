/**
 * Inline Assembly Variable Name Upgrader
 * 
 * Starting with Solidity 0.6.0, names of variables declared in inline assembly
 * may not end with _slot or _offset.
 * 
 * Conversion rules:
 * - Rename variables ending with _slot to end with _slot_
 * - Rename variables ending with _offset to end with _offset_
 * 
 * Example:
 *   // Before (0.5.x)
 *   assembly {
 *       let my_slot := 0
 *       let data_offset := 1
 *   }
 *   
 *   // After (0.6.x)
 *   assembly {
 *       let my_slot_ := 0
 *       let data_offset_ := 1
 *   }
 * 
 * Notes:
 * - _slot and _offset are reserved in Solidity 0.6.0+ for storage slot/offset access
 * - Example: x_slot refers to the storage slot of x
 * - Example: x_offset refers to the storage offset of x
 * 
 * Reference: https://docs.soliditylang.org/en/v0.6.0/060-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    InlineAssembly
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

// YulNode interface (from solc-typed-ast)
interface YulNode {
    nodeType: string;
    src: string;
    [name: string]: any;
}

/**
 * Check whether a variable name ends with _slot or _offset.
 */
function hasReservedSuffix(name: string): boolean {
    return name.endsWith('_slot') || name.endsWith('_offset');
}

/**
 * Rename a variable name (_slot -> _slot_, _offset -> _offset_).
 */
function renameVariable(name: string): string {
    if (name.endsWith('_slot') || name.endsWith('_offset')) {
        return name + '_';
    }
    return name;
}

/**
 * Check variable declarations inside inline assembly.
 */
function hasVariablesWithReservedSuffix(yul: YulNode | undefined): boolean {
    if (!yul) {
        return false;
    }
    
    const reservedVariables = findReservedVariables(yul);
    return reservedVariables.length > 0;
}

/**
 * Recursively walk a YulNode and collect variable names ending in
 * _slot or _offset.
 */
function findReservedVariables(node: YulNode, variables: string[] = []): string[] {
    if (!node || typeof node !== 'object') {
        return variables;
    }
    
    // YulVariableDeclaration: variable declarations.
    if (node.nodeType === 'YulVariableDeclaration' && Array.isArray(node.variables)) {
        for (const variable of node.variables) {
            if (variable && typeof variable.name === 'string' && hasReservedSuffix(variable.name)) {
                variables.push(variable.name);
            }
        }
    }
    
    // YulTypedName: function parameters and variables.
    if (node.nodeType === 'YulTypedName' && typeof node.name === 'string') {
        if (hasReservedSuffix(node.name)) {
            variables.push(node.name);
        }
    }
    
    // Recursively visit child nodes.
    for (const key of Object.keys(node)) {
        const value = node[key];
        if (Array.isArray(value)) {
            for (const item of value) {
                if (item && typeof item === 'object') {
                    findReservedVariables(item, variables);
                }
            }
        } else if (value && typeof value === 'object' && key !== 'src') {
            findReservedVariables(value, variables);
        }
    }
    
    return variables;
}

/**
 * Recursively rename variable names inside a YulNode.
 */
function renameVariablesInYul(node: YulNode, renamedMap: Map<string, string>): void {
    if (!node || typeof node !== 'object') {
        return;
    }
    
    // YulVariableDeclaration: rename declared variable names.
    if (node.nodeType === 'YulVariableDeclaration' && Array.isArray(node.variables)) {
        for (const variable of node.variables) {
            if (variable && typeof variable.name === 'string' && hasReservedSuffix(variable.name)) {
                const oldName = variable.name;
                const newName = renameVariable(oldName);
                variable.name = newName;
                renamedMap.set(oldName, newName);
            }
        }
    }
    
    // YulTypedName: rename function parameters and similar names.
    if (node.nodeType === 'YulTypedName' && typeof node.name === 'string') {
        if (hasReservedSuffix(node.name)) {
            const oldName = node.name;
            const newName = renameVariable(oldName);
            node.name = newName;
            renamedMap.set(oldName, newName);
        }
    }
    
    // YulIdentifier: rename variable references.
    if (node.nodeType === 'YulIdentifier' && typeof node.name === 'string') {
        if (renamedMap.has(node.name)) {
            node.name = renamedMap.get(node.name)!;
        }
    }
    
    // Recursively process child nodes.
    for (const key of Object.keys(node)) {
        const value = node[key];
        if (Array.isArray(value)) {
            for (const item of value) {
                if (item && typeof item === 'object') {
                    renameVariablesInYul(item, renamedMap);
                }
            }
        } else if (value && typeof value === 'object' && key !== 'src') {
            renameVariablesInYul(value, renamedMap);
        }
    }
}

/**
 * Rename variable names inside the operations string.
 */
function renameVariablesInOperations(operations: string, renamedMap: Map<string, string>): string {
    let result = operations;
    for (const [oldName, newName] of renamedMap) {
        // Replace with word boundaries to avoid partial matches.
        const regex = new RegExp(`\\b${escapeRegExp(oldName)}\\b`, 'g');
        result = result.replace(regex, newName);
    }
    return result;
}

/**
 * Escape special characters used in regular expressions.
 */
function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class AssemblyVariableNamesUpgrader extends BaseASTUpgrader<InlineAssembly> {
    readonly name = 'assemblyVariableNames';
    readonly description = 'Rename _slot/_offset suffixed variables in inline assembly (0.5 → 0.6)';
    readonly sourceVersion = '0.5';
    readonly targetVersion = '0.6';

    isSupportedNode(node: ASTNode): node is InlineAssembly {
        if (!(node instanceof InlineAssembly)) {
            return false;
        }
        
        // When the yul property is available, check for variables with reserved suffixes.
        if (node.yul) {
            return hasVariablesWithReservedSuffix(node.yul);
        }
        
        // Also check the operations string when present.
        if (node.operations) {
            return /_slot\b|_offset\b/.test(node.operations);
        }
        
        return false;
    }

    process(node: InlineAssembly, _context: ASTContext): void {
        // Build the rename map.
        const renamedMap = new Map<string, string>();
        
        // When the yul property is available, process the Yul nodes.
        if (node.yul) {
            // First collect all variable declarations and record the renames.
            this.collectVariableDeclarations(node.yul, renamedMap);
            
            // Then rename all references.
            renameVariablesInYul(node.yul, renamedMap);
            
            console.log(`[AssemblyVariableNames] Renamed ${renamedMap.size} variable(s) in yul block`);
            for (const [oldName, newName] of renamedMap) {
                console.log(`   ${oldName} → ${newName}`);
            }
        }
        
        // Also process the operations string when present.
        if (node.operations && renamedMap.size > 0) {
            node.operations = renameVariablesInOperations(node.operations, renamedMap);
        } else if (node.operations) {
            // If only operations is available, rename via pattern matching.
            node.operations = this.renameInOperationsString(node.operations);
        }
    }
    
    /**
     * Collect variable declarations and build the rename map.
     */
    private collectVariableDeclarations(node: YulNode, renamedMap: Map<string, string>): void {
        if (!node || typeof node !== 'object') {
            return;
        }
        
        // YulVariableDeclaration: variable declarations.
        if (node.nodeType === 'YulVariableDeclaration' && Array.isArray(node.variables)) {
            for (const variable of node.variables) {
                if (variable && typeof variable.name === 'string' && hasReservedSuffix(variable.name)) {
                    const oldName = variable.name;
                    const newName = renameVariable(oldName);
                    renamedMap.set(oldName, newName);
                }
            }
        }
        
        // YulTypedName: function parameters and similar names.
        if (node.nodeType === 'YulTypedName' && typeof node.name === 'string') {
            if (hasReservedSuffix(node.name)) {
                const oldName = node.name;
                const newName = renameVariable(oldName);
                renamedMap.set(oldName, newName);
            }
        }
        
        // Recursively process child nodes.
        for (const key of Object.keys(node)) {
            const value = node[key];
            if (Array.isArray(value)) {
                for (const item of value) {
                    if (item && typeof item === 'object') {
                        this.collectVariableDeclarations(item, renamedMap);
                    }
                }
            } else if (value && typeof value === 'object' && key !== 'src') {
                this.collectVariableDeclarations(value, renamedMap);
            }
        }
    }
    
    /**
     * Rename directly in the operations string when no yul node is available.
     */
    private renameInOperationsString(operations: string): string {
        // Variable declaration pattern: let variable_name :=
        // The variable name is followed by whitespace, :=, }, ), and so on.
        let result = operations;
        
        // Detect and rename variables ending with _slot.
        result = result.replace(/\b(\w+_slot)\b/g, (match) => {
            console.log(`[AssemblyVariableNames] Renaming in operations: ${match} → ${match}_`);
            return match + '_';
        });
        
        // Detect and rename variables ending with _offset.
        result = result.replace(/\b(\w+_offset)\b/g, (match) => {
            console.log(`[AssemblyVariableNames] Renaming in operations: ${match} → ${match}_`);
            return match + '_';
        });
        
        return result;
    }
}
