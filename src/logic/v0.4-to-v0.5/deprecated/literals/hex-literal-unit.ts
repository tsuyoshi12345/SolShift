/**
 * Hex literal + unit-denomination conversion upgrader
 *
 * As of Solidity 0.5, combining hex literals with unit denominations
 * such as wei, ether, or seconds is invalid. The hex literal must be
 * converted to decimal.
 *
 * Example conversions:
 *   0x1e wei     → 30 wei
 *   0xff ether   → 255 ether
 *   0x10 gwei    → 16 gwei
 *   0x3c seconds → 60 seconds
 *   0x18 hours   → 24 hours
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *            "Hexadecimal numbers with units (e.g. 0x1e wei) are not valid anymore."
 */
import {
    ASTContext,
    ASTNode,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class HexLiteralUnitUpgrader extends BaseASTUpgrader<Literal> {
    readonly name = 'HexLiteralUnitUpgrader';
    readonly description = 'Convert hex literals with unit denominations to decimal (0x1e wei → 30 wei)';

    isSupportedNode(node: ASTNode): node is Literal {
        return node instanceof Literal;
    }

    process(node: Literal, _context: ASTContext): void {
        // Number literals only.
        if (node.kind !== LiteralKind.Number) {
            return;
        }

        // Skip if there is no subdenomination.
        if (!node.subdenomination) {
            return;
        }

        const value = node.value;
        
        // Skip non-hex values (hex literals start with 0x or 0X).
        if (!value.toLowerCase().startsWith('0x')) {
            return;
        }

        // Convert hex to decimal.
        const decimalValue = this.hexToDecimal(value);
        
        if (decimalValue !== null) {
            // Update value to its decimal representation.
            node.value = decimalValue;
            
            // Update hexValue as well if present.
            // For decimal values, hexValue should hold the hex representation.
            if (node.hexValue) {
                // Store the hex representation of the new decimal value.
                const newHexValue = BigInt(decimalValue).toString(16);
                node.hexValue = newHexValue;
            }

            console.log(`[APPLIED] HexLiteralUnitUpgrader: Converted ${value} to ${decimalValue}`);
        }
    }

    /**
     * Convert a hexadecimal string to a decimal string.
     * @param hexString - Hex string with a 0x or 0X prefix
     * @returns Decimal string, or null if conversion fails
     */
    private hexToDecimal(hexString: string): string | null {
        try {
            // Remove the 0x/0X prefix.
            const hexPart = hexString.slice(2);
            
            if (hexPart.length === 0) {
                return '0';
            }

            // Use BigInt so large values are converted accurately.
            const bigIntValue = BigInt('0x' + hexPart);
            return bigIntValue.toString(10);
        } catch (e) {
            // Return null on conversion errors.
            return null;
        }
    }
}
