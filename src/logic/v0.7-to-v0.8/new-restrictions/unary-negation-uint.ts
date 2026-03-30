/**
 * Unary Negation Uint Upgrader
 *
 * In Solidity 0.8, unary negation (-x) can no longer be used on unsigned integers.
 * It is only valid for signed integers.
 *
 * Conversion example:
 *   -x  → (x == 0) ? 0 : (type(uint256).max - x + 1)
 *
 * Why this transformation is needed:
 *   - The natural replacement would be unchecked { 0 - x }, but unchecked is a statement,
 *     so it cannot be embedded inside an expression
 *   - A ternary operator keeps the transformation as a single expression
 *   - When x == 0, the result is 0
 *   - When x > 0, type(T).max - x + 1 computes the value safely
 *
 * Detection criteria:
 *   - UnaryOperation node
 *   - operator is "-" (prefix minus)
 *   - operand type is an unsigned integer (uintXX)
 *
 * Note:
 *   - int types are excluded because unary negation is valid for them
 */

import {
    SourceUnit,
    UnaryOperation,
    ASTNode,
    ASTContext
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/** Pattern for unsigned integer types. */
const UINT_TYPE_PATTERN = /^uint(\d*)$/;

interface ConversionTarget {
    offset: number;
    length: number;
    originalText: string;
    operandText: string;
    uintType: string;  // uint256, uint128, etc.
}

export class UnaryNegationUintUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'unaryNegationUint';
    readonly description = 'Convert unary negation of unsigned integers to ternary expression';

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
     * Extract an unsigned integer type from a type string.
     * @returns The uint type name (for example "uint256"), or null
     */
    private extractUintType(typeString: string): string | null {
        if (!typeString) return null;
        
        const normalized = typeString.trim();
        const match = normalized.match(UINT_TYPE_PATTERN);
        
        if (match) {
            // Treat plain "uint" as "uint256".
            const bits = match[1] || '256';
            return `uint${bits}`;
        }
        
        return null;
    }

    /**
     * Check whether a UnaryOperation is unary negation on an unsigned integer.
     */
    private isUintUnaryNegation(unaryOp: UnaryOperation): boolean {
        // Check that the operator is "-" and that it is prefix form.
        if (unaryOp.operator !== '-') {
            return false;
        }

        // Check that it is a prefix operator.
        if (!unaryOp.prefix) {
            return false;
        }

        // Check the operand type.
        const subExpr = unaryOp.vSubExpression;
        if (!subExpr) {
            return false;
        }

        const typeString = (subExpr as any).typeString || '';
        const uintType = this.extractUintType(typeString);

        return uintType !== null;
    }

    /**
     * Collect target unary negations.
     */
    private collectUintUnaryNegations(
        sourceUnit: SourceUnit,
        sourceCode: string
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const unaryOps = sourceUnit.getChildrenByType(UnaryOperation);

        for (const unaryOp of unaryOps) {
            if (!this.isUintUnaryNegation(unaryOp)) {
                continue;
            }

            const { offset, length } = this.parseSourceLocation(unaryOp.src);
            const originalText = sourceCode.slice(offset, offset + length);

            // Read the operand text, excluding the leading "-".
            const subExpr = unaryOp.vSubExpression;
            const subExprTypeString = (subExpr as any).typeString || '';
            const uintType = this.extractUintType(subExprTypeString) || 'uint256';

            // Read the operand text from its source location.
            const subExprSrc = subExpr.src;
            const { offset: subOffset, length: subLength } = this.parseSourceLocation(subExprSrc);
            const operandText = sourceCode.slice(subOffset, subOffset + subLength);

            targets.push({
                offset,
                length,
                originalText,
                operandText,
                uintType
            });
        }

        return targets;
    }

    /**
     * Generate the ternary expression.
     * -x → (x == 0) ? 0 : (type(T).max - x + 1)
     */
    private generateTernaryExpression(operandText: string, uintType: string): string {
        // Add parentheses when the operand is a complex expression.
        const safeOperand = this.needsParentheses(operandText)
            ? `(${operandText})`
            : operandText;

        return `(${safeOperand} == 0 ? 0 : type(${uintType}).max - ${safeOperand} + 1)`;
    }

    /**
     * Check whether the operand needs parentheses.
     */
    private needsParentheses(operandText: string): boolean {
        // Simple identifiers and literals do not need parentheses.
        const trimmed = operandText.trim();
        
        // Numeric literal.
        if (/^\d+$/.test(trimmed)) {
            return false;
        }
        
        // Simple identifier.
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) {
            return false;
        }
        
        // Already wrapped in parentheses.
        if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
            return false;
        }

        // Array access.
        if (/^[a-zA-Z_][a-zA-Z0-9_]*\[.*\]$/.test(trimmed)) {
            return false;
        }

        // Member access.
        if (/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) {
            return false;
        }

        // Function call.
        if (/^[a-zA-Z_][a-zA-Z0-9_]*\(.*\)$/.test(trimmed)) {
            return false;
        }

        // Other complex expressions need parentheses.
        return true;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformInSource(
        sourceUnit: SourceUnit,
        targets: ConversionTarget[]
    ): void {
        if (targets.length === 0) return;

        let sourceCode = sourceUnit.sourceEntryKey;

        // Sort in descending order so replacements from the end do not shift later offsets.
        targets.sort((a, b) => b.offset - a.offset);

        // Remove duplicates.
        const seen = new Set<number>();
        const uniqueTargets = targets.filter(t => {
            if (seen.has(t.offset)) return false;
            seen.add(t.offset);
            return true;
        });

        // Apply replacements.
        for (const { offset, length, operandText, uintType } of uniqueTargets) {
            const newCode = this.generateTernaryExpression(operandText, uintType);
            sourceCode =
                sourceCode.slice(0, offset) +
                newCode +
                sourceCode.slice(offset + length);
        }

        sourceUnit.sourceEntryKey = sourceCode;
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        const sourceCode = node.sourceEntryKey;

        // Collect conversion targets.
        const targets = this.collectUintUnaryNegations(node, sourceCode);

        if (targets.length === 0) {
            console.log('[UnaryNegationUint] No uint unary negations found');
            return;
        }

        console.log(`[UnaryNegationUint] Found ${targets.length} uint unary negation(s)`);

        // Apply the source-code transformation.
        this.transformInSource(node, targets);

        console.log('[UnaryNegationUint] Converted to ternary expressions successfully');
    }
}
