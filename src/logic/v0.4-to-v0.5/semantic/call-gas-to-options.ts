/**
 * CallGasToOptionsUpgrader
 *
 * Since Tangerine Whistle, external calls forward all available gas by default.
 * This upgrader converts legacy chains such as `.call.gas(amount)` into
 * the FunctionCallOptions syntax, for example `.call{gas: amount}`.
 *
 * Breaking change excerpt:
 *   External function calls forward all available gas starting from Tangerine Whistle.
 *
 * Legacy syntax (0.4.x):
 *   address.call.gas(10000)(data)
 *   address.call.value(1 ether).gas(10000)(data)
 *   address.call.gas(10000).value(1 ether)(data)
 *
 * New syntax (0.5.x+):
 *   address.call{gas: 10000}(data)
 *   address.call{value: 1 ether, gas: 10000}(data)
 *
 * AST transformation:
 *   Old: FunctionCall(FunctionCall(MemberAccess(.gas), [amount]), [data])
 *   New: FunctionCall(FunctionCallOptions(MemberAccess(.call), {gas: amount}), [data])
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    FunctionCall,
    MemberAccess,
    Identifier,
    Expression,
    FunctionCallKind,
    FunctionCallOptions
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class CallGasToOptionsUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'CallGasToOptionsUpgrader';
    readonly description = 'Convert .call.gas(...) to .call{gas: ...}';

    private context: ASTContext | null = null;
    private nextIdCounter: number = 0;
    private processedNodes: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.context = context;
        this.nextIdCounter = context.lastId + 1;
        this.processedNodes.clear();
        this.processNode(sourceUnit);
    }

    private getNextId(): number {
        return this.nextIdCounter++;
    }

    private processNode(node: ASTNode): void {
        // Check FunctionCall nodes, starting from the outermost call.
        if (node instanceof FunctionCall) {
            this.tryTransformOuterCall(node);
        }
        for (const child of node.children) {
            this.processNode(child);
        }
    }

    /**
     * Detect and rewrite .gas/.value patterns starting from the outer FunctionCall.
     *
     * Legacy syntax: addr.call.gas(10000)(data) or addr.call.value(1).gas(10000)(data)
     * In these cases, the vExpression of the outermost FunctionCall is a FunctionCall for .gas() or .value().
     */
    private tryTransformOuterCall(outerCall: FunctionCall): void {
        if (this.processedNodes.has(outerCall.id)) return;

        // Check whether the vExpression of the outer call is an inner FunctionCall.
        // In the case of addr.call.gas(10000)(data):
        //   outerCall = FunctionCall([data])
        //   outerCall.vExpression = FunctionCall(MemberAccess(.gas), [10000])
        const innerExpr = outerCall.vExpression;
        if (!(innerExpr instanceof FunctionCall)) return;

        // Parse the .gas() / .value() chain.
        const chainInfo = this.parseGasValueChain(innerExpr);
        if (!chainInfo) return;

        const { callMemberAccess, gasExpr, valueExpr } = chainInfo;

        // Skip when no options were found.
        if (!gasExpr && !valueExpr) return;

        // Build the FunctionCallOptions node.
        const optsMap = new Map<string, Expression>();
        if (valueExpr) optsMap.set('value', valueExpr);
        if (gasExpr) optsMap.set('gas', gasExpr);

        const optsNode = new FunctionCallOptions(
            this.getNextId(),
            outerCall.src,
            callMemberAccess.typeString || '',
            undefined,
            callMemberAccess,  // MemberAccess for .call.
            optsMap
        );
        optsNode.context = this.context;
        (callMemberAccess as any).parent = optsNode;
        for (const value of optsNode.vOptions) {
            (value as any).parent = optsNode;
        }

        // Replace the vExpression of the outer call with FunctionCallOptions.
        (outerCall as any).vExpression = optsNode;
        (optsNode as any).parent = outerCall;

        this.processedNodes.add(outerCall.id);
    }

    /**
     * Parse a chain of .gas() / .value() calls.
     *
     * Patterns:
     *   1. addr.call.gas(amount) -> MemberAccess(.call) + gas
     *   2. addr.call.value(amount) -> MemberAccess(.call) + value
     *   3. addr.call.value(v).gas(g) -> MemberAccess(.call) + value + gas
     *   4. addr.call.gas(g).value(v) -> MemberAccess(.call) + gas + value
     */
    private parseGasValueChain(call: FunctionCall): {
        callMemberAccess: MemberAccess;
        gasExpr: Expression | null;
        valueExpr: Expression | null;
    } | null {
        let gasExpr: Expression | null = null;
        let valueExpr: Expression | null = null;
        let current: Expression = call;

        // Walk the chain backward.
        while (current instanceof FunctionCall) {
            const expr = current.vExpression;
            if (!(expr instanceof MemberAccess)) break;

            const memberName = expr.memberName;
            const args = current.vArguments;

            if (memberName === 'gas' && args.length === 1) {
                gasExpr = args[0];
                current = expr.vExpression;
            } else if (memberName === 'value' && args.length === 1) {
                valueExpr = args[0];
                current = expr.vExpression;
            } else if (memberName === 'call' || memberName === 'delegatecall' || memberName === 'staticcall') {
                // Reached .call, .delegatecall, or .staticcall.
                // At this point current is a FunctionCall, but the MemberAccess is what we need.
                return {
                    callMemberAccess: expr,
                    gasExpr,
                    valueExpr
                };
            } else {
                break;
            }
        }

        // Check whether the remaining MemberAccess is .call/.delegatecall/.staticcall.
        if (current instanceof MemberAccess) {
            const memberName = current.memberName;
            if (memberName === 'call' || memberName === 'delegatecall' || memberName === 'staticcall') {
                return {
                    callMemberAccess: current,
                    gasExpr,
                    valueExpr
                };
            }
        }

        return null;
    }
}
