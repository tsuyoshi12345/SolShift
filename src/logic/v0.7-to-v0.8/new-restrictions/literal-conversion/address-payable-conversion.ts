/**
 * address-payable-conversion.ts
 * 
 * Solidity 0.8 New Restriction: address(literal) now yields a non-payable address
 * 
 * Breaking Change (0.8.0):
 * - before 0.8, address(literal) returned address payable
 * - from 0.8 onward, address(literal) returns a non-payable address
 * - to obtain a payable address, you must use payable(literal)
 * 
 * Conversion algorithm:
 * 1. Detect the address(LITERAL) form
 * 2. Change the ElementaryTypeName node stateMutability to "payable"
 * 3. Let ASTWriter emit payable(LITERAL)
 * 
 * ASTWriter behavior (ElementaryTypeNameWriter):
 *   when target >= 0.6.0, name === "address", and the parent is ElementaryTypeNameExpression:
 *     stateMutability === "payable" → emit "payable"
 *     otherwise → emit "address"
 * 
 * Examples:
 * - address(0) → payable(0)
 * - address(123) → payable(123)
 * - address(0x1234567890123456789012345678901234567890) → payable(0x1234567890123456789012345678901234567890)
 * 
 * Note: 
 * - AddressLiteralConversionUpgrader normalizes out-of-range values
 * - this upgrader converts every address(literal) to payable
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    ElementaryTypeNameExpression,
    ElementaryTypeName,
    Identifier,
    Literal,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Upgrader that converts address(LITERAL) to payable(LITERAL).
 */
export class AddressPayableConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'addressPayableConversion';
    readonly description = 'Convert address(LITERAL) to payable(LITERAL) for 0.7→0.8 compatibility (address type change)';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Get the node type, including compatibility with mocks.
     */
    private getNodeType(node: ASTNode): string {
        return (node as any).type || node.constructor.name;
    }

    /**
     * Get the type name string from an ElementaryTypeNameExpression.
     * v0.6+ AST: typeName is an ElementaryTypeName object, so read .name.
     * Pre-v0.6 AST: typeName is a string, so return it directly.
     */
    private getTypeNameString(typeExpr: ElementaryTypeNameExpression): string {
        if (typeof typeExpr.typeName === 'string') {
            return typeExpr.typeName;
        }
        return typeExpr.typeName.name;
    }

    /**
     * Check whether this matches the address(LITERAL) form.
     */
    private isAddressLiteralCall(funcCall: FunctionCall): boolean {
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);

        // It must be an ElementaryTypeNameExpression.
        if (exprType !== 'ElementaryTypeNameExpression') return false;

        const typeExpr = expr as ElementaryTypeNameExpression;

        // Ensure the type name is "address".
        // typeName is either a string (pre-v0.6) or an ElementaryTypeName object (v0.6+).
        if (this.getTypeNameString(typeExpr) !== 'address') return false;

        // Ensure there is a single Literal argument.
        if (funcCall.vArguments.length !== 1) return false;

        const arg = funcCall.vArguments[0];
        const argType = this.getNodeType(arg);

        if (argType !== 'Literal') return false;

        const literal = arg as Literal;
        // Only numeric literals are targeted.
        if (literal.kind !== 'number') return false;

        return true;
    }

    /**
     * Collect conversion targets.
     */
    private collectConversions(sourceUnit: SourceUnit): FunctionCall[] {
        const conversions: FunctionCall[] = [];

        for (const funcCall of sourceUnit.getChildrenByType(FunctionCall, true)) {
            if (this.isAddressLiteralCall(funcCall)) {
                // Skip when the parent is a uint/int/bytes type conversion.
                // In Solidity 0.8, uint160(address(0)) is valid,
                // but uint160(payable(0)) is invalid.
                if (this.isInsideNonAddressTypeConversion(funcCall)) {
                    console.log(`[AddressPayableConversion] Skipped address(literal) inside non-address type conversion`);
                    continue;
                }
                conversions.push(funcCall);
            }
        }

        return conversions;
    }

    /**
     * Check whether the parent of the FunctionCall is a uint/int/bytes type conversion.
     * Example: do not convert address(0) to payable inside uint160(address(0)).
     */
    private isInsideNonAddressTypeConversion(funcCall: FunctionCall): boolean {
        const parent = funcCall.parent;
        if (!(parent instanceof FunctionCall)) return false;
        if (parent.kind !== FunctionCallKind.TypeConversion) return false;
        if (parent.vArguments.length !== 1 || parent.vArguments[0] !== funcCall) return false;

        const parentExpr = parent.vExpression;
        let parentTypeName: string | null = null;

        if (parentExpr instanceof ElementaryTypeNameExpression) {
            parentTypeName = typeof parentExpr.typeName === 'string'
                ? parentExpr.typeName
                : parentExpr.typeName.name;
        } else if (parentExpr instanceof Identifier) {
            parentTypeName = parentExpr.name;
        }

        if (!parentTypeName) return false;

        // Skip address→payable conversion inside uint/int/bytes type conversions.
        return /^(u?int\d*|bytes\d+)$/.test(parentTypeName);
    }

    /**
     * Modify AST nodes to convert address(LITERAL) to payable(LITERAL).
     * 
     * In ElementaryTypeNameWriter, when target >= 0.6.0,
     * name === "address", and the parent is ElementaryTypeNameExpression:
     *   stateMutability === "payable" → emit "payable"
     * By using that behavior and changing only stateMutability to "payable",
     * ASTWriter emits payable(LITERAL) correctly.
     */
    private transformToPayable(conversions: FunctionCall[]): void {
        for (const funcCall of conversions) {
            const typeExpr = funcCall.vExpression as ElementaryTypeNameExpression;

            if (typeof typeExpr.typeName === 'string') {
                // Pre-v0.6 AST: typeName is a string, so replace it directly with "payable".
                (typeExpr as any).typeName = 'payable';
            } else {
                // v0.6+ AST: typeName is an ElementaryTypeName object.
                // Change stateMutability to "payable".
                typeExpr.typeName.stateMutability = 'payable';
            }
        }
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        // Collect conversion targets.
        const conversions = this.collectConversions(node);

        if (conversions.length === 0) {
            console.log('[AddressPayableConversion] No address(literal) calls found');
            return;
        }

        console.log(`[AddressPayableConversion] Found ${conversions.length} address(literal) call(s)`);

        // Transform by modifying AST nodes.
        this.transformToPayable(conversions);

        console.log(`[AddressPayableConversion] Transformed ${conversions.length} call(s) to payable (AST node modification)`);
    }
}
