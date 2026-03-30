/**
 * UnicodeStringLiteralUpgrader
 * 
 * v0.6 -> v0.7: ASCII restriction for string literals
 * 
 * Starting with Solidity 0.7.0, ordinary string literals may contain only
 * printable ASCII characters. If a string contains non-ASCII characters,
 * unicode"..." must be used.
 * 
 * Conversion rules:
 * 1. Strings containing non-ASCII characters -> convert to unicode"..."
 * 2. Strings containing newlines -> convert them to \n escape sequences
 * 3. Non-printable ASCII characters -> convert them to \xNN escape sequences
 * 
 * Example:
 *   "Cafe" -> unicode"Caf\u00E9"
 *   "Hello\nWorld" -> "Hello\nWorld" (escape the newline)
 *   "Hello
 *   World" -> "Hello\nWorld" (escape the source newline)
 */

import {
    ASTContext,
    ASTNode,
    Literal,
    LiteralKind,
    SourceUnit
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class UnicodeStringLiteralUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'UnicodeStringLiteralUpgrader';
    readonly description = 'Convert string literals containing non-ASCII characters to unicode"..." form and escape newlines and special characters';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    /**
     * Only SourceUnit nodes are supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process all string literals in the SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Walk all nodes.
        const allNodes = sourceUnit.getChildrenBySelector(() => true);
        
        for (const node of allNodes) {
            if (node instanceof Literal && node.kind === LiteralKind.String) {
                this.processStringLiteral(node);
            }
        }
    }

    /**
     * Process an individual string literal.
     */
    private processStringLiteral(literal: Literal): void {
        const value = literal.value;
        
        // Null/undefined check.
        if (value === null || value === undefined) {
            return;
        }

        // Skip literals that are already unicode or hex strings.
        if (this.isUnicodeOrHexString(literal)) {
            return;
        }

        // Analyze the string.
        const analysis = UnicodeStringLiteralUpgrader.analyzeString(value);
        
        if (analysis.hasNonAscii) {
            // Contains non-ASCII characters -> convert to unicode"..."
            this.convertToUnicodeString(literal, analysis.escapedValue);
        } else if (analysis.hasUnescapedNewline || analysis.hasNonPrintableAscii) {
            // Contains newlines or non-printable characters -> convert to escape sequences.
            this.updateLiteralValue(literal, analysis.escapedValue);
        }
    }

    /**
     * Check whether the literal is already unicode"..." or hex"...".
     */
    private isUnicodeOrHexString(literal: Literal): boolean {
        // Inspect the original source through the raw property.
        const raw = (literal as any).raw;
        if (raw && typeof raw === 'object') {
            const hexValue = raw.hexValue;
            if (hexValue) {
                return true; // hex string
            }
        }
        
        // Fall back to typeString.
        const typeString = literal.typeString;
        if (typeString && (typeString.includes('unicode') || typeString.includes('hex'))) {
            return true;
        }

        return false;
    }

    /**
     * Convert to unicode"..." form.
     */
    private convertToUnicodeString(literal: Literal, escapedValue: string): void {
        // Update the escaped value.
        (literal as any).value = escapedValue;
        
        // Set a unicode flag in raw for the AST representation.
        // solc-typed-ast does not expose a direct way to set the unicode prefix,
        // so update the raw property instead.
        const raw = (literal as any).raw || {};
        raw.isUnicode = true;
        (literal as any).raw = raw;
        
        // Update typeString.
        if (literal.typeString) {
            (literal as any).typeString = literal.typeString.replace(
                /^literal_string\s/,
                'literal_unicode_string '
            );
        }
    }

    /**
     * Update the literal value after applying escape sequences.
     */
    private updateLiteralValue(literal: Literal, escapedValue: string): void {
        (literal as any).value = escapedValue;
    }

    /**
     * Analyze a string and return the information needed for conversion.
     */
    static analyzeString(value: string): StringAnalysis {
        let hasNonAscii = false;
        let hasUnescapedNewline = false;
        let hasNonPrintableAscii = false;
        let escapedValue = '';

        for (let i = 0; i < value.length; i++) {
            const char = value[i];
            const code = char.charCodeAt(0);

            if (code > 127) {
                // Non-ASCII characters, such as accented letters or emoji.
                hasNonAscii = true;
                escapedValue += char; // Preserve as-is for unicode"...".
            } else if (char === '\n') {
                // Newline.
                hasUnescapedNewline = true;
                escapedValue += '\\n';
            } else if (char === '\r') {
                // Carriage return.
                hasUnescapedNewline = true;
                escapedValue += '\\r';
            } else if (char === '\t') {
                // Tab.
                escapedValue += '\\t';
            } else if (code < 32 || code === 127) {
                // Non-printable ASCII characters, such as control codes.
                hasNonPrintableAscii = true;
                escapedValue += this.toHexEscape(code);
            } else if (char === '\\') {
                // Backslash; check whether it is already part of an escape sequence.
                if (i + 1 < value.length) {
                    const nextChar = value[i + 1];
                    if ('nrtfvb0\'"\\xu'.includes(nextChar)) {
                        // Already part of an escape sequence.
                        escapedValue += char;
                    } else {
                        escapedValue += '\\\\';
                    }
                } else {
                    escapedValue += '\\\\';
                }
            } else {
                // Normal printable ASCII character.
                escapedValue += char;
            }
        }

        return {
            hasNonAscii,
            hasUnescapedNewline,
            hasNonPrintableAscii,
            escapedValue,
            needsUnicode: hasNonAscii,
            needsEscape: hasUnescapedNewline || hasNonPrintableAscii
        };
    }

    /**
     * Convert a character code to a \xNN escape sequence.
     */
    static toHexEscape(charCode: number): string {
        return '\\x' + charCode.toString(16).padStart(2, '0');
    }

    /**
     * Check whether a string contains non-ASCII characters.
     */
    static hasNonAsciiCharacters(str: string): boolean {
        for (let i = 0; i < str.length; i++) {
            if (str.charCodeAt(i) > 127) {
                return true;
            }
        }
        return false;
    }

    /**
     * Check whether a string consists only of printable ASCII characters.
     */
    static isPrintableAsciiOnly(str: string): boolean {
        for (let i = 0; i < str.length; i++) {
            const code = str.charCodeAt(i);
            // Printable ASCII: 32-126 (space through ~).
            if (code < 32 || code > 126) {
                return false;
            }
        }
        return true;
    }

    /**
     * Convert string literals directly in Solidity source code.
     * This is for direct conversion without using the AST.
     */
    static convertSourceCode(source: string): string {
        // Detect and convert string literals.
        return source.replace(
            /"([^"\\]|\\.)*"/g,
            (match) => this.convertStringLiteral(match)
        );
    }

    /**
     * Convert a single string literal in source code.
     */
    static convertStringLiteral(literal: string): string {
        // Skip literals that already start with unicode" or hex".
        if (literal.startsWith('unicode"') || literal.startsWith("unicode'") ||
            literal.startsWith('hex"') || literal.startsWith("hex'")) {
            return literal;
        }

        // Remove quotes and get the content.
        const quote = literal[0];
        const content = literal.slice(1, -1);
        
        // Analyze the content.
        const analysis = this.analyzeString(content);
        
        if (analysis.needsUnicode) {
            // Convert to unicode"..." form.
            return `unicode${quote}${analysis.escapedValue}${quote}`;
        } else if (analysis.needsEscape) {
            // Apply escape sequences.
            return `${quote}${analysis.escapedValue}${quote}`;
        }
        
        return literal;
    }
}

/**
 * Result of string analysis.
 */
export interface StringAnalysis {
    /** Whether the string contains non-ASCII characters. */
    hasNonAscii: boolean;
    /** Whether the string contains unescaped newlines. */
    hasUnescapedNewline: boolean;
    /** Whether the string contains non-printable ASCII characters. */
    hasNonPrintableAscii: boolean;
    /** Value after applying escapes. */
    escapedValue: string;
    /** Whether unicode"..." form is required. */
    needsUnicode: boolean;
    /** Whether escape sequences are required. */
    needsEscape: boolean;
}

/**
 * Utility function to convert string literals in source code.
 */
export function convertStringLiterals(source: string): string {
    return UnicodeStringLiteralUpgrader.convertSourceCode(source);
}
