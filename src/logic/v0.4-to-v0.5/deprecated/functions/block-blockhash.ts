/**
 * block.blockhash() → blockhash() upgrader
 *
 * Replaces the deprecated `block.blockhash()` form used before Solidity 0.5
 * with the global function `blockhash()`.
 *
 * Original change note:
 *   "block.blockhash()" has been deprecated in favor of "blockhash()"
 *
 * Before:
 *   block.blockhash(block.number - 1)
 *
 * After:
 *   blockhash(block.number - 1)
 *
 * AST structure:
 *   FunctionCall
 *     vExpression: MemberAccess (memberName: "blockhash")
 *       vExpression: Identifier (name: "block")
 *     vArguments: [...]
 *
 *   → FunctionCall
 *       vExpression: Identifier (name: "blockhash")
 *       vArguments: [...]  (arguments are preserved)
 *
 * Target files:
 *   SmartBillions, W4T, _0xDogecoinToken, _0xLitecoinToken, _0xTestToken
 *
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */
import {
    ASTContext,
    ASTNode,
    FunctionCall,
    MemberAccess,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class BlockBlockhashUpgrader extends BaseASTUpgrader<FunctionCall> {
    readonly name = 'BlockBlockhashUpgrader';
    readonly description = 'Replace block.blockhash() with blockhash()';

    isSupportedNode(node: ASTNode): node is FunctionCall {
        return node instanceof FunctionCall;
    }

    process(node: FunctionCall, context: ASTContext): void {
        const expr = node.vExpression;

        // Skip if the expression is not a MemberAccess.
        if (!(expr instanceof MemberAccess)) return;

        // Skip unless memberName is "blockhash".
        if (expr.memberName !== 'blockhash') return;

        // Skip unless the base expression is Identifier("block").
        const baseExpr = expr.vExpression;
        if (!(baseExpr instanceof Identifier)) return;
        if (baseExpr.name !== 'block') return;

        // Replace MemberAccess with Identifier("blockhash").
        let nextId = context.lastId + 1;
        const blockhashIdent = new Identifier(
            nextId++,
            expr.src,
            expr.typeString || 'function (uint256) view returns (bytes32)',
            expr.typeString || 't_function_blockhash_view$_t_uint256_$returns$_t_bytes32_$',
            'blockhash',
            -1  // builtin function, so referencedDeclaration is -1
        );
        context.register(blockhashIdent);

        // Replace FunctionCall.vExpression.
        (node as any).vExpression = blockhashIdent;
        blockhashIdent.parent = node;

        console.log(`[APPLIED] BlockBlockhashUpgrader: block.blockhash() → blockhash()`);
    }
}
