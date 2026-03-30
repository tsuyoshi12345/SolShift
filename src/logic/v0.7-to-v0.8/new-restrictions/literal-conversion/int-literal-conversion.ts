/**
 * int-literal-conversion.ts
 * 
 * Solidity 0.8 New Restriction: explicit conversion of integer literals
 * 
 * Breaking Change (0.8.0):
 * - explicit conversion between a literal and integer type T is allowed only when the value is between type(T).min and type(T).max
 * - before 0.8, uint8(300) was implicitly truncated on overflow
 * - from 0.8 onward, this becomes a compile error
 * 
 * Conversion algorithm:
 * 
 * Pattern 1: special handling for uint(-1)
 *   - uint(-1), uint256(-1) → type(uint256).max
 *   - uint8(-1) → type(uint8).max
 * 
 * Pattern 2: normalize out-of-range literals
 *   - uint8(300) → uint8(44)  // 300 % 256 = 44
 *   - int8(128) → int8(-128)  // normalize 128 into the int8 range
 * 
 * Examples:
 * - uint(-1) → type(uint256).max
 * - uint8(300) → uint8(44)
 * - int8(-200) → int8(56)
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    ElementaryTypeNameExpression,
    Literal,
    UnaryOperation,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Information about an integer type.
 */
interface IntTypeInfo {
    /** Type name (uint8, int256, etc.) */
    name: string;
    /** Whether the type is signed */
    isSigned: boolean;
    /** Bit width */
    bits: number;
    /** Minimum value */
    min: bigint;
    /** Maximum value */
    max: bigint;
}

/**
 * Upgrader that rewrites conversions such as uint(-1).
 */
export class IntLiteralConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'intLiteralConversion';
    readonly description = 'Convert out-of-range integer literal conversions for 0.7→0.8 compatibility';

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Get the node type with a constructor.name fallback.
     */
    private getNodeType(node: ASTNode): string {
        return node.type || (node.constructor && node.constructor.name) || 'Unknown';
    }

    /**
     * Get type information from an integer type name.
     */
    private getIntTypeInfo(typeName: string): IntTypeInfo | null {
        // uint or uint256
        if (typeName === 'uint' || typeName === 'uint256') {
            return {
                name: 'uint256',
                isSigned: false,
                bits: 256,
                min: 0n,
                max: (BigInt(2) ** BigInt(256)) - BigInt(1),
            };
        }

        // uintN (N = 8, 16, 24, ..., 256)
        const uintMatch = typeName.match(/^uint(\d+)$/);
        if (uintMatch) {
            const bits = parseInt(uintMatch[1]);
            if (bits >= 8 && bits <= 256 && bits % 8 === 0) {
                return {
                    name: typeName,
                    isSigned: false,
                    bits,
                    min: 0n,
                    max: (BigInt(2) ** BigInt(bits)) - BigInt(1),
                };
            }
        }

        // int or int256
        if (typeName === 'int' || typeName === 'int256') {
            return {
                name: 'int256',
                isSigned: true,
                bits: 256,
                min: -(BigInt(2) ** BigInt(255)),
                max: (BigInt(2) ** BigInt(255)) - BigInt(1),
            };
        }

        // intN (N = 8, 16, 24, ..., 256)
        const intMatch = typeName.match(/^int(\d+)$/);
        if (intMatch) {
            const bits = parseInt(intMatch[1]);
            if (bits >= 8 && bits <= 256 && bits % 8 === 0) {
                return {
                    name: typeName,
                    isSigned: true,
                    bits,
                    min: -(BigInt(2) ** BigInt(bits - 1)),
                    max: (BigInt(2) ** BigInt(bits - 1)) - BigInt(1),
                };
            }
        }

        return null;
    }

    /**
     * Check whether the FunctionCall is a literal conversion to an integer type.
     */
    private isIntLiteralConversion(node: ASTNode): node is FunctionCall {
        const nodeType = this.getNodeType(node);
        if (nodeType !== 'FunctionCall') return false;

        const funcCall = node as FunctionCall;

        // Ensure the expression is an ElementaryTypeNameExpression.
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);
        
        if (exprType !== 'ElementaryTypeNameExpression') return false;

        const typeExpr = expr as ElementaryTypeNameExpression;
        
        // Ensure the target type is an integer type.
        const typeName = typeof typeExpr.typeName === 'string' ? typeExpr.typeName : typeExpr.typeName.name;
        if (!this.getIntTypeInfo(typeName)) return false;

        // Ensure there is a single argument.
        if (funcCall.vArguments.length !== 1) return false;

        const arg = funcCall.vArguments[0];
        const argType = this.getNodeType(arg);
        
        // Pattern A: direct Literal (for example uint8(300)).
        if (argType === 'Literal') {
            const literal = arg as Literal;
            // Only numeric literals are targeted.
            if (literal.kind !== 'number') return false;
            return true;
        }

        // Pattern B: UnaryOperation(-, Literal) (for example uint256(-1)).
        if (argType === 'UnaryOperation') {
            const unaryOp = arg as UnaryOperation;
            if (unaryOp.operator === '-' && unaryOp.prefix) {
                const subExpr = unaryOp.vSubExpression;
                const subType = this.getNodeType(subExpr);
                if (subType === 'Literal') {
                    const literal = subExpr as Literal;
                    if (literal.kind === 'number') return true;
                }
            }
        }

        return false;
    }

    /**
     * Collect integer literal conversions.
     */
    private findAllIntLiteralConversions(sourceUnit: SourceUnit): FunctionCall[] {
        const results: FunctionCall[] = [];

        const traverse = (node: ASTNode) => {
            if (this.isIntLiteralConversion(node)) {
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
     * Pattern 1: special handling for cases such as uint(-1).
     * @returns A string such as type(uint256).max, or null
     */
    private checkSpecialPattern(
        typeInfo: IntTypeInfo,
        literalValue: string
    ): string | null {
        // Special handling applies only to -1.
        if (literalValue === '-1') {
            // Only for unsigned types.
            if (!typeInfo.isSigned) {
                return `type(${typeInfo.name}).max`;
            }
        }

        return null;
    }

    /**
     * Pattern 2: normalize out-of-range literals.
     * @returns The normalized value, or null when the value is already in range
     */
    private normalizeOutOfRangeLiteral(
        typeInfo: IntTypeInfo,
        literalValue: string
    ): string | null {
        let value: bigint;

        // Parse the value.
        if (literalValue.startsWith('-0x') || literalValue.startsWith('-0X')) {
            const hexPart = literalValue.slice(1);
            value = -BigInt(hexPart);
        } else if (literalValue.startsWith('0x') || literalValue.startsWith('0X')) {
            value = BigInt(literalValue);
        } else {
            value = BigInt(literalValue);
        }

        // Check whether the value is already in range.
        if (value >= typeInfo.min && value <= typeInfo.max) {
            return null; // No conversion needed.
        }

        // Normalize out-of-range values.
        const modulus = BigInt(2) ** BigInt(typeInfo.bits);
        let normalized = value % modulus;

        // Convert negative values to their positive modular equivalent.
        if (normalized < 0n) {
            normalized += modulus;
        }

        // Restore the sign for signed types.
        if (typeInfo.isSigned) {
            const halfModulus = BigInt(2) ** BigInt(typeInfo.bits - 1);
            if (normalized >= halfModulus) {
                normalized -= modulus;
            }
        }

        return normalized.toString();
    }

    /**
     * Perform the source-code transformation.
     */
    private transformIntLiteralInSource(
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
            const typeExpr = funcCall.vExpression as ElementaryTypeNameExpression;
            const arg = funcCall.vArguments[0];
            
            const typeName = typeof typeExpr.typeName === 'string' ? typeExpr.typeName : typeExpr.typeName.name;
            const typeInfo = this.getIntTypeInfo(typeName);
            
            if (!typeInfo) continue;

            // Read the literal value from the argument.
            let literalValue: string;
            const argType = this.getNodeType(arg);
            if (argType === 'UnaryOperation') {
                const unaryOp = arg as UnaryOperation;
                const subLiteral = unaryOp.vSubExpression as Literal;
                literalValue = `-${subLiteral.value}`;
            } else {
                literalValue = (arg as Literal).value;
            }

            // Pattern 1: check for special cases such as uint(-1).
            const specialReplacement = this.checkSpecialPattern(typeInfo, literalValue);
            if (specialReplacement) {
                sourceCode = 
                    sourceCode.slice(0, offset) + 
                    specialReplacement + 
                    sourceCode.slice(offset + length);
                continue;
            }

            // Pattern 2: normalize out-of-range literals.
            const normalizedValue = this.normalizeOutOfRangeLiteral(typeInfo, literalValue);
            if (normalizedValue !== null) {
                const replacement = `${typeName}(${normalizedValue})`;
                sourceCode = 
                    sourceCode.slice(0, offset) + 
                    replacement + 
                    sourceCode.slice(offset + length);
            }
        }

        return sourceCode;
    }

    /**
     * Process the SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Detect integer literal conversion patterns.
        const conversions = this.findAllIntLiteralConversions(sourceUnit);

        if (conversions.length === 0) {
            // No conversion required.
            return;
        }

        console.log(`[IntLiteralConversion] Found ${conversions.length} integer literal conversion(s)`);

        // Perform the source-code transformation.
        const transformedSource = this.transformIntLiteralInSource(sourceUnit, conversions);

        // Update the SourceUnit source code.
        (sourceUnit as any).sourceEntryKey = transformedSource;

        console.log(`[IntLiteralConversion] Transformed ${conversions.length} conversion(s)`);
    }
}
