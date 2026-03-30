/**
 * Zero-length fixed-size array upgrader
 *
 * As of Solidity 0.5, zero-length fixed-size arrays are disallowed.
 * This upgrader converts zero-length fixed arrays into dynamic arrays.
 *
 * Original change note:
 *   Fixed-size arrays with length zero are no longer allowed.
 *
 * Transformation examples:
 *   uint[0] arr;         → uint[] arr;
 *   bytes32[0] data;     → bytes32[] data;
 *   address[0] addrs;    → address[] addrs;
 *   MyStruct[0] items;   → MyStruct[] items;
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *       "Fixed-size arrays with length zero are now disallowed."
 */
import {
    ASTContext,
    ASTNode,
    ArrayTypeName,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class ZeroLengthArrayUpgrader extends BaseASTUpgrader<ArrayTypeName> {
    readonly name = 'ZeroLengthArrayUpgrader';
    readonly description = 'Convert zero-length fixed arrays to dynamic arrays (uint[0] → uint[])';

    // Track converted arrays.
    private convertedArrays: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is ArrayTypeName {
        return node instanceof ArrayTypeName;
    }

    process(node: ArrayTypeName, context: ASTContext): void {
        // Skip if this node has already been processed.
        if (this.convertedArrays.has(node.id)) {
            return;
        }

        // Check whether vLength exists, which only applies to fixed-size arrays.
        const lengthNode = node.vLength;
        if (!lengthNode) {
            // Skip dynamic arrays.
            return;
        }

        // Check whether the length is zero.
        if (!this.isZeroLength(lengthNode)) {
            return;
        }

        // Convert a detected zero-length fixed array.
        this.convertToDynamicArray(node, context);
        this.convertedArrays.add(node.id);

        // Log the conversion.
        const baseTypeName = this.getBaseTypeName(node);
        console.warn(
            `[ZeroLengthArray] ${baseTypeName}[0] → ${baseTypeName}[] (id: ${node.id})`
        );
    }

    /**
     * Check whether the array length is zero.
     */
    private isZeroLength(lengthNode: ASTNode): boolean {
        // Handle literal length nodes.
        if (lengthNode instanceof Literal) {
            // Check numeric literals.
            if (lengthNode.kind === LiteralKind.Number) {
                const value = lengthNode.value;
                // Values such as "0", "0x0", or "0x00"
                if (value === '0' || value === '0x0' || value === '0x00') {
                    return true;
                }
                // Parse numerically.
                try {
                    const numValue = parseInt(value, 10);
                    if (numValue === 0) {
                        return true;
                    }
                } catch {
                    // Ignore unparseable values.
                }
            }
            return false;
        }

        // Check the direct value property.
        if ((lengthNode as any).value !== undefined) {
            const value = (lengthNode as any).value;
            if (value === '0' || value === 0) {
                return true;
            }
        }

        // Check hexValue as well.
        if ((lengthNode as any).hexValue !== undefined) {
            const hexValue = (lengthNode as any).hexValue;
            // "30" is ASCII for '0'.
            if (hexValue === '30' || hexValue === '00') {
                return true;
            }
        }

        return false;
    }

    /**
     * Convert a fixed-size array to a dynamic array.
     */
    private convertToDynamicArray(node: ArrayTypeName, context: ASTContext): void {
        // Remove vLength to make the array dynamic.
        (node as any).vLength = undefined;

        // Update typeString, for example "uint256[0]" → "uint256[]".
        if (node.typeString) {
            const newTypeString = node.typeString.replace(/\[\d+\]$/, '[]');
            (node as any).typeString = newTypeString;
        }
    }

    /**
     * Get the base type name for logging.
     */
    private getBaseTypeName(node: ArrayTypeName): string {
        const baseType = node.vBaseType;
        
        if ((baseType as any).name) {
            return (baseType as any).name;
        }
        
        if (baseType.typeString) {
            // Strip the array suffix.
            return baseType.typeString.replace(/\[\d*\]/g, '');
        }

        return 'unknown';
    }

    /**
     * Get the set of converted array IDs.
     */
    getConvertedArrays(): Set<number> {
        return this.convertedArrays;
    }
}
