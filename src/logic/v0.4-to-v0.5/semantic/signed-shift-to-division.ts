/**
 * SignedShiftToDivisionUpgrader
 *
 * Solidity 0.5.0 breaking change:
 * Right shifts on signed integers (`>>`) now use arithmetic shifting,
 * rounding toward negative infinity.
 * In 0.4.x, signed `>>` rounded toward zero,
 * so preserving the old behavior requires converting the shift to division.
 *
 * Breaking change excerpt:
 *   Signed right shift now uses proper arithmetic shift semantics, rounding
 *   toward negative infinity instead of toward zero. Dedicated opcodes for
 *   signed and unsigned shifts exist from Constantinople onward, but are
 *   currently emulated by Solidity.
 *
 * Example transformations:
 *   int x = y >> 2;  ->  int x = y / 4;      (2^2 = 4)
 *   int x = y >> n;  ->  int x = y / (2**n); (dynamic shift amount)
 *
 * Notes:
 * - No conversion is needed for `uint` (unsigned integers), because behavior is unchanged
 * - The conversion is applied only to `int` (signed integers)
 */

import {
    ASTNode,
    BinaryOperation,
    Literal,
    LiteralKind,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Upgrader that converts signed right shifts to division.
 */
export class SignedShiftToDivisionUpgrader extends BaseASTUpgrader<BinaryOperation> {
    readonly name = 'SignedShiftToDivisionUpgrader';
    readonly description = 'Convert signed right shifts (>>) to division for the 0.5.0 arithmetic-shift change';

    /**
     * Determine whether the node is a supported target.
     * - BinaryOperation whose operator is ">>"
     * - Left operand has a signed integer type (`int*`)
     */
    isSupportedNode(node: ASTNode): node is BinaryOperation {
        if (!(node instanceof BinaryOperation)) {
            return false;
        }
        
        if (node.operator !== '>>') {
            return false;
        }
        
        // Check the type of the left operand.
        const leftType = this.getExpressionType(node.vLeftExpression);
        return this.isSignedIntegerType(leftType);
    }

    /**
     * Rewrite `x >> n` as `x / (2**n)`.
     */
    process(node: BinaryOperation): void {
        const rightExpr = node.vRightExpression;
        
        // If the shift amount is constant, compute 2^n directly.
        const shiftAmount = this.getConstantValue(rightExpr);
        
        if (shiftAmount !== null && shiftAmount >= 0 && shiftAmount <= 256) {
            // Constant shift: x >> 2 -> x / 4.
            const divisor = BigInt(2) ** BigInt(shiftAmount);
            this.convertToDivisionWithConstant(node, divisor);
        } else {
            // Dynamic shift: x >> n -> x / (2**n).
            this.convertToDivisionWithExponent(node);
        }
        
        console.log(`  [SignedShiftToDivision] converted signed right shift to division`);
    }

    /**
     * Get the type of an expression.
     */
    private getExpressionType(expr: Expression): string {
        // Read type information from the typeString property.
        const typeString = (expr as any).typeString;
        if (typeString) {
            return typeString;
        }
        
        // Fall back to typeDescriptions for older AST formats.
        const typeDescriptions = (expr as any).typeDescriptions;
        if (typeDescriptions?.typeString) {
            return typeDescriptions.typeString;
        }
        
        return '';
    }

    /**
     * Check whether the type is a signed integer type.
     */
    private isSignedIntegerType(typeString: string): boolean {
        if (!typeString) {
            return false;
        }
        
        // Match int, int8, int16, ..., int256.
        // Exclude uint.
        const signedIntPattern = /^int(\d+)?$/;
        
        // Extract the base type from the type string.
        const baseType = typeString.split(' ')[0];
        
        return signedIntPattern.test(baseType);
    }

    /**
     * Get the constant value when the expression is a Literal.
     */
    private getConstantValue(expr: Expression): number | null {
        if (expr instanceof Literal) {
            const value = expr.value;
            if (value !== undefined && /^\d+$/.test(value)) {
                return parseInt(value, 10);
            }
        }
        return null;
    }

    /**
     * Convert a constant shift to division: `x >> 2` -> `x / 4`.
     */
    private convertToDivisionWithConstant(node: BinaryOperation, divisor: bigint): void {
        // Change the operator to /.
        (node as any).operator = '/';
        
        // Replace the right operand with a constant literal.
        const divisorLiteral = this.createNumberLiteral(divisor.toString(), node);
        
        // Replace vRightExpression with the new literal.
        this.replaceExpression(node, 'vRightExpression', divisorLiteral);
    }

    /**
     * Convert to division using exponentiation: `x >> n` -> `x / (2**n)`.
     */
    private convertToDivisionWithExponent(node: BinaryOperation): void {
        // Change the operator to /.
        (node as any).operator = '/';
        
        // Build the exponentiation expression 2**n.
        const twoLiteral = this.createNumberLiteral('2', node);
        const exponentExpr = this.createExponentiation(twoLiteral, node.vRightExpression, node);
        
        // Replace the right operand with the exponentiation expression.
        this.replaceExpression(node, 'vRightExpression', exponentExpr);
    }

    /**
     * Create a numeric literal.
     * Constructor: (id, src, typeString, typeIdentifier, kind, hexValue, value, subdenomination?, raw?)
     */
    private createNumberLiteral(value: string, referenceNode: ASTNode): Literal {
        // Compute the hexadecimal representation of the value.
        const hexValue = parseInt(value, 10).toString(16);
        
        const literal = new Literal(
            this.generateId(),
            referenceNode.src,
            `int_const ${value}`,
            `t_rational_${value}_by_1`,  // typeIdentifier
            LiteralKind.Number,
            hexValue,  // hexValue
            value      // value
        );
        return literal;
    }

    /**
     * Create an exponentiation expression (`base ** exponent`).
     * Constructor: (id, src, typeString, typeIdentifier, operator, leftExpression, rightExpression, userFunction?, raw?)
     */
    private createExponentiation(
        base: Expression,
        exponent: Expression,
        referenceNode: ASTNode
    ): BinaryOperation {
        const exponentiationExpr = new BinaryOperation(
            this.generateId(),
            referenceNode.src,
            'uint256',  // 2**n is always a positive integer.
            't_uint256',  // typeIdentifier
            '**',
            base,
            exponent
        );
        return exponentiationExpr;
    }

    /**
     * Helper to replace an expression.
     */
    private replaceExpression(
        parent: BinaryOperation,
        propertyName: 'vLeftExpression' | 'vRightExpression',
        newExpr: Expression
    ): void {
        // Use the setter provided by solc-typed-ast.
        if (propertyName === 'vRightExpression') {
            (parent as any).vRightExpression = newExpr;
        } else {
            (parent as any).vLeftExpression = newExpr;
        }
    }

    /**
     * Generate a unique ID.
     */
    private generateId(): number {
        return Math.floor(Math.random() * 1000000) + 100000;
    }
}
