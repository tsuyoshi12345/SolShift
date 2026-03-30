/**
 * Inline Assembly Variable Shadowing Upgrader
 * 
 * Starting with Solidity 0.6.0, variable declarations inside inline assembly
 * may not shadow declarations outside the assembly block.
 * In addition, if a name contains a dot, the prefix before the dot must not
 * collide with declarations outside the assembly block.
 * 
 * Conversion rules:
 * - If an assembly variable has the same name as an outer-scope variable, add _ to the front
 * - If the prefix of a dotted name collides, add _ to the front of the variable name
 * 
 * Example:
 *   // Before (0.5.x)
 *   function test() public {
 *       uint256 x = 1;
 *       assembly {
 *           let x := 2  // shadows outer scope
 *       }
 *   }
 *   
 *   // After (0.6.x)
 *   function test() public {
 *       uint256 x = 1;
 *       assembly {
 *           let _x := 2  // renamed
 *       }
 *   }
 * 
 * Reference: https://docs.soliditylang.org/en/v0.6.0/060-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    InlineAssembly,
    FunctionDefinition,
    ContractDefinition,
    VariableDeclaration,
    ParameterList
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

// YulNode interface
interface YulNode {
    nodeType: string;
    src: string;
    [name: string]: any;
}

/**
 * Determine whether a node is a FunctionDefinition via duck typing.
 */
function isFunctionDefinition(node: any): boolean {
    return node && 
        (node instanceof FunctionDefinition || 
         (typeof node.vParameters === 'object' && 
          node.vParameters !== null &&
          Array.isArray(node.vParameters.vParameters)));
}

/**
 * Determine whether a node is a ContractDefinition via duck typing.
 */
function isContractDefinition(node: any): boolean {
    return node &&
        (node instanceof ContractDefinition ||
         (Array.isArray(node.vStateVariables)));
}

/**
 * Collect variable names from outer scopes.
 */
function collectOuterScopeVariables(node: ASTNode): Set<string> {
    const variables = new Set<string>();
    
    // Walk parent nodes and collect variables from enclosing scopes.
    let current: any = node.parent;
    
    while (current) {
        // FunctionDefinition case.
        if (isFunctionDefinition(current)) {
            // Parameters.
            if (current.vParameters && current.vParameters.vParameters) {
                for (const param of current.vParameters.vParameters) {
                    if (param && param.name) {
                        variables.add(param.name);
                    }
                }
            }
            // Return values.
            if (current.vReturnParameters && current.vReturnParameters.vParameters) {
                for (const ret of current.vReturnParameters.vParameters) {
                    if (ret && ret.name) {
                        variables.add(ret.name);
                    }
                }
            }
        }
        
        // ContractDefinition case.
        if (isContractDefinition(current)) {
            // State variables.
            for (const stateVar of current.vStateVariables) {
                if (stateVar && stateVar.name) {
                    variables.add(stateVar.name);
                }
            }
        }
        
        // Collect VariableDeclaration nodes for local function variables.
        if (current.children) {
            for (const child of current.children) {
                if (child instanceof VariableDeclaration && child.name) {
                    // Only declarations before the InlineAssembly node are relevant.
                    variables.add(child.name);
                } else if (child && child.name && typeof child.name === 'string') {
                    // Also support duck-typed nodes.
                    variables.add(child.name);
                }
            }
        }
        
        current = current.parent;
    }
    
    return variables;
}

/**
 * Collect variable names from a YulNode, limited to declarations.
 */
function collectYulVariables(node: YulNode, variables: string[] = []): string[] {
    if (!node || typeof node !== 'object') {
        return variables;
    }
    
    // YulVariableDeclaration: variable declarations.
    if (node.nodeType === 'YulVariableDeclaration' && Array.isArray(node.variables)) {
        for (const variable of node.variables) {
            if (variable && typeof variable.name === 'string') {
                variables.push(variable.name);
            }
        }
    }
    
    // YulTypedName: function parameters.
    if (node.nodeType === 'YulFunctionDefinition') {
        if (Array.isArray(node.parameters)) {
            for (const param of node.parameters) {
                if (param && typeof param.name === 'string') {
                    variables.push(param.name);
                }
            }
        }
        if (Array.isArray(node.returnVariables)) {
            for (const ret of node.returnVariables) {
                if (ret && typeof ret.name === 'string') {
                    variables.push(ret.name);
                }
            }
        }
    }
    
    // Recursively visit child nodes.
    for (const key of Object.keys(node)) {
        const value = node[key];
        if (Array.isArray(value)) {
            for (const item of value) {
                if (item && typeof item === 'object') {
                    collectYulVariables(item, variables);
                }
            }
        } else if (value && typeof value === 'object' && key !== 'src') {
            collectYulVariables(value, variables);
        }
    }
    
    return variables;
}

/**
 * Detect variables that shadow outer-scope declarations.
 */
function findShadowingVariables(
    yul: YulNode | undefined,
    outerVariables: Set<string>
): string[] {
    if (!yul) {
        return [];
    }
    
    const yulVariables = collectYulVariables(yul);
    const shadowingVars: string[] = [];
    
    for (const varName of yulVariables) {
        // Exact-name shadowing.
        if (outerVariables.has(varName)) {
            shadowingVars.push(varName);
            continue;
        }
        
        // For dotted names, check the prefix.
        if (varName.includes('.')) {
            const prefix = varName.split('.')[0];
            if (outerVariables.has(prefix)) {
                shadowingVars.push(varName);
            }
        }
    }
    
    return shadowingVars;
}

/**
 * Recursively rename variable names inside a YulNode.
 */
function renameVariablesInYul(
    node: YulNode,
    renamedMap: Map<string, string>
): void {
    if (!node || typeof node !== 'object') {
        return;
    }
    
    // YulVariableDeclaration: variable declarations.
    if (node.nodeType === 'YulVariableDeclaration' && Array.isArray(node.variables)) {
        for (const variable of node.variables) {
            if (variable && typeof variable.name === 'string') {
                if (renamedMap.has(variable.name)) {
                    variable.name = renamedMap.get(variable.name)!;
                }
            }
        }
    }
    
    // YulTypedName: function parameters and similar names.
    if (node.nodeType === 'YulTypedName' && typeof node.name === 'string') {
        if (renamedMap.has(node.name)) {
            node.name = renamedMap.get(node.name)!;
        }
    }
    
    // YulIdentifier: variable references.
    if (node.nodeType === 'YulIdentifier' && typeof node.name === 'string') {
        if (renamedMap.has(node.name)) {
            node.name = renamedMap.get(node.name)!;
        }
    }
    
    // YulFunctionDefinition: function parameters.
    if (node.nodeType === 'YulFunctionDefinition') {
        if (Array.isArray(node.parameters)) {
            for (const param of node.parameters) {
                if (param && typeof param.name === 'string' && renamedMap.has(param.name)) {
                    param.name = renamedMap.get(param.name)!;
                }
            }
        }
        if (Array.isArray(node.returnVariables)) {
            for (const ret of node.returnVariables) {
                if (ret && typeof ret.name === 'string' && renamedMap.has(ret.name)) {
                    ret.name = renamedMap.get(ret.name)!;
                }
            }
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
function renameVariablesInOperations(
    operations: string,
    renamedMap: Map<string, string>
): string {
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

export class AssemblyShadowingUpgrader extends BaseASTUpgrader<InlineAssembly> {
    readonly name = 'assemblyShadowing';
    readonly description = 'Rename assembly variables that shadow outer scope declarations (0.5 → 0.6)';
    readonly sourceVersion = '0.5';
    readonly targetVersion = '0.6';

    isSupportedNode(node: ASTNode): node is InlineAssembly {
        if (!(node instanceof InlineAssembly)) {
            return false;
        }
        
        // Collect outer-scope variables.
        const outerVariables = collectOuterScopeVariables(node);
        
        if (outerVariables.size === 0) {
            return false;
        }
        
        // When the yul property is available.
        if (node.yul) {
            const shadowingVars = findShadowingVariables(node.yul, outerVariables);
            return shadowingVars.length > 0;
        }
        
        // Also check the operations string when present.
        if (node.operations) {
            const yulVarPattern = /\blet\s+(\w+)/g;
            let match;
            while ((match = yulVarPattern.exec(node.operations)) !== null) {
                const varName = match[1];
                if (outerVariables.has(varName)) {
                    return true;
                }
                // Check the prefix of dotted names.
                if (varName.includes('.')) {
                    const prefix = varName.split('.')[0];
                    if (outerVariables.has(prefix)) {
                        return true;
                    }
                }
            }
        }
        
        return false;
    }

    process(node: InlineAssembly, _context: ASTContext): void {
        // Collect outer-scope variables.
        const outerVariables = collectOuterScopeVariables(node);
        
        if (outerVariables.size === 0) {
            return;
        }
        
        // Build the rename map.
        const renamedMap = new Map<string, string>();
        
        // When the yul property is available.
        if (node.yul) {
            const shadowingVars = findShadowingVariables(node.yul, outerVariables);
            
            for (const varName of shadowingVars) {
            // Generate a new name that does not collide.
                let newName = '_' + varName;
                while (outerVariables.has(newName) || renamedMap.has(newName)) {
                    newName = '_' + newName;
                }
                renamedMap.set(varName, newName);
            }
            
            if (renamedMap.size > 0) {
                renameVariablesInYul(node.yul, renamedMap);
                
                console.log(`[AssemblyShadowing] Renamed ${renamedMap.size} shadowing variable(s)`);
                for (const [oldName, newName] of renamedMap) {
                    console.log(`   ${oldName} → ${newName}`);
                }
            }
        }
        
        // Also process the operations string when present.
        if (node.operations && renamedMap.size > 0) {
            node.operations = renameVariablesInOperations(node.operations, renamedMap);
        } else if (node.operations && !node.yul) {
            // When only operations is available and yul is not.
            const yulVarPattern = /\blet\s+(\w+)/g;
            let match;
            const varsToRename: string[] = [];
            
            while ((match = yulVarPattern.exec(node.operations)) !== null) {
                const varName = match[1];
                if (outerVariables.has(varName)) {
                    varsToRename.push(varName);
                }
                if (varName.includes('.')) {
                    const prefix = varName.split('.')[0];
                    if (outerVariables.has(prefix)) {
                        varsToRename.push(varName);
                    }
                }
            }
            
            for (const varName of varsToRename) {
                let newName = '_' + varName;
                while (outerVariables.has(newName)) {
                    newName = '_' + newName;
                }
                renamedMap.set(varName, newName);
            }
            
            if (renamedMap.size > 0) {
                node.operations = renameVariablesInOperations(node.operations, renamedMap);
                console.log(`[AssemblyShadowing] Renamed ${renamedMap.size} shadowing variable(s) in operations`);
            }
        }
    }
}
