/**
 * GweiKeywordUpgrader
 *
 * v0.6 → v0.7: `gwei` becomes a reserved keyword
 *
 * Change summary:
 * - `gwei` is now a keyword, for example when used as a numeric unit such as 2 gwei
 * - `gwei` can no longer be used as an identifier
 * - Identifiers named `gwei` are renamed to `gweiAmount`
 *
 * Conversion examples:
 *   uint256 gwei = 100;           → uint256 gweiAmount = 100;
 *   function setGwei(uint256 gwei) → function setGwei(uint256 gweiAmount)
 *   return gwei;                   → return gweiAmount;
 *
 * Targets:
 * - Variable names
 * - Function parameter names
 * - Local variable names
 * - State variable names
 *
 * Notes:
 * - `gwei` used as a unit, for example 2 gwei, is not changed
 * - The `name` property is updated on both VariableDeclaration and Identifier nodes
 */
import {
    ASTNode,
    ASTContext,
    SourceUnit,
    VariableDeclaration,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Identifier that has become a reserved keyword.
 */
const RESERVED_KEYWORD = 'gwei';

/**
 * Suffix appended after renaming.
 */
const RENAME_SUFFIX = 'Amount';

/**
 * Build the renamed identifier.
 */
function getRenamedIdentifier(name: string): string {
    return name + RENAME_SUFFIX;
}

/**
 * Check whether an Identifier uses the reserved keyword.
 * `gwei` used as part of a literal unit is excluded.
 */
function isReservedKeywordIdentifier(node: Identifier): boolean {
    if (node.name !== RESERVED_KEYWORD) {
        return false;
    }
    
    // If referencedDeclaration exists, this is being used as a variable reference.
    // When it is -1 or undefined, it may refer to a builtin.
    const refDecl = node.referencedDeclaration;
    
    // Convert only when it points to a user-defined declaration.
    return refDecl !== undefined && refDecl > 0;
}

/**
 * Check whether a VariableDeclaration uses the reserved keyword as its name.
 */
function isReservedKeywordVariable(node: VariableDeclaration): boolean {
    return node.name === RESERVED_KEYWORD;
}

export class GweiKeywordUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'GweiKeywordUpgrader';
    readonly description = 'Rename the identifier gwei to gweiAmount because gwei is now a reserved keyword';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    /**
     * Track renamed variable IDs so references can be updated.
     */
    private renamedVariableIds: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.renamedVariableIds.clear();
        
        // Two-pass processing:
        // 1. Rename declarations and record their IDs.
        // 2. Update references.
        
        this.renameDeclarations(sourceUnit);
        this.renameReferences(sourceUnit);
    }

    /**
     * Rename variable declarations.
     */
    private renameDeclarations(node: ASTNode): void {
        if (node instanceof VariableDeclaration) {
            if (isReservedKeywordVariable(node)) {
                // Rename the declaration.
                (node as any).name = getRenamedIdentifier(node.name);
                
                // Record the ID for later reference updates.
                this.renamedVariableIds.add(node.id);

                console.log('[APPLIED] GweiKeywordUpgrader: renamed identifier gwei to gweiAmount');
            }
        }
        
        // Recurse into child nodes.
        for (const child of node.children) {
            this.renameDeclarations(child);
        }
    }

    /**
     * Rename variable references.
     */
    private renameReferences(node: ASTNode): void {
        if (node instanceof Identifier) {
            // Check whether this points to a renamed declaration.
            const refDecl = node.referencedDeclaration;
            
            if (refDecl && this.renamedVariableIds.has(refDecl)) {
                // Rename references that point to renamed declarations.
                (node as any).name = getRenamedIdentifier(node.name);
            } else if (node.name === RESERVED_KEYWORD && refDecl && refDecl > 0) {
                // Also handle direct references to user-defined identifiers named gwei.
                (node as any).name = getRenamedIdentifier(node.name);
            }
        }
        
        // Recurse into child nodes.
        for (const child of node.children) {
            this.renameReferences(child);
        }
    }

    /**
     * Utility for renaming a standalone identifier.
     */
    static renameIdentifier(name: string): string {
        if (name === RESERVED_KEYWORD) {
            return getRenamedIdentifier(name);
        }
        return name;
    }
}
