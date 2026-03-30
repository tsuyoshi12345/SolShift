/**
 * explicit-type-conversion.ts
 * 
 * Solidity 0.8 New Restriction: explicit type conversion restrictions
 * 
 * Breaking Change (0.8.0):
 * - a type conversion can change at most one of sign, width, or type category (int, address, bytesNN)
 * - if multiple changes are required, the conversion must go through an intermediate type
 * 
 * Conversion algorithm:
 * 
 * 1. Integer-to-integer conversions (sign and width changed together):
 *    - uint16(int8) → uint16(int16(int8))    // keep sign, widen first
 *    - int16(uint8) → int16(uint16(uint8))  // keep sign, widen first
 * 
 * 2. Address and integer conversions (category and width changed together):
 *    - address(uint256) → address(uint160(uint256))
 *    - uint256(address) → uint256(uint160(address))
 * 
 * 3. Contract type and integer conversions:
 *    - uint256(MyContract) → uint256(uint160(address(MyContract)))
 * 
 * Examples:
 * - uint16(int8(-1)) → uint16(int16(int8(-1)))
 * - address(uint256(123)) → address(uint160(uint256(123)))
 * - uint(myAddr) → uint(uint160(myAddr))
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    ElementaryTypeNameExpression,
    Identifier,
    UserDefinedTypeName,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Structure representing type information.
 */
interface TypeInfo {
    category: 'int' | 'uint' | 'address' | 'contract' | 'bytes' | 'unknown';
    bits?: number;      // Bit width for int/uint types.
    isSigned?: boolean; // Signedness for int/uint types.
    name: string;       // Original type name.
}

/**
 * Upgrader for explicit type conversion restrictions.
 */
export class ExplicitTypeConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'explicitTypeConversion';
    readonly description = 'Add intermediate type conversions for 0.8 explicit conversion restrictions (sign/width/category changes)';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Get the node type.
     */
    private getNodeType(node: ASTNode): string {
        return (node as any).type || node.constructor.name;
    }

    /**
     * Extract type information from a type name.
     */
    private parseTypeInfo(typeName: string): TypeInfo {
        // uint8-uint256
        const uintMatch = typeName.match(/^uint(\d+)?$/);
        if (uintMatch) {
            const bits = uintMatch[1] ? parseInt(uintMatch[1]) : 256;
            return { category: 'uint', bits, isSigned: false, name: typeName };
        }

        // int8-int256
        const intMatch = typeName.match(/^int(\d+)?$/);
        if (intMatch) {
            const bits = intMatch[1] ? parseInt(intMatch[1]) : 256;
            return { category: 'int', bits, isSigned: true, name: typeName };
        }

        // address / address payable
        if (typeName === 'address' || typeName === 'address payable') {
            return { category: 'address', bits: 160, name: typeName };
        }

        // bytes1-bytes32
        const bytesMatch = typeName.match(/^bytes(\d+)$/);
        if (bytesMatch) {
            const n = parseInt(bytesMatch[1]);
            return { category: 'bytes', bits: n * 8, name: typeName };
        }

        return { category: 'unknown', name: typeName };
    }

    /**
     * Check whether the FunctionCall is a type conversion.
     */
    private isTypeConversion(funcCall: FunctionCall): boolean {
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);

        // ElementaryTypeNameExpression (int, uint, address, etc.)
        if (exprType === 'ElementaryTypeNameExpression') return true;

        // UserDefinedTypeName (contract type)
        if (exprType === 'Identifier' || exprType === 'UserDefinedTypeName') {
            // May be a contract type.
            return true;
        }

        return false;
    }

    /**
     * Get type information for the argument.
     */
    private getArgumentTypeInfo(arg: ASTNode, context: ASTContext): TypeInfo | null {
        const nodeType = this.getNodeType(arg);

        // Another type-conversion FunctionCall.
        if (nodeType === 'FunctionCall') {
            const innerCall = arg as FunctionCall;
            const innerExpr = innerCall.vExpression;
            const innerExprType = this.getNodeType(innerExpr);

            if (innerExprType === 'ElementaryTypeNameExpression') {
                const typeExpr = innerExpr as ElementaryTypeNameExpression;
                const typeName = typeof typeExpr.typeName === 'string' 
                    ? typeExpr.typeName 
                    : typeExpr.typeName.name;
                return this.parseTypeInfo(typeName);
            }

            if (innerExprType === 'Identifier') {
                const ident = innerExpr as Identifier;
                // May be a contract name.
                return { category: 'contract', name: ident.name };
            }
        }

        // For identifiers, skip if the type cannot be inferred.
        if (nodeType === 'Identifier') {
            const ident = arg as Identifier;
            // Resolving variable types directly is more involved, so this is a conservative fallback.
            // In practice, type information may still be available via AST typeDescriptions.
            const typeDesc = (arg as any).typeDescriptions;
            if (typeDesc && typeDesc.typeString) {
                const typeStr = typeDesc.typeString;

                // address
                if (typeStr.includes('address')) {
                    return { category: 'address', bits: 160, name: 'address' };
                }

                // uint/int
                const uintMatch = typeStr.match(/uint(\d+)/);
                if (uintMatch) {
                    const bits = parseInt(uintMatch[1]);
                    return { category: 'uint', bits, isSigned: false, name: `uint${bits}` };
                }
                const intMatch = typeStr.match(/int(\d+)/);
                if (intMatch) {
                    const bits = parseInt(intMatch[1]);
                    return { category: 'int', bits, isSigned: true, name: `int${bits}` };
                }

                // contract
                if (typeStr.startsWith('contract ')) {
                    return { category: 'contract', bits: 160, name: typeStr.replace('contract ', '') };
                }
            }
            return null;
        }

        return null;
    }

    /**
     * Check whether the conversion is invalid because it includes multiple changes.
     */
    private isInvalidConversion(targetType: TypeInfo, sourceType: TypeInfo): boolean {
        // unknown types cannot be evaluated reliably.
        if (targetType.category === 'unknown' || sourceType.category === 'unknown') {
            return false;
        }

        let changes = 0;

        // Category change.
        if (targetType.category !== sourceType.category) {
            // Special case: treat int and uint as the same category.
            const isSameIntCategory = 
                (targetType.category === 'int' || targetType.category === 'uint') &&
                (sourceType.category === 'int' || sourceType.category === 'uint');
            
            if (!isSameIntCategory) {
                changes++;
            }
        }

        // Width change.
        if (targetType.bits !== undefined && sourceType.bits !== undefined) {
            if (targetType.bits !== sourceType.bits) {
                changes++;
            }
        }

        // Sign change (int/uint only).
        if (targetType.isSigned !== undefined && sourceType.isSigned !== undefined) {
            if (targetType.isSigned !== sourceType.isSigned) {
                changes++;
            }
        }

        return changes > 1;
    }

    /**
     * Determine the intermediate type.
     */
    private getIntermediateType(targetType: TypeInfo, sourceType: TypeInfo): string {
        // Case 1: integer-to-integer conversion with both sign and width changes.
        if ((targetType.category === 'int' || targetType.category === 'uint') &&
            (sourceType.category === 'int' || sourceType.category === 'uint')) {

            // When both sign and width change.
            if (targetType.isSigned !== sourceType.isSigned && 
                targetType.bits !== sourceType.bits) {

                // Preserve the source sign while widening to the target width first.
                const intermediateCategory = sourceType.isSigned ? 'int' : 'uint';
                return `${intermediateCategory}${targetType.bits}`;
            }
        }

        // Case 2: address ↔ uint conversions.
        if (targetType.category === 'address' && 
            (sourceType.category === 'uint' || sourceType.category === 'int')) {
            return 'uint160';
        }

        if ((targetType.category === 'uint' || targetType.category === 'int') && 
            sourceType.category === 'address') {
            return 'uint160';
        }

        // Case 3: contract → uint conversion.
        if ((targetType.category === 'uint' || targetType.category === 'int') && 
            sourceType.category === 'contract') {
            // contract → address → uint160 → uint256
            // First convert to address.
            return 'address';
        }

        return '';
    }

    /**
     * Collect invalid conversions.
     */
    private collectInvalidConversions(sourceUnit: SourceUnit, context: ASTContext): FunctionCall[] {
        const invalidConversions: FunctionCall[] = [];

        for (const funcCall of sourceUnit.getChildrenByType(FunctionCall, true)) {
            if (!this.isTypeConversion(funcCall)) continue;
            if (funcCall.vArguments.length !== 1) continue;

            const expr = funcCall.vExpression;
            const exprType = this.getNodeType(expr);

            let targetTypeName: string | null = null;

            if (exprType === 'ElementaryTypeNameExpression') {
                const typeExpr = expr as ElementaryTypeNameExpression;
                targetTypeName = typeof typeExpr.typeName === 'string' 
                    ? typeExpr.typeName 
                    : typeExpr.typeName.name;
            } else if (exprType === 'Identifier') {
                // May be a contract type; skip conservatively in this implementation.
                continue;
            }

            if (!targetTypeName) continue;

            const targetTypeInfo = this.parseTypeInfo(targetTypeName);
            const arg = funcCall.vArguments[0];
            const sourceTypeInfo = this.getArgumentTypeInfo(arg, context);

            if (!sourceTypeInfo) continue;

            // Check whether this is an invalid conversion.
            if (this.isInvalidConversion(targetTypeInfo, sourceTypeInfo)) {
                invalidConversions.push(funcCall);
            }
        }

        return invalidConversions;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformInvalidConversionsInSource(
        sourceUnit: SourceUnit,
        conversions: FunctionCall[],
        context: ASTContext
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

            // Get the target type.
            const expr = funcCall.vExpression;
            const exprType = this.getNodeType(expr);
            
            let targetTypeName: string | null = null;
            if (exprType === 'ElementaryTypeNameExpression') {
                const typeExpr = expr as ElementaryTypeNameExpression;
                targetTypeName = typeof typeExpr.typeName === 'string' 
                    ? typeExpr.typeName 
                    : typeExpr.typeName.name;
            }

            if (!targetTypeName) continue;

            const targetTypeInfo = this.parseTypeInfo(targetTypeName);
            const arg = funcCall.vArguments[0];
            const sourceTypeInfo = this.getArgumentTypeInfo(arg, context);

            if (!sourceTypeInfo) continue;

            // Determine the intermediate type.
            let intermediateTypes: string[] = [];

            // Contract → uint requires two steps.
            if ((targetTypeInfo.category === 'uint' || targetTypeInfo.category === 'int') &&
                sourceTypeInfo.category === 'contract') {
                intermediateTypes = ['address', 'uint160'];
            } else {
                const intermediate = this.getIntermediateType(targetTypeInfo, sourceTypeInfo);
                if (intermediate) {
                    intermediateTypes = [intermediate];
                }
            }

            if (intermediateTypes.length === 0) continue;

            // Get the full argument from the original source code.
            const arg0 = funcCall.vArguments[0];
            if (!arg0.src) continue;
            
            const [argOffset, argLength] = arg0.src.split(':').map(Number);
            const argCode = originalSourceCode.slice(argOffset, argOffset + argLength);

            // Build the replacement code.
            let newArgCode = argCode;
            for (const intermediateType of intermediateTypes) {
                newArgCode = `${intermediateType}(${newArgCode})`;
            }

            const newCode = `${targetTypeName}(${newArgCode})`;

            replacements.push({ offset, length, newCode });
        }

        // Apply replacements in descending order.
        // No offset adjustment is needed because later replacements are processed first.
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
        const invalidConversions = this.collectInvalidConversions(node, context);

        if (invalidConversions.length === 0) {
            console.log('[ExplicitTypeConversion] No invalid type conversions found');
            return;
        }

        console.log(`[ExplicitTypeConversion] Found ${invalidConversions.length} invalid type conversion(s)`);

        // Apply the source-code transformation.
        this.transformInvalidConversionsInSource(node, invalidConversions, context);

        console.log(`[APPLIED] ExplicitTypeConversionUpgrader: rewrote conversions to use intermediate types (${invalidConversions.length})`);
    }
}
