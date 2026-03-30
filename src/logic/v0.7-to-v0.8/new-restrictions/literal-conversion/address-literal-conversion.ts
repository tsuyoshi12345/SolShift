/**
 * address-literal-conversion.ts
 * 
 * Solidity 0.8 New Restriction: explicit conversions from literals to address
 * 
 * Breaking Change (0.8.0):
 * - explicit conversion to address is disallowed for negative literals and literals larger than type(uint160).max
 * - before 0.8, address(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF + 1) was implicitly truncated
 * - from 0.8 onward, this is a compile error
 * 
 * Conversion algorithm:
 * 1. Detect the address(LITERAL) pattern
 * 2. Read the literal value and compute it modulo 2^160 to reproduce 0.7 behavior
 * 3. Convert the result into a hexadecimal address literal
 * 4. Replace it with payable(HEX_STRING), since address(...) was payable before 0.8
 * 
 * Examples:
 * - address(-1) → payable(0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF)
 * - address(0) → payable(0x0000000000000000000000000000000000000000)
 * - address(123) → payable(0x000000000000000000000000000000000000007b)
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    ElementaryTypeNameExpression,
    Literal,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Upgrader that converts address(LITERAL) to payable(ADDRESS_HEX).
 */
export class AddressLiteralConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'addressLiteralConversion';
    readonly description = 'Convert address(LITERAL) to payable(ADDRESS_HEX) for 0.7→0.8 compatibility';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Check whether this matches the address(LITERAL) form.
     */
    private isAddressLiteralConversion(node: ASTNode): node is FunctionCall {
        const nodeType = this.getNodeType(node);
        if (nodeType !== 'FunctionCall') return false;

        const funcCall = node as FunctionCall;

        // Ensure the expression is an ElementaryTypeNameExpression named "address".
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);
        
        if (exprType !== 'ElementaryTypeNameExpression') return false;

        const typeExpr = expr as ElementaryTypeNameExpression;
        if (typeExpr.typeName !== 'address') return false;

        // Ensure there is a single Literal argument.
        if (funcCall.vArguments.length !== 1) return false;

        const arg = funcCall.vArguments[0];
        const argType = this.getNodeType(arg);
        
        if (argType !== 'Literal') return false;

        const literal = arg as Literal;
        // Only numeric literals are targeted; strings and bools are excluded.
        if (literal.kind !== 'number') return false;

        return true;
    }

    /**
     * Get the node type with a constructor.name fallback.
     */
    private getNodeType(node: ASTNode): string {
        return node.type || (node.constructor && node.constructor.name) || 'Unknown';
    }

    /**
     * Collect FunctionCall nodes.
     */
    private findAllAddressLiteralConversions(sourceUnit: SourceUnit): FunctionCall[] {
        const results: FunctionCall[] = [];

        const traverse = (node: ASTNode) => {
            if (this.isAddressLiteralConversion(node)) {
                results.push(node as FunctionCall);
            }

            const children = (node as any).children || [];
            for (const child of children) {
                if (child) {
                    traverse(child);
                }
            }
        };

        traverse(sourceUnit);
        return results;
    }

    /**
     * Compute the literal value modulo 2^160 and convert it to an address hex string.
     * @param literalValue - The literal value as a decimal string, hexadecimal string, or negative number
     * @returns A normalized address hex string (0x...)
     */
    private normalizeAddressLiteral(literalValue: string): string {
        let value: bigint;

        // Parse the value.
        // Handle negative hexadecimal values such as -0x1.
        if (literalValue.startsWith('-0x') || literalValue.startsWith('-0X')) {
            // Negative hexadecimal: -0x1 → BigInt('-1') and then modulo.
            const hexPart = literalValue.slice(1); // "-0x1" → "0x1"
            value = -BigInt(hexPart);
        } else if (literalValue.startsWith('0x') || literalValue.startsWith('0X')) {
            // Hexadecimal.
            value = BigInt(literalValue);
        } else {
            // Decimal, including negative values.
            value = BigInt(literalValue);
        }

        // Compute modulo 2^160 to reproduce Solidity 0.7 behavior.
        const ADDRESS_MAX = BigInt('0x10000000000000000000000000000000000000000'); // 2^160
        let normalized = value % ADDRESS_MAX;

        // Convert negative values to the equivalent positive value.
        if (normalized < 0n) {
            normalized += ADDRESS_MAX;
        }

        // Convert to a hexadecimal string with 40 characters and zero padding.
        const hexString = normalized.toString(16).padStart(40, '0');
        
        // Convert to checksum format, which is preferred in 0.8.
        return this.toChecksumAddress('0x' + hexString);
    }

    /**
     * Convert an address to checksum format.
     * EIP-55: Mixed-case checksum address encoding
     * https://eips.ethereum.org/EIPS/eip-55
     */
    private toChecksumAddress(address: string): string {
        const crypto = require('crypto');
        
        // Remove the "0x" prefix.
        const addr = address.toLowerCase().replace('0x', '');
        
        // Compute the Keccak-256 hash.
        const hash = crypto.createHash('sha3-256').update(addr).digest('hex');
        
        let checksumAddress = '0x';
        for (let i = 0; i < addr.length; i++) {
            // Uppercase when the ith hash nibble is 8 or greater; otherwise keep lowercase.
            if (parseInt(hash[i], 16) >= 8) {
                checksumAddress += addr[i].toUpperCase();
            } else {
                checksumAddress += addr[i];
            }
        }
        
        return checksumAddress;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformAddressLiteralInSource(
        sourceUnit: SourceUnit,
        conversions: FunctionCall[]
    ): string {
        if (conversions.length === 0) {
            return sourceUnit.sourceEntryKey;
        }

        let sourceCode = sourceUnit.sourceEntryKey;

        // Sort by descending offsets so replacements are applied from the end.
        const sorted = [...conversions].sort((a, b) => {
            const offsetA = a.src ? parseInt(a.src.split(':')[0]) : 0;
            const offsetB = b.src ? parseInt(b.src.split(':')[0]) : 0;
            return offsetB - offsetA;
        });

        for (const funcCall of sorted) {
            if (!funcCall.src) continue;

            const [offset, length] = funcCall.src.split(':').map(Number);
            const literal = funcCall.vArguments[0] as Literal;
            
            // Read the literal value.
            const literalValue = literal.value;
            
            // Compute modulo 2^160 and convert to hexadecimal.
            const addressHex = this.normalizeAddressLiteral(literalValue);
            
            // Replace with payable(ADDRESS_HEX).
            const replacement = `payable(${addressHex})`;
            
            // Apply the source replacement.
            sourceCode = 
                sourceCode.slice(0, offset) + 
                replacement + 
                sourceCode.slice(offset + length);
        }

        return sourceCode;
    }

    /**
     * Process the SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Detect address(LITERAL) patterns.
        const conversions = this.findAllAddressLiteralConversions(sourceUnit);

        if (conversions.length === 0) {
            // No conversion required.
            return;
        }

        console.log(`[AddressLiteralConversion] Found ${conversions.length} address(LITERAL) conversion(s)`);

        // Perform the source-code transformation.
        const transformedSource = this.transformAddressLiteralInSource(sourceUnit, conversions);

        // Update the SourceUnit source code.
        (sourceUnit as any).sourceEntryKey = transformedSource;

        console.log(`[APPLIED] AddressLiteralConversionUpgrader: Converted address(LITERAL) to payable(ADDRESS_HEX) (${conversions.length})`);
    }
}
