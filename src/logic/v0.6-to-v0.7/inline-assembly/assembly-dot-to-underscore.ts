/**
 * AssemblyDotToUnderscoreUpgrader
 *
 * v0.6 → v0.7: dots are no longer allowed in inline assembly identifiers
 *
 * Since Solidity 0.7.0, user-defined function names and variable names inside
 * inline assembly may no longer use `.`.
 *
 * This upgrader converts `.` to `_`.
 *
 * Example:
 *   assembly {
 *       let my.var := 1        // before
 *       let my_var := 1        // after
 *       
 *       function my.func() {}  // before
 *       function my_func() {}  // after
 *   }
 *
 * Notes:
 * - Builtin access patterns such as x.slot and x.offset are not changed
 * - Solidity identifiers outside assembly are not changed
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    InlineAssembly
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Builtin suffixes that must remain unchanged.
 */
const BUILTIN_SUFFIXES = ['.slot', '.offset', '.length'];

export class AssemblyDotToUnderscoreUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'AssemblyDotToUnderscoreUpgrader';
    readonly description = 'Convert `.` to `_` in user-defined identifiers inside inline assembly';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    // Track converted identifiers for consistency.
    private renamedIdentifiers: Map<string, string> = new Map();

    /**
     * Support SourceUnit nodes.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process all inline assembly blocks in a SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Reset the rename map.
        this.renamedIdentifiers.clear();

        // Visit all nodes.
        const allNodes = sourceUnit.getChildrenBySelector(() => true);

        for (const node of allNodes) {
            if (node instanceof InlineAssembly) {
                this.processInlineAssembly(node);
            }
        }
    }

    /**
     * Process an inline assembly block.
     *
     * InlineAssembly may contain either vAST or operations (a string).
     * Because solc-typed-ast does not export Yul node types, this upgrader
     * falls back to string-based conversion when needed.
     */
    private processInlineAssembly(assembly: InlineAssembly): void {
        // Process operations when present as a string.
        const rawAssembly = assembly as any;
        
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

        // Rewrite nodes that carry names.
        if (node.name && typeof node.name === 'string') {
            const newName = this.convertIdentifier(node.name);
            if (node.name !== newName) {
                this.renamedIdentifiers.set(node.name, newName);
                console.log(`[APPLIED] AssemblyDotToUnderscoreUpgrader: converted ${node.name} to ${newName}`);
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
     * Convert an identifier by replacing dots with underscores.
     */
    convertIdentifier(name: string): string {
        // Preserve builtin suffixes.
        for (const suffix of BUILTIN_SUFFIXES) {
            if (name.endsWith(suffix)) {
                // Convert only the user-defined part before the suffix.
                const baseName = name.slice(0, -suffix.length);
                const convertedBase = this.convertUserDefinedPart(baseName);
                return convertedBase + suffix;
            }
        }

        // Convert all dots in regular identifiers.
        return this.convertUserDefinedPart(name);
    }

    /**
     * Replace dots with underscores in the user-defined portion.
     */
    private convertUserDefinedPart(name: string): string {
        return name.replace(/\./g, '_');
    }

    /**
     * Convert identifiers inside raw assembly text.
     */
    convertAssemblyString(assembly: string): string {
        // Identifier pattern including dots.
        // Keep builtin suffixes such as .slot and .offset unchanged.
        return assembly.replace(
            /\b([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+)\b/g,
            (match) => {
                // Handle builtin suffixes specially.
                for (const suffix of BUILTIN_SUFFIXES) {
                    if (match.endsWith(suffix)) {
                        const baseName = match.slice(0, -suffix.length);
                        // Convert dots only in the base name.
                        const convertedBase = baseName.replace(/\./g, '_');
                        return convertedBase + suffix;
                    }
                }
                // Replace all dots in normal identifiers.
                return match.replace(/\./g, '_');
            }
        );
    }

    /**
     * Check whether an identifier contains a dot.
     */
    static hasDotInIdentifier(name: string): boolean {
        // Ignore builtin suffixes when checking.
        for (const suffix of BUILTIN_SUFFIXES) {
            if (name.endsWith(suffix)) {
                const baseName = name.slice(0, -suffix.length);
                return baseName.includes('.');
            }
        }
        return name.includes('.');
    }
}

/**
 * Utility function for converting identifiers in assembly code.
 */
export function convertAssemblyIdentifiers(assembly: string): string {
    const upgrader = new AssemblyDotToUnderscoreUpgrader();
    return upgrader.convertAssemblyString(assembly);
}
