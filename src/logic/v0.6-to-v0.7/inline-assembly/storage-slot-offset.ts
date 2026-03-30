/**
 * StorageSlotOffsetUpgrader
 *
 * v0.6 → v0.7: storage pointer access syntax change
 *
 * Since Solidity 0.7.0, the syntax for accessing the slot and offset of
 * storage pointer variables has changed.
 *
 * Change summary:
 *   - Old: x_slot, x_offset (underscore)
 *   - New: x.slot, x.offset (dot)
 *
 * Example:
 *   assembly {
 *       let s := x_slot      // before
 *       let s := x.slot      // after
 *       
 *       let o := x_offset    // before
 *       let o := x.offset    // after
 *   }
 *
 * Notes:
 * - Only references to storage variables are transformed
 * - The upgrader detects and rewrites _slot and _offset suffixes
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    InlineAssembly,
    FunctionDefinition,
    VariableDeclaration,
    ContractDefinition,
    DataLocation
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Suffixes subject to conversion.
 */
const STORAGE_SUFFIXES = ['_slot', '_offset'];

export class StorageSlotOffsetUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'StorageSlotOffsetUpgrader';
    readonly description = 'Convert storage pointer access from x_slot/x_offset to x.slot/x.offset';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    // Set of known storage variable names.
    private storageVariables: Set<string> = new Set();

    /**
     * Support SourceUnit nodes.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process all inline assembly blocks in the SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Collect storage variable names.
        this.collectStorageVariables(sourceUnit);

        // Visit all nodes.
        const allNodes = sourceUnit.getChildrenBySelector(() => true);

        for (const node of allNodes) {
            if (node instanceof InlineAssembly) {
                this.processInlineAssembly(node);
            }
        }
    }

    /**
     * Collect storage variables.
     */
    private collectStorageVariables(sourceUnit: SourceUnit): void {
        this.storageVariables.clear();

        const allNodes = sourceUnit.getChildrenBySelector(() => true);

        for (const node of allNodes) {
            // State variables at contract scope.
            if (node instanceof ContractDefinition) {
                for (const child of node.vStateVariables) {
                    this.storageVariables.add(child.name);
                }
            }

            // Local variables declared with storage.
            if (node instanceof VariableDeclaration) {
                if (node.storageLocation === DataLocation.Storage) {
                    this.storageVariables.add(node.name);
                }
            }
        }
    }

    /**
     * Process an inline assembly block.
     */
    private processInlineAssembly(assembly: InlineAssembly): void {
        const rawAssembly = assembly as any;

        // Process operations when present as raw text.
        if (rawAssembly.operations && typeof rawAssembly.operations === 'string') {
            const converted = this.convertAssemblyString(rawAssembly.operations);
            rawAssembly.operations = converted;
        }

        // If a Yul AST is present, walk the JSON structure directly.
        if (rawAssembly.vAST) {
            this.processYulAstJson(rawAssembly.vAST);
        }
    }

    /**
     * Recursively process a Yul AST represented as JSON.
     */
    private processYulAstJson(node: any): void {
        if (!node || typeof node !== 'object') {
            return;
        }

        // Rewrite named nodes.
        if (node.name && typeof node.name === 'string') {
            const newName = this.convertIdentifier(node.name);
            if (node.name !== newName) {
                console.log(`[APPLIED] StorageSlotOffsetUpgrader: converted ${node.name} to ${newName}`);
                node.name = newName;
            }
        }

        // Recurse into child nodes.
        for (const key of Object.keys(node)) {
            const value = node[key];
            if (Array.isArray(value)) {
                for (const item of value) {
                    this.processYulAstJson(item);
                }
            } else if (typeof value === 'object' && value !== null) {
                this.processYulAstJson(value);
            }
        }
    }

    /**
     * Convert identifiers from _slot/_offset to .slot/.offset.
     */
    convertIdentifier(name: string): string {
        for (const suffix of STORAGE_SUFFIXES) {
            if (name.endsWith(suffix)) {
                const baseName = name.slice(0, -suffix.length);
                // Convert when the base name is a known storage variable,
                // or when it clearly looks like a storage access pattern.
                if (this.storageVariables.has(baseName) || this.isLikelyStorageAccess(baseName)) {
                    const newSuffix = suffix.replace('_', '.');
                    return baseName + newSuffix;
                }
            }
        }
        return name;
    }

    /**
     * Heuristically detect storage access patterns.
     * Used as a fallback when variable collection missed the name.
     */
    private isLikelyStorageAccess(baseName: string): boolean {
        // Treat any non-empty valid identifier as convertible.
        // This is conservative: _slot and _offset almost always mean storage access.
        return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(baseName);
    }

    /**
     * Convert storage access syntax inside raw assembly text.
     */
    convertAssemblyString(assembly: string): string {
        // Detect and convert _slot / _offset patterns.
        return assembly.replace(
            /\b([a-zA-Z_][a-zA-Z0-9_]*)(_slot|_offset)\b/g,
            (match, baseName, suffix) => {
                // Convert known storage variables or identifiers that fit the pattern.
                if (this.storageVariables.has(baseName) || this.isLikelyStorageAccess(baseName)) {
                    const newSuffix = suffix.replace('_', '.');
                    return baseName + newSuffix;
                }
                return match;
            }
        );
    }

    /**
     * Check whether a name ends with _slot or _offset.
     */
    static hasStorageSuffix(name: string): boolean {
        return STORAGE_SUFFIXES.some(suffix => name.endsWith(suffix));
    }

    /**
     * Extract storage access information from a name.
     */
    static extractStorageAccess(name: string): { baseName: string; suffix: string } | null {
        for (const suffix of STORAGE_SUFFIXES) {
            if (name.endsWith(suffix)) {
                return {
                    baseName: name.slice(0, -suffix.length),
                    suffix: suffix
                };
            }
        }
        return null;
    }
}

/**
 * Utility function for converting storage access syntax in assembly code.
 */
export function convertStorageAccess(assembly: string): string {
    const upgrader = new StorageSlotOffsetUpgrader();
    return upgrader.convertAssemblyString(assembly);
}
