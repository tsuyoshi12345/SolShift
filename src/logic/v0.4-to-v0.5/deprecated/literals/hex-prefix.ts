/**
 * Hex prefix 0X → 0x conversion upgrader
 *
 * As of Solidity 0.5, the uppercase `0X` prefix for hex literals is
 * deprecated or disallowed. Use lowercase `0x` instead.
 *
 * Example conversions:
 *   0X12AB   → 0x12AB
 *   0XFFFF   → 0xFFFF
 *   0X0      → 0x0
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */
import {
    ASTContext,
    ASTNode,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class HexPrefixUpgrader extends BaseASTUpgrader<Literal> {
    readonly name = 'HexPrefixUpgrader';
    readonly description = 'Convert hex prefix 0X to 0x';

    isSupportedNode(node: ASTNode): node is Literal {
        return node instanceof Literal;
    }

    process(node: Literal, _context: ASTContext): void {
        // Number literals only.
        if (node.kind !== LiteralKind.Number) {
            return;
        }

        const value = node.value;
        
        // Check whether the value starts with 0X.
        if (!value.startsWith('0X')) {
            return;
        }

        // Convert 0X to 0x.
        node.value = '0x' + value.slice(2);

        // Update hexValue as well if present.
        if ((node as any).hexValue && typeof (node as any).hexValue === 'string') {
            const hexVal = (node as any).hexValue;
            if (hexVal.startsWith('0X')) {
                (node as any).hexValue = '0x' + hexVal.slice(2);
            }
        }

        console.log(`[APPLIED] HexPrefixUpgrader: Converted 0X to 0x`);
    }
}
