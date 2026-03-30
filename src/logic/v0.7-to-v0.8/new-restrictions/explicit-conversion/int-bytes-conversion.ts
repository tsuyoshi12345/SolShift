/**
 * int-bytes-conversion.ts
 * 
 * Solidity 0.8 New Restriction: explicit conversion restrictions between int and bytes
 * 
 * Breaking Change (0.8.0):
 * - int80(bytes10) and bytes10(int80) are disallowed
 * - you cannot change both the type category (int/bytes) and sign at the same time
 * - the conversion must go through an intermediate uint type
 * 
 * Conversion algorithm:
 * - int80(bytes10_val) → int80(uint80(bytes10_val))
 * - bytes10(int80_val) → bytes10(uint80(int80_val))
 * 
 * Bit-width calculation:
 * - intN: N bits
 * - bytesM: M * 8 bits
 * 
 * Examples:
 * - int80(bytes10(x)) → int80(uint80(bytes10(x)))
 * - bytes10(int80(y)) → bytes10(uint80(int80(y)))
 * - int256(bytes32(z)) → int256(uint256(bytes32(z)))
 * - bytes32(int256(w)) → bytes32(uint256(int256(w)))
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    ElementaryTypeNameExpression,
    Identifier,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Type information.
 */
interface TypeInfo {
    category: 'int' | 'uint' | 'bytes' | 'unknown';
    bits: number;
    name: string;
}

/**
 * Upgrader that rewrites int↔bytes conversions to go through uint.
 */
export class IntBytesConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'intBytesConversion';
    readonly description = 'Add intermediate uint conversion for int<->bytes conversions in 0.8';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || 
               node.constructor.name === 'SourceUnit' ||
               (node as any).type === 'SourceUnit';
    }

    /**
     * Get the node type.
     */
    private getNodeType(node: ASTNode): string {
        return (node as any).type || node.constructor.name;
    }

    /**
     * Parse TypeInfo from a type name.
     */
    private parseTypeInfo(typeName: string): TypeInfo {
        // intN (signed integer)
        const intMatch = typeName.match(/^int(\d+)?$/);
        if (intMatch) {
            const bits = intMatch[1] ? parseInt(intMatch[1], 10) : 256;
            return { category: 'int', bits, name: typeName };
        }

        // uintN (unsigned integer)
        const uintMatch = typeName.match(/^uint(\d+)?$/);
        if (uintMatch) {
            const bits = uintMatch[1] ? parseInt(uintMatch[1], 10) : 256;
            return { category: 'uint', bits, name: typeName };
        }

        // bytesN (fixed-length bytes)
        const bytesMatch = typeName.match(/^bytes(\d+)$/);
        if (bytesMatch) {
            const byteCount = parseInt(bytesMatch[1], 10);
            const bits = byteCount * 8;
            return { category: 'bytes', bits, name: typeName };
        }

        return { category: 'unknown', bits: 0, name: typeName };
    }

    /**
     * Check whether this is an int↔bytes conversion.
     */
    private isIntBytesConversion(targetType: TypeInfo, sourceType: TypeInfo): boolean {
        // int → bytes
        if (targetType.category === 'bytes' && sourceType.category === 'int') {
            return true;
        }
        // bytes → int
        if (targetType.category === 'int' && sourceType.category === 'bytes') {
            return true;
        }
        return false;
    }

    /**
     * Generate the intermediate uint type.
     */
    private getIntermediateType(targetType: TypeInfo, sourceType: TypeInfo): string {
        // Get the bit width. Both sides should match, but use the target width.
        const bits = targetType.bits || sourceType.bits;
        return `uint${bits}`;
    }

    /**
     * Get type information for the argument.
     */
    private getArgumentTypeInfo(arg: ASTNode): TypeInfo | null {
        const nodeType = this.getNodeType(arg);

        // FunctionCall used as a type conversion.
        if (nodeType === 'FunctionCall') {
            const funcCall = arg as FunctionCall;
            const expr = funcCall.vExpression;
            const exprType = this.getNodeType(expr);

            if (exprType === 'ElementaryTypeNameExpression') {
                const typeExpr = expr as ElementaryTypeNameExpression;
                const typeName = typeof typeExpr.typeName === 'string'
                    ? typeExpr.typeName
                    : typeExpr.typeName.name;
                return this.parseTypeInfo(typeName);
            }
        }

        // For identifiers, use typeDescriptions when available.
        if (nodeType === 'Identifier') {
            const typeDesc = (arg as any).typeDescriptions;
            if (typeDesc && typeDesc.typeString) {
                return this.parseTypeInfo(typeDesc.typeString);
            }
        }

        // Generic typeDescriptions fallback.
        const typeDesc = (arg as any).typeDescriptions;
        if (typeDesc && typeDesc.typeString) {
            return this.parseTypeInfo(typeDesc.typeString);
        }

        return null;
    }

    /**
     * Collect target nodes.
     */
    private collectInvalidConversions(sourceUnit: SourceUnit): FunctionCall[] {
        const invalidConversions: FunctionCall[] = [];

        for (const funcCall of sourceUnit.getChildrenByType(FunctionCall, true)) {
            const expr = funcCall.vExpression;
            const exprType = this.getNodeType(expr);

            if (exprType !== 'ElementaryTypeNameExpression') continue;
            if (funcCall.vArguments.length !== 1) continue;

            const typeExpr = expr as ElementaryTypeNameExpression;
            const targetTypeName = typeof typeExpr.typeName === 'string'
                ? typeExpr.typeName
                : typeExpr.typeName.name;

            const targetType = this.parseTypeInfo(targetTypeName);
            
            // Only handle int or bytes targets.
            if (targetType.category !== 'int' && targetType.category !== 'bytes') {
                continue;
            }

            const arg = funcCall.vArguments[0];
            const sourceType = this.getArgumentTypeInfo(arg);

            if (!sourceType) continue;

            // Check int ↔ bytes conversions.
            if (this.isIntBytesConversion(targetType, sourceType)) {
                invalidConversions.push(funcCall);
            }
        }

        return invalidConversions;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformConversionsInSource(
        sourceUnit: SourceUnit,
        conversions: FunctionCall[]
    ): void {
        if (conversions.length === 0) return;

        const originalSourceCode = sourceUnit.sourceEntryKey;

        // Sort in descending order so replacements from the end do not shift later offsets.
        const sorted = [...conversions].sort((a, b) => {
            if (!a.src || !b.src) return 0;
            const [offsetA] = a.src.split(':').map(Number);
            const [offsetB] = b.src.split(':').map(Number);
            return offsetB - offsetA;
        });

        // Collect replacement information for each conversion.
        interface Replacement {
            offset: number;
            length: number;
            newCode: string;
        }
        const replacements: Replacement[] = [];

        for (const funcCall of sorted) {
            if (!funcCall.src) continue;

            const [offset, length] = funcCall.src.split(':').map(Number);

            const expr = funcCall.vExpression as ElementaryTypeNameExpression;
            const targetTypeName = typeof expr.typeName === 'string'
                ? expr.typeName
                : expr.typeName.name;

            const targetType = this.parseTypeInfo(targetTypeName);

            const arg = funcCall.vArguments[0];
            if (!arg.src) continue;

            const sourceType = this.getArgumentTypeInfo(arg);
            if (!sourceType) continue;

            const [argOffset, argLength] = arg.src.split(':').map(Number);
            const argCode = originalSourceCode.slice(argOffset, argOffset + argLength);

            // Get the intermediate type.
            const intermediateType = this.getIntermediateType(targetType, sourceType);

            // Build the replacement code: Target(Source) → Target(uint(Source)).
            const newCode = `${targetTypeName}(${intermediateType}(${argCode}))`;

            replacements.push({ offset, length, newCode });
        }

        // Apply replacements in descending order.
        let sourceCode = originalSourceCode;
        for (const { offset, length, newCode } of replacements) {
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
        // Collect invalid conversions.
        const invalidConversions = this.collectInvalidConversions(node);

        if (invalidConversions.length === 0) {
            console.log('[IntBytesConversion] No invalid int<->bytes conversions found');
            return;
        }

        console.log(`[IntBytesConversion] Found ${invalidConversions.length} invalid conversion(s)`);

        // Apply the source-code transformation.
        this.transformConversionsInSource(node, invalidConversions);

        console.log('[IntBytesConversion] Int<->bytes conversions upgraded successfully');
    }
}
