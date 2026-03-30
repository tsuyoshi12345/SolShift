/**
 * String Escape Sequence Upgrader
 *
 * In Solidity 0.8, the escape sequences \b, \f, and \v are no longer allowed in string literals.
 * They must be converted to hexadecimal escape sequences.
 *
 * Conversion examples:
 *   "\b"  → "\x08"  (backspace)
 *   "\f"  → "\x0c"  (form feed)
 *   "\v"  → "\x0b"  (vertical tab)
 *
 * Detection criteria:
 *   - Literal node with kind "string" or "unicodeString"
 *   - the string contains \b, \f, or \v
 *   - \\b (escaped backslash + b) is excluded
 */

import {
    SourceUnit,
    Literal,
    ASTNode,
    ASTContext
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/** Escape-sequence mapping. */
const ESCAPE_MAPPING: Record<string, string> = {
    '\\b': '\\x08',  // Backspace (0x08)
    '\\f': '\\x0c',  // Form feed (0x0c)
    '\\v': '\\x0b',  // Vertical tab (0x0b)
};

/** Regular expression for detecting target escape sequences. */
// (?<!\\) is a negative lookbehind: match only when the preceding character is not a backslash.
// This excludes \\b (escaped backslash + b).
const ESCAPE_PATTERN = /(?<!\\)\\[bfv]/g;

interface StringLiteralTarget {
    offset: number;
    length: number;
    originalText: string;
    newText: string;
}

export class StringEscapeUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'stringEscape';
    readonly description = 'Replace deprecated escape sequences (\\b, \\f, \\v) with hex escapes';

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node.type === 'SourceUnit';
    }

    /**
     * Parse source-location information.
     */
    private parseSourceLocation(src: string): { offset: number; length: number } {
        const [offset, length] = src.split(':').map(Number);
        return { offset, length };
    }

    /**
     * Convert deprecated escape sequences inside a string.
     */
    private convertEscapeSequences(text: string): string {
        let result = text;
        for (const [oldSeq, newSeq] of Object.entries(ESCAPE_MAPPING)) {
            // Use negative lookbehind to exclude \\b.
            const pattern = new RegExp(`(?<!\\\\)${oldSeq.replace('\\', '\\\\')}`, 'g');
            result = result.replace(pattern, newSeq);
        }
        return result;
    }

    /**
     * Detect string literals that require conversion.
     */
    private collectStringLiterals(
        sourceUnit: SourceUnit,
        sourceCode: string
    ): StringLiteralTarget[] {
        const targets: StringLiteralTarget[] = [];

        const literals = sourceUnit.getChildrenByType(Literal);
        
        for (const literal of literals) {
            // Check whether this is a string literal.
            const kind = (literal as any).kind;
            if (kind !== 'string' && kind !== 'unicodeString') {
                continue;
            }

            const { offset, length } = this.parseSourceLocation(literal.src);
            const originalText = sourceCode.slice(offset, offset + length);

            // Check whether it contains deprecated escape sequences.
            if (!ESCAPE_PATTERN.test(originalText)) {
                continue;
            }

            // Reset the regular expression lastIndex.
            ESCAPE_PATTERN.lastIndex = 0;

            const newText = this.convertEscapeSequences(originalText);

            if (newText !== originalText) {
                targets.push({
                    offset,
                    length,
                    originalText,
                    newText
                });
            }
        }

        return targets;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformInSource(
        sourceUnit: SourceUnit,
        targets: StringLiteralTarget[]
    ): void {
        if (targets.length === 0) return;

        const originalSourceCode = sourceUnit.sourceEntryKey;

        // Sort in descending order so replacements from the end do not shift later offsets.
        targets.sort((a, b) => b.offset - a.offset);

        // Apply replacements.
        let sourceCode = originalSourceCode;
        for (const { offset, length, newText } of targets) {
            sourceCode =
                sourceCode.slice(0, offset) +
                newText +
                sourceCode.slice(offset + length);
        }

        sourceUnit.sourceEntryKey = sourceCode;
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        const sourceCode = node.sourceEntryKey;

        // Collect string literals that require conversion.
        const targets = this.collectStringLiterals(node, sourceCode);

        if (targets.length === 0) {
            console.log('[StringEscape] No deprecated escape sequences found');
            return;
        }

        console.log(`[StringEscape] Found ${targets.length} string literal(s) with deprecated escapes`);

        // Apply the source-code transformation.
        this.transformInSource(node, targets);

        console.log('[StringEscape] Deprecated escape sequences replaced successfully');
    }
}
