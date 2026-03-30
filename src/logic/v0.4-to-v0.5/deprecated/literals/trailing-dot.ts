/**
 * Trailing-dot numeric literal fixer upgrader
 *
 * As of Solidity 0.5, numeric literals with a trailing dot and no following digit
 * are invalid. A 0 must be added after the dot.
 *
 * Example conversions:
 *   10.  → 10.0
 *   1.   → 1.0
 *   100. → 100.0
 *   .5   → 0.5 (leading dots are handled too)
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *            "Decimal numbers must have a digit before and after the dot."
 */
import {
    ASTContext,
    ASTNode,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class TrailingDotUpgrader extends BaseASTUpgrader<Literal> {
    readonly name = 'TrailingDotUpgrader';
    readonly description = 'Fix numeric literals with trailing dots (10. → 10.0)';

    isSupportedNode(node: ASTNode): node is Literal {
        return node instanceof Literal;
    }

    process(node: Literal, _context: ASTContext): void {
        // Number literals only.
        if (node.kind !== LiteralKind.Number) {
            return;
        }

        const value = node.value;
        
        // Skip hexadecimal literals (start with 0x or 0X).
        if (value.toLowerCase().startsWith('0x')) {
            return;
        }

        let newValue = value;
        let modified = false;

        // Handle values that end with a dot, such as 10.
        if (value.endsWith('.')) {
            newValue = value + '0';
            modified = true;
        }
        // Handle values that start with a dot, such as .5.
        else if (value.startsWith('.')) {
            newValue = '0' + value;
            modified = true;
        }

        if (modified) {
            node.value = newValue;
            
            // Update hexValue as well if present.
            // For decimals, hexValue is usually empty or unset.
            if (node.hexValue !== undefined) {
                // Decimal-to-hex representation is non-trivial,
                // so leave this unchanged and let ASTWriter handle it.
            }

            console.log(`[APPLIED] TrailingDotUpgrader: Converted ${value} to ${newValue}`);
        }
    }
}
