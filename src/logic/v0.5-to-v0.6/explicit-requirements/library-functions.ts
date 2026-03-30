/**
 * Library Function Implementation Upgrader
 * 
 * Starting with Solidity 0.6.0, libraries must implement all functions.
 * They can no longer contain unimplemented functions, except that internal
 * functions were already not allowed to be unimplemented.
 * 
 * Conversion rules:
 * - Before 0.6.0, libraries could contain unimplemented functions, such as references to external functions
 * - Starting with 0.6.0, libraries must implement all functions
 * 
 * Conversion strategy:
 * 1. Remove unimplemented functions if they are unused
 * 2. If they are used, create an interface and rewrite the calls through that interface
 * 
 * Example:
 *   // Before (0.5.x)
 *   library MyLib {
 *       function foo(uint x) external returns (uint);  // unimplemented
 *       function bar(uint x) internal pure returns (uint) {
 *           return x * 2;
 *       }
 *   }
 *   
 *   contract User {
 *       using MyLib for uint;
 *       function test() public {
 *           MyLib.foo(1);  // used
 *       }
 *   }
 *   
 *   // After (0.6.x)
 *   interface IMyLibExternal {
 *       function foo(uint x) external returns (uint);
 *   }
 *   
 *   library MyLib {
 *       function bar(uint x) internal pure returns (uint) {
 *           return x * 2;
 *       }
 *   }
 *   
 *   contract User {
 *       IMyLibExternal public myLibExternal;
 *       function test() public {
 *           myLibExternal.foo(1);  // through the interface
 *       }
 *   }
 * 
 * Notes:
 * - Only unimplemented external/public functions are targeted
 * - Usage detection depends on reference resolution
 */
import {
    ASTNode,
    ASTContext,
    ContractDefinition,
    ContractKind,
    FunctionDefinition,
    FunctionVisibility,
    FunctionKind,
    SourceUnit,
    Identifier,
    MemberAccess,
    FunctionCall
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Information about unimplemented functions in a library.
 */
interface UnimplementedFunction {
    func: FunctionDefinition;
    library: ContractDefinition;
    usages: ASTNode[];
    isUsed: boolean;
}

/**
 * Determine whether a library contains unimplemented functions.
 */
function isLibraryWithUnimplementedFunctions(node: ASTNode): node is ContractDefinition {
    if (!(node instanceof ContractDefinition)) {
        return false;
    }
    
    // Ignore non-library contracts.
    if (node.kind !== ContractKind.Library) {
        return false;
    }
    
    // Check for unimplemented functions.
    for (const func of node.vFunctions) {
        if (!func.vBody && func.implemented === false) {
            // Internal functions were never allowed to be unimplemented.
            if (func.visibility !== FunctionVisibility.Internal) {
                return true;
            }
        }
    }
    
    return false;
}

/**
 * Library Function Implementation Upgrader
 * 
 * Handles unimplemented functions inside libraries:
 * - If unused, remove them
 * - If used, create an interface and rewrite the call sites
 */
export class LibraryFunctionsUpgrader extends BaseASTUpgrader<ContractDefinition> {
    readonly name = 'libraryFunctions';
    readonly description = 'Handle unimplemented functions in libraries (0.5 → 0.6)';
    readonly sourceVersion = '0.5';
    readonly targetVersion = '0.6';

    // Track libraries that have already been processed.
    private processedLibraries = new Set<number>();
    
    // Store generated interface metadata.
    private generatedInterfaces = new Map<string, ContractDefinition>();

    /**
     * Determine whether this upgrader can process the node.
     */
    isSupportedNode(node: ASTNode): node is ContractDefinition {
        return isLibraryWithUnimplementedFunctions(node);
    }

    /**
     * Process the node.
     */
    process(node: ContractDefinition, context: ASTContext): void {
        if (!this.isSupportedNode(node)) {
            return;
        }

        // Skip nodes that have already been processed.
        if (this.processedLibraries.has(node.id)) {
            return;
        }
        this.processedLibraries.add(node.id);

        const library = node;
        const unimplementedFuncs = this.findUnimplementedFunctions(library);
        
        if (unimplementedFuncs.length === 0) {
            return;
        }

        console.log(`[LibraryFunctions] Processing library '${library.name}' with ${unimplementedFuncs.length} unimplemented function(s)`);

        // Get the SourceUnit.
        const sourceUnit = this.getSourceUnit(library);
        
        // Process each unimplemented function.
        const usedFunctions: UnimplementedFunction[] = [];
        const unusedFunctions: UnimplementedFunction[] = [];

        for (const funcInfo of unimplementedFuncs) {
            // Detect usages.
            funcInfo.usages = this.findUsages(funcInfo.func, sourceUnit, context);
            funcInfo.isUsed = funcInfo.usages.length > 0;

            if (funcInfo.isUsed) {
                usedFunctions.push(funcInfo);
                console.log(`   - ${funcInfo.func.name}: USED (${funcInfo.usages.length} usage(s)) → will create interface`);
            } else {
                unusedFunctions.push(funcInfo);
                console.log(`   - ${funcInfo.func.name}: NOT USED → will be removed`);
            }
        }

        // Remove unused functions.
        for (const funcInfo of unusedFunctions) {
            this.removeFunction(funcInfo.func, library, context);
        }

        // If any used functions remain, create an interface.
        if (usedFunctions.length > 0) {
            this.createInterfaceAndUpdateUsages(library, usedFunctions, sourceUnit, context);
        }
    }

    /**
     * Find unimplemented functions inside a library.
     */
    private findUnimplementedFunctions(library: ContractDefinition): UnimplementedFunction[] {
        const result: UnimplementedFunction[] = [];

        for (const func of library.vFunctions) {
            // Unimplemented functions that are not internal.
            if (!func.vBody && func.implemented === false) {
                if (func.visibility !== FunctionVisibility.Internal) {
                    result.push({
                        func,
                        library,
                        usages: [],
                        isUsed: false
                    });
                }
            }
        }

        return result;
    }

    /**
     * Find usages of a function.
     */
    private findUsages(func: FunctionDefinition, sourceUnit: SourceUnit | null, context: ASTContext): ASTNode[] {
        const usages: ASTNode[] = [];
        
        if (!sourceUnit) {
            return usages;
        }

        const funcName = func.name;
        const libraryName = (func.parent as ContractDefinition)?.name;

        // Walk all nodes in the SourceUnit.
        this.walkNodes(sourceUnit, (node) => {
            // MemberAccess: Library.func().
            if (node instanceof MemberAccess) {
                if (node.memberName === funcName) {
                    // Check whether the left-hand side is the library identifier.
                    if (node.vExpression instanceof Identifier) {
                        if (node.vExpression.name === libraryName) {
                            usages.push(node);
                        }
                    }
                }
            }
            
            // FunctionCall where referencedDeclaration matches func.id.
            if (node instanceof FunctionCall) {
                const expr = node.vExpression;
                if (expr instanceof MemberAccess && expr.referencedDeclaration === func.id) {
                    usages.push(node);
                } else if (expr instanceof Identifier && expr.referencedDeclaration === func.id) {
                    usages.push(node);
                }
            }
        });

        return usages;
    }

    /**
     * Walk a node tree.
     */
    private walkNodes(node: ASTNode, callback: (node: ASTNode) => void): void {
        callback(node);
        
        for (const child of node.children) {
            this.walkNodes(child, callback);
        }
    }

    /**
     * Get the containing SourceUnit.
     */
    private getSourceUnit(node: ASTNode): SourceUnit | null {
        let current: ASTNode | undefined = node;
        while (current) {
            if (current instanceof SourceUnit) {
                return current;
            }
            current = current.parent;
        }
        return null;
    }

    /**
     * Remove a function.
     */
    private removeFunction(func: FunctionDefinition, library: ContractDefinition, context: ASTContext): void {
        // Remove it from vFunctions.
        const funcIndex = library.vFunctions.indexOf(func);
        if (funcIndex !== -1) {
            // Direct removal is difficult, so add a marker to the function.
            // restore.ts will use this marker to emit it as removed/commented out.
            (func as any)._removed = true;
            (func as any)._removalReason = 'Unimplemented library function not used anywhere';
            
            console.log(`   [LibraryFunctions] Marked '${func.name}' for removal`);
        }
    }

    /**
     * Create an interface and update usages.
     */
    private createInterfaceAndUpdateUsages(
        library: ContractDefinition,
        usedFunctions: UnimplementedFunction[],
        sourceUnit: SourceUnit | null,
        context: ASTContext
    ): void {
        if (!sourceUnit) {
            console.warn(`[LibraryFunctions] Cannot find SourceUnit for library '${library.name}'`);
            return;
        }

        // Generate the interface name.
        const interfaceName = `I${library.name}External`;

        // Skip if it already exists.
        if (this.generatedInterfaces.has(interfaceName)) {
            return;
        }

        let nextId = (context as any).lastId ? (context as any).lastId + 1 : 100000;
        const getNextId = () => nextId++;

        // Build interface stub metadata.
        // Creating the full interface in the AST is complex, so record metadata
        // here and generate it later in restore.ts.
        const interfaceInfo = {
            name: interfaceName,
            functions: usedFunctions.map(f => ({
                name: f.func.name,
                visibility: 'external',
                stateMutability: f.func.stateMutability,
                parameters: f.func.vParameters.vParameters.map(p => ({
                    name: p.name,
                    type: p.typeString
                })),
                returnParameters: f.func.vReturnParameters.vParameters.map(p => ({
                    name: p.name,
                    type: p.typeString
                }))
            })),
            originalLibrary: library.name
        };

        // Attach metadata to the SourceUnit.
        if (!(sourceUnit as any)._generatedInterfaces) {
            (sourceUnit as any)._generatedInterfaces = [];
        }
        (sourceUnit as any)._generatedInterfaces.push(interfaceInfo);

        console.log(`   [LibraryFunctions] Generated interface info '${interfaceName}' with ${usedFunctions.length} function(s)`);

        // Update usages by marking them in metadata.
        for (const funcInfo of usedFunctions) {
            for (const usage of funcInfo.usages) {
            // Add a marker to the usage site.
                (usage as any)._convertToInterface = {
                    interfaceName,
                    functionName: funcInfo.func.name,
                    originalLibrary: library.name
                };
                
                console.log(`   [LibraryFunctions] Marked usage of '${funcInfo.func.name}' for interface conversion`);
            }

            // Also mark the original function as removed.
            (funcInfo.func as any)._removed = true;
            (funcInfo.func as any)._removalReason = `Moved to interface ${interfaceName}`;
            (funcInfo.func as any)._movedToInterface = interfaceName;
        }

        this.generatedInterfaces.set(interfaceName, library);
        (context as any).lastId = nextId;
    }
}

// Default export
export default LibraryFunctionsUpgrader;
