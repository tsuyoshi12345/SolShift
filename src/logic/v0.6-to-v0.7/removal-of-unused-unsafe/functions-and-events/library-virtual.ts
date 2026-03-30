/**
 * LibraryVirtualUpgrader
 *
 * v0.6 → v0.7: virtual is no longer allowed on library functions
 *
 * Since Solidity 0.7.0, library functions may not use the virtual keyword.
 * Libraries cannot be inherited, so virtual has no effect there.
 *
 * Conversion rule:
 * - Remove virtual from functions declared inside libraries
 *
 * Algorithm:
 * 1. Find ContractDefinition nodes whose kind is "library"
 * 2. Walk the FunctionDefinition nodes inside each library
 * 3. When virtual === true, change it to false
 *
 * Example:
 *   // Before (0.6.x)
 *   library MathLib {
 *       function add(uint a, uint b) internal virtual returns (uint) {
 *           return a + b;
 *       }
 *   }
 *   
 *   // After (0.7.x)
 *   library MathLib {
 *       function add(uint a, uint b) internal returns (uint) {
 *           return a + b;
 *       }
 *   }
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    ContractKind,
    FunctionDefinition
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Information about removing virtual from a library function.
 */
export interface LibraryVirtualChange {
    /** Library name. */
    libraryName: string;
    /** Function name. */
    functionName: string;
    /** Function visibility. */
    visibility: string;
}

/**
 * Result of library virtual conversion.
 */
export interface LibraryVirtualResult {
    /** Number of changed functions. */
    totalChanged: number;
    /** Details of the changes. */
    changes: LibraryVirtualChange[];
}

/**
 * Upgrader for removing virtual from library functions.
 */
export class LibraryVirtualUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'LibraryVirtualUpgrader';
    readonly description = 'Remove the virtual keyword from library functions';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    // Conversion result.
    private result: LibraryVirtualResult = {
        totalChanged: 0,
        changes: []
    };

    /**
     * Support SourceUnit nodes.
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
            changes: []
        };

        // Get all contract definitions.
        const contracts = sourceUnit.getChildrenBySelector(
            node => node instanceof ContractDefinition
        ) as ContractDefinition[];

        for (const contract of contracts) {
            // Process libraries only.
            if (contract.kind === ContractKind.Library) {
                this.processLibrary(contract, context);
            }
        }
    }

    /**
     * Process a library definition.
     */
    private processLibrary(library: ContractDefinition, context: ASTContext): void {
        // Iterate over all functions in the library.
        for (const func of library.vFunctions) {
            // Remove the virtual flag when present.
            if (func.virtual) {
                this.removeVirtual(library, func);
            }
        }
    }

    /**
     * Remove the virtual keyword from a function.
     */
    private removeVirtual(library: ContractDefinition, func: FunctionDefinition): void {
        // Turn off the virtual flag.
        (func as any).virtual = false;

        // Record the change.
        this.result.totalChanged++;
        this.result.changes.push({
            libraryName: library.name,
            functionName: func.name || '(fallback)',
            visibility: func.visibility
        });

        console.log(
            `[APPLIED] LibraryVirtualUpgrader: ${library.name}.${func.name || '(fallback)'} - ` +
            'removed virtual keyword'
        );
    }

    /**
     * Return the conversion result.
     */
    getResult(): LibraryVirtualResult {
        return { ...this.result };
    }
}

// =============================================================================
// Utility Functions
// =============================================================================

/**
 * Check whether a contract definition is a library.
 */
export function isLibrary(contract: ContractDefinition): boolean {
    return contract.kind === ContractKind.Library;
}

/**
 * Check whether a library function needs virtual removed.
 */
export function needsVirtualRemoval(contract: ContractDefinition, func: FunctionDefinition): boolean {
    // Only library functions are eligible.
    if (!isLibrary(contract)) {
        return false;
    }

    // Only functions marked virtual need changes.
    return func.virtual === true;
}

/**
 * Check whether a library contains virtual functions.
 */
export function hasVirtualFunctions(library: ContractDefinition): boolean {
    if (!isLibrary(library)) {
        return false;
    }

    for (const func of library.vFunctions) {
        if (func.virtual) {
            return true;
        }
    }
    return false;
}

/**
 * Analyze library virtual removals in a SourceUnit.
 */
export function analyzeLibraryVirtual(sourceUnit: SourceUnit): LibraryVirtualResult {
    const result: LibraryVirtualResult = {
        totalChanged: 0,
        changes: []
    };

    const contracts = sourceUnit.getChildrenBySelector(
        node => node instanceof ContractDefinition
    ) as ContractDefinition[];

    for (const contract of contracts) {
        // Process libraries only.
        if (contract.kind !== ContractKind.Library) {
            continue;
        }

        for (const func of contract.vFunctions) {
            if (func.virtual) {
                result.totalChanged++;
                result.changes.push({
                    libraryName: contract.name,
                    functionName: func.name || '(fallback)',
                    visibility: func.visibility
                });
            }
        }
    }

    return result;
}

/**
 * Return the list of virtual functions in a library.
 */
export function getVirtualFunctions(library: ContractDefinition): FunctionDefinition[] {
    if (!isLibrary(library)) {
        return [];
    }

    return library.vFunctions.filter(func => func.virtual);
}
