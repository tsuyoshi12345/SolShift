/**
 * nested-cast-optimizer.ts
 * 
 * AST optimization upgrader that runs at the end of the pipeline.
 * It simplifies redundant type-conversion chains accumulated across
 * multiple version-upgrade steps into the most compact form.
 * 
 * Supported patterns:
 * 1. Duplicate wrappers: T(T(x)) → T(x) — remove duplicate conversions to the same type
 * 2. Remove payable: uintN(payable(x)) → uintN(address(x)) — uintN(payable) is invalid in 0.8
 *    If x is the zero literal: uintN(payable(0)) → uintN(0)
 * 3. bytesN(payable(x)) → bytesN(address(x)) — bytesN(payable) is invalid in 0.8
 *    If x is the zero literal: bytesN(payable(0)) → bytesN(0)
 * 
 * Note: together with the parent-context checks in addressPayableConversion,
 * most redundant patterns are prevented in advance. This optimizer acts as a
 * safety net for the remaining edge cases.
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    Identifier,
    Literal,
    ElementaryTypeNameExpression,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class NestedCastOptimizer extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'nestedCastOptimizer';
    readonly description = 'Simplify redundant nested type-conversion chains into their optimal form';

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    process(node: SourceUnit, context: ASTContext): void {
        let totalFixes = 0;
        // Fixpoint loop: changing the outer layer can expose new inner patterns.
        let changed = true;
        while (changed) {
            changed = false;
            for (const funcCall of node.getChildrenByType(FunctionCall, true)) {
                if (funcCall.kind !== FunctionCallKind.TypeConversion) continue;
                if (funcCall.vArguments.length !== 1) continue;

                const targetType = this.getTargetTypeName(funcCall);
                if (!targetType) continue;

                const arg = funcCall.vArguments[0];

                // Pattern 1: remove duplicate wrappers in T(T(x)) → T(x).
                if (arg instanceof FunctionCall && arg.kind === FunctionCallKind.TypeConversion) {
                    const innerType = this.getTargetTypeName(arg);
                    if (innerType === targetType && arg.vArguments.length === 1) {
                        const innerArg = arg.vArguments[0];
                        funcCall.vArguments[0] = innerArg;
                        innerArg.parent = funcCall;
                        console.log(`[APPLIED] NestedCastOptimizer: ${targetType}(${targetType}(x)) → ${targetType}(x)`);
                        totalFixes++;
                        changed = true;
                    }
                }

                // Pattern 2: fix uintN(payable(x)) or bytesN(payable(x)).
                if (/^(u?int\d*|bytes\d+)$/.test(targetType) && this.isPayableCall(arg)) {
                    const payableArg = (arg as FunctionCall).vArguments[0];

                    if (this.isZeroLiteral(payableArg)) {
                        // uintN(payable(0)) → uintN(0)
                        funcCall.vArguments[0] = payableArg;
                        payableArg.parent = funcCall;
                        console.log(`[APPLIED] NestedCastOptimizer: ${targetType}(payable(0)) → ${targetType}(0)`);
                    } else {
                        // uintN(payable(x)) → uintN(address(x))
                        this.replacePayableWithAddress(funcCall, arg as FunctionCall, context);
                        console.log(`[APPLIED] NestedCastOptimizer: ${targetType}(payable(x)) → ${targetType}(address(x))`);
                    }
                    totalFixes++;
                    changed = true;
                }
            }
        }
        if (totalFixes > 0) {
            console.log(`[NestedCastOptimizer] Optimized ${totalFixes} nested cast(s)`);
        }
    }

    private getTargetTypeName(funcCall: FunctionCall): string | null {
        const expr = funcCall.vExpression;

        if (expr instanceof Identifier) {
            return expr.name;
        }
        if (expr instanceof ElementaryTypeNameExpression) {
            if (typeof expr.typeName === 'string') {
                return expr.typeName;
            }
            return expr.typeName.name;
        }
        return null;
    }

    private isPayableCall(node: ASTNode): boolean {
        if (!(node instanceof FunctionCall)) return false;
        if (node.kind !== FunctionCallKind.TypeConversion) return false;
        if (node.vArguments.length !== 1) return false;

        const expr = node.vExpression;
        if (expr instanceof Identifier) return expr.name === 'payable';
        if (expr instanceof ElementaryTypeNameExpression) {
            const tn = typeof expr.typeName === 'string' ? expr.typeName : expr.typeName.name;
            return tn === 'address' && expr.typeName !== 'string' &&
                typeof expr.typeName !== 'string' && expr.typeName.stateMutability === 'payable';
        }
        return false;
    }

    private isZeroLiteral(node: ASTNode): boolean {
        if (!(node instanceof Literal)) return false;
        const value = node.value;
        if (!value) return false;
        if (value === '0') return true;
        if (/^0x0+$/i.test(value)) return true;
        return false;
    }

    /**
     * Replace payable(x) with address(x).
     */
    private replacePayableWithAddress(
        parent: FunctionCall,
        payableCall: FunctionCall,
        context: ASTContext
    ): void {
        const innerArg = payableCall.vArguments[0];
        const expr = payableCall.vExpression;

        // Change payable → address.
        if (expr instanceof Identifier) {
            (expr as any).name = 'address';
            (expr as any).typeString = 'type(address)';
        } else if (expr instanceof ElementaryTypeNameExpression) {
            if (typeof expr.typeName === 'string') {
                (expr as any).typeName = 'address';
            } else {
                expr.typeName.stateMutability = 'nonpayable';
            }
        }

        // Update typeString.
        (payableCall as any).typeString = 'address';
    }
}
