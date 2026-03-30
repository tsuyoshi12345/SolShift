/**
 * Years-unit removal upgrader
 *
 * As of Solidity 0.5, the years unit was removed because of leap-year complexity
 * and user confusion. It must be replaced with 365 days.
 *
 * Example conversions:
 *   2 years  → 2 * 365 days
 *   1 years  → 1 * 365 days
 *   10 years → 10 * 365 days
 *
 * Note: this transformation is complex at the AST level,
 * so it is approximated by adjusting value and subdenomination.
 * A full conversion may require rewriting the expression as a multiplication.
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *            "The unit denomination years is disallowed due to leap year complexity."
 */
import {
    ASTContext,
    ASTNode,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class YearsUnitUpgrader extends BaseASTUpgrader<Literal> {
    readonly name = 'YearsUnitUpgrader';
    readonly description = 'Convert years units to 365 days (2 years → 2 * 365 days)';

    isSupportedNode(node: ASTNode): node is Literal {
        return node instanceof Literal;
    }

    process(node: Literal, _context: ASTContext): void {
        // Number literals only.
        if (node.kind !== LiteralKind.Number) {
            return;
        }

        // Skip unless subdenomination is years.
        if (node.subdenomination !== 'years') {
            return;
        }

        // Get the current value.
        const currentValue = node.value;
        
        // Parse the numeric value.
        let numericValue: number;
        try {
            numericValue = parseFloat(currentValue);
            if (isNaN(numericValue)) {
                return;
            }
        } catch (e) {
            return;
        }

        // Convert N years → N * 365 days.
        // At the AST level, this is represented as a simplified multiplication result.
        // Example: 2 years → (2 * 365) days = 730 days
        const daysValue = numericValue * 365;
        
        // Output integers as integers, otherwise keep the decimal form.
        if (Number.isInteger(daysValue)) {
            node.value = daysValue.toString();
        } else {
            node.value = daysValue.toString();
        }
        
        // Change subdenomination to days.
        node.subdenomination = 'days' as any;

        // Update hexValue as well if present.
        if (node.hexValue !== undefined) {
            // Compute the hex representation of the new value.
            if (Number.isInteger(daysValue)) {
                node.hexValue = BigInt(daysValue).toString(16);
            }
        }

        console.log(`[APPLIED] YearsUnitUpgrader: Converted ${currentValue} years to ${daysValue} days`);
    }
}
