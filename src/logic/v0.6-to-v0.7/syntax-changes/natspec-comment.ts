/**
 * NatSpecCommentUpgrader
 *
 * v0.6 → v0.7: restrictions on NatSpec comments
 *
 * Change summary:
 * - NatSpec comments are allowed only on public state variables
 * - NatSpec comments on local variables or internal variables are converted to regular comments
 *
 * Conversion examples:
 *
 * Single-line comments:
 *   Before: /// comment (three slashes)
 *   After:  // comment (two slashes)
 *
 * Multi-line comments:
 *   Before: /** comment *\/ (two asterisks)
 *   After:  /* comment *\/ (one asterisk)
 *
 * Targets:
 * - Local variables inside functions
 * - Internal/private state variables
 * - Function parameters
 *
 * Notes:
 * - ASTs do not contain comment information, so this transformation is mainly
 *   performed as a source-level post-processing step
 * - This upgrader acts as a marker, while the actual conversion happens in
 *   restore.ts or a dedicated post-processor
 */
import {
    ASTNode,
    ASTContext,
    SourceUnit,
    VariableDeclaration,
    FunctionDefinition,
    ContractDefinition,
    StateVariableVisibility
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * NatSpec comment patterns.
 */
const NATSPEC_SINGLE_LINE = /^(\s*)\/\/\//gm;  // /// -> //
const NATSPEC_MULTI_LINE_START = /\/\*\*/g;     // /** -> /*
const NATSPEC_MULTI_LINE_END = /\*\//g;         // */ stays unchanged

/**
 * Determine whether a variable declaration may keep a NatSpec comment.
 * Only public state variables are allowed.
 */
function isNatSpecAllowed(node: VariableDeclaration): boolean {
    // Must be a state variable.
    if (!node.stateVariable) {
        return false;  // Local variables are not allowed.
    }
    
    // Only public visibility is allowed.
    return node.visibility === StateVariableVisibility.Public;
}

/**
 * Convert NatSpec comments in source code to regular comments.
 * @param source Original source code.
 * @returns Converted source code.
 */
export function convertNatSpecComments(source: string): string {
    let result = source;
    
    // Convert /// to //.
    result = result.replace(NATSPEC_SINGLE_LINE, '$1//');
    
    // Convert /** to /*.
    result = result.replace(NATSPEC_MULTI_LINE_START, '/*');
    
    return result;
}

/**
 * Convert only the NatSpec comments within a specific source range.
 * @param source Original source code.
 * @param startPos Start position.
 * @param endPos End position.
 * @returns Converted source code.
 */
export function convertNatSpecInRange(source: string, startPos: number, endPos: number): string {
    const before = source.substring(0, startPos);
    const target = source.substring(startPos, endPos);
    const after = source.substring(endPos);
    
    const converted = convertNatSpecComments(target);
    
    return before + converted + after;
}

/**
 * Estimate the start offset of the comment preceding a variable declaration.
 * @param source Source code.
 * @param varStart Start position of the variable declaration.
 * @returns Start position of the comment, or varStart if none is found.
 */
export function findPrecedingCommentStart(source: string, varStart: number): number {
    // Search backward from the variable declaration.
    let pos = varStart - 1;
    
    // Skip whitespace.
    while (pos >= 0 && /\s/.test(source[pos])) {
        pos--;
    }
    
    // Detect a closing */.
    if (pos >= 1 && source.substring(pos - 1, pos + 1) === '*/') {
        // Find the matching /** or /*.
        let commentStart = source.lastIndexOf('/*', pos - 2);
        if (commentStart !== -1) {
            return commentStart;
        }
    }
    
    // Detect a single-line comment.
    const lineStart = source.lastIndexOf('\n', varStart - 1) + 1;
    const beforeVar = source.substring(lineStart, varStart);
    const singleLineMatch = beforeVar.match(/\/\/.*$/);
    if (singleLineMatch) {
        return lineStart + (singleLineMatch.index || 0);
    }
    
    // Check whether the previous line starts with ///.
    const prevLineEnd = lineStart - 1;
    if (prevLineEnd > 0) {
        const prevLineStart = source.lastIndexOf('\n', prevLineEnd - 1) + 1;
        const prevLine = source.substring(prevLineStart, prevLineEnd);
        if (prevLine.trim().startsWith('///')) {
            return prevLineStart;
        }
    }
    
    return varStart;
}

export class NatSpecCommentUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'NatSpecCommentUpgrader';
    readonly description = 'Convert NatSpec comments on local/internal variables to regular comments (/// -> //, /** -> /*)';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    /**
     * Variable declarations whose comments need conversion.
     */
    private variablesToConvert: VariableDeclaration[] = [];

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.variablesToConvert = [];
        
        // Visit all variable declarations.
        this.collectVariables(sourceUnit);
        
        // Record metadata for declarations that require conversion.
        // The actual comment rewrite happens during source restoration.
        if (this.variablesToConvert.length > 0) {
            // Attach metadata to the SourceUnit.
            (sourceUnit as any)._natspecConversionRequired = true;
            (sourceUnit as any)._natspecVariables = this.variablesToConvert.map(v => ({
                id: v.id,
                name: v.name,
                src: v.src,
                stateVariable: v.stateVariable,
                visibility: v.visibility
            }));
        }
    }

    /**
     * Collect variable declarations that require conversion.
     */
    private collectVariables(node: ASTNode): void {
        if (node instanceof VariableDeclaration) {
            // Record variables that are not allowed to have NatSpec comments.
            if (!isNatSpecAllowed(node)) {
                this.variablesToConvert.push(node);
            }
        }
        
        // Recurse into child nodes.
        for (const child of node.children) {
            this.collectVariables(child);
        }
    }

    /**
     * Utility method for directly transforming source code.
     * Can be called from restore.ts or a post-processor.
     */
    static transformSource(source: string): string {
        return convertNatSpecComments(source);
    }
}
