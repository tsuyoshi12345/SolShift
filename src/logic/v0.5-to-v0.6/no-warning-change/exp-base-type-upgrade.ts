/**
 * 0.5 → 0.6 (no-warning-change)
 *
 * Due to the spec change where the result type of exponentiation (**) becomes
 * the type of the base, the result may differ from what 0.5 assumed
 * (the smallest type that can hold both the base and the exponent).
 *
 * Strategy: explicitly cast the base to a wider integer type before the
 * operation so the behavior stays closer to the implicit promotion used in 0.5.
 *
 * Example: uint8 a; uint16 b; a ** b  →  uint16(a) ** b
 */

import {
    ASTContext,
    ASTNode,
    BinaryOperation,
    Expression,
    FunctionCall,
    FunctionCallKind,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

type IntKind = 'int' | 'uint';

function parseIntType(typeString: string | undefined): { kind: IntKind; bits: number } | null {
    if (!typeString) return null;

    // solc-typed-ast typeString can come in forms such as "uint8", "int256", or "uint256 storage ref"
    const m = typeString.trim().match(/\b(u?int)(\d+)\b/);
    if (!m) return null;

    const kind: IntKind = m[1] === 'int' ? 'int' : 'uint';
    const bits = Number(m[2]);
    if (!Number.isFinite(bits) || bits % 8 !== 0 || bits < 8 || bits > 256) return null;

    return { kind, bits };
}

function buildIntType(kind: IntKind, bits: number): string {
    return `${kind}${bits}`;
}

export class ExponentiationBaseTypeUpgrader extends BaseASTUpgrader<BinaryOperation> {
    readonly name = 'ExponentiationBaseTypeUpgrader';
    readonly description = '0.5→0.6: explicitly cast the base of ** to a wider integer type (no-warning-change)';

    isSupportedNode(node: ASTNode): node is BinaryOperation {
        return node instanceof BinaryOperation && node.operator === '**';
    }

    process(node: BinaryOperation, context: ASTContext): void {
        const baseExpr = node.vLeftExpression as Expression;
        const expExpr = node.vRightExpression as Expression;

        const baseInfo = parseIntType((baseExpr as any).typeString);
        const expInfo = parseIntType((expExpr as any).typeString);
        if (!baseInfo || !expInfo) return;

        // "Widen the base before evaluation": match the exponent bit width while keeping the base signedness
        const targetBits = Math.max(baseInfo.bits, expInfo.bits);
        const targetType = buildIntType(baseInfo.kind, targetBits);

        const baseTypeNormalized = buildIntType(baseInfo.kind, baseInfo.bits);
        if (targetType === baseTypeNormalized) return;

        const convertedBase = this.createTypeConversion(targetType, baseExpr, context);
        if (!convertedBase) return;

          // Replace the base expression
        (node as any).vLeftExpression = convertedBase;
        (convertedBase as any).parent = node;
    }

    /**
      * Build the type-conversion FunctionCall, following the pattern used in
      * bytes-uint-conversion.ts.
     */
    private createTypeConversion(typeName: string, innerExpr: Expression, context: ASTContext): FunctionCall | null {
        try {
            let nextId = (context as any).lastId + 1;

            const typeIdentifier = new Identifier(
                nextId++,
                innerExpr.src || '0:0:0',
                `type(${typeName})`,
                undefined,
                typeName,
                -1
            );
            (context as any).register(typeIdentifier);

            const conversionCall = new FunctionCall(
                nextId++,
                innerExpr.src || '0:0:0',
                typeName,
                `t_${typeName}`,
                FunctionCallKind.TypeConversion,
                typeIdentifier,
                [innerExpr as any]
            );

            (innerExpr as any).parent = conversionCall;
            (typeIdentifier as any).parent = conversionCall;

            (context as any).register(conversionCall);
            return conversionCall;
        } catch (e) {
            console.warn(`ExponentiationBaseTypeUpgrader: failed to create type-conversion node: ${e}`);
            return null;
        }
    }
}
