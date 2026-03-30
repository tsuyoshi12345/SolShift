/**
 * ConstructorVisibilityUpgrader
 * 
 * v0.6 -> v0.7: constructor visibility removal
 * 
 * Starting with Solidity 0.7.0, constructors no longer need visibility
 * specifiers such as public or internal. Use the abstract keyword instead
 * when a contract should not be instantiable.
 * 
 * Conversion rules:
 * 1. constructor() public { } -> constructor() { }
 *    - Simply remove public visibility
 * 
 * 2. constructor() internal { } -> abstract contract + constructor() { }
 *    - Remove internal visibility
 *    - Add the abstract keyword to the parent contract
 * 
 * Conversion algorithm:
 * 1. Find FunctionDefinition nodes whose kind is "constructor"
 * 2. Check the visibility property
 * 3. Remove visibility, or set it to the internal/public default value used by the AST
 * 4. If visibility is internal, set abstract = true on the parent ContractDefinition
 * 
 * Example:
 *   // Before (0.6.x)
 *   contract Token {
 *       constructor() public { }
 *   }
 *   
 *   contract AbstractToken {
 *       constructor() internal { }
 *   }
 *   
 *   // After (0.7.x)
 *   contract Token {
 *       constructor() { }
 *   }
 *   
 *   abstract contract AbstractToken {
 *       constructor() { }
 *   }
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    ContractKind,
    FunctionDefinition,
    FunctionVisibility
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Information about constructor conversion.
 */
export interface ConstructorVisibilityChange {
    /** Contract name. */
    contractName: string;
    /** Original visibility. */
    originalVisibility: string;
    /** Whether abstract was added. */
    addedAbstract: boolean;
}

/**
 * Result of constructor visibility conversion.
 */
export interface ConstructorVisibilityResult {
    /** Number of converted constructors. */
    totalChanged: number;
    /** Number of constructors converted from public. */
    publicRemoved: number;
    /** Number of constructors converted from internal, with abstract added. */
    internalToAbstract: number;
    /** Conversion details. */
    changes: ConstructorVisibilityChange[];
}

/**
 * Constructor visibility upgrader.
 * 
 * Removes constructor visibility and adds abstract when needed.
 */
export class ConstructorVisibilityUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'ConstructorVisibilityUpgrader';
    readonly description = 'Remove constructor visibility and add abstract for internal constructors';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    // Conversion result
    private result: ConstructorVisibilityResult = {
        totalChanged: 0,
        publicRemoved: 0,
        internalToAbstract: 0,
        changes: []
    };

    /**
     * Only SourceUnit nodes are supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process the SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Reset the result.
        this.result = {
            totalChanged: 0,
            publicRemoved: 0,
            internalToAbstract: 0,
            changes: []
        };

        // Get all contract definitions.
        const contracts = sourceUnit.getChildrenBySelector(
            node => node instanceof ContractDefinition
        ) as ContractDefinition[];

        for (const contract of contracts) {
            this.processContract(contract, context);
        }
    }

    /**
     * Process a contract.
     */
    private processContract(contract: ContractDefinition, context: ASTContext): void {
        // Libraries and interfaces are out of scope.
        if (contract.kind === ContractKind.Library || contract.kind === ContractKind.Interface) {
            return;
        }

        // Find the constructor.
        const constructor = this.findConstructor(contract);
        if (!constructor) {
            return;
        }

        // Check visibility.
        const visibility = constructor.visibility;
        
        // Only public and internal are handled.
        if (visibility !== FunctionVisibility.Public && visibility !== FunctionVisibility.Internal) {
            return;
        }

        // Record the original visibility.
        const originalVisibility = visibility;

        // Mark the contract as abstract for internal constructors.
        if (visibility === FunctionVisibility.Internal) {
            this.makeContractAbstract(contract);
            this.result.internalToAbstract++;
        } else {
            this.result.publicRemoved++;
        }

        // Change visibility to internal, which acts as the 0.7.0+ default in
        // this AST representation.
        // solc-typed-ast cannot fully remove visibility, so setting internal
        // causes the writer to omit constructor visibility on output.
        this.removeConstructorVisibility(constructor);

        // Record the result.
        this.result.totalChanged++;
        this.result.changes.push({
            contractName: contract.name,
            originalVisibility: originalVisibility,
            addedAbstract: visibility === FunctionVisibility.Internal
        });

        console.log(
            `[APPLIED] ConstructorVisibilityUpgrader: ${contract.name} - ` +
            `removed '${originalVisibility}' visibility from constructor` +
            (visibility === FunctionVisibility.Internal ? ' and added abstract' : '')
        );
    }

    /**
     * Find the constructor inside a contract.
     */
    private findConstructor(contract: ContractDefinition): FunctionDefinition | undefined {
        for (const func of contract.vFunctions) {
            if (func.kind === 'constructor' || func.isConstructor) {
                return func;
            }
        }
        return undefined;
    }

    /**
     * Mark the contract as abstract.
     */
    private makeContractAbstract(contract: ContractDefinition): void {
        // Do nothing if it is already abstract.
        if (contract.abstract) {
            return;
        }

        // Set the abstract flag.
        (contract as any).abstract = true;
        console.log(`[APPLIED] ConstructorVisibilityUpgrader: Made contract '${contract.name}' abstract`);
    }

    /**
     * Remove constructor visibility.
     * 
     * The solc-typed-ast ASTWriter does not print constructor visibility when
     * it is set to internal, so setting it to internal effectively removes it.
     */
    private removeConstructorVisibility(constructor: FunctionDefinition): void {
        // Set visibility to internal.
        // In 0.7.0+, constructor visibility is not printed, so this has the
        // same effect as removing it.
        (constructor as any).visibility = FunctionVisibility.Internal;
    }

    /**
     * Get the conversion result.
     */
    getResult(): ConstructorVisibilityResult {
        return { ...this.result };
    }
}

// =============================================================================
// Utility functions
// =============================================================================

/**
 * Check whether a constructor needs visibility removal.
 */
export function needsVisibilityRemoval(func: FunctionDefinition): boolean {
    // Ignore non-constructors.
    if (func.kind !== 'constructor' && !func.isConstructor) {
        return false;
    }

    // Only public and internal are in scope.
    // undefined means nothing was specified, so it is ignored.
    const visibility = func.visibility;
    if (visibility === undefined || visibility === null) {
        return false;
    }
    return visibility === FunctionVisibility.Public || visibility === FunctionVisibility.Internal;
}

/**
 * Check whether a contract has an internal constructor.
 */
export function hasInternalConstructor(contract: ContractDefinition): boolean {
    for (const func of contract.vFunctions) {
        if ((func.kind === 'constructor' || func.isConstructor) && 
            func.visibility === FunctionVisibility.Internal) {
            return true;
        }
    }
    return false;
}

/**
 * Check whether a contract needs abstract.
 * This applies to contracts with internal constructors.
 */
export function needsAbstractForConstructor(contract: ContractDefinition): boolean {
    // Nothing to do if it is already abstract.
    if (contract.abstract) {
        return false;
    }

    // Libraries and interfaces are out of scope.
    if (contract.kind === ContractKind.Library || contract.kind === ContractKind.Interface) {
        return false;
    }

    return hasInternalConstructor(contract);
}

/**
 * Get constructor visibility conversion information from a SourceUnit.
 */
export function analyzeConstructorVisibility(sourceUnit: SourceUnit): ConstructorVisibilityResult {
    const result: ConstructorVisibilityResult = {
        totalChanged: 0,
        publicRemoved: 0,
        internalToAbstract: 0,
        changes: []
    };

    const contracts = sourceUnit.getChildrenBySelector(
        node => node instanceof ContractDefinition
    ) as ContractDefinition[];

    for (const contract of contracts) {
        if (contract.kind === ContractKind.Library || contract.kind === ContractKind.Interface) {
            continue;
        }

        for (const func of contract.vFunctions) {
            if ((func.kind === 'constructor' || func.isConstructor) && needsVisibilityRemoval(func)) {
                const visibility = func.visibility;
                const isInternal = visibility === FunctionVisibility.Internal;

                result.totalChanged++;
                if (isInternal) {
                    result.internalToAbstract++;
                } else {
                    result.publicRemoved++;
                }

                result.changes.push({
                    contractName: contract.name,
                    originalVisibility: visibility,
                    addedAbstract: isInternal && !contract.abstract
                });
            }
        }
    }

    return result;
}
