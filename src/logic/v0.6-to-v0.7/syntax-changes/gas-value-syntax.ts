/**
 * GasValueSyntaxUpgrader
 *
 * v0.6 → v0.7: syntax changes for gas/value on external calls
 *
 * Change summary:
 * - Ether and gas options for external function calls and contract creation now use new syntax
 * - The old chained syntax (.gas()/.value()) is now an error
 *
 * Conversion examples:
 *   x.f.gas(10000).value(2 ether)(arg1, arg2)
 *   → x.f{gas: 10000, value: 2 ether}(arg1, arg2)
 *
 *   addr.transfer.value(1 ether)()
 *   → addr.transfer{value: 1 ether}()
 *
 *   new Contract.value(1 ether)(arg)
 *   → new Contract{value: 1 ether}(arg)
 *
 * Conversion rules:
 * 1. Look for .gas() or .value() inside a FunctionCall chain
 * 2. Analyze the chain and extract the base call plus the gas/value options
 * 3. Create a FunctionCallOptions node and rewrite the call into the new syntax
 *
 * AST transformation:
 *   Old: FunctionCall(FunctionCall(MemberAccess(.gas), [amount]), [args])
 *       FunctionCall(FunctionCall(MemberAccess(.value), [amount]), [args])
 *   New: FunctionCall(FunctionCallOptions(base, {gas: amount, value: amount}), [args])
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    FunctionCall,
    MemberAccess,
    Expression,
    FunctionCallOptions,
    NewExpression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Result of parsing a gas/value chain.
 */
interface GasValueChainInfo {
    /** Base expression, such as x.f or new Contract. */
    baseExpression: Expression;
    /** Value passed to the gas option. */
    gasExpr: Expression | null;
    /** Value passed to the value option. */
    valueExpr: Expression | null;
}

export class GasValueSyntaxUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'GasValueSyntaxUpgrader';
    readonly description = 'Convert gas/value syntax on external calls to the new form (x.f.gas(g).value(v)() -> x.f{gas: g, value: v}())';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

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

    /**
     * Process nodes recursively.
     */
    private processNode(node: ASTNode): void {
        // Check FunctionCall nodes, starting from the outermost call.
        if (node instanceof FunctionCall) {
            this.tryTransformGasValueChain(node);
        }
        
        for (const child of node.children) {
            this.processNode(child);
        }
    }

    /**
        * Detect .gas()/.value() chains and rewrite them into the new syntax.
        *
        * Old syntax: x.f.gas(10000).value(2 ether)(arg1, arg2)
        *
        * AST structure (outer to inner):
        *   FunctionCall (outermost: actual arguments arg1, arg2)
     *     └─ vExpression: FunctionCall (.value(2 ether))
     *           └─ vExpression: MemberAccess (.value)
     *                 └─ vExpression: FunctionCall (.gas(10000))
     *                       └─ vExpression: MemberAccess (.gas)
     *                             └─ vExpression: MemberAccess (x.f)
     */
    private tryTransformGasValueChain(outerCall: FunctionCall): void {
        // Skip if already processed.
        if (this.processedNodes.has(outerCall.id)) return;

        // The outer call must point to an inner FunctionCall.
        const innerExpr = outerCall.vExpression;
        if (!(innerExpr instanceof FunctionCall)) return;

        // Parse the .gas() / .value() chain.
        const chainInfo = this.parseGasValueChain(innerExpr);
        if (!chainInfo) return;

        const { baseExpression, gasExpr, valueExpr } = chainInfo;

        // Skip if no gas/value options were found.
        if (!gasExpr && !valueExpr) return;

        // Create the FunctionCallOptions node.
        const optsMap = new Map<string, Expression>();
        if (gasExpr) optsMap.set('gas', gasExpr);
        if (valueExpr) optsMap.set('value', valueExpr);

        const optsNode = new FunctionCallOptions(
            this.getNextId(),
            outerCall.src,
            baseExpression.typeString || '',
            undefined,
            baseExpression,  // Base expression, such as x.f.
            optsMap
        );
        optsNode.context = this.context;
        (baseExpression as any).parent = optsNode;
        for (const value of optsNode.vOptions) {
            (value as any).parent = optsNode;
        }

        // Replace the outer call expression with FunctionCallOptions.
        (outerCall as any).vExpression = optsNode;
        (optsNode as any).parent = outerCall;

        this.processedNodes.add(outerCall.id);

        console.log('[APPLIED] GasValueSyntaxUpgrader: converted a .gas()/.value() chain to the new syntax');
    }

    /**
     * Parse a .gas() / .value() chain.
     *
     * Supported patterns:
     *   1. x.f.gas(amount)(args) → x.f + gas
     *   2. x.f.value(amount)(args) → x.f + value
     *   3. x.f.gas(g).value(v)(args) → x.f + gas + value
     *   4. x.f.value(v).gas(g)(args) → x.f + value + gas
     *   5. new Contract.value(v)(args) → new Contract + value
     *
     * @param call Inner FunctionCall for a .gas() or .value() invocation.
     * @returns Parsed chain information, or null if the pattern does not match.
     */
    private parseGasValueChain(call: FunctionCall): GasValueChainInfo | null {
        let gasExpr: Expression | null = null;
        let valueExpr: Expression | null = null;
        let current: Expression = call;

        // Walk backward through the chain.
        while (current instanceof FunctionCall) {
            const expr = current.vExpression;
            if (!(expr instanceof MemberAccess)) break;

            const memberName = expr.memberName;
            const args = current.vArguments;

            if (memberName === 'gas' && args.length === 1) {
                // Matched .gas(amount).
                gasExpr = args[0];
                current = expr.vExpression;
            } else if (memberName === 'value' && args.length === 1) {
                // Matched .value(amount).
                valueExpr = args[0];
                current = expr.vExpression;
            } else {
                // End when the chain no longer matches .gas/.value.
                break;
            }
        }

        // Only transform chains that actually contain gas or value.
        if (!gasExpr && !valueExpr) {
            return null;
        }

        // `current` is now the base expression, such as MemberAccess x.f or NewExpression.
        return {
            baseExpression: current,
            gasExpr,
            valueExpr
        };
    }
}
