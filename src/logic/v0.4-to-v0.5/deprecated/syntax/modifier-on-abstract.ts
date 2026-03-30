/**
 * ModifierOnAbstractUpgrader - move modifiers off functions without an implementation
 * 
 * Solidity 0.5 no longer allows modifiers on functions without a body,
 * including abstract and interface functions. This upgrader removes modifiers
 * from the parent declaration and adds them to the child implementation.
 * 
 * Breaking change excerpt:
 *   Modifiers are no longer allowed on functions without an implementation.
 * 
 * Before:
 *   // Parent (abstract)
 *   function foo() public onlyOwner;
 *   
 *   // Child
 *   function foo() public { ... }
 * 
 * After:
 *   // Parent (abstract)
 *   function foo() public;
 *   
 *   // Child
 *   function foo() public onlyOwner { ... }
 * 
 * Processing steps:
 * 1. Scan all contracts and find functions without an implementation (`vBody` is null)
 * 2. Record the modifiers attached to those functions
 * 3. Follow inheritance and find child contracts that implement the same signature
 * 4. Remove the modifiers from the parent and add them to the matching child function
 * 
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTContext,
    ASTNode,
    ContractDefinition,
    FunctionDefinition,
    ModifierInvocation,
    ModifierInvocationKind,
    Identifier,
    IdentifierPath
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Build a function signature from the name and parameter types.
 * Overloads are taken into account.
 */
function getFunctionSignature(func: FunctionDefinition): string {
    const paramTypes = func.vParameters.vParameters
        .map(p => p.typeString || p.vType?.typeString || 'unknown')
        .join(',');
    return `${func.name}(${paramTypes})`;
}

/**
 * Get the direct base contracts of a contract.
 */
function getBaseContracts(contract: ContractDefinition, context: ASTContext): ContractDefinition[] {
    const bases: ContractDefinition[] = [];
    
    for (const baseSpec of contract.vInheritanceSpecifiers) {
        const baseRef = baseSpec.vBaseType;
        if (baseRef && baseRef.referencedDeclaration !== undefined) {
            try {
                const baseContract = context.locate(baseRef.referencedDeclaration);
                if (baseContract instanceof ContractDefinition) {
                    bases.push(baseContract);
                }
            } catch {
                // Ignore bases that cannot be resolved.
            }
        }
    }
    
    return bases;
}

/**
 * Recursively collect all ancestor contracts.
 */
function getAllAncestors(contract: ContractDefinition, context: ASTContext): ContractDefinition[] {
    const ancestors: ContractDefinition[] = [];
    const visited = new Set<number>();
    
    function collect(c: ContractDefinition) {
        for (const base of getBaseContracts(c, context)) {
            if (!visited.has(base.id)) {
                visited.add(base.id);
                ancestors.push(base);
                collect(base);
            }
        }
    }
    
    collect(contract);
    return ancestors;
}

/**
 * Modifier information collected from an abstract function.
 */
interface AbstractFunctionModifiers {
    /** Abstract function definition */
    abstractFunction: FunctionDefinition;
    /** List of modifier invocations */
    modifiers: ModifierInvocation[];
    /** Function signature */
    signature: string;
    /** Parent contract ID */
    contractId: number;
}

/**
 * Mapping between implementation functions and the abstract functions they match.
 */
interface ModifierTransferInfo {
    /** Implementation function -> modifiers to add */
    implementationsToAddModifiers: Map<FunctionDefinition, ModifierInvocation[]>;
    /** Abstract function -> modifiers to remove */
    abstractsToRemoveModifiers: Set<FunctionDefinition>;
}

/**
 * Collect modifiers from functions without a body and map them to implementations.
 */
function collectModifierTransferInfo(
    contracts: ContractDefinition[],
    context: ASTContext
): ModifierTransferInfo {
    // Collect modifier information from abstract functions.
    const abstractFunctionsWithModifiers: AbstractFunctionModifiers[] = [];
    
    for (const contract of contracts) {
        for (const func of contract.vFunctions) {
            // Functions without a body that still carry modifiers.
            if (!func.vBody && func.vModifiers.length > 0) {
                // Base constructor specifiers are handled by a different upgrader.
                const nonBaseModifiers = func.vModifiers.filter(
                    mod => !isBaseConstructorCall(mod, contracts)
                );
                
                if (nonBaseModifiers.length > 0) {
                    abstractFunctionsWithModifiers.push({
                        abstractFunction: func,
                        modifiers: nonBaseModifiers,
                        signature: getFunctionSignature(func),
                        contractId: contract.id
                    });
                }
            }
        }
    }
    
    // Build the modifier transfer mapping for implementation functions.
    const implementationsToAddModifiers = new Map<FunctionDefinition, ModifierInvocation[]>();
    const abstractsToRemoveModifiers = new Set<FunctionDefinition>();
    
    // In Solidity 0.5, modifiers must be removed from all functions without a body.
    for (const abstractInfo of abstractFunctionsWithModifiers) {
        abstractsToRemoveModifiers.add(abstractInfo.abstractFunction);
    }
    
    // Move modifiers to child implementations when a matching override exists.
    for (const contract of contracts) {
        // Collect ancestors of the current contract.
        const ancestors = getAllAncestors(contract, context);
        const ancestorIds = new Set(ancestors.map(a => a.id));
        
        for (const func of contract.vFunctions) {
            // Only consider functions that do have an implementation.
            if (!func.vBody) {
                continue;
            }
            
            const sig = getFunctionSignature(func);
            
            // Check whether this function implements an abstract ancestor declaration.
            for (const abstractInfo of abstractFunctionsWithModifiers) {
                // The signature must match an abstract function declared in an ancestor.
                if (ancestorIds.has(abstractInfo.contractId) && abstractInfo.signature === sig) {
                    // Record modifiers that should be added to this implementation.
                    const existing = implementationsToAddModifiers.get(func) || [];
                    
                    // Avoid re-adding modifiers that already exist.
                    const existingNames = new Set(
                        func.vModifiers.map(m => getModifierName(m))
                    );
                    const toAdd = abstractInfo.modifiers.filter(
                        m => !existingNames.has(getModifierName(m))
                    );
                    
                    if (toAdd.length > 0) {
                        implementationsToAddModifiers.set(func, [...existing, ...toAdd]);
                    }
                }
            }
        }
    }
    
    return { implementationsToAddModifiers, abstractsToRemoveModifiers };
}

/**
 * Check whether a ModifierInvocation is actually a base constructor specifier.
 */
function isBaseConstructorCall(mod: ModifierInvocation, contracts: ContractDefinition[]): boolean {
    // Explicit base constructor specifier.
    if (mod.kind === ModifierInvocationKind.BaseConstructorSpecifier) {
        return true;
    }
    
    // Also treat names that match a contract name as base constructor calls.
    const modName = getModifierName(mod);
    if (modName) {
        for (const contract of contracts) {
            if (contract.name === modName) {
                return true;
            }
        }
    }
    
    return false;
}

/**
 * Extract the modifier name from a ModifierInvocation.
 */
function getModifierName(mod: ModifierInvocation): string | null {
    const modName = mod.vModifierName;
    if (!modName) {
        return null;
    }
    
    if (modName instanceof Identifier) {
        return modName.name;
    }
    if (modName instanceof IdentifierPath) {
        return modName.name;
    }
    if ((modName as any).name) {
        return (modName as any).name;
    }
    if ((modName as any).namePath) {
        return (modName as any).namePath;
    }
    
    return null;
}

/**
 * Clone a ModifierInvocation.
 */
function cloneModifierInvocation(
    mod: ModifierInvocation,
    nextId: () => number
): ModifierInvocation {
    // Clone arguments by reusing the original references for now.
    const args = mod.vArguments.map(arg => arg);
    
    // Create a new ModifierInvocation and clone vModifierName.
    let newModifierName: Identifier | IdentifierPath;
    const origName = mod.vModifierName;
    
    if (origName instanceof Identifier) {
        // Identifier(id, src, typeString, typeIdentifier, name, referencedDeclaration)
        newModifierName = new Identifier(
            nextId(),
            origName.src,
            origName.typeString,
            (origName as any).typeIdentifier || undefined,
            origName.name,
            origName.referencedDeclaration
        );
    } else if (origName instanceof IdentifierPath) {
        newModifierName = new IdentifierPath(
            nextId(),
            origName.src,
            origName.name,
            origName.referencedDeclaration
        );
    } else {
        // Fallback: reuse the original object.
        newModifierName = origName;
    }
    
    const newMod = new ModifierInvocation(
        nextId(),
        mod.src,
        newModifierName,
        args,
        mod.kind
    );
    
    return newMod;
}

export class ModifierOnAbstractUpgrader extends BaseASTUpgrader<FunctionDefinition> {
    readonly name = 'ModifierOnAbstractUpgrader';
    readonly description = 'Remove modifiers from functions without implementations and move them to implementation functions';

    // Cache modifier transfer information.
    private transferInfo: ModifierTransferInfo | null = null;
    private lastContextId: number = -1;
    private nextIdCounter: number = 0;

    isSupportedNode(node: ASTNode): node is FunctionDefinition {
        return node instanceof FunctionDefinition;
    }

    process(node: FunctionDefinition, context: ASTContext): void {
        // Collect modifier transfer information only once.
        if (this.transferInfo === null || this.lastContextId !== context.id) {
            const contracts = Array.from(context.nodes).filter(
                (n): n is ContractDefinition => n instanceof ContractDefinition
            );
            this.transferInfo = collectModifierTransferInfo(contracts, context);
            this.lastContextId = context.id;
            this.nextIdCounter = context.lastId + 1;
        }

        // Remove modifiers if this is an abstract function that should lose them.
        if (this.transferInfo.abstractsToRemoveModifiers.has(node)) {
            this.removeNonBaseModifiers(node);
        }

        // Add modifiers if this is an implementation function that should receive them.
        const modifiersToAdd = this.transferInfo.implementationsToAddModifiers.get(node);
        if (modifiersToAdd && modifiersToAdd.length > 0) {
            this.addModifiers(node, modifiersToAdd, context);
        }
    }

    /**
        * Remove all modifiers from an abstract function except base-constructor calls.
     */
    private removeNonBaseModifiers(func: FunctionDefinition): void {
        const modifiers = func.vModifiers;
        const toKeep: ModifierInvocation[] = [];
        
        // Collect contract names for base-constructor detection.
        const parent = func.parent;
        let contractNames = new Set<string>();
        if (parent instanceof ContractDefinition) {
            // Collect inherited contract names.
            for (const spec of parent.vInheritanceSpecifiers) {
                const baseType = spec.vBaseType;
                if (baseType) {
                    const baseName = (baseType as any).name || (baseType as any).namePath || (baseType as any).path;
                    if (baseName) {
                        contractNames.add(baseName);
                    }
                }
            }
        }
        
        for (const mod of modifiers) {
            // Keep explicit base-constructor invocations.
            if (mod.kind === ModifierInvocationKind.BaseConstructorSpecifier) {
                toKeep.push(mod);
                continue;
            }
            
            const modName = getModifierName(mod);
            if (modName && contractNames.has(modName)) {
                // A name matching a contract name is treated as a base-constructor call.
                toKeep.push(mod);
            }
            // All other modifiers are removed.
        }
        
        // Update vModifiers.
        (func as any).vModifiers = toKeep;
    }

    /**
     * Add modifiers to an implementation function.
     */
    private addModifiers(
        func: FunctionDefinition,
        modifiersToAdd: ModifierInvocation[],
        context: ASTContext
    ): void {
        const existingNames = new Set(
            func.vModifiers.map(m => getModifierName(m))
        );
        
        const nextId = () => this.nextIdCounter++;
        
        for (const mod of modifiersToAdd) {
            const modName = getModifierName(mod);
            // Add the modifier only if no modifier with the same name already exists.
            if (modName && !existingNames.has(modName)) {
                const cloned = cloneModifierInvocation(mod, nextId);
                (func.vModifiers as any).push(cloned);
                existingNames.add(modName);
            }
        }
    }
}
