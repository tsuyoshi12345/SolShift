/**
 * payable-conversion.ts
 * 
 * Solidity 0.8 New Restriction: restrictions on explicit conversions to payable
 * 
 * Breaking Change (0.8.0):
 * - payable(uint160), payable(bytes20), and payable(integer-literal) are disallowed
 * - you cannot change both the type category and state mutability at the same time
 * - you must go through the intermediate type address
 * 
 * Conversion algorithm:
 * - payable(uint160_val) → payable(address(uint160_val))
 * - payable(bytes20_val) → payable(address(bytes20_val))
 * - payable(integer_literal) → payable(address(integer_literal))
 * 
 * Exception:
 * - payable(0) is valid and explicitly allowed
 * 
 * Examples:
 * - payable(uint160(123)) → payable(address(uint160(123)))
 * - payable(bytes20(0x...)) → payable(address(bytes20(0x...)))
 * - payable(123) → payable(address(123))
 * - payable(0) → payable(0)  // unchanged (exception)
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    ElementaryTypeNameExpression,
    Literal,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Upgrader that rewrites direct conversions to payable to go through address.
 */
export class PayableConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'payableConversion';
    readonly description = 'Add intermediate address conversion for payable(uint160/bytes20/literal) in 0.8';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        // instance check, constructor name check, or type property check (for mocks)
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
     * Check whether the argument is the payable(0) exception case.
     */
    private isPayableZeroException(arg: ASTNode): boolean {
        const nodeType = this.getNodeType(arg);
        
        if (nodeType !== 'Literal') return false;
        
        const literal = arg as Literal;
        if (literal.kind !== 'number') return false;
        
        // Check whether the value is 0.
        const value = literal.value;
        return value === '0' || value === '0x0' || value === '0x00';
    }

    /**
     * Check whether the argument is a target conversion (uint160, bytes20, or integer literal).
     */
    private isTargetArgument(arg: ASTNode): boolean {
        const nodeType = this.getNodeType(arg);

        // Integer literal other than 0.
        if (nodeType === 'Literal') {
            const literal = arg as Literal;
            if (literal.kind === 'number') {
                // Skip payable(0) because it is a valid exception.
                if (this.isPayableZeroException(arg)) {
                    return false;
                }
                return true;
            }
            return false;
        }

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

                // Conversion to uint160 or bytes20.
                if (typeName === 'uint160' || typeName === 'bytes20') {
                    return true;
                }
            }
        }

        // For identifiers, decide based on type information.
        if (nodeType === 'Identifier') {
            const typeDesc = (arg as any).typeDescriptions;
            if (typeDesc && typeDesc.typeString) {
                const typeStr = typeDesc.typeString;
                if (typeStr === 'uint160' || typeStr === 'bytes20') {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Check whether this matches the payable(...) form.
     */
    private isPayableConversion(funcCall: FunctionCall): boolean {
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);

        if (exprType !== 'ElementaryTypeNameExpression') return false;

        const typeExpr = expr as ElementaryTypeNameExpression;
        const typeName = typeof typeExpr.typeName === 'string'
            ? typeExpr.typeName
            : typeExpr.typeName.name;

        return typeName === 'payable';
    }

    /**
     * Collect target conversions.
     */
    private collectInvalidPayableConversions(sourceUnit: SourceUnit): FunctionCall[] {
        const invalidConversions: FunctionCall[] = [];

        for (const funcCall of sourceUnit.getChildrenByType(FunctionCall, true)) {
            if (!this.isPayableConversion(funcCall)) continue;
            if (funcCall.vArguments.length !== 1) continue;

            const arg = funcCall.vArguments[0];

            if (this.isTargetArgument(arg)) {
                invalidConversions.push(funcCall);
            }
        }

        return invalidConversions;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformPayableConversionsInSource(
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

            // Get the argument.
            const arg = funcCall.vArguments[0];
            if (!arg.src) continue;

            const [argOffset, argLength] = arg.src.split(':').map(Number);
            const argCode = originalSourceCode.slice(argOffset, argOffset + argLength);

            // Build the new code: payable(ARG) → payable(address(ARG)).
            const newCode = `payable(address(${argCode}))`;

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
        // Collect invalid payable conversions.
        const invalidConversions = this.collectInvalidPayableConversions(node);

        if (invalidConversions.length === 0) {
            console.log('[PayableConversion] No invalid payable conversions found');
            return;
        }

        console.log(`[PayableConversion] Found ${invalidConversions.length} invalid payable conversion(s)`);

        // Apply the source-code transformation.
        this.transformPayableConversionsInSource(node, invalidConversions);

        console.log('[PayableConversion] Payable conversions upgraded successfully');
    }
}
