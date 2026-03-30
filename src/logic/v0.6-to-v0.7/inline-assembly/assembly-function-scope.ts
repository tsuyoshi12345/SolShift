/**
 * AssemblyFunctionScopeUpgrader
 * 
 * v0.6 -> v0.7: disallow access to Solidity variables from inline assembly functions
 * 
 * Starting with Solidity 0.7.0, inline assembly functions may not access
 * outer Solidity local variables. In particular, if an assembly function's
 * return variables or parameters use the same names as Solidity variables,
 * the compiler raises DeclarationError because of the name collision.
 * 
 * Example:
 *   // Before (0.6.x) - compiles
 *   function foo() external {
 *       uint256 res;
 *       assembly {
 *           function helper() -> res {
 *               res := 42
 *           }
 *           res := helper()
 *       }
 *   }
 *   
 *   // After (0.7.x) - rename inside the assembly function to _res
 *   function foo() external {
 *       uint256 res;
 *       assembly {
 *           function helper() -> _res {
 *               _res := 42
 *           }
 *           res := helper()
 *       }
 *   }
 * 
 * Note: references to Solidity variables in top-level assembly code are not
 * renamed, because they are still allowed in 0.7.
 * 
 * Reference: https://docs.soliditylang.org/en/v0.7.0/070-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    InlineAssembly,
    FunctionDefinition,
    ContractDefinition,
    VariableDeclaration,
    SourceUnit
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

// Generic Yul node type
interface YulNode {
    nodeType: string;
    name?: string;
    [key: string]: any;
}

/**
 * Collect Solidity variable names from outer scopes.
 */
function collectOuterSolidityVariables(node: ASTNode): Set<string> {
    const variables = new Set<string>();
    let current: any = node.parent;

    while (current) {
        // FunctionDefinition: parameters + return values.
        if (current instanceof FunctionDefinition || 
            (current.vParameters && typeof current.vParameters === 'object')) {
            if (current.vParameters?.vParameters) {
                for (const param of current.vParameters.vParameters) {
                    if (param?.name) variables.add(param.name);
                }
            }
            if (current.vReturnParameters?.vParameters) {
                for (const ret of current.vReturnParameters.vParameters) {
                    if (ret?.name) variables.add(ret.name);
                }
            }
        }

        // ContractDefinition: state variables.
        if (current instanceof ContractDefinition || Array.isArray(current.vStateVariables)) {
            if (current.vStateVariables) {
                for (const sv of current.vStateVariables) {
                    if (sv?.name) variables.add(sv.name);
                }
            }
        }

        // Recursively collect VariableDeclaration nodes via getChildrenBySelector.
        // This handles nesting such as Block > VariableDeclarationStatement > VariableDeclaration.
        if (typeof current.getChildrenBySelector === 'function') {
            try {
                const varDecls = current.getChildrenBySelector(
                    (child: any) => child instanceof VariableDeclaration
                );
                for (const vd of varDecls) {
                    if (vd.name) variables.add(vd.name);
                }
            } catch (_) {
                // Fallback: scan direct children.
            }
        }

        current = current.parent;
    }
    return variables;
}

/**
 * Collect YulFunctionDefinition nodes from the Yul AST as direct children.
 * Nested functions are excluded here; recursive processing of each function
 * body happens during process().
 */
function findYulFunctionDefinitions(yulBlock: YulNode): YulNode[] {
    const results: YulNode[] = [];
    if (!yulBlock) return results;

    const statements = yulBlock.statements;
    if (!Array.isArray(statements)) return results;

    for (const stmt of statements) {
        if (stmt?.nodeType === 'YulFunctionDefinition') {
            results.push(stmt);
        }
        // Also look for function definitions inside nested blocks.
        if (stmt?.nodeType === 'YulBlock') {
            results.push(...findYulFunctionDefinitions(stmt));
        }
    }
    return results;
}

/**
 * Detect parameters and return variables of a YulFunctionDefinition that
 * collide with Solidity variables.
 */
function findConflictingNames(
    funcDef: YulNode,
    outerVars: Set<string>
): string[] {
    const conflicting: string[] = [];

    for (const param of (funcDef.parameters || [])) {
        if (param?.name && outerVars.has(param.name)) {
            conflicting.push(param.name);
        }
    }
    for (const ret of (funcDef.returnVariables || [])) {
        if (ret?.name && outerVars.has(ret.name)) {
            conflicting.push(ret.name);
        }
    }
    return conflicting;
}

/**
 * Rename variables only within a YulFunctionDefinition.
 * This includes parameters, return variables, and all references in the body.
 */
function renameInsideYulFunction(funcDef: YulNode, renameMap: Map<string, string>): void {
    // 1. Rename parameters.
    for (const param of (funcDef.parameters || [])) {
        if (param?.name && renameMap.has(param.name)) {
            param.name = renameMap.get(param.name)!;
        }
    }

    // 2. Rename return variables.
    for (const ret of (funcDef.returnVariables || [])) {
        if (ret?.name && renameMap.has(ret.name)) {
            ret.name = renameMap.get(ret.name)!;
        }
    }

    // 3. Rename references in the function body recursively.
    if (funcDef.body) {
        renameReferencesInYulNode(funcDef.body, renameMap);
    }
}

/**
 * Recursively rename YulIdentifier and YulTypedName references inside a Yul
 * node, including parameters and return variables of nested YulFunctionDefinition nodes.
 */
function renameReferencesInYulNode(node: YulNode, renameMap: Map<string, string>): void {
    if (!node || typeof node !== 'object') return;

    // YulIdentifier: variable references.
    if (node.nodeType === 'YulIdentifier' && typeof node.name === 'string') {
        if (renameMap.has(node.name)) {
            node.name = renameMap.get(node.name)!;
        }
    }

    // YulTypedName: the name part of variable declarations.
    if (node.nodeType === 'YulTypedName' && typeof node.name === 'string') {
        if (renameMap.has(node.name)) {
            node.name = renameMap.get(node.name)!;
        }
    }

    // YulVariableDeclaration: let declarations.
    if (node.nodeType === 'YulVariableDeclaration' && Array.isArray(node.variables)) {
        for (const v of node.variables) {
            if (v?.name && renameMap.has(v.name)) {
                v.name = renameMap.get(v.name)!;
            }
        }
    }

    // Recursively traverse child nodes.
    for (const key of Object.keys(node)) {
        if (key === 'src') continue;
        const value = node[key];
        if (Array.isArray(value)) {
            for (const item of value) {
                if (item && typeof item === 'object') {
                    renameReferencesInYulNode(item, renameMap);
                }
            }
        } else if (value && typeof value === 'object') {
            renameReferencesInYulNode(value, renameMap);
        }
    }
}

/**
 * Rename variable names inside assembly function definitions in the operations
 * string while respecting scope.
 */
function renameInOperations(operations: string, outerVars: Set<string>): string {
    // Assembly function definition pattern:
    //   function name(params) -> retVar { body }
    const funcPattern = /\bfunction\s+(\w+)\s*\(([^)]*)\)\s*(?:->\s*(\w+)\s*)?\{/g;
    let match: RegExpExecArray | null;
    const renames: Array<{start: number; end: number; oldName: string; newName: string}> = [];

    while ((match = funcPattern.exec(operations)) !== null) {
        const retVarName = match[3];
        if (retVarName && outerVars.has(retVarName)) {
            // Determine the function body range with brace matching.
            const bodyStart = match.index + match[0].length;
            const bodyEnd = findMatchingBrace(operations, bodyStart - 1);
            if (bodyEnd === -1) continue;

            const newName = generateUniqueName(retVarName, outerVars);
            renames.push({
                start: match.index,
                end: bodyEnd + 1,
                oldName: retVarName,
                newName
            });
        }

        // Check parameters.
        const paramStr = match[2];
        if (paramStr) {
            const params = paramStr.split(',').map(p => p.trim()).filter(Boolean);
            for (const param of params) {
                if (outerVars.has(param)) {
                    const bodyStart = match.index + match[0].length;
                    const bodyEnd = findMatchingBrace(operations, bodyStart - 1);
                    if (bodyEnd === -1) continue;

                    const newName = generateUniqueName(param, outerVars);
                    renames.push({
                        start: match.index,
                        end: bodyEnd + 1,
                        oldName: param,
                        newName
                    });
                }
            }
        }
    }

    if (renames.length === 0) return operations;

    // Apply renames only within each function scope.
    // Process from the back so offsets do not shift.
    let result = operations;
    // Group renames by function scope.
    const scopeMap = new Map<string, Map<string, string>>();
    for (const r of renames) {
        const key = `${r.start}:${r.end}`;
        if (!scopeMap.has(key)) scopeMap.set(key, new Map());
        scopeMap.get(key)!.set(r.oldName, r.newName);
    }

    // Apply in reverse order.
    const sortedScopes = [...scopeMap.entries()].sort((a, b) => {
        const [startA] = a[0].split(':').map(Number);
        const [startB] = b[0].split(':').map(Number);
        return startB - startA;
    });

    for (const [key, map] of sortedScopes) {
        const [start, end] = key.split(':').map(Number);
        let segment = result.substring(start, end);
        for (const [oldName, newName] of map) {
            const regex = new RegExp(`\\b${escapeRegExp(oldName)}\\b`, 'g');
            segment = segment.replace(regex, newName);
        }
        result = result.substring(0, start) + segment + result.substring(end);

        for (const [oldName, newName] of map) {
            console.log(`[AssemblyFunctionScope] operations: ${oldName} → ${newName}`);
        }
    }

    return result;
}

/**
 * Return the position of the matching closing brace.
 */
function findMatchingBrace(str: string, openPos: number): number {
    let depth = 0;
    for (let i = openPos; i < str.length; i++) {
        if (str[i] === '{') depth++;
        else if (str[i] === '}') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function generateUniqueName(name: string, existingNames: Set<string>): string {
    let newName = '_' + name;
    while (existingNames.has(newName)) {
        newName = '_' + newName;
    }
    return newName;
}

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}


export class AssemblyFunctionScopeUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'assemblyFunctionScope';
    readonly description = 'Rename assembly function params/returns that conflict with Solidity local variables (0.6 → 0.7)';

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, _context: ASTContext): void {
        const allNodes = sourceUnit.getChildrenBySelector(() => true);

        for (const node of allNodes) {
            if (node instanceof InlineAssembly) {
                this.processInlineAssembly(node);
            }
        }
    }

    private processInlineAssembly(node: InlineAssembly): void {
        const outerVars = collectOuterSolidityVariables(node);
        if (outerVars.size === 0) return;

        const rawNode = node as any;

        // Yul AST: node.yul (the InlineAssembly property used by solc-typed-ast).
        const yulAst: YulNode | undefined = (node as any).yul;
        if (yulAst) {
            this.processYulAst(yulAst, outerVars);
        }

        // When an operations string is available.
        if (rawNode.operations && typeof rawNode.operations === 'string') {
            rawNode.operations = renameInOperations(rawNode.operations, outerVars);
        }
    }

    private processYulAst(yulBlock: YulNode, outerVars: Set<string>): void {
        const funcDefs = findYulFunctionDefinitions(yulBlock);

        for (const funcDef of funcDefs) {
            const conflicting = findConflictingNames(funcDef, outerVars);
            if (conflicting.length === 0) continue;

            const renameMap = new Map<string, string>();
            const allNames = new Set([...outerVars]);

            for (const name of conflicting) {
                const newName = generateUniqueName(name, allNames);
                renameMap.set(name, newName);
                allNames.add(newName);
            }

            renameInsideYulFunction(funcDef, renameMap);

            for (const [oldName, newName] of renameMap) {
                console.log(`[AssemblyFunctionScope] ${funcDef.name || '(anonymous)'}: ${oldName} → ${newName}`);
            }
        }
    }
}
